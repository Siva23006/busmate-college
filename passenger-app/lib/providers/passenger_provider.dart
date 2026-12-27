import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

import '../core/api_client.dart';
import '../core/config.dart';
import '../models/models.dart';
import '../models/route_live.dart';
import '../models/timetable.dart';
import '../services/location_service.dart';

/// Live state of one bus the passenger is looking at (their alert bus, or one opened from search).
class BusLive {
  BusLive(this.busId);
  final int busId;

  LiveBus? bus;
  RouteInfo? route;
  LiveLocation? location;
  Eta? eta;
  Crowd? crowd;
  DriverMessage? message;
  DateTime? _dismissedMessageAt;
  bool tripCompleted = false;
  String? lastStatus; // AT_STOP, DEPARTED, GPS_POOR, OFFLINE, ACTIVE ...
  String? lastStatusStop;
  List<double>? tripStart; // [lat, lng] where the crew started the trip
  String? _direction;

  /// When the server last heard from the bus (local clock, so phone clock errors do not matter).
  DateTime? lastHeardAt;

  /// When [eta] arrived: the countdown keeps going between updates.
  DateTime? etaAt;
  DateTime? lastFetch;
  bool loading = false;
  String? error;

  bool get running => !tripCompleted && (bus?.running ?? false);
  String get direction => _direction ?? bus?.direction ?? dirUp;
  List<StopInfo> get travelStops => route?.stopsFor(direction) ?? const <StopInfo>[];
  bool get isSimulation => bus?.isSimulation == true || location?.isSimulation == true;
  String get busNumber => bus?.busNumber ?? '';

  /// Seconds since the last position reached the server.
  int? get ageSeconds {
    final t = lastHeardAt;
    if (t == null) return null;
    return math.max(0, DateTime.now().difference(t).inSeconds);
  }

  /// Bus in a low network area: times are worked out from its last position.
  bool get estimated {
    if (!running) return false;
    final age = ageSeconds;
    return (eta?.estimated ?? false) || (age != null && age > AppConfig.estimatedAfter.inSeconds);
  }

  /// No position for a long time (over 20 min): times may be far off.
  bool get unreliable => running && ((eta?.unreliable ?? false) || (ageSeconds ?? 0) > 20 * 60);

  String? get source => location?.source;

  /// Seconds until the bus reaches [stop], counted down since the ETA arrived.
  int? etaFor(EtaStop? stop) {
    if (stop == null || stop.passed || stop.etaSeconds == null) return null;
    final since = etaAt == null ? 0 : math.max(0, DateTime.now().difference(etaAt!).inSeconds);
    return math.max(0, stop.etaSeconds! - since);
  }

  EtaStop? etaStop(int? stopId) => eta?.forStop(stopId);

  StopInfo? stopById(int? id) {
    if (id == null) return null;
    for (final s in route?.stops ?? const <StopInfo>[]) {
      if (s.id == id) return s;
    }
    return null;
  }
}

/// Everything the passenger app shows: profile, the active stop alert (watch), live buses over
/// Socket.IO, notifications, search, SOS and lost & found.
class PassengerProvider extends ChangeNotifier {
  PassengerProvider(this.api);
  final ApiClient api;

  static const _storage = FlutterSecureStorage(aOptions: AndroidOptions(encryptedSharedPreferences: true));
  static const _recentKey = 'busmate_recent_searches';
  static const _numbersKey = 'busmate_recent_numbers';
  static const _stopsKey = 'busmate_my_stops';
  static const _lastBusKey = 'busmate_last_bus';

  // ---------- Profile ----------
  String name = '';
  String email = '';
  String phone = '';
  bool notificationsEnabled = true;

  /// Ring "your stop is coming" like an alarm clock (full screen, loud).
  bool alarmStyle = true;

  /// Default for "alert me N minutes before" in the stop alert sheet.
  int alertMinutes = 10;

  // ---------- Home / active trip ----------
  Watch? watch;
  bool homeLoading = false;
  bool homeLoaded = false;
  String? homeError;

  /// Bus number of the last trip alert (prefills the lost & found form).
  String? lastBusNumber;
  final List<RecentSearch> recent = [];

  /// Bus numbers looked up lately ("200", "201"), newest first.
  final List<String> recentNumbers = [];

  /// The stop the passenger chose last for each bus number.
  final Map<String, String> myStops = {};

  /// "Any bus near my stop" alarms that are on.
  List<StopAlarm> alarms = [];

  // ---------- Live buses ----------
  final Map<int, BusLive> _live = {};
  final Map<int, int> _focus = {}; // busId -> open Track screens
  final Set<int> _subscribed = {};

  BusLive? liveFor(int? busId) => busId == null ? null : _live[busId];
  BusLive? get watchLive => liveFor(watch?.busId);

  // ---------- On-board backup location ----------
  Timer? _onboardTimer;
  bool _sendingLocation = false;
  bool _foreground = true;
  DateTime? lastLocationSentAt;

  /// The phone is sending its location for the bus right now.
  bool get sharingLocation => _onboardTimer != null;

  // ---------- Notifications ----------
  final List<AppNotification> notifications = [];
  final StreamController<AppNotification> _incoming = StreamController.broadcast();
  Stream<AppNotification> get incoming => _incoming.stream;
  int get unread => notifications.where((n) => !n.read).length;

  // ---------- Connection ----------
  io.Socket? _socket;
  bool socketConnected = false;
  bool hasInternet = true;
  Timer? _ticker;
  StreamSubscription<List<ConnectivityResult>>? _connSub;
  AppLifecycleListener? _life;
  bool _disposed = false;

  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  /// Called once after login.
  Future<void> start(String token, {AppUser? user}) async {
    if (user != null) {
      name = user.name;
      email = user.email ?? '';
      phone = user.phone ?? '';
      notificationsEnabled = user.notificationsEnabled;
      if (user.alertMinutes != null) alertMinutes = user.alertMinutes!;
    }
    _life ??= AppLifecycleListener(onStateChange: _onLifecycle);
    _connectSocket(token);
    _loadLocal();
    loadNotifications();
    await loadHome();
    final initial = await Connectivity().checkConnectivity();
    hasInternet = !initial.contains(ConnectivityResult.none);
    await _connSub?.cancel();
    _connSub = Connectivity().onConnectivityChanged.listen((r) {
      final online = !r.contains(ConnectivityResult.none);
      if (online && !hasInternet) loadHome();
      hasInternet = online;
      notifyListeners();
    });
    _ticker?.cancel();
    _ticker = Timer.periodic(const Duration(seconds: 5), (_) {
      _pollIfNeeded();
      notifyListeners(); // refresh "x min ago" and countdowns
    });
  }

  // =====================================================================
  // Home
  // =====================================================================

  Future<void> loadHome() async {
    homeLoading = true;
    homeError = null;
    notifyListeners();
    try {
      final res = await api.get('/passenger/home');
      final p = asMap(res['passenger']);
      if (p != null) {
        name = asString(p['name']) ?? name;
        email = asString(p['email']) ?? email;
        phone = asString(p['phone']) ?? phone;
        if (p['alarm_style'] is bool) alarmStyle = p['alarm_style'] as bool;
        if (p['notifications_enabled'] is bool) notificationsEnabled = p['notifications_enabled'] as bool;
      }
      final list = (res['watches'] as List?) ?? const [];
      final first = list.isNotEmpty ? asMap(list.first) : null;
      final w = first == null ? null : Watch.fromJson(first);
      _setWatch(w);
      alarms = _alarmsFrom(res['alarms']);
      final liveBus = w?.bus;
      if (w != null && liveBus != null) _applyLiveBus(_ensure(w.busId), liveBus);
      homeLoaded = true;
    } on ApiException catch (e) {
      homeError = e.message;
    } finally {
      homeLoading = false;
      notifyListeners();
    }
    final w = watch;
    if (w != null && liveFor(w.busId)?.route == null) fetchBus(w.busId);
  }

  void _setWatch(Watch? w) {
    watch = w;
    if (w != null && w.busNumber.isNotEmpty && w.busNumber != lastBusNumber) {
      lastBusNumber = w.busNumber;
      _storage.write(key: _lastBusKey, value: w.busNumber).catchError((Object _) {});
    }
    _syncSubscriptions();
    _prune();
    _updateOnboardTimer();
  }

  // =====================================================================
  // Live buses
  // =====================================================================

  BusLive _ensure(int busId) => _live.putIfAbsent(busId, () => BusLive(busId));

  Set<int> get _wanted => {if (watch != null) watch!.busId, ..._focus.keys};

  /// A Track screen opened for [busId]: keep it live while the screen is open.
  void track(int busId) {
    _focus[busId] = (_focus[busId] ?? 0) + 1;
    final s = _ensure(busId);
    _syncSubscriptions();
    final last = s.lastFetch;
    final fresh = s.route != null && last != null && DateTime.now().difference(last) < const Duration(seconds: 10);
    if (!fresh) fetchBus(busId);
    notifyListeners();
  }

  /// The Track screen for [busId] closed.
  void untrack(int busId) {
    final n = (_focus[busId] ?? 0) - 1;
    if (n > 0) {
      _focus[busId] = n;
    } else {
      _focus.remove(busId);
    }
    // Called from dispose(): change listeners after the current frame.
    Future.microtask(() {
      if (_disposed) return;
      _syncSubscriptions();
      _prune();
      notifyListeners();
    });
  }

  void _prune() {
    final wanted = _wanted;
    _live.removeWhere((id, _) => !wanted.contains(id));
  }

  /// GET /passenger/bus/:id: bus, ETA, crowd, message and the route (stops + road line).
  Future<void> fetchBus(int busId) async {
    final s = _ensure(busId);
    if (s.loading) return;
    s.loading = true;
    s.lastFetch = DateTime.now();
    if (s.bus == null) notifyListeners();
    try {
      final res = await api.get('/passenger/bus/$busId');
      final b = asMap(res['bus']);
      if (b != null) _applyLiveBus(s, LiveBus.fromJson(b));
      final r = asMap(res['route']);
      if (r != null) s.route = RouteInfo.fromJson(r);
      s.error = null;
    } on ApiException catch (e) {
      s.error = e.message;
    } finally {
      s.loading = false;
      notifyListeners();
    }
    if (watch?.busId == busId) _updateOnboardTimer();
  }

  void _applyLiveBus(BusLive s, LiveBus b) {
    final now = DateTime.now();
    s.bus = b;
    if (b.running) s.tripCompleted = false;
    s._direction = b.direction ?? s._direction;
    final pos = b.position;
    if (pos != null && (s.location == null || !pos.timestamp.isBefore(s.location!.timestamp))) s.location = pos;
    final eta = b.eta;
    if (eta != null) {
      s.eta = eta;
      s.etaAt = now;
      s.lastHeardAt = now.subtract(Duration(seconds: eta.staleSeconds ?? 0));
    } else {
      if (!b.running) s.eta = null;
      if (pos != null) s.lastHeardAt = pos.timestamp;
    }
    s.crowd = b.crowd ?? (b.running ? s.crowd : null);
    final m = b.message;
    final hidden = s._dismissedMessageAt;
    if (m == null) {
      s.message = null;
    } else if (hidden == null || !hidden.isAtSameMomentAs(m.at)) {
      s.message = m;
    }
  }

  /// Hides the crew's message banner (until a new message comes).
  void dismissMessage(int busId) {
    final s = _live[busId];
    if (s == null) return;
    s._dismissedMessageAt = s.message?.at;
    s.message = null;
    notifyListeners();
  }

  DateTime? _lastPoll;

  /// Safety net: when the socket is down, or the bus has gone quiet (low network area),
  /// fetch the bus over HTTP every 30 s (the server then sends estimated times).
  void _pollIfNeeded() {
    final now = DateTime.now();
    if (_lastPoll != null && now.difference(_lastPoll!) < const Duration(seconds: 5)) return;
    _lastPoll = now;
    for (final id in _wanted) {
      final s = _live[id];
      if (s == null || s.loading) continue;
      final quiet = s.running && (s.ageSeconds ?? 999) > AppConfig.estimatedAfter.inSeconds;
      if (socketConnected && !quiet && s.bus != null) continue;
      final last = s.lastFetch;
      if (last == null || now.difference(last) > const Duration(seconds: 30)) fetchBus(id);
    }
  }

  // =====================================================================
  // Socket.IO
  // =====================================================================

  void _connectSocket(String token) {
    _socket?.dispose();
    final socket = io.io(
      AppConfig.apiUrl,
      io.OptionBuilder()
          .setTransports(['websocket'])
          .setAuth({'token': token})
          .disableAutoConnect()
          .enableReconnection()
          .setReconnectionDelay(1000)
          .setReconnectionDelayMax(5000)
          .build(),
    );
    socket.onConnect((_) {
      socketConnected = true;
      _subscribed.clear();
      _syncSubscriptions();
      notifyListeners();
    });
    socket.onDisconnect((_) {
      socketConnected = false;
      _subscribed.clear();
      notifyListeners();
    });
    socket.onConnectError((_) {
      socketConnected = false;
      notifyListeners();
    });

    socket.on('bus:location', (data) {
      final m = asMap(data);
      final id = m == null ? null : asInt(m['busId']);
      if (m == null || id == null || m['latitude'] == null || m['longitude'] == null) return;
      final s = _live[id];
      if (s == null) return;
      final loc = LiveLocation.fromEvent(m);
      final now = DateTime.now();
      s.location = loc;
      s._direction = loc.direction ?? s._direction;
      s.tripStart = _readStart(m['start']) ?? s.tripStart;
      final e = Eta.fromJson(m['eta']);
      if (e != null) {
        s.eta = e;
        s.etaAt = now;
      }
      final c = Crowd.fromJson(m['crowd']);
      if (c != null) s.crowd = c;
      s.lastHeardAt = now;
      if (s.lastStatus == 'GPS_POOR' || s.lastStatus == 'OFFLINE') s.lastStatus = 'ACTIVE';
      if (!s.running && !s.loading) fetchBus(id); // missed trip:started
      notifyListeners();
    });
    socket.on('bus:status', (data) {
      final m = asMap(data);
      final s = m == null ? null : _live[asInt(m['busId']) ?? -1];
      if (m == null || s == null) return;
      s.lastStatus = asString(m['status']);
      s.lastStatusStop = asString(m['stopName']);
      notifyListeners();
    });
    socket.on('bus:crowd', (data) {
      final m = asMap(data);
      final s = m == null ? null : _live[asInt(m['busId']) ?? -1];
      final c = Crowd.fromJson(m);
      if (s == null || c == null) return;
      s.crowd = c;
      notifyListeners();
    });
    socket.on('bus:message', (data) {
      final m = asMap(data);
      final s = m == null ? null : _live[asInt(m['busId']) ?? -1];
      final msg = DriverMessage.fromJson(m);
      if (s == null || msg == null) return;
      s.message = msg;
      s._dismissedMessageAt = null;
      notifyListeners();
    });
    socket.on('trip:started', (data) {
      final m = asMap(data);
      final id = m == null ? null : asInt(m['busId']);
      final s = id == null ? null : _live[id];
      if (id == null || s == null) return;
      s.tripCompleted = false;
      s.message = null;
      s.location = null;
      s.eta = null;
      s.tripStart = null;
      s._direction = asString(m!['direction']) ?? s._direction;
      fetchBus(id);
    });
    socket.on('trip:completed', (data) {
      final m = asMap(data);
      final id = m == null ? null : asInt(m['busId']);
      final s = id == null ? null : _live[id];
      if (id == null || s == null) return;
      s.tripCompleted = true;
      s.message = null;
      s.eta = null;
      notifyListeners();
      fetchBus(id);
      if (watch?.busId == id) {
        _updateOnboardTimer(); // trip over: stop sending the phone's location
        loadHome();
      }
    });
    socket.on('notification:new', (data) {
      final m = asMap(data);
      if (m == null) return;
      final n = AppNotification.fromJson(m);
      notifications.insert(0, n);
      _incoming.add(n);
      if (n.type == 'APPROACHING') loadAlarms(); // a one-time alarm switches itself off after it rings
      notifyListeners();
    });
    socket.connect();
    _socket = socket;
  }

  static List<double>? _readStart(Object? v) {
    if (v is Map && v['latitude'] is num && v['longitude'] is num) {
      return [(v['latitude'] as num).toDouble(), (v['longitude'] as num).toDouble()];
    }
    return null;
  }

  /// Join the rooms of the buses on screen (alert bus + open Track screens), leave the others.
  void _syncSubscriptions() {
    final socket = _socket;
    if (socket == null || !socket.connected) return;
    final wanted = _wanted;
    for (final id in _subscribed.difference(wanted).toList()) {
      socket.emit('bus:unsubscribe', {'busId': id});
      _subscribed.remove(id);
    }
    for (final id in wanted.difference(_subscribed).toList()) {
      _subscribed.add(id);
      socket.emitWithAck('bus:subscribe', {'busId': id}, ack: (dynamic resp) => _onSubscribed(id, resp));
    }
  }

  /// The subscribe ack carries the latest point and ETA.
  void _onSubscribed(int busId, dynamic resp) {
    final Map? r = resp is Map ? resp : (resp is List && resp.isNotEmpty && resp.first is Map ? resp.first as Map : null);
    if (r == null || r['ok'] != true) return;
    final s = _live[busId];
    if (s == null) return;
    final tripId = s.bus?.tripId;
    final loc = asMap(r['location']);
    if (loc != null && loc['latitude'] != null && tripId != null && asInt(loc['trip_id']) == tripId) {
      final l = LiveLocation.fromRow(loc);
      if (s.location == null || l.timestamp.isAfter(s.location!.timestamp)) s.location = l;
      s.tripStart = _readStart({'latitude': loc['start_latitude'], 'longitude': loc['start_longitude']}) ?? s.tripStart;
    }
    final e = Eta.fromJson(r['eta']);
    if (e != null && s.running) {
      final now = DateTime.now();
      s.eta = e;
      s.etaAt = now;
      s.lastHeardAt = now.subtract(Duration(seconds: e.staleSeconds ?? 0));
    }
    notifyListeners();
  }

  // =====================================================================
  // Stop alert (watch)
  // =====================================================================

  Future<Watch> createWatch({
    required int busId,
    int? boardingStopId,
    int? destinationStopId,
    required int alertMinutes,
    required double alertKm,
    bool onboard = false,
  }) async {
    final res = await api.post('/passenger/watch', {
      'busId': busId,
      if (boardingStopId != null) 'boardingStopId': boardingStopId,
      if (destinationStopId != null) 'destinationStopId': destinationStopId,
      'mode': onboard ? 'ONBOARD' : 'WAITING',
      'alertMinutes': alertMinutes,
      'alertKm': alertKm,
    });
    final m = asMap(res['watch']);
    if (m == null) throw ApiException('Could not set the alert. Please try again.');
    final w = Watch.fromJson(m);
    _setWatch(w);
    notifyListeners();
    if (liveFor(busId)?.bus == null) fetchBus(busId);
    return w;
  }

  /// "I'm on this bus": mode ONBOARD (the phone then helps with location while the app is open).
  Future<void> setOnboard(bool onboard) async {
    final w = watch;
    if (w == null) return;
    final res = await api.put('/passenger/watch/${w.id}', {'mode': onboard ? 'ONBOARD' : 'WAITING'});
    final m = asMap(res['watch']);
    _setWatch(m == null ? w : Watch.fromJson(m));
    notifyListeners();
  }

  /// Public link family can open without the app.
  Future<String> shareTrip() async {
    final w = watch;
    if (w == null) throw ApiException('Set a stop alert first, then share your trip.');
    final res = await api.post('/passenger/watch/${w.id}/share');
    final token = asString(res['token']);
    if (token == null || token.isEmpty) throw ApiException('Could not create the share link. Please try again.');
    return '${AppConfig.shareBaseUrl}/share/$token';
  }

  Future<void> endWatch() async {
    final w = watch;
    if (w == null) return;
    await api.delete('/passenger/watch/${w.id}');
    _setWatch(null);
    notifyListeners();
  }

  // ---------- On-board backup location ----------

  bool get _shouldShareLocation {
    final w = watch;
    if (w == null || !w.onboard || !_foreground) return false;
    final s = liveFor(w.busId);
    if (s != null && (s.tripCompleted || (s.bus != null && !s.running))) return false;
    return true;
  }

  void _updateOnboardTimer() {
    if (_shouldShareLocation) {
      if (_onboardTimer != null) return;
      _onboardTimer = Timer.periodic(AppConfig.onboardLocationEvery, (_) => _sendLocation());
      final last = lastLocationSentAt;
      if (last == null || DateTime.now().difference(last) > const Duration(seconds: 30)) _sendLocation();
    } else if (_onboardTimer != null) {
      _onboardTimer!.cancel();
      _onboardTimer = null;
    }
  }

  Future<void> _sendLocation() async {
    final w = watch;
    if (w == null || !w.onboard || _sendingLocation || !_foreground) return;
    _sendingLocation = true;
    try {
      final pos = await LocationService.current(ask: false);
      if (pos != null && watch?.id == w.id) {
        await api.post('/passenger/location', {...LocationService.toPayload(pos), 'watchId': w.id});
        lastLocationSentAt = DateTime.now();
        notifyListeners();
      }
    } on ApiException {
      // best effort; next try in 45 s
    } finally {
      _sendingLocation = false;
    }
  }

  void _onLifecycle(AppLifecycleState state) {
    final wasForeground = _foreground;
    // inactive = notification shade / dialogs: still on screen.
    _foreground = state == AppLifecycleState.resumed || state == AppLifecycleState.inactive;
    _updateOnboardTimer(); // battery: never send the location from the background
    if (state == AppLifecycleState.resumed && !wasForeground && _started) {
      for (final id in _wanted) {
        fetchBus(id);
      }
      loadNotifications();
    }
  }

  bool get _started => _socket != null;

  // =====================================================================
  // SOS
  // =====================================================================

  /// Sends the SOS with the phone's location (best effort). Returns the server's message.
  Future<SosResult> sendSos({int? busId, String? note}) async {
    final pos = await LocationService.current(ask: true).timeout(const Duration(seconds: 12), onTimeout: () => null);
    final w = watch;
    final bid = busId ?? w?.busId;
    final res = await api.post('/passenger/sos', {
      if (w != null) 'watchId': w.id,
      if (bid != null) 'busId': bid,
      if (pos != null) 'latitude': pos.latitude,
      if (pos != null) 'longitude': pos.longitude,
      if (note != null && note.trim().isNotEmpty) 'note': note.trim(),
    });
    return SosResult(
      message: asString(res['message']) ?? 'SOS sent. The depot control room has been alerted.',
      latitude: pos?.latitude,
      longitude: pos?.longitude,
    );
  }

  // =====================================================================
  // Search
  // =====================================================================

  Future<List<StopSuggestion>> searchStops({String? q, double? lat, double? lng}) async {
    final params = <String, String>{
      if (q != null && q.trim().isNotEmpty) 'q': q.trim(),
      if (lat != null) 'lat': lat.toString(),
      if (lng != null) 'lng': lng.toString(),
    };
    final query = Uri(queryParameters: params).query;
    final res = await api.get('/passenger/stops${query.isEmpty ? '' : '?$query'}');
    return ((res['stops'] as List?) ?? const []).whereType<Map>().map((s) => StopSuggestion.fromJson(Map<String, dynamic>.from(s))).toList();
  }

  Future<List<SearchResult>> search(String from, String? to) async {
    final query = Uri(queryParameters: {
      'from': from.trim(),
      if (to != null && to.trim().isNotEmpty) 'to': to.trim(),
    }).query;
    final res = await api.get('/passenger/search?$query');
    return ((res['results'] as List?) ?? const []).whereType<Map>().map((r) => SearchResult.fromJson(Map<String, dynamic>.from(r))).toList();
  }

  /// Every route (for "All routes & timings").
  Future<List<RouteSummary>> routes() async {
    final res = await api.get('/passenger/routes');
    return ((res['routes'] as List?) ?? const []).whereType<Map>().map((r) => RouteSummary.fromJson(Map<String, dynamic>.from(r))).toList();
  }

  /// All of today's departures of a route in one direction, with stop times and live status.
  Future<Timetable> timetable(int routeId, String direction) async {
    final res = await api.get('/passenger/routes/$routeId/timetable?direction=$direction');
    return Timetable.fromJson(res);
  }

  /// Bus stops / stands near a position, with the buses coming there and the next departures.
  Future<List<NearbyStop>> nearby(double lat, double lng, {int radius = 2000}) async {
    final query = Uri(queryParameters: {'lat': lat.toString(), 'lng': lng.toString(), 'radius': radius.toString()}).query;
    final res = await api.get('/passenger/nearby?$query');
    return ((res['stops'] as List?) ?? const []).whereType<Map>().map((s) => NearbyStop.fromJson(Map<String, dynamic>.from(s))).toList();
  }

  Future<List<LiveBus>> busByNumber(String number) async {
    final query = Uri(queryParameters: {'number': number.trim()}).query;
    final res = await api.get('/passenger/bus-by-number?$query');
    return ((res['buses'] as List?) ?? const []).whereType<Map>().map((b) => LiveBus.fromJson(Map<String, dynamic>.from(b))).toList();
  }

  /// Running and upcoming buses of a bus number, with the time to [stop] when one is chosen.
  Future<RouteLiveResult> routeLive(String number, {String? stop}) async {
    final query = Uri(queryParameters: {'number': number.trim(), if (stop != null && stop.isNotEmpty) 'stop': stop}).query;
    return RouteLiveResult.fromJson(await api.get('/passenger/route-live?$query'));
  }

  void addRecentNumber(String number) {
    final n = number.trim().toUpperCase();
    recentNumbers
      ..remove(n)
      ..insert(0, n);
    if (recentNumbers.length > 5) recentNumbers.removeRange(5, recentNumbers.length);
    notifyListeners();
    _storage.write(key: _numbersKey, value: jsonEncode(recentNumbers)).catchError((Object _) {});
  }

  void setMyStop(String number, String? stop) {
    if (stop == null) {
      myStops.remove(number);
    } else {
      myStops[number] = stop;
    }
    _storage.write(key: _stopsKey, value: jsonEncode(myStops)).catchError((Object _) {});
  }

  // ---------- "Any bus near my stop" alarms ----------

  static List<StopAlarm> _alarmsFrom(Object? v) =>
      v is List ? v.whereType<Map>().map((a) => StopAlarm.fromJson(Map<String, dynamic>.from(a))).toList() : <StopAlarm>[];

  Future<void> loadAlarms() async {
    try {
      final res = await api.get('/passenger/stop-alarms');
      alarms = _alarmsFrom(res['alarms']);
      notifyListeners();
    } on ApiException {
      // the list on screen stays as it was
    }
  }

  Future<StopAlarm> createAlarm({required int stopId, required String direction, required int minutes, required bool everyBus}) async {
    final res = await api.post('/passenger/stop-alarms', {'stopId': stopId, 'direction': direction, 'alertMinutes': minutes, 'everyBus': everyBus});
    final m = asMap(res['alarm']);
    if (m == null) throw ApiException('Could not set the alarm. Please try again.');
    final a = StopAlarm.fromJson(m);
    alarms = [a, ...alarms.where((x) => x.id != a.id)];
    notifyListeners();
    return a;
  }

  Future<void> removeAlarm(StopAlarm a) async {
    try {
      await api.delete('/passenger/stop-alarms/${a.id}');
    } on ApiException catch (e) {
      if (e.status != 404) rethrow; // already gone (it rang): just take it off the list
    }
    alarms = alarms.where((x) => x.id != a.id).toList();
    notifyListeners();
  }

  void addRecent(String from, String? to) {
    final t = (to == null || to.trim().isEmpty) ? null : to.trim();
    final f = from.trim();
    recent.removeWhere((r) => r.from.toLowerCase() == f.toLowerCase() && (r.to ?? '').toLowerCase() == (t ?? '').toLowerCase());
    recent.insert(0, RecentSearch(from: f, to: t));
    if (recent.length > 6) recent.removeRange(6, recent.length);
    notifyListeners();
    _storage.write(key: _recentKey, value: jsonEncode(recent.map((r) => r.toJson()).toList())).catchError((Object _) {});
  }

  void clearRecent() {
    recent.clear();
    notifyListeners();
    _storage.delete(key: _recentKey).catchError((Object _) {});
  }

  Future<void> _loadLocal() async {
    try {
      final raw = await _storage.read(key: _recentKey);
      if (raw != null) {
        final list = jsonDecode(raw);
        if (list is List) {
          recent
            ..clear()
            ..addAll(list.map(RecentSearch.fromJson).whereType<RecentSearch>());
        }
      }
      final nums = await _storage.read(key: _numbersKey);
      final decoded = nums == null ? null : jsonDecode(nums);
      if (decoded is List) {
        recentNumbers
          ..clear()
          ..addAll(decoded.whereType<String>());
      }
      final stops = await _storage.read(key: _stopsKey);
      final saved = stops == null ? null : jsonDecode(stops);
      if (saved is Map) saved.forEach((k, v) => myStops['$k'] = '$v');
      lastBusNumber ??= await _storage.read(key: _lastBusKey);
      notifyListeners();
    } catch (_) {
      // optional
    }
  }

  // =====================================================================
  // Lost & found
  // =====================================================================

  Future<List<LostItem>> myLostItems() async {
    final res = await api.get('/lost-items/mine');
    return ((res['items'] as List?) ?? const []).whereType<Map>().map((i) => LostItem.fromJson(Map<String, dynamic>.from(i))).toList();
  }

  Future<LostItem?> reportLost({String? busNumber, String? travelDate, required String item, String? description, String? contactPhone}) async {
    final res = await api.post('/lost-items', {
      if (busNumber != null && busNumber.trim().isNotEmpty) 'busNumber': busNumber.trim(),
      if (travelDate != null) 'travelDate': travelDate,
      'item': item.trim(),
      if (description != null && description.trim().isNotEmpty) 'description': description.trim(),
      if (contactPhone != null && contactPhone.trim().isNotEmpty) 'contactPhone': contactPhone.trim(),
    });
    final m = asMap(res['item']);
    return m == null ? null : LostItem.fromJson(m);
  }

  // =====================================================================
  // Notifications & settings
  // =====================================================================

  Future<void> loadNotifications() async {
    try {
      final res = await api.get('/notifications');
      notifications
        ..clear()
        ..addAll(((res['notifications'] as List?) ?? const []).whereType<Map>().map((n) => AppNotification.fromJson(Map<String, dynamic>.from(n))));
      notifyListeners();
    } on ApiException {
      /* inbox is optional; ignore */
    }
  }

  Future<void> markAllRead() async {
    if (!notifications.any((n) => !n.read)) return;
    for (final n in notifications) {
      n.read = true;
    }
    notifyListeners();
    api.patch('/notifications/read-all').catchError((Object _) => <String, dynamic>{});
  }

  /// Removes one message from the list (swipe away).
  Future<void> removeNotification(int id) async {
    notifications.removeWhere((n) => n.id == id);
    notifyListeners();
    api.delete('/notifications/$id').catchError((Object _) => <String, dynamic>{});
  }

  /// Empties the whole list.
  Future<void> clearNotifications() async {
    notifications.clear();
    notifyListeners();
    await api.delete('/notifications');
  }

  Future<void> setNotificationsEnabled(bool enabled) async {
    notificationsEnabled = enabled;
    notifyListeners();
    try {
      await api.put('/me/notifications', {'enabled': enabled});
    } on ApiException {
      notificationsEnabled = !enabled;
      notifyListeners();
      rethrow;
    }
  }

  Future<void> setAlertMinutes(int minutes) async {
    final old = alertMinutes;
    alertMinutes = minutes;
    notifyListeners();
    try {
      await api.put('/me/notifications', {'alertMinutes': minutes});
    } on ApiException {
      alertMinutes = old;
      notifyListeners();
      rethrow;
    }
  }

  Future<void> setAlarmStyle(bool on) async {
    final old = alarmStyle;
    alarmStyle = on;
    notifyListeners();
    try {
      await api.put('/me/notifications', {'alarmStyle': on});
    } on ApiException {
      alarmStyle = old;
      notifyListeners();
      rethrow;
    }
  }

  // =====================================================================

  Future<void> reset() async {
    _ticker?.cancel();
    _ticker = null;
    _onboardTimer?.cancel();
    _onboardTimer = null;
    await _connSub?.cancel();
    _connSub = null;
    _socket?.dispose();
    _socket = null;
    _subscribed.clear();
    socketConnected = false;
    _live.clear();
    _focus.clear();
    watch = null;
    alarms = [];
    homeLoaded = false;
    homeError = null;
    name = '';
    email = '';
    phone = '';
    lastLocationSentAt = null;
    notifications.clear();
    notifyListeners();
  }

  @override
  void dispose() {
    reset();
    _life?.dispose();
    _disposed = true;
    _incoming.close();
    super.dispose();
  }
}

class SosResult {
  SosResult({required this.message, this.latitude, this.longitude});
  final String message;
  final double? latitude;
  final double? longitude;
}

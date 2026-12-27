import 'dart:async';
import 'dart:math' as math;

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../models/today.dart';
import '../services/location_tracker.dart';
import '../services/ticket_queue.dart';
import 'session_provider.dart';

/// Result of POST /crew/duty/start.
class DutyStartResult {
  const DutyStartResult({required this.joined, required this.resumed, required this.busNumber, this.driverName});

  /// A conductor joined the trip the driver is already running.
  final bool joined;

  /// The same duty was already running (app restarted).
  final bool resumed;
  final String busNumber;
  final String? driverName;
}

/// Crew home data, the current duty, tickets / crowd, and the GPS tracker.
class TripProvider extends ChangeNotifier {
  TripProvider(this.api, {this.session}) : tracker = LocationTracker(api) {
    tracker.addListener(notifyListeners);
    // Duty ended on the server (driver ended the trip, depot, logged out): leave the duty screen.
    tracker.onStoppedByServer = () {
      final busNumber = activeTrip?.busNumber;
      _clearDuty();
      dutyNotice = busNumber == null ? 'Your duty has ended.' : 'Your duty on $busNumber has ended.';
      notifyListeners();
      loadHome();
    };
    // Return to depot finished by itself.
    tracker.onParked = () {
      if (parkingTarget != null) parkingDone = true;
      notifyListeners();
      loadHome();
    };
    tracker.onParkingStopped = (message) {
      if (!parkingDone) {
        parkingTarget = null;
        parkingBusId = null;
        parkingError = null;
      }
      notifyListeners();
      loadHome();
    };
    tracker.onAckCrowd = (m) {
      final onboard = m['onboard'];
      final level = m['level'];
      if (onboard is! num || level is! String || activeTrip == null) return;
      crowd = (crowd ?? Crowd(tripId: activeTrip?.id)).withLive(onboard: onboard.toInt(), level: level);
    };
    // Tickets uploaded / refused by the background service.
    tracker.onTicketsSent = (tripId, ids, crowdMap) {
      _unconfirmed.removeWhere((k, _) => ids.contains(k));
      if (tripId != null && tripId == activeTrip?.id) {
        final c = _crowdFrom(crowdMap);
        if (c != null) crowd = c;
        _refreshTicketListSoon();
      }
      _refreshPending();
    };
    tracker.onTicketsRejected = (tripId, ids, message) {
      _unconfirmed.removeWhere((k, _) => ids.contains(k));
      ticketNotice = '${ids.length} ticket${ids.length == 1 ? '' : 's'} could not be saved${message == null ? '' : ': $message'}';
      _refreshPending();
    };
    // Network back: send queued tickets at once (also done by the background service).
    try {
      _connSub = Connectivity().onConnectivityChanged.listen((r) {
        if (!r.contains(ConnectivityResult.none)) flushTickets();
      });
    } catch (_) {}
    // Tickets left from an earlier session (app was closed while offline).
    _refreshPending().then((_) {
      if (pendingTickets > 0) flushTickets();
    });
  }

  final ApiClient api;
  final SessionProvider? session;
  final LocationTracker tracker;
  StreamSubscription<List<ConnectivityResult>>? _connSub;

  CrewHome? home;

  /// Trips planned for my bus today. null = not loaded yet.
  TodayPlan? today;
  bool todayFailed = false;
  bool loading = false;
  String? error;

  /// The running duty (trip) of this crew member.
  Trip? activeTrip;
  BusInfo? activeBus;
  RouteInfo? activeRoute;
  Crowd? crowd;
  Trip? lastCompleted;
  bool _starting = false;

  /// The duty screen was put aside to look at the home tabs (tracking keeps running).
  bool dutyMinimized = false;

  /// Short message for the home screen (e.g. "You left duty. The trip continues.").
  String? dutyNotice;

  /// "Return to depot" screen is shown while this is set (after the trip ends, or resumed from home).
  ParkingInfo? parkingTarget;
  int? parkingBusId;

  /// The bus reached its depot parking: the screen shows "Parked".
  bool parkingDone = false;

  /// Return-to-depot tracking could not start (e.g. Location off): shown with a retry button.
  String? parkingError;

  /// Parking result of the last trip end (for the small "Parked" note on the summary).
  ParkingInfo? lastParking;

  /// My duties (newest first). null = not loaded yet.
  List<Trip>? history;
  bool historyLoading = false;
  String? historyError;

  // ---- Tickets ----

  /// This trip's tickets from the server (newest first). null = not loaded yet.
  List<TicketRecord>? tripTickets;
  bool ticketsLoading = false;
  String? ticketsError;

  /// e.g. "2 tickets could not be saved: No active trip".
  String? ticketNotice;

  /// Tickets waiting for the network (all trips).
  int pendingTickets = 0;

  /// Waiting tickets of the running trip (newest first), shown above the server list.
  List<TicketRecord> pendingForTrip = const [];

  /// Tickets issued on this phone that no upload has confirmed yet (also in TicketQueue).
  final Map<String, Map<String, dynamic>> _unconfirmed = {};
  bool _flushingTickets = false;
  Timer? _ticketRetry;
  Timer? _ticketListRefresh;
  final _random = math.Random();

  String get crewRole => home?.crewRole ?? session?.user?.crewRole ?? roleDriver;
  bool get isConductor => crewRole == roleConductor;

  String get staffId {
    final id = (home?.staffId.isNotEmpty ?? false) ? home!.staffId : (session?.user?.staffId ?? 'CREW');
    final clean = id.replaceAll(RegExp(r'\s+'), '');
    return clean.length > 20 ? clean.substring(0, 20) : (clean.isEmpty ? 'CREW' : clean);
  }

  /// Stops of the running trip in travel order.
  List<StopInfo> get travelStops => activeRoute?.stopsFor(activeTrip?.direction) ?? const <StopInfo>[];

  BusInfo? busById(int id) {
    if (activeBus?.id == id) return activeBus;
    for (final b in home?.buses ?? <BusInfo>[]) {
      if (b.id == id) return b;
    }
    return null;
  }

  Future<void> loadToday() async {
    final token = api.token;
    try {
      final res = await api.get('/crew/today');
      if (api.token != token) return; // logged out meanwhile
      today = TodayPlan.fromJson(res);
      todayFailed = false;
    } catch (_) {
      todayFailed = today == null;
    }
    notifyListeners();
  }

  Future<void> loadHome() async {
    final token = api.token;
    unawaited(loadToday());
    loading = true;
    error = null;
    notifyListeners();
    try {
      final res = await api.get('/crew/home');
      if (api.token != token) return; // logged out meanwhile
      final h = home = CrewHome.fromJson(res);
      final duty = h.duty;
      if (duty != null && !tracker.isRunning) {
        // On duty (e.g. the app was closed): show it again.
        if (activeTrip?.id != duty.trip.id) dutyMinimized = false;
        activeTrip = duty.trip;
        activeBus = duty.bus;
        activeRoute = duty.bus?.route ?? activeRoute;
        crowd = duty.crowd ?? crowd;
      } else if (duty == null && !tracker.isRunning) {
        _clearDuty();
      } else if (duty != null && duty.trip.id == activeTrip?.id) {
        crowd = duty.crowd ?? crowd;
        activeBus ??= duty.bus;
        activeRoute ??= duty.bus?.route;
      }
      // App reopened while the return-to-depot service is still running: show that screen again.
      if (activeTrip == null && parkingTarget == null && !tracker.parkingActive && !isConductor) {
        final runningBusId = await LocationTracker.parkingBusIdRunning();
        final bus = runningBusId == null ? null : busById(runningBusId);
        final target = bus?.parking;
        if (bus != null && target != null) {
          parkingTarget = target;
          parkingBusId = bus.id;
          parkingDone = false;
          parkingError = null;
          tracker.attachParking(target);
        }
      }
    } on ApiException catch (e) {
      error = e.message;
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  /// The bus this driver just drove, when it still has to return to its depot parking (TO_PARKING).
  /// (home.buses is the whole depot list, so only the bus of this phone's last trip counts.)
  BusInfo? get busToPark {
    final id = lastCompleted?.busId ?? parkingBusId;
    if (isConductor || id == null) return null;
    final b = busById(id);
    return b != null && b.mustDriveToParking && b.parking != null ? b : null;
  }

  Future<void> loadHistory() async {
    if (historyLoading) return;
    historyLoading = true;
    historyError = null;
    notifyListeners();
    try {
      final res = await api.get('/crew/trips');
      history = ((res['trips'] as List?) ?? const []).whereType<Map<String, dynamic>>().map(Trip.fromJson).toList();
    } on ApiException catch (e) {
      historyError = e.message;
    } finally {
      historyLoading = false;
      notifyListeners();
    }
  }

  /// Checks GPS / permission first, then starts (or joins) the duty on the server, then tracking.
  Future<DutyStartResult> startDuty(
      {int? busId, required String busNumber, required String direction, int? routeId, String? serviceClass, bool? isAc, String? photo, bool faceOk = false}) async {
    await LocationTracker.ensureReady();
    _starting = true;
    try {
      final res = await api.post('/crew/duty/start', {
        if (busId != null) 'busId': busId else 'busNumber': busNumber.trim(),
        'direction': direction,
        if (routeId != null) 'routeId': routeId,
        if (serviceClass != null) 'serviceClass': serviceClass,
        if (isAc != null) 'isAc': isAc,
        if (photo != null) 'photo': photo,
        if (photo != null) 'faceCheck': faceOk ? 'OK' : 'NOT_CHECKED',
      });
      _clearParking();
      final trip = Trip.fromJson(res['trip'] as Map<String, dynamic>);
      final bus = res['bus'] is Map<String, dynamic> ? BusInfo.fromJson(res['bus'] as Map<String, dynamic>) : null;
      final route = res['route'] is Map<String, dynamic> ? RouteInfo.fromJson(res['route'] as Map<String, dynamic>) : null;
      activeTrip = trip;
      activeBus = bus;
      activeRoute = route ?? bus?.route;
      crowd = Crowd.tryParse(res['crowd']);
      tripTickets = null;
      ticketsError = null;
      dutyMinimized = false;
      dutyNotice = null;
      lastCompleted = null;
      lastParking = null;
      notifyListeners();
      _refreshPending();
      loadTripTickets();
      // The screen may turn off: tracking runs in a background service (saves battery).
      await tracker.start(busId: trip.busId, tripId: trip.id, token: api.token!, crewRole: crewRole);
      return DutyStartResult(
        joined: res['joined'] == true,
        resumed: res['resumed'] == true,
        busNumber: bus?.number ?? trip.busNumber,
        driverName: trip.driverName,
      );
    } finally {
      _starting = false;
    }
  }

  /// Restart GPS for a duty that is already running on the server (after app restart).
  Future<void> resumeTracking() async {
    final trip = activeTrip;
    if (trip == null || tracker.isRunning || _starting) return;
    await tracker.start(busId: trip.busId, tripId: trip.id, token: api.token!, crewRole: crewRole);
  }

  /// Shows the duty screen again (from the home card).
  void openDuty() {
    dutyMinimized = false;
    notifyListeners();
  }

  /// Leaves the duty screen for the home tabs; tracking keeps running in the background.
  void minimizeDuty() {
    if (activeTrip == null) return;
    dutyMinimized = true;
    notifyListeners();
  }

  /// Driver: ends the trip. Conductor: leaves duty (the trip continues) unless nobody else is on it.
  /// Returns true when the trip itself ended.
  Future<bool> endDuty() async {
    final trip = activeTrip;
    if (trip == null) throw ApiException('You are not on duty.');
    final res = await api.post('/crew/duty/end', {'tripId': trip.id});
    final ended = res['ended'] == true;
    await tracker.stop();
    WakelockPlus.disable().catchError((_) {});
    history = null; // reload My duties next time
    if (!ended) {
      _clearDuty();
      dutyNotice = 'You left duty on ${trip.busNumber}. The trip continues.';
      notifyListeners();
      loadHome();
      return false;
    }
    final done = res['trip'] is Map<String, dynamic> ? Trip.fromJson(res['trip'] as Map<String, dynamic>) : trip;
    final p = res['parking'];
    final parking = p is Map<String, dynamic> ? ParkingInfo.fromJson(p) : null;
    final peak = crowd?.peak;
    final carried = crowd?.passengersToday;
    _clearDuty();
    lastParking = parking;
    // The summary shows passengers carried / peak on board from the last crowd numbers.
    lastCompleted = Trip(
      id: done.id,
      busId: done.busId,
      busNumber: done.busNumber,
      status: done.status,
      routeId: done.routeId,
      routeName: done.routeName,
      routeNumber: done.routeNumber ?? trip.routeNumber,
      routeStart: done.routeStart,
      routeDestination: done.routeDestination,
      driverName: done.driverName,
      startTime: done.startTime,
      endTime: done.endTime,
      distanceMeters: done.distanceMeters,
      durationSeconds: done.durationSeconds,
      isSimulation: done.isSimulation,
      direction: done.direction,
      stopsReached: done.stopsReached,
      stopsTotal: done.stopsTotal,
      peakOnboard: done.peakOnboard ?? peak,
      passengers: done.passengers ?? carried,
      crewRole: crewRole,
    );
    if (parking != null && parking.mustPark) {
      // The bus is not in its depot parking: keep sharing the location until it gets there.
      parkingTarget = parking;
      parkingBusId = trip.busId;
      parkingDone = false;
      parkingError = null;
      notifyListeners();
      await startParking();
    }
    notifyListeners();
    loadHome();
    return true;
  }

  void _clearDuty() {
    activeTrip = null;
    activeBus = null;
    activeRoute = null;
    crowd = null;
    tripTickets = null;
    ticketsError = null;
    pendingForTrip = const [];
    dutyMinimized = false;
  }

  void clearNotice() {
    dutyNotice = null;
    notifyListeners();
  }

  // ============================== tickets ==============================

  /// Issues a ticket: saved on the phone first, then uploaded (now, or when the network is back).
  Future<void> issueTicket({required StopInfo from, required StopInfo to, required int passengers, required String type, double? fare}) async {
    final trip = activeTrip;
    if (trip == null) throw ApiException('You are not on duty.');
    final now = DateTime.now();
    final rand = _random.nextInt(10000).toString().padLeft(4, '0');
    final clientId = '$staffId-${trip.id}-${now.millisecondsSinceEpoch}-$rand';
    final fix = tracker.lastFix ?? tracker.lastKnown;
    final item = <String, dynamic>{
      'clientId': clientId,
      'tripId': trip.id,
      'fromStopId': from.id,
      'toStopId': to.id,
      'fromName': from.name,
      'toName': to.name,
      'passengers': passengers.clamp(1, 60),
      'type': type,
      if (fare != null) 'fare': fare,
      'issuedAt': now.toUtc().toIso8601String(),
      if (fix != null) 'latitude': fix.latitude,
      if (fix != null) 'longitude': fix.longitude,
      if (fix != null && fix.accuracy >= 0 && fix.accuracy < 9999) 'accuracy': fix.accuracy,
    };
    _unconfirmed[clientId] = item;
    ticketNotice = null;
    await TicketQueue.addAll([item]);
    await _refreshPending();
    unawaited(flushTickets());
  }

  /// Uploads every queued ticket (this phone's storage + not yet confirmed ones).
  Future<void> flushTickets() async {
    if (_flushingTickets || api.token == null) return;
    _flushingTickets = true;
    var failed = false;
    try {
      final stored = await TicketQueue.load();
      final all = <String, Map<String, dynamic>>{for (final t in stored) '${t['clientId']}': t, ..._unconfirmed};
      if (all.isEmpty) return;
      for (final entry in TicketQueue.byTrip(all.values).entries) {
        final list = entry.value;
        for (var i = 0; i < list.length && !failed; i += TicketQueue.maxPerRequest) {
          final chunk = list.sublist(i, math.min(i + TicketQueue.maxPerRequest, list.length));
          final ids = <String>{for (final t in chunk) '${t['clientId']}'};
          try {
            final res = await api.post('/crew/tickets', {'tripId': entry.key, 'tickets': chunk.map(TicketQueue.wire).toList()});
            await TicketQueue.remove(ids);
            _unconfirmed.removeWhere((k, _) => ids.contains(k));
            if (entry.key == activeTrip?.id) {
              final c = Crowd.tryParse(res['crowd']);
              if (c != null) crowd = c;
              _refreshTicketListSoon();
            }
          } on ApiException catch (e) {
            if (_retryable(e)) {
              failed = true;
            } else {
              // Refused for good (e.g. the trip has already ended): they can never be stored.
              await TicketQueue.remove(ids);
              _unconfirmed.removeWhere((k, _) => ids.contains(k));
              ticketNotice = '${ids.length} ticket${ids.length == 1 ? '' : 's'} could not be saved: ${e.message}';
            }
          }
        }
        if (failed) break;
      }
    } catch (_) {
      failed = true;
    } finally {
      _flushingTickets = false;
      if (failed) {
        _ticketRetry?.cancel();
        _ticketRetry = Timer(const Duration(seconds: 30), flushTickets);
        // Let the background service try too (it keeps going with the screen off).
        if (tracker.isRunning) LocationTracker.requestTicketFlush();
      }
      await _refreshPending();
    }
  }

  static bool _retryable(ApiException e) =>
      e.code == 'NETWORK' || e.code == 'TIMEOUT' || e.status == 0 || e.status >= 500 || e.status == 429 || e.status == 408 || e.status == 401;

  /// Recounts the waiting tickets (storage + memory) and rebuilds the list for the running trip.
  Future<void> _refreshPending() async {
    try {
      final stored = await TicketQueue.load();
      final all = <String, Map<String, dynamic>>{for (final t in stored) '${t['clientId']}': t, ..._unconfirmed};
      pendingTickets = all.length;
      final tripId = activeTrip?.id;
      pendingForTrip = tripId == null
          ? const []
          : (all.values.where((t) => t['tripId'] == tripId).map(TicketRecord.fromQueue).toList()
            ..sort((a, b) => (b.issuedAt ?? DateTime(0)).compareTo(a.issuedAt ?? DateTime(0))));
    } catch (_) {
      pendingTickets = _unconfirmed.length;
    }
    notifyListeners();
  }

  /// This trip's tickets from the server (and the crowd).
  Future<void> loadTripTickets() async {
    final trip = activeTrip;
    if (trip == null || ticketsLoading) return;
    ticketsLoading = true;
    ticketsError = null;
    notifyListeners();
    try {
      final res = await api.get('/crew/trip/${trip.id}/tickets');
      if (activeTrip?.id != trip.id) return;
      tripTickets = ((res['tickets'] as List?) ?? const []).whereType<Map<String, dynamic>>().map(TicketRecord.fromJson).toList();
      final c = Crowd.tryParse(res['crowd']);
      if (c != null) crowd = c;
    } on ApiException catch (e) {
      ticketsError = e.message;
    } finally {
      ticketsLoading = false;
      notifyListeners();
    }
  }

  void _refreshTicketListSoon() {
    _ticketListRefresh?.cancel();
    _ticketListRefresh = Timer(const Duration(seconds: 2), loadTripTickets);
  }

  void clearTicketNotice() {
    ticketNotice = null;
    notifyListeners();
  }

  /// +1 / -1 on board for pass holders and people without a ticket.
  Future<void> adjustCrowd(int delta) async {
    final trip = activeTrip;
    if (trip == null) throw ApiException('You are not on duty.');
    final res = await api.post('/crew/crowd', {'tripId': trip.id, 'delta': delta});
    final c = Crowd.tryParse(res['crowd']);
    if (c != null && activeTrip?.id == trip.id) crowd = c;
    notifyListeners();
  }

  /// Crew report: "the bus is [percent] % full" (0, 10, 30, 50, 70, 80, 100).
  Future<void> setCrowdPercent(int percent) async {
    final trip = activeTrip;
    if (trip == null) throw ApiException('You are not on duty.');
    final res = await api.post('/crew/crowd-level', {'tripId': trip.id, 'percent': percent});
    final c = Crowd.tryParse(res['crowd']);
    if (c != null && activeTrip?.id == trip.id) crowd = c;
    notifyListeners();
  }

  static Crowd? _crowdFrom(Map? m) {
    if (m == null) return null;
    try {
      return Crowd.fromJson(Map<String, dynamic>.from(m));
    } catch (_) {
      return null;
    }
  }

  // ============================== return to depot ==============================

  /// Starts (or restarts) the return-to-depot tracking for [parkingTarget].
  Future<void> startParking() async {
    final target = parkingTarget;
    final busId = parkingBusId;
    final token = api.token;
    if (target == null || busId == null || token == null) return;
    parkingError = null;
    notifyListeners();
    try {
      await tracker.startParking(busId: busId, token: token, target: target);
    } on TrackingStartException catch (e) {
      parkingError = e.message;
    } catch (_) {
      parkingError = 'Could not start return-to-depot tracking. Try again.';
    }
    notifyListeners();
  }

  /// Home screen "Continue to depot": the bus is still TO_PARKING on the server.
  Future<void> continueParking(BusInfo bus) async {
    final target = bus.parking;
    if (target == null) return;
    parkingTarget = target;
    parkingBusId = bus.id;
    parkingDone = false;
    parkingError = null;
    notifyListeners();
    if (await LocationTracker.parkingServiceRunning()) {
      tracker.attachParking(target);
    } else {
      await startParking();
    }
  }

  /// "I can't return now": the depot gets a "Not parked" alert. Returns true when the
  /// server says the bus is in fact parked.
  Future<bool> giveUpParking() async {
    final busId = parkingBusId;
    var parked = false;
    if (busId != null) {
      final res = await api.post('/tracking/parking/stop', {'busId': busId});
      parked = res['parked'] == true;
    }
    await tracker.stopParking();
    if (parked) {
      parkingDone = true;
      notifyListeners();
    } else {
      _clearParking();
      lastCompleted = null;
      lastParking = null;
      notifyListeners();
    }
    loadHome();
    return parked;
  }

  /// Leaves the parking screen (after "Parked") and goes back to home.
  void finishParking() {
    _clearParking();
    lastCompleted = null;
    lastParking = null;
    notifyListeners();
    loadHome();
  }

  void _clearParking() {
    parkingTarget = null;
    parkingBusId = null;
    parkingDone = false;
    parkingError = null;
  }

  // ============================== SOS / delay ==============================

  /// Emergency alert to the depot. Works with or without a duty.
  /// [busId] is used when no duty is running.
  Future<String> sendSos({String? note, int? busId}) async {
    final id = activeTrip?.busId ?? busId ?? activeBus?.id;
    double? lat;
    double? lng;
    final fix = tracker.lastFix ?? tracker.lastKnown;
    if (fix != null) {
      lat = fix.latitude;
      lng = fix.longitude;
    } else {
      // No duty running: the phone's last known spot is better than nothing (never blocks the SOS).
      try {
        final p = await Geolocator.getLastKnownPosition().timeout(const Duration(seconds: 3));
        if (p != null) {
          lat = p.latitude;
          lng = p.longitude;
        }
      } catch (_) {/* no permission / no fix: send without a location */}
    }
    final text = note?.trim() ?? '';
    final res = await api.post('/crew/sos', {
      if (id != null) 'busId': id,
      if (lat != null && lng != null) 'latitude': lat,
      if (lat != null && lng != null) 'longitude': lng,
      if (text.isNotEmpty) 'note': text,
    });
    return (res['message'] as String?) ?? 'SOS sent. The depot has been alerted.';
  }

  /// Tell the passengers of this bus about a delay. kind: TRAFFIC | BREAKDOWN | LATE | OTHER.
  Future<String> sendDelay({required String kind, int? minutes, String? note}) async {
    final id = activeTrip?.busId ?? activeBus?.id;
    if (id == null) throw ApiException('You are not on duty.');
    final text = note?.trim() ?? '';
    final res = await api.post('/crew/delay', {
      'busId': id,
      'kind': kind,
      if (minutes != null) 'minutes': minutes.clamp(1, 180),
      if (text.isNotEmpty) 'note': text,
    });
    return (res['message'] as String?) ?? 'Sent to passengers.';
  }

  void dismissCompleted() {
    lastCompleted = null;
    lastParking = null;
    notifyListeners();
    loadHome();
  }

  Future<void> reset() async {
    await tracker.stop();
    home = null;
    today = null;
    todayFailed = false;
    _clearDuty();
    lastCompleted = null;
    lastParking = null;
    dutyNotice = null;
    ticketNotice = null;
    _unconfirmed.clear();
    _clearParking();
    history = null;
    historyError = null;
    notifyListeners();
  }

  @override
  void dispose() {
    _connSub?.cancel();
    _ticketRetry?.cancel();
    _ticketListRefresh?.cancel();
    tracker.removeListener(notifyListeners);
    tracker.dispose();
    super.dispose();
  }
}

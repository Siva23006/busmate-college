// Background GPS for an active trip, and for the "drive to parking" run after it.
//
// Runs inside an Android foreground service (flutter_foreground_task) in its own Dart isolate,
// so the bus keeps sending its location when the screen is off, when the driver opens another
// app, and even when the driver swipes BusMate away from the recent-apps list.
//
// Battery: GPS is read every 5 s, but a point is sent to the server only when the bus moved
// ~25 m or 15 s have passed. While the bus stands still the position stream is quiet, so a small
// heartbeat is sent every 20 s (with one fresh GPS reading at most about once a minute), and
// students and admin still see the bus as online.
//
// Two modes (TrackingKeys.mode):
//  - trip:    POST /api/tracking/location for the running trip.
//  - parking: after END TRIP, when the bus is not inside its parking area. POST
//             /api/tracking/parking until the server says parked / stop, then the service ends.
//
// Location switched off / on is reported to the transport office (/api/tracking/signal), and so
// is the service being destroyed while a trip is still running (APP_STOPPED).
import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;

/// Keys shared between the app and the background task (FlutterForegroundTask.saveData).
class TrackingKeys {
  static const apiUrl = 'bm_api_url';
  static const token = 'bm_token';
  static const busId = 'bm_bus_id';
  static const tripId = 'bm_trip_id';

  /// [modeTrip] (default when missing) or [modeParking].
  static const mode = 'bm_mode';
  static const parkingName = 'bm_parking_name';
  static const parkingLat = 'bm_parking_lat';
  static const parkingLng = 'bm_parking_lng';
  static const parkingRadius = 'bm_parking_radius';

  static const modeTrip = 'trip';
  static const modeParking = 'parking';

  /// Forgets the "drive to parking" run (does not stop the service).
  static Future<void> clearParking() async {
    for (final k in const [mode, parkingName, parkingLat, parkingLng, parkingRadius]) {
      try {
        await FlutterForegroundTask.removeData(key: k);
      } catch (_) {}
    }
  }
}

/// Entry point of the background isolate. Must be a top-level function.
@pragma('vm:entry-point')
void startTrackingCallback() {
  FlutterForegroundTask.setTaskHandler(TrackingTaskHandler());
}

class TrackingTaskHandler extends TaskHandler {
  static const _sendEveryMeters = 25.0;
  static const _sendEvery = Duration(seconds: 15);
  static const _heartbeatAfter = Duration(seconds: 20);
  static const _maxQueue = 300;

  /// No GPS fix for this long (bus standing still): ask the GPS once for a fresh reading.
  static const _refreshAfter = Duration(seconds: 60);

  /// At most one fresh-reading request this often (saves battery when there is no signal).
  static const _refreshAttemptEvery = Duration(seconds: 30);

  /// Heartbeats repeat the last fix only while it is this fresh.
  static const _heartbeatMaxFixAge = Duration(minutes: 10);

  /// Parking mode: send when moved [_sendEveryMeters] or this long after the last send.
  static const _parkingSendEvery = Duration(seconds: 30);

  /// A failed GPS on/off signal is retried on each 10 s repeat event, up to this many times.
  static const _maxSignalTries = 12;

  /// One-shot GPS reading while standing still.
  static const _oneShot = LocationSettings(accuracy: LocationAccuracy.high, timeLimit: Duration(seconds: 8));

  static const _tripTitle = 'BusMate: trip active';
  static const _tripText = 'Sharing bus location with students. End the trip to stop.';
  static const _parkingTitle = 'BusMate: drive to parking';

  String? _apiUrl;
  String? _token;
  int? _busId;
  int? _tripId;

  // Parking mode.
  bool _parkingMode = false;
  String _parkingName = 'Parking area';
  double? _parkingLat;
  double? _parkingLng;
  Map<String, dynamic>? _parkingPending; // only the latest point is kept
  Position? _lastParkingSentFix;
  DateTime? _lastParkingSentAt;

  StreamSubscription<Position>? _sub;
  StreamSubscription<ServiceStatus>? _serviceSub;
  final Queue<Map<String, dynamic>> _queue = Queue();
  final List<_Signal> _signals = [];
  bool _sending = false;
  bool _sendingSignals = false;
  bool _refreshing = false;
  bool _stopped = false;

  /// The app ended the trip on purpose (END TRIP / logout): no APP_STOPPED signal.
  bool _endedByApp = false;
  bool _gpsOn = true;

  Position? _lastFix;
  DateTime? _lastFixAt;
  Position? _lastSentFix;
  DateTime? _lastSentAt;
  DateTime? _lastNotifUpdate;
  DateTime? _lastRefreshAttempt;

  @override
  Future<void> onStart(DateTime timestamp, TaskStarter starter) async {
    _apiUrl = await FlutterForegroundTask.getData<String>(key: TrackingKeys.apiUrl);
    _token = await FlutterForegroundTask.getData<String>(key: TrackingKeys.token);
    _busId = await FlutterForegroundTask.getData<int>(key: TrackingKeys.busId);
    final mode = await FlutterForegroundTask.getData<String>(key: TrackingKeys.mode);
    _parkingMode = mode == TrackingKeys.modeParking;

    if (_parkingMode) {
      final name = await FlutterForegroundTask.getData<String>(key: TrackingKeys.parkingName);
      if (name != null && name.trim().isNotEmpty) _parkingName = name.trim();
      _parkingLat = _num(await FlutterForegroundTask.getData<Object>(key: TrackingKeys.parkingLat));
      _parkingLng = _num(await FlutterForegroundTask.getData<Object>(key: TrackingKeys.parkingLng));
      if (_apiUrl == null || _token == null || _busId == null) {
        _stopped = true;
        await TrackingKeys.clearParking();
        await FlutterForegroundTask.stopService();
        return;
      }
      FlutterForegroundTask.updateService(notificationTitle: _parkingTitle, notificationText: _parkingName);
    } else {
      _tripId = await FlutterForegroundTask.getData<int>(key: TrackingKeys.tripId);
      if (_apiUrl == null || _token == null || _busId == null || _tripId == null) {
        // Nothing to track (e.g. restarted after the trip data was cleared).
        _stopped = true;
        await FlutterForegroundTask.stopService();
        return;
      }
      // restartService keeps the old notification (e.g. "drive to parking"): show the trip one.
      FlutterForegroundTask.updateService(notificationTitle: _tripTitle, notificationText: _tripText);
    }

    // Location switched off / on (e.g. from the phone's quick settings).
    try {
      _gpsOn = await Geolocator.isLocationServiceEnabled();
    } catch (_) {}
    if (!_gpsOn) _onGpsChanged(false, force: true);
    try {
      _serviceSub = Geolocator.getServiceStatusStream().listen(
        (s) => _onGpsChanged(s == ServiceStatus.enabled),
        onError: (Object _) {},
      );
    } catch (_) {}

    _subscribe();
  }

  /// (Re)starts the position stream. Called at start, when Location comes back on, and from
  /// onRepeatEvent if the stream ended.
  void _subscribe() {
    if (_stopped) return;
    final old = _sub;
    _sub = null;
    old?.cancel();

    final LocationSettings settings = defaultTargetPlatform == TargetPlatform.android
        ? AndroidSettings(accuracy: LocationAccuracy.high, distanceFilter: 5, intervalDuration: const Duration(seconds: 5))
        : const LocationSettings(accuracy: LocationAccuracy.high, distanceFilter: 5);

    try {
      late final StreamSubscription<Position> sub;
      sub = Geolocator.getPositionStream(locationSettings: settings).listen(
        _onPosition,
        onError: (Object e) {
          if (e is LocationServiceDisabledException) {
            _onGpsChanged(false);
            return;
          }
          _toMain({'type': 'gpsError', 'message': 'GPS error: please check that Location is on.'});
        },
        // The stream can end when Location is switched off; onRepeatEvent subscribes again.
        onDone: () {
          if (identical(_sub, sub)) _sub = null;
        },
      );
      _sub = sub;
    } catch (_) {
      _sub = null;
    }
  }

  void _onGpsChanged(bool on, {bool force = false, bool resubscribe = true}) {
    if (_stopped) return;
    if (!force && on == _gpsOn) return;
    _gpsOn = on;
    if (on) {
      _queueSignal('GPS_ON', _lastFix);
      _toMain({'type': 'gpsOn'});
      _lastNotifUpdate = null;
      FlutterForegroundTask.updateService(
        notificationTitle: _parkingMode ? _parkingTitle : _tripTitle,
        notificationText: _parkingMode ? _parkingName : _tripText,
      );
      if (resubscribe) _subscribe(); // the old stream may have ended while Location was off
    } else {
      _queueSignal('GPS_OFF', _lastFix);
      _toMain({'type': 'gpsOff'});
      FlutterForegroundTask.updateService(
        notificationTitle: 'BusMate: Location is OFF',
        notificationText: 'Turn Location on. The transport office has been told.',
      );
    }
  }

  void _onPosition(Position p) {
    if (_stopped) return;
    if (p.isMocked) {
      _toMain({'type': 'mock'}); // never send fake GPS
      return;
    }
    _lastFix = p;
    _lastFixAt = DateTime.now();
    // A real fix means Location is on (in case the on/off event was missed).
    if (!_gpsOn) _onGpsChanged(true, resubscribe: false);

    if (_parkingMode) {
      _onParkingPosition(p);
      return;
    }

    _toMain({'type': 'fix', ..._fixMap(p)});

    final last = _lastSentFix;
    final since = _lastSentAt == null ? null : DateTime.now().difference(_lastSentAt!);
    final moved = last == null ? double.infinity : Geolocator.distanceBetween(last.latitude, last.longitude, p.latitude, p.longitude);
    if (last == null || moved >= _sendEveryMeters || since == null || since >= _sendEvery) {
      _enqueue(p, p.timestamp);
    }
  }

  /// Every 10 s: retry signals and queued points, keep the fix fresh while standing still,
  /// and send a heartbeat so a standing bus is not shown offline.
  @override
  void onRepeatEvent(DateTime timestamp) {
    if (_stopped) return;
    _flushSignals();
    if (_gpsOn && _sub == null) _subscribe();

    final now = DateTime.now();
    final fixAge = _lastFixAt == null ? null : now.difference(_lastFixAt!);
    if (_gpsOn && (fixAge == null || fixAge >= _refreshAfter)) _refreshFix();

    if (_parkingMode) {
      _parkingTick(fixAge);
      return;
    }

    final fix = _lastFix;
    final since = _lastSentAt == null ? null : now.difference(_lastSentAt!);
    if (_gpsOn && fix != null && fixAge != null && fixAge < _heartbeatMaxFixAge && (since == null || since >= _heartbeatAfter)) {
      // Same place, fresh time: tells the server the bus is still online (stopped, not lost).
      _enqueue(fix, now, stationary: true);
    } else {
      _flush();
    }
  }

  /// One fresh GPS reading (the position stream is silent while the bus stands still).
  Future<void> _refreshFix() async {
    if (_refreshing || _stopped || !_gpsOn) return;
    final now = DateTime.now();
    if (_lastRefreshAttempt != null && now.difference(_lastRefreshAttempt!) < _refreshAttemptEvery) return;
    _lastRefreshAttempt = now;
    _refreshing = true;
    try {
      final p = await Geolocator.getCurrentPosition(locationSettings: _oneShot).timeout(const Duration(seconds: 10));
      if (!_stopped) _onPosition(p); // mocked fixes are rejected there
    } catch (_) {
      // timeout / no signal: the heartbeat keeps repeating the last fix while it is fresh enough
    } finally {
      _refreshing = false;
    }
  }

  // ============================== trip mode ==============================

  void _enqueue(Position p, DateTime ts, {bool stationary = false}) {
    _lastSentFix = p;
    _lastSentAt = DateTime.now();
    _queue.add({
      'busId': _busId,
      'tripId': _tripId,
      'latitude': p.latitude,
      'longitude': p.longitude,
      'accuracy': p.accuracy,
      'speed': stationary ? 0 : (p.speed >= 0 ? p.speed : null),
      'heading': (p.heading >= 0 && p.heading <= 360) ? p.heading : null,
      'timestamp': ts.millisecondsSinceEpoch,
    });
    while (_queue.length > _maxQueue) {
      _queue.removeFirst(); // bounded memory on very long outages
    }
    _flush();
  }

  /// Sends queued points in order, one at a time.
  Future<void> _flush() async {
    if (_sending || _queue.isEmpty || _stopped) return;
    _sending = true;
    try {
      while (_queue.isNotEmpty && !_stopped) {
        final result = await _post(_queue.first);
        if (result == _Send.retryLater) break;
        if (_queue.isNotEmpty) _queue.removeFirst();
      }
    } finally {
      _sending = false;
      _toMain({'type': 'queue', 'queued': _queue.length});
    }
  }

  Future<_Send> _post(Map<String, dynamic> payload) async {
    try {
      final res = await http
          .post(Uri.parse('$_apiUrl/api/tracking/location'), headers: _headers, body: jsonEncode(payload))
          .timeout(const Duration(seconds: 30));
      final body = _decode(res.body);

      if (res.statusCode >= 200 && res.statusCode < 300) {
        _toMain({'type': 'ack', 'ok': true, ...body});
        _updateNotification(body['eta']);
        return _Send.done;
      }
      if (res.statusCode >= 500 || res.statusCode == 429) return _Send.retryLater;

      final message = _errorMessage(body, 'Location rejected by server.');
      _toMain({'type': 'ack', 'ok': false, 'message': message});
      if (res.statusCode == 401 || message.contains('No active trip')) {
        // Trip ended (or logged out) elsewhere: stop tracking and the notification.
        _stopped = true;
        try {
          await FlutterForegroundTask.removeData(key: TrackingKeys.tripId); // not an "app stopped" case
        } catch (_) {}
        _toMain({'type': 'stopped', 'message': message});
        await FlutterForegroundTask.stopService();
      }
      return _Send.done; // a rejected point must not block the queue
    } catch (_) {
      return _Send.retryLater; // offline / timeout: keep it and try again
    }
  }

  /// Shows "Next: Redhills · 4 min" in the trip notification (at most every 30 s).
  void _updateNotification(Object? eta) {
    if (eta is! Map || !_gpsOn) return;
    final now = DateTime.now();
    if (_lastNotifUpdate != null && now.difference(_lastNotifUpdate!) < const Duration(seconds: 30)) return;
    _lastNotifUpdate = now;
    final next = eta['nextStop'];
    if (next is! Map) return;
    final secs = next['etaSeconds'];
    final mins = secs is num ? math.max(1, (secs / 60).round()) : null;
    FlutterForegroundTask.updateService(
      notificationTitle: _tripTitle,
      notificationText: 'Next: ${next['stopName'] ?? '-'}${mins != null ? ' · $mins min' : ''}',
    );
  }

  // ============================== parking mode ==============================

  double? _distanceToParking(Position p) {
    final lat = _parkingLat, lng = _parkingLng;
    if (lat == null || lng == null) return null;
    return Geolocator.distanceBetween(p.latitude, p.longitude, lat, lng);
  }

  void _onParkingPosition(Position p) {
    final d = _distanceToParking(p);
    _toMain({'type': 'parkingFix', ..._fixMap(p), if (d != null) 'distanceM': d});
    _parkingNotification(d);

    final last = _lastParkingSentFix;
    final since = _lastParkingSentAt == null ? null : DateTime.now().difference(_lastParkingSentAt!);
    final moved = last == null ? double.infinity : Geolocator.distanceBetween(last.latitude, last.longitude, p.latitude, p.longitude);
    if (last == null || moved >= _sendEveryMeters || since == null || since >= _parkingSendEvery) {
      _queueParking(p, p.timestamp);
    } else {
      _flushParking();
    }
  }

  void _parkingTick(Duration? fixAge) {
    final fix = _lastFix;
    final since = _lastParkingSentAt == null ? null : DateTime.now().difference(_lastParkingSentAt!);
    if (_parkingPending == null &&
        _gpsOn &&
        fix != null &&
        fixAge != null &&
        fixAge < _heartbeatMaxFixAge &&
        (since == null || since >= _parkingSendEvery)) {
      _queueParking(fix, DateTime.now(), stationary: true);
    } else {
      _flushParking();
    }
  }

  void _queueParking(Position p, DateTime ts, {bool stationary = false}) {
    _lastParkingSentFix = p;
    _lastParkingSentAt = DateTime.now();
    // Offline: only the latest point matters for parking, so it replaces any unsent one.
    _parkingPending = {
      'busId': _busId,
      'latitude': p.latitude,
      'longitude': p.longitude,
      'accuracy': p.accuracy,
      'speed': stationary ? 0 : (p.speed >= 0 ? p.speed : null),
      'heading': (p.heading >= 0 && p.heading <= 360) ? p.heading : null,
      'timestamp': ts.millisecondsSinceEpoch,
    };
    _flushParking();
  }

  Future<void> _flushParking() async {
    final payload = _parkingPending;
    if (_sending || _stopped || payload == null) return;
    _sending = true;
    try {
      final res = await http
          .post(Uri.parse('$_apiUrl/api/tracking/parking'), headers: _headers, body: jsonEncode(payload))
          .timeout(const Duration(seconds: 30));
      final body = _decode(res.body);

      if (res.statusCode >= 200 && res.statusCode < 300) {
        if (identical(_parkingPending, payload)) _parkingPending = null;
        final parking = body['parking'];
        final dist = parking is Map && parking['distanceM'] is num ? (parking['distanceM'] as num).toDouble() : null;
        _toMain({'type': 'parkingAck', 'ok': true, if (dist != null) 'distanceM': dist});
        if (body['parked'] == true) {
          await _finishParking({'type': 'parked', 'name': _parkingName});
        } else if (body['stop'] == true) {
          await _finishParking({'type': 'parkingStopped'});
        }
        return;
      }
      if (res.statusCode >= 500 || res.statusCode == 429) return; // keep it, retry on the next tick

      if (identical(_parkingPending, payload)) _parkingPending = null;
      final message = _errorMessage(body, 'Parking update rejected by server.');
      if (res.statusCode == 400 || res.statusCode == 422) {
        _toMain({'type': 'parkingAck', 'ok': false, 'message': message}); // bad point: skip it
      } else {
        // Logged out, or the bus is no longer on its way to parking: nothing more to do.
        await _finishParking({'type': 'parkingStopped', 'message': message});
      }
    } catch (_) {
      // offline / timeout: keep the latest point and try again
    } finally {
      _sending = false;
    }
  }

  Future<void> _finishParking(Map<String, dynamic> msg) async {
    if (_stopped) return;
    _stopped = true;
    _toMain(msg);
    await TrackingKeys.clearParking();
    await FlutterForegroundTask.stopService();
  }

  /// "Main Parking · 1.2 km" in the notification (at most every 10 s).
  void _parkingNotification(double? meters) {
    if (!_gpsOn) return;
    final now = DateTime.now();
    if (_lastNotifUpdate != null && now.difference(_lastNotifUpdate!) < const Duration(seconds: 10)) return;
    _lastNotifUpdate = now;
    FlutterForegroundTask.updateService(
      notificationTitle: _parkingTitle,
      notificationText: meters == null ? _parkingName : '$_parkingName · ${_distanceText(meters)}',
    );
  }

  // ============================== signals ==============================

  void _queueSignal(String kind, Position? at) {
    if (_busId == null || _apiUrl == null || _token == null) return;
    _signals.add(_Signal(_signalPayload(kind, at)));
    while (_signals.length > 10) {
      _signals.removeAt(0);
    }
    _flushSignals();
  }

  Map<String, dynamic> _signalPayload(String kind, Position? at) => {
        'busId': _busId,
        if (_tripId != null) 'tripId': _tripId,
        'kind': kind,
        if (at != null) 'latitude': at.latitude,
        if (at != null) 'longitude': at.longitude,
      };

  /// Sends queued GPS on/off signals in order; a failed one is retried on the next repeat event.
  Future<void> _flushSignals() async {
    if (_sendingSignals || _signals.isEmpty) return;
    _sendingSignals = true;
    try {
      while (_signals.isNotEmpty) {
        final item = _signals.first;
        final r = await _postSignal(item.payload);
        if (r == _Send.retryLater) {
          item.tries++;
          if (item.tries >= _maxSignalTries) {
            _signals.remove(item); // give up on this one
            continue;
          }
          break;
        }
        _signals.remove(item);
      }
    } finally {
      _sendingSignals = false;
    }
  }

  Future<_Send> _postSignal(Map<String, dynamic> payload, {Duration timeout = const Duration(seconds: 20)}) async {
    try {
      final res = await http
          .post(Uri.parse('$_apiUrl/api/tracking/signal'), headers: _headers, body: jsonEncode(payload))
          .timeout(timeout);
      if (res.statusCode >= 200 && res.statusCode < 300) return _Send.done;
      if (res.statusCode >= 500 || res.statusCode == 429) return _Send.retryLater;
      return _Send.done; // rejected (e.g. trip already ended): do not retry
    } catch (_) {
      return _Send.retryLater;
    }
  }

  // ============================== helpers ==============================

  Map<String, String> get _headers => {'Content-Type': 'application/json', 'Authorization': 'Bearer $_token'};

  static Map<String, dynamic> _decode(String raw) {
    try {
      final d = jsonDecode(raw);
      if (d is Map<String, dynamic>) return d;
    } catch (_) {}
    return <String, dynamic>{};
  }

  static String _errorMessage(Map<String, dynamic> body, String fallback) {
    final err = body['error'];
    if (err is Map && err['message'] is String) return err['message'] as String;
    return fallback;
  }

  static double? _num(Object? v) => v is num ? v.toDouble() : (v is String ? double.tryParse(v) : null);

  static String _distanceText(double m) => m < 1000 ? '${m.round()} m' : '${(m / 1000).toStringAsFixed(1)} km';

  Map<String, dynamic> _fixMap(Position p) => {
        'lat': p.latitude,
        'lng': p.longitude,
        'accuracy': p.accuracy,
        'speed': p.speed,
        'heading': p.heading,
        'ts': p.timestamp.millisecondsSinceEpoch,
      };

  void _toMain(Map<String, dynamic> msg) => FlutterForegroundTask.sendDataToMain(msg);

  /// Messages from the app (LocationTracker).
  @override
  void onReceiveData(Object data) {
    if (data is Map && data['type'] == 'ending') _endedByApp = true;
  }

  @override
  Future<void> onDestroy(DateTime timestamp, bool isTimeout) async {
    final wasStopped = _stopped;
    _stopped = true;
    await _sub?.cancel();
    _sub = null;
    await _serviceSub?.cancel();
    _serviceSub = null;

    // Tracking stopped while the trip is still running (service killed / force-stopped):
    // tell the transport office (best effort). A normal END TRIP removes TrackingKeys.tripId
    // before stopping the service, so it never gets here.
    final tripId = _tripId;
    if (_parkingMode || wasStopped || _endedByApp || tripId == null || _apiUrl == null || _token == null || _busId == null) return;
    int? saved;
    try {
      saved = await FlutterForegroundTask.getData<int>(key: TrackingKeys.tripId);
    } catch (_) {
      return;
    }
    if (saved != tripId) return; // trip ended, or the service was restarted for another trip
    await _postSignal(_signalPayload('APP_STOPPED', _lastFix), timeout: const Duration(seconds: 5));
  }
}

enum _Send { done, retryLater }

class _Signal {
  _Signal(this.payload);
  final Map<String, dynamic> payload;
  int tries = 0;
}

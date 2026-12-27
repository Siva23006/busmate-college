// Background GPS for a duty (trip), and for the "return to depot" run after it.
//
// Runs inside an Android foreground service (flutter_foreground_task) in its own Dart isolate,
// so the bus keeps sending its location when the screen is off, when the crew member opens
// another app, and even when BusMate is swiped away from the recent-apps list.
//
// Battery and low network:
//  - Adaptive GPS. Moving: high accuracy, every ~5 s / 10 m. Standing (speed < 1 m/s for a
//    minute, or no new fix for a minute): balanced (network) accuracy every ~30 s, and a small
//    heartbeat every 60 s so the bus is not shown offline (the server's limit is 180 s). Back to
//    high accuracy as soon as the bus moves (speed > 2 m/s or > 30 m from where it stopped).
//  - Batched uploads. Points are collected and sent together with POST /tracking/batch about
//    every 15 s (one radio wake-up instead of one per point). The first point goes at once.
//  - Offline. Unsent points stay queued (max ~1500; when full every other point is dropped), are
//    saved with saveData so they survive a service restart, and are retried with a back-off
//    (15 s, 30 s, 60 s, then every 2 min) and as soon as the network comes back.
//  - Tickets queued by the conductor (TicketQueue) are uploaded from here too, so they go even
//    with the screen off.
//  - Driving behaviour (driver's phone only): the motion sensor is read only while the bus is
//    moving above 15 km/h; sudden braking / acceleration is sent with POST /crew/driving-events.
//
// Two modes (TrackingKeys.mode):
//  - trip:    the running duty.
//  - parking: after the trip ends outside the depot parking area. POST /api/tracking/parking
//             until the server says parked / stop, then the service ends.
//
// Location switched off / on is reported to the depot (/api/tracking/signal), and so is the
// service being destroyed while a trip is still running (APP_STOPPED).
import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:sensors_plus/sensors_plus.dart';

import 'location_alarm.dart';
import 'ticket_queue.dart';

/// Keys shared between the app and the background task (FlutterForegroundTask.saveData).
class TrackingKeys {
  static const apiUrl = 'bm_api_url';
  static const token = 'bm_token';
  static const busId = 'bm_bus_id';
  static const tripId = 'bm_trip_id';

  /// DRIVER | CONDUCTOR (only the driver's phone measures driving behaviour).
  static const crewRole = 'bm_crew_role';

  /// Unsent GPS points: JSON {tripId, points: [...]}.
  static const pointQueue = 'bm_point_queue';

  /// Unsent driving events: JSON {tripId, events: [...]}.
  static const eventQueue = 'bm_event_queue';

  /// [modeTrip] (default when missing) or [modeParking].
  static const mode = 'bm_mode';
  static const parkingName = 'bm_parking_name';
  static const parkingLat = 'bm_parking_lat';
  static const parkingLng = 'bm_parking_lng';
  static const parkingRadius = 'bm_parking_radius';

  static const modeTrip = 'trip';
  static const modeParking = 'parking';

  /// Forgets the "return to depot" run (does not stop the service).
  static Future<void> clearParking() async {
    for (final k in const [mode, parkingName, parkingLat, parkingLng, parkingRadius]) {
      try {
        await FlutterForegroundTask.removeData(key: k);
      } catch (_) {}
    }
  }

  /// Forgets unsent GPS points and driving events (the trip is over).
  static Future<void> clearTripQueues() async {
    for (final k in const [pointQueue, eventQueue]) {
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
  // ---- upload ----
  /// Points are sent together this long after the oldest unsent one was taken.
  static const _batchEvery = Duration(seconds: 10);
  static const _maxBatch = 300; // server limit per request
  static const _maxPoints = 1500;
  static const _backoff = [Duration(seconds: 15), Duration(seconds: 30), Duration(seconds: 60), Duration(minutes: 2)];
  static const _persistEvery = Duration(seconds: 30);

  // ---- adaptive GPS ----
  /// Below this speed (m/s) for [_stationaryAfter] = standing.
  static const _slowSpeed = 1.0;
  static const _stationaryAfter = Duration(seconds: 60);

  /// Standing -> moving when faster than this (m/s) or farther than [_wakeMeters].
  static const _wakeSpeed = 2.0;
  static const _wakeMeters = 30.0;
  static const _heartbeatEvery = Duration(seconds: 30);

  /// No GPS fix at all for this long: ask the GPS once for a fresh reading.
  static const _refreshAfter = Duration(seconds: 90);
  static const _refreshAttemptEvery = Duration(seconds: 60);

  /// Heartbeats repeat the last fix only while it is this fresh.
  static const _heartbeatMaxFixAge = Duration(minutes: 10);

  // ---- tickets ----
  static const _ticketCheckEvery = Duration(seconds: 20);

  // ---- driving behaviour ----
  static const _harshMinKmh = 15.0;
  static const _harshThreshold = 4.0; // m/s²
  static const _harshSamples = 3;
  static const _harshGap = Duration(seconds: 10);
  static const _maxEvents = 200;

  /// Parking mode: send when moved [_parkingSendMeters] or this long after the last send.
  static const _parkingSendEvery = Duration(seconds: 30);
  static const _parkingSendMeters = 25.0;

  /// A failed GPS on/off signal is retried on each 10 s repeat event, up to this many times.
  static const _maxSignalTries = 12;

  /// One-shot GPS reading when there has been no fix for a while.
  static const _oneShot = LocationSettings(accuracy: LocationAccuracy.best, timeLimit: Duration(seconds: 10));

  static const _tripTitle = 'BusMate: on duty';
  static const _tripText = 'Sharing the bus location with the depot and passengers.';
  static const _parkingTitle = 'BusMate: return to depot';

  String? _apiUrl;
  String? _token;
  int? _busId;
  int? _tripId;
  bool _isDriver = true;

  // Parking mode.
  bool _parkingMode = false;
  String _parkingName = 'Depot parking';
  double? _parkingLat;
  double? _parkingLng;
  Map<String, dynamic>? _parkingPending; // only the latest point is kept
  Position? _lastParkingSentFix;
  DateTime? _lastParkingSentAt;

  StreamSubscription<Position>? _sub;
  StreamSubscription<ServiceStatus>? _serviceSub;
  StreamSubscription<List<ConnectivityResult>>? _connSub;
  StreamSubscription<UserAccelerometerEvent>? _accelSub;
  final List<_Signal> _signals = [];
  bool _sendingSignals = false;
  bool _refreshing = false;
  bool _stopped = false;

  /// The app ended the duty on purpose (END / LEAVE DUTY / logout): no APP_STOPPED signal.
  bool _endedByApp = false;
  bool _gpsOn = true;

  /// Rings when Location stays off for 5 minutes during a duty (driver and conductor phones).
  final _locationAlarm = LocationAlarm();
  bool _checkingLocation = false;

  Position? _lastFix;
  DateTime? _lastFixAt;
  DateTime? _lastNotifUpdate;
  DateTime? _lastRefreshAttempt;

  // Point queue (oldest first).
  final List<Map<String, dynamic>> _points = [];
  DateTime? _pendingSince;
  bool _sending = false;
  bool _sentFirst = false;
  int _failures = 0;
  DateTime? _nextTryAt;
  bool _offline = false;
  bool _pointsDirty = false;
  bool _hasPersisted = false; // a saved copy exists in storage
  DateTime? _lastPersist;

  // Adaptive GPS.
  bool _stationary = false;
  DateTime? _slowSince;
  Position? _anchor; // where the bus stopped (high-accuracy fix)
  DateTime? _lastHeartbeatAt;
  double? _lastSpeedMps;
  final List<(DateTime, double)> _speeds = [];

  // Driving events.
  final List<Map<String, dynamic>> _events = [];
  bool _sendingEvents = false;
  bool _sensorsFailed = false;
  int _overCount = 0;
  double _peak = 0;
  DateTime? _lastHarshAt;
  _PendingHarsh? _pendingHarsh;

  // Tickets.
  bool _sendingTickets = false;
  int _ticketFailures = 0;
  DateTime? _ticketNextTry;
  DateTime? _lastTicketCheck;

  @override
  Future<void> onStart(DateTime timestamp, TaskStarter starter) async {
    _apiUrl = await FlutterForegroundTask.getData<String>(key: TrackingKeys.apiUrl);
    _token = await FlutterForegroundTask.getData<String>(key: TrackingKeys.token);
    _busId = await FlutterForegroundTask.getData<int>(key: TrackingKeys.busId);
    _isDriver = await FlutterForegroundTask.getData<String>(key: TrackingKeys.crewRole) != 'CONDUCTOR';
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
      // restartService keeps the old notification (e.g. "return to depot"): show the duty one.
      FlutterForegroundTask.updateService(notificationTitle: _tripTitle, notificationText: _tripText);
      await _loadPersisted();
      _listenConnectivity();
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

  /// (Re)starts the position stream with the settings for the current state (moving / standing).
  /// Called at start, when Location comes back on, when the state changes, and from onRepeatEvent
  /// if the stream ended.
  void _subscribe() {
    if (_stopped) return;
    final old = _sub;
    _sub = null;
    old?.cancel();

    final moving = _parkingMode || !_stationary;
    final LocationSettings settings;
    if (defaultTargetPlatform == TargetPlatform.android) {
      settings = moving
          // Moving: best GPS accuracy (fused GPS + sensors), a fix every 4 s or 5 m.
          ? AndroidSettings(accuracy: LocationAccuracy.bestForNavigation, distanceFilter: 5, intervalDuration: const Duration(seconds: 4))
          // Standing: still real GPS (Wi-Fi / cell positions can be 100 m off and make the bus "jump"),
          // but only one fix every 20 s, which keeps the GPS chip mostly asleep.
          : AndroidSettings(accuracy: LocationAccuracy.high, distanceFilter: 0, intervalDuration: const Duration(seconds: 20));
    } else {
      settings = moving
          ? const LocationSettings(accuracy: LocationAccuracy.bestForNavigation, distanceFilter: 5)
          : const LocationSettings(accuracy: LocationAccuracy.high, distanceFilter: 20);
    }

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
        notificationText: 'Turn Location on. The depot has been told. An alarm rings after 5 min.',
      );
    }
  }

  void _onPosition(Position p) {
    if (_stopped) return;
    if (p.isMocked) {
      _toMain({'type': 'mock'}); // never send fake GPS
      return;
    }
    final now = DateTime.now();
    _lastFix = p;
    _lastFixAt = now;
    // A real fix means Location is on (in case the on/off event was missed).
    if (!_gpsOn) _onGpsChanged(true, resubscribe: false);

    if (_parkingMode) {
      _onParkingPosition(p);
      return;
    }

    _toMain({'type': 'fix', ..._fixMap(p)});

    final double? speed = p.speed >= 0 ? p.speed : null;
    if (speed != null) {
      _lastSpeedMps = speed;
      _speeds.add((now, speed));
      _speeds.removeWhere((s) => now.difference(s.$1) > const Duration(seconds: 20));
    }
    final pending = _pendingHarsh;
    if (pending != null && now.difference(pending.at) >= const Duration(milliseconds: 1500)) _finishHarsh(speed);

    if (_stationary) {
      // Standing: these are low-power fixes. Wake up when the bus clearly moves.
      final anchor = _anchor;
      final moved = anchor == null ? 0.0 : Geolocator.distanceBetween(anchor.latitude, anchor.longitude, p.latitude, p.longitude);
      if ((speed != null && speed > _wakeSpeed) || moved > math.max(_wakeMeters, p.accuracy)) {
        _setStationary(false);
        _enqueue(p, p.timestamp, flushNow: true);
      }
      return; // a standing bus is reported by the heartbeat (onRepeatEvent)
    }

    _enqueue(p, p.timestamp);
    if (speed != null && speed < _slowSpeed) {
      _slowSince ??= now;
    } else if (speed != null) {
      _slowSince = null;
    }
    if (_slowSince != null && now.difference(_slowSince!) >= _stationaryAfter) {
      _setStationary(true);
    } else if (_isDriver && speed != null && speed * 3.6 > _harshMinKmh) {
      _startSensors();
    }
  }

  /// Moving <-> standing: changes the GPS settings and the motion sensor.
  void _setStationary(bool standing) {
    if (_parkingMode || standing == _stationary || _stopped) return;
    _stationary = standing;
    _slowSince = null;
    _lastNotifUpdate = null;
    if (standing) {
      _anchor = _lastFix;
      _lastHeartbeatAt = DateTime.now();
      _stopSensors(); // battery: no motion sensor while standing
      _flushPoints(); // nothing new will come for a while: send what we have now
    } else {
      _anchor = null;
    }
    _subscribe();
    _toMain({'type': 'mode', 'stationary': standing});
  }

  /// Every 10 s: retry signals, uploads and tickets; detect a standing bus; heartbeat.
  @override
  void onRepeatEvent(DateTime timestamp) {
    if (_stopped) return;
    _flushSignals();
    _watchLocation();
    if (_gpsOn && _sub == null) _subscribe();

    final now = DateTime.now();
    final fixAge = _lastFixAt == null ? null : now.difference(_lastFixAt!);
    if (_gpsOn && (fixAge == null || fixAge >= _refreshAfter)) _refreshFix();

    if (_parkingMode) {
      _parkingTick(fixAge);
      return;
    }

    final pending = _pendingHarsh;
    if (pending != null && now.difference(pending.at) > const Duration(seconds: 8)) _finishHarsh(null);

    // Moving, but no new fix for a minute (the distance filter is quiet): the bus is standing.
    if (!_stationary && fixAge != null && fixAge >= _stationaryAfter) _setStationary(true);

    // Heartbeat: same place, fresh time, so the bus is shown as stopped (not lost).
    final fix = _anchor ?? _lastFix;
    if (_stationary && _gpsOn && fix != null && fixAge != null && fixAge < _heartbeatMaxFixAge) {
      final since = _lastHeartbeatAt == null ? null : now.difference(_lastHeartbeatAt!);
      if (since == null || since >= _heartbeatEvery) {
        _lastHeartbeatAt = now;
        _enqueue(fix, now, stationary: true, flushNow: true);
      }
    }

    // Batch due (also retries after a failure once the back-off has passed).
    final since = _pendingSince;
    if (_points.isNotEmpty && since != null && now.difference(since) >= _batchEvery) {
      _flushPoints();
    } else if (_points.isEmpty && _events.isNotEmpty) {
      _flushEvents();
    }

    _maybeFlushTickets();

    if (_pointsDirty && (_lastPersist == null || now.difference(_lastPersist!) >= _persistEvery)) _persistPoints();
  }

  /// Asks the phone itself whether Location is on (an on/off event can be missed) and rings after 5 min off.
  Future<void> _watchLocation() async {
    if (_checkingLocation) return;
    _checkingLocation = true;
    try {
      final on = await Geolocator.isLocationServiceEnabled().timeout(const Duration(seconds: 5));
      if (_stopped) return;
      _onGpsChanged(on);
    } catch (_) {/* keep the last known state */} finally {
      _checkingLocation = false;
    }
    if (_stopped || _endedByApp) return;
    final minutes = await _locationAlarm.tick(_gpsOn);
    if (minutes != null) {
      FlutterForegroundTask.updateService(
        notificationTitle: 'BusMate: Location is OFF for $minutes min',
        notificationText: 'Turn Location on now. Passengers cannot see your bus.',
      );
    }
  }

  /// One fresh GPS reading when there has been no fix for a while.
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

  // ============================== trip mode: points ==============================

  void _enqueue(Position p, DateTime ts, {bool stationary = false, bool flushNow = false}) {
    final now = DateTime.now();
    if (_points.isEmpty) _pendingSince = now;
    _points.add({
      'latitude': p.latitude,
      'longitude': p.longitude,
      'accuracy': p.accuracy >= 0 ? p.accuracy : null,
      'speed': stationary ? 0 : (p.speed >= 0 && p.speed <= 100 ? p.speed : null),
      'heading': (p.heading >= 0 && p.heading <= 360) ? p.heading : null,
      'timestamp': ts.millisecondsSinceEpoch,
    });
    _pointsDirty = true;
    if (_points.length > _maxPoints) _thin();
    final since = _pendingSince;
    if (!_sentFirst || flushNow || (since != null && now.difference(since) >= _batchEvery)) _flushPoints();
  }

  /// Queue full (very long outage): drop every other point, keeping the newest.
  void _thin() {
    final kept = <Map<String, dynamic>>[];
    for (var i = 0; i < _points.length; i++) {
      if (i.isEven || i == _points.length - 1) kept.add(_points[i]);
    }
    _points
      ..clear()
      ..addAll(kept);
  }

  /// Sends the queued points in batches of up to 300 (respects the back-off unless [force]).
  Future<void> _flushPoints({bool force = false}) async {
    if (_sending || _stopped || _points.isEmpty || _tripId == null) return;
    final start = DateTime.now();
    final next = _nextTryAt;
    if (!force && next != null && start.isBefore(next)) return;
    _sending = true;
    var ok = true;
    try {
      while (_points.isNotEmpty && !_stopped) {
        final batch = _points.take(_maxBatch).toList();
        final r = await _postBatch(batch);
        if (r == _Send.retryLater) {
          ok = false;
          break;
        }
        final sent = Set<Map<String, dynamic>>.identity()..addAll(batch);
        _points.removeWhere(sent.contains);
        if (r == _Send.stop) return;
      }
    } finally {
      _sending = false;
    }
    if (_stopped) return;

    if (ok) {
      _failures = 0;
      _nextTryAt = null;
      _sentFirst = true;
      _pendingSince = _points.isEmpty ? null : DateTime.now();
      if (_offline) {
        _offline = false;
        _lastNotifUpdate = null;
        if (_gpsOn) FlutterForegroundTask.updateService(notificationTitle: _tripTitle, notificationText: _tripText);
      }
      _persistPoints();
      // The network works: send what else is waiting.
      _flushEvents();
      _maybeFlushTickets(force: true);
    } else {
      _failures++;
      _nextTryAt = DateTime.now().add(_backoff[math.min(_failures - 1, _backoff.length - 1)]);
      _offline = true;
      _persistPoints();
      if (_gpsOn) {
        FlutterForegroundTask.updateService(
          notificationTitle: _tripTitle,
          notificationText: 'Offline — ${_points.length} points saved',
        );
      }
    }
    _toMain({'type': 'queue', 'queued': _points.length, 'offline': _offline});
  }

  Future<_Send> _postBatch(List<Map<String, dynamic>> batch) async {
    try {
      final res = await http
          .post(
            Uri.parse('$_apiUrl/api/tracking/batch'),
            headers: _headers,
            body: jsonEncode({'busId': _busId, 'tripId': _tripId, 'points': batch}),
          )
          .timeout(const Duration(seconds: 30));
      final body = _decode(res.body);

      if (res.statusCode >= 200 && res.statusCode < 300) {
        _toMain({'type': 'ack', 'ok': true, ...body});
        _updateNotification(body['eta']);
        return _Send.done;
      }
      if (res.statusCode >= 500 || res.statusCode == 429 || res.statusCode == 408) return _Send.retryLater;

      final message = _errorMessage(body, 'Location rejected by server.');
      if (res.statusCode == 401 || res.statusCode == 403 || message.contains('No active trip')) {
        // Duty ended elsewhere (driver ended the trip, depot, logged out): stop tracking.
        await _stopTrip(message);
        return _Send.stop;
      }
      _toMain({'type': 'ack', 'ok': false, 'message': message});
      return _Send.done; // a rejected batch must not block the queue
    } catch (_) {
      return _Send.retryLater; // offline / timeout: keep it and try again
    }
  }

  Future<void> _stopTrip(String message) async {
    if (_stopped) return;
    _stopped = true;
    _stopSensors();
    try {
      await FlutterForegroundTask.removeData(key: TrackingKeys.tripId); // not an "app stopped" case
    } catch (_) {}
    await TrackingKeys.clearTripQueues();
    _toMain({'type': 'stopped', 'message': message});
    await FlutterForegroundTask.stopService();
  }

  /// Shows "Next: Poonamallee · 4 min" in the notification (at most every 30 s).
  void _updateNotification(Object? eta) {
    if (eta is! Map || !_gpsOn || _offline) return;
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

  /// Saves unsent points (and driving events) so a restarted service can send them.
  Future<void> _persistPoints() async {
    _pointsDirty = false;
    _lastPersist = DateTime.now();
    try {
      if (_points.isEmpty) {
        if (!_hasPersisted) return; // nothing saved: no disk write
        await FlutterForegroundTask.removeData(key: TrackingKeys.pointQueue);
        _hasPersisted = false;
      } else {
        await FlutterForegroundTask.saveData(
          key: TrackingKeys.pointQueue,
          value: jsonEncode({'tripId': _tripId, 'points': _points}),
        );
        _hasPersisted = true;
      }
    } catch (_) {}
  }

  Future<void> _persistEvents() async {
    try {
      if (_events.isEmpty) {
        await FlutterForegroundTask.removeData(key: TrackingKeys.eventQueue);
      } else {
        await FlutterForegroundTask.saveData(
          key: TrackingKeys.eventQueue,
          value: jsonEncode({'tripId': _tripId, 'events': _events}),
        );
      }
    } catch (_) {}
  }

  /// Points / events saved by an earlier run of the service for this same trip.
  Future<void> _loadPersisted() async {
    try {
      final raw = await FlutterForegroundTask.getData<String>(key: TrackingKeys.pointQueue);
      if (raw != null && raw.isNotEmpty) {
        _hasPersisted = true;
        final d = jsonDecode(raw);
        if (d is Map && d['tripId'] == _tripId && d['points'] is List) {
          _points.addAll((d['points'] as List).whereType<Map>().map((m) => Map<String, dynamic>.from(m)));
          if (_points.length > _maxPoints) _thin();
          if (_points.isNotEmpty) _pendingSince = DateTime.now().subtract(_batchEvery); // send soon
        }
      }
    } catch (_) {}
    try {
      final raw = await FlutterForegroundTask.getData<String>(key: TrackingKeys.eventQueue);
      if (raw != null && raw.isNotEmpty) {
        final d = jsonDecode(raw);
        if (d is Map && d['tripId'] == _tripId && d['events'] is List) {
          _events.addAll((d['events'] as List).whereType<Map>().map((m) => Map<String, dynamic>.from(m)));
        }
      }
    } catch (_) {}
  }

  /// Retry at once when the phone gets a network again.
  void _listenConnectivity() {
    try {
      _connSub = Connectivity().onConnectivityChanged.listen(
        (results) {
          if (!results.contains(ConnectivityResult.none)) _onNetworkBack();
        },
        onError: (Object _) {},
      );
    } catch (_) {
      _connSub = null; // the app also tells us (netBack)
    }
  }

  void _onNetworkBack() {
    if (_stopped || _parkingMode) return;
    _nextTryAt = null;
    _ticketNextTry = null;
    _flushPoints(force: true);
    if (_points.isEmpty) _flushEvents();
    _maybeFlushTickets(force: true);
  }

  // ============================== trip mode: driving behaviour ==============================

  void _startSensors() {
    if (_accelSub != null || _sensorsFailed || _stopped || !_isDriver || _parkingMode) return;
    try {
      _accelSub = userAccelerometerEventStream(samplingPeriod: SensorInterval.normalInterval).listen(
        _onAccel,
        onError: (Object _) {
          // No motion sensor on this phone: do not try again.
          _sensorsFailed = true;
          _stopSensors();
        },
        cancelOnError: true,
      );
    } catch (_) {
      _sensorsFailed = true;
      _accelSub = null;
    }
  }

  void _stopSensors() {
    final s = _accelSub;
    _accelSub = null;
    s?.cancel();
    _overCount = 0;
    _peak = 0;
  }

  void _onAccel(UserAccelerometerEvent e) {
    final speed = _lastSpeedMps;
    if (_stopped || _stationary || speed == null || speed * 3.6 <= _harshMinKmh) {
      _overCount = 0;
      _peak = 0;
      return;
    }
    final m = math.sqrt(e.x * e.x + e.y * e.y + e.z * e.z);
    if (m > _harshThreshold) {
      _overCount++;
      if (m > _peak) _peak = m;
      if (_overCount >= _harshSamples) {
        final peak = _peak;
        _overCount = 0;
        _peak = 0;
        _onHarsh(peak);
      }
    } else {
      _overCount = 0;
      _peak = 0;
    }
  }

  /// A jolt was felt: it is classified (braking or accelerating) when the next GPS speed arrives.
  void _onHarsh(double value) {
    final now = DateTime.now();
    if (_pendingHarsh != null) return;
    if (_lastHarshAt != null && now.difference(_lastHarshAt!) < _harshGap) return; // at most one per 10 s
    _lastHarshAt = now;
    final fix = _lastFix;
    _pendingHarsh = _PendingHarsh(
      value: value,
      speedBefore: _speedBefore(now),
      at: now,
      latitude: fix?.latitude,
      longitude: fix?.longitude,
    );
  }

  /// GPS speed about 2 s before [at] (m/s).
  double? _speedBefore(DateTime at) {
    double? best;
    for (final s in _speeds) {
      if (at.difference(s.$1) >= const Duration(seconds: 2)) best = s.$2;
    }
    return best ?? (_speeds.isNotEmpty ? _speeds.first.$2 : _lastSpeedMps);
  }

  /// HARSH_BRAKE when the GPS speed dropped, else HARSH_ACCEL.
  void _finishHarsh(double? speedAfter) {
    final h = _pendingHarsh;
    if (h == null) return;
    _pendingHarsh = null;
    final after = speedAfter ?? _lastSpeedMps;
    final before = h.speedBefore;
    final brake = before != null && after != null && after < before;
    final type = brake ? 'HARSH_BRAKE' : 'HARSH_ACCEL';
    final kmh = before ?? after;
    _events.add({
      'type': type,
      'value': double.parse(math.min(h.value, 100.0).toStringAsFixed(1)),
      if (kmh != null) 'speedKmh': math.min(kmh * 3.6, 250.0).round(),
      if (h.latitude != null) 'latitude': h.latitude,
      if (h.longitude != null) 'longitude': h.longitude,
      'at': h.at.toUtc().toIso8601String(),
    });
    while (_events.length > _maxEvents) {
      _events.removeAt(0);
    }
    _persistEvents();
    _toMain({'type': 'harsh', 'kind': type});
    // Sent together with the next point upload (see _flushPoints).
  }

  Future<void> _flushEvents() async {
    if (_sendingEvents || _events.isEmpty || _stopped || _tripId == null) return;
    final next = _nextTryAt;
    if (next != null && DateTime.now().isBefore(next)) return; // offline: wait for the back-off
    _sendingEvents = true;
    try {
      final batch = _events.take(100).toList(); // server limit per request
      final res = await http
          .post(
            Uri.parse('$_apiUrl/api/crew/driving-events'),
            headers: _headers,
            body: jsonEncode({'tripId': _tripId, 'events': batch}),
          )
          .timeout(const Duration(seconds: 20));
      final retry = res.statusCode >= 500 || res.statusCode == 429 || res.statusCode == 408;
      if (!retry) {
        // Stored, or rejected (bad data / trip over): either way not sent again.
        final sent = Set<Map<String, dynamic>>.identity()..addAll(batch);
        _events.removeWhere(sent.contains);
        await _persistEvents();
      }
    } catch (_) {
      // offline: kept for the next upload
    } finally {
      _sendingEvents = false;
    }
  }

  // ============================== tickets ==============================

  /// Uploads tickets queued by the screen (TicketQueue), every ~20 s and after a good upload.
  Future<void> _maybeFlushTickets({bool force = false}) async {
    if (_sendingTickets || _stopped || _apiUrl == null || _token == null) return;
    final now = DateTime.now();
    final next = _ticketNextTry;
    if (next != null && now.isBefore(next)) return;
    if (!force && _lastTicketCheck != null && now.difference(_lastTicketCheck!) < _ticketCheckEvery) return;
    _lastTicketCheck = now;
    _sendingTickets = true;
    try {
      final queued = await TicketQueue.load();
      if (queued.isEmpty) return;
      var failed = false;
      for (final entry in TicketQueue.byTrip(queued).entries) {
        final list = entry.value;
        for (var i = 0; i < list.length && !failed; i += TicketQueue.maxPerRequest) {
          final chunk = list.sublist(i, math.min(i + TicketQueue.maxPerRequest, list.length));
          if (await _postTickets(entry.key, chunk) == _Send.retryLater) failed = true;
        }
        if (failed) break;
      }
      if (failed) {
        _ticketFailures++;
        _ticketNextTry = DateTime.now().add(_backoff[math.min(_ticketFailures - 1, _backoff.length - 1)]);
      } else {
        _ticketFailures = 0;
        _ticketNextTry = null;
      }
    } catch (_) {
      // storage error: try again on a later tick
    } finally {
      _sendingTickets = false;
    }
  }

  Future<_Send> _postTickets(int tripId, List<Map<String, dynamic>> chunk) async {
    final ids = <String>{for (final t in chunk) '${t['clientId']}'};
    try {
      final res = await http
          .post(
            Uri.parse('$_apiUrl/api/crew/tickets'),
            headers: _headers,
            body: jsonEncode({'tripId': tripId, 'tickets': chunk.map(TicketQueue.wire).toList()}),
          )
          .timeout(const Duration(seconds: 30));
      final body = _decode(res.body);
      if (res.statusCode >= 200 && res.statusCode < 300) {
        await TicketQueue.remove(ids);
        _toMain({'type': 'ticketsSent', 'tripId': tripId, 'ids': ids.toList(), 'crowd': body['crowd']});
        return _Send.done;
      }
      if (res.statusCode >= 500 || res.statusCode == 429 || res.statusCode == 408 || res.statusCode == 401) {
        return _Send.retryLater;
      }
      // Rejected for good (e.g. the trip has already ended): they can never be stored.
      await TicketQueue.remove(ids);
      _toMain({
        'type': 'ticketsRejected',
        'tripId': tripId,
        'ids': ids.toList(),
        'message': _errorMessage(body, 'Tickets were rejected by the server.'),
      });
      return _Send.done;
    } catch (_) {
      return _Send.retryLater;
    }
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
    if (last == null || moved >= _parkingSendMeters || since == null || since >= _parkingSendEvery) {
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
      'speed': stationary ? 0 : (p.speed >= 0 && p.speed <= 100 ? p.speed : null),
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
        // Logged out, or the bus is no longer on its way to the depot: nothing more to do.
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

  /// "Depot parking · 1.2 km" in the notification (at most every 10 s).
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
    if (data is! Map) return;
    switch (data['type']) {
      case 'ending':
        _endedByApp = true;
        _stopSensors();
        _locationAlarm.clear();
      case 'netBack':
        _onNetworkBack();
      case 'flushTickets':
        _maybeFlushTickets(force: true);
    }
  }

  @override
  Future<void> onDestroy(DateTime timestamp, bool isTimeout) async {
    final wasStopped = _stopped;
    _stopped = true;
    _stopSensors();
    await _sub?.cancel();
    _sub = null;
    await _serviceSub?.cancel();
    _serviceSub = null;
    await _connSub?.cancel();
    _connSub = null;
    await _locationAlarm.clear();

    if (_parkingMode || _endedByApp || wasStopped) return;
    // Killed while the trip runs: keep unsent points for the next start of the service.
    if (_points.isNotEmpty) await _persistPoints();
    if (_events.isNotEmpty) await _persistEvents();

    // Tracking stopped while the trip is still running (service killed / force-stopped):
    // tell the depot (best effort). A normal END / LEAVE DUTY removes TrackingKeys.tripId
    // before stopping the service, so it never gets here.
    final tripId = _tripId;
    if (tripId == null || _apiUrl == null || _token == null || _busId == null) return;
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

enum _Send { done, retryLater, stop }

class _Signal {
  _Signal(this.payload);
  final Map<String, dynamic> payload;
  int tries = 0;
}

class _PendingHarsh {
  _PendingHarsh({required this.value, required this.speedBefore, required this.at, this.latitude, this.longitude});
  final double value;
  final double? speedBefore;
  final DateTime at;
  final double? latitude;
  final double? longitude;
}

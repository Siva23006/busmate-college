import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';
import 'package:wakelock_plus/wakelock_plus.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../services/location_tracker.dart';

/// Driver's home data, the active trip, and the GPS tracker.
class TripProvider extends ChangeNotifier {
  TripProvider(this.api) : tracker = LocationTracker(api) {
    tracker.addListener(notifyListeners);
    // Trip ended on the server (e.g. by the admin): leave the trip screen.
    tracker.onStoppedByServer = () {
      activeTrip = null;
      notifyListeners();
      loadHome();
    };
    // Drive-to-parking finished by itself.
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
  }

  final ApiClient api;
  final LocationTracker tracker;

  DriverHome? home;
  bool loading = false;
  String? error;
  Trip? activeTrip;
  BusInfo? activeBus;
  Trip? lastCompleted;
  bool _starting = false;

  /// "Drive to parking" screen is shown while this is set (after END TRIP, or resumed from home).
  ParkingInfo? parkingTarget;
  int? parkingBusId;

  /// The bus reached its parking area: the parking screen shows "Parked".
  bool parkingDone = false;

  /// Parking tracking could not start (e.g. Location off): shown with a retry button.
  String? parkingError;

  /// Parking result of the last END TRIP (for the small "Parked" note on the summary).
  ParkingInfo? lastParking;

  /// The driver's recent trips (Trips tab). null = not loaded yet.
  List<Trip>? history;
  bool historyLoading = false;
  String? historyError;

  BusInfo? busById(int id) {
    for (final b in home?.buses ?? <BusInfo>[]) {
      if (b.id == id) return b;
    }
    return null;
  }

  Future<void> loadHome() async {
    loading = true;
    error = null;
    notifyListeners();
    try {
      final res = await api.get('/driver/home');
      home = DriverHome.fromJson(res);
      // Resume a trip that was active when the app was closed.
      final t = home!.activeTrip;
      if (t != null && !tracker.isRunning) {
        activeTrip = t;
        activeBus = busById(t.busId);
      } else if (t == null && !tracker.isRunning) {
        activeTrip = null;
      }
      // App reopened while the parking service is still running: show the parking screen again.
      if (activeTrip == null && parkingTarget == null && !tracker.parkingActive) {
        final bus = busToPark;
        final target = bus?.parking;
        if (bus != null && target != null && await LocationTracker.parkingServiceRunning()) {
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

  /// A bus of this driver that still has to drive to its parking area (parking_state TO_PARKING).
  BusInfo? get busToPark {
    for (final b in home?.buses ?? <BusInfo>[]) {
      if (b.mustDriveToParking && b.parking != null) return b;
    }
    return null;
  }

  Future<void> loadHistory() async {
    if (historyLoading) return;
    historyLoading = true;
    historyError = null;
    notifyListeners();
    try {
      final res = await api.get('/driver/trips');
      history = ((res['trips'] as List?) ?? const []).whereType<Map<String, dynamic>>().map(Trip.fromJson).toList();
    } on ApiException catch (e) {
      if (e.status == 404) {
        history = const <Trip>[]; // older server without trip history
      } else {
        historyError = e.message;
      }
    } finally {
      historyLoading = false;
      notifyListeners();
    }
  }

  /// Verifies GPS/permission first, then creates the trip on the server, then starts tracking.
  /// direction: toCollege (morning) or fromCollege (evening).
  Future<void> startTrip(BusInfo bus, String direction) async {
    await LocationTracker.ensureReady();
    _starting = true;
    try {
      final res = await api.post('/trips/start', {'busId': bus.id, 'direction': direction});
      _clearParking();
      final trip = Trip.fromJson(res['trip'] as Map<String, dynamic>);
      activeTrip = trip;
      activeBus = bus;
      notifyListeners();
      // The screen may turn off: tracking runs in a background service (saves battery).
      await tracker.start(busId: bus.id, tripId: trip.id, token: api.token!);
    } finally {
      _starting = false;
    }
  }

  /// Restart GPS for a trip that is already active on the server (after app restart).
  Future<void> resumeTracking() async {
    final trip = activeTrip;
    if (trip == null || tracker.isRunning || _starting) return;
    await tracker.start(busId: trip.busId, tripId: trip.id, token: api.token!);
  }

  Future<Trip> endTrip() async {
    final trip = activeTrip;
    if (trip == null) throw ApiException('No active trip.');
    final res = await api.post('/trips/end', {'tripId': trip.id});
    await tracker.stop();
    WakelockPlus.disable().catchError((_) {});
    final done = Trip.fromJson(res['trip'] as Map<String, dynamic>);
    final p = res['parking'];
    final parking = p is Map<String, dynamic> ? ParkingInfo.fromJson(p) : null;
    lastParking = parking;
    lastCompleted = done;
    activeTrip = null;
    history = null; // reload the Trips tab next time
    if (parking != null && parking.mustPark) {
      // The bus is not in its parking area: keep sharing the location until it gets there.
      parkingTarget = parking;
      parkingBusId = trip.busId;
      parkingDone = false;
      parkingError = null;
      notifyListeners();
      await startParking();
    }
    notifyListeners();
    loadHome();
    return done;
  }

  /// Starts (or restarts) the drive-to-parking tracking for [parkingTarget].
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
      parkingError = 'Could not start parking tracking. Try again.';
    }
    notifyListeners();
  }

  /// Home screen "Continue to parking": the bus is still TO_PARKING on the server.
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

  /// "I can't park now": the transport office gets a "Not parked" alert. Returns true when the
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

  /// Emergency alert to the transport office. Works with or without a running trip.
  /// [busId] is used when no trip is running (e.g. the bus selected on the home screen).
  Future<String> sendSos({String? note, int? busId}) async {
    final id = activeTrip?.busId ?? busId ?? activeBus?.id;
    double? lat;
    double? lng;
    final fix = tracker.lastFix ?? tracker.lastKnown;
    if (fix != null) {
      lat = fix.latitude;
      lng = fix.longitude;
    } else {
      // No trip running: the phone's last known spot is better than nothing (never blocks the SOS).
      try {
        final p = await Geolocator.getLastKnownPosition().timeout(const Duration(seconds: 3));
        if (p != null) {
          lat = p.latitude;
          lng = p.longitude;
        }
      } catch (_) {/* no permission / no fix: send without a location */}
    }
    final text = note?.trim() ?? '';
    final res = await api.post('/driver/sos', {
      if (id != null) 'busId': id,
      if (lat != null && lng != null) 'latitude': lat,
      if (lat != null && lng != null) 'longitude': lng,
      if (text.isNotEmpty) 'note': text,
    });
    return (res['message'] as String?) ?? 'SOS sent. The transport office has been alerted.';
  }

  /// Tell the students on this bus about a delay. kind: TRAFFIC | BREAKDOWN | LATE | OTHER.
  Future<String> sendDelay({required String kind, int? minutes, String? note}) async {
    final id = activeTrip?.busId ?? activeBus?.id;
    final text = note?.trim() ?? '';
    final res = await api.post('/driver/delay', {
      if (id != null) 'busId': id,
      'kind': kind,
      if (minutes != null) 'minutes': minutes.clamp(1, 180),
      if (text.isNotEmpty) 'note': text,
    });
    return (res['message'] as String?) ?? 'Sent to students.';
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
    activeTrip = null;
    activeBus = null;
    lastCompleted = null;
    lastParking = null;
    _clearParking();
    history = null;
    historyError = null;
    notifyListeners();
  }

  @override
  void dispose() {
    tracker.removeListener(notifyListeners);
    tracker.dispose();
    super.dispose();
  }
}

import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:geolocator/geolocator.dart';

import '../core/api_client.dart';
import '../core/config.dart';
import '../models/models.dart';
import '../utils/accuracy.dart';
import '../utils/format.dart';
import 'tracking_task.dart';

enum GpsState { connected, weak, unavailable }
enum NetState { connected, unstable, offline }

/// Why tracking could not start, in words a driver understands.
class TrackingStartException implements Exception {
  TrackingStartException(this.message, {this.canOpenSettings = false, this.isAppSettings = false});
  final String message;
  final bool canOpenSettings;
  final bool isAppSettings;
  @override
  String toString() => message;
}

/// One GPS reading as shown on screen. speed / heading are -1 when unknown.
class GpsFix {
  const GpsFix({required this.latitude, required this.longitude, required this.accuracy, this.speed = -1, this.heading = -1, required this.timestamp});
  final double latitude;
  final double longitude;
  final double accuracy;
  final double speed; // m/s
  final double heading; // degrees
  final DateTime timestamp;

  factory GpsFix.fromPosition(Position p) =>
      GpsFix(latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy, speed: p.speed, heading: p.heading, timestamp: p.timestamp);

  static GpsFix? fromMessage(Map m) {
    final lat = m['lat'], lng = m['lng'];
    if (lat is! num || lng is! num) return null;
    double d(Object? v, double fallback) => v is num ? v.toDouble() : fallback;
    final ts = m['ts'];
    return GpsFix(
      latitude: lat.toDouble(),
      longitude: lng.toDouble(),
      accuracy: d(m['accuracy'], 9999),
      speed: d(m['speed'], -1),
      heading: d(m['heading'], -1),
      timestamp: ts is int ? DateTime.fromMillisecondsSinceEpoch(ts) : DateTime.now(),
    );
  }
}

/// Screen-side view of duty tracking.
///
/// The GPS itself runs in a background service ([TrackingTaskHandler]) with an "On duty"
/// notification, so tracking continues with the screen off, in other apps, and after the
/// app is swiped away. This class starts/stops that service and shows what it reports.
class LocationTracker extends ChangeNotifier {
  LocationTracker(this.api);

  final ApiClient api;

  /// Called when the server ended tracking (trip finished elsewhere, or logged out).
  VoidCallback? onStoppedByServer;

  /// Crowd {onboard, level} from a tracking acknowledgement.
  void Function(Map crowd)? onAckCrowd;

  /// The background service uploaded queued tickets (ids) for [tripId].
  void Function(int? tripId, List<String> ids, Map? crowd)? onTicketsSent;

  /// The server refused queued tickets for good (e.g. the trip had already ended).
  void Function(int? tripId, List<String> ids, String? message)? onTicketsRejected;

  /// Sudden braking / acceleration felt by the driver's phone: HARSH_BRAKE | HARSH_ACCEL.
  void Function(String kind)? onHarsh;

  GpsFix? lastFix;
  DateTime? lastFixAt;

  /// First GPS fix of this trip: where the driver started (green START pin).
  GpsFix? startFix;

  /// Phone's last known position, shown on the map until the first live fix arrives (never sent).
  GpsFix? lastKnown;

  DateTime? startedAt;
  DateTime? lastAckAt;
  int sentCount = 0;
  int queuedCount = 0;
  bool mockDetected = false;
  bool hasConnectivity = true;
  String? lastServerMessage;

  String? nextStopName;
  int? nextStopId;
  bool nextStopKnown = false;
  int? nextStopEtaSeconds;
  int? nextStopMeters;
  int? destinationEtaSeconds;
  int stopsPassed = 0;
  int stopsTotal = 0;

  /// Speed limit for this bus, from the server (admin setting).
  int? speedLimitKmh;

  /// Location (GPS) is switched off on the phone, as reported by the background service.
  bool gpsOff = false;

  /// The bus is standing: the service uses low-power location and sends a heartbeat.
  bool stationary = false;

  /// The last upload failed: points are kept on the phone and retried.
  bool offline = false;

  // ---- Return to depot (after the trip ends outside the depot parking area) ----

  /// Where the bus is going. Set while [parkingActive].
  ParkingInfo? parking;

  /// The background service is running in parking mode for this screen.
  bool parkingActive = false;

  /// Live distance to the parking area (metres).
  double? parkingDistanceM;
  GpsFix? parkingFix;

  /// The server said the bus is inside its parking area (the service has stopped itself).
  VoidCallback? onParked;

  /// The service stopped parking mode without parking (server said stop, or logged out).
  void Function(String? message)? onParkingStopped;

  int? _tripId;
  bool _listening = false;
  StreamSubscription<List<ConnectivityResult>>? _connSub;
  Timer? _ticker;

  bool get isRunning => _tripId != null;

  /// When the server last accepted a point from this phone.
  DateTime? lastSentAt;

  GpsState get gpsState {
    // Standing bus: low-power fixes come only about every 30 s.
    final staleAfter = stationary ? const Duration(seconds: 75) : AppConfig.gpsStaleAfter;
    if (lastFixAt == null || DateTime.now().difference(lastFixAt!) > staleAfter) return GpsState.unavailable;
    final level = accuracyLevel(lastFix?.accuracy);
    return (level == AccuracyLevel.poor || level == AccuracyLevel.fair) ? GpsState.weak : GpsState.connected;
  }

  NetState get netState {
    if (!hasConnectivity) return NetState.offline;
    // Uploads go every ~15 s while moving and every 60 s while standing: allow a bit more.
    final ackFresh = lastAckAt != null && DateTime.now().difference(lastAckAt!) < const Duration(seconds: 100);
    if (offline && queuedCount > 0) return NetState.unstable;
    if (isRunning && sentCount > 0 && !ackFresh) return NetState.unstable;
    return NetState.connected;
  }

  int get secondsWithoutFix => lastFix != null || startedAt == null ? 0 : DateTime.now().difference(startedAt!).inSeconds;

  /// Permission, GPS on, notification permission and the "don't kill me" battery setting.
  static Future<void> ensureReady() async {
    if (!await Geolocator.isLocationServiceEnabled()) {
      throw TrackingStartException('GPS is turned off. Turn on Location to start duty.', canOpenSettings: true);
    }
    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) permission = await Geolocator.requestPermission();
    if (permission == LocationPermission.denied) {
      throw TrackingStartException('Location permission is needed to share the bus position with passengers and the depot.');
    }
    if (permission == LocationPermission.deniedForever) {
      throw TrackingStartException('Location permission is blocked. Allow it in App settings > Permissions > Location.',
          canOpenSettings: true, isAppSettings: true);
    }
    if (defaultTargetPlatform == TargetPlatform.android) {
      try {
        // The "On duty" notification is what keeps tracking alive in the background.
        if (await FlutterForegroundTask.checkNotificationPermission() != NotificationPermission.granted) {
          await FlutterForegroundTask.requestNotificationPermission();
        }
        // Stops the phone's battery saver from killing tracking during a long duty.
        if (!await FlutterForegroundTask.isIgnoringBatteryOptimizations) {
          await FlutterForegroundTask.requestIgnoreBatteryOptimization();
        }
      } catch (_) {/* not fatal: tracking still works while the app is open */}
    }
  }

  static void _initService() {
    FlutterForegroundTask.init(
      androidNotificationOptions: AndroidNotificationOptions(
        channelId: 'busmate_trip',
        channelName: 'Duty tracking',
        channelDescription: 'Shown while you are on duty and the bus location is being shared.',
        onlyAlertOnce: true,
      ),
      iosNotificationOptions: const IOSNotificationOptions(showNotification: true, playSound: false),
      foregroundTaskOptions: ForegroundTaskOptions(
        eventAction: ForegroundTaskEventAction.repeat(10000), // checks / retries every 10 s (uploads are batched)
        autoRunOnBoot: false,
        allowWakeLock: true, // keeps the CPU (not the screen) awake while the trip runs
        allowWifiLock: false,
        stopWithTask: false, // keep tracking when the app is swiped away from recent apps
      ),
    );
  }

  Future<void> start({required int busId, required int tripId, required String token, required String crewRole}) async {
    await ensureReady();
    _tripId = tripId;
    _clearParkingState();
    gpsOff = false;
    stationary = false;
    offline = false;
    startedAt ??= DateTime.now();
    _reset();

    _initService();
    _listen();

    final running = await FlutterForegroundTask.isRunningService;
    final savedTrip = await FlutterForegroundTask.getData<int>(key: TrackingKeys.tripId);
    if (!(running && savedTrip == tripId)) {
      // Not yet tracking this trip in the background: (re)start the service for it.
      await FlutterForegroundTask.saveData(key: TrackingKeys.apiUrl, value: AppConfig.apiUrl);
      await FlutterForegroundTask.saveData(key: TrackingKeys.token, value: token);
      await FlutterForegroundTask.saveData(key: TrackingKeys.busId, value: busId);
      await FlutterForegroundTask.saveData(key: TrackingKeys.tripId, value: tripId);
      await FlutterForegroundTask.saveData(key: TrackingKeys.crewRole, value: crewRole);
      await TrackingKeys.clearParking();
      await FlutterForegroundTask.saveData(key: TrackingKeys.mode, value: TrackingKeys.modeTrip);
      final ServiceRequestResult result = running
          ? await FlutterForegroundTask.restartService()
          : await FlutterForegroundTask.startService(
              serviceId: 4242,
              serviceTypes: [ForegroundServiceTypes.location],
              notificationTitle: 'BusMate: on duty',
              notificationText: 'Sharing the bus location with the depot and passengers.',
              callback: startTrackingCallback,
            );
      if (result is ServiceRequestFailure) {
        _tripId = null;
        throw TrackingStartException('Could not start background tracking: ${result.error}');
      }
    }

    final initial = await Connectivity().checkConnectivity();
    hasConnectivity = !initial.contains(ConnectivityResult.none);
    await _connSub?.cancel();
    _connSub = Connectivity().onConnectivityChanged.listen((results) {
      final was = hasConnectivity;
      hasConnectivity = !results.contains(ConnectivityResult.none);
      // Network is back: the service retries its saved points and tickets right away.
      if (!was && hasConnectivity) {
        try {
          FlutterForegroundTask.sendDataToTask(const {'type': 'netBack'});
        } catch (_) {}
      }
      notifyListeners();
    });

    // Refresh "GPS stale / network unstable" labels while the screen is visible.
    _ticker?.cancel();
    _ticker = Timer.periodic(const Duration(seconds: 5), (_) => notifyListeners());
    notifyListeners();

    // Show the phone's last known spot right away (display only, never sent).
    try {
      final known = await Geolocator.getLastKnownPosition();
      if (known != null && lastFix == null) {
        lastKnown = GpsFix.fromPosition(known);
        notifyListeners();
      }
    } catch (_) {}
  }

  void _reset() {
    sentCount = 0;
    queuedCount = 0;
    mockDetected = false;
    lastServerMessage = null;
    nextStopName = null;
    nextStopId = null;
    nextStopKnown = false;
    nextStopEtaSeconds = null;
    nextStopMeters = null;
    destinationEtaSeconds = null;
    stopsPassed = 0;
    stopsTotal = 0;
  }

  void _listen() {
    if (_listening) return;
    FlutterForegroundTask.addTaskDataCallback(_onTaskData);
    _listening = true;
  }

  void _onTaskData(Object data) {
    if (data is! Map) return;
    if (parkingActive) {
      _onParkingData(data);
      return;
    }
    if (!isRunning) return;
    switch (data['type']) {
      case 'fix':
        final f = GpsFix.fromMessage(data);
        if (f == null) return;
        mockDetected = false;
        gpsOff = false;
        lastFix = f;
        lastFixAt = DateTime.now();
        startFix ??= f;
      case 'mock':
        mockDetected = true;
      case 'gpsOff':
        gpsOff = true;
      case 'gpsOn':
        gpsOff = false;
      case 'gpsError':
        lastServerMessage = data['message'] as String?;
      case 'queue':
        queuedCount = (data['queued'] as num?)?.toInt() ?? 0;
        offline = data['offline'] == true && queuedCount > 0;
      case 'mode':
        stationary = data['stationary'] == true;
      case 'ack':
        _handleAck(data);
      case 'harsh':
        final kind = data['kind'];
        if (kind is String) onHarsh?.call(kind);
      case 'ticketsSent':
        onTicketsSent?.call((data['tripId'] as num?)?.toInt(), _ids(data['ids']), data['crowd'] is Map ? data['crowd'] as Map : null);
      case 'ticketsRejected':
        onTicketsRejected?.call((data['tripId'] as num?)?.toInt(), _ids(data['ids']), data['message'] as String?);
      case 'stopped':
        lastServerMessage = data['message'] as String?;
        _tripId = null;
        onStoppedByServer?.call();
    }
    notifyListeners();
  }

  static List<String> _ids(Object? v) => v is List ? v.map((e) => '$e').toList() : const <String>[];

  /// Asks the service to upload queued tickets now (e.g. right after one was issued).
  static void requestTicketFlush() {
    try {
      FlutterForegroundTask.sendDataToTask(const {'type': 'flushTickets'});
    } catch (_) {}
  }

  /// Messages from the background service while it drives the bus to the depot.
  void _onParkingData(Map data) {
    switch (data['type']) {
      case 'parkingFix':
        final f = GpsFix.fromMessage(data);
        if (f != null) parkingFix = f;
        final d = data['distanceM'];
        if (d is num) parkingDistanceM = d.toDouble();
        mockDetected = false;
        gpsOff = false;
      case 'parkingAck':
        final serverM = data['distanceM'];
        // The phone's own live distance is newer; the server's is used until the first fix.
        if (serverM is num && parkingFix == null) parkingDistanceM = serverM.toDouble();
        lastServerMessage = data['ok'] == false ? data['message'] as String? : null;
      case 'mock':
        mockDetected = true;
      case 'gpsOff':
        gpsOff = true;
      case 'gpsOn':
        gpsOff = false;
      case 'parked':
        parkingActive = false;
        parkingDistanceM = 0;
        notifyListeners();
        onParked?.call();
        return;
      case 'parkingStopped':
        parkingActive = false;
        notifyListeners();
        onParkingStopped?.call(data['message'] as String?);
        return;
    }
    notifyListeners();
  }

  /// Starts the background service in "return to depot" mode (after the trip ends).
  Future<void> startParking({required int busId, required String token, required ParkingInfo target}) async {
    await ensureReady();
    _initService();
    _listen();
    parking = target;
    parkingDistanceM = target.distanceM;
    parkingFix = null;
    gpsOff = false;
    mockDetected = false;
    lastServerMessage = null;

    await FlutterForegroundTask.removeData(key: TrackingKeys.tripId); // never an "app stopped" trip
    await FlutterForegroundTask.saveData(key: TrackingKeys.apiUrl, value: AppConfig.apiUrl);
    await FlutterForegroundTask.saveData(key: TrackingKeys.token, value: token);
    await FlutterForegroundTask.saveData(key: TrackingKeys.busId, value: busId);
    await TrackingKeys.clearParking();
    await FlutterForegroundTask.saveData(key: TrackingKeys.mode, value: TrackingKeys.modeParking);
    await FlutterForegroundTask.saveData(key: TrackingKeys.parkingName, value: target.name);
    if (target.latitude != null && target.longitude != null) {
      await FlutterForegroundTask.saveData(key: TrackingKeys.parkingLat, value: target.latitude!);
      await FlutterForegroundTask.saveData(key: TrackingKeys.parkingLng, value: target.longitude!);
    }
    if (target.radiusM != null) await FlutterForegroundTask.saveData(key: TrackingKeys.parkingRadius, value: target.radiusM!);

    parkingActive = true;
    notifyListeners();
    final running = await FlutterForegroundTask.isRunningService;
    final ServiceRequestResult result = running
        ? await FlutterForegroundTask.restartService()
        : await FlutterForegroundTask.startService(
            serviceId: 4242,
            serviceTypes: [ForegroundServiceTypes.location],
            notificationTitle: 'BusMate: return to depot',
            notificationText: target.distanceM == null ? target.name : '${target.name} · ${distanceText(target.distanceM)}',
            callback: startTrackingCallback,
          );
    if (result is ServiceRequestFailure) {
      parkingActive = false;
      await TrackingKeys.clearParking();
      notifyListeners();
      throw TrackingStartException('Could not start return-to-depot tracking: ${result.error}');
    }
  }

  /// The parking service is already running (app reopened): just show what it reports.
  void attachParking(ParkingInfo target) {
    _listen();
    parking = target;
    parkingActive = true;
    parkingDistanceM ??= target.distanceM;
    notifyListeners();
  }

  /// Whether the background service is running in parking mode.
  static Future<bool> parkingServiceRunning() async {
    try {
      if (!await FlutterForegroundTask.isRunningService) return false;
      return await FlutterForegroundTask.getData<String>(key: TrackingKeys.mode) == TrackingKeys.modeParking;
    } catch (_) {
      return false;
    }
  }

  /// The bus of the running return-to-depot service, or null when it is not running.
  static Future<int?> parkingBusIdRunning() async {
    try {
      if (!await parkingServiceRunning()) return null;
      return await FlutterForegroundTask.getData<int>(key: TrackingKeys.busId);
    } catch (_) {
      return null;
    }
  }

  /// Stops parking mode (driver gave up, or done).
  Future<void> stopParking() async {
    _clearParkingState();
    try {
      final parkingMode = await parkingServiceRunning();
      await TrackingKeys.clearParking();
      if (parkingMode) await FlutterForegroundTask.stopService();
    } catch (_) {}
    notifyListeners();
  }

  void _clearParkingState() {
    parking = null;
    parkingActive = false;
    parkingDistanceM = null;
    parkingFix = null;
  }

  void _handleAck(Map r) {
    lastAckAt = DateTime.now();
    if (r['ok'] == false) {
      lastServerMessage = r['message'] as String? ?? 'Location rejected by server.';
      return;
    }
    sentCount++;
    lastSentAt = DateTime.now();
    offline = false;
    if (r['speedLimitKmh'] is num) speedLimitKmh = (r['speedLimitKmh'] as num).toInt();
    lastServerMessage = null;
    final crowd = r['crowd'];
    if (crowd is Map) onAckCrowd?.call(crowd);
    final eta = r['eta'];
    if (eta is Map) {
      final next = eta['nextStop'];
      nextStopName = next is Map ? next['stopName'] as String? : null;
      nextStopId = next is Map && next['stopId'] is num ? (next['stopId'] as num).toInt() : null;
      nextStopEtaSeconds = next is Map && next['etaSeconds'] is num ? (next['etaSeconds'] as num).toInt() : null;
      nextStopMeters = next is Map && next['remainingMeters'] is num ? (next['remainingMeters'] as num).toInt() : null;
      final dest = eta['destination'];
      destinationEtaSeconds = dest is Map && dest['etaSeconds'] is num ? (dest['etaSeconds'] as num).toInt() : null;
      if (eta['stopsPassed'] is num) stopsPassed = (eta['stopsPassed'] as num).toInt();
      if (eta['stopsTotal'] is num) stopsTotal = (eta['stopsTotal'] as num).toInt();
      nextStopKnown = true;
    }
  }

  Future<void> stop() async {
    _tripId = null;
    _ticker?.cancel();
    _ticker = null;
    await _connSub?.cancel();
    _connSub = null;
    try {
      final running = await FlutterForegroundTask.isRunningService;
      // Tells the service this stop is on purpose (no "app stopped" alert to the depot).
      if (running) FlutterForegroundTask.sendDataToTask(const {'type': 'ending'});
      // Removed BEFORE stopping: the service checks it to tell END DUTY from being killed.
      await FlutterForegroundTask.removeData(key: TrackingKeys.tripId);
      await TrackingKeys.clearParking();
      // Points of a finished trip are of no use any more (queued tickets are kept: TicketQueue).
      await TrackingKeys.clearTripQueues();
      if (running) await FlutterForegroundTask.stopService();
    } catch (_) {}
    _clearParkingState();
    gpsOff = false;
    stationary = false;
    offline = false;
    lastFix = null;
    lastFixAt = null;
    startFix = null;
    lastKnown = null;
    startedAt = null;
    lastAckAt = null;
    lastSentAt = null;
    _reset();
    notifyListeners();
  }

  @override
  void dispose() {
    if (_listening) FlutterForegroundTask.removeTaskDataCallback(_onTaskData);
    _ticker?.cancel();
    _connSub?.cancel();
    super.dispose();
  }
}

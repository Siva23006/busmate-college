import 'dart:async';
import 'dart:convert';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:geolocator/geolocator.dart';
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../providers/trip_provider.dart';
import '../services/face_check.dart';
import '../services/location_tracker.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';

/// "Start duty": bus number (type or pick), direction, optional route change, pre-duty checks.
class StartDutyScreen extends StatefulWidget {
  const StartDutyScreen({super.key, this.bus, this.direction, this.routeId});

  /// Filled in from today's trips, so the crew member only takes the photo and starts.
  final BusInfo? bus;
  final String? direction;
  final int? routeId;

  @override
  State<StartDutyScreen> createState() => _StartDutyScreenState();
}

/// "TN 01 N 1057" -> "TN01N1057" (spaces / dashes do not matter when searching).
String _norm(String s) => s.toUpperCase().replaceAll(RegExp(r'[^A-Z0-9]'), '');

class _StartDutyScreenState extends State<StartDutyScreen> with WidgetsBindingObserver {
  final _busCtrl = TextEditingController();
  BusInfo? _bus;
  String _direction = dirUp;

  /// Route picked by hand (null = the bus's default route).
  int? _routeId;

  /// Bus type for this trip (defaults to the bus's usual type when a bus is picked).
  String? _serviceClass;
  bool? _isAc;

  /// Face photo for this duty (JPEG bytes), taken with the front camera.
  Uint8List? _face;

  /// What the face check said about [_face].
  FaceResult? _faceResult;
  bool _faceBusy = false;
  int _faceTries = 0;

  bool get _faceReady => _face != null && (_faceResult?.state == FaceState.ok || _faceResult?.state == FaceState.notChecked);

  /// Opens the front camera and checks that one clear face is in the photo.
  /// Returns true when the photo can be used.
  Future<bool> _takeFace() async {
    if (_faceBusy) return false; // double tap
    setState(() {
      _faceBusy = true;
      _error = null;
    });
    try {
      final shot = await ImagePicker().pickImage(
        source: ImageSource.camera,
        preferredCameraDevice: CameraDevice.front,
        maxWidth: 480,
        maxHeight: 640,
        imageQuality: 60, // ~30-60 KB: quick to send on a weak network
      );
      if (shot == null) return false;
      final bytes = await shot.readAsBytes();
      if (bytes.length > 280000) {
        if (mounted) setState(() => _error = 'The photo is too large. Please take it again.');
        return false;
      }
      if (!mounted) return false;
      setState(() {
        _face = bytes;
        _faceResult = null; // "Checking"
      });
      final result = await FaceCheck.check(shot.path, bytes);
      if (!mounted) return false;
      setState(() {
        _faceResult = result;
        if (result.state == FaceState.retake) _faceTries++;
      });
      return _faceReady;
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not open the camera. Allow camera access for BusMate Crew and try again.');
      return false;
    } finally {
      if (mounted) setState(() => _faceBusy = false);
    }
  }

  /// After three tries the crew member is never stuck: the depot looks at the photo instead.
  void _useAnyway() => setState(() {
        _faceResult = const FaceResult.notChecked();
        _error = null;
      });

  bool _busy = false;
  String? _error;
  TrackingStartException? _gpsProblem;

  // Pre-duty checks (null while checking).
  bool? _locationOn;
  LocationPermission? _permission;
  bool _online = true;
  bool? _notificationsOk;
  bool? _batteryOk;
  StreamSubscription<List<ConnectivityResult>>? _connSub;

  bool get _android => defaultTargetPlatform == TargetPlatform.android;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final b = widget.bus;
    if (b != null) {
      _bus = b;
      _busCtrl.text = b.number;
      _serviceClass = b.serviceClass;
      _isAc = b.isAc;
      if (widget.direction != null) _direction = widget.direction!;
      if (widget.routeId != null && widget.routeId != b.routeId) _routeId = widget.routeId;
    }
    _check();
    Connectivity().checkConnectivity().then(_setConn);
    _connSub = Connectivity().onConnectivityChanged.listen(_setConn);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _connSub?.cancel();
    _busCtrl.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _check(); // settings may have been changed
  }

  void _setConn(List<ConnectivityResult> r) {
    if (mounted) setState(() => _online = !r.contains(ConnectivityResult.none));
  }

  Future<void> _check() async {
    bool? location;
    LocationPermission? permission;
    bool? notifications;
    bool? battery;
    try {
      location = await Geolocator.isLocationServiceEnabled();
      permission = await Geolocator.checkPermission();
    } catch (_) {}
    if (_android) {
      try {
        notifications = await FlutterForegroundTask.checkNotificationPermission() == NotificationPermission.granted;
        battery = await FlutterForegroundTask.isIgnoringBatteryOptimizations;
      } catch (_) {}
    } else {
      notifications = true;
      battery = true;
    }
    if (!mounted) return;
    setState(() {
      _locationOn = location;
      _permission = permission;
      _notificationsOk = notifications;
      _batteryOk = battery;
    });
  }

  Future<void> _fixLocation() async {
    await Geolocator.openLocationSettings();
    _check();
  }

  Future<void> _fixPermission() async {
    final p = _permission == LocationPermission.deniedForever ? _permission! : await Geolocator.requestPermission();
    if (p == LocationPermission.deniedForever) await Geolocator.openAppSettings();
    _check();
  }

  Future<void> _fixNotifications() async {
    try {
      await FlutterForegroundTask.requestNotificationPermission();
    } catch (_) {}
    _check();
  }

  Future<void> _fixBattery() async {
    try {
      await FlutterForegroundTask.requestIgnoreBatteryOptimization();
    } catch (_) {}
    _check();
  }

  List<BusInfo> _matches(List<BusInfo> buses, String query) {
    final q = _norm(query);
    final list = q.isEmpty
        ? List<BusInfo>.of(buses)
        : buses.where((b) => _norm(b.number).contains(q) || _norm(b.registration ?? '').contains(q) || _norm(b.routeTitle ?? '').startsWith(q)).toList();
    // Buses with a running trip first (a conductor joins the driver's trip).
    list.sort((a, b) {
      if (a.running != b.running) return a.running ? -1 : 1;
      return a.number.compareTo(b.number);
    });
    return list;
  }

  void _pickBus(BusInfo b) {
    FocusScope.of(context).unfocus();
    setState(() {
      _bus = b;
      _busCtrl.text = b.number;
      _routeId = null;
      _serviceClass = b.serviceClass;
      _isAc = b.isAc;
      _error = null;
    });
  }

  void _clearBus() {
    setState(() {
      _bus = null;
      _busCtrl.clear();
      _routeId = null;
    });
  }

  Future<void> _pickRoute(List<RouteSummary> routes, int? current) async {
    final picked = await showModalBottomSheet<int>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (c) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.6,
        maxChildSize: 0.92,
        builder: (c, scroll) => ListView(controller: scroll, padding: const EdgeInsets.fromLTRB(Ui.pad, 0, Ui.pad, Ui.pad), children: [
          const Text('Change route', style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800)),
          const SizedBox(height: 4),
          Text('Only when the depot asked you to run this bus on another route.', style: TextStyle(fontSize: 13, color: c.hint)),
          const SizedBox(height: 12),
          for (final r in routes)
            ListTile(
              minTileHeight: 60,
              contentPadding: const EdgeInsets.symmetric(horizontal: 4),
              leading: IconTile(icon: Icons.route_rounded, color: r.id == current ? BrandColors.green : BrandColors.amber),
              title: Text(r.title, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700)),
              subtitle: r.start != null && r.destination != null ? Text('${r.start} ↔ ${r.destination}') : null,
              trailing: r.id == current ? const Icon(Icons.check_circle_rounded, color: BrandColors.green) : null,
              onTap: () => Navigator.pop(c, r.id),
            ),
        ]),
      ),
    );
    if (picked != null && mounted) setState(() => _routeId = picked);
  }

  Future<void> _start() async {
    if (_busy || _faceBusy) return; // double tap
    final typed = _busCtrl.text.trim();
    final bus = _bus;
    if (bus == null && typed.length < 2) {
      setState(() => _error = 'Enter the bus number.');
      return;
    }
    if (bus == null && _exactMatch(context.read<TripProvider>().home?.buses ?? const <BusInfo>[], typed) == null &&
        _matches(context.read<TripProvider>().home?.buses ?? const <BusInfo>[], typed).isNotEmpty) {
      setState(() => _error = 'Tap your bus in the list.');
      return;
    }
    // Face check: every duty start / join needs a fresh selfie (the depot sees it with the trip).
    if (!_faceReady) {
      if (!await _takeFace()) {
        if (mounted && _error == null && _face == null) setState(() => _error = 'Take a face photo to start duty.');
        return;
      }
      if (!mounted) return;
    }
    final trips = context.read<TripProvider>();
    final navigator = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    setState(() {
      _busy = true;
      _error = null;
      _gpsProblem = null;
    });
    try {
      // Typed a number that is in the list: use that bus.
      final match = bus ?? _exactMatch(trips.home?.buses ?? const <BusInfo>[], typed);
      final routeId = _routeId != null && _routeId != match?.routeId ? _routeId : null;
      final result = await trips.startDuty(
        busId: match?.id,
        busNumber: match?.number ?? typed,
        direction: _direction,
        routeId: routeId,
        serviceClass: _serviceClass ?? match?.serviceClass,
        isAc: _isAc ?? match?.isAc,
        photo: _face == null ? null : base64Encode(_face!),
        faceOk: _faceResult?.state == FaceState.ok,
      );
      if (!mounted) return;
      navigator.popUntil((r) => r.isFirst); // RootGate now shows the duty screen
      final text = result.joined
          ? 'You joined ${result.busNumber} (driver already on duty)'
          : result.resumed
              ? 'Duty resumed on ${result.busNumber}'
              : 'Duty started on ${result.busNumber}';
      messenger.showSnackBar(SnackBar(content: Text(text), backgroundColor: BrandColors.green));
    } on TrackingStartException catch (e) {
      if (mounted) setState(() => _gpsProblem = e);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not start duty. Please try again.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  static BusInfo? _exactMatch(List<BusInfo> buses, String typed) {
    final q = _norm(typed);
    if (q.isEmpty) return null;
    for (final b in buses) {
      if (_norm(b.number) == q || _norm(b.registration ?? '') == q) return b;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final trips = context.watch<TripProvider>();
    final home = trips.home;
    final buses = home?.buses ?? const <BusInfo>[];
    final hint = context.hint;
    final bus = _bus;
    final conductor = trips.isConductor;
    final joining = conductor && bus != null && bus.running;
    final routeId = _routeId ?? bus?.routeId;
    final route = home?.routeById(routeId);
    final routeChanged = _routeId != null && _routeId != bus?.routeId;
    final matches = bus == null ? _matches(buses, _busCtrl.text) : const <BusInfo>[];
    final shown = matches.take(_busCtrl.text.trim().isEmpty ? 40 : 12).toList();

    // Pre-duty checks: green = ready, amber = tap to fix, red = blocked.
    final permission = _permission;
    final permissionOk = permission == LocationPermission.always || permission == LocationPermission.whileInUse;
    final (gpsValue, gpsLevel) = switch (_locationOn) {
      null => ('Checking', Level.warn),
      true => ('On', Level.good),
      false => ('Turned off', Level.bad),
    };
    final (permValue, permLevel) = permission == null
        ? ('Checking', Level.warn)
        : permissionOk
            ? ('Allowed', Level.good)
            : permission == LocationPermission.deniedForever
                ? ('Blocked', Level.bad)
                : ('Not allowed', Level.warn);
    final (netValue, netLevel) = _online ? ('Online', Level.good) : ('Offline', Level.warn);
    final (notifValue, notifLevel) = switch (_notificationsOk) {
      null => ('Checking', Level.warn),
      true => ('Allowed', Level.good),
      false => ('Off', Level.warn),
    };
    final (battValue, battLevel) = switch (_batteryOk) {
      null => ('Checking', Level.warn),
      true => ('Unrestricted', Level.good),
      false => ('Restricted', Level.warn),
    };
    final levels = [gpsLevel, permLevel, netLevel, notifLevel, battLevel];
    final readyCount = levels.where((l) => l == Level.good).length;
    final allReady = readyCount == levels.length;

    return Scaffold(
      appBar: AppBar(title: Text(conductor ? 'Start duty · Conductor' : 'Start duty · Driver')),
      body: SafeArea(
        child: Column(children: [
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(Ui.pad, 4, Ui.pad, Ui.pad),
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              children: [
                // ---------------- 1. Bus ----------------
                const SectionLabel('1 · Bus number'),
                if (bus == null) ...[
                  TextField(
                    controller: _busCtrl,
                    enabled: !_busy,
                    autocorrect: false,
                    textCapitalization: TextCapitalization.characters,
                    textInputAction: TextInputAction.search,
                    style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800, letterSpacing: 0.8),
                    onChanged: (_) => setState(() => _error = null),
                    onSubmitted: (v) {
                      final m = _exactMatch(buses, v);
                      if (m != null) _pickBus(m);
                    },
                    decoration: InputDecoration(
                      hintText: '200 or bus number',
                      prefixIcon: const Icon(Icons.directions_bus_rounded),
                      suffixIcon: _busCtrl.text.isEmpty
                          ? null
                          : IconButton(tooltip: 'Clear', icon: const Icon(Icons.close_rounded), onPressed: _clearBus),
                    ),
                  ),
                  const SizedBox(height: 10),
                  if (trips.loading && home == null)
                    const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator()))
                  else if (shown.isEmpty && _busCtrl.text.trim().isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
                      child: Text('Not in the list. You can still start with the number you typed.',
                          style: TextStyle(fontSize: 13, color: hint)),
                    )
                  else if (shown.isNotEmpty)
                    Card(
                      child: Column(children: [
                        for (var i = 0; i < shown.length; i++) ...[
                          if (i > 0) const Divider(indent: 14, endIndent: 14),
                          _BusTile(bus: shown[i], onTap: () => _pickBus(shown[i])),
                        ],
                      ]),
                    ),
                  if (matches.length > shown.length)
                    Padding(
                      padding: const EdgeInsets.only(top: 6, left: 4),
                      child: Text('Type part of the number to find other buses.', style: TextStyle(fontSize: 12, color: hint)),
                    ),
                ] else
                  _SelectedBus(bus: bus, onChange: _busy ? null : _clearBus),
                const SizedBox(height: 20),

                if (joining)
                  _InfoCard(
                    icon: Icons.group_add_rounded,
                    color: BrandColors.green,
                    title: 'Driver already on duty',
                    text: 'This bus is running${bus.driverName != null ? ' with ${bus.driverName}' : ''}. You will join its trip.',
                  )
                else ...[
                  // ---------------- 2. Direction ----------------
                  const SectionLabel('2 · Direction'),
                  DirectionSelector(
                    value: _direction,
                    onChanged: (d) => setState(() => _direction = d),
                    start: route?.start,
                    destination: route?.destination,
                  ),
                  const SizedBox(height: 20),
                  // ---------------- 3. Route ----------------
                  SectionLabel('3 · Route', trailing: routeChanged ? const Pill(label: 'Changed', color: BrandColors.yellow) : null),
                  Card(
                    child: ListTile(
                      minTileHeight: 64,
                      leading: const IconTile(icon: Icons.route_rounded, color: BrandColors.amber),
                      title: Text(route?.title ?? (bus?.routeTitle ?? 'Bus default route'),
                          style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700)),
                      subtitle: Text(routeChanged ? 'Changed by you' : 'Default route of this bus'),
                      trailing: TextButton(
                        onPressed: _busy || (home?.routes.isEmpty ?? true) ? null : () => _pickRoute(home!.routes, routeId),
                        child: const Text('Change'),
                      ),
                    ),
                  ),
                  const SizedBox(height: 20),
                  // ---------------- 4. Bus type ----------------
                  const SectionLabel('4 · Bus type'),
                  _BusTypePicker(
                    serviceClass: _serviceClass ?? bus?.serviceClass ?? 'ORDINARY',
                    isAc: _isAc ?? bus?.isAc ?? false,
                    onClass: (c) => setState(() => _serviceClass = c),
                    onAc: (v) => setState(() => _isAc = v),
                  ),
                ],
                const SizedBox(height: 20),

                // ---------------- Checks ----------------
                SectionLabel(
                  'Pre-duty checks',
                  trailing: Pill(
                    label: '$readyCount/${levels.length} Ready',
                    color: allReady ? BrandColors.green : BrandColors.yellow,
                    icon: allReady ? Icons.check_rounded : Icons.schedule_rounded,
                  ),
                ),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                    child: Column(children: [
                      ChecklistRow(
                        icon: Icons.gps_fixed_rounded,
                        label: 'GPS',
                        value: gpsValue,
                        level: gpsLevel,
                        action: 'Tap to turn on Location',
                        onTap: _locationOn == false ? _fixLocation : null,
                      ),
                      const Divider(),
                      ChecklistRow(
                        icon: Icons.location_on_rounded,
                        label: 'Location permission',
                        value: permValue,
                        level: permLevel,
                        action: permission == LocationPermission.deniedForever ? 'Tap to open app settings' : 'Tap to allow',
                        onTap: permission != null && !permissionOk ? _fixPermission : null,
                      ),
                      const Divider(),
                      ChecklistRow(icon: Icons.wifi_rounded, label: 'Network', value: netValue, level: netLevel),
                      const Divider(),
                      ChecklistRow(
                        icon: Icons.notifications_active_rounded,
                        label: 'Notifications',
                        value: notifValue,
                        level: notifLevel,
                        action: 'Needed for background tracking. Tap to allow',
                        onTap: _notificationsOk == false ? _fixNotifications : null,
                      ),
                      const Divider(),
                      ChecklistRow(
                        icon: Icons.battery_saver_rounded,
                        label: 'Battery optimisation',
                        value: battValue,
                        level: battLevel,
                        action: 'So tracking is not stopped. Tap to allow',
                        onTap: _batteryOk == false ? _fixBattery : null,
                      ),
                    ]),
                  ),
                ),
                const SizedBox(height: Ui.gap),
                Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Icon(Icons.info_outline_rounded, size: 16, color: hint),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      'Your location is shared with the depot and passengers while you are on duty. '
                      'It works with the screen off and saves points when there is no network.',
                      style: TextStyle(fontSize: 12, color: hint, height: 1.4),
                    ),
                  ),
                ]),
                if (!_online) ...[
                  const SizedBox(height: Ui.gap),
                  const ErrorBanner('No internet now. Starting duty needs the network once; after that tracking works offline.'),
                ],
                if (_error != null) ...[const SizedBox(height: Ui.gap), ErrorBanner(_error!)],
                if (_gpsProblem != null) ...[
                  const SizedBox(height: Ui.gap),
                  ErrorBanner(_gpsProblem!.message),
                  if (_gpsProblem!.canOpenSettings)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton.icon(
                        icon: const Icon(Icons.settings_rounded, size: 18),
                        label: const Text('Open settings'),
                        onPressed: () => _gpsProblem!.isAppSettings ? Geolocator.openAppSettings() : Geolocator.openLocationSettings(),
                      ),
                    ),
                ],
              ],
            ),
          ),
          _FaceRow(
            photo: _face,
            result: _faceResult,
            busy: _faceBusy,
            onTake: _busy || _faceBusy ? null : _takeFace,
            onUseAnyway: _faceTries >= 3 && _faceResult?.state == FaceState.retake ? _useAnyway : null,
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(Ui.pad, 0, Ui.pad, Ui.pad),
            child: Row(children: [
              Expanded(child: OutlinedButton(onPressed: _busy ? null : () => Navigator.pop(context), child: const Text('Back'))),
              const SizedBox(width: 10),
              Expanded(
                flex: 2,
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(backgroundColor: BrandColors.green, foregroundColor: Colors.white),
                  onPressed: _busy || _faceBusy ? null : _start,
                  icon: _busy
                      ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white))
                      : Icon(joining ? Icons.group_add_rounded : Icons.play_arrow_rounded, size: 22),
                  label: Text(_busy ? 'Starting…' : (joining ? 'JOIN DUTY' : 'START DUTY')),
                ),
              ),
            ]),
          ),
        ]),
      ),
    );
  }
}

/// Duty photo with the answer of the face check (green = clear, red = take it again).
class _FaceRow extends StatelessWidget {
  const _FaceRow({required this.photo, required this.result, required this.busy, required this.onTake, required this.onUseAnyway});
  final Uint8List? photo;
  final FaceResult? result;
  final bool busy;
  final VoidCallback? onTake;
  final VoidCallback? onUseAnyway;

  @override
  Widget build(BuildContext context) {
    final state = result?.state;
    final (color, icon) = switch (state) {
      FaceState.ok => (BrandColors.green, Icons.check_circle_rounded),
      FaceState.retake => (BrandColors.red, Icons.error_rounded),
      FaceState.notChecked => (BrandColors.yellow, Icons.info_rounded),
      null => (context.hint, Icons.face_rounded),
    };
    final text = photo == null ? 'Take a face photo. Look straight at the phone.' : (result?.message ?? 'Checking your face');
    return Padding(
      padding: const EdgeInsets.fromLTRB(Ui.pad, 8, Ui.pad, 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          AnimatedContainer(
            duration: const Duration(milliseconds: 250),
            width: 60,
            height: 60,
            decoration: BoxDecoration(
              color: context.surface,
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: photo == null ? context.hint.withValues(alpha: 0.4) : color, width: photo == null ? 1.5 : 3),
            ),
            clipBehavior: Clip.antiAlias,
            child: photo == null
                ? Icon(Icons.face_retouching_natural_rounded, color: context.hint, size: 28)
                : Image.memory(photo!, fit: BoxFit.cover, gaplessPlayback: true, errorBuilder: (_, __, ___) => Icon(Icons.face_rounded, color: context.hint)),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Semantics(
              liveRegion: true,
              child: Row(children: [
                if (busy && photo != null && result == null)
                  const Padding(padding: EdgeInsets.only(right: 8), child: SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2.4)))
                else if (state != null)
                  Padding(padding: const EdgeInsets.only(right: 6), child: Icon(icon, size: 20, color: color)),
                Expanded(child: Text(text, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: state == null ? context.hint : color, height: 1.25))),
              ]),
            ),
          ),
          const SizedBox(width: 6),
          TextButton.icon(
            onPressed: onTake,
            icon: const Icon(Icons.photo_camera_front_rounded, size: 20),
            label: Text(photo == null ? 'Take now' : 'Retake'),
          ),
        ]),
        if (onUseAnyway != null) TextButton(onPressed: onUseAnyway, child: const Text('Use this photo, the depot will check it')),
      ]),
    );
  }
}

class _BusTile extends StatelessWidget {
  const _BusTile({required this.bus, required this.onTap});
  final BusInfo bus;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final hint = context.hint;
    final route = bus.routeTitle;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(Ui.radius),
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 60),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          child: Row(children: [
            IconTile(icon: Icons.directions_bus_rounded, color: bus.running ? BrandColors.green : BrandColors.amber, size: 38),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Text(bus.number, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
                if (route != null)
                  Text(route, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: hint)),
              ]),
            ),
            if (bus.isDemo) ...[const DemoTag(), const SizedBox(width: 6)],
            if (bus.running) const Pill(label: 'Running', color: BrandColors.green, dot: true),
            if (bus.status == 'MAINTENANCE') const Pill(label: 'Maintenance', color: BrandColors.red),
          ]),
        ),
      ),
    );
  }
}

class _SelectedBus extends StatelessWidget {
  const _SelectedBus({required this.bus, required this.onChange});
  final BusInfo bus;
  final VoidCallback? onChange;

  @override
  Widget build(BuildContext context) {
    final hint = context.hint;
    final details = [
      if (bus.busType != null) bus.busType!,
      if (bus.seats != null) '${bus.seats} seats',
      if (bus.depot != null) bus.depot!,
    ].join(' · ');
    return Card(
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(Ui.radius),
        side: const BorderSide(color: BrandColors.amber, width: 1.5),
      ),
      child: Stack(children: [
        Positioned.fill(child: RoutePattern(color: BrandColors.amber.withValues(alpha: context.isDarkTheme ? 0.10 : 0.16))),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 8, 14),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerLeft,
                  child: Text(bus.number, style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w900, height: 1.15)),
                ),
                if (bus.routeTitle != null) ...[
                  const SizedBox(height: 2),
                  Text('Route ${bus.routeTitle}', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: context.amberText)),
                ],
                if (details.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(details, style: TextStyle(fontSize: 12, color: hint)),
                ],
              ]),
            ),
            TextButton(onPressed: onChange, child: const Text('Change')),
          ]),
        ),
      ]),
    );
  }
}

class _InfoCard extends StatelessWidget {
  const _InfoCard({required this.icon, required this.color, required this.title, required this.text});
  final IconData icon;
  final Color color;
  final String title;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Row(children: [
          IconTile(icon: icon, color: color, size: 44),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
              const SizedBox(height: 2),
              Text(text, style: TextStyle(fontSize: 13, color: context.hint)),
            ]),
          ),
        ]),
      ),
    );
  }
}

/// AC / Non-AC switch and Ordinary · Express · Deluxe · Ultra Deluxe · Sleeper chips.
/// Passengers see the result as e.g. "AC Sleeper" or "Non-AC Ultra Deluxe".
class _BusTypePicker extends StatelessWidget {
  const _BusTypePicker({required this.serviceClass, required this.isAc, required this.onClass, required this.onAc});
  final String serviceClass;
  final bool isAc;
  final ValueChanged<String> onClass;
  final ValueChanged<bool> onAc;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          SegmentedButton<bool>(
            segments: const [
              ButtonSegment(value: false, label: Text('Non-AC'), icon: Icon(Icons.air_rounded)),
              ButtonSegment(value: true, label: Text('AC'), icon: Icon(Icons.ac_unit_rounded)),
            ],
            selected: {isAc},
            onSelectionChanged: (s) => onAc(s.first),
            showSelectedIcon: false,
          ),
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final c in serviceClasses)
              ChoiceChip(
                label: Text(serviceClassText(c)),
                selected: serviceClass == c,
                onSelected: (_) => onClass(c),
                labelStyle: const TextStyle(fontWeight: FontWeight.w700),
              ),
          ]),
          const SizedBox(height: 10),
          Text('Passengers will see: ${busClassLabel(serviceClass, isAc)}',
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: context.hint)),
        ]),
      ),
    );
  }
}

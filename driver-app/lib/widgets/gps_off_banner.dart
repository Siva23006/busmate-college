import 'dart:async';

import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';

import '../theme/app_theme.dart';

/// Red "Location is OFF" banner with a button to the phone's Location settings.
///
/// Watches the phone's Location switch itself (and re-checks when the app comes back to the
/// front), so it appears and disappears on its own. Shows nothing while Location is on.
class GpsOffBanner extends StatefulWidget {
  const GpsOffBanner({super.key, this.reportedOff = false, this.officeTold = true, this.onTurnedOn, this.gap = 8});

  /// What the background service reported, used until the phone's own check answers.
  final bool reportedOff;

  /// The background service has told the transport office (a trip / parking run is active).
  final bool officeTold;

  /// Called when Location comes back on.
  final VoidCallback? onTurnedOn;

  /// Space below the banner when it is shown.
  final double gap;

  @override
  State<GpsOffBanner> createState() => _GpsOffBannerState();
}

class _GpsOffBannerState extends State<GpsOffBanner> with WidgetsBindingObserver {
  bool? _off; // null until the first check
  StreamSubscription<ServiceStatus>? _sub;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _check();
    try {
      _sub = Geolocator.getServiceStatusStream().listen((s) => _set(s == ServiceStatus.disabled), onError: (Object _) {});
    } catch (_) {}
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _check(); // the driver may have turned it on in settings
  }

  Future<void> _check() async {
    try {
      final on = await Geolocator.isLocationServiceEnabled();
      _set(!on);
    } catch (_) {}
  }

  void _set(bool off) {
    if (!mounted) return;
    final was = _off;
    if (was == off) return;
    setState(() => _off = off);
    if (was == true && !off) widget.onTurnedOn?.call();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _sub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final off = _off ?? widget.reportedOff;
    if (!off) return const SizedBox.shrink();
    final message = widget.officeTold
        ? 'Location is OFF - the transport office has been told. Turn Location on.'
        : 'Location is OFF. Turn Location on so BusMate can share the bus position.';
    return Padding(
      padding: EdgeInsets.only(bottom: widget.gap),
      child: Container(
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
        decoration: BoxDecoration(
          color: BrandColors.red,
          borderRadius: BorderRadius.circular(Ui.radiusSmall),
          boxShadow: [BoxShadow(color: BrandColors.red.withValues(alpha: 0.3), blurRadius: 12, offset: const Offset(0, 4))],
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
          Row(children: [
            const Icon(Icons.location_off_rounded, color: Colors.white, size: 24),
            const SizedBox(width: 10),
            Expanded(
              child: Text(message, style: const TextStyle(color: Colors.white, fontSize: 14, fontWeight: FontWeight.w700, height: 1.25)),
            ),
          ]),
          const SizedBox(height: 10),
          FilledButton.icon(
            style: FilledButton.styleFrom(
              backgroundColor: Colors.white,
              foregroundColor: BrandColors.red,
              minimumSize: const Size.fromHeight(Ui.touch),
            ),
            onPressed: () async {
              await Geolocator.openLocationSettings();
              _check();
            },
            icon: const Icon(Icons.settings_rounded, size: 20),
            label: const Text('TURN ON LOCATION'),
          ),
        ]),
      ),
    );
  }
}

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../providers/trip_provider.dart';
import '../theme/app_theme.dart';
import '../utils/format.dart';
import '../widgets/common.dart';
import '../widgets/gps_off_banner.dart';

/// "Return to depot": shown after the trip ends when the bus is not inside its depot parking, and
/// when the driver continues to the depot from the home screen. The background service keeps
/// sharing the location and stops by itself once the server says the bus is parked.
class ParkingScreen extends StatefulWidget {
  const ParkingScreen({super.key});
  @override
  State<ParkingScreen> createState() => _ParkingScreenState();
}

class _ParkingScreenState extends State<ParkingScreen> {
  bool _starting = false;
  bool _givingUp = false;

  Future<void> _start() async {
    if (_starting) return;
    setState(() => _starting = true);
    await context.read<TripProvider>().startParking();
    if (mounted) setState(() => _starting = false);
  }

  Future<void> _giveUp() async {
    final trips = context.read<TripProvider>();
    final messenger = ScaffoldMessenger.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text("Can't return to the depot now?"),
        content: const Text(
            'BusMate will stop sharing the bus location. The depot will be informed that the bus is not parked, with its last location.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Keep driving')),
          TextButton(
            style: TextButton.styleFrom(foregroundColor: BrandColors.red),
            onPressed: () => Navigator.pop(c, true),
            child: const Text("I can't return now"),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _givingUp = true);
    try {
      final parked = await trips.giveUpParking();
      if (!parked) {
        messenger.showSnackBar(const SnackBar(content: Text('Stopped. The depot has been informed.')));
      }
    } on ApiException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.message), backgroundColor: BrandColors.red));
    } finally {
      if (mounted) setState(() => _givingUp = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final trips = context.watch<TripProvider>();
    final target = trips.parkingTarget;
    // Parking finished and this screen is fading out.
    if (target == null) return const Scaffold();
    if (trips.parkingDone) return _ParkedView(name: target.name, onDone: trips.finishParking);

    final t = trips.tracker;
    final hint = context.hint;
    final running = t.parkingActive;
    final distance = t.parkingDistanceM ?? target.distanceM;
    final radius = target.radiusM;
    final inside = distance != null && radius != null && distance <= radius;
    final busId = trips.parkingBusId;
    final bus = busId == null ? null : trips.busById(busId);
    final done = trips.lastCompleted;

    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          Expanded(
            child: ListView(padding: const EdgeInsets.fromLTRB(Ui.pad, 14, Ui.pad, Ui.pad), children: [
              Row(children: [
                const IconTile(icon: Icons.local_parking_rounded, color: BrandColors.amber, size: 44, solid: true),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const Text('Return to depot', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
                    Text(
                      done != null ? 'Duty ended · ${bus?.number ?? done.busNumber}' : (bus?.number ?? 'Your bus'),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13, color: hint),
                    ),
                  ]),
                ),
                if (running) const Pill(label: 'LIVE', color: BrandColors.green, dot: true),
              ]),
              const SizedBox(height: 16),
              GpsOffBanner(reportedOff: t.gpsOff, officeTold: running, onTurnedOn: running ? null : _start),
              if (trips.parkingError != null) ...[
                ErrorBanner(trips.parkingError!, onRetry: _starting ? null : _start),
                const SizedBox(height: 10),
              ],
              if (t.mockDetected) ...[
                const ErrorBanner('A fake (mock) GPS app is active. BusMate will not send fake locations. Turn it off in Developer options.'),
                const SizedBox(height: 10),
              ],
              if (running && t.lastServerMessage != null) ...[ErrorBanner(t.lastServerMessage!), const SizedBox(height: 10)],
              FadeSlideIn(
                child: Card(
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      Text('DEPOT PARKING', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 1.2, color: hint)),
                      const SizedBox(height: 6),
                      Text(target.name, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w900, height: 1.2)),
                      const SizedBox(height: 14),
                      Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
                        Text(
                          distance == null ? '--' : distanceText(distance),
                          style: TextStyle(
                            fontSize: 34,
                            fontWeight: FontWeight.w900,
                            height: 1.1,
                            color: inside ? BrandColors.green : context.amberText,
                            fontFeatures: const [FontFeature.tabularFigures()],
                          ),
                        ),
                        const SizedBox(width: 8),
                        Flexible(
                          child: Text(
                            distance == null ? 'distance not known yet' : (inside ? 'you are there' : 'away'),
                            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: hint),
                          ),
                        ),
                      ]),
                      if (radius != null) ...[
                        const SizedBox(height: 4),
                        Text('Depot parking: ${radius.round()} m around the parking point', style: TextStyle(fontSize: 12, color: hint)),
                      ],
                      if (target.hasLocation) ...[
                        const SizedBox(height: 12),
                        const Divider(),
                        const SizedBox(height: 4),
                        _Coordinates(latitude: target.latitude!, longitude: target.longitude!),
                      ],
                    ]),
                  ),
                ),
              ),
              const SizedBox(height: 14),
              FadeSlideIn(
                delay: const Duration(milliseconds: 120),
                child: Row(children: [
                  if (running) ...[const LiveDot(), const SizedBox(width: 10)] else ...[
                    Icon(Icons.pause_circle_outline_rounded, size: 18, color: hint),
                    const SizedBox(width: 8),
                  ],
                  Expanded(
                    child: Text(
                      running
                          ? (inside ? 'You are at the depot parking. Confirming…' : 'Sharing the bus location until it is parked at the depot.')
                          : 'Location sharing is paused. Tap CONTINUE TO DEPOT.',
                      style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                    ),
                  ),
                ]),
              ),
              const SizedBox(height: 10),
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon(Icons.info_outline_rounded, size: 18, color: hint),
                const SizedBox(width: 8),
                Expanded(
                  child: Text('BusMate will stop by itself when you reach the depot parking.', style: TextStyle(fontSize: 13, color: hint)),
                ),
              ]),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(Ui.pad, 0, Ui.pad, Ui.pad),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (!running) ...[
                FilledButton.icon(
                  style: FilledButton.styleFrom(backgroundColor: BrandColors.green, foregroundColor: Colors.white),
                  onPressed: _starting || _givingUp ? null : _start,
                  icon: _starting
                      ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white))
                      : const Icon(Icons.local_parking_rounded, size: 22),
                  label: const Text('CONTINUE TO DEPOT'),
                ),
                const SizedBox(height: 10),
              ],
              OutlinedButton.icon(
                onPressed: _givingUp ? null : _giveUp,
                icon: _givingUp
                    ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.2))
                    : const Icon(Icons.do_not_disturb_on_outlined, size: 20),
                label: const Text("I can't return now"),
              ),
            ]),
          ),
        ]),
      ),
    );
  }
}

/// Parking point as text (no maps app link), with a copy button.
class _Coordinates extends StatelessWidget {
  const _Coordinates({required this.latitude, required this.longitude});
  final double latitude;
  final double longitude;

  @override
  Widget build(BuildContext context) {
    final text = '${latitude.toStringAsFixed(5)}, ${longitude.toStringAsFixed(5)}';
    return Row(children: [
      Icon(Icons.place_rounded, size: 18, color: context.amberText),
      const SizedBox(width: 8),
      Expanded(
        child: SelectableText(text, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700, fontFeatures: [FontFeature.tabularFigures()])),
      ),
      IconButton(
        tooltip: 'Copy location',
        icon: const Icon(Icons.copy_rounded, size: 20),
        onPressed: () {
          Clipboard.setData(ClipboardData(text: text));
          ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Parking location copied')));
        },
      ),
    ]);
  }
}

/// "Parked ✓ You're done for the trip".
class _ParkedView extends StatelessWidget {
  const _ParkedView({required this.name, required this.onDone});
  final String name;
  final VoidCallback onDone;

  @override
  Widget build(BuildContext context) {
    final hint = context.hint;
    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          Expanded(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(Ui.pad),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  TweenAnimationBuilder<double>(
                    tween: Tween<double>(begin: 0, end: 1),
                    duration: const Duration(milliseconds: 600),
                    curve: Curves.easeOutBack,
                    builder: (context, v, child) => Transform.scale(scale: v, child: child),
                    child: Container(
                      width: 104,
                      height: 104,
                      decoration: BoxDecoration(color: BrandColors.green.withValues(alpha: 0.14), shape: BoxShape.circle),
                      alignment: Alignment.center,
                      child: Container(
                        width: 76,
                        height: 76,
                        decoration: BoxDecoration(
                          color: BrandColors.green,
                          shape: BoxShape.circle,
                          boxShadow: [BoxShadow(color: BrandColors.green.withValues(alpha: 0.35), blurRadius: 18, offset: const Offset(0, 6))],
                        ),
                        child: const Icon(Icons.local_parking_rounded, color: Colors.white, size: 40),
                      ),
                    ),
                  ),
                  const SizedBox(height: 18),
                  FadeSlideIn(
                    delay: const Duration(milliseconds: 250),
                    child: Column(children: [
                      const Text('Parked ✓', textAlign: TextAlign.center, style: TextStyle(fontSize: 24, fontWeight: FontWeight.w800)),
                      const SizedBox(height: 4),
                      Text("Bus parked at the depot. You're done for the duty.", textAlign: TextAlign.center, style: TextStyle(fontSize: 15, color: hint)),
                      const SizedBox(height: 10),
                      Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                        const Icon(Icons.local_parking_rounded, size: 16, color: BrandColors.green),
                        const SizedBox(width: 4),
                        Flexible(
                          child: Text(name,
                              textAlign: TextAlign.center, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: BrandColors.green)),
                        ),
                      ]),
                    ]),
                  ),
                ]),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(Ui.pad, 0, Ui.pad, Ui.pad),
            child: FadeSlideIn(
              delay: const Duration(milliseconds: 400),
              child: FilledButton.icon(onPressed: onDone, icon: const Icon(Icons.home_rounded, size: 20), label: const Text('Back to Home')),
            ),
          ),
        ]),
      ),
    );
  }
}

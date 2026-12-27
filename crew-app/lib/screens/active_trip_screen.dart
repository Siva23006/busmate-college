import 'dart:async';

import 'package:flutter/material.dart';
import 'package:google_maps_flutter/google_maps_flutter.dart' show LatLng;
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../providers/trip_provider.dart';
import '../services/location_tracker.dart';
import '../theme/app_theme.dart';
import '../utils/accuracy.dart';
import '../utils/format.dart';
import '../widgets/common.dart';
import '../widgets/crowd_card.dart';
import '../widgets/gps_off_banner.dart';
import '../widgets/route_timeline.dart';
import '../widgets/trip_actions.dart';
import '../widgets/trip_map.dart';

/// Duty screen: Live (full map + next stop + crowd + HOLD TO END) · Tickets · Stops · More.
///
/// Battery: nothing here animates forever. The tracker notifies every few seconds; the map only
/// moves its camera when a new GPS fix arrives, and only the small [_Elapsed] text ticks each second.
class ActiveTripScreen extends StatefulWidget {
  const ActiveTripScreen({super.key});
  @override
  State<ActiveTripScreen> createState() => _ActiveTripScreenState();
}

class _ActiveTripScreenState extends State<ActiveTripScreen> {
  bool _ending = false;
  String? _resumeError;
  late int _tab;
  final _mapKey = GlobalKey<TripMapState>();
  late final LocationTracker _tracker;

  @override
  void initState() {
    super.initState();
    final trips = context.read<TripProvider>();
    _tab = 0;
    _tracker = trips.tracker;
    _tracker.onHarsh = _onHarsh;
    // After an app restart the duty is still running on the server: restart GPS.
    WidgetsBinding.instance.addPostFrameCallback((_) => _resume());
  }

  @override
  void dispose() {
    if (_tracker.onHarsh == _onHarsh) _tracker.onHarsh = null;
    super.dispose();
  }

  /// Small toast when the phone felt sudden braking / acceleration.
  void _onHarsh(String kind) {
    if (!mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(SnackBar(
      duration: const Duration(seconds: 3),
      backgroundColor: BrandColors.yellow,
      content: Row(children: [
        const Icon(Icons.warning_amber_rounded, color: Colors.white),
        const SizedBox(width: 10),
        Flexible(child: Text(kind == 'HARSH_BRAKE' ? 'Sudden braking detected' : 'Sudden acceleration detected')),
      ]),
    ));
  }

  Future<void> _resume() async {
    final trips = context.read<TripProvider>();
    if (trips.tracker.isRunning) return;
    try {
      await trips.resumeTracking();
      if (mounted) setState(() => _resumeError = null);
    } on TrackingStartException catch (e) {
      // Location switched off: the red banner below says so (and retries when it comes back on).
      final gpsOff = e.canOpenSettings && !e.isAppSettings;
      if (mounted) setState(() => _resumeError = gpsOff ? null : e.message);
    }
  }

  /// Called after END / LEAVE DUTY has been held down (the hold is the confirmation).
  Future<void> _end() async {
    if (_ending) return;
    final trips = context.read<TripProvider>();
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _ending = true);
    try {
      // Tickets of this trip must reach the server before the duty ends.
      await trips.flushTickets();
      final waiting = trips.pendingForTrip.length;
      if (waiting > 0) {
        if (!mounted) return;
        final ok = await showDialog<bool>(
          context: context,
          builder: (c) => AlertDialog(
            title: const Text('Tickets not sent yet'),
            content: Text('$waiting ticket${waiting == 1 ? ' is' : 's are'} still waiting for the network. '
                'After the duty ends they can no longer be saved. End anyway?'),
            actions: [
              TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Wait')),
              TextButton(
                style: TextButton.styleFrom(foregroundColor: BrandColors.red),
                onPressed: () => Navigator.pop(c, true),
                child: const Text('End anyway'),
              ),
            ],
          ),
        );
        if (ok != true) return;
      }
      await trips.endDuty();
    } on ApiException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.message)));
    } finally {
      if (mounted) setState(() => _ending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final trips = context.watch<TripProvider>();
    final t = trips.tracker;
    final trip = trips.activeTrip;
    // The trip has just ended and this screen is fading out.
    if (trip == null) return const Scaffold();
    final bus = trips.activeBus ?? trips.busById(trip.busId);
    final route = trips.activeRoute ?? bus?.route;
    final travelStops = route?.stopsFor(trip.direction) ?? const <StopInfo>[];
    final int total = t.stopsTotal > 0 ? t.stopsTotal : travelStops.length;
    final int passed = t.stopsPassed > total ? total : t.stopsPassed;
    final info = _TripInfo(
      trip: trip,
      busNumber: bus?.number ?? trip.busNumber,
      route: route,
      // Place names set by the admin; stop names as a fallback.
      from: route?.startFor(trip.direction) ?? trip.from ?? (travelStops.isNotEmpty ? travelStops.first.name : 'Start'),
      to: route?.destinationFor(trip.direction) ?? trip.to ?? (travelStops.isNotEmpty ? travelStops.last.name : 'End'),
      total: total,
      passed: passed,
      arriveAt: t.destinationEtaSeconds == null ? null : DateTime.now().add(Duration(seconds: t.destinationEtaSeconds!)),
      speedLimitKmh: bus?.speedLimitKmh,
      conductor: trips.isConductor,
    );

    return PopScope(
      canPop: false, // only END / LEAVE DUTY stops tracking
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && _tab != 0) setState(() => _tab = 0);
      },
      child: Scaffold(
        // IndexedStack keeps the map alive between tabs (no re-creation, no camera reset).
        body: IndexedStack(index: _tab, children: [
          _live(context, trips, info, travelStops),
          _StopsTab(info: info, tracker: t, onBack: () => setState(() => _tab = 0)),
          _MoreTab(info: info, tracker: t, pendingTickets: trips.pendingTickets, onHome: trips.minimizeDuty),
        ]),
        bottomNavigationBar: NavigationBar(
          selectedIndex: _tab,
          onDestinationSelected: (i) => setState(() => _tab = i),
          destinations: const [
            NavigationDestination(icon: Icon(Icons.map_outlined), selectedIcon: Icon(Icons.map_rounded), label: 'Live'),
            NavigationDestination(icon: Icon(Icons.format_list_bulleted_rounded), selectedIcon: Icon(Icons.list_alt_rounded), label: 'Stops'),
            NavigationDestination(icon: Icon(Icons.more_horiz_rounded), selectedIcon: Icon(Icons.more_horiz), label: 'More'),
          ],
        ),
      ),
    );
  }

  Widget _live(BuildContext context, TripProvider trips, _TripInfo info, List<StopInfo> travelStops) {
    final t = trips.tracker;
    final trip = info.trip;
    final fix = t.lastFix;
    final speedKmh = fix == null || fix.speed < 0 ? null : (fix.speed * 3.6).round();
    final limit = t.speedLimitKmh ?? info.speedLimitKmh;
    final overLimit = limit != null && speedKmh != null && speedKmh > limit;
    final shown = fix ?? t.lastKnown; // last known spot keeps the map useful until the first live fix
    final startFix = t.startFix;
    final wait = t.secondsWithoutFix;
    final waitingText = wait < 20
        ? 'Searching for GPS…'
        : wait < 60
            ? 'Still searching GPS… keep the phone near the windscreen'
            : 'No GPS yet. Check Location is ON and set to High accuracy';
    final heading = fix != null && fix.heading >= 0 && fix.heading <= 360 ? fix.heading : null;
    final top = MediaQuery.of(context).padding.top;

    final gps = t.gpsState;
    final net = t.netState;
    final gpsLevel = gps == GpsState.connected ? Level.good : gps == GpsState.weak ? Level.warn : Level.bad;
    final netLevel = net == NetState.connected ? Level.good : net == NetState.unstable ? Level.warn : Level.bad;
    final gpsText = gps == GpsState.unavailable || fix == null
        ? 'No GPS'
        : accuracyLevel(fix.accuracy) == AccuracyLevel.poor
            ? 'GPS poor'
            : 'GPS ±${fix.accuracy.round()} m';
    final netText = net == NetState.connected
        ? 'Online'
        : (t.offline || net == NetState.offline) && t.queuedCount > 0
            ? 'Offline · ${t.queuedCount} saved'
            : net == NetState.unstable
                ? 'Unstable'
                : 'Offline';

    final nextStop = t.nextStopKnown ? (t.nextStopName ?? 'All stops reached') : (travelStops.isNotEmpty ? travelStops.first.name : '-');
    final progress = info.total == 0 ? 0.0 : info.passed / info.total;

    return Column(children: [
      // ================= MAP =================
      Expanded(
        child: Stack(children: [
          Positioned.fill(
            child: TripMap(
              key: _mapKey,
              route: info.route,
              direction: trip.direction,
              position: shown == null ? null : LatLng(shown.latitude, shown.longitude),
              start: startFix == null ? null : LatLng(startFix.latitude, startFix.longitude),
              heading: heading,
              height: double.infinity,
              radius: 0,
              waitingText: waitingText,
              badgeBottom: 72,
            ),
          ),
          if (fix == null && shown != null)
            Positioned(
              left: 12,
              right: 12,
              bottom: 72,
              child: Center(
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  decoration: BoxDecoration(color: BrandColors.ink.withValues(alpha: 0.9), borderRadius: BorderRadius.circular(14)),
                  child: Text(waitingText, style: const TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.w600)),
                ),
              ),
            ),
          // Banner: LIVE · bus · run, FROM -> TO
          Positioned(left: 12, right: 12, top: top + 8, child: _LiveBanner(info: info)),
          // Map buttons
          Positioned(
            right: 12,
            top: top + 96,
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              _MapButton(icon: Icons.my_location_rounded, tooltip: 'Centre on bus', onTap: () => _mapKey.currentState?.recenter()),
              const SizedBox(height: 10),
              _MapButton(icon: Icons.route_rounded, tooltip: 'Show whole route', onTap: () => _mapKey.currentState?.showWholeRoute()),
              const SizedBox(height: 10),
              _MapButton(icon: Icons.home_rounded, tooltip: 'Home (duty keeps running)', onTap: trips.minimizeDuty),
            ]),
          ),
          // SOS + message passengers: left column under the banner (the right side holds the map buttons,
          // and stacking four there would run into the timer chip on short phones).
          Positioned(
            left: 12,
            top: top + 96,
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              // Opens a sheet; sending needs a press-and-hold there, so a stray tap does nothing.
              SosButton(busId: trip.busId),
              const SizedBox(height: 12),
              // Traffic / breakdown / running late -> push to the passengers of this bus.
              _MapButton(icon: Icons.campaign_rounded, tooltip: 'Message passengers (delay / breakdown)', onTap: () => showDelaySheet(context)),
            ]),
          ),
          // Speed (turns red above the admin's speed limit)
          Positioned(
            left: 12,
            bottom: 12,
            child: _DarkChip(
              color: overLimit ? BrandColors.red : null,
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, mainAxisSize: MainAxisSize.min, children: [
                  Text(speedKmh?.toString() ?? '--',
                      style: const TextStyle(color: Colors.white, fontSize: 24, fontWeight: FontWeight.w800, height: 1, fontFeatures: [FontFeature.tabularFigures()])),
                  const SizedBox(width: 4),
                  const Text('km/h', style: TextStyle(color: Colors.white70, fontSize: 12, fontWeight: FontWeight.w600)),
                ]),
                if (limit != null)
                  Text(overLimit ? 'SLOW DOWN · limit $limit' : 'Limit $limit',
                      style: TextStyle(color: overLimit ? Colors.white : Colors.white60, fontSize: 11, fontWeight: FontWeight.w700)),
              ]),
            ),
          ),
          // Trip timer
          Positioned(
            right: 12,
            bottom: 12,
            child: _DarkChip(
              child: Column(crossAxisAlignment: CrossAxisAlignment.end, mainAxisSize: MainAxisSize.min, children: [
                _Elapsed(trip.startTime),
                Text('Since ${clockTime(trip.startTime)}', style: const TextStyle(color: Colors.white70, fontSize: 11, fontWeight: FontWeight.w500)),
              ]),
            ),
          ),
        ]),
      ),

      // ================= NEXT STOP CARD =================
      Container(
        decoration: BoxDecoration(
          color: context.surface,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(22)),
          boxShadow: const [BoxShadow(color: Color(0x22000000), blurRadius: 16, offset: Offset(0, -4))],
        ),
        padding: const EdgeInsets.fromLTRB(Ui.pad, 14, Ui.pad, 12),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          GpsOffBanner(reportedOff: t.gpsOff, onTurnedOn: _resume),
          if (_resumeError != null) ...[ErrorBanner(_resumeError!, onRetry: _resume), const SizedBox(height: 8)],
          if (t.mockDetected) ...[
            const ErrorBanner('A fake (mock) GPS app is active. BusMate will not send fake locations. Turn it off in Developer options.'),
            const SizedBox(height: 8),
          ],
          if (t.lastServerMessage != null) ...[ErrorBanner(t.lastServerMessage!), const SizedBox(height: 8)],
          Row(children: [
            const IconTile(icon: Icons.near_me_rounded, color: BrandColors.amber, size: 44, solid: true),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(t.nextStopMeters == null ? 'Next Stop' : 'Next Stop (${distanceText(t.nextStopMeters!.toDouble())})',
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: context.hint)),
                const SizedBox(height: 2),
                AnimatedSwitcher(
                  duration: const Duration(milliseconds: 300),
                  child: Text(nextStop,
                      key: ValueKey(nextStop),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800, height: 1.2)),
                ),
              ]),
            ),
            if (t.nextStopEtaSeconds != null) ...[
              const SizedBox(width: 8),
              Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                Text('ETA', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: context.hint)),
                Text(minutesText(t.nextStopEtaSeconds!),
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: context.amberText)),
              ]),
            ],
          ]),
          if (info.arriveAt != null) ...[
            const SizedBox(height: 10),
            Row(children: [
              const Icon(Icons.flag_rounded, size: 18, color: BrandColors.green),
              const SizedBox(width: 6),
              Expanded(
                child: Text('Reach ${info.to}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
              ),
              const SizedBox(width: 8),
              Text(clockTime(info.arriveAt), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w900, color: BrandColors.green)),
            ]),
          ],
          const SizedBox(height: 10),
          CrowdRow(crowd: trips.crowd),
          const SizedBox(height: 10),
          Row(children: [
            Text('${info.passed} of ${info.total} stops', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
            const Spacer(),
            _MiniStatus(level: gpsLevel, text: gpsText),
            const SizedBox(width: 10),
            _MiniStatus(level: netLevel, text: netText),
          ]),
          const SizedBox(height: 8),
          AnimatedBar(value: progress, height: 7),
          if (t.stationary || trips.pendingTickets > 0) ...[
            const SizedBox(height: 6),
            Row(children: [
              if (t.stationary) const _MiniStatus(level: Level.good, text: 'Bus stopped · battery saver'),
              const Spacer(),
              if (trips.pendingTickets > 0)
                _MiniStatus(level: Level.warn, text: '${trips.pendingTickets} ticket${trips.pendingTickets == 1 ? '' : 's'} waiting for network'),
            ]),
          ],
          const SizedBox(height: 12),
          info.conductor
              ? HoldButton(
                  label: 'HOLD TO LEAVE DUTY',
                  icon: Icons.logout_rounded,
                  color: BrandColors.yellow,
                  busy: _ending,
                  onConfirmed: _end,
                )
              : HoldButton(label: 'HOLD TO END DUTY', icon: Icons.stop_rounded, busy: _ending, onConfirmed: _end),
        ]),
      ),
    ]);
  }
}

/// Everything the three tabs share about the running trip.
class _TripInfo {
  const _TripInfo({
    required this.trip,
    required this.busNumber,
    required this.route,
    required this.from,
    required this.to,
    required this.total,
    required this.passed,
    required this.arriveAt,
    this.speedLimitKmh,
    this.conductor = false,
  });
  final Trip trip;
  final String busNumber;
  final RouteInfo? route;
  final String from;
  final String to;
  final int total;
  final int passed;
  final DateTime? arriveAt;
  final int? speedLimitKmh;

  /// Conductor: "Leave duty" (the trip continues) instead of "End duty".
  final bool conductor;
}

class _LiveBanner extends StatelessWidget {
  const _LiveBanner({required this.info});
  final _TripInfo info;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 10, 10, 10),
      decoration: BoxDecoration(
        color: BrandColors.ink.withValues(alpha: 0.94),
        borderRadius: BorderRadius.circular(16),
        boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 14, offset: Offset(0, 5))],
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        Row(children: [
          const LiveDot(),
          const SizedBox(width: 8),
          Expanded(
            child: Text('LIVE · ${info.busNumber}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(color: Colors.white, fontSize: 13, fontWeight: FontWeight.w800, letterSpacing: 0.8)),
          ),
          if (info.trip.isSimulation) ...[const DemoTag(), const SizedBox(width: 6)],
          DirectionChip(info.trip.direction, onDark: true),
        ]),
        const SizedBox(height: 6),
        Row(children: [
          const LiveDot(size: 6, color: BrandColors.amber),
          const SizedBox(width: 9),
          Expanded(
            child: Text('${info.from.toUpperCase()}  →  ${info.to.toUpperCase()}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(color: Colors.white70, fontSize: 12, fontWeight: FontWeight.w700, letterSpacing: 0.3)),
          ),
        ]),
      ]),
    );
  }
}

class _MapButton extends StatelessWidget {
  const _MapButton({required this.icon, required this.tooltip, required this.onTap});
  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: tooltip,
      child: Material(
        color: context.surface,
        shape: const CircleBorder(),
        elevation: 3,
        shadowColor: Colors.black38,
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: SizedBox(width: 48, height: 48, child: Icon(icon, size: 22, color: context.isDarkTheme ? BrandColors.amber : BrandColors.ink)),
        ),
      ),
    );
  }
}

class _DarkChip extends StatelessWidget {
  const _DarkChip({required this.child, this.color});
  final Widget child;

  /// Background override (e.g. red when over the speed limit).
  final Color? color;

  @override
  Widget build(BuildContext context) {
    return AnimatedContainer(
      duration: const Duration(milliseconds: 250),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: color ?? BrandColors.ink.withValues(alpha: 0.9),
        borderRadius: BorderRadius.circular(14),
        boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 10, offset: Offset(0, 3))],
      ),
      child: child,
    );
  }
}

class _MiniStatus extends StatelessWidget {
  const _MiniStatus({required this.level, required this.text});
  final Level level;
  final String text;

  @override
  Widget build(BuildContext context) {
    final c = levelColor(level);
    return Row(mainAxisSize: MainAxisSize.min, children: [
      Container(width: 7, height: 7, decoration: BoxDecoration(color: c, shape: BoxShape.circle)),
      const SizedBox(width: 5),
      Text(text, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: level == Level.good ? context.hint : c)),
    ]);
  }
}

/// Stops tab: the route timeline with progress from the tracker.
class _StopsTab extends StatelessWidget {
  const _StopsTab({required this.info, required this.tracker, required this.onBack});
  final _TripInfo info;
  final LocationTracker tracker;
  final VoidCallback onBack;

  @override
  Widget build(BuildContext context) {
    final route = info.route;
    final hint = context.hint;
    return SafeArea(
      bottom: false,
      child: ListView(padding: const EdgeInsets.fromLTRB(8, 6, Ui.pad, 24), children: [
        Row(children: [
          IconButton(tooltip: 'Back to map', icon: const Icon(Icons.arrow_back_rounded), onPressed: onBack),
          const SizedBox(width: 2),
          const Text('Route Stops', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
        ]),
        Padding(
          padding: const EdgeInsets.only(left: 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${info.busNumber}${route == null ? '' : ' · ${route.title}'}', style: TextStyle(fontSize: 13, color: hint)),
            const SizedBox(height: 8),
            Row(children: [
              Text('${info.total} stops', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
              const SizedBox(width: 8),
              DirectionChip(info.trip.direction),
              const Spacer(),
              Text('${info.passed}/${info.total} done', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: hint)),
            ]),
            const SizedBox(height: 8),
            AnimatedBar(value: info.total == 0 ? 0.0 : info.passed / info.total, height: 6),
            const SizedBox(height: 14),
            if (route == null)
              Text('Route details are not available.', style: TextStyle(fontSize: 14, color: hint))
            else ...[
              Card(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(8, 8, 10, 8),
                  child: RouteTimeline(
                    route: route,
                    direction: info.trip.direction,
                    live: true,
                    passed: info.passed,
                    nextName: tracker.nextStopKnown ? tracker.nextStopName : null,
                    nextEtaSeconds: tracker.nextStopEtaSeconds,
                    nextMeters: tracker.nextStopMeters,
                  ),
                ),
              ),
              const SizedBox(height: 12),
              RouteTotalsCard(route: route, direction: info.trip.direction, arriveAt: info.arriveAt),
            ],
          ]),
        ),
      ]),
    );
  }
}

/// More tab: duty details, connection status, theme.
class _MoreTab extends StatelessWidget {
  const _MoreTab({required this.info, required this.tracker, required this.pendingTickets, required this.onHome});
  final _TripInfo info;
  final LocationTracker tracker;
  final int pendingTickets;
  final VoidCallback onHome;

  @override
  Widget build(BuildContext context) {
    final t = tracker;
    final fix = t.lastFix;
    final gps = t.gpsState;
    final net = t.netState;
    final hint = context.hint;
    return SafeArea(
      bottom: false,
      child: ListView(padding: const EdgeInsets.fromLTRB(Ui.pad, 14, Ui.pad, 24), children: [
        const Text('More', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
        const SizedBox(height: 2),
        Text('Duty details and connection', style: TextStyle(fontSize: 13, color: hint)),
        const SizedBox(height: 16),
        const SectionLabel('This duty'),
        Card(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
            child: Column(children: [
              SummaryRow(icon: Icons.directions_bus_rounded, label: 'Bus', value: info.busNumber, highlight: true),
              const Divider(),
              SummaryRow(icon: Icons.route_rounded, label: 'Route', value: info.route?.title ?? info.trip.routeTitle ?? '-'),
              const Divider(),
              SummaryRow(icon: Icons.swap_vert_rounded, label: 'Direction', value: directionLabel(info.trip.direction)),
              if (info.trip.busClass != null) ...[
                const Divider(),
                SummaryRow(icon: Icons.airline_seat_recline_extra_rounded, label: 'Bus type', value: info.trip.busClass!),
              ],
              if (info.trip.driverName != null) ...[
                const Divider(),
                SummaryRow(icon: Icons.airline_seat_recline_normal_rounded, label: 'Driver', value: info.trip.driverName!),
              ],
              const Divider(),
              SummaryRow(icon: Icons.trip_origin_rounded, label: 'From', value: info.from),
              const Divider(),
              SummaryRow(icon: Icons.flag_rounded, label: 'To', value: info.to),
              const Divider(),
              SummaryRow(icon: Icons.play_circle_outline_rounded, label: 'Started', value: clockTime(info.trip.startTime)),
              if (info.arriveAt != null) ...[
                const Divider(),
                SummaryRow(icon: Icons.schedule_rounded, label: 'Expected arrival', value: clockTime(info.arriveAt)),
              ],
            ]),
          ),
        ),
        const SizedBox(height: 18),
        const SectionLabel('Connection'),
        Card(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
            child: Column(children: [
              StatusLine(
                icon: Icons.gps_fixed_rounded,
                label: 'GPS',
                value: gps == GpsState.unavailable || fix == null ? (t.secondsWithoutFix < 60 ? 'Searching…' : 'No signal') : accuracyLabel(fix.accuracy),
                level: gps == GpsState.connected ? Level.good : (gps == GpsState.weak || (fix == null && t.secondsWithoutFix < 60)) ? Level.warn : Level.bad,
              ),
              const Divider(),
              StatusLine(
                icon: net == NetState.offline ? Icons.wifi_off_rounded : Icons.wifi_rounded,
                label: 'Network',
                value: net == NetState.connected ? 'Online' : net == NetState.unstable ? 'Unstable' : 'Offline',
                level: net == NetState.connected ? Level.good : net == NetState.unstable ? Level.warn : Level.bad,
              ),
              const Divider(),
              StatusLine(
                icon: Icons.cloud_upload_outlined,
                label: 'Last sent',
                value: agoText(t.lastSentAt),
                level: t.lastSentAt == null ? Level.warn : Level.good,
              ),
              const Divider(),
              StatusLine(
                icon: Icons.battery_saver_rounded,
                label: 'GPS mode',
                value: t.stationary ? 'Stopped · low power' : 'Moving · high accuracy',
                level: Level.good,
              ),
              if (t.queuedCount > 0) ...[
                const Divider(),
                StatusLine(icon: Icons.inbox_rounded, label: 'Saved points', value: '${t.queuedCount} to send', level: Level.warn),
              ],
              if (pendingTickets > 0) ...[
                const Divider(),
                StatusLine(icon: Icons.confirmation_number_outlined, label: 'Tickets', value: '$pendingTickets waiting', level: Level.warn),
              ],
            ]),
          ),
        ),
        const SizedBox(height: 18),
        const SectionLabel('Appearance'),
        const Card(child: ThemeSwitchTile()),
        const SizedBox(height: 18),
        OutlinedButton.icon(
          onPressed: onHome,
          icon: const Icon(Icons.home_rounded, size: 20),
          label: const Text('Go to home (duty keeps running)'),
        ),
        const SizedBox(height: 16),
        Text(info.conductor ? 'To finish, go to Live and press and hold LEAVE DUTY.' : 'To finish, go to Live and press and hold END DUTY.',
            textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: hint)),
        const SizedBox(height: 24),
        const CreditFooter(),
      ]),
    );
  }
}

/// Duty timer "00:12:36". Only this small text rebuilds every second (not the map), which saves battery.
class _Elapsed extends StatefulWidget {
  const _Elapsed(this.start);
  final DateTime? start;
  @override
  State<_Elapsed> createState() => _ElapsedState();
}

class _ElapsedState extends State<_Elapsed> {
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final elapsed = widget.start == null ? Duration.zero : DateTime.now().difference(widget.start!);
    return Text(clockDuration(elapsed.isNegative ? Duration.zero : elapsed),
        style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w800, fontFeatures: [FontFeature.tabularFigures()]));
  }
}

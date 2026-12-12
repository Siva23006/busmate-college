import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../models/models.dart';
import '../providers/passenger_provider.dart';
import '../theme/app_theme.dart';
import '../utils/format.dart';
import '../widgets/app_bar.dart';
import '../widgets/bus_map.dart';
import '../widgets/bus_widgets.dart';
import '../widgets/common.dart';
import '../widgets/trip_actions.dart';

/// Track one bus live: map, ETA to the passenger's stop, upcoming stops, crowd, crew messages,
/// stop alert, "I'm on this bus", share trip and SOS.
class TrackScreen extends StatefulWidget {
  const TrackScreen({super.key, required this.busId, this.fromStopId, this.toStopId, this.embedded = false});
  final int busId;

  /// From / To of the passenger's search (prefills the stop alert).
  final int? fromStopId;
  final int? toStopId;

  /// Shown inside the "My trip" tab (no back button).
  final bool embedded;

  @override
  State<TrackScreen> createState() => _TrackScreenState();
}

class _TrackScreenState extends State<TrackScreen> {
  late final PassengerProvider _p;

  @override
  void initState() {
    super.initState();
    _p = context.read<PassengerProvider>();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _p.track(widget.busId);
    });
  }

  @override
  void dispose() {
    _p.untrack(widget.busId);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<PassengerProvider>();
    final pal = Palette.of(context);
    final s = p.liveFor(widget.busId);
    final w = p.watch;
    final myWatch = (w != null && w.busId == widget.busId) ? w : null;
    final boardingId = myWatch != null ? myWatch.boardingStopId : widget.fromStopId;
    final destinationId = myWatch != null ? myWatch.destinationStopId : widget.toStopId;
    final top = MediaQuery.paddingOf(context).top;
    final canPop = !widget.embedded && Navigator.of(context).canPop();

    return Scaffold(
      body: LayoutBuilder(builder: (context, c) {
        final mapH = (c.maxHeight * 0.40).clamp(220.0, 420.0);
        return Column(children: [
          SizedBox(
            height: mapH,
            child: Stack(children: [
              Positioned.fill(
                child: BusMapView(
                  busId: widget.busId,
                  boardingStopId: boardingId,
                  destinationStopId: destinationId,
                  topPadding: top + 56,
                  controlsBottom: 26,
                ),
              ),
              if (canPop) Positioned(left: 4, top: top + 4, child: const BmBackButton(onMap: true)),
              if (s != null && s.bus != null)
                Positioned(right: 12, top: top + 14, child: _StatusPill(s: s)),
            ]),
          ),
          Expanded(
            child: Transform.translate(
              offset: const Offset(0, -16),
              child: Container(
                decoration: BoxDecoration(
                  color: pal.bg,
                  borderRadius: const BorderRadius.vertical(top: Radius.circular(22)),
                  boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: pal.dark ? 0.5 : 0.08), blurRadius: 18, offset: const Offset(0, -4))],
                ),
                child: RefreshIndicator(
                  onRefresh: () => p.fetchBus(widget.busId),
                  child: ListView(
                    padding: const EdgeInsets.fromLTRB(16, 16, 16, 28),
                    children: _content(context, p, s, myWatch, boardingId, destinationId),
                  ),
                ),
              ),
            ),
          ),
        ]);
      }),
    );
  }

  List<Widget> _content(BuildContext context, PassengerProvider p, BusLive? s, Watch? myWatch, int? boardingId, int? destinationId) {
    final pal = Palette.of(context);
    final bus = s?.bus;
    if (s == null || bus == null) {
      return [
        if (s?.error != null)
          ErrorBanner(s!.error!, onRetry: () => p.fetchBus(widget.busId))
        else
          const Padding(padding: EdgeInsets.all(40), child: Center(child: CircularProgressIndicator(strokeWidth: 2.5))),
      ];
    }
    final route = s.route;
    final dir = s.direction;
    final from = route?.fromFor(dir) ?? '';
    final to = route?.toFor(dir) ?? '';
    final speed = s.location?.speedKmh;
    final next = s.eta?.nextStop;

    return [
      // ---------- Bus + route ----------
      FadeSlideIn(
        child: Row(children: [
          RouteBadge(bus.routeNumber ?? route?.number, large: true),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Flexible(
                  child: Text(bus.busNumber,
                      maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: pal.text)),
                ),
                if (s.isSimulation) ...[const SizedBox(width: 8), const DemoTag()],
              ]),
              const SizedBox(height: 2),
              Text(
                from.isNotEmpty && to.isNotEmpty ? '$from → $to' : (bus.routeName ?? route?.name ?? ''),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12.5, color: pal.muted, fontWeight: FontWeight.w600),
              ),
              const SizedBox(height: 4),
              Row(children: [
                BusClassChip(busClass: bus.busClass),
                if (bus.busClass != null) const SizedBox(width: 6),
                Flexible(
                  child: Text(bus.routeName ?? '',
                      maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11.5, color: pal.muted)),
                ),
              ]),
            ]),
          ),
        ]),
      ),
      const SizedBox(height: 12),
      if (s.running) ...[FadeSlideIn(index: 1, child: FreshnessLine(s: s)), const SizedBox(height: 12)],
      if (s.message != null) FadeSlideIn(index: 1, child: DriverMessageBanner(message: s.message, onDismiss: () => p.dismissMessage(widget.busId))),

      // ---------- The answer ----------
      FadeSlideIn(index: 2, child: _EtaCard(s: s, myWatch: myWatch, boardingId: boardingId, destinationId: destinationId)),
      if (s.running) ...[
        const SizedBox(height: 10),
        FadeSlideIn(
          index: 3,
          child: Row(children: [
            Expanded(child: StatTile(icon: Icons.near_me_rounded, label: 'Next stop', value: next == null ? '-' : next.name)),
            const SizedBox(width: 8),
            Expanded(child: StatTile(icon: Icons.speed_rounded, label: 'Speed', value: speed == null ? '-' : '${speed.round()} km/h')),
            const SizedBox(width: 8),
            Expanded(
              child: StatTile(
                icon: crowdIcon(s.crowd?.level),
                color: s.crowd == null ? null : crowdColor(s.crowd!.level),
                label: 'Crowd',
                value: s.crowd == null ? '-' : crowdText(s.crowd!.level, s.crowd!.levelText),
              ),
            ),
          ]),
        ),
      ],
      const SizedBox(height: 14),

      // ---------- Alert / on board / share ----------
      FadeSlideIn(
        index: 4,
        child: myWatch != null
            ? _WatchCard(watch: myWatch, s: s)
            : FilledButton.icon(
                onPressed: () => showStopAlertSheet(context, busId: widget.busId, boardingStopId: boardingId, destinationStopId: destinationId),
                icon: const Icon(Icons.alarm_add_rounded, size: 20),
                label: const Text('Set stop alert'),
              ),
      ),
      const SizedBox(height: 12),
      FadeSlideIn(index: 5, child: SosButton(busId: widget.busId)),
      const SizedBox(height: 20),

      // ---------- Upcoming stops ----------
      FadeSlideIn(
        index: 6,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          SectionLabel(s.running ? 'Upcoming stops' : 'Stops on this route',
              trailing: Text('Estimated, not guaranteed', style: TextStyle(fontSize: 11, color: pal.muted))),
          BmCard(
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
            child: _StopList(s: s, boardingId: boardingId, destinationId: destinationId),
          ),
        ]),
      ),
    ];
  }
}

/// LIVE / ESTIMATED / NOT RUNNING pill over the map.
class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.s});
  final BusLive s;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final (String label, Level level) = !s.running
        ? (s.tripCompleted ? ('TRIP ENDED', Level.good) : ('NOT RUNNING', Level.warn))
        : (s.unreliable ? ('NO SIGNAL', Level.bad) : (s.estimated ? ('ESTIMATED', Level.warn) : ('LIVE', Level.good)));
    return DecoratedBox(
      decoration: BoxDecoration(color: pal.card, borderRadius: BorderRadius.circular(999), boxShadow: pal.floatShadow),
      child: PhaseChip(label: label, level: level, pulse: s.running && !s.estimated),
    );
  }
}

/// Big answer: when the bus reaches the passenger's stop.
class _EtaCard extends StatelessWidget {
  const _EtaCard({required this.s, this.myWatch, this.boardingId, this.destinationId});
  final BusLive s;
  final Watch? myWatch;
  final int? boardingId;
  final int? destinationId;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    if (!s.running) {
      final done = s.tripCompleted;
      return BmCard(
        child: Row(children: [
          IconTile(icon: done ? Icons.check_circle_rounded : Icons.schedule_rounded, color: done ? BrandColors.green : BrandColors.amber, size: 44),
          const SizedBox(width: 14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(done ? 'Trip completed' : 'This bus is not running now',
                  style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700, color: pal.text)),
              const SizedBox(height: 3),
              Text(
                done ? 'The bus reached its last stop.' : 'Live arrival times appear as soon as the crew starts the trip.',
                style: TextStyle(fontSize: 12.5, color: pal.muted, height: 1.3),
              ),
            ]),
          ),
        ]),
      );
    }

    // Which stop matters: boarding stop until the bus passes it (or the passenger is on board), then destination.
    final boarding = s.etaStop(boardingId);
    final destination = s.etaStop(destinationId);
    final onboard = myWatch?.onboard ?? false;
    EtaStop? target;
    String verb;
    if (!onboard && boarding != null && !boarding.passed) {
      target = boarding;
      verb = 'Arrives at';
    } else if (destination != null && !destination.passed) {
      target = destination;
      verb = 'Reaches';
    } else {
      target = s.eta?.nextStop;
      verb = 'Next stop';
    }
    final secs = s.etaFor(target);
    final passedMine = boarding != null && boarding.passed && !onboard && (destination == null || myWatch == null);
    final big = secs == null ? '--' : (secs < 60 ? 'Now' : etaText(secs));
    final at = secs == null ? null : DateTime.now().add(Duration(seconds: secs));

    return BmCard(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
      borderColor: BrandColors.amber.withValues(alpha: 0.55),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(
            child: Text(
              target == null ? 'Waiting for the next update' : '$verb ${target.name}',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: pal.muted),
            ),
          ),
          if (s.estimated) const EstimatedBadge(),
        ]),
        const SizedBox(height: 4),
        Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          AnimatedSwitcher(
            duration: const Duration(milliseconds: 300),
            transitionBuilder: (child, anim) => FadeTransition(opacity: anim, child: child),
            child: Text(big,
                key: ValueKey(big),
                style: TextStyle(fontSize: 32, fontWeight: FontWeight.w900, color: pal.accentText, height: 1.05, letterSpacing: -0.5)),
          ),
          const SizedBox(width: 10),
          if (at != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Text('at ${clockTime(at)}', style: TextStyle(fontSize: 13, color: pal.muted, fontWeight: FontWeight.w600)),
            ),
          const Spacer(),
          if (s.crowd != null) Padding(padding: const EdgeInsets.only(bottom: 4), child: CrowdChip(crowd: s.crowd)),
        ]),
        if (target?.remainingMeters != null) ...[
          const SizedBox(height: 4),
          Text('${distanceText(target!.remainingMeters)} away', style: TextStyle(fontSize: 12, color: pal.muted)),
        ],
        if (passedMine) ...[
          const SizedBox(height: 6),
          const Text('The bus has already passed your boarding stop.',
              style: TextStyle(fontSize: 12.5, color: BrandColors.red, fontWeight: FontWeight.w600)),
        ],
        if (s.unreliable) ...[
          const SizedBox(height: 6),
          Text('No position from this bus for a long time. Times may be far off.',
              style: TextStyle(fontSize: 12, color: pal.muted, fontStyle: FontStyle.italic)),
        ],
      ]),
    );
  }
}

/// The active stop alert on this bus: stops, "I'm on this bus", share, edit, end.
class _WatchCard extends StatelessWidget {
  const _WatchCard({required this.watch, required this.s});
  final Watch watch;
  final BusLive s;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final p = context.watch<PassengerProvider>();
    final sending = p.sharingLocation;
    return BmCard(
      padding: const EdgeInsets.fromLTRB(14, 14, 14, 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          const IconTile(icon: Icons.alarm_on_rounded, color: BrandColors.amber, size: 36),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Stop alert is on', style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w800, color: pal.text)),
              Text(
                [
                  if (watch.boardingStopName != null && !watch.onboard) '${watch.boardingStopName}',
                  watch.destinationStopName ?? 'Destination not set',
                ].join(' → '),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12.5, color: pal.muted, fontWeight: FontWeight.w600),
              ),
            ]),
          ),
          IconButton(
            tooltip: 'Edit alert',
            icon: Icon(Icons.edit_rounded, size: 20, color: pal.muted),
            onPressed: () => showStopAlertSheet(context, busId: watch.busId),
          ),
        ]),
        const SizedBox(height: 6),
        Text(
          [
            if (watch.boardingStopName != null && !watch.onboard) 'Alert ${watch.alertMinutes} min before boarding',
            'wake me ${_km(watch.alertKm)} before ${watch.destinationStopName ?? 'my stop'}',
          ].join(' · '),
          style: TextStyle(fontSize: 12, color: pal.muted),
        ),
        const Divider(height: 20),
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          dense: true,
          title: const Text("I'm on this bus", style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
          subtitle: Text(
            watch.onboard
                ? (sending
                    ? 'Helping show the bus · last sent ${p.lastLocationSentAt == null ? 'soon' : agoText(p.lastLocationSentAt)}'
                    : 'Location help pauses when BusMate is in the background')
                : 'Turn on after you board. Your phone helps when the crew phone has no network.',
            style: const TextStyle(fontSize: 12),
          ),
          value: watch.onboard,
          onChanged: s.tripCompleted ? null : (v) => setOnboardFlow(context, v),
        ),
        const SizedBox(height: 6),
        Row(children: [
          Expanded(
            child: OutlinedButton.icon(
              onPressed: () => shareMyTrip(context),
              icon: const Icon(Icons.share_rounded, size: 18),
              label: const Text('Share trip'),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: OutlinedButton.icon(
              style: OutlinedButton.styleFrom(
                foregroundColor: BrandColors.red,
                side: BorderSide(color: BrandColors.red.withValues(alpha: 0.4)),
              ),
              onPressed: () => confirmEndAlert(context),
              icon: const Icon(Icons.notifications_off_rounded, size: 18),
              label: const Text('End alert'),
            ),
          ),
        ]),
      ]),
    );
  }

  static String _km(double km) => km == km.roundToDouble() ? '${km.round()} km' : '${km.toStringAsFixed(1)} km';
}

/// Upcoming stops with ETA (or the route's stops when the bus is not running).
class _StopList extends StatelessWidget {
  const _StopList({required this.s, this.boardingId, this.destinationId});
  final BusLive s;
  final int? boardingId;
  final int? destinationId;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final eta = s.eta;
    final rows = <Widget>[];

    String? tagFor(int id) {
      if (id == destinationId) return 'Your stop';
      if (id == boardingId) return 'Boarding';
      return null;
    }

    if (s.running && eta != null && eta.stops.isNotEmpty) {
      final upcoming = eta.stops.where((x) => !x.passed).toList();
      final passedCount = eta.stops.length - upcoming.length;
      if (passedCount > 0) {
        rows.add(Padding(
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Text('$passedCount stop${passedCount == 1 ? '' : 's'} passed',
              style: TextStyle(fontSize: 12, color: pal.muted, fontWeight: FontWeight.w600)),
        ));
      }
      for (var i = 0; i < upcoming.length; i++) {
        final st = upcoming[i];
        final secs = s.etaFor(st);
        rows.add(_StopRow(
          order: st.order,
          name: st.name,
          tag: tagFor(st.stopId),
          next: i == 0,
          last: i == upcoming.length - 1,
          right: secs == null ? '-' : etaText(secs),
          rightSub: secs == null ? (st.remainingMeters == null ? null : distanceText(st.remainingMeters)) : clockTime(DateTime.now().add(Duration(seconds: secs))),
        ));
      }
      if (upcoming.isEmpty) {
        rows.add(Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Text('The bus has passed all stops.', style: TextStyle(fontSize: 13, color: pal.muted)),
        ));
      }
    } else {
      final stops = s.travelStops;
      if (stops.isEmpty) {
        rows.add(Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: Text(s.loading ? 'Loading stops…' : 'No stops to show.', style: TextStyle(fontSize: 13, color: pal.muted)),
        ));
      }
      for (var i = 0; i < stops.length; i++) {
        rows.add(_StopRow(
          order: stops[i].order,
          name: stops[i].name,
          tag: tagFor(stops[i].id),
          next: false,
          last: i == stops.length - 1,
          right: null,
        ));
      }
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: rows);
  }
}

class _StopRow extends StatelessWidget {
  const _StopRow({required this.order, required this.name, this.tag, required this.next, required this.last, this.right, this.rightSub});
  final int order;
  final String name;
  final String? tag;
  final bool next;
  final bool last;
  final String? right;
  final String? rightSub;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final mine = tag != null;
    final dotColor = mine ? BrandColors.amber : (next ? BrandColors.green : pal.muted.withValues(alpha: 0.6));
    return IntrinsicHeight(
      child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        SizedBox(
          width: 26,
          child: Column(children: [
            const SizedBox(height: 14),
            Container(
              width: mine || next ? 14 : 10,
              height: mine || next ? 14 : 10,
              decoration: BoxDecoration(
                color: mine || next ? dotColor : pal.card,
                shape: BoxShape.circle,
                border: Border.all(color: dotColor, width: 2.5),
              ),
            ),
            if (!last) Expanded(child: Container(width: 2, color: pal.line)),
          ]),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 9),
            child: Row(children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('$order. $name',
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13.5, fontWeight: mine || next ? FontWeight.w800 : FontWeight.w600, color: pal.text)),
                  if (tag != null || next)
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text(tag ?? 'Next stop',
                          style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: mine ? BrandColors.yellow : BrandColors.green)),
                    ),
                ]),
              ),
              if (right != null)
                Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                  Text(right!, style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w800, color: pal.text)),
                  if (rightSub != null) Text(rightSub!, style: TextStyle(fontSize: 11, color: pal.muted)),
                ]),
            ]),
          ),
        ),
      ]),
    );
  }
}

/// "My trip" tab: the active alert's bus, or a friendly empty state.
class MyTripTab extends StatelessWidget {
  const MyTripTab({super.key, required this.onFindBus});
  final VoidCallback onFindBus;

  @override
  Widget build(BuildContext context) {
    final p = context.watch<PassengerProvider>();
    final w = p.watch;
    if (w != null) return TrackScreen(key: ValueKey('trip_${w.busId}'), busId: w.busId, embedded: true);
    final pal = Palette.of(context);
    return Scaffold(
      appBar: bmAppBar(context, 'My trip'),
      body: RefreshIndicator(
        onRefresh: p.loadHome,
        child: ListView(padding: const EdgeInsets.fromLTRB(16, 16, 16, 24), children: [
          if (p.homeLoading && !p.homeLoaded)
            const Padding(padding: EdgeInsets.all(40), child: Center(child: CircularProgressIndicator(strokeWidth: 2.5)))
          else
            FadeSlideIn(
              child: BmCard(
                padding: const EdgeInsets.fromLTRB(20, 28, 20, 22),
                child: Column(children: [
                  const IconTile(icon: Icons.directions_bus_outlined, size: 54),
                  const SizedBox(height: 14),
                  Text('No active trip', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: pal.text)),
                  const SizedBox(height: 6),
                  Text('Find your bus, open it and tap "Set stop alert". Your phone rings before your stop, and you can share the trip with family.',
                      textAlign: TextAlign.center, style: TextStyle(fontSize: 13, color: pal.muted, height: 1.4)),
                  const SizedBox(height: 18),
                  FilledButton.icon(
                    onPressed: onFindBus,
                    icon: const Icon(Icons.search_rounded, size: 18),
                    label: const Text('Find a bus'),
                  ),
                ]),
              ),
            ),
        ]),
      ),
    );
  }
}

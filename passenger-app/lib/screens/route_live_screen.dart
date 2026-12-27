import 'dart:async';

import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../models/route_live.dart';
import '../providers/passenger_provider.dart';
import '../services/location_service.dart';
import '../theme/app_theme.dart';
import '../utils/format.dart';
import '../widgets/app_bar.dart';
import '../widgets/bus_widgets.dart';
import '../widgets/common.dart';
import '../widgets/depth.dart';
import 'route_timetable_screen.dart';
import 'track_screen.dart';

/// Search by the bus number passengers use ("200", "201"): every bus that has started and where it
/// is now, the ones starting next, and an alarm for "any bus near my stop".
class RouteLiveScreen extends StatefulWidget {
  const RouteLiveScreen({super.key, required this.number});
  final String number;

  @override
  State<RouteLiveScreen> createState() => _RouteLiveScreenState();
}

class _RouteLiveScreenState extends State<RouteLiveScreen> with WidgetsBindingObserver {
  static const _every = Duration(seconds: 15);
  late String _number = widget.number.trim().toUpperCase();
  RouteLiveResult? _data;
  String? _error;
  bool _loading = false;
  bool _locating = false;
  DateTime? _loadedAt;
  String? _stop;

  /// null = both directions.
  String? _direction;
  bool _showUpcoming = false;
  bool _tabChosen = false;
  Timer? _timer;
  int _request = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _stop = context.read<PassengerProvider>().myStops[_number];
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
    _startTimer();
  }

  void _startTimer() {
    _timer?.cancel();
    _timer = Timer.periodic(_every, (_) {
      // Another screen is on top: do not use data.
      if (mounted && (ModalRoute.of(context)?.isCurrent ?? true)) _load(quiet: true);
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _load(quiet: true);
      _startTimer();
    } else if (state == AppLifecycleState.paused) {
      _timer?.cancel();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load({bool quiet = false}) async {
    if (quiet && _loading) return;
    final id = ++_request; // only the newest answer is shown
    setState(() {
      _loading = true;
      if (!quiet) _error = null;
    });
    final p = context.read<PassengerProvider>();
    try {
      final r = await p.routeLive(_number, stop: _stop);
      if (!mounted || id != _request) return;
      setState(() {
        _data = r;
        _error = null;
        _loadedAt = DateTime.now();
        // Nothing running yet: open on the buses that start next.
        if (!_tabChosen && r.routes.isNotEmpty) _showUpcoming = r.routes.every((x) => x.running.isEmpty);
      });
      if (r.routes.isNotEmpty && !quiet) p.addRecentNumber(_number);
    } on ApiException catch (e) {
      if (mounted && id == _request && (!quiet || _data == null)) setState(() => _error = e.message);
    } finally {
      if (mounted && id == _request) setState(() => _loading = false);
    }
  }

  void _setNumber(String n) {
    setState(() {
      _number = n;
      _stop = context.read<PassengerProvider>().myStops[n];
      _data = null;
      _direction = null;
      _tabChosen = false;
    });
    _load();
  }

  void _setStop(String? name) {
    context.read<PassengerProvider>().setMyStop(_number, name);
    setState(() => _stop = name);
    _load();
  }

  /// All stops of the routes with this number, each name once.
  List<StopInfo> get _stops {
    final seen = <String>{};
    return [
      for (final r in _data?.routes ?? const <RouteLive>[])
        for (final s in r.stops)
          if (seen.add(s.name.toLowerCase())) s,
    ];
  }

  Future<void> _pickStop() async {
    final stops = _stops;
    if (stops.isEmpty) return;
    final picked = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      backgroundColor: Palette.of(context).card,
      builder: (c) => ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(c).height * 0.75),
        child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(8, 0, 8, 20), children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 0, 14, 8),
            child: Text('Where do you wait for bus $_number?', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: Palette.of(c).text)),
          ),
          ListTile(
            leading: const IconTile(icon: Icons.my_location_rounded, color: BrandColors.green),
            title: const Text('Use the stop nearest to me'),
            onTap: () => Navigator.pop(c, '*near'),
          ),
          for (final s in stops)
            ListTile(
              leading: IconTile(icon: s.name == _stop ? Icons.check_rounded : Icons.place_rounded, color: s.name == _stop ? BrandColors.green : BrandColors.amber),
              title: Text(s.name),
              onTap: () => Navigator.pop(c, s.name),
            ),
          if (_stop != null)
            ListTile(
              leading: const IconTile(icon: Icons.close_rounded, color: BrandColors.red),
              title: const Text('Show the whole route'),
              onTap: () => Navigator.pop(c, '*none'),
            ),
        ]),
      ),
    );
    if (picked == null || !mounted) return;
    if (picked == '*none') return _setStop(null);
    if (picked != '*near') return _setStop(picked);
    await _useNearest(stops);
  }

  Future<void> _useNearest(List<StopInfo> stops) async {
    if (_locating) return;
    setState(() => _locating = true);
    final pos = await LocationService.current();
    if (!mounted) return;
    setState(() => _locating = false);
    final messenger = ScaffoldMessenger.of(context);
    final placed = stops.where((s) => s.latitude != 0 || s.longitude != 0).toList();
    if (pos == null || placed.isEmpty) {
      messenger.showSnackBar(const SnackBar(content: Text('Your location is off or not allowed. Choose the stop from the list.')));
      return;
    }
    double d(StopInfo s) => Geolocator.distanceBetween(pos.latitude, pos.longitude, s.latitude, s.longitude);
    final best = placed.reduce((a, b) => d(a) <= d(b) ? a : b);
    messenger.showSnackBar(SnackBar(content: Text('${best.name} is nearest, ${distanceText(d(best))} away.')));
    _setStop(best.name);
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<PassengerProvider>();
    final pal = Palette.of(context);
    final data = _data;
    final routes = data?.routes ?? const <RouteLive>[];
    bool dir(String? d) => _direction == null || d == _direction;
    final running = [for (final r in routes) ...r.running.where((b) => dir(b.bus.direction))];
    final upcoming = [for (final r in routes) ...r.upcoming.where((b) => dir(b.direction))];
    final first = routes.isEmpty ? null : routes.first;
    final hasStop = _stop != null && _stops.any((s) => s.name == _stop);

    return Scaffold(
      appBar: bmAppBar(
        context,
        'Bus $_number',
        subtitle: _loadedAt == null ? 'Finding your buses…' : 'Updated ${clockTime(_loadedAt)}, refreshes by itself',
        actions: [IconButton(tooltip: 'Refresh', onPressed: _loading ? null : _load, icon: const Icon(Icons.refresh_rounded))],
      ),
      bottomNavigationBar: first == null
          ? null
          : SafeArea(
              minimum: const EdgeInsets.fromLTRB(16, 8, 16, 14),
              child: FilledButton.icon(
                style: FilledButton.styleFrom(backgroundColor: BrandColors.amber, foregroundColor: BrandColors.ink),
                onPressed: () => hasStop ? showStopAlarmSheet(context, routes: routes, stopName: _stop!, direction: _direction) : _pickStop(),
                icon: const Icon(Icons.notifications_active_rounded, size: 22),
                label: Text(hasStop ? 'Alert me near $_stop' : 'Choose my stop', maxLines: 1, overflow: TextOverflow.ellipsis),
              ),
            ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 24), children: [
          if (_error != null) ...[ErrorBanner(_error!, onRetry: _load), const SizedBox(height: 12)],
          if (data == null && _error == null) const _Waiting(),
          if (data != null && routes.isEmpty) _NotFound(number: _number, suggestions: data.suggestions, onPick: _setNumber),
          if (first != null) ...[
            // ---------- My stop ----------
            FadeSlideIn(
              child: BmCard(
                onTap: _pickStop,
                padding: const EdgeInsets.fromLTRB(14, 12, 12, 12),
                child: Row(children: [
                  IconTile(icon: Icons.place_rounded, color: hasStop ? BrandColors.green : BrandColors.amber, size: 44),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(hasStop ? 'You wait at' : 'Where do you wait?', style: TextStyle(fontSize: 13, color: pal.muted, fontWeight: FontWeight.w600)),
                      Text(_locating ? 'Finding your nearest stop…' : (hasStop ? _stop! : 'Choose your stop to see arrival times'),
                          style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: pal.text)),
                    ]),
                  ),
                  Icon(Icons.expand_more_rounded, color: pal.muted),
                ]),
              ),
            ),
            const SizedBox(height: 12),
            // ---------- Which way ----------
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(children: [
                for (final (value, label) in [
                  (null, 'Both ways'),
                  (dirUp, 'To ${first.destination ?? 'the last stop'}'),
                  (dirDown, 'To ${first.start ?? 'the first stop'}'),
                ]) ...[
                  ChoiceChip(
                    label: Text(label),
                    selected: _direction == value,
                    selectedColor: BrandColors.amber,
                    showCheckmark: false,
                    labelStyle: TextStyle(fontWeight: FontWeight.w700, color: _direction == value ? BrandColors.ink : pal.text),
                    onSelected: (_) => setState(() => _direction = value),
                  ),
                  const SizedBox(width: 8),
                ],
              ]),
            ),
            const SizedBox(height: 12),
            _Switch(
              left: 'Running now (${running.length})',
              right: 'Starting next (${upcoming.length})',
              rightOn: _showUpcoming,
              onChanged: (v) => setState(() {
                _showUpcoming = v;
                _tabChosen = true;
              }),
            ),
            const SizedBox(height: 14),
            if (!_showUpcoming) ...[
              if (running.isEmpty)
                _Empty(
                  icon: Icons.departure_board_rounded,
                  title: 'No bus $_number is running this way now',
                  text: upcoming.isEmpty ? 'Check "All timings today" below.' : 'The next one leaves at ${clockTime(upcoming.first.departure)}.',
                ),
              for (var i = 0; i < running.length; i++) ...[
                FadeSlideIn(key: ValueKey(running[i].bus.id), index: i, child: _RunningCard(r: running[i], stop: hasStop ? _stop : null, stopId: _stopIdFor(running[i]))),
                const SizedBox(height: 12),
              ],
            ] else ...[
              if (upcoming.isEmpty)
                const _Empty(icon: Icons.nightlight_round, title: 'No more departures in the next hours', text: 'Check "All timings today" below.'),
              if (upcoming.isNotEmpty)
                FadeSlideIn(
                  child: BmCard(
                    padding: const EdgeInsets.fromLTRB(14, 6, 14, 6),
                    child: Column(children: [
                      for (var i = 0; i < upcoming.length; i++) ...[
                        if (i > 0) Divider(height: 1, color: pal.line),
                        _UpcomingRow(u: upcoming[i], stop: hasStop ? _stop : null),
                      ],
                    ]),
                  ),
                ),
              const SizedBox(height: 12),
            ],
            // ---------- Alarms that are on for this number ----------
            for (final a in p.alarms.where((a) => routes.any((r) => r.id == a.routeId))) ...[AlarmTile(alarm: a), const SizedBox(height: 10)],
            for (final r in routes)
              TextButton.icon(
                onPressed: () => pushOnce<void>(context, RouteTimetableScreen(routeId: r.id, title: r.name, direction: _direction ?? dirUp, stopName: _stop)),
                icon: const Icon(Icons.schedule_rounded, size: 18),
                label: Text(routes.length == 1 ? 'All timings today' : 'All timings: ${r.name}', overflow: TextOverflow.ellipsis),
              ),
          ],
        ]),
      ),
    );
  }

  int? _stopIdFor(RunningBus b) {
    for (final r in _data?.routes ?? const <RouteLive>[]) {
      if (r.id != b.bus.routeId) continue;
      for (final s in r.stops) {
        if (s.name == _stop) return s.id;
      }
    }
    return null;
  }
}

/// Two big halves: "Running now" | "Starting next".
class _Switch extends StatelessWidget {
  const _Switch({required this.left, required this.right, required this.rightOn, required this.onChanged});
  final String left;
  final String right;
  final bool rightOn;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    Widget side(String text, bool on, VoidCallback tap) => Expanded(
          child: Semantics(
            button: true,
            selected: on,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: tap,
              child: Center(
                child: AnimatedDefaultTextStyle(
                  duration: const Duration(milliseconds: 180),
                  style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w800, color: on ? Colors.white : pal.muted),
                  child: Text(text, maxLines: 1, overflow: TextOverflow.ellipsis),
                ),
              ),
            ),
          ),
        );
    return Container(
      height: 52,
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(color: pal.dark ? BrandColors.ink3 : const Color(0xFFDFE5EF), borderRadius: BorderRadius.circular(16)),
      child: Stack(children: [
        AnimatedAlign(
          duration: const Duration(milliseconds: 240),
          curve: Curves.easeOutCubic,
          alignment: rightOn ? Alignment.centerRight : Alignment.centerLeft,
          child: const FractionallySizedBox(
            widthFactor: 0.5,
            heightFactor: 1,
            child: DecoratedBox(decoration: ShapeDecoration(color: Color(0xFF1B2949), shape: KeyBorder(radius: 13, depth: 4, edge: Color(0xFF070B14)))),
          ),
        ),
        Row(children: [side(left, !rightOn, () => onChanged(false)), side(right, rightOn, () => onChanged(true))]),
      ]),
    );
  }
}

/// One started bus: where it is, where it goes, and when it reaches my stop.
class _RunningCard extends StatelessWidget {
  const _RunningCard({required this.r, required this.stop, required this.stopId});
  final RunningBus r;
  final String? stop;
  final int? stopId;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final b = r.bus;
    final secs = r.etaSeconds;
    final estimated = b.eta?.estimated ?? false;
    final minutes = secs == null ? null : (secs / 60).round();
    return Opacity(
      opacity: r.passedStop ? 0.62 : 1,
      child: BmCard(
        borderColor: b.fastest ? BrandColors.green : null,
        onTap: () => pushOnce<void>(context, TrackScreen(busId: b.id, fromStopId: r.passedStop ? null : stopId)),
        padding: const EdgeInsets.fromLTRB(14, 13, 12, 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                if (b.fastest) ...[const _Tag(text: 'Reaches you first', color: BrandColors.green, icon: Icons.bolt_rounded), const SizedBox(height: 6)],
                Text(b.place?.text ?? 'Started. Waiting for its location', style: TextStyle(fontSize: 17, height: 1.2, fontWeight: FontWeight.w800, color: pal.text)),
                const SizedBox(height: 3),
                Text('To ${r.towards ?? b.routeName ?? ''}', style: TextStyle(fontSize: 13.5, color: pal.muted, fontWeight: FontWeight.w600)),
              ]),
            ),
            if (minutes != null) ...[
              const SizedBox(width: 10),
              Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                if (minutes < 1) const FlapText('NOW', size: 22) else if (minutes < 60) FlapText('$minutes', size: 28) else FlapText('${minutes ~/ 60}:${two(minutes % 60)}', size: 24),
                const SizedBox(height: 4),
                Text(minutes < 1 ? 'arriving' : (minutes < 60 ? 'min' : 'hours'), style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w700, color: pal.muted)),
              ]),
            ],
          ]),
          const SizedBox(height: 10),
          Wrap(spacing: 6, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
            BusClassChip(busClass: b.busClass),
            if (b.crowd != null) CrowdChip(crowd: b.crowd),
            if (b.seats != null) Text('${b.seats} seats', style: TextStyle(fontSize: 12.5, color: pal.muted, fontWeight: FontWeight.w600)),
            if (estimated) const EstimatedBadge(),
          ]),
          const SizedBox(height: 8),
          Row(children: [
            Expanded(
              child: Text(
                r.passedStop && stop != null
                    ? 'Already crossed $stop'
                    : secs != null && stop != null
                        ? 'At $stop by ${clockTime(DateTime.now().add(Duration(seconds: secs)))}, ${distanceText(r.meters)} away'
                        : b.busNumber,
                style: TextStyle(fontSize: 13, color: r.passedStop ? BrandColors.red : pal.muted, fontWeight: FontWeight.w600),
              ),
            ),
            Text('See on map', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w800, color: pal.accentText)),
            Icon(Icons.chevron_right_rounded, color: pal.accentText, size: 20),
          ]),
        ]),
      ),
    );
  }
}

class _UpcomingRow extends StatelessWidget {
  const _UpcomingRow({required this.u, required this.stop});
  final UpcomingBus u;
  final String? stop;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final main = u.atStop ?? u.departure;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 11),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        SizedBox(width: 84, child: Text(clockTime(main), style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: pal.text))),
        const SizedBox(width: 8),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('To ${u.towards ?? ''}', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: pal.text)),
            const SizedBox(height: 2),
            Text(
              u.late
                  ? 'Should have left ${u.from ?? ''} at ${clockTime(u.departure)}. Not started yet'
                  : u.atStop != null && stop != null
                      ? 'At $stop. Leaves ${u.from ?? ''} at ${clockTime(u.departure)}'
                      : 'Leaves ${u.from ?? ''}',
              style: TextStyle(fontSize: 12.5, color: u.late ? BrandColors.yellow : pal.muted, fontWeight: FontWeight.w600),
            ),
            if (u.busClass != null) Padding(padding: const EdgeInsets.only(top: 6), child: BusClassChip(busClass: u.busClass)),
          ]),
        ),
      ]),
    );
  }
}

class _Tag extends StatelessWidget {
  const _Tag({required this.text, required this.color, required this.icon});
  final String text;
  final Color color;
  final IconData icon;

  @override
  Widget build(BuildContext context) => Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(icon, size: 17, color: color),
        const SizedBox(width: 3),
        Text(text, style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w800, color: color)),
      ]);
}

class _Empty extends StatelessWidget {
  const _Empty({required this.icon, required this.title, required this.text});
  final IconData icon;
  final String title;
  final String text;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    return BmCard(
      padding: const EdgeInsets.fromLTRB(18, 22, 18, 20),
      child: Column(children: [
        IconTile(icon: icon, color: BrandColors.indigo, size: 50),
        const SizedBox(height: 12),
        Text(title, textAlign: TextAlign.center, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: pal.text)),
        const SizedBox(height: 4),
        Text(text, textAlign: TextAlign.center, style: TextStyle(fontSize: 13.5, color: pal.muted)),
      ]),
    );
  }
}

/// While the first answer is on its way (the free server may need up to a minute to wake up).
class _Waiting extends StatelessWidget {
  const _Waiting();

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    return Column(children: [
      const BusScene(height: 150),
      const SizedBox(height: 16),
      const LinearProgressIndicator(minHeight: 4),
      const SizedBox(height: 12),
      Text('Asking the buses where they are. The first search of the day can take up to a minute.',
          textAlign: TextAlign.center, style: TextStyle(fontSize: 13.5, color: pal.muted)),
    ]);
  }
}

class _NotFound extends StatelessWidget {
  const _NotFound({required this.number, required this.suggestions, required this.onPick});
  final String number;
  final List<String> suggestions;
  final ValueChanged<String> onPick;

  @override
  Widget build(BuildContext context) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _Empty(
        icon: Icons.search_off_rounded,
        title: 'There is no bus $number in BusMate',
        text: suggestions.isEmpty ? 'Check the number on the front of the bus, or search by From and To.' : 'Did you mean one of these?',
      ),
      const SizedBox(height: 12),
      Wrap(spacing: 10, runSpacing: 10, children: [for (final s in suggestions) NumberKey(number: s, onTap: () => onPick(s))]),
    ]);
  }
}

/// A raised amber key with a bus number on it.
class NumberKey extends StatelessWidget {
  const NumberKey({super.key, required this.number, required this.onTap});
  final String number;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => FilledButton(
        style: FilledButton.styleFrom(
          backgroundColor: BrandColors.amber,
          foregroundColor: BrandColors.ink,
          minimumSize: const Size(72, 50),
          padding: const EdgeInsets.symmetric(horizontal: 16),
        ),
        onPressed: onTap,
        child: Text(number, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900)),
      );
}

/// An alarm that is on, with a switch-off button.
class AlarmTile extends StatefulWidget {
  const AlarmTile({super.key, required this.alarm});
  final StopAlarm alarm;

  @override
  State<AlarmTile> createState() => _AlarmTileState();
}

class _AlarmTileState extends State<AlarmTile> {
  bool _busy = false;

  Future<void> _remove() async {
    if (_busy) return;
    setState(() => _busy = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      await context.read<PassengerProvider>().removeAlarm(widget.alarm);
    } on ApiException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final a = widget.alarm;
    return BmCard(
      padding: const EdgeInsets.fromLTRB(14, 10, 6, 10),
      child: Row(children: [
        const IconTile(icon: Icons.notifications_active_rounded, color: BrandColors.red, size: 42),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('Bus ${a.routeNumber ?? ''} near ${a.stopName}', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: pal.text)),
            Text('${a.minutes} min before, ${a.everyBus ? 'every bus' : 'next bus only'}, to ${a.towards ?? ''}',
                style: TextStyle(fontSize: 12.5, color: pal.muted, fontWeight: FontWeight.w600)),
          ]),
        ),
        TextButton(onPressed: _busy ? null : _remove, child: const Text('Turn off')),
      ]),
    );
  }
}

/// "Alert me when a bus is near my stop": direction, how early, next bus or every bus.
Future<void> showStopAlarmSheet(BuildContext context, {required List<RouteLive> routes, required String stopName, String? direction}) =>
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      backgroundColor: Palette.of(context).card,
      builder: (_) => _AlarmSheet(routes: routes, stopName: stopName, direction: direction),
    );

class _AlarmSheet extends StatefulWidget {
  const _AlarmSheet({required this.routes, required this.stopName, this.direction});
  final List<RouteLive> routes;
  final String stopName;
  final String? direction;

  @override
  State<_AlarmSheet> createState() => _AlarmSheetState();
}

class _AlarmSheetState extends State<_AlarmSheet> {
  late final RouteLive _route = widget.routes.firstWhere((r) => r.stops.any((s) => s.name == widget.stopName), orElse: () => widget.routes.first);
  late final int _index = _route.stops.indexWhere((s) => s.name == widget.stopName);

  /// Buses can only arrive from a direction in which this is not the first stop.
  late final List<String> _ways = [if (_index > 0) dirUp, if (_index >= 0 && _index < _route.stops.length - 1) dirDown];
  late String? _direction = _ways.contains(widget.direction) ? widget.direction : (_ways.length == 1 ? _ways.first : null);
  int _minutes = 10;
  bool _every = false;
  bool _busy = false;
  String? _error;

  Future<void> _save() async {
    if (_busy) return;
    final d = _direction;
    if (d == null || _index < 0) {
      setState(() => _error = 'Choose which way you travel.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final p = context.read<PassengerProvider>();
    final nav = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      await p.createAlarm(stopId: _route.stops[_index].id, direction: d, minutes: _minutes, everyBus: _every);
      nav.pop();
      messenger.showSnackBar(SnackBar(
        content: Text(p.notificationsEnabled
            ? 'Done. Your phone rings when bus ${_route.number} is near ${widget.stopName}.'
            : 'Alarm saved, but "Bus alerts" is off in your Profile. Turn it on to hear it.'),
      ));
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    Widget chips<T>(List<(T, String)> items, T? value, ValueChanged<T> onTap) => Wrap(spacing: 8, runSpacing: 8, children: [
          for (final (v, label) in items)
            ChoiceChip(
              label: Text(label),
              selected: v == value,
              showCheckmark: false,
              selectedColor: BrandColors.amber,
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
              labelStyle: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: v == value ? BrandColors.ink : pal.text),
              onSelected: (_) => setState(() {
                _error = null;
                onTap(v);
              }),
            ),
        ]);
    Widget title(String t) => Padding(
          padding: const EdgeInsets.only(top: 18, bottom: 8),
          child: Text(t, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: pal.text)),
        );
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(18, 0, 18, 22),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('Ring when bus ${_route.number} is near ${widget.stopName}', style: TextStyle(fontSize: 20, height: 1.2, fontWeight: FontWeight.w800, color: pal.text)),
        title('Which way do you travel?'),
        chips<String>([for (final w in _ways) (w, 'To ${(w == dirUp ? _route.destination : _route.start) ?? ''}')], _direction, (v) => _direction = v),
        title('How early?'),
        chips<int>(const [(5, '5 min'), (10, '10 min'), (15, '15 min'), (20, '20 min'), (30, '30 min')], _minutes, (v) => _minutes = v),
        title('For which bus?'),
        chips<bool>(const [(false, 'The next bus only'), (true, 'Every bus today')], _every, (v) => _every = v),
        if (_error != null) ...[const SizedBox(height: 14), ErrorBanner(_error!)],
        const SizedBox(height: 22),
        FilledButton.icon(
          style: FilledButton.styleFrom(backgroundColor: BrandColors.amber, foregroundColor: BrandColors.ink),
          onPressed: _busy ? null : _save,
          icon: _busy
              ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.4, color: BrandColors.ink))
              : const Icon(Icons.notifications_active_rounded),
          label: const Text('Set alarm'),
        ),
      ]),
    );
  }
}

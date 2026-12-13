import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/timetable.dart';
import '../providers/passenger_provider.dart';
import '../theme/app_theme.dart';
import '../utils/format.dart';
import '../widgets/bus_widgets.dart';
import '../widgets/common.dart';
import 'track_screen.dart';

/// The whole day's departures of one route, first bus to last (like "Where is my Train"):
/// times at the stop you pick, bus type, live status ("Running · 5 min late"), and a tap-to-open
/// stop-by-stop view with planned and live times. Refreshes every 30 s.
class RouteTimetableScreen extends StatefulWidget {
  const RouteTimetableScreen({super.key, required this.routeId, this.title, this.direction = 'UP', this.stopName});
  final int routeId;
  final String? title;
  final String direction;

  /// Show times at this stop (e.g. the passenger's "From").
  final String? stopName;

  @override
  State<RouteTimetableScreen> createState() => _RouteTimetableScreenState();
}

class _RouteTimetableScreenState extends State<RouteTimetableScreen> {
  late String _direction = widget.direction;
  final Map<String, Timetable> _data = {};
  String? _error;
  int? _stopId; // times shown at this stop
  int? _open; // expanded departure
  Timer? _timer;
  final _scroll = ScrollController();
  bool _scrolled = false;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(seconds: 30), (_) => _load(quiet: true));
  }

  @override
  void dispose() {
    _timer?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _load({bool quiet = false}) async {
    try {
      final dirs = ['UP', 'DOWN'];
      final res = await Future.wait(dirs.map((d) => context.read<PassengerProvider>().timetable(widget.routeId, d)));
      if (!mounted) return;
      setState(() {
        for (var i = 0; i < dirs.length; i++) {
          _data[dirs[i]] = res[i];
        }
        _error = null;
        if (_stopId == null && widget.stopName != null) {
          final want = widget.stopName!.trim().toLowerCase();
          for (final s in _current?.stops ?? const <TimetableStop>[]) {
            if (s.name.toLowerCase() == want) _stopId = s.id;
          }
        }
      });
      if (!_scrolled) _scrollToNext();
    } on ApiException catch (e) {
      if (mounted && !quiet) setState(() => _error = e.message);
    } catch (_) {
      if (mounted && !quiet) setState(() => _error = 'Could not load the timetable. Check your internet.');
    }
  }

  Timetable? get _current => _data[_direction];

  TimetableStop? get _stop {
    final t = _current;
    if (t == null || t.stops.isEmpty) return null;
    return t.stops.firstWhere((s) => s.id == _stopId, orElse: () => t.stops.first);
  }

  /// Scroll so the next bus is near the top.
  void _scrollToNext() {
    final t = _current;
    final stop = _stop;
    if (t == null || stop == null) return;
    final now = DateTime.now();
    final i = t.departures.indexWhere((d) => d.status == 'RUNNING' || d.at(stop).isAfter(now));
    if (i <= 0) return;
    _scrolled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) {
        _scroll.animateTo((i * 86.0).clamp(0, _scroll.position.maxScrollExtent),
            duration: const Duration(milliseconds: 500), curve: Curves.easeOutCubic);
      }
    });
  }

  void _switchDirection(String d) {
    final keepName = _stop?.name;
    setState(() {
      _direction = d;
      _open = null;
      _stopId = null;
      final t = _current;
      if (t != null && keepName != null) {
        for (final s in t.stops) {
          if (s.name == keepName) _stopId = s.id;
        }
      }
      _scrolled = false;
    });
    _scrollToNext();
  }

  Future<void> _pickStop() async {
    final t = _current;
    if (t == null) return;
    final id = await showModalBottomSheet<int>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: ListView(shrinkWrap: true, children: [
          const Padding(padding: EdgeInsets.fromLTRB(20, 0, 20, 8), child: Text('Show times at', style: TextStyle(fontWeight: FontWeight.w800))),
          for (final s in t.stops)
            ListTile(
              leading: Icon(s.id == _stop?.id ? Icons.radio_button_checked_rounded : Icons.radio_button_off_rounded),
              title: Text(s.name),
              trailing: Text('+${s.minutes ?? 0} min'),
              onTap: () => Navigator.pop(ctx, s.id),
            ),
        ]),
      ),
    );
    if (id != null) {
      setState(() {
        _stopId = id;
        _scrolled = false;
      });
      _scrollToNext();
    }
  }

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final t = _current;
    final up = _data['UP'];
    final down = _data['DOWN'];
    final stop = _stop;
    return Scaffold(
      appBar: AppBar(title: Text(t?.routeNumber != null ? 'Route ${t!.routeNumber}' : (widget.title ?? 'Timetable'))),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            SegmentedButton<String>(
              segments: [
                ButtonSegment(value: 'UP', label: Text(up == null ? 'UP' : '${_short(up.from)} → ${_short(up.to)}', overflow: TextOverflow.ellipsis)),
                ButtonSegment(value: 'DOWN', label: Text(down == null ? 'DOWN' : '${_short(down.from)} → ${_short(down.to)}', overflow: TextOverflow.ellipsis)),
              ],
              selected: {_direction},
              showSelectedIcon: false,
              onSelectionChanged: (s) => _switchDirection(s.first),
            ),
            const SizedBox(height: 8),
            InkWell(
              borderRadius: BorderRadius.circular(12),
              onTap: _pickStop,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
                child: Row(children: [
                  Icon(Icons.place_rounded, size: 18, color: pal.muted),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text.rich(TextSpan(children: [
                      TextSpan(text: 'Times at ', style: TextStyle(color: pal.muted)),
                      TextSpan(text: stop?.name ?? '…', style: TextStyle(fontWeight: FontWeight.w800, color: pal.text)),
                    ])),
                  ),
                  Text('Change', style: TextStyle(fontWeight: FontWeight.w700, color: pal.accentText)),
                ]),
              ),
            ),
          ]),
        ),
        if (_error != null) Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: ErrorBanner(_error!, onRetry: _load)),
        Expanded(
          child: t == null || stop == null
              ? (_error == null ? const Center(child: CircularProgressIndicator()) : const SizedBox.shrink())
              : t.departures.isEmpty
                  ? Center(child: Text('No departures in this direction.', style: TextStyle(color: pal.muted)))
                  : RefreshIndicator(
                      onRefresh: _load,
                      child: ListView.builder(
                        controller: _scroll,
                        padding: const EdgeInsets.fromLTRB(16, 0, 16, 28),
                        itemCount: t.departures.length,
                        itemBuilder: (_, i) {
                          final d = t.departures[i];
                          final header = i == 0 || _part(t.departures[i - 1].at(stop)) != _part(d.at(stop));
                          return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                            if (header)
                              Padding(
                                padding: const EdgeInsets.fromLTRB(4, 14, 4, 6),
                                child: Text(_part(d.at(stop)).toUpperCase(),
                                    style: TextStyle(fontSize: 11.5, letterSpacing: 1.2, fontWeight: FontWeight.w800, color: pal.muted)),
                              ),
                            _DepartureTile(
                              d: d,
                              t: t,
                              stop: stop,
                              open: _open == d.scheduleId,
                              onTap: () => setState(() => _open = _open == d.scheduleId ? null : d.scheduleId),
                            ),
                            const SizedBox(height: 8),
                          ]);
                        },
                      ),
                    ),
        ),
      ]),
    );
  }

  static String _short(String? s) => (s ?? '').replaceAll(RegExp(r'\s*\(.*\)'), '');

  static String _part(DateTime t) {
    final h = t.hour;
    if (h < 6) return 'Early morning';
    if (h < 12) return 'Morning';
    if (h < 16) return 'Afternoon';
    if (h < 20) return 'Evening';
    return 'Night';
  }
}

class _DepartureTile extends StatelessWidget {
  const _DepartureTile({required this.d, required this.t, required this.stop, required this.open, required this.onTap});
  final TimetableDeparture d;
  final Timetable t;
  final TimetableStop stop;
  final bool open;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final atStop = d.at(stop);
    final live = d.live;
    final done = d.status == 'DONE' || d.status == 'ARRIVED';
    final expectedHere = live?.expected[stop.id];
    final passedHere = live?.passed.contains(stop.id) ?? false;
    return Opacity(
      opacity: done ? 0.55 : 1,
      child: BmCard(
        onTap: onTap,
        padding: const EdgeInsets.fromLTRB(14, 12, 12, 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
            SizedBox(
              width: 74,
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(clockTime(atStop),
                    style: TextStyle(fontSize: 19, fontWeight: FontWeight.w900, color: pal.text, fontFeatures: const [FontFeature.tabularFigures()])),
                if (expectedHere != null && !passedHere && (live?.lateMinutes ?? 0).abs() >= 2)
                  Text('exp ${clockTime(expectedHere)}', style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w800, color: _lateColor(live!.lateMinutes!))),
              ]),
            ),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${clockTime(d.departure)} ${_short(t.from)} → ${clockTime(d.arrival)} ${_short(t.to)}',
                    maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12.5, color: pal.muted, fontWeight: FontWeight.w600)),
                const SizedBox(height: 5),
                Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  BusClassChip(busClass: d.busClass),
                  _StatusChip(d: d, passedHere: passedHere),
                ]),
              ]),
            ),
            Icon(open ? Icons.expand_less_rounded : Icons.expand_more_rounded, color: pal.muted),
          ]),
          if (open) ...[
            const SizedBox(height: 10),
            const Divider(height: 1),
            const SizedBox(height: 8),
            for (final s in t.stops) _StopRow(d: d, s: s, highlight: s.id == stop.id),
            if (live != null) ...[
              const SizedBox(height: 8),
              FilledButton.icon(
                onPressed: () => Navigator.push(context,
                    MaterialPageRoute<void>(builder: (_) => TrackScreen(busId: live.busId, fromStopId: stop.id))),
                icon: const Icon(Icons.my_location_rounded),
                label: Text('Track ${d.busNumber ?? 'bus'} live'),
              ),
            ] else if (d.busNumber != null)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text('Bus ${d.busNumber} (planned)', style: TextStyle(fontSize: 12, color: pal.muted)),
              ),
          ],
        ]),
      ),
    );
  }

  static String _short(String? s) => (s ?? '').replaceAll(RegExp(r'\s*\(.*\)'), '');
}

Color _lateColor(int late) => late >= 10
    ? BrandColors.red
    : late >= 3
        ? BrandColors.yellow
        : BrandColors.green;

class _StatusChip extends StatelessWidget {
  const _StatusChip({required this.d, required this.passedHere});
  final TimetableDeparture d;
  final bool passedHere;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final live = d.live;
    late final String text;
    late final Color color;
    switch (d.status) {
      case 'RUNNING':
        final late = live?.lateMinutes;
        text = late == null
            ? 'Running'
            : late >= 2
                ? 'Running · $late min late'
                : late <= -2
                    ? 'Running · ${-late} min early'
                    : 'Running · on time';
        color = late == null ? BrandColors.green : _lateColor(late);
      case 'ARRIVED':
        text = 'Arrived';
        color = pal.muted;
      case 'DONE':
        text = 'Departed';
        color = pal.muted;
      case 'NO_LIVE':
        text = 'No live signal';
        color = BrandColors.yellow;
      default:
        final mins = d.departure.difference(DateTime.now()).inMinutes;
        text = mins <= 0 ? 'Due now' : mins < 60 ? 'Starts in $mins min' : 'Starts in ${mins ~/ 60} h ${mins % 60} m';
        color = BrandColors.indigo;
    }
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(999)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        if (d.status == 'RUNNING') ...[
          Container(width: 7, height: 7, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
          const SizedBox(width: 5),
        ],
        Text(passedHere && d.status == 'RUNNING' ? '$text · left your stop' : text,
            style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w800, color: color)),
      ]),
    );
  }
}

/// One stop in the expanded view: planned time, live expected time, passed / next markers.
class _StopRow extends StatelessWidget {
  const _StopRow({required this.d, required this.s, required this.highlight});
  final TimetableDeparture d;
  final TimetableStop s;
  final bool highlight;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final live = d.live;
    final passed = live?.passed.contains(s.id) ?? false;
    final next = live?.nextStopId == s.id;
    final expected = live?.expected[s.id];
    final dot = passed
        ? BrandColors.green
        : next
            ? BrandColors.amber
            : pal.line;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 5),
      child: Row(children: [
        Container(
          width: 12,
          height: 12,
          decoration: BoxDecoration(color: dot, shape: BoxShape.circle, border: Border.all(color: next ? BrandColors.ink : dot, width: 2)),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            s.name + (next ? '  · bus is coming here' : ''),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontWeight: highlight || next ? FontWeight.w800 : FontWeight.w500,
              color: passed ? pal.muted : pal.text,
              fontSize: 13.5,
            ),
          ),
        ),
        Text(clockTime(d.at(s)),
            style: TextStyle(
              fontSize: 13,
              color: pal.muted,
              decoration: expected != null && !passed ? TextDecoration.lineThrough : null,
              fontFeatures: const [FontFeature.tabularFigures()],
            )),
        if (expected != null && !passed) ...[
          const SizedBox(width: 6),
          Text(clockTime(expected),
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w900, color: _lateColor(live?.lateMinutes ?? 0))),
        ],
      ]),
    );
  }
}

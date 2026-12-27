import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../providers/passenger_provider.dart';
import '../theme/app_theme.dart';
import '../utils/format.dart';
import '../widgets/app_bar.dart';
import '../widgets/bus_widgets.dart';
import '../widgets/common.dart';
import '../widgets/depth.dart';
import 'route_timetable_screen.dart';
import 'track_screen.dart';

/// GET /passenger/search: routes From -> To with live buses (ETA to From) and next departures.
class SearchResultsScreen extends StatefulWidget {
  const SearchResultsScreen({super.key, required this.from, this.to});
  final String from;
  final String? to;

  @override
  State<SearchResultsScreen> createState() => _SearchResultsScreenState();
}

class _SearchResultsScreenState extends State<SearchResultsScreen> {
  List<SearchResult>? _results;
  String? _error;
  bool _loading = false;
  DateTime? _loadedAt;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final list = await context.read<PassengerProvider>().search(widget.from, widget.to);
      if (!mounted) return;
      setState(() {
        _results = list;
        _loadedAt = DateTime.now();
      });
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final to = widget.to;
    final title = (to == null || to.isEmpty) ? 'From ${widget.from}' : '${widget.from} → $to';
    final results = _results;

    return Scaffold(
      appBar: bmAppBar(
        context,
        title,
        subtitle: _loadedAt == null ? 'Searching…' : 'Updated ${clockTime(_loadedAt)} · pull to refresh',
        actions: [IconButton(tooltip: 'Refresh', onPressed: _loading ? null : _load, icon: const Icon(Icons.refresh_rounded))],
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 28), children: [
          if (_error != null) ...[ErrorBanner(_error!, onRetry: _load), const SizedBox(height: 12)],
          if (_loading && results == null)
            const Padding(padding: EdgeInsets.all(48), child: Center(child: CircularProgressIndicator(strokeWidth: 2.5))),
          if (results != null && results.isEmpty)
            FadeSlideIn(
              child: BmCard(
                padding: const EdgeInsets.fromLTRB(20, 26, 20, 22),
                child: Column(children: [
                  const IconTile(icon: Icons.route_rounded, color: BrandColors.indigo, size: 52),
                  const SizedBox(height: 12),
                  Text('No direct bus found', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: pal.text)),
                  const SizedBox(height: 4),
                  Text('Check the stop names, or try a nearby bus stand.',
                      textAlign: TextAlign.center, style: TextStyle(fontSize: 13, color: pal.muted)),
                ]),
              ),
            ),
          if (results != null)
            for (var i = 0; i < results.length; i++) ...[
              FadeSlideIn(index: i, child: _RouteResultCard(r: results[i])),
              const SizedBox(height: 14),
            ],
        ]),
      ),
    );
  }
}

class _RouteResultCard extends StatelessWidget {
  const _RouteResultCard({required this.r});
  final SearchResult r;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final meta = [
      if (r.toName != null) '${r.fromName} → ${r.toName}',
      if (r.stopsBetween != null) '${r.stopsBetween} stop${r.stopsBetween == 1 ? '' : 's'}',
      if (r.minutesBetween != null) '~${etaText(r.minutesBetween! * 60)}',
    ].join(' · ');

    return BmCard(
      padding: const EdgeInsets.fromLTRB(14, 14, 14, 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          RouteBadge(r.routeNumber, large: true),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(r.routeName, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: pal.text)),
              const SizedBox(height: 1),
              Text(r.directionText,
                  maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12.5, color: pal.muted, fontWeight: FontWeight.w600)),
            ]),
          ),
          const SizedBox(width: 6),
          const _TypeTag('TNSTC / SETC'),
        ]),
        if (meta.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text(meta, style: TextStyle(fontSize: 12, color: pal.muted)),
        ],
        const SizedBox(height: 12),
        if (r.liveBuses.isNotEmpty) ...[
          Text('RUNNING NOW', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 1.1, color: pal.muted)),
          const SizedBox(height: 6),
          for (final b in r.liveBuses) ...[
            _LiveBusTile(b: b, r: r),
            const SizedBox(height: 8),
          ],
        ] else
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(children: [
              Icon(Icons.info_outline_rounded, size: 15, color: pal.muted),
              const SizedBox(width: 6),
              Expanded(child: Text('No bus on the way to ${r.fromName} right now.', style: TextStyle(fontSize: 12.5, color: pal.muted))),
            ]),
          ),
        if (r.nextDepartures.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text('STARTING NEXT · AT ${r.fromName.toUpperCase()}',
              maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 1.1, color: pal.muted)),
          const SizedBox(height: 8),
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final d in r.nextDepartures)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                decoration: BoxDecoration(color: pal.soft, borderRadius: BorderRadius.circular(10), border: Border.all(color: pal.line)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.schedule_rounded, size: 14, color: pal.muted),
                  const SizedBox(width: 5),
                  Text(clockTime(d.atStop ?? d.departure), style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: pal.text)),
                  if (d.busClass != null) ...[
                    const SizedBox(width: 6),
                    Text(d.busClass!.label,
                        style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: d.busClass!.isAc ? const Color(0xFF0284C7) : pal.muted)),
                  ],
                ]),
              ),
          ]),
        ],
        const SizedBox(height: 4),
        Align(
          alignment: Alignment.centerRight,
          child: TextButton.icon(
            onPressed: () => pushOnce<void>(
                context, RouteTimetableScreen(routeId: r.routeId, title: r.routeName, direction: r.direction ?? 'UP', stopName: r.fromName)),
            icon: const Icon(Icons.schedule_rounded, size: 18),
            label: const Text('All timings today'),
          ),
        ),
      ]),
    );
  }
}

class _LiveBusTile extends StatelessWidget {
  const _LiveBusTile({required this.b, required this.r});
  final LiveBus b;
  final SearchResult r;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final eta = b.eta;
    final secs = b.etaToFrom?.seconds;
    final stale = eta?.staleSeconds;
    final estimated = eta?.estimated ?? false;
    return Material(
      color: pal.soft,
      borderRadius: BorderRadius.circular(Ui.radiusSmall),
      child: InkWell(
        borderRadius: BorderRadius.circular(Ui.radiusSmall),
        onTap: () => pushOnce<void>(context, TrackScreen(busId: b.id, fromStopId: r.fromId, toStopId: r.toId)),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              const Icon(Icons.directions_bus_rounded, size: 20, color: BrandColors.amber),
              const SizedBox(width: 8),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    Flexible(
                      child: Text(b.busNumber,
                          maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w800, color: pal.text)),
                    ),
                    if (b.isSimulation) ...[const SizedBox(width: 6), const DemoTag()],
                  ]),
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Wrap(spacing: 6, runSpacing: 4, children: [
                      if (b.busClass != null) BusClassChip(busClass: b.busClass),
                      if (b.crowd != null) CrowdChip(crowd: b.crowd),
                      if (estimated) const EstimatedBadge(),
                    ]),
                  ),
                  if (b.place != null)
                    Text(b.place!.text, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: pal.text)),
                  if (b.fastest)
                    const Text('Fastest bus', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w800, color: BrandColors.green)),
                  Text(
                    secs == null ? 'Arrival time not known yet' : arrivesText(secs),
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w900, color: pal.accentText),
                  ),
                ]),
              ),
              Icon(Icons.chevron_right_rounded, color: pal.muted),
            ]),
            const SizedBox(height: 4),
            Text(
              [
                if (b.etaToFrom?.meters != null) '${distanceText(b.etaToFrom!.meters)} away',
                if (stale != null && (estimated || stale >= 60)) 'last update ${secondsAgoText(stale)}' else 'Live',
                if (b.position?.source != null) sourceText(b.position!.source),
              ].join(' · '),
              style: TextStyle(fontSize: 11.5, color: pal.muted),
            ),
            if (b.message != null) ...[
              const SizedBox(height: 6),
              DriverMessageBanner(message: b.message, margin: EdgeInsets.zero),
            ],
          ]),
        ),
      ),
    );
  }
}

class _TypeTag extends StatelessWidget {
  const _TypeTag(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
      decoration: BoxDecoration(color: pal.soft, borderRadius: BorderRadius.circular(6), border: Border.all(color: pal.line)),
      child: Text(text, style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: pal.muted)),
    );
  }
}

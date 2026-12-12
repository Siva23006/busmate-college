import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../providers/passenger_provider.dart';
import '../services/location_service.dart';
import '../theme/app_theme.dart';
import '../utils/format.dart';
import '../widgets/bus_widgets.dart';
import '../widgets/common.dart';
import 'track_screen.dart';

/// "Buses near me": the bus stops / bus stands closest to the passenger, the buses coming to each
/// (live ETA, crowd, direction) and the next timetable departures. Refreshes every 30 s.
/// Pops with a stop name when the passenger taps "Search from here".
class NearbyScreen extends StatefulWidget {
  const NearbyScreen({super.key});

  @override
  State<NearbyScreen> createState() => _NearbyScreenState();
}

class _NearbyScreenState extends State<NearbyScreen> {
  List<NearbyStop>? _stops;
  String? _error;
  bool _loading = true;
  double? _lat;
  double? _lng;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _locate();
    _timer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (_lat != null) _load(quiet: true);
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _locate() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    final pos = await LocationService.current(ask: true);
    if (!mounted) return;
    if (pos == null) {
      setState(() {
        _loading = false;
        _error = 'Turn on Location and allow BusMate to use it to see the bus stops near you.';
      });
      return;
    }
    _lat = pos.latitude;
    _lng = pos.longitude;
    await _load();
  }

  Future<void> _load({bool quiet = false}) async {
    final lat = _lat, lng = _lng;
    if (lat == null || lng == null) return;
    if (!quiet) setState(() => _loading = true);
    try {
      final stops = await context.read<PassengerProvider>().nearby(lat, lng);
      if (!mounted) return;
      setState(() {
        _stops = stops;
        _error = null;
      });
    } on ApiException catch (e) {
      if (mounted && !quiet) setState(() => _error = e.message);
    } catch (_) {
      if (mounted && !quiet) setState(() => _error = 'Could not load nearby buses. Check your internet.');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final stops = _stops;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Buses near me'),
        actions: [
          IconButton(tooltip: 'Refresh my location', onPressed: _loading ? null : _locate, icon: const Icon(Icons.my_location_rounded)),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _locate,
        child: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 28), children: [
          if (_loading && stops == null) ...[
            const SizedBox(height: 120),
            const Center(child: CircularProgressIndicator()),
            const SizedBox(height: 14),
            Center(child: Text('Finding bus stops near you…', style: TextStyle(color: pal.muted))),
          ],
          if (_error != null) ...[
            ErrorBanner(_error!, onRetry: _locate),
            const SizedBox(height: 12),
          ],
          if (stops != null && stops.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 80),
              child: Text('No bus stops found near you.', textAlign: TextAlign.center, style: TextStyle(color: pal.muted)),
            ),
          if (stops != null)
            for (var i = 0; i < stops.length; i++) ...[
              FadeSlideIn(index: i, child: _StopCard(stop: stops[i], nearest: i == 0)),
              const SizedBox(height: 14),
            ],
        ]),
      ),
    );
  }
}

class _StopCard extends StatelessWidget {
  const _StopCard({required this.stop, required this.nearest});
  final NearbyStop stop;
  final bool nearest;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    return BmCard(
      radius: Ui.radiusLarge,
      padding: const EdgeInsets.fromLTRB(14, 14, 14, 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          IconTile(icon: Icons.signpost_rounded, color: nearest ? BrandColors.green : BrandColors.indigo),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(stop.name, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: pal.text)),
              const SizedBox(height: 2),
              Text('${distanceText(stop.distanceMeters)} away · ${stop.walkMinutes} min walk${nearest ? ' · nearest' : ''}',
                  style: TextStyle(fontSize: 12.5, color: pal.muted, fontWeight: FontWeight.w600)),
            ]),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, stop.name),
            child: const Text('Search\nfrom here', textAlign: TextAlign.center, style: TextStyle(fontSize: 12, height: 1.15)),
          ),
        ]),
        if (stop.routes.isNotEmpty) ...[
          const SizedBox(height: 10),
          Wrap(spacing: 6, runSpacing: 6, children: [for (final r in stop.routes) RouteBadge(r)]),
        ],
        const SizedBox(height: 10),
        if (stop.buses.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Text('No bus on its way right now.', style: TextStyle(fontSize: 13, color: pal.muted)),
          )
        else ...[
          Text('COMING NOW', style: TextStyle(fontSize: 11, letterSpacing: 1, fontWeight: FontWeight.w800, color: pal.muted)),
          for (final b in stop.buses) _BusRow(item: b),
        ],
        if (stop.nextDepartures.isNotEmpty) ...[
          const SizedBox(height: 8),
          Text('TIMETABLE', style: TextStyle(fontSize: 11, letterSpacing: 1, fontWeight: FontWeight.w800, color: pal.muted)),
          const SizedBox(height: 4),
          for (final d in stop.nextDepartures.take(4))
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(children: [
                SizedBox(
                  width: 70,
                  child: Text(clockTime(d.atStop?.toLocal()),
                      style: TextStyle(fontWeight: FontWeight.w800, color: pal.text, fontFeatures: const [FontFeature.tabularFigures()])),
                ),
                RouteBadge(d.routeNumber),
                const SizedBox(width: 8),
                Expanded(
                  child: Text('to ${d.towards ?? '-'}',
                      maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: pal.muted)),
                ),
                if (d.busClass != null) BusClassChip(busClass: d.busClass),
              ]),
            ),
        ],
      ]),
    );
  }
}

class _BusRow extends StatelessWidget {
  const _BusRow({required this.item});
  final NearbyBus item;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final b = item.bus;
    final estimated = b.eta?.estimated ?? false;
    return InkWell(
      borderRadius: BorderRadius.circular(12),
      onTap: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => TrackScreen(busId: b.id, fromStopId: item.stopId))),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Row(children: [
          RouteBadge(b.routeNumber),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('to ${item.towards ?? '-'}',
                  maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: FontWeight.w800, color: pal.text)),
              const SizedBox(height: 3),
              Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                Text(b.busNumber, style: TextStyle(fontSize: 12, color: pal.muted, fontWeight: FontWeight.w600)),
                if (b.busClass != null) BusClassChip(busClass: b.busClass),
                if (b.crowd != null) CrowdChip(crowd: b.crowd),
                if (estimated) const EstimatedBadge(),
              ]),
            ]),
          ),
          const SizedBox(width: 8),
          Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Text(etaText(item.etaSeconds), style: TextStyle(fontSize: 17, fontWeight: FontWeight.w900, color: pal.accentText)),
            if (item.meters != null) Text(distanceText(item.meters), style: TextStyle(fontSize: 11.5, color: pal.muted)),
          ]),
          Icon(Icons.chevron_right_rounded, color: pal.muted),
        ]),
      ),
    );
  }
}

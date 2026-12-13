import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/timetable.dart';
import '../providers/passenger_provider.dart';
import '../theme/app_theme.dart';
import '../widgets/bus_widgets.dart';
import '../widgets/common.dart';
import 'route_timetable_screen.dart';

/// Routes the passenger starred (kept on the phone).
class FavouriteRoutes {
  static const _key = 'busmate_fav_routes';
  static const _storage = FlutterSecureStorage();

  static Future<Set<int>> load() async {
    try {
      final raw = await _storage.read(key: _key);
      if (raw == null) return {};
      return (jsonDecode(raw) as List).map((e) => (e as num).toInt()).toSet();
    } catch (_) {
      return {};
    }
  }

  static Future<void> save(Set<int> ids) async {
    try {
      await _storage.write(key: _key, value: jsonEncode(ids.toList()));
    } catch (_) {}
  }
}

/// "All routes & timings": every TNSTC / SETC route, starred ones first; tap for the full day's timetable.
class RoutesScreen extends StatefulWidget {
  const RoutesScreen({super.key});

  @override
  State<RoutesScreen> createState() => _RoutesScreenState();
}

class _RoutesScreenState extends State<RoutesScreen> {
  List<RouteSummary>? _routes;
  Set<int> _fav = {};
  String? _error;
  String _q = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final results = await Future.wait([context.read<PassengerProvider>().routes(), FavouriteRoutes.load()]);
      if (!mounted) return;
      setState(() {
        _routes = results[0] as List<RouteSummary>;
        _fav = results[1] as Set<int>;
      });
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not load the routes. Check your internet.');
    }
  }

  void _toggleFav(int id) {
    setState(() => _fav.contains(id) ? _fav.remove(id) : _fav.add(id));
    FavouriteRoutes.save(_fav);
  }

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final q = _q.trim().toLowerCase();
    final list = (_routes ?? const <RouteSummary>[])
        .where((r) => q.isEmpty || '${r.number} ${r.name} ${r.first} ${r.last}'.toLowerCase().contains(q))
        .toList()
      ..sort((a, b) => (_fav.contains(b.id) ? 1 : 0) - (_fav.contains(a.id) ? 1 : 0));
    return Scaffold(
      appBar: AppBar(title: const Text('All routes & timings')),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 28), children: [
          TextField(
            onChanged: (v) => setState(() => _q = v),
            decoration: const InputDecoration(
              prefixIcon: Icon(Icons.search_rounded),
              hintText: 'Route number or place (e.g. 200, Tirupati)',
            ),
          ),
          const SizedBox(height: 14),
          if (_error != null) ErrorBanner(_error!, onRetry: _load),
          if (_routes == null && _error == null) ...[
            const SizedBox(height: 80),
            const Center(child: CircularProgressIndicator()),
          ],
          for (var i = 0; i < list.length; i++) ...[
            FadeSlideIn(
              index: i,
              child: BmCard(
                onTap: () => Navigator.push(context,
                    MaterialPageRoute<void>(builder: (_) => RouteTimetableScreen(routeId: list[i].id, title: list[i].name))),
                padding: const EdgeInsets.fromLTRB(14, 12, 6, 12),
                child: Row(children: [
                  RouteBadge(list[i].number, large: true),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('${list[i].first ?? ''} ⇄ ${list[i].last ?? ''}',
                          maxLines: 2, overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: pal.text)),
                      const SizedBox(height: 4),
                      Text(
                        '${list[i].operator} · ${list[i].stops} stops · ${_hours(list[i].minutes)} · '
                        '${list[i].upCount + list[i].downCount} buses a day',
                        style: TextStyle(fontSize: 12.5, color: pal.muted, fontWeight: FontWeight.w600),
                      ),
                    ]),
                  ),
                  IconButton(
                    tooltip: _fav.contains(list[i].id) ? 'Remove from favourites' : 'Add to favourites',
                    onPressed: () => _toggleFav(list[i].id),
                    icon: Icon(_fav.contains(list[i].id) ? Icons.star_rounded : Icons.star_outline_rounded,
                        color: _fav.contains(list[i].id) ? BrandColors.amber : pal.muted),
                  ),
                ]),
              ),
            ),
            const SizedBox(height: 10),
          ],
        ]),
      ),
    );
  }

  static String _hours(int minutes) => minutes >= 60 ? '${minutes ~/ 60} h ${minutes % 60 > 0 ? '${minutes % 60} m' : ''}'.trim() : '$minutes min';
}

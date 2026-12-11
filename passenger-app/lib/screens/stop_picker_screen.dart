import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../providers/passenger_provider.dart';
import '../services/location_service.dart';
import '../theme/app_theme.dart';
import '../widgets/app_bar.dart';
import '../widgets/common.dart';

/// Full-screen stop search with autocomplete ("From" / "To"). Pops with the chosen stop name.
class StopPickerScreen extends StatefulWidget {
  const StopPickerScreen({super.key, required this.title, this.initial = ''});
  final String title;
  final String initial;

  @override
  State<StopPickerScreen> createState() => _StopPickerScreenState();
}

class _StopPickerScreenState extends State<StopPickerScreen> {
  late final TextEditingController _q = TextEditingController(text: widget.initial);
  Timer? _debounce;
  List<StopSuggestion> _results = const [];
  bool _loading = false;
  bool _nearMe = false;
  String? _error;
  double? _lat;
  double? _lng;
  int _seq = 0;

  @override
  void initState() {
    super.initState();
    if (widget.initial.trim().isNotEmpty) _search();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _q.dispose();
    super.dispose();
  }

  void _onChanged(String _) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 250), _search);
    setState(() {}); // clear button
  }

  Future<void> _search() async {
    final q = _q.text.trim();
    if (q.isEmpty && _lat == null) {
      setState(() {
        _results = const [];
        _error = null;
      });
      return;
    }
    final seq = ++_seq;
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final list = await context.read<PassengerProvider>().searchStops(q: q, lat: _lat, lng: _lng);
      if (!mounted || seq != _seq) return;
      setState(() => _results = list);
    } on ApiException catch (e) {
      if (!mounted || seq != _seq) return;
      setState(() => _error = e.message);
    } finally {
      if (mounted && seq == _seq) setState(() => _loading = false);
    }
  }

  Future<void> _useLocation() async {
    setState(() {
      _nearMe = true;
      _error = null;
    });
    final pos = await LocationService.current(ask: true);
    if (!mounted) return;
    setState(() => _nearMe = false);
    if (pos == null) {
      setState(() => _error = 'Could not get your location. Turn on location and allow BusMate to use it.');
      return;
    }
    _lat = pos.latitude;
    _lng = pos.longitude;
    await _search();
  }

  void _pick(String name) => Navigator.pop(context, name);

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final p = context.watch<PassengerProvider>();
    final q = _q.text.trim();
    // Recent stop names (from recent searches) while nothing is typed.
    final recentNames = <String>{
      for (final r in p.recent) ...[r.from, if (r.to != null) r.to!],
    }.toList();

    return Scaffold(
      appBar: bmAppBar(context, widget.title),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
          child: TextField(
            controller: _q,
            autofocus: true,
            textInputAction: TextInputAction.search,
            textCapitalization: TextCapitalization.words,
            onChanged: _onChanged,
            onSubmitted: (v) {
              if (v.trim().isNotEmpty) _pick(v.trim());
            },
            style: TextStyle(fontSize: 15, color: pal.text),
            decoration: InputDecoration(
              hintText: 'Type a stop or bus stand name',
              prefixIcon: const Icon(Icons.search_rounded, size: 20),
              suffixIcon: _q.text.isEmpty
                  ? null
                  : IconButton(
                      tooltip: 'Clear',
                      icon: const Icon(Icons.close_rounded, size: 20),
                      onPressed: () {
                        _q.clear();
                        _onChanged('');
                      },
                    ),
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 6),
          child: Row(children: [
            Expanded(
              child: OutlinedButton.icon(
                onPressed: _nearMe ? null : _useLocation,
                icon: _nearMe
                    ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(Icons.my_location_rounded, size: 18),
                label: Text(_lat == null ? 'Use my location' : 'Nearest stops first'),
              ),
            ),
          ]),
        ),
        AnimatedOpacity(
          opacity: _loading ? 1 : 0,
          duration: const Duration(milliseconds: 200),
          child: const LinearProgressIndicator(minHeight: 2),
        ),
        Expanded(
          child: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 24), children: [
            if (_error != null) ...[ErrorBanner(_error!, onRetry: _search), const SizedBox(height: 12)],
            if (q.isEmpty && _lat == null && recentNames.isNotEmpty) ...[
              const SectionLabel('Recent'),
              BmCard(
                padding: EdgeInsets.zero,
                child: Column(children: [
                  for (final n in recentNames.take(8))
                    ListTile(
                      leading: Icon(Icons.history_rounded, color: pal.muted),
                      title: Text(n),
                      onTap: () => _pick(n),
                    ),
                ]),
              ),
            ],
            if (_results.isNotEmpty) ...[
              SectionLabel(_lat != null ? 'Stops near you' : 'Stops'),
              BmCard(
                padding: EdgeInsets.zero,
                child: Column(children: [
                  for (var i = 0; i < _results.length; i++) ...[
                    if (i > 0) Divider(height: 1, indent: 60, color: pal.line),
                    ListTile(
                      leading: const IconTile(icon: Icons.place_rounded, color: BrandColors.amber, size: 34),
                      title: Text(_results[i].name),
                      subtitle: Text(_results[i].routes == 1 ? '1 route' : '${_results[i].routes} routes'),
                      trailing: Icon(Icons.chevron_right_rounded, size: 18, color: pal.muted),
                      onTap: () => _pick(_results[i].name),
                    ),
                  ],
                ]),
              ),
            ],
            if (!_loading && _error == null && _results.isEmpty && (q.isNotEmpty || _lat != null))
              Padding(
                padding: const EdgeInsets.only(top: 30),
                child: Column(children: [
                  const IconTile(icon: Icons.location_off_rounded, color: BrandColors.indigo, size: 48),
                  const SizedBox(height: 12),
                  Text('No stops found', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: pal.text)),
                  const SizedBox(height: 4),
                  Text('Try a shorter name, e.g. "CMBT" or "Broadway".',
                      textAlign: TextAlign.center, style: TextStyle(fontSize: 12.5, color: pal.muted)),
                ]),
              ),
          ]),
        ),
      ]),
    );
  }
}

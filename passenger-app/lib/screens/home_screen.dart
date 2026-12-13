import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../providers/passenger_provider.dart';
import '../theme/app_theme.dart';
import '../theme/theme_controller.dart';
import '../utils/format.dart';
import '../widgets/bus_widgets.dart';
import '../widgets/common.dart';
import '../widgets/trip_actions.dart';
import 'main_shell.dart';
import 'nearby_screen.dart';
import 'routes_screen.dart';
import 'search_results_screen.dart';
import 'stop_picker_screen.dart';
import 'track_screen.dart';

/// Home: greeting, the active trip (if any), From -> To search, find bus by number, recent searches.
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});
  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  String _from = '';
  String _to = '';
  final _number = TextEditingController();
  bool _findingNumber = false;

  @override
  void dispose() {
    _number.dispose();
    super.dispose();
  }

  Future<void> _pickStop(bool from) async {
    final name = await Navigator.push<String>(
      context,
      MaterialPageRoute<String>(builder: (_) => StopPickerScreen(title: from ? 'From' : 'To', initial: from ? _from : _to)),
    );
    if (name == null || !mounted) return;
    setState(() {
      if (from) {
        _from = name;
      } else {
        _to = name;
      }
    });
  }

  void _swap() => setState(() {
        final t = _from;
        _from = _to;
        _to = t;
      });

  void _search(String from, String? to) {
    if (from.trim().isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Choose where you start (From).')));
      return;
    }
    context.read<PassengerProvider>().addRecent(from, to);
    Navigator.push(context, MaterialPageRoute<void>(builder: (_) => SearchResultsScreen(from: from, to: to)));
  }

  Future<void> _findByNumber() async {
    final n = _number.text.trim();
    if (n.length < 2) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Type the bus number, e.g. TN 01 N 1057 or 1057.')));
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() => _findingNumber = true);
    final p = context.read<PassengerProvider>();
    final messenger = ScaffoldMessenger.of(context);
    try {
      final buses = await p.busByNumber(n);
      if (!mounted) return;
      if (buses.isEmpty) {
        messenger.showSnackBar(SnackBar(content: Text('No bus found for "$n".')));
      } else if (buses.length == 1) {
        _openBus(buses.first.id);
      } else {
        final id = await showModalBottomSheet<int>(
          context: context,
          showDragHandle: true,
          backgroundColor: Palette.of(context).card,
          builder: (c) => SafeArea(
            child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(8, 0, 8, 16), children: [
              const SectionLabel('Choose your bus', padding: EdgeInsets.fromLTRB(12, 0, 12, 8)),
              for (final b in buses)
                ListTile(
                  leading: RouteBadge(b.routeNumber),
                  title: Text(b.busNumber),
                  subtitle: Text('${b.busClass?.label ?? busTypeText(b.busType)} · ${b.routeName ?? ''} · ${b.running ? 'Running now' : 'Not running'}',
                      maxLines: 2, overflow: TextOverflow.ellipsis),
                  trailing: const Icon(Icons.chevron_right_rounded),
                  onTap: () => Navigator.pop(c, b.id),
                ),
            ]),
          ),
        );
        if (id != null && mounted) _openBus(id);
      }
    } on ApiException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.message)));
    } finally {
      if (mounted) setState(() => _findingNumber = false);
    }
  }

  Future<void> _openNearby() async {
    final stop = await Navigator.push<String>(context, MaterialPageRoute(builder: (_) => const NearbyScreen()));
    if (stop != null && mounted) setState(() => _from = stop);
  }

  void _openBus(int busId) => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => TrackScreen(busId: busId)));

  @override
  Widget build(BuildContext context) {
    final p = context.watch<PassengerProvider>();
    final pal = Palette.of(context);
    final w = p.watch;

    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: p.loadHome,
          child: ListView(padding: const EdgeInsets.fromLTRB(16, 10, 16, 28), children: [
            FadeSlideIn(child: _Header(p: p)),
            const SizedBox(height: 16),
            if (p.homeError != null) ...[ErrorBanner(p.homeError!, onRetry: p.loadHome), const SizedBox(height: 12)],
            if (w != null) ...[
              FadeSlideIn(index: 1, child: _ActiveTripCard(watch: w)),
              const SizedBox(height: 16),
            ],

            // ---------- Search ----------
            FadeSlideIn(
              index: 2,
              child: BmCard(
                radius: Ui.radiusLarge,
                padding: const EdgeInsets.fromLTRB(14, 14, 14, 14),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Text('Where are you going?', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: pal.text)),
                  const SizedBox(height: 12),
                  Stack(children: [
                    Column(children: [
                      _StopField(label: 'From', value: _from, icon: Icons.trip_origin_rounded, color: BrandColors.green, onTap: () => _pickStop(true)),
                      const SizedBox(height: 8),
                      _StopField(label: 'To', value: _to, icon: Icons.place_rounded, color: BrandColors.red, onTap: () => _pickStop(false)),
                    ]),
                    Positioned(
                      right: 10,
                      top: 0,
                      bottom: 0,
                      child: Center(
                        child: Material(
                          color: pal.card,
                          shape: CircleBorder(side: BorderSide(color: pal.line)),
                          child: IconButton(
                            tooltip: 'Swap',
                            icon: const Icon(Icons.swap_vert_rounded, size: 22),
                            onPressed: _swap,
                          ),
                        ),
                      ),
                    ),
                  ]),
                  const SizedBox(height: 14),
                  FilledButton.icon(
                    onPressed: () => _search(_from, _to),
                    icon: const Icon(Icons.search_rounded, size: 20),
                    label: const Text('Find buses'),
                  ),
                ]),
              ),
            ),
            const SizedBox(height: 16),

            // ---------- All routes & timings ----------
            FadeSlideIn(
              index: 3,
              child: BmCard(
                onTap: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => const RoutesScreen())),
                padding: const EdgeInsets.fromLTRB(14, 14, 12, 14),
                child: Row(children: [
                  const IconTile(icon: Icons.schedule_rounded, color: BrandColors.indigo),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('All routes & timings', style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w800, color: pal.text)),
                      const SizedBox(height: 2),
                      Text('Every bus of the day, first to last, with live running status',
                          style: TextStyle(fontSize: 12.5, color: pal.muted)),
                    ]),
                  ),
                  Icon(Icons.chevron_right_rounded, color: pal.muted),
                ]),
              ),
            ),
            const SizedBox(height: 12),

            // ---------- Near me ----------
            FadeSlideIn(
              index: 3,
              child: BmCard(
                onTap: _openNearby,
                padding: const EdgeInsets.fromLTRB(14, 14, 12, 14),
                child: Row(children: [
                  const IconTile(icon: Icons.near_me_rounded, color: BrandColors.green),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('Buses near me', style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w800, color: pal.text)),
                      const SizedBox(height: 2),
                      Text('Nearest bus stops and which buses are coming, with times',
                          style: TextStyle(fontSize: 12.5, color: pal.muted)),
                    ]),
                  ),
                  Icon(Icons.chevron_right_rounded, color: pal.muted),
                ]),
              ),
            ),
            const SizedBox(height: 16),

            // ---------- Find by number ----------
            FadeSlideIn(
              index: 3,
              child: BmCard(
                padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
                child: Row(children: [
                  const IconTile(icon: Icons.directions_bus_rounded, color: BrandColors.indigo),
                  const SizedBox(width: 10),
                  Expanded(
                    child: TextField(
                      controller: _number,
                      textCapitalization: TextCapitalization.characters,
                      textInputAction: TextInputAction.search,
                      onSubmitted: (_) => _findByNumber(),
                      style: TextStyle(fontSize: 14.5, color: pal.text),
                      decoration: const InputDecoration(
                        hintText: 'Find bus by number',
                        isDense: true,
                        contentPadding: EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  IconButton.filled(
                    tooltip: 'Find',
                    onPressed: _findingNumber ? null : _findByNumber,
                    icon: _findingNumber
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.2))
                        : const Icon(Icons.arrow_forward_rounded, size: 20),
                  ),
                ]),
              ),
            ),

            // ---------- Recent ----------
            if (p.recent.isNotEmpty) ...[
              const SizedBox(height: 20),
              SectionLabel('Recent searches',
                  trailing: GestureDetector(
                    onTap: p.clearRecent,
                    child: Text('Clear', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: pal.muted)),
                  )),
              FadeSlideIn(
                index: 4,
                child: BmCard(
                  padding: EdgeInsets.zero,
                  child: Column(children: [
                    for (var i = 0; i < p.recent.length; i++) ...[
                      if (i > 0) Divider(height: 1, indent: 56, color: pal.line),
                      ListTile(
                        leading: Icon(Icons.history_rounded, color: pal.muted),
                        title: Text(p.recent[i].to == null ? p.recent[i].from : '${p.recent[i].from} → ${p.recent[i].to}',
                            maxLines: 1, overflow: TextOverflow.ellipsis),
                        trailing: Icon(Icons.chevron_right_rounded, color: pal.muted),
                        onTap: () {
                          final r = p.recent[i];
                          setState(() {
                            _from = r.from;
                            _to = r.to ?? '';
                          });
                          _search(r.from, r.to);
                        },
                      ),
                    ],
                  ]),
                ),
              ),
            ],
            const SizedBox(height: 28),
            const CreditFooter(),
          ]),
        ),
      ),
    );
  }
}

class _Header extends StatelessWidget {
  const _Header({required this.p});
  final PassengerProvider p;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final theme = context.watch<ThemeController>();
    final first = p.name.trim().isEmpty ? '' : ', ${p.name.trim().split(' ').first}';
    return Row(children: [
      const BrandTile(size: 40),
      const SizedBox(width: 12),
      Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('${greeting()}$first',
              maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: pal.text, fontSize: 17, fontWeight: FontWeight.w800)),
          Text('BusMate · Government bus live tracking', style: TextStyle(color: pal.muted, fontSize: 11.5, fontWeight: FontWeight.w500)),
        ]),
      ),
      IconButton(
        tooltip: theme.isDark ? 'Light theme' : 'Dark theme',
        onPressed: theme.toggle,
        icon: AnimatedSwitcher(
          duration: const Duration(milliseconds: 300),
          transitionBuilder: (child, anim) => RotationTransition(
            turns: Tween<double>(begin: 0.75, end: 1).animate(anim),
            child: FadeTransition(opacity: anim, child: child),
          ),
          child: Icon(theme.isDark ? Icons.light_mode_rounded : Icons.dark_mode_rounded, key: ValueKey<bool>(theme.isDark), size: 21, color: pal.text),
        ),
      ),
      IconButton(
        tooltip: 'Alerts',
        onPressed: () => MainShell.tab.value = MainShell.alertsTab,
        icon: Badge(
          isLabelVisible: p.unread > 0,
          label: Text('${p.unread}'),
          child: Icon(Icons.notifications_none_rounded, size: 22, color: pal.text),
        ),
      ),
    ]);
  }
}

class _StopField extends StatelessWidget {
  const _StopField({required this.label, required this.value, required this.icon, required this.color, required this.onTap});
  final String label;
  final String value;
  final IconData icon;
  final Color color;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final empty = value.isEmpty;
    return Material(
      color: pal.soft,
      borderRadius: BorderRadius.circular(Ui.radiusSmall),
      child: InkWell(
        borderRadius: BorderRadius.circular(Ui.radiusSmall),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 12, 60, 12),
          child: Row(children: [
            Icon(icon, size: 20, color: color),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(label, style: TextStyle(fontSize: 11, color: pal.muted, fontWeight: FontWeight.w600)),
                Text(empty ? (label == 'From' ? 'Starting stop' : 'Destination (optional)') : value,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700, color: empty ? pal.muted : pal.text)),
              ]),
            ),
          ]),
        ),
      ),
    );
  }
}

/// Prominent live card for the passenger's active trip alert.
class _ActiveTripCard extends StatelessWidget {
  const _ActiveTripCard({required this.watch});
  final Watch watch;

  @override
  Widget build(BuildContext context) {
    final p = context.watch<PassengerProvider>();
    final s = p.liveFor(watch.busId);
    final boarding = s?.etaStop(watch.boardingStopId);
    final dest = s?.etaStop(watch.destinationStopId);
    String line;
    if (s == null || !s.running) {
      line = (s?.tripCompleted ?? false) ? 'Trip completed' : 'Waiting for the bus to start';
    } else if (!watch.onboard && boarding != null && !boarding.passed) {
      final secs = s.etaFor(boarding);
      line = secs == null ? 'Coming to ${boarding.name}' : 'At ${boarding.name} in ${etaText(secs)}';
    } else if (dest != null && !dest.passed) {
      final secs = s.etaFor(dest);
      line = secs == null ? 'Going to ${dest.name}' : 'Reaches ${dest.name} in ${etaText(secs)}';
    } else {
      line = 'Bus ${watch.busNumber} is on the way';
    }

    return Container(
      decoration: BoxDecoration(
        color: BrandColors.ink,
        borderRadius: BorderRadius.circular(Ui.radiusLarge),
        boxShadow: [BoxShadow(color: BrandColors.ink.withValues(alpha: 0.25), blurRadius: 18, offset: const Offset(0, 8))],
      ),
      clipBehavior: Clip.antiAlias,
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: () => MainShell.tab.value = MainShell.tripTab,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(children: [
                RouteBadge(watch.routeNumber),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(watch.busNumber,
                        maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontSize: 15.5, fontWeight: FontWeight.w800)),
                    Text(watch.onboard ? 'On board · my trip' : 'My trip alert',
                        style: const TextStyle(color: Colors.white70, fontSize: 11.5, fontWeight: FontWeight.w600)),
                  ]),
                ),
                if (s != null && s.running)
                  s.estimated ? const EstimatedBadge() : const PhaseChip(label: 'LIVE', level: Level.good, pulse: true),
              ]),
              const SizedBox(height: 12),
              AnimatedSwitcher(
                duration: const Duration(milliseconds: 300),
                child: Text(line,
                    key: ValueKey(line),
                    style: const TextStyle(color: BrandColors.amber, fontSize: 20, fontWeight: FontWeight.w900, height: 1.15)),
              ),
              const SizedBox(height: 6),
              Row(children: [
                Expanded(
                  child: Text(
                    [
                      if (watch.boardingStopName != null && !watch.onboard) watch.boardingStopName!,
                      watch.destinationStopName ?? '',
                    ].where((x) => x.isNotEmpty).join(' → '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(color: Colors.white70, fontSize: 12.5),
                  ),
                ),
                if (s?.crowd != null) CrowdChip(crowd: s!.crowd),
              ]),
              if (s?.message != null) ...[
                const SizedBox(height: 8),
                Row(children: [
                  const Icon(Icons.campaign_rounded, size: 16, color: BrandColors.amber),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(s!.message!.text,
                        maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontSize: 12.5, fontWeight: FontWeight.w600)),
                  ),
                ]),
              ],
              const SizedBox(height: 14),
              Row(children: [
                Expanded(child: _DarkButton(icon: Icons.share_rounded, label: 'Share', onTap: () => shareMyTrip(context))),
                const SizedBox(width: 8),
                SosButton(busId: watch.busId, compact: true),
                const SizedBox(width: 8),
                Expanded(child: _DarkButton(icon: Icons.close_rounded, label: 'End', onTap: () => confirmEndAlert(context))),
              ]),
            ]),
          ),
        ),
      ),
    );
  }
}

class _DarkButton extends StatelessWidget {
  const _DarkButton({required this.icon, required this.label, required this.onTap});
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.white.withValues(alpha: 0.10),
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: SizedBox(
          height: 44,
          child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            Icon(icon, size: 18, color: Colors.white),
            const SizedBox(width: 6),
            Text(label, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13.5)),
          ]),
        ),
      ),
    );
  }
}

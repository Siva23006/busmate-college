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
import '../widgets/depth.dart';
import '../widgets/trip_actions.dart';
import 'main_shell.dart';
import 'nearby_screen.dart';
import 'routes_screen.dart';
import 'route_live_screen.dart';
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
    final name = await pushOnce<String>(context, StopPickerScreen(title: from ? 'From' : 'To', initial: from ? _from : _to));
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
    if (to != null && to.trim().toLowerCase() == from.trim().toLowerCase()) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('From and To are the same stop. Change one of them.')));
      return;
    }
    context.read<PassengerProvider>().addRecent(from, to);
    pushOnce<void>(context, SearchResultsScreen(from: from, to: to));
  }

  /// "200" opens the live board of bus 200; a number plate (TN 01 N 1057) opens that bus.
  Future<void> _findByNumber([String? value]) async {
    if (_findingNumber) return;
    final n = (value ?? _number.text).trim();
    final messenger = ScaffoldMessenger.of(context);
    void say(String t) => messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(t)));
    if (n.isEmpty) return say('Type the bus number, for example 200.');
    if (!RegExp(r'^[A-Za-z0-9 \-]{1,20}$').hasMatch(n)) return say('A bus number has only letters and numbers, for example 200.');
    FocusScope.of(context).unfocus();
    final plain = n.toUpperCase().replaceAll(RegExp('[^A-Z0-9]'), '');
    if (plain.isEmpty) return say('Type the bus number, for example 200.');
    if (!RegExp(r'^[A-Z]{2}\d').hasMatch(plain)) {
      await pushOnce<void>(context, RouteLiveScreen(number: n));
      return;
    }
    setState(() => _findingNumber = true);
    final p = context.read<PassengerProvider>();
    try {
      final buses = await p.busByNumber(n);
      if (!mounted) return;
      if (buses.isEmpty) {
        say('No bus found for "$n". Try the short number, for example 200.');
      } else {
        _openBus(buses.first.id);
      }
    } on ApiException catch (e) {
      say(e.message);
    } finally {
      if (mounted) setState(() => _findingNumber = false);
    }
  }

  Future<void> _openNearby() async {
    final stop = await pushOnce<String>(context, const NearbyScreen());
    if (stop != null && mounted) setState(() => _from = stop);
  }

  void _openBus(int busId) => pushOnce<void>(context, TrackScreen(busId: busId));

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
            const SizedBox(height: 14),
            BusScene(
              label: w?.routeNumber ?? (p.recentNumbers.isEmpty ? 'BUSMATE' : p.recentNumbers.first),
              height: 138,
              child: const Text('Where is my bus?', style: TextStyle(color: Colors.white, fontSize: 21, fontWeight: FontWeight.w800)),
            ),
            const SizedBox(height: 14),
            if (p.homeError != null) ...[ErrorBanner(p.homeError!, onRetry: p.loadHome), const SizedBox(height: 12)],
            if (w != null) ...[
              FadeSlideIn(index: 1, child: Tilt(max: 0.05, child: _ActiveTripCard(watch: w))),
              const SizedBox(height: 16),
            ],

            // ---------- By bus number ----------
            FadeSlideIn(
              index: 2,
              child: BmCard(
                radius: Ui.radiusLarge,
                padding: const EdgeInsets.fromLTRB(14, 14, 14, 14),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Text('Search by bus number', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: pal.text)),
                  const SizedBox(height: 10),
                  Row(children: [
                    Expanded(
                      child: TextField(
                        controller: _number,
                        maxLength: 20,
                        textCapitalization: TextCapitalization.characters,
                        textInputAction: TextInputAction.search,
                        onSubmitted: (_) => _findByNumber(),
                        style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: pal.text),
                        decoration: const InputDecoration(hintText: '200', counterText: '', prefixIcon: Icon(Icons.directions_bus_rounded, color: BrandColors.amber)),
                      ),
                    ),
                    const SizedBox(width: 10),
                    FilledButton(
                      style: FilledButton.styleFrom(
                        backgroundColor: BrandColors.amber,
                        foregroundColor: BrandColors.ink,
                        minimumSize: const Size(84, 56),
                        padding: const EdgeInsets.symmetric(horizontal: 14),
                      ),
                      onPressed: _findingNumber ? null : _findByNumber,
                      child: _findingNumber
                          ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.4, color: BrandColors.ink))
                          : const Text('Find'),
                    ),
                  ]),
                  const SizedBox(height: 12),
                  Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                    for (final n in {...p.recentNumbers, '200', '201'}.take(4))
                      ActionChip(
                        label: Text(n),
                        labelStyle: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: pal.text),
                        onPressed: () => _findByNumber(n),
                      ),
                  ]),
                ]),
              ),
            ),
            const SizedBox(height: 14),

            // ---------- From -> To ----------
            FadeSlideIn(
              index: 3,
              child: BmCard(
                radius: Ui.radiusLarge,
                padding: const EdgeInsets.fromLTRB(14, 14, 14, 14),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Text('Or search by place', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: pal.text)),
                  const SizedBox(height: 10),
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
                          child: IconButton(tooltip: 'Swap', icon: const Icon(Icons.swap_vert_rounded, size: 22), onPressed: _swap),
                        ),
                      ),
                    ),
                  ]),
                  const SizedBox(height: 12),
                  FilledButton.icon(
                    onPressed: () => _search(_from, _to),
                    icon: const Icon(Icons.search_rounded, size: 20),
                    label: const Text('Find buses'),
                  ),
                ]),
              ),
            ),
            const SizedBox(height: 14),

            // ---------- My alarms ----------
            for (final a in p.alarms) ...[AlarmTile(alarm: a), const SizedBox(height: 10)],

            // ---------- Near me / timings ----------
            FadeSlideIn(
              index: 4,
              child: IntrinsicHeight(
                child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Expanded(child: _BigTile(icon: Icons.near_me_rounded, color: BrandColors.green, title: 'Buses near me', text: 'Stops around you', onTap: _openNearby)),
                  const SizedBox(width: 12),
                  Expanded(
                    child: _BigTile(
                      icon: Icons.schedule_rounded,
                      color: BrandColors.indigo,
                      title: 'All timings',
                      text: 'First bus to last bus',
                      onTap: () => pushOnce<void>(context, const RoutesScreen()),
                    ),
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

/// Large square key that leans under the finger.
class _BigTile extends StatelessWidget {
  const _BigTile({required this.icon, required this.color, required this.title, required this.text, required this.onTap});
  final IconData icon;
  final Color color;
  final String title;
  final String text;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    return Tilt(
      child: BmCard(
        onTap: onTap,
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          IconTile(icon: icon, color: color, size: 46),
          const SizedBox(height: 12),
          Text(title, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800, color: pal.text)),
          const SizedBox(height: 2),
          Text(text, style: TextStyle(fontSize: 13, color: pal.muted)),
        ]),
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

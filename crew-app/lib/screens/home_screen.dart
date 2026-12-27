import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../models/models.dart';
import '../models/today.dart';
import '../providers/session_provider.dart';
import '../providers/trip_provider.dart';
import '../services/location_tracker.dart';
import '../theme/app_theme.dart';
import '../utils/format.dart';
import '../widgets/common.dart';
import '../widgets/depth.dart';
import '../widgets/today_card.dart';
import '../widgets/trip_actions.dart';
import 'start_trip_screen.dart';
import 'tabs/profile_tab.dart';
import 'tabs/trips_tab.dart';

/// Off-duty shell: Home · My duties · Profile.
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});
  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with WidgetsBindingObserver {
  int _tab = 0;
  DateTime _loadedAt = DateTime.now();

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // After the first frame: loading notifies listeners, which must not happen during build.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) context.read<TripProvider>().loadHome();
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Back in the app after a while: show fresh trips without a pull.
    if (state != AppLifecycleState.resumed || DateTime.now().difference(_loadedAt) < const Duration(minutes: 1)) return;
    _loadedAt = DateTime.now();
    context.read<TripProvider>().loadHome();
  }

  @override
  Widget build(BuildContext context) {
    final Widget page = switch (_tab) {
      1 => const TripsTab(),
      2 => const ProfileTab(),
      _ => const _HomeTab(),
    };

    return PopScope(
      canPop: _tab == 0,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) setState(() => _tab = 0); // back from another tab returns to Home
      },
      child: Scaffold(
        body: SafeArea(
          bottom: false,
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 260),
            switchInCurve: Curves.easeOutCubic,
            switchOutCurve: Curves.easeIn,
            transitionBuilder: (child, a) => FadeTransition(
              opacity: a,
              child: SlideTransition(position: Tween<Offset>(begin: const Offset(0, 0.015), end: Offset.zero).animate(a), child: child),
            ),
            child: KeyedSubtree(key: ValueKey(_tab), child: page),
          ),
        ),
        bottomNavigationBar: NavigationBar(
          selectedIndex: _tab,
          onDestinationSelected: (i) => setState(() => _tab = i),
          destinations: const [
            NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home_rounded), label: 'Home'),
            NavigationDestination(icon: Icon(Icons.history_rounded), selectedIcon: Icon(Icons.history), label: 'My duties'),
            NavigationDestination(icon: Icon(Icons.person_outline_rounded), selectedIcon: Icon(Icons.person_rounded), label: 'Profile'),
          ],
        ),
      ),
    );
  }
}

/// Home: greeting, the running duty (resume) or START DUTY.
class _HomeTab extends StatelessWidget {
  const _HomeTab();

  @override
  Widget build(BuildContext context) {
    final trips = context.watch<TripProvider>();
    final user = context.watch<SessionProvider>().user;
    final home = trips.home;
    final hint = context.hint;
    final name = home?.name ?? user?.name ?? 'Crew';
    final firstName = name.trim().split(RegExp(r'\s+')).first;
    final role = trips.crewRole;
    final staffId = (home?.staffId.isNotEmpty ?? false) ? home!.staffId : user?.staffId;
    final duty = trips.activeTrip;
    final plan = trips.today;
    final planBus = plan?.busId == null ? null : trips.busById(plan!.busId!);

    var step = 0;
    Widget item(Widget child) => FadeSlideIn(delay: FadeSlideIn.stagger(step++, stepMs: 70), child: child);

    return RefreshIndicator(
      color: BrandColors.amber,
      onRefresh: trips.loadHome,
      child: ListView(padding: const EdgeInsets.fromLTRB(Ui.pad, 6, Ui.pad, 28), children: [
        // Top bar
        Row(children: [
          const LogoTile(size: 36),
          const SizedBox(width: 10),
          const Expanded(
            child: FittedBox(
              fit: BoxFit.scaleDown,
              alignment: Alignment.centerLeft,
              child: Text('BUSMATE', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w900, letterSpacing: 2.2)),
            ),
          ),
          // Emergencies outside a duty too (tap opens a sheet; sending needs a hold).
          SosButton(size: 44, busId: duty?.busId),
          const SizedBox(width: 4),
          const ThemeToggleButton(),
          IconButton(tooltip: 'Log out', icon: const Icon(Icons.logout_rounded), onPressed: () => confirmLogout(context)),
        ]),
        const SizedBox(height: 12),
        BusScene(
          height: 156,
          label: trips.activeRoute?.number ?? plan?.routeNumber ?? 'BUSMATE',
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('Hello, ${firstName.isEmpty ? 'Crew' : firstName}',
                maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: Colors.white)),
            const SizedBox(height: 2),
            Text([roleLabel(role), if (staffId != null && staffId.isNotEmpty) staffId].join(' '),
                maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: Color(0xFFD5DCEC))),
          ]),
        ),
        const SizedBox(height: 14),
        if (trips.dutyNotice != null) ...[
          _NoticeBanner(text: trips.dutyNotice!, onClose: trips.clearNotice),
          const SizedBox(height: Ui.gap),
        ],
        if (trips.error != null) ...[ErrorBanner(trips.error!, onRetry: trips.loadHome), const SizedBox(height: Ui.gap)],
        if (trips.pendingTickets > 0 && duty == null) ...[
          _PendingTicketsCard(count: trips.pendingTickets, onSend: trips.flushTickets),
          const SizedBox(height: Ui.gap),
        ],
        // The last trip ended outside the depot parking: the bus still has to be parked.
        if (trips.busToPark != null && duty == null) ...[
          item(_ParkingCard(bus: trips.busToPark!)),
          const SizedBox(height: 16),
        ],
        if (duty != null)
          item(_OnDutyCard(tracker: trips.tracker, trip: duty, bus: trips.activeBus, route: trips.activeRoute, crowd: trips.crowd, onResume: trips.openDuty))
        else
          item(_StartDutyCard(conductor: role == roleConductor, plan: plan, bus: planBus)),
        const SizedBox(height: 14),
        item(TodayTripsCard(plan: plan, failed: trips.todayFailed, onRetry: trips.loadToday)),
        const SizedBox(height: 18),
        Text(
          duty != null
              ? 'Tracking keeps running in the background while you are on duty.'
              : 'Pull down to refresh. Keep Location on during duty.',
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 12, color: hint),
        ),
      ]),
    );
  }
}

/// "Driver" (amber) / "Conductor" (indigo) badge.
class RoleBadge extends StatelessWidget {
  const RoleBadge({super.key, required this.role});
  final String role;

  @override
  Widget build(BuildContext context) {
    final conductor = role == roleConductor;
    return Pill(
      label: roleLabel(role),
      color: conductor ? eveningColor : context.amberText,
      icon: conductor ? Icons.confirmation_number_rounded : Icons.airline_seat_recline_normal_rounded,
    );
  }
}

class _NoticeBanner extends StatelessWidget {
  const _NoticeBanner({required this.text, required this.onClose});
  final String text;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 6, 4, 6),
      decoration: BoxDecoration(
        color: BrandColors.amber.withValues(alpha: context.isDarkTheme ? 0.16 : 0.14),
        borderRadius: BorderRadius.circular(Ui.radiusSmall),
        border: Border.all(color: BrandColors.amber.withValues(alpha: 0.5)),
      ),
      child: Row(children: [
        Icon(Icons.info_outline_rounded, color: context.amberText, size: 20),
        const SizedBox(width: 10),
        Expanded(child: Text(text, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600))),
        IconButton(tooltip: 'Dismiss', icon: const Icon(Icons.close_rounded, size: 20), onPressed: onClose),
      ]),
    );
  }
}

/// Tickets still on the phone (no network when they were issued).
class _PendingTicketsCard extends StatelessWidget {
  const _PendingTicketsCard({required this.count, required this.onSend});
  final int count;
  final Future<void> Function() onSend;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 10, 8, 10),
        child: Row(children: [
          const IconTile(icon: Icons.cloud_upload_outlined, color: BrandColors.yellow),
          const SizedBox(width: 12),
          Expanded(
            child: Text('$count ticket${count == 1 ? '' : 's'} waiting for network',
                style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
          ),
          TextButton(onPressed: onSend, child: const Text('Send now')),
        ]),
      ),
    );
  }
}

/// On duty (the duty screen was put aside): bus, route, direction and RESUME.
class _OnDutyCard extends StatelessWidget {
  const _OnDutyCard({required this.tracker, required this.trip, required this.bus, required this.route, required this.crowd, required this.onResume});
  final LocationTracker tracker;
  final Trip trip;
  final BusInfo? bus;
  final RouteInfo? route;
  final Crowd? crowd;
  final VoidCallback onResume;

  @override
  Widget build(BuildContext context) {
    final hint = context.hint;
    final from = route?.startFor(trip.direction) ?? trip.from;
    final to = route?.destinationFor(trip.direction) ?? trip.to;
    final c = crowd;
    final nextEta = tracker.nextStopEtaSeconds;
    final endEta = tracker.destinationEtaSeconds;
    return Card(
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(Ui.radius),
        side: const BorderSide(color: BrandColors.green, width: 1.5),
      ),
      child: Stack(children: [
        Positioned.fill(child: RoutePattern(color: BrandColors.green.withValues(alpha: context.isDarkTheme ? 0.08 : 0.10))),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              const LiveDot(),
              const SizedBox(width: 8),
              Text('ON DUTY', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w800, letterSpacing: 1.2, color: hint)),
              const Spacer(),
              if (trip.isSimulation) ...[const DemoTag(), const SizedBox(width: 6)],
              DirectionChip(trip.direction),
            ]),
            const SizedBox(height: 8),
            FittedBox(
              fit: BoxFit.scaleDown,
              alignment: Alignment.centerLeft,
              child: Text(bus?.number ?? trip.busNumber, style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w900, height: 1.15)),
            ),
            if ((route?.title ?? trip.routeTitle) != null) ...[
              const SizedBox(height: 2),
              Text('Route ${route?.title ?? trip.routeTitle}', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: hint)),
            ],
            if (from != null && to != null) ...[
              const SizedBox(height: 6),
              Text('$from → $to', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: context.amberText)),
            ],
            if (tracker.nextStopName != null || endEta != null) ...[
              const SizedBox(height: 12),
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                if (tracker.nextStopName != null)
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('Next stop', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: hint)),
                      const SizedBox(height: 2),
                      Text('${tracker.nextStopName}${nextEta == null ? '' : ', ${minutesText(nextEta)}'}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
                    ]),
                  ),
                if (endEta != null)
                  Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                    Text('Reach last stop', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: hint)),
                    const SizedBox(height: 4),
                    FlapText(clockTime(DateTime.now().add(Duration(seconds: endEta))), size: 20),
                  ]),
              ]),
            ],
            if (c != null) ...[
              const SizedBox(height: 10),
              Row(children: [
                Text('${c.onboard}${c.seats != null ? ' / ${c.seats}' : ''} on board',
                    style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
                const SizedBox(width: 10),
                CrowdLevelChip(level: c.level, text: c.levelText),
              ]),
            ],
            const SizedBox(height: 14),
            FilledButton.icon(
              style: FilledButton.styleFrom(backgroundColor: BrandColors.green, foregroundColor: Colors.white),
              onPressed: onResume,
              icon: const Icon(Icons.play_arrow_rounded, size: 24),
              label: const Text('RESUME DUTY'),
            ),
          ]),
        ),
      ]),
    );
  }
}

/// Next trip (start and reach time) with one big START DUTY key. Bus and direction are filled in already.
class _StartDutyCard extends StatelessWidget {
  const _StartDutyCard({required this.conductor, required this.plan, required this.bus});
  final bool conductor;
  final TodayPlan? plan;

  /// My planned bus, when it is in the depot's list.
  final BusInfo? bus;

  @override
  Widget build(BuildContext context) {
    final next = plan?.next;
    final tomorrow = next == null ? plan?.tomorrow : null;
    final trip = next ?? tomorrow;
    return Tilt(
      max: 0.05,
      child: Card(
        clipBehavior: Clip.antiAlias,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 18),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (trip != null)
              NextTripBoard(trip: trip, tomorrow: next == null)
            else ...[
              const Text('Ready for duty?', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              const SizedBox(height: 3),
              Text(
                conductor ? 'Choose the bus. If the driver is already on duty, you join the trip.' : 'Choose the bus and the direction.',
                style: TextStyle(fontSize: 14, color: context.hint, height: 1.35),
              ),
            ],
            const SizedBox(height: 16),
            FilledButton.icon(
              style: FilledButton.styleFrom(
                backgroundColor: BrandColors.green,
                foregroundColor: Colors.white,
                minimumSize: const Size.fromHeight(64),
                textStyle: const TextStyle(fontSize: 19, fontWeight: FontWeight.w900, letterSpacing: 0.6),
              ),
              onPressed: () => pushOnce<void>(
                context,
                StartDutyScreen(bus: bus, direction: trip?.direction, routeId: trip?.routeId),
              ),
              icon: const Icon(Icons.play_arrow_rounded, size: 30),
              label: const Text('START DUTY'),
            ),
          ]),
        ),
      ),
    );
  }
}

/// "Return to depot" reminder: the bus is still on its way to its depot parking (TO_PARKING).
class _ParkingCard extends StatefulWidget {
  const _ParkingCard({required this.bus});
  final BusInfo bus;

  @override
  State<_ParkingCard> createState() => _ParkingCardState();
}

class _ParkingCardState extends State<_ParkingCard> {
  bool _busy = false;

  Future<void> _continue() async {
    if (_busy) return;
    setState(() => _busy = true);
    await context.read<TripProvider>().continueParking(widget.bus);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final name = widget.bus.parking?.name ?? 'the depot parking';
    return Card(
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(Ui.radius),
        side: const BorderSide(color: BrandColors.amber, width: 1.5),
      ),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            const IconTile(icon: Icons.local_parking_rounded, color: BrandColors.amber, size: 44, solid: true),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Text('Return to depot', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
                const SizedBox(height: 2),
                Text('${widget.bus.number} is not parked yet. Park it at $name.', style: TextStyle(fontSize: 13, color: context.hint)),
              ]),
            ),
          ]),
          const SizedBox(height: 12),
          FilledButton.icon(
            style: FilledButton.styleFrom(backgroundColor: BrandColors.amber, foregroundColor: BrandColors.ink),
            onPressed: _busy ? null : _continue,
            icon: _busy
                ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.5, color: BrandColors.ink))
                : const Icon(Icons.local_parking_rounded, size: 22),
            label: const Text('CONTINUE TO DEPOT'),
          ),
        ]),
      ),
    );
  }
}

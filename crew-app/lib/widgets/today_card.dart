import 'dart:async';

import 'package:flutter/material.dart';

import '../models/today.dart';
import '../theme/app_theme.dart';
import '../utils/format.dart';
import 'depth.dart';

/// "Leaves in 35 min" / "Late by 4 min".
String leavesText(DateTime departure, {DateTime? now}) {
  final m = (departure.difference(now ?? DateTime.now()).inSeconds / 60).round();
  if (m < 0) return 'Late by ${shortDuration(Duration(minutes: -m))}';
  if (m == 0) return 'Leaves now';
  return 'Leaves in ${shortDuration(Duration(minutes: m))}';
}

/// Rebuilds its child once a minute, so "Leaves in 35 min" stays right.
class EachMinute extends StatefulWidget {
  const EachMinute({super.key, required this.builder});
  final WidgetBuilder builder;
  @override
  State<EachMinute> createState() => _EachMinuteState();
}

class _EachMinuteState extends State<EachMinute> {
  late final Timer _timer = Timer.periodic(const Duration(seconds: 30), (_) {
    if (mounted) setState(() {});
  });

  @override
  void initState() {
    super.initState();
    _timer; // start
  }

  @override
  void dispose() {
    _timer.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.builder(context);
}

/// Next trip on split flaps: when it leaves and when it reaches the last stop.
class NextTripBoard extends StatelessWidget {
  const NextTripBoard({super.key, required this.trip, this.tomorrow = false});
  final TodayTrip trip;
  final bool tomorrow;

  @override
  Widget build(BuildContext context) {
    final hint = context.hint;
    final late = !tomorrow && trip.departure.isBefore(DateTime.now().subtract(const Duration(minutes: 1)));
    Widget side(String label, DateTime time, CrossAxisAlignment align) => Column(crossAxisAlignment: align, children: [
          Text(label, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: hint)),
          const SizedBox(height: 6),
          FlapText(clockTime(time), size: 23),
        ]);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(children: [
        Expanded(
          child: Text(tomorrow ? 'First trip tomorrow' : 'Your next trip', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
        ),
        const SizedBox(width: 8),
        if (!tomorrow)
          EachMinute(
            builder: (_) => Text(leavesText(trip.departure),
                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w800, color: late ? BrandColors.red : BrandColors.green)),
          ),
      ]),
      const SizedBox(height: 12),
      Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
        Expanded(child: side('Start', trip.departure, CrossAxisAlignment.start)),
        Padding(
          padding: const EdgeInsets.only(left: 6, right: 6, bottom: 4),
          child: Column(children: [
            Text(shortDuration(Duration(minutes: trip.minutes)), style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: hint)),
            const Icon(Icons.arrow_forward_rounded, color: BrandColors.amber, size: 22),
          ]),
        ),
        Expanded(child: side('Reach', trip.arrival, CrossAxisAlignment.end)),
      ]),
      const SizedBox(height: 12),
      Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(child: Text(trip.from ?? '', style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700, height: 1.25))),
        const SizedBox(width: 12),
        Expanded(child: Text(trip.to ?? '', textAlign: TextAlign.end, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700, height: 1.25))),
      ]),
    ]);
  }
}

/// "Today's trips for you": every trip planned for my bus today, with its time to reach.
class TodayTripsCard extends StatelessWidget {
  const TodayTripsCard({super.key, required this.plan, required this.failed, required this.onRetry});
  final TodayPlan? plan;
  final bool failed;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final p = plan;
    final hint = context.hint;
    final Widget body;
    if (p == null && failed) {
      body = Row(children: [
        Expanded(child: Text("Could not load today's trips.", style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: hint))),
        TextButton(onPressed: onRetry, child: const Text('Try again')),
      ]);
    } else if (p == null) {
      // Same shape as the real rows, so nothing jumps when they arrive.
      body = Column(children: [
        for (var i = 0; i < 3; i++)
          Container(
            height: 44,
            margin: const EdgeInsets.only(bottom: 10),
            decoration: BoxDecoration(color: hint.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
          ),
      ]);
    } else if (p.busId == null) {
      body = Text('The depot has not given you a bus yet. Press START DUTY and choose your bus.',
          style: TextStyle(fontSize: 14, height: 1.4, fontWeight: FontWeight.w600, color: hint));
    } else if (p.trips.isEmpty) {
      body = Text('No trips are planned for this bus today.', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: hint));
    } else {
      body = Column(children: [
        for (var i = 0; i < p.trips.length; i++) ...[
          if (i > 0) const Divider(height: 1),
          _TripRow(trip: p.trips[i]),
        ],
      ]);
    }
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Text("Today's trips for you", style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
          if (p?.busId != null) ...[
            const SizedBox(height: 3),
            Text(
              '${p!.routeNumber != null ? 'Route ${p.routeNumber}, ' : ''}bus ${p.busNumber ?? ''}${p.assigned ? '' : ' (your last bus)'}',
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: hint),
            ),
          ],
          const SizedBox(height: 10),
          body,
          if (p != null && (p.tripsDone > 0 || p.minutes > 0)) ...[
            const SizedBox(height: 12),
            Row(children: [
              _Done(value: '${p.tripsDone}', label: p.tripsDone == 1 ? 'trip done' : 'trips done'),
              _Done(value: p.km.toStringAsFixed(p.km >= 100 ? 0 : 1), label: 'km'),
              _Done(value: shortDuration(Duration(minutes: p.minutes)), label: 'on duty'),
            ]),
          ],
        ]),
      ),
    );
  }
}

class _Done extends StatelessWidget {
  const _Done({required this.value, required this.label});
  final String value;
  final String label;

  @override
  Widget build(BuildContext context) => Expanded(
        child: Column(children: [
          FittedBox(child: Text(value, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w900, color: context.amberText))),
          Text(label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: context.hint)),
        ]),
      );
}

class _TripRow extends StatelessWidget {
  const _TripRow({required this.trip});
  final TodayTrip trip;

  @override
  Widget build(BuildContext context) {
    final hint = context.hint;
    final (color, text, icon) = switch (trip.status) {
      'DONE' => (BrandColors.green, 'Done', Icons.check_circle_rounded),
      'RUNNING' => (BrandColors.green, 'Running', Icons.directions_bus_rounded),
      'NEXT' => (context.amberText, 'Next', Icons.play_circle_fill_rounded),
      'MISSED' => (hint, 'Not run', Icons.remove_circle_outline_rounded),
      _ => (hint, 'Later', Icons.schedule_rounded),
    };
    final faded = trip.status == 'DONE' || trip.status == 'MISSED';
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Row(children: [
        Icon(icon, size: 22, color: color),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${clockTime(trip.departure)} to ${clockTime(trip.arrival)}',
                style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w800, color: faded ? hint : null)),
            const SizedBox(height: 1),
            Text('To ${trip.to ?? ''}, ${shortDuration(Duration(minutes: trip.minutes))}',
                maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: hint)),
          ]),
        ),
        const SizedBox(width: 8),
        Text(text, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w800, color: color)),
      ]),
    );
  }
}

import 'package:flutter/material.dart';

import '../models/models.dart';
import '../providers/passenger_provider.dart';
import '../theme/app_theme.dart';
import '../utils/format.dart';
import 'common.dart';

/// Amber route number badge ("57").
class RouteBadge extends StatelessWidget {
  const RouteBadge(this.number, {super.key, this.large = false});
  final String? number;
  final bool large;

  @override
  Widget build(BuildContext context) {
    final text = (number == null || number!.isEmpty) ? '–' : number!;
    return Container(
      constraints: BoxConstraints(minWidth: large ? 48 : 40),
      padding: EdgeInsets.symmetric(horizontal: large ? 10 : 8, vertical: large ? 8 : 6),
      // No `alignment` here: with it a Container grows to all the width it is offered
      // (a ListTile's leading slot), which squeezed the title into one letter per line.
      decoration: BoxDecoration(color: BrandColors.amber, borderRadius: BorderRadius.circular(large ? 12 : 10)),
      child: Text(text,
          maxLines: 1,
          textAlign: TextAlign.center,
          style: TextStyle(color: BrandColors.ink, fontSize: large ? 17 : 14.5, fontWeight: FontWeight.w900, letterSpacing: 0.3)),
    );
  }
}

/// Crowd level colours: green seats, amber filling, orange standing, red full.
Color crowdColor(String? level) => switch (level) {
      'MEDIUM' => BrandColors.yellow,
      'HIGH' => const Color(0xFFEA580C),
      'FULL' => BrandColors.red,
      _ => BrandColors.green,
    };

String crowdText(String? level, [String? serverText]) {
  if (serverText != null && serverText.isNotEmpty) return serverText;
  return switch (level) {
    'MEDIUM' => 'Filling up',
    'HIGH' => 'Standing only',
    'FULL' => 'Full',
    _ => 'Seats available',
  };
}

IconData crowdIcon(String? level) => switch (level) {
      'MEDIUM' => Icons.people_alt_rounded,
      'HIGH' || 'FULL' => Icons.groups_rounded,
      _ => Icons.event_seat_rounded,
    };

/// "Seats available" / "Filling up" / "Standing only" / "Full".
class CrowdChip extends StatelessWidget {
  const CrowdChip({super.key, required this.crowd, this.large = false});
  final Crowd? crowd;
  final bool large;

  @override
  Widget build(BuildContext context) {
    final c = crowd;
    if (c == null) return const SizedBox.shrink();
    final color = crowdColor(c.level);
    return Container(
      padding: EdgeInsets.symmetric(horizontal: large ? 11 : 8, vertical: large ? 6 : 4),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.13), borderRadius: BorderRadius.circular(999)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(crowdIcon(c.level), size: large ? 15 : 13, color: color),
        const SizedBox(width: 5),
        Flexible(
          child: Text(c.percent != null ? '${c.percent}% · ${crowdText(c.level, c.levelText)}' : crowdText(c.level, c.levelText),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: color, fontSize: large ? 12.5 : 11.5, fontWeight: FontWeight.w700, letterSpacing: 0.2)),
        ),
      ]),
    );
  }
}

/// "AC Sleeper" / "Non-AC Ultra Deluxe" / "Ordinary" tag (snowflake for AC).
class BusClassChip extends StatelessWidget {
  const BusClassChip({super.key, required this.busClass, this.large = false});
  final BusClass? busClass;
  final bool large;

  @override
  Widget build(BuildContext context) {
    final c = busClass;
    if (c == null) return const SizedBox.shrink();
    final color = c.isAc ? const Color(0xFF0284C7) : const Color(0xFF6D28D9);
    return Container(
      padding: EdgeInsets.symmetric(horizontal: large ? 10 : 7, vertical: large ? 5 : 3),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(999)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(c.isAc ? Icons.ac_unit_rounded : Icons.airline_seat_recline_normal_rounded, size: large ? 14 : 12, color: color),
        const SizedBox(width: 4),
        Flexible(
          child: Text(c.label,
              maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: color, fontSize: large ? 12.5 : 11.5, fontWeight: FontWeight.w800)),
        ),
      ]),
    );
  }
}

/// Small amber "Estimated" badge (bus in a low network area).
class EstimatedBadge extends StatelessWidget {
  const EstimatedBadge({super.key});

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(color: BrandColors.yellow.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(6)),
      child: const Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(Icons.cloud_off_rounded, size: 11, color: BrandColors.yellow),
        SizedBox(width: 4),
        Text('Estimated', style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w800, letterSpacing: 0.4, color: BrandColors.yellow)),
      ]),
    );
  }
}

/// "Live · updated 12s ago · Crew phone" or "Estimated — bus in low network area · last update 4 min ago".
class FreshnessLine extends StatelessWidget {
  const FreshnessLine({super.key, required this.s});
  final BusLive s;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    if (!s.running) return const SizedBox.shrink();
    final age = s.ageSeconds;
    final estimated = s.estimated;
    final color = s.unreliable ? BrandColors.red : (estimated ? BrandColors.yellow : BrandColors.green);
    final title = estimated ? 'Estimated — bus in low network area' : 'Live';
    final detail = [
      estimated ? 'last update ${secondsAgoText(age)}' : 'updated ${secondsAgoText(age)}',
      if (s.source != null) sourceText(s.source),
    ].join(' · ');
    return Row(children: [
      if (estimated)
        Icon(Icons.cloud_off_rounded, size: 15, color: color)
      else
        PulseDot(color: color, size: 8),
      const SizedBox(width: 8),
      Expanded(
        child: Text.rich(
          TextSpan(children: [
            TextSpan(text: title, style: TextStyle(fontWeight: FontWeight.w700, color: color)),
            TextSpan(text: '  ·  $detail', style: TextStyle(color: pal.muted)),
          ]),
          style: const TextStyle(fontSize: 12),
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
        ),
      ),
    ]);
  }
}

/// Banner with the crew's latest message ("Heavy traffic · about 15 min late").
class DriverMessageBanner extends StatelessWidget {
  const DriverMessageBanner({super.key, required this.message, this.onDismiss, this.margin = const EdgeInsets.only(bottom: 12)});
  final DriverMessage? message;
  final VoidCallback? onDismiss;
  final EdgeInsetsGeometry margin;

  @override
  Widget build(BuildContext context) {
    final m = message;
    if (m == null) return const SizedBox.shrink();
    final pal = Palette.of(context);
    final (IconData icon, Color color, String label) = switch (m.kind) {
      'BREAKDOWN' => (Icons.car_crash_rounded, BrandColors.red, 'Breakdown'),
      'TRAFFIC' => (Icons.traffic_rounded, BrandColors.yellow, 'Delay · traffic'),
      'LATE' => (Icons.schedule_rounded, BrandColors.yellow, 'Running late'),
      _ => (Icons.campaign_rounded, BrandColors.indigo, 'Message from crew'),
    };
    return Container(
      margin: margin,
      padding: EdgeInsets.fromLTRB(12, 10, onDismiss == null ? 12 : 4, 10),
      decoration: BoxDecoration(
        color: color.withValues(alpha: pal.dark ? 0.18 : 0.08),
        borderRadius: BorderRadius.circular(Ui.radiusSmall),
        border: Border.all(color: color.withValues(alpha: 0.45)),
      ),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(icon, color: color, size: 22),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(label, style: TextStyle(color: color, fontSize: 11.5, fontWeight: FontWeight.w700)),
            const SizedBox(height: 2),
            Text(m.text, style: TextStyle(color: pal.text, fontSize: 13.5, fontWeight: FontWeight.w600)),
            const SizedBox(height: 2),
            Text(agoText(m.at), style: TextStyle(color: pal.muted, fontSize: 11)),
          ]),
        ),
        if (onDismiss != null)
          IconButton(
            visualDensity: VisualDensity.compact,
            tooltip: 'Hide',
            icon: Icon(Icons.close_rounded, size: 18, color: pal.muted),
            onPressed: onDismiss,
          ),
      ]),
    );
  }
}

/// Bus type in words (TOWN, MOFUSSIL...).
String busTypeText(String? type) => switch (type) {
      'TOWN' => 'Town bus',
      'MOFUSSIL' => 'Mofussil',
      'EXPRESS' => 'Express',
      'DELUXE' => 'Deluxe',
      'AC' => 'AC bus',
      _ => 'Bus',
    };

/// Small muted label + value tile.
class StatTile extends StatelessWidget {
  const StatTile({super.key, required this.icon, required this.label, required this.value, this.color});
  final IconData icon;
  final String label;
  final String value;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    return Container(
      padding: const EdgeInsets.fromLTRB(10, 10, 10, 10),
      decoration: BoxDecoration(color: pal.card, borderRadius: BorderRadius.circular(Ui.radiusSmall), border: Border.all(color: pal.line)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(icon, size: 14, color: color ?? pal.muted),
          const SizedBox(width: 5),
          Expanded(
            child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11, color: pal.muted, fontWeight: FontWeight.w600)),
          ),
        ]),
        const SizedBox(height: 4),
        Text(value, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w800, color: pal.text)),
      ]),
    );
  }
}

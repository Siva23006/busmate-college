import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../providers/trip_provider.dart';
import '../theme/app_theme.dart';
import 'common.dart';

/// The fill levels the crew can pick. 100 % = full capacity (standing included).
const crowdSteps = [10, 30, 50, 70, 80, 100];

String _levelFor(int p) => p <= 0
    ? 'EMPTY'
    : p <= 40
        ? 'LOW'
        : p < 70
            ? 'MEDIUM'
            : p < 90
                ? 'HIGH'
                : 'FULL';

String crowdPercentText(int p) => switch (_levelFor(p)) {
      'EMPTY' => 'Empty',
      'LOW' => 'Seats available',
      'MEDIUM' => 'Filling up',
      'HIGH' => 'Standing only',
      _ => 'Full',
    };

/// "How full is the bus?" for the Live panel: the current level and one tap per step
/// (10 · 30 · 50 · 70 · 80 · 100 %). Passengers see it at once as "Seats available / Standing only / Full".
class CrowdRow extends StatefulWidget {
  const CrowdRow({super.key, required this.crowd});
  final Crowd? crowd;

  @override
  State<CrowdRow> createState() => _CrowdRowState();
}

class _CrowdRowState extends State<CrowdRow> {
  int? _sending;

  Future<void> _set(int p) async {
    if (_sending != null) return;
    final messenger = ScaffoldMessenger.of(context);
    HapticFeedback.selectionClick();
    setState(() => _sending = p);
    try {
      await context.read<TripProvider>().setCrowdPercent(p);
    } on ApiException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.message), backgroundColor: BrandColors.red));
    } catch (_) {
      messenger.showSnackBar(const SnackBar(
          content: Text('Could not update. It needs the network - try again in a moment.'), backgroundColor: BrandColors.red));
    } finally {
      if (mounted) setState(() => _sending = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.crowd;
    final current = c?.percent;
    final level = current != null ? _levelFor(current) : (c?.level ?? 'EMPTY');
    final color = crowdColor(level);
    final title = current == null ? 'How full is the bus?' : 'Bus is $current% full';
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(children: [
        Icon(Icons.groups_rounded, size: 22, color: color),
        const SizedBox(width: 8),
        Flexible(
          child: Text(title,
              maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
        ),
        const SizedBox(width: 8),
        if (current != null) CrowdLevelChip(level: level, text: crowdPercentText(current)),
      ]),
      const SizedBox(height: 8),
      Row(children: [
        for (final p in crowdSteps) ...[
          if (p != crowdSteps.first) const SizedBox(width: 6),
          Expanded(child: _StepButton(percent: p, selected: current == p, sending: _sending == p, onTap: () => _set(p))),
        ],
      ]),
    ]);
  }
}

class _StepButton extends StatelessWidget {
  const _StepButton({required this.percent, required this.selected, required this.sending, required this.onTap});
  final int percent;
  final bool selected;
  final bool sending;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final color = crowdColor(_levelFor(percent));
    return Semantics(
      button: true,
      selected: selected,
      label: 'Bus $percent percent full',
      child: Material(
        color: selected ? color : context.surface,
        borderRadius: BorderRadius.circular(12),
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: onTap,
          child: Container(
            height: 46,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: selected ? color : context.outline, width: 1.5),
            ),
            child: sending
                ? SizedBox(
                    width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2.2, color: selected ? Colors.white : color))
                : FittedBox(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4),
                      child: Text('$percent%',
                          style: TextStyle(
                            fontSize: 14,
                            fontWeight: FontWeight.w900,
                            color: selected ? Colors.white : color,
                            fontFeatures: const [FontFeature.tabularFigures()],
                          )),
                    ),
                  ),
          ),
        ),
      ),
    );
  }
}

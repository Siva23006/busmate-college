import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../providers/trip_provider.dart';
import '../theme/app_theme.dart';
import 'common.dart';

/// +1 / -1 on board (pass holders, people without a ticket, people getting down).
/// Shows a short message when it cannot be sent (it needs the network).
Future<bool> _adjust(BuildContext context, int delta) async {
  final messenger = ScaffoldMessenger.of(context);
  HapticFeedback.selectionClick();
  try {
    await context.read<TripProvider>().adjustCrowd(delta);
    return true;
  } on ApiException catch (e) {
    messenger.showSnackBar(SnackBar(content: Text(e.message), backgroundColor: BrandColors.red));
  } catch (_) {
    messenger.showSnackBar(const SnackBar(content: Text('Could not update the count. Check the network.'), backgroundColor: BrandColors.red));
  }
  return false;
}

/// Big crowd card (Tickets tab): people on board / seats, level, and +1 / -1.
class CrowdCard extends StatefulWidget {
  const CrowdCard({super.key, required this.crowd});
  final Crowd? crowd;

  @override
  State<CrowdCard> createState() => _CrowdCardState();
}

class _CrowdCardState extends State<CrowdCard> {
  bool _busy = false;

  Future<void> _tap(int delta) async {
    if (_busy) return;
    setState(() => _busy = true);
    await _adjust(context, delta);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.crowd ?? const Crowd();
    final hint = context.hint;
    final cap = c.capacity ?? c.seats;
    final color = crowdColor(c.level);
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Text('${c.onboard}',
                style: TextStyle(fontSize: 40, fontWeight: FontWeight.w900, height: 1, color: color, fontFeatures: const [FontFeature.tabularFigures()])),
            const SizedBox(width: 6),
            Padding(
              padding: const EdgeInsets.only(bottom: 4),
              child: Text(c.seats != null ? '/ ${c.seats} seats' : 'on board',
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: hint)),
            ),
            const Spacer(),
            CrowdLevelChip(level: c.level, text: c.levelText, large: true),
          ]),
          const SizedBox(height: 4),
          Text('People on board', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: hint)),
          if (cap != null && cap > 0) ...[
            const SizedBox(height: 10),
            AnimatedBar(value: c.onboard / cap, color: color, height: 8),
          ],
          const SizedBox(height: 14),
          Row(children: [
            Expanded(
              child: OutlinedButton.icon(
                onPressed: _busy || c.onboard <= 0 ? null : () => _tap(-1),
                icon: const Icon(Icons.remove_rounded, size: 24),
                label: const Text('1 got down'),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: FilledButton.icon(
                style: FilledButton.styleFrom(backgroundColor: BrandColors.amber, foregroundColor: BrandColors.ink),
                onPressed: _busy ? null : () => _tap(1),
                icon: _busy
                    ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.4, color: BrandColors.ink))
                    : const Icon(Icons.add_rounded, size: 24),
                label: const Text('1 on board'),
              ),
            ),
          ]),
          const SizedBox(height: 6),
          Text('Use +1 for pass holders and people without a ticket.', textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: hint)),
        ]),
      ),
    );
  }
}

/// One-line crowd row for the Live panel: "12 / 40 · Seats available  [−] [+]".
class CrowdRow extends StatefulWidget {
  const CrowdRow({super.key, required this.crowd});
  final Crowd? crowd;

  @override
  State<CrowdRow> createState() => _CrowdRowState();
}

class _CrowdRowState extends State<CrowdRow> {
  bool _busy = false;

  Future<void> _tap(int delta) async {
    if (_busy) return;
    setState(() => _busy = true);
    await _adjust(context, delta);
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.crowd ?? const Crowd();
    return Row(children: [
      Icon(Icons.groups_rounded, size: 22, color: crowdColor(c.level)),
      const SizedBox(width: 8),
      Text('${c.onboard}${c.seats != null ? ' / ${c.seats}' : ''}',
          style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900, fontFeatures: [FontFeature.tabularFigures()])),
      const SizedBox(width: 8),
      Flexible(child: CrowdLevelChip(level: c.level, text: c.levelText)),
      const Spacer(),
      _RoundButton(icon: Icons.remove_rounded, tooltip: '1 got down', onTap: _busy || c.onboard <= 0 ? null : () => _tap(-1)),
      const SizedBox(width: 8),
      _RoundButton(icon: Icons.add_rounded, tooltip: '1 on board (pass / no ticket)', filled: true, onTap: _busy ? null : () => _tap(1)),
    ]);
  }
}

class _RoundButton extends StatelessWidget {
  const _RoundButton({required this.icon, required this.tooltip, required this.onTap, this.filled = false});
  final IconData icon;
  final String tooltip;
  final VoidCallback? onTap;
  final bool filled;

  @override
  Widget build(BuildContext context) {
    final enabled = onTap != null;
    return Tooltip(
      message: tooltip,
      child: Material(
        color: filled ? BrandColors.amber.withValues(alpha: enabled ? 1 : 0.4) : context.surface,
        shape: CircleBorder(side: filled ? BorderSide.none : BorderSide(color: context.outline, width: 1.5)),
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: SizedBox(
            width: 48,
            height: 48,
            child: Icon(icon, size: 24, color: filled ? BrandColors.ink : (enabled ? null : context.hint)),
          ),
        ),
      ),
    );
  }
}

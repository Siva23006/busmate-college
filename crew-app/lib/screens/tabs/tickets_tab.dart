import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../models/models.dart';
import '../../providers/trip_provider.dart';
import '../../services/location_tracker.dart';
import '../../theme/app_theme.dart';
import '../../utils/format.dart';
import '../../widgets/common.dart';
import '../../widgets/crowd_card.dart';

/// Ticket machine (main tool of the conductor, also available to the driver).
///
/// Each ticket is saved on the phone first (TicketQueue) and uploaded at once, or later when
/// the network is back (the background service retries too, with the screen off).
class TicketsTab extends StatefulWidget {
  const TicketsTab({super.key});
  @override
  State<TicketsTab> createState() => _TicketsTabState();
}

/// Index of the stop where a passenger boarding now got on: the next stop when the bus is
/// at / near it, else the last stop passed. Never the last stop (there must be a "to").
int defaultFromIndex(List<StopInfo> stops, LocationTracker t) {
  if (stops.length < 2) return 0;
  var idx = -1;
  final nextId = t.nextStopId;
  if (t.nextStopKnown && nextId != null) {
    final n = stops.indexWhere((s) => s.id == nextId);
    if (n >= 0) {
      final meters = t.nextStopMeters;
      idx = meters != null && meters <= 300 ? n : math.max(0, n - 1);
    }
  }
  if (idx < 0) idx = t.stopsPassed > 0 ? t.stopsPassed - 1 : 0;
  return math.min(math.max(idx, 0), stops.length - 2);
}

class _TicketsTabState extends State<TicketsTab> {
  int? _fromId; // chosen by hand (null = automatic from the bus position)
  int? _toId;
  int _passengers = 1;
  String _type = ticketTypes.first;
  final _fare = TextEditingController();
  bool _issuing = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final trips = context.read<TripProvider>();
      if (trips.tripTickets == null) trips.loadTripTickets();
    });
  }

  @override
  void dispose() {
    _fare.dispose();
    super.dispose();
  }

  Future<void> _pickStop({required String title, required List<StopInfo> options, required int? selected, required ValueChanged<int> onPick}) async {
    final picked = await showModalBottomSheet<int>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (c) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.7,
        maxChildSize: 0.95,
        builder: (c, scroll) => ListView(controller: scroll, padding: const EdgeInsets.fromLTRB(Ui.pad, 0, Ui.pad, Ui.pad), children: [
          Text(title, style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w800)),
          const SizedBox(height: 8),
          for (final s in options)
            ListTile(
              minTileHeight: 56,
              contentPadding: const EdgeInsets.symmetric(horizontal: 4),
              leading: Icon(s.id == selected ? Icons.radio_button_checked_rounded : Icons.radio_button_off_rounded,
                  color: s.id == selected ? BrandColors.green : c.hint),
              title: Text(s.name, style: TextStyle(fontSize: 16, fontWeight: s.id == selected ? FontWeight.w800 : FontWeight.w600)),
              onTap: () => Navigator.pop(c, s.id),
            ),
        ]),
      ),
    );
    if (picked != null && mounted) onPick(picked);
  }

  /// Long press on +: type any number (1-60).
  Future<void> _typePassengers() async {
    final ctrl = TextEditingController(text: '$_passengers');
    final n = await showDialog<int>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Passengers'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(2)],
          style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w800),
          decoration: const InputDecoration(helperText: '1 to 60'),
          onSubmitted: (v) => Navigator.pop(c, int.tryParse(v)),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(c, int.tryParse(ctrl.text)), child: const Text('OK')),
        ],
      ),
    );
    // ctrl is not disposed here: the dialog's TextField may still be fading out.
    if (n != null && mounted) setState(() => _passengers = math.min(math.max(n, 1), 60));
  }

  Future<void> _issue(StopInfo from, StopInfo to) async {
    if (_issuing) return;
    final trips = context.read<TripProvider>();
    final messenger = ScaffoldMessenger.of(context);
    final fareText = _fare.text.trim().replaceAll(',', '.');
    final fare = fareText.isEmpty ? null : double.tryParse(fareText);
    if (fareText.isNotEmpty && (fare == null || fare < 0)) {
      messenger.showSnackBar(const SnackBar(content: Text('Fare must be a number.'), backgroundColor: BrandColors.red));
      return;
    }
    setState(() => _issuing = true);
    HapticFeedback.mediumImpact();
    try {
      await trips.issueTicket(from: from, to: to, passengers: _passengers, type: _type, fare: fare);
      if (!mounted) return;
      messenger.hideCurrentSnackBar();
      messenger.showSnackBar(SnackBar(
        duration: const Duration(milliseconds: 1500),
        backgroundColor: BrandColors.green,
        content: Text('Ticket issued: ${from.name} → ${to.name} × $_passengers'),
      ));
      setState(() {
        _toId = null;
        _passengers = 1;
        _type = ticketTypes.first;
        _fare.clear();
      });
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text('$e'), backgroundColor: BrandColors.red));
    } finally {
      if (mounted) setState(() => _issuing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final trips = context.watch<TripProvider>();
    final t = trips.tracker;
    final stops = trips.travelStops;
    final hint = context.hint;
    final crowd = trips.crowd;

    // From: chosen by hand, else follows the bus.
    final autoIdx = defaultFromIndex(stops, t);
    var fromIdx = _fromId == null ? -1 : stops.indexWhere((s) => s.id == _fromId);
    final manualFrom = fromIdx >= 0 && fromIdx < stops.length - 1;
    if (!manualFrom) fromIdx = autoIdx;
    final from = stops.length >= 2 ? stops[fromIdx] : null;
    final toOptions = stops.length >= 2 ? stops.sublist(fromIdx + 1) : const <StopInfo>[];
    StopInfo? to;
    for (final s in toOptions) {
      if (s.id == _toId) to = s;
    }

    final recent = [...trips.pendingForTrip, ...?trips.tripTickets];

    return SafeArea(
      bottom: false,
      child: RefreshIndicator(
        color: BrandColors.amber,
        onRefresh: () async {
          await trips.flushTickets();
          await trips.loadTripTickets();
        },
        child: ListView(
          padding: const EdgeInsets.fromLTRB(Ui.pad, 14, Ui.pad, 28),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          children: [
            Row(children: [
              const Text('Tickets', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
              const Spacer(),
              if (trips.activeTrip != null) DirectionChip(trips.activeTrip!.direction),
            ]),
            Text(trips.activeBus?.number ?? trips.activeTrip?.busNumber ?? '', style: TextStyle(fontSize: 13, color: hint)),
            const SizedBox(height: 12),
            if (trips.pendingTickets > 0) ...[
              _WaitingBanner(count: trips.pendingTickets, onSend: trips.flushTickets),
              const SizedBox(height: 10),
            ],
            if (trips.ticketNotice != null) ...[
              Row(children: [
                Expanded(child: ErrorBanner(trips.ticketNotice!)),
                IconButton(tooltip: 'Dismiss', icon: const Icon(Icons.close_rounded), onPressed: trips.clearTicketNotice),
              ]),
              const SizedBox(height: 10),
            ],
            CrowdCard(crowd: crowd),
            const SizedBox(height: 16),

            // ---------------- New ticket ----------------
            const SectionLabel('New ticket'),
            if (stops.length < 2)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Text('Route stops are not loaded yet. Pull down to refresh.', style: TextStyle(fontSize: 14, color: hint)),
                ),
              )
            else
              Card(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(14, 10, 14, 14),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    _StopField(
                      label: 'From',
                      icon: Icons.trip_origin_rounded,
                      iconColor: BrandColors.green,
                      value: from?.name,
                      tag: manualFrom ? null : 'Auto',
                      onTap: _issuing
                          ? null
                          : () => _pickStop(
                                title: 'Boarding stop',
                                options: stops.sublist(0, stops.length - 1),
                                selected: from?.id,
                                onPick: (id) => setState(() {
                                  _fromId = id;
                                  _toId = null;
                                }),
                              ),
                    ),
                    const Divider(),
                    _StopField(
                      label: 'To',
                      icon: Icons.flag_rounded,
                      iconColor: context.amberText,
                      value: to?.name,
                      placeholder: 'Choose destination',
                      onTap: _issuing
                          ? null
                          : () => _pickStop(
                                title: 'Destination',
                                options: toOptions,
                                selected: to?.id,
                                onPick: (id) => setState(() => _toId = id),
                              ),
                    ),
                    // Quick picks: the next few stops.
                    if (toOptions.isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Wrap(spacing: 8, runSpacing: 8, children: [
                        for (final s in toOptions.take(6))
                          ChoiceChip(
                            label: Text(s.name, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
                            selected: s.id == to?.id,
                            showCheckmark: false,
                            selectedColor: BrandColors.amber.withValues(alpha: 0.35),
                            materialTapTargetSize: MaterialTapTargetSize.padded,
                            onSelected: _issuing ? null : (_) => setState(() => _toId = s.id),
                          ),
                      ]),
                    ],
                    if (manualFrom)
                      Align(
                        alignment: Alignment.centerLeft,
                        child: TextButton.icon(
                          onPressed: () => setState(() {
                            _fromId = null;
                            _toId = null;
                          }),
                          icon: const Icon(Icons.my_location_rounded, size: 18),
                          label: const Text('From: follow the bus'),
                        ),
                      ),
                    const SizedBox(height: 14),
                    // Passengers stepper
                    Row(children: [
                      const Expanded(child: Text('Passengers', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700))),
                      _StepButton(icon: Icons.remove_rounded, onTap: _passengers > 1 && !_issuing ? () => setState(() => _passengers--) : null),
                      SizedBox(
                        width: 56,
                        child: Text('$_passengers',
                            textAlign: TextAlign.center,
                            style: const TextStyle(fontSize: 28, fontWeight: FontWeight.w900, fontFeatures: [FontFeature.tabularFigures()])),
                      ),
                      _StepButton(
                        icon: Icons.add_rounded,
                        onTap: _passengers < 9 && !_issuing ? () => setState(() => _passengers++) : null,
                        onLongPress: _issuing ? null : _typePassengers,
                      ),
                    ]),
                    Align(
                      alignment: Alignment.centerRight,
                      child: Text('Hold + for more than 9', style: TextStyle(fontSize: 11, color: hint)),
                    ),
                    const SizedBox(height: 10),
                    Wrap(spacing: 8, runSpacing: 8, children: [
                      for (final type in ticketTypes)
                        ChoiceChip(
                          label: Text(ticketTypeLabel(type), style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
                          selected: _type == type,
                          showCheckmark: false,
                          selectedColor: BrandColors.amber.withValues(alpha: 0.35),
                          materialTapTargetSize: MaterialTapTargetSize.padded,
                          onSelected: _issuing ? null : (_) => setState(() => _type = type),
                        ),
                    ]),
                    const SizedBox(height: 12),
                    TextField(
                      controller: _fare,
                      enabled: !_issuing,
                      keyboardType: const TextInputType.numberWithOptions(decimal: true),
                      inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.,]')), LengthLimitingTextInputFormatter(7)],
                      decoration: const InputDecoration(labelText: 'Fare (optional)', prefixText: '₹ '),
                    ),
                    const SizedBox(height: 14),
                    SizedBox(
                      height: 64,
                      child: FilledButton.icon(
                        style: FilledButton.styleFrom(
                          backgroundColor: BrandColors.green,
                          foregroundColor: Colors.white,
                          textStyle: const TextStyle(fontSize: 18, fontWeight: FontWeight.w900, letterSpacing: 1.4),
                        ),
                        onPressed: from == null || to == null || _issuing ? null : () => _issue(from!, to!),
                        icon: _issuing
                            ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.6, color: Colors.white))
                            : const Icon(Icons.confirmation_number_rounded, size: 26),
                        label: Text(to == null ? 'CHOOSE DESTINATION' : 'ISSUE'),
                      ),
                    ),
                  ]),
                ),
              ),
            const SizedBox(height: 18),

            // ---------------- Totals ----------------
            Row(children: [
              Expanded(child: StatTile(icon: Icons.confirmation_number_outlined, label: 'Tickets', value: '${crowd?.tickets ?? '-'}')),
              const SizedBox(width: 10),
              Expanded(
                child: StatTile(icon: Icons.people_alt_outlined, label: 'Passengers', value: '${crowd?.passengersToday ?? '-'}', color: BrandColors.green),
              ),
              const SizedBox(width: 10),
              Expanded(child: StatTile(icon: Icons.trending_up_rounded, label: 'Peak', value: '${crowd?.peak ?? '-'}')),
            ]),
            const SizedBox(height: 18),

            // ---------------- Recent ----------------
            SectionLabel(
              'Recent tickets',
              trailing: trips.ticketsLoading
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                  : IconButton(tooltip: 'Refresh', icon: const Icon(Icons.refresh_rounded, size: 20), onPressed: trips.loadTripTickets),
            ),
            if (trips.ticketsError != null) ...[ErrorBanner(trips.ticketsError!, onRetry: trips.loadTripTickets), const SizedBox(height: 8)],
            if (recent.isEmpty && !trips.ticketsLoading)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 16),
                child: Text('No tickets on this trip yet.', textAlign: TextAlign.center, style: TextStyle(fontSize: 13, color: hint)),
              )
            else
              Card(
                child: Column(children: [
                  for (var i = 0; i < recent.length && i < 30; i++) ...[
                    if (i > 0) const Divider(indent: 14, endIndent: 14),
                    _TicketRow(ticket: recent[i]),
                  ],
                ]),
              ),
          ],
        ),
      ),
    );
  }
}

class _WaitingBanner extends StatelessWidget {
  const _WaitingBanner({required this.count, required this.onSend});
  final int count;
  final Future<void> Function() onSend;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 4, 4, 4),
      decoration: BoxDecoration(
        color: BrandColors.yellow.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(Ui.radiusSmall),
        border: Border.all(color: BrandColors.yellow.withValues(alpha: 0.5)),
      ),
      child: Row(children: [
        const Icon(Icons.cloud_off_rounded, color: BrandColors.yellow, size: 20),
        const SizedBox(width: 10),
        Expanded(
          child: Text('$count ticket${count == 1 ? '' : 's'} waiting for network',
              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
        ),
        TextButton(onPressed: onSend, child: const Text('Send now')),
      ]),
    );
  }
}

class _StopField extends StatelessWidget {
  const _StopField({required this.label, required this.icon, required this.iconColor, required this.value, required this.onTap, this.tag, this.placeholder});
  final String label;
  final IconData icon;
  final Color iconColor;
  final String? value;
  final VoidCallback? onTap;
  final String? tag;
  final String? placeholder;

  @override
  Widget build(BuildContext context) {
    final hint = context.hint;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(Ui.radiusSmall),
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 60),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Row(children: [
            Icon(icon, color: iconColor, size: 22),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Row(children: [
                  Text(label.toUpperCase(), style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 1, color: hint)),
                  if (tag != null) ...[const SizedBox(width: 6), Pill(label: tag!, color: BrandColors.green)],
                ]),
                const SizedBox(height: 2),
                Text(
                  value ?? placeholder ?? '-',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: value == null ? hint : null),
                ),
              ]),
            ),
            Icon(Icons.expand_more_rounded, color: hint),
          ]),
        ),
      ),
    );
  }
}

class _StepButton extends StatelessWidget {
  const _StepButton({required this.icon, required this.onTap, this.onLongPress});
  final IconData icon;
  final VoidCallback? onTap;
  final VoidCallback? onLongPress;

  @override
  Widget build(BuildContext context) {
    final enabled = onTap != null || onLongPress != null;
    return Material(
      color: enabled ? BrandColors.amber.withValues(alpha: context.isDarkTheme ? 0.25 : 0.3) : context.track,
      borderRadius: BorderRadius.circular(14),
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: onTap == null
            ? null
            : () {
                HapticFeedback.selectionClick();
                onTap!();
              },
        onLongPress: onLongPress,
        child: SizedBox(width: 56, height: 56, child: Icon(icon, size: 28, color: enabled ? null : context.hint)),
      ),
    );
  }
}

class _TicketRow extends StatelessWidget {
  const _TicketRow({required this.ticket});
  final TicketRecord ticket;

  @override
  Widget build(BuildContext context) {
    final k = ticket;
    final hint = context.hint;
    final fare = k.fare;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      child: Row(children: [
        Icon(k.pending ? Icons.cloud_off_rounded : Icons.check_circle_rounded, size: 20, color: k.pending ? BrandColors.yellow : BrandColors.green),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${k.fromName ?? '-'} → ${k.toName ?? '-'}',
                maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
            Text(
              '${ticketTypeLabel(k.type)} · ${clockTime(k.issuedAt)}${k.pending ? ' · waiting for network' : ''}',
              style: TextStyle(fontSize: 12, color: k.pending ? BrandColors.yellow : hint),
            ),
          ]),
        ),
        Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Text('× ${k.passengers}', style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
          if (fare != null) Text('₹${fare % 1 == 0 ? fare.toStringAsFixed(0) : fare.toStringAsFixed(2)}', style: TextStyle(fontSize: 12, color: hint)),
        ]),
      ]),
    );
  }
}

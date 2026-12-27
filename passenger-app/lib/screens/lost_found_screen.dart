import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../providers/passenger_provider.dart';
import '../theme/app_theme.dart';
import '../utils/format.dart';
import '../widgets/app_bar.dart';
import '../widgets/common.dart';
import 'main_shell.dart';

/// Lost & found: report an item left on a bus, and follow "My complaints".
class LostFoundScreen extends StatefulWidget {
  const LostFoundScreen({super.key});
  @override
  State<LostFoundScreen> createState() => _LostFoundScreenState();
}

class _LostFoundScreenState extends State<LostFoundScreen> {
  int _tab = 0; // 0 report, 1 my complaints
  final _bus = TextEditingController();
  final _item = TextEditingController();
  final _description = TextEditingController();
  final _phone = TextEditingController();
  DateTime _date = DateTime.now();
  bool _busy = false;
  String? _formError;

  List<LostItem>? _items;
  bool _loadingItems = false;
  String? _listError;

  @override
  void initState() {
    super.initState();
    MainShell.tab.addListener(_onTab);
    WidgetsBinding.instance.addPostFrameCallback((_) => _prefill());
  }

  @override
  void dispose() {
    MainShell.tab.removeListener(_onTab);
    _bus.dispose();
    _item.dispose();
    _description.dispose();
    _phone.dispose();
    super.dispose();
  }

  void _onTab() {
    if (MainShell.tab.value != MainShell.lostTab || !mounted) return;
    _prefill();
    if (_tab == 1) _loadItems();
  }

  /// Bus number from the last trip alert, phone from the profile (only into empty fields).
  void _prefill() {
    if (!mounted) return;
    final p = context.read<PassengerProvider>();
    final bus = p.watch?.busNumber ?? p.lastBusNumber;
    if (_bus.text.isEmpty && bus != null && bus.isNotEmpty) _bus.text = bus;
    if (_phone.text.isEmpty && p.phone.isNotEmpty) _phone.text = p.phone;
  }

  Future<void> _loadItems() async {
    setState(() {
      _loadingItems = true;
      _listError = null;
    });
    try {
      final list = await context.read<PassengerProvider>().myLostItems();
      if (mounted) setState(() => _items = list);
    } on ApiException catch (e) {
      if (mounted) setState(() => _listError = e.message);
    } finally {
      if (mounted) setState(() => _loadingItems = false);
    }
  }

  Future<void> _pickDate() async {
    final now = DateTime.now();
    final d = await showDatePicker(
      context: context,
      initialDate: _date,
      firstDate: now.subtract(const Duration(days: 90)),
      lastDate: now,
      helpText: 'Travel date',
    );
    if (d != null && mounted) setState(() => _date = d);
  }

  Future<void> _submit() async {
    if (_busy) return; // double tap
    if (_item.text.trim().isEmpty) {
      setState(() => _formError = 'Tell us what you lost (e.g. Blue umbrella).');
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _formError = null;
    });
    final p = context.read<PassengerProvider>();
    final messenger = ScaffoldMessenger.of(context);
    try {
      await p.reportLost(
        busNumber: _bus.text,
        travelDate: ymd(_date),
        item: _item.text,
        description: _description.text,
        contactPhone: _phone.text,
      );
      if (!mounted) return;
      _item.clear();
      _description.clear();
      messenger.showSnackBar(const SnackBar(content: Text('Complaint registered. The depot will contact you if it is found.')));
      setState(() => _tab = 1);
      _loadItems();
    } on ApiException catch (e) {
      if (mounted) setState(() => _formError = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);

    return Scaffold(
      appBar: bmAppBar(context, 'Lost & Found', subtitle: 'Left something on a bus? We help you find it'),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
          child: SizedBox(
            width: double.infinity,
            child: SegmentedButton<int>(
              showSelectedIcon: false,
              segments: const [
                ButtonSegment<int>(value: 0, label: Text('Report item'), icon: Icon(Icons.edit_rounded, size: 18)),
                ButtonSegment<int>(value: 1, label: Text('My complaints'), icon: Icon(Icons.list_alt_rounded, size: 18)),
              ],
              selected: {_tab},
              onSelectionChanged: (sel) {
                setState(() => _tab = sel.first);
                if (sel.first == 1) _loadItems();
              },
            ),
          ),
        ),
        Expanded(
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 250),
            child: _tab == 0 ? _form(pal) : _list(pal),
          ),
        ),
      ]),
    );
  }

  Widget _form(Palette pal) {
    final style = TextStyle(fontSize: 14.5, color: pal.text);
    return ListView(key: const ValueKey('form'), padding: const EdgeInsets.fromLTRB(16, 8, 16, 28), children: [
      FadeSlideIn(
        child: BmCard(
          radius: Ui.radiusLarge,
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (_formError != null) ...[ErrorBanner(_formError!), const SizedBox(height: 12)],
            TextField(
              controller: _bus,
              textCapitalization: TextCapitalization.characters,
              style: style,
              decoration: const InputDecoration(labelText: 'Bus number', prefixIcon: Icon(Icons.directions_bus_outlined, size: 20)),
            ),
            const SizedBox(height: 12),
            Material(
              color: Colors.transparent,
              child: InkWell(
                borderRadius: BorderRadius.circular(Ui.radiusSmall),
                onTap: _pickDate,
                child: InputDecorator(
                  decoration: const InputDecoration(labelText: 'Travel date', prefixIcon: Icon(Icons.event_rounded, size: 20)),
                  child: Text(dateText(_date), style: style),
                ),
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _item,
              textCapitalization: TextCapitalization.sentences,
              maxLength: 100,
              style: style,
              decoration: const InputDecoration(labelText: 'What did you lose?', prefixIcon: Icon(Icons.work_outline_rounded, size: 20), counterText: ''),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _description,
              textCapitalization: TextCapitalization.sentences,
              minLines: 2,
              maxLines: 4,
              maxLength: 1000,
              style: style,
              decoration: const InputDecoration(
                labelText: 'Description (colour, where you sat...)',
                alignLabelWithHint: true,
                counterText: '',
              ),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _phone,
              keyboardType: TextInputType.phone,
              style: style,
              decoration: const InputDecoration(labelText: 'Contact phone', prefixIcon: Icon(Icons.call_outlined, size: 20)),
            ),
            const SizedBox(height: 18),
            FilledButton.icon(
              onPressed: _busy ? null : _submit,
              icon: _busy
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.2))
                  : const Icon(Icons.send_rounded, size: 18),
              label: const Text('Submit complaint'),
            ),
          ]),
        ),
      ),
      const SizedBox(height: 12),
      Row(children: [
        Icon(Icons.info_outline_rounded, size: 14, color: pal.muted),
        const SizedBox(width: 6),
        Expanded(
          child: Text('The depot checks the bus and updates the status here. You also get a notification.',
              style: TextStyle(fontSize: 12, color: pal.muted)),
        ),
      ]),
    ]);
  }

  Widget _list(Palette pal) {
    final items = _items;
    return RefreshIndicator(
      key: const ValueKey('list'),
      onRefresh: _loadItems,
      child: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 28), children: [
        if (_listError != null) ...[ErrorBanner(_listError!, onRetry: _loadItems), const SizedBox(height: 12)],
        if (_loadingItems && items == null)
          const Padding(padding: EdgeInsets.all(40), child: Center(child: CircularProgressIndicator(strokeWidth: 2.5))),
        if (items != null && items.isEmpty)
          BmCard(
            padding: const EdgeInsets.fromLTRB(20, 26, 20, 22),
            child: Column(children: [
              const IconTile(icon: Icons.inbox_rounded, color: BrandColors.indigo, size: 50),
              const SizedBox(height: 12),
              Text('No complaints yet', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: pal.text)),
              const SizedBox(height: 4),
              Text('Items you report appear here with their status.',
                  textAlign: TextAlign.center, style: TextStyle(fontSize: 13, color: pal.muted)),
            ]),
          ),
        if (items != null)
          for (var i = 0; i < items.length; i++) ...[
            FadeSlideIn(index: i, child: _LostCard(item: items[i])),
            const SizedBox(height: 10),
          ],
      ]),
    );
  }
}

(String, Color, IconData) lostStatusStyle(String status) => switch (status) {
      'FOUND' => ('Found', BrandColors.green, Icons.check_circle_rounded),
      'RETURNED' => ('Returned', BrandColors.indigo, Icons.assignment_turned_in_rounded),
      'CLOSED' => ('Closed', const Color(0xFF64748B), Icons.lock_outline_rounded),
      _ => ('Open', BrandColors.yellow, Icons.hourglass_top_rounded),
    };

class _LostCard extends StatelessWidget {
  const _LostCard({required this.item});
  final LostItem item;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final (label, color, icon) = lostStatusStyle(item.status);
    return BmCard(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(
            child: Text(item.item, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: pal.text)),
          ),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
            decoration: BoxDecoration(color: color.withValues(alpha: 0.13), borderRadius: BorderRadius.circular(999)),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(icon, size: 13, color: color),
              const SizedBox(width: 4),
              Text(label.toUpperCase(), style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 0.5, color: color)),
            ]),
          ),
        ]),
        const SizedBox(height: 4),
        Text(
          [
            if (item.busNumber != null) 'Bus ${item.busNumber}',
            if (item.travelDate != null) ymdText(item.travelDate),
          ].join(' · '),
          style: TextStyle(fontSize: 12.5, color: pal.muted, fontWeight: FontWeight.w600),
        ),
        if (item.description != null && item.description!.isNotEmpty) ...[
          const SizedBox(height: 6),
          Text(item.description!, style: TextStyle(fontSize: 13, color: pal.text)),
        ],
        if (item.adminNote != null && item.adminNote!.isNotEmpty) ...[
          const SizedBox(height: 8),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(color: pal.soft, borderRadius: BorderRadius.circular(10)),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Icon(Icons.support_agent_rounded, size: 16, color: pal.muted),
              const SizedBox(width: 8),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('Depot note', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: pal.muted)),
                  Text(item.adminNote!, style: TextStyle(fontSize: 13, color: pal.text)),
                ]),
              ),
            ]),
          ),
        ],
        const SizedBox(height: 6),
        Text('Reported ${dateText(item.createdAt)}${item.updatedAt != null && item.updatedAt != item.createdAt ? ' · updated ${agoText(item.updatedAt)}' : ''}',
            style: TextStyle(fontSize: 11, color: pal.muted)),
      ]),
    );
  }
}

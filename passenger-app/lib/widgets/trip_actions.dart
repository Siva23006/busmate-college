import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../providers/passenger_provider.dart';
import '../services/location_service.dart';
import '../theme/app_theme.dart';
import 'common.dart';

void _snack(ScaffoldMessengerState messenger, String text) {
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text)));
}

/// Opens the phone dialer (112 emergency, 181 women helpline...).
Future<void> callNumber(BuildContext context, String number) async {
  final messenger = ScaffoldMessenger.of(context);
  try {
    final ok = await launchUrl(Uri.parse('tel:$number'));
    if (!ok) _snack(messenger, 'Could not open the dialer. Please call $number.');
  } catch (_) {
    _snack(messenger, 'Could not open the dialer. Please call $number.');
  }
}

/// Opens a web link in the browser.
Future<void> openLink(BuildContext context, String url) async {
  final messenger = ScaffoldMessenger.of(context);
  try {
    final ok = await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    if (!ok) _snack(messenger, 'Could not open the link.');
  } catch (_) {
    _snack(messenger, 'Could not open the link.');
  }
}

/// "Share trip": public link that family can open without the app.
bool _sharing = false;

Future<void> shareMyTrip(BuildContext context) async {
  if (_sharing) return; // double tap: one share sheet
  _sharing = true;
  final p = context.read<PassengerProvider>();
  final messenger = ScaffoldMessenger.of(context);
  try {
    final url = await p.shareTrip();
    await Share.share('Track my bus live: $url', subject: 'My BusMate trip');
  } on ApiException catch (e) {
    _snack(messenger, e.message);
  } catch (_) {
    _snack(messenger, 'Could not open sharing on this phone.');
  } finally {
    _sharing = false;
  }
}

/// "End alert" with a confirmation.
Future<void> confirmEndAlert(BuildContext context) async {
  final p = context.read<PassengerProvider>();
  final messenger = ScaffoldMessenger.of(context);
  final ok = await showDialog<bool>(
    context: context,
    builder: (c) => AlertDialog(
      icon: const IconTile(icon: Icons.notifications_off_rounded, color: BrandColors.red, size: 44),
      title: const Text('End this trip alert?'),
      content: const Text('You will not be woken before your stop, and the shared trip link stops working.', textAlign: TextAlign.center),
      actions: [
        TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Keep')),
        TextButton(
          style: TextButton.styleFrom(foregroundColor: BrandColors.red),
          onPressed: () => Navigator.pop(c, true),
          child: const Text('End alert'),
        ),
      ],
    ),
  );
  if (ok != true) return;
  try {
    await p.endWatch();
    _snack(messenger, 'Trip alert ended.');
  } on ApiException catch (e) {
    _snack(messenger, e.message);
  }
}

/// "I'm on this bus" switch (watch mode ONBOARD / WAITING).
Future<void> setOnboardFlow(BuildContext context, bool onboard) async {
  final p = context.read<PassengerProvider>();
  final messenger = ScaffoldMessenger.of(context);
  try {
    var allowed = true;
    if (onboard) allowed = await LocationService.ensurePermission();
    await p.setOnboard(onboard);
    if (onboard) {
      _snack(
        messenger,
        allowed
            ? 'Thanks! While BusMate is open, your phone helps show this bus when the crew phone has no network.'
            : 'Marked as on board. Location is off, so your phone cannot help show the bus.',
      );
    }
  } on ApiException catch (e) {
    _snack(messenger, e.message);
  }
}

// =====================================================================
// Stop alert sheet
// =====================================================================

/// "Set stop alert": boarding stop (optional), destination (required), minutes / km before.
Future<void> showStopAlertSheet(BuildContext context, {required int busId, int? boardingStopId, int? destinationStopId}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    backgroundColor: Palette.of(context).card,
    builder: (_) => _StopAlertSheet(busId: busId, boardingStopId: boardingStopId, destinationStopId: destinationStopId),
  );
}

class _StopAlertSheet extends StatefulWidget {
  const _StopAlertSheet({required this.busId, this.boardingStopId, this.destinationStopId});
  final int busId;
  final int? boardingStopId;
  final int? destinationStopId;

  @override
  State<_StopAlertSheet> createState() => _StopAlertSheetState();
}

class _StopAlertSheetState extends State<_StopAlertSheet> {
  static const _minuteChoices = [5, 10, 15, 20];
  static const _kmChoices = [1.0, 2.0, 3.0];

  int? _boarding;
  int? _destination;
  late int _minutes;
  double _km = 2;
  bool _onboard = false;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final p = context.read<PassengerProvider>();
    final pw = p.watch;
    final w = (pw != null && pw.busId == widget.busId) ? pw : null; // editing the alert on this same bus
    _boarding = widget.boardingStopId ?? w?.boardingStopId;
    _destination = widget.destinationStopId ?? w?.destinationStopId;
    final m = w?.alertMinutes ?? p.alertMinutes;
    _minutes = _minuteChoices.contains(m) ? m : 10;
    if (w != null && _kmChoices.contains(w.alertKm)) _km = w.alertKm;
    _onboard = w?.onboard ?? false;
  }

  bool _passed(BusLive? s, int id) => s?.etaStop(id)?.passed ?? false;

  Future<int?> _pick(String title, List<StopInfo> stops, {bool allowNone = false}) {
    return showDialog<int>(
      context: context,
      builder: (c) => SimpleDialog(
        title: Text(title),
        children: [
          if (allowNone)
            SimpleDialogOption(
              onPressed: () => Navigator.pop(c, -1),
              child: const Padding(padding: EdgeInsets.symmetric(vertical: 6), child: Text('Not set')),
            ),
          for (final s in stops)
            SimpleDialogOption(
              onPressed: () => Navigator.pop(c, s.id),
              child: Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Text('${s.order}. ${s.name}')),
            ),
        ],
      ),
    );
  }

  Future<void> _save(BusLive? s) async {
    final dest = _destination;
    if (_busy) return; // double tap
    if (dest == null && (_onboard || _boarding == null)) {
      setState(() => _error = _onboard ? 'Choose the stop where you get down.' : 'Choose where you get on or where you get down.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final p = context.read<PassengerProvider>();
    final nav = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final destName = s?.stopById(dest ?? _boarding)?.name ?? 'your stop';
    try {
      await p.createWatch(
        busId: widget.busId,
        boardingStopId: _onboard ? null : _boarding,
        destinationStopId: dest,
        alertMinutes: _minutes,
        alertKm: _km,
        onboard: _onboard,
      );
      if (_onboard) await LocationService.ensurePermission();
      nav.pop();
      _snack(messenger, dest == null ? 'Alert set. Your phone will ring before the bus reaches $destName.' : 'Alert set. Your phone will ring before $destName.');
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<PassengerProvider>();
    final pal = Palette.of(context);
    final s = p.liveFor(widget.busId);
    final stops = s?.travelStops ?? const <StopInfo>[];
    final boardingStop = _onboard ? null : s?.stopById(_boarding);
    final destStop = s?.stopById(_destination);
    final boardingOrder = boardingStop == null ? null : stops.where((x) => x.id == boardingStop.id).map((x) => x.order).firstOrNull;
    final boardingChoices = stops.where((x) => !_passed(s, x.id)).toList();
    if (boardingChoices.isNotEmpty) boardingChoices.removeLast(); // cannot board at the last stop
    final destChoices = stops.where((x) => !_passed(s, x.id) && (boardingOrder == null || x.order > boardingOrder)).toList();
    final w = p.watch;
    final replacing = (w != null && w.busId != widget.busId) ? w.busNumber : null;

    Widget stopTile({required IconData icon, required Color color, required String label, required String value, required VoidCallback? onTap}) {
      return BmCard(
        padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
        radius: Ui.radiusSmall,
        onTap: onTap,
        child: Row(children: [
          IconTile(icon: icon, color: color, size: 34),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(label, style: TextStyle(fontSize: 11.5, color: pal.muted, fontWeight: FontWeight.w600)),
              const SizedBox(height: 1),
              Text(value, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: pal.text)),
            ]),
          ),
          Icon(Icons.expand_more_rounded, color: pal.muted),
        ]),
      );
    }

    Widget chips<T>(List<T> values, T selected, String Function(T) label, ValueChanged<T> onSelect) => Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final v in values)
              ChoiceChip(
                label: Text(label(v)),
                selected: v == selected,
                selectedColor: BrandColors.amber,
                showCheckmark: false,
                labelStyle: TextStyle(fontWeight: FontWeight.w700, color: v == selected ? BrandColors.ink : pal.text),
                onSelected: (_) => setState(() => onSelect(v)),
              ),
          ],
        );

    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(18, 0, 18, 22),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            const IconTile(icon: Icons.alarm_add_rounded, color: BrandColors.amber, size: 40),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('Set stop alert', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: pal.text)),
                Text(s?.busNumber.isNotEmpty == true ? 'Bus ${s!.busNumber}' : 'Your phone rings before your stop',
                    style: TextStyle(fontSize: 12.5, color: pal.muted)),
              ]),
            ),
          ]),
          const SizedBox(height: 14),
          if (replacing != null) ...[
            Container(
              padding: const EdgeInsets.all(10),
              decoration: BoxDecoration(
                color: BrandColors.amber.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(12),
              ),
              child: Text('This replaces your current alert on bus $replacing.',
                  style: TextStyle(fontSize: 12.5, color: pal.text, fontWeight: FontWeight.w600)),
            ),
            const SizedBox(height: 12),
          ],
          if (stops.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 24),
              child: Center(
                child: (s?.loading ?? true)
                    ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.4))
                    : Text('Stops of this route are not available.', style: TextStyle(color: pal.muted)),
              ),
            )
          else ...[
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text("I'm already on this bus"),
              subtitle: const Text('Skip the boarding stop'),
              value: _onboard,
              onChanged: (v) => setState(() => _onboard = v),
            ),
            const SizedBox(height: 6),
            if (!_onboard) ...[
              stopTile(
                icon: Icons.trip_origin_rounded,
                color: BrandColors.green,
                label: 'I get on at',
                value: boardingStop?.name ?? 'Not set',
                onTap: () async {
                  final id = await _pick('Where do you get on?', boardingChoices, allowNone: true);
                  if (id == null || !mounted) return;
                  setState(() {
                    _boarding = id == -1 ? null : id;
                    // Keep the destination only if it is still after the boarding stop.
                    final bo = stops.where((x) => x.id == _boarding).map((x) => x.order).firstOrNull;
                    final dOrder = stops.where((x) => x.id == _destination).map((x) => x.order).firstOrNull;
                    if (bo != null && dOrder != null && dOrder <= bo) _destination = null;
                  });
                },
              ),
              const SizedBox(height: 8),
            ],
            stopTile(
              icon: Icons.place_rounded,
              color: BrandColors.red,
              label: 'I get down at',
              value: destStop?.name ?? 'Not set',
              onTap: () async {
                final id = await _pick('Where do you get down?', destChoices, allowNone: !_onboard);
                if (id == null || !mounted) return;
                setState(() => _destination = id == -1 ? null : id);
              },
            ),
            if (!_onboard && boardingStop != null) ...[
              const SizedBox(height: 16),
              Text('Alert me before the bus reaches ${boardingStop.name}',
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: pal.text)),
              const SizedBox(height: 8),
              chips<int>(_minuteChoices, _minutes, (m) => '$m min', (m) => _minutes = m),
            ],
            if (destStop != null) ...[
            const SizedBox(height: 16),
            Text('Wake me before my destination', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: pal.text)),
            const SizedBox(height: 8),
            chips<double>(_kmChoices, _km, (k) => '${k.round()} km', (k) => _km = k),
            ],
            const SizedBox(height: 6),
            Text('The phone rings like an alarm, even when locked.', style: TextStyle(fontSize: 11.5, color: pal.muted)),
          ],
          if (_error != null) ...[const SizedBox(height: 12), ErrorBanner(_error!)],
          const SizedBox(height: 18),
          FilledButton.icon(
            onPressed: _busy || stops.isEmpty ? null : () => _save(s),
            icon: _busy
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.2))
                : const Icon(Icons.alarm_on_rounded, size: 20),
            label: const Text('Save alert'),
          ),
        ]),
      ),
    );
  }
}

// =====================================================================
// SOS
// =====================================================================

/// Red SOS button. Hold for 2 seconds to send at once, or tap and confirm.
class SosButton extends StatefulWidget {
  const SosButton({super.key, this.busId, this.compact = false});
  final int? busId;

  /// Small pill for cards; the large one is for the Track screen.
  final bool compact;

  @override
  State<SosButton> createState() => _SosButtonState();
}

class _SosButtonState extends State<SosButton> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(seconds: 2))..addStatusListener(_onStatus);
  bool _holding = false;
  bool _sending = false;

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  void _onStatus(AnimationStatus status) {
    if (status == AnimationStatus.completed && _holding) {
      _holding = false;
      HapticFeedback.heavyImpact();
      _send();
    }
  }

  void _down() {
    if (_sending) return;
    _holding = true;
    HapticFeedback.selectionClick();
    _c.forward(from: 0);
  }

  void _up() {
    if (!_holding) return;
    _holding = false;
    _c.reverse();
    _confirm();
  }

  void _cancel() {
    if (!_holding) return;
    _holding = false;
    _c.reverse();
  }

  Future<void> _confirm() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        icon: const IconTile(icon: Icons.sos_rounded, color: BrandColors.red, size: 48),
        title: const Text('Send SOS?'),
        content: const Text(
          'The depot control room gets your location and bus right away. Tip: hold the SOS button for 2 seconds to send without this question.',
          textAlign: TextAlign.center,
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: BrandColors.red, foregroundColor: Colors.white, minimumSize: const Size(0, 44)),
            onPressed: () => Navigator.pop(c, true),
            child: const Text('Send SOS'),
          ),
        ],
      ),
    );
    if (ok == true) await _send();
  }

  Future<void> _send() async {
    if (_sending) return;
    setState(() => _sending = true);
    final p = context.read<PassengerProvider>();
    // The sheet is shown from the app's navigator so it still appears if this card goes away.
    final navContext = Navigator.of(context, rootNavigator: true).context;
    SosResult? result;
    String? error;
    try {
      result = await p.sendSos(busId: widget.busId);
    } on ApiException catch (e) {
      error = e.message;
    }
    if (mounted) {
      setState(() => _sending = false);
      _c.reset();
    }
    if (!navContext.mounted) return;
    await showSosResultSheet(navContext, result: result, error: error);
  }

  @override
  Widget build(BuildContext context) {
    final compact = widget.compact;
    return Semantics(
      button: true,
      label: 'SOS emergency. Hold for 2 seconds.',
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: (_) => _down(),
        onTapUp: (_) => _up(),
        onTapCancel: _cancel,
        child: AnimatedBuilder(
          animation: _c,
          builder: (context, _) {
            final t = _c.value;
            return Container(
              height: compact ? 44 : 54,
              padding: EdgeInsets.symmetric(horizontal: compact ? 14 : 18),
              decoration: BoxDecoration(
                color: Color.lerp(BrandColors.red, const Color(0xFF991B1B), t),
                borderRadius: BorderRadius.circular(compact ? 12 : Ui.radiusSmall),
                boxShadow: [BoxShadow(color: BrandColors.red.withValues(alpha: 0.25 + 0.25 * t), blurRadius: 10 + 10 * t, offset: const Offset(0, 4))],
              ),
              child: Row(mainAxisSize: compact ? MainAxisSize.min : MainAxisSize.max, mainAxisAlignment: MainAxisAlignment.center, children: [
                SizedBox(
                  width: compact ? 20 : 24,
                  height: compact ? 20 : 24,
                  child: _sending
                      ? const CircularProgressIndicator(strokeWidth: 2.4, color: Colors.white)
                      : Stack(alignment: Alignment.center, children: [
                          if (t > 0)
                            CircularProgressIndicator(value: t, strokeWidth: 2.4, color: Colors.white, backgroundColor: Colors.white24),
                          Icon(Icons.sos_rounded, size: compact ? 16 : 18, color: Colors.white),
                        ]),
                ),
                const SizedBox(width: 8),
                Text(
                  _sending ? 'Sending…' : (compact ? 'SOS' : (t > 0 ? 'Keep holding…' : 'SOS · hold 2 s')),
                  style: TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: compact ? 13.5 : 15, letterSpacing: 0.4),
                ),
              ]),
            );
          },
        ),
      ),
    );
  }
}

/// After SOS: "Depot alerted" + call 112 / women helpline 181 / share trip.
Future<void> showSosResultSheet(BuildContext context, {SosResult? result, String? error}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    showDragHandle: true,
    backgroundColor: Palette.of(context).card,
    builder: (c) {
      final pal = Palette.of(c);
      final message = result?.message;
      final ok = message != null;
      final p = c.read<PassengerProvider>();
      final hasTrip = p.watch != null;
      final lat = result?.latitude;
      final lng = result?.longitude;
      return SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Center(child: IconTile(icon: ok ? Icons.verified_user_rounded : Icons.error_outline_rounded, color: ok ? BrandColors.green : BrandColors.red, size: 56)),
          const SizedBox(height: 12),
          Text(ok ? 'Depot alerted' : 'SOS could not be sent',
              textAlign: TextAlign.center, style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800, color: pal.text)),
          const SizedBox(height: 6),
          Text(
            message ?? '${error ?? 'No connection.'} Call 112 now if you are in danger.',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 13.5, color: pal.muted, height: 1.4),
          ),
          if (ok && lat == null) ...[
            const SizedBox(height: 6),
            Text('Your location was not available. The depot can see your bus.',
                textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: pal.muted)),
          ],
          const SizedBox(height: 20),
          FilledButton.icon(
            style: FilledButton.styleFrom(backgroundColor: BrandColors.red, foregroundColor: Colors.white),
            onPressed: () => callNumber(c, '112'),
            icon: const Icon(Icons.call_rounded, size: 20),
            label: const Text('Call 112 (Emergency)'),
          ),
          const SizedBox(height: 10),
          OutlinedButton.icon(
            onPressed: () => callNumber(c, '181'),
            icon: const Icon(Icons.support_agent_rounded, size: 20),
            label: const Text('Call Women helpline 181'),
          ),
          const SizedBox(height: 10),
          OutlinedButton.icon(
            onPressed: hasTrip
                ? () => shareMyTrip(c)
                : (lat == null || lng == null)
                    ? null
                    : () => Share.share('I need help. My location: https://maps.google.com/?q=$lat,$lng', subject: 'BusMate SOS'),
            icon: const Icon(Icons.share_rounded, size: 20),
            label: Text(hasTrip ? 'Share my trip with family' : 'Share my location with family'),
          ),
          const SizedBox(height: 8),
          TextButton(onPressed: () => Navigator.pop(c), child: const Text('Close')),
        ]),
      );
    },
  );
}

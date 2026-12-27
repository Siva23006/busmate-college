import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../providers/passenger_provider.dart';
import '../providers/session_provider.dart';
import '../services/alarm_bridge.dart';
import '../theme/app_theme.dart';
import '../theme/theme_controller.dart';
import '../widgets/app_bar.dart';
import '../widgets/common.dart';
import '../widgets/password_dialogs.dart';
import '../widgets/trip_actions.dart';
import 'main_shell.dart';

/// Profile tab: who I am, appearance, alerts (alarm), security, about and log out.
class SettingsScreen extends StatelessWidget {
  const SettingsScreen({super.key});

  Future<void> _logout(BuildContext context) async {
    final session = context.read<SessionProvider>();
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        icon: const IconTile(icon: Icons.logout_rounded, color: BrandColors.red, size: 44),
        title: const Text('Log out?'),
        content: const Text('You will stop getting bus alerts on this phone.', textAlign: TextAlign.center),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          TextButton(
            style: TextButton.styleFrom(foregroundColor: BrandColors.red),
            onPressed: () => Navigator.pop(c, true),
            child: const Text('Log out'),
          ),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    Navigator.of(context).popUntil((r) => r.isFirst);
    session.logout();
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<PassengerProvider>();
    final session = context.watch<SessionProvider>();
    final theme = context.watch<ThemeController>();
    final pal = Palette.of(context);
    final name = p.name.isNotEmpty ? p.name : (session.user?.name ?? 'Passenger');
    final contact = [
      if (p.phone.isNotEmpty) p.phone else if (session.user?.phone != null) session.user!.phone!,
      if (p.email.isNotEmpty) p.email else if (session.user?.email != null) session.user!.email!,
    ].join(' · ');
    Widget divider() => Divider(height: 1, indent: 64, color: pal.line);
    void snack(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

    return Scaffold(
      appBar: bmAppBar(context, 'Profile'),
      body: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 28), children: [
        // Passenger card with abstract route lines
        FadeSlideIn(
          child: BmCard(
            padding: EdgeInsets.zero,
            radius: Ui.radiusLarge,
            child: Stack(children: [
              const Positioned.fill(child: RouteLines(opacity: 0.7)),
              Padding(
                padding: const EdgeInsets.all(18),
                child: Row(children: [
                  Container(
                    width: 54,
                    height: 54,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      color: BrandColors.amber,
                      shape: BoxShape.circle,
                      border: Border.all(color: pal.card, width: 3),
                      boxShadow: [BoxShadow(color: BrandColors.amber.withValues(alpha: 0.35), blurRadius: 12, offset: const Offset(0, 4))],
                    ),
                    child: Text(name.isEmpty ? 'P' : name[0].toUpperCase(),
                        style: const TextStyle(color: BrandColors.ink, fontSize: 20, fontWeight: FontWeight.w800)),
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: pal.text, fontSize: 18, fontWeight: FontWeight.w700)),
                      const SizedBox(height: 2),
                      Text(contact.isEmpty ? 'Passenger' : contact,
                          maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: pal.muted, fontSize: 12.5, fontWeight: FontWeight.w500)),
                    ]),
                  ),
                ]),
              ),
            ]),
          ),
        ),
        const SizedBox(height: 20),

        const SectionLabel('Share'),
        FadeSlideIn(
          index: 1,
          child: BmCard(
            padding: EdgeInsets.zero,
            child: ListTile(
              leading: const IconTile(icon: Icons.share_location_rounded, color: BrandColors.green),
              title: const Text('Share my trip'),
              subtitle: Text(p.watch == null
                  ? 'Family can follow your bus live. Choose your bus first.'
                  : 'Send a live link of bus ${p.watch!.routeNumber ?? p.watch!.busNumber} to your family'),
              trailing: const Icon(Icons.chevron_right_rounded),
              onTap: () {
                if (p.watch != null) {
                  shareMyTrip(context);
                } else {
                  snack('Find your bus and tap "Set stop alert". Then you can share the trip.');
                  MainShell.tab.value = MainShell.homeTab;
                }
              },
            ),
          ),
        ),
        const SizedBox(height: 20),

        const SectionLabel('Preferences'),
        FadeSlideIn(
          index: 1,
          child: BmCard(
            padding: EdgeInsets.zero,
            child: Column(children: [
              SwitchListTile(
                secondary: IconTile(
                  icon: theme.isDark ? Icons.dark_mode_rounded : Icons.light_mode_rounded,
                  color: theme.isDark ? BrandColors.indigo : BrandColors.amber,
                ),
                title: const Text('Dark mode'),
                subtitle: Text(theme.isDark ? 'Dark theme is on' : 'Light theme (default)'),
                value: theme.isDark,
                onChanged: theme.setDark,
              ),
              divider(),
              SwitchListTile(
                secondary: const IconTile(icon: Icons.notifications_active_rounded, color: BrandColors.red),
                title: const Text('Bus alerts'),
                subtitle: const Text('Bus started, near your stop, your stop is coming, delays'),
                value: p.notificationsEnabled,
                onChanged: (v) async {
                  try {
                    await p.setNotificationsEnabled(v);
                  } on ApiException catch (e) {
                    snack(e.message);
                  }
                },
              ),
              if (p.notificationsEnabled) ...[
                divider(),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 14),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const Row(children: [
                      IconTile(icon: Icons.alarm_rounded, color: BrandColors.amber),
                      SizedBox(width: 14),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text('Default alert before boarding', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
                          SizedBox(height: 2),
                          Text('Used when you set a new stop alert', style: TextStyle(fontSize: 12.5)),
                        ]),
                      ),
                    ]),
                    const SizedBox(height: 10),
                    Wrap(spacing: 8, runSpacing: 8, children: [
                      for (final m in const [5, 10, 15, 20])
                        ChoiceChip(
                          label: Text('$m min'),
                          selected: p.alertMinutes == m,
                          selectedColor: BrandColors.amber,
                          showCheckmark: false,
                          labelStyle: TextStyle(
                            fontWeight: FontWeight.w700,
                            color: p.alertMinutes == m ? BrandColors.ink : null,
                          ),
                          onSelected: (_) async {
                            try {
                              await p.setAlertMinutes(m);
                            } on ApiException catch (e) {
                              snack(e.message);
                            }
                          },
                        ),
                    ]),
                  ]),
                ),
                if (AlarmBridge.supported) ...[
                  divider(),
                  const _AlarmSettings(),
                ],
              ],
            ]),
          ),
        ),
        const SizedBox(height: 20),

        const SectionLabel('Security'),
        FadeSlideIn(
          index: 2,
          child: BmCard(
            padding: EdgeInsets.zero,
            child: ListTile(
              leading: const IconTile(icon: Icons.password_rounded, color: BrandColors.indigo),
              title: const Text('Change password'),
              subtitle: const Text('Forgot it? Log out and tap "Forgot password?"'),
              trailing: const Icon(Icons.chevron_right_rounded),
              onTap: () => showChangePasswordDialog(context, context.read<SessionProvider>().api),
            ),
          ),
        ),
        const SizedBox(height: 20),

        const SectionLabel('About'),
        FadeSlideIn(
          index: 3,
          child: BmCard(
            padding: EdgeInsets.zero,
            child: Column(children: [
              const ListTile(
                leading: IconTile(icon: Icons.info_outline_rounded, color: BrandColors.indigo),
                title: Text('BusMate · Live government bus tracking'),
                subtitle: Text('Arrival times are estimates, not guarantees.'),
              ),
              divider(),
              const ListTile(
                leading: IconTile(icon: Icons.sos_rounded, color: BrandColors.red),
                title: Text('Emergency'),
                subtitle: Text('Police / ambulance 112 · Women helpline 181'),
              ),
            ]),
          ),
        ),
        const SizedBox(height: 20),
        FadeSlideIn(
          index: 4,
          child: OutlinedButton.icon(
            style: OutlinedButton.styleFrom(
              foregroundColor: BrandColors.red,
              side: BorderSide(color: BrandColors.red.withValues(alpha: 0.4)),
              backgroundColor: BrandColors.red.withValues(alpha: 0.05),
            ),
            onPressed: () => _logout(context),
            icon: const Icon(Icons.logout_rounded, size: 18),
            label: const Text('Log out'),
          ),
        ),
        const SizedBox(height: 28),
        const CreditFooter(),
      ]),
    );
  }
}

/// "Ring like an alarm" switch, the Android full-screen permission, and a test button.
class _AlarmSettings extends StatefulWidget {
  const _AlarmSettings();

  @override
  State<_AlarmSettings> createState() => _AlarmSettingsState();
}

class _AlarmSettingsState extends State<_AlarmSettings> with WidgetsBindingObserver {
  bool _canFullScreen = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _check();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  // Coming back from Android settings: check again.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _check();
  }

  Future<void> _check() async {
    final ok = await AlarmBridge.canFullScreen();
    if (mounted) setState(() => _canFullScreen = ok);
  }

  Future<void> _test() async {
    final ok = await AlarmBridge.test(delaySeconds: 5);
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(ok ? 'Test alarm rings in 5 seconds. Lock your phone now to see it full screen.' : 'Could not start the test alarm.'),
    ));
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<PassengerProvider>();
    final pal = Palette.of(context);
    return Column(children: [
      SwitchListTile(
        secondary: const IconTile(icon: Icons.alarm_on_rounded, color: BrandColors.red),
        title: const Text('Ring like an alarm'),
        subtitle: const Text('"Your stop is coming" rings full screen with alarm sound until you tap I\'M READY'),
        value: p.alarmStyle,
        onChanged: (v) async {
          try {
            await p.setAlarmStyle(v);
          } on ApiException catch (e) {
            if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.message)));
          }
        },
      ),
      if (p.alarmStyle && !_canFullScreen)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
          child: Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: BrandColors.amber.withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(12),
              border: Border.all(color: BrandColors.amber.withValues(alpha: 0.4)),
            ),
            child: Row(children: [
              const Icon(Icons.warning_amber_rounded, color: BrandColors.amber, size: 20),
              const SizedBox(width: 10),
              Expanded(
                child: Text('Allow full-screen alerts so the alarm can show on the lock screen.',
                    style: TextStyle(color: pal.text, fontSize: 12.5)),
              ),
              TextButton(onPressed: AlarmBridge.openFullScreenSettings, child: const Text('Allow')),
            ]),
          ),
        ),
      if (p.alarmStyle)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
          child: Align(
            alignment: Alignment.centerLeft,
            child: OutlinedButton.icon(
              onPressed: _test,
              icon: const Icon(Icons.play_circle_outline_rounded, size: 18),
              label: const Text('Test alarm'),
            ),
          ),
        ),
    ]);
  }
}

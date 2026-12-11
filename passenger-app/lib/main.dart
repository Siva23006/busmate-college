import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import 'models/models.dart';
import 'providers/passenger_provider.dart';
import 'providers/session_provider.dart';
import 'screens/auth_screen.dart';
import 'screens/main_shell.dart';
import 'screens/splash_screen.dart';
import 'services/push_service.dart';
import 'theme/app_theme.dart';
import 'theme/theme_controller.dart';

final messengerKey = GlobalKey<ScaffoldMessengerState>();
final navigatorKey = GlobalKey<NavigatorState>();

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await PushService.init();
  final session = SessionProvider();
  runApp(
    MultiProvider(
      providers: [
        ChangeNotifierProvider.value(value: session),
        ChangeNotifierProvider(create: (_) => ThemeController()..load()),
        ChangeNotifierProvider(create: (_) => PassengerProvider(session.api)),
      ],
      child: const BusMateApp(),
    ),
  );
}

class BusMateApp extends StatelessWidget {
  const BusMateApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'BusMate',
      debugShowCheckedModeBanner: false,
      scaffoldMessengerKey: messengerKey,
      navigatorKey: navigatorKey,
      theme: AppTheme.light,
      darkTheme: AppTheme.dark,
      themeMode: context.watch<ThemeController>().mode, // light (white) by default
      themeAnimationDuration: const Duration(milliseconds: 300),
      home: const RootGate(),
    );
  }
}

class RootGate extends StatefulWidget {
  const RootGate({super.key});
  @override
  State<RootGate> createState() => _RootGateState();
}

class _RootGateState extends State<RootGate> {
  bool _splashDone = false;
  bool _started = false;
  late final SessionProvider _session;
  late final PassengerProvider _bus;
  StreamSubscription<AppNotification>? _notifSub;

  @override
  void initState() {
    super.initState();
    _session = context.read<SessionProvider>();
    _bus = context.read<PassengerProvider>();
    _session.addListener(_onSession);
    Future.wait([_session.restore(), Future<void>.delayed(const Duration(milliseconds: 1200))]).then((_) {
      if (mounted) setState(() => _splashDone = true);
    });
    // In-app banner for notifications pushed over Socket.IO.
    _notifSub = _bus.incoming.listen((n) {
      messengerKey.currentState?.showSnackBar(SnackBar(
        content: Row(children: [
          const Icon(Icons.notifications_active_rounded, color: BrandColors.amber, size: 20),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              Text(n.title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5, color: Colors.white)),
              if (n.message.isNotEmpty)
                Text(n.message, style: const TextStyle(fontSize: 12.5, color: Colors.white70)),
            ]),
          ),
        ]),
        behavior: SnackBarBehavior.floating,
        duration: const Duration(seconds: 6),
      ));
    });
  }

  void _onSession() {
    if (_session.state == SessionState.loggedIn && !_started && _session.token != null) {
      _started = true;
      _bus.start(_session.token!, user: _session.user);
      PushService.register(_session.api); // notification-bar alerts even when the app is closed
    } else if (_session.state == SessionState.loggedOut && _started) {
      _started = false;
      _bus.reset();
      // Close any screen opened on top (e.g. Track) so the login screen is visible.
      navigatorKey.currentState?.popUntil((r) => r.isFirst);
    }
  }

  @override
  void dispose() {
    _session.removeListener(_onSession);
    _notifSub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final session = context.watch<SessionProvider>();
    final Widget screen;
    if (!_splashDone || session.state == SessionState.unknown) {
      screen = const SplashScreen();
    } else if (session.state == SessionState.loggedOut) {
      screen = const AuthScreen();
    } else {
      screen = const MainShell();
    }
    // Soft cross-fade between splash, login and the app.
    return AnimatedSwitcher(duration: const Duration(milliseconds: 400), child: screen);
  }
}

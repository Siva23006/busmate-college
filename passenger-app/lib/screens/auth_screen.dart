import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../providers/session_provider.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';
import '../widgets/depth.dart';
import '../widgets/password_dialogs.dart';

enum _AuthMode { welcome, login, signup }

/// Welcome -> Log in / Sign up, all on one screen (no routes to clean up after login).
class AuthScreen extends StatefulWidget {
  const AuthScreen({super.key});
  @override
  State<AuthScreen> createState() => _AuthScreenState();
}

class _AuthScreenState extends State<AuthScreen> {
  _AuthMode _mode = _AuthMode.welcome;

  @override
  void initState() {
    super.initState();
    // Session expired: go straight to the login form with the message.
    if (context.read<SessionProvider>().message != null) _mode = _AuthMode.login;
  }

  void _go(_AuthMode m) {
    FocusScope.of(context).unfocus();
    setState(() => _mode = m);
  }

  @override
  Widget build(BuildContext context) {
    final Widget body = switch (_mode) {
      _AuthMode.welcome => _Welcome(key: const ValueKey('welcome'), onLogin: () => _go(_AuthMode.login), onSignup: () => _go(_AuthMode.signup)),
      _AuthMode.login => _LoginForm(key: const ValueKey('login'), onSignup: () => _go(_AuthMode.signup)),
      _AuthMode.signup => _SignupForm(key: const ValueKey('signup'), onLogin: () => _go(_AuthMode.login)),
    };
    return PopScope(
      canPop: _mode == _AuthMode.welcome,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _go(_AuthMode.welcome);
      },
      child: Scaffold(
        bottomNavigationBar: const SafeArea(
          top: false,
          child: Padding(padding: EdgeInsets.fromLTRB(16, 8, 16, 14), child: CreditFooter()),
        ),
        body: Stack(children: [
          // Abstract route lines across the top.
          const Positioned(left: 0, right: 0, top: 0, height: 260, child: RouteLines()),
          SafeArea(
            child: Stack(children: [
              Center(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(20, 24, 20, 24),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 440),
                    child: AnimatedSwitcher(
                      duration: const Duration(milliseconds: 320),
                      switchInCurve: Curves.easeOutCubic,
                      switchOutCurve: Curves.easeInCubic,
                      transitionBuilder: (child, anim) => FadeTransition(
                        opacity: anim,
                        child: SlideTransition(
                          position: Tween<Offset>(begin: const Offset(0, 0.03), end: Offset.zero).animate(anim),
                          child: child,
                        ),
                      ),
                      child: body,
                    ),
                  ),
                ),
              ),
              if (_mode != _AuthMode.welcome)
                Positioned(
                  left: 4,
                  top: 4,
                  child: IconButton(
                    tooltip: 'Back',
                    icon: const Icon(Icons.arrow_back_rounded),
                    onPressed: () => _go(_AuthMode.welcome),
                  ),
                ),
            ]),
          ),
        ]),
      ),
    );
  }
}

class _Welcome extends StatelessWidget {
  const _Welcome({super.key, required this.onLogin, required this.onSignup});
  final VoidCallback onLogin;
  final VoidCallback onSignup;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    Widget point(IconData icon, Color color, String title, String text) => Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: Row(children: [
            IconTile(icon: icon, color: color, size: 38),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: pal.text)),
                Text(text, style: TextStyle(fontSize: 12.5, color: pal.muted)),
              ]),
            ),
          ]),
        );

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const BusScene(
        height: 190,
        child: Text('BusMate', style: TextStyle(color: Colors.white, fontSize: 28, fontWeight: FontWeight.w900)),
      ),
      const SizedBox(height: 18),
      FadeSlideIn(
        index: 1,
        child: BmCard(
          radius: Ui.radiusLarge,
          padding: const EdgeInsets.fromLTRB(16, 18, 16, 6),
          child: Column(children: [
            point(Icons.search_rounded, BrandColors.amber, 'Find your bus', 'Type 200 or 201 and see where every bus is'),
            point(Icons.alarm_rounded, BrandColors.red, 'Never miss your stop', 'Your phone rings before your stop, even when locked'),
            point(Icons.verified_user_rounded, BrandColors.green, 'Travel safe', 'Share your trip with family, SOS in one hold'),
          ]),
        ),
      ),
      const SizedBox(height: 22),
      FadeSlideIn(
        index: 2,
        child: FilledButton(
          onPressed: onSignup,
          child: const Row(mainAxisSize: MainAxisSize.min, children: [
            Text('Create account'),
            SizedBox(width: 8),
            Icon(Icons.arrow_forward_rounded, size: 18),
          ]),
        ),
      ),
      const SizedBox(height: 10),
      FadeSlideIn(
        index: 3,
        child: OutlinedButton(onPressed: onLogin, child: const Text('I already have an account · Log in')),
      ),
    ]);
  }
}

/// Shared label / password field styling.
InputDecoration _dec(String label, IconData icon, {Widget? suffix}) =>
    InputDecoration(labelText: label, prefixIcon: Icon(icon, size: 20), suffixIcon: suffix);

Widget _busyChild(bool busy, String label) => AnimatedSwitcher(
      duration: const Duration(milliseconds: 200),
      child: busy
          ? const SizedBox(key: ValueKey('busy'), width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2.4))
          : Row(key: const ValueKey('idle'), mainAxisSize: MainAxisSize.min, children: [
              Text(label),
              const SizedBox(width: 8),
              const Icon(Icons.arrow_forward_rounded, size: 18),
            ]),
    );

class _LoginForm extends StatefulWidget {
  const _LoginForm({super.key, required this.onSignup});
  final VoidCallback onSignup;
  @override
  State<_LoginForm> createState() => _LoginFormState();
}

class _LoginFormState extends State<_LoginForm> {
  final _id = TextEditingController();
  final _password = TextEditingController();
  bool _busy = false;
  bool _hide = true;
  String? _error;

  @override
  void dispose() {
    _id.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_busy) return; // double tap
    if (_id.text.trim().isEmpty || _password.text.isEmpty) {
      setState(() => _error = 'Enter your mobile number (or email) and password.');
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await context.read<SessionProvider>().login(_id.text, _password.text);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final message = context.watch<SessionProvider>().message;
    final pal = Palette.of(context);
    final error = _error ?? message;
    final style = TextStyle(fontSize: 14.5, color: pal.text);

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const Center(child: BrandTile(size: 52)),
      const SizedBox(height: 14),
      Text('Welcome back', textAlign: TextAlign.center, style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: pal.text)),
      const SizedBox(height: 4),
      Text('Log in to track your bus live', textAlign: TextAlign.center, style: TextStyle(fontSize: 13, color: pal.muted)),
      const SizedBox(height: 22),
      BmCard(
        radius: Ui.radiusLarge,
        padding: const EdgeInsets.fromLTRB(18, 20, 18, 14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const SectionLabel('Log in', padding: EdgeInsets.fromLTRB(2, 0, 2, 14)),
          AnimatedSize(
            duration: const Duration(milliseconds: 220),
            curve: Curves.easeOut,
            child: error == null
                ? const SizedBox(width: double.infinity)
                : Padding(padding: const EdgeInsets.only(bottom: 14), child: ErrorBanner(error)),
          ),
          TextField(
            controller: _id,
            textInputAction: TextInputAction.next,
            keyboardType: TextInputType.emailAddress,
            autocorrect: false,
            style: style,
            decoration: _dec('Mobile number or email', Icons.person_outline_rounded),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _password,
            obscureText: _hide,
            style: style,
            onSubmitted: (_) => _submit(),
            decoration: _dec(
              'Password',
              Icons.lock_outline_rounded,
              suffix: IconButton(
                iconSize: 20,
                tooltip: _hide ? 'Show password' : 'Hide password',
                icon: Icon(_hide ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                onPressed: () => setState(() => _hide = !_hide),
              ),
            ),
          ),
          const SizedBox(height: 20),
          FilledButton(onPressed: _busy ? null : _submit, child: _busyChild(_busy, 'Log in')),
          const SizedBox(height: 4),
          TextButton(
            onPressed: () => showForgotPasswordDialog(context, context.read<SessionProvider>().api, initialId: _id.text.trim()),
            child: const Text('Forgot password?'),
          ),
        ]),
      ),
      const SizedBox(height: 14),
      Row(mainAxisAlignment: MainAxisAlignment.center, children: [
        Text('New to BusMate?', style: TextStyle(fontSize: 13, color: pal.muted)),
        TextButton(onPressed: widget.onSignup, child: const Text('Create account')),
      ]),
    ]);
  }
}

class _SignupForm extends StatefulWidget {
  const _SignupForm({super.key, required this.onLogin});
  final VoidCallback onLogin;
  @override
  State<_SignupForm> createState() => _SignupFormState();
}

class _SignupFormState extends State<_SignupForm> {
  final _name = TextEditingController();
  final _phone = TextEditingController();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _confirm = TextEditingController();
  bool _busy = false;
  bool _hide = true;
  String? _error;

  static final _emailRe = RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$');

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    _email.dispose();
    _password.dispose();
    _confirm.dispose();
    super.dispose();
  }

  String? _validate() {
    final digits = _phone.text.replaceAll(RegExp(r'\D'), '');
    if (_name.text.trim().length < 2) return 'Enter your name.';
    if (digits.length != 10) return 'Enter your 10-digit mobile number.';
    if (!_emailRe.hasMatch(_email.text.trim())) return 'Enter a valid email address.';
    if (_password.text.length < 8) return 'Password must be at least 8 characters.';
    if (_password.text != _confirm.text) return 'The two passwords do not match.';
    return null;
  }

  Future<void> _submit() async {
    if (_busy) return; // double tap
    final problem = _validate();
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await context.read<SessionProvider>().signup(
            name: _name.text,
            phone: _phone.text.replaceAll(RegExp(r'\D'), ''),
            email: _email.text,
            password: _password.text,
          );
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    final style = TextStyle(fontSize: 14.5, color: pal.text);
    final eye = IconButton(
      iconSize: 20,
      tooltip: _hide ? 'Show password' : 'Hide password',
      icon: Icon(_hide ? Icons.visibility_outlined : Icons.visibility_off_outlined),
      onPressed: () => setState(() => _hide = !_hide),
    );

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const Center(child: BrandTile(size: 52)),
      const SizedBox(height: 14),
      Text('Create your account', textAlign: TextAlign.center, style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: pal.text)),
      const SizedBox(height: 4),
      Text('Free for everyone who travels by government bus',
          textAlign: TextAlign.center, style: TextStyle(fontSize: 13, color: pal.muted)),
      const SizedBox(height: 22),
      BmCard(
        radius: Ui.radiusLarge,
        padding: const EdgeInsets.fromLTRB(18, 20, 18, 18),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const SectionLabel('Sign up', padding: EdgeInsets.fromLTRB(2, 0, 2, 14)),
          AnimatedSize(
            duration: const Duration(milliseconds: 220),
            curve: Curves.easeOut,
            child: _error == null
                ? const SizedBox(width: double.infinity)
                : Padding(padding: const EdgeInsets.only(bottom: 14), child: ErrorBanner(_error!)),
          ),
          TextField(
            controller: _name,
            textInputAction: TextInputAction.next,
            textCapitalization: TextCapitalization.words,
            style: style,
            decoration: _dec('Full name', Icons.badge_outlined),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _phone,
            textInputAction: TextInputAction.next,
            keyboardType: TextInputType.phone,
            maxLength: 10,
            style: style,
            decoration: _dec('Mobile number (10 digits)', Icons.phone_iphone_rounded).copyWith(counterText: ''),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _email,
            textInputAction: TextInputAction.next,
            keyboardType: TextInputType.emailAddress,
            autocorrect: false,
            style: style,
            decoration: _dec('Email', Icons.alternate_email_rounded),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _password,
            obscureText: _hide,
            textInputAction: TextInputAction.next,
            style: style,
            decoration: _dec('Password (min 8)', Icons.lock_outline_rounded, suffix: eye),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _confirm,
            obscureText: _hide,
            style: style,
            onSubmitted: (_) => _submit(),
            decoration: _dec('Confirm password', Icons.lock_outline_rounded),
          ),
          const SizedBox(height: 20),
          FilledButton(onPressed: _busy ? null : _submit, child: _busyChild(_busy, 'Create account')),
        ]),
      ),
      const SizedBox(height: 14),
      Row(mainAxisAlignment: MainAxisAlignment.center, children: [
        Text('Already have an account?', style: TextStyle(fontSize: 13, color: pal.muted)),
        TextButton(onPressed: widget.onLogin, child: const Text('Log in')),
      ]),
    ]);
  }
}

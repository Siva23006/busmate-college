import 'package:flutter/foundation.dart';

import '../core/api_client.dart';
import '../models/models.dart';
import '../services/push_service.dart';
import '../services/token_storage.dart';

enum SessionState { unknown, loggedOut, loggedIn }

/// Login state for the passenger. Shares one ApiClient with the rest of the app.
class SessionProvider extends ChangeNotifier {
  SessionProvider() {
    api = ApiClient(onUnauthorized: () => logout(expired: true));
  }

  static const String passengerRole = 'PASSENGER';

  late final ApiClient api;
  final _storage = TokenStorage();
  SessionState state = SessionState.unknown;
  AppUser? user;
  String? message; // e.g. "Your session has expired"

  String? get token => api.token;

  Future<void> restore() async {
    final token = await _storage.read();
    if (token == null) {
      state = SessionState.loggedOut;
      notifyListeners();
      return;
    }
    api.token = token;
    try {
      final res = await api.get('/auth/me');
      final u = AppUser.fromJson(res['user'] as Map<String, dynamic>);
      if (u.role != passengerRole) throw ApiException('Not a passenger account', status: 403);
      user = u;
      state = SessionState.loggedIn;
    } on ApiException catch (e) {
      if (e.code == 'NETWORK' || e.code == 'TIMEOUT') {
        // Offline at launch: keep the saved login so the passenger is not locked out.
        state = SessionState.loggedIn;
        message = 'Offline. Some information may be out of date.';
      } else {
        await _storage.clear();
        api.token = null;
        state = SessionState.loggedOut;
      }
    }
    notifyListeners();
  }

  /// identifier = 10-digit mobile number or email.
  Future<void> login(String identifier, String password) async {
    final res = await api.post('/auth/login', {'identifier': identifier.trim(), 'password': password});
    await _accept(res);
  }

  /// New passenger account (POST /auth/signup). Logs in straight away, like login.
  Future<void> signup({required String name, required String phone, required String email, required String password}) async {
    final res = await api.post('/auth/signup', {
      'name': name.trim(),
      'phone': phone.trim(),
      'email': email.trim(),
      'password': password,
    });
    await _accept(res);
  }

  Future<void> _accept(Map<String, dynamic> res) async {
    final u = AppUser.fromJson(res['user'] as Map<String, dynamic>);
    if (u.role != passengerRole) {
      throw ApiException('This app is for bus passengers. Crew should use the BusMate Crew app.');
    }
    api.token = res['token'] as String;
    await _storage.write(api.token!);
    user = u;
    message = null;
    state = SessionState.loggedIn;
    notifyListeners();
  }

  Future<void> logout({bool expired = false}) async {
    await PushService.unregister();
    await _storage.clear();
    api.token = null;
    user = null;
    message = expired ? 'Your session has expired. Please log in again.' : null;
    state = SessionState.loggedOut;
    notifyListeners();
  }
}

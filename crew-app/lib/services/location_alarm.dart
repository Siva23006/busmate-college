import 'dart:typed_data';

import 'package:flutter_local_notifications/flutter_local_notifications.dart';

/// Loud alarm on the crew phone when Location stays off during a duty.
/// Runs in the background tracking isolate, so it rings with the screen off too.
class LocationAlarm {
  /// First alarm after this long without Location, then again every [every].
  static const after = Duration(minutes: 5);
  static const every = Duration(minutes: 5);
  static const _id = 7105;

  final _plugin = FlutterLocalNotificationsPlugin();
  bool _ready = false;
  bool _shown = false;
  DateTime? _offSince;
  DateTime? _lastRing;

  /// Called every few seconds with the state of the Location switch. Returns the minutes off when it rings.
  Future<int?> tick(bool locationOn, {DateTime? at}) async {
    final now = at ?? DateTime.now();
    if (locationOn) {
      await clear();
      return null;
    }
    final since = _offSince ??= now;
    if (now.difference(since) < after) return null;
    if (_lastRing != null && now.difference(_lastRing!) < every) return null;
    _lastRing = now;
    final minutes = now.difference(since).inMinutes;
    await _ring(minutes);
    return minutes;
  }

  Future<void> _ring(int minutes) async {
    try {
      if (!_ready) {
        await _plugin.initialize(const InitializationSettings(android: AndroidInitializationSettings('@mipmap/ic_launcher')));
        _ready = true;
      }
      _shown = true;
      await _plugin.show(
        _id,
        'Location is OFF for $minutes min',
        'Passengers cannot see your bus. Turn Location on now.',
        NotificationDetails(
          android: AndroidNotificationDetails(
            'busmate_location_off',
            'Location off alarm',
            channelDescription: 'Rings when Location stays off during duty',
            importance: Importance.max,
            priority: Priority.max,
            category: AndroidNotificationCategory.alarm,
            audioAttributesUsage: AudioAttributesUsage.alarm,
            visibility: NotificationVisibility.public,
            vibrationPattern: Int64List.fromList([0, 700, 300, 700, 300, 1200]),
            autoCancel: false,
            ticker: 'Turn Location on',
          ),
        ),
      );
    } catch (_) {/* notifications blocked: the red banner in the app still shows */}
  }

  Future<void> clear() async {
    _offSince = null;
    _lastRing = null;
    if (!_shown) return;
    _shown = false;
    try {
      await _plugin.cancel(_id);
    } catch (_) {}
  }
}

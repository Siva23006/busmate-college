// Tickets waiting to be uploaded (POST /crew/tickets).
//
// Stored as one JSON string with FlutterForegroundTask.saveData, so both the screen (UI isolate)
// and the background TaskHandler can read and change it: tickets go out even with the screen off.
// Re-sending a ticket is safe: the server ignores a clientId it already has.
import 'dart:async';
import 'dart:convert';

import 'package:flutter_foreground_task/flutter_foreground_task.dart';

class TicketQueue {
  static const key = 'bm_ticket_queue';

  /// Most tickets per request (server limit 500).
  static const maxPerRequest = 500;

  /// Serialises changes made from this isolate (load -> change -> save).
  static Future<void> _tail = Future<void>.value();

  static Future<T> _serial<T>(Future<T> Function() fn) {
    final result = _tail.then((_) => fn());
    _tail = result.then<void>((_) {}, onError: (Object _, StackTrace __) {});
    return result;
  }

  /// Every queued ticket (oldest first). Each item has the wire fields plus `tripId`,
  /// `fromName` and `toName` (for showing it on the screen).
  static Future<List<Map<String, dynamic>>> load() async {
    try {
      final raw = await FlutterForegroundTask.getData<String>(key: key);
      if (raw == null || raw.isEmpty) return <Map<String, dynamic>>[];
      final decoded = jsonDecode(raw);
      if (decoded is List) {
        return decoded.whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
      }
    } catch (_) {/* unreadable: treat as empty */}
    return <Map<String, dynamic>>[];
  }

  static Future<void> _save(List<Map<String, dynamic>> items) async {
    if (items.isEmpty) {
      await FlutterForegroundTask.removeData(key: key);
    } else {
      await FlutterForegroundTask.saveData(key: key, value: jsonEncode(items));
    }
  }

  /// Adds tickets that are not queued yet (by clientId).
  static Future<void> addAll(List<Map<String, dynamic>> tickets) => _serial(() async {
        final q = await load();
        final have = {for (final t in q) t['clientId']};
        for (final t in tickets) {
          if (!have.contains(t['clientId'])) q.add(t);
        }
        await _save(q);
      });

  /// Removes tickets the server has stored (or rejected). Returns how many are left.
  static Future<int> remove(Set<String> clientIds) => _serial(() async {
        final q = await load();
        q.removeWhere((t) => clientIds.contains(t['clientId']));
        await _save(q);
        return q.length;
      });

  /// Queued tickets grouped by trip.
  static Map<int, List<Map<String, dynamic>>> byTrip(Iterable<Map<String, dynamic>> items) {
    final out = <int, List<Map<String, dynamic>>>{};
    for (final t in items) {
      final tripId = t['tripId'];
      if (tripId is! num) continue;
      out.putIfAbsent(tripId.toInt(), () => <Map<String, dynamic>>[]).add(t);
    }
    return out;
  }

  /// The ticket as POST /crew/tickets expects it (no local-only fields).
  static Map<String, dynamic> wire(Map<String, dynamic> t) => {
        'clientId': t['clientId'],
        if (t['fromStopId'] != null) 'fromStopId': t['fromStopId'],
        if (t['toStopId'] != null) 'toStopId': t['toStopId'],
        'passengers': t['passengers'] ?? 1,
        'type': t['type'] ?? 'REGULAR',
        if (t['fare'] != null) 'fare': t['fare'],
        if (t['issuedAt'] != null) 'issuedAt': t['issuedAt'],
        if (t['latitude'] != null) 'latitude': t['latitude'],
        if (t['longitude'] != null) 'longitude': t['longitude'],
        if (t['accuracy'] != null) 'accuracy': t['accuracy'],
      };
}

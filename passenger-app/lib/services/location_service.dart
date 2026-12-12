import 'package:geolocator/geolocator.dart';

/// Best-effort phone location (stop search "near me", SOS, on-board backup location).
/// Never throws: returns null when location is off, not allowed or too slow.
class LocationService {
  /// Is location allowed (asks the passenger once when [ask] is true)?
  static Future<bool> ensurePermission({bool ask = true}) async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) return false;
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied && ask) permission = await Geolocator.requestPermission();
      return permission == LocationPermission.always || permission == LocationPermission.whileInUse;
    } catch (_) {
      return false;
    }
  }

  static Future<Position?> current({bool ask = true}) async {
    if (!await ensurePermission(ask: ask)) return null;
    // Fast path: a recent, accurate fix the phone already has (no waiting for the GPS).
    try {
      final last = await Geolocator.getLastKnownPosition();
      if (last != null && last.accuracy <= 50 && DateTime.now().difference(last.timestamp) < const Duration(minutes: 2)) return last;
    } catch (_) {}
    try {
      return await Geolocator.getCurrentPosition(
        locationSettings: LocationSettings(accuracy: LocationAccuracy.high, timeLimit: const Duration(seconds: 10)),
      );
    } catch (_) {
      try {
        return await Geolocator.getLastKnownPosition();
      } catch (_) {
        return null;
      }
    }
  }

  /// Body for POST /passenger/location (values the server accepts; bad sensor values are left out).
  static Map<String, dynamic> toPayload(Position p) {
    final speed = p.speed;
    final heading = p.heading;
    final accuracy = p.accuracy;
    return {
      'latitude': p.latitude,
      'longitude': p.longitude,
      'accuracy': (accuracy >= 0 && accuracy <= 100000) ? accuracy : null,
      'speed': (speed >= 0 && speed <= 100) ? speed : null,
      'heading': (heading >= 0 && heading <= 360) ? heading : null,
      'timestamp': DateTime.now().millisecondsSinceEpoch,
    };
  }
}

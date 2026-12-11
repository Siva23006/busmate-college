String two(int n) => n.toString().padLeft(2, '0');

String clockTime(DateTime? t) {
  if (t == null) return '-';
  final h = t.hour % 12 == 0 ? 12 : t.hour % 12;
  return '$h:${two(t.minute)} ${t.hour < 12 ? 'AM' : 'PM'}';
}

String etaText(int? seconds) {
  if (seconds == null) return '-';
  final m = (seconds / 60).round();
  if (m < 1) return '< 1 min';
  if (m < 60) return '$m min';
  return '${m ~/ 60} h ${m % 60} min';
}

String distanceText(num? meters) {
  if (meters == null) return '-';
  return meters < 1000 ? '${meters.round()} m' : '${(meters / 1000).toStringAsFixed(1)} km';
}

String agoText(DateTime? t) {
  if (t == null) return 'never';
  final s = DateTime.now().difference(t).inSeconds;
  if (s < 5) return 'just now';
  if (s < 60) return '${s}s ago';
  if (s < 3600) return '${(s / 60).floor()} min ago';
  return clockTime(t);
}

String greeting() {
  final h = DateTime.now().hour;
  return h < 12 ? 'Good morning' : (h < 17 ? 'Good afternoon' : 'Good evening');
}

/// "07:30" -> "7:30 AM".
String clock12(String? hhmm) {
  if (hhmm == null) return '-';
  final parts = hhmm.split(':');
  final h = int.tryParse(parts[0]);
  if (h == null || parts.length < 2) return hhmm;
  final h12 = h % 12 == 0 ? 12 : h % 12;
  return '$h12:${parts[1]} ${h < 12 ? 'AM' : 'PM'}';
}

/// "arrives in 6 min" style countdown text.
String arrivesText(int? seconds) {
  if (seconds == null) return 'Time not known yet';
  if (seconds < 60) return 'arriving now';
  return 'arrives in ${etaText(seconds)}';
}

/// "4 min ago" from a number of seconds.
String secondsAgoText(int? seconds) {
  if (seconds == null) return 'not yet';
  if (seconds < 10) return 'just now';
  if (seconds < 60) return '${seconds}s ago';
  if (seconds < 3600) return '${seconds ~/ 60} min ago';
  final h = seconds ~/ 3600;
  return '$h h ${(seconds % 3600) ~/ 60} min ago';
}

const List<String> monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/// "11 Dec 2026".
String dateText(DateTime? d) => d == null ? '-' : '${d.day} ${monthNames[d.month - 1]} ${d.year}';

/// "2026-12-11" (API date).
String ymd(DateTime d) => '${d.year}-${two(d.month)}-${two(d.day)}';

/// "2026-12-11" -> "11 Dec 2026".
String ymdText(String? s) {
  if (s == null || s.isEmpty) return '-';
  final d = DateTime.tryParse(s.length >= 10 ? s.substring(0, 10) : s);
  return d == null ? s : dateText(d);
}

/// CREW | POS | PASSENGER -> words.
String sourceText(String? source) => switch (source) {
      'POS' => 'Ticket machine',
      'PASSENGER' => 'Passenger phone',
      'CREW' => 'Crew phone',
      _ => 'Bus GPS',
    };

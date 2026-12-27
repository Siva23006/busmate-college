/// GET /crew/today: the trips planned for this crew member's bus today.
class TodayPlan {
  const TodayPlan({this.busId, this.busNumber, this.routeNumber, this.assigned = false, this.trips = const [], this.tomorrow, this.tripsDone = 0, this.km = 0, this.minutes = 0});
  final int? busId;
  final String? busNumber;
  final String? routeNumber;

  /// The depot gave this bus to the crew member (false = the last bus they worked on).
  final bool assigned;
  final List<TodayTrip> trips;
  final TodayTrip? tomorrow;
  final int tripsDone;
  final double km;
  final int minutes;

  TodayTrip? get next {
    for (final t in trips) {
      if (t.status == 'NEXT') return t;
    }
    return null;
  }

  static TodayPlan fromJson(Map<String, dynamic> j) {
    final bus = j['bus'];
    final s = j['summary'];
    return TodayPlan(
      busId: bus is Map ? (bus['id'] as num?)?.toInt() : null,
      busNumber: bus is Map ? bus['busNumber'] as String? : null,
      routeNumber: bus is Map ? bus['routeNumber'] as String? : null,
      assigned: j['assigned'] == true,
      trips: ((j['trips'] as List?) ?? const []).whereType<Map<String, dynamic>>().map(TodayTrip.fromJson).toList(),
      tomorrow: j['tomorrow'] is Map<String, dynamic> ? TodayTrip.fromJson(j['tomorrow'] as Map<String, dynamic>) : null,
      tripsDone: s is Map ? (s['tripsDone'] as num?)?.toInt() ?? 0 : 0,
      km: s is Map ? (s['km'] as num?)?.toDouble() ?? 0 : 0,
      minutes: s is Map ? (s['minutes'] as num?)?.toInt() ?? 0 : 0,
    );
  }
}

class TodayTrip {
  const TodayTrip({required this.status, required this.direction, required this.departure, required this.arrival, required this.minutes, this.routeId, this.routeNumber, this.from, this.to});

  /// DONE | RUNNING | NEXT | LATER | MISSED
  final String status;
  final String direction;
  final DateTime departure;
  final DateTime arrival;
  final int minutes;
  final int? routeId;
  final String? routeNumber;
  final String? from;
  final String? to;

  static TodayTrip fromJson(Map<String, dynamic> j) => TodayTrip(
        status: j['status'] as String? ?? 'LATER',
        direction: j['direction'] as String? ?? 'UP',
        departure: DateTime.parse(j['departure'] as String).toLocal(),
        arrival: DateTime.parse(j['arrival'] as String).toLocal(),
        minutes: (j['minutes'] as num?)?.toInt() ?? 0,
        routeId: (j['routeId'] as num?)?.toInt(),
        routeNumber: j['routeNumber'] as String?,
        from: j['from'] as String?,
        to: j['to'] as String?,
      );
}

import 'models.dart';

/// A route in the "All routes & timings" list.
class RouteSummary {
  RouteSummary({required this.id, this.number, required this.name, required this.operator, this.first, this.last,
      this.stops = 0, this.minutes = 0, this.upCount = 0, this.downCount = 0});
  final int id;
  final String? number;
  final String name;
  final String operator;
  final String? first;
  final String? last;
  final int stops;
  final int minutes;
  final int upCount;
  final int downCount;

  factory RouteSummary.fromJson(Map<String, dynamic> j) {
    final d = asMap(j['departures']) ?? const {};
    return RouteSummary(
      id: asInt(j['id']) ?? 0,
      number: asString(j['number']),
      name: (j['name'] ?? '').toString(),
      operator: (j['operator'] ?? 'TNSTC').toString(),
      first: asString(j['first']),
      last: asString(j['last']),
      stops: asInt(j['stops']) ?? 0,
      minutes: asInt(j['minutes']) ?? 0,
      upCount: asInt(d['UP']) ?? 0,
      downCount: asInt(d['DOWN']) ?? 0,
    );
  }
}

class TimetableStop {
  TimetableStop({required this.id, required this.name, this.minutes});
  final int id;
  final String name;

  /// Minutes after the departure from the first stop (in this direction).
  final int? minutes;
}

/// Live status of a running departure.
class DepartureLive {
  DepartureLive({required this.busId, this.nextStopId, this.nextStop, this.passed = const {}, this.expected = const {},
      this.lateMinutes, this.estimated = false, this.crowdPercent, this.crowdText});
  final int busId;
  final int? nextStopId;
  final String? nextStop;
  final Set<int> passed;
  final Map<int, DateTime> expected;
  final int? lateMinutes;
  final bool estimated;
  final int? crowdPercent;
  final String? crowdText;

  factory DepartureLive.fromJson(Map<String, dynamic> j) {
    final exp = <int, DateTime>{};
    (asMap(j['expected']) ?? const {}).forEach((k, v) {
      final id = int.tryParse(k);
      final t = asDate(v);
      if (id != null && t != null) exp[id] = t;
    });
    final crowd = asMap(j['crowd']);
    return DepartureLive(
      busId: asInt(j['busId']) ?? 0,
      nextStopId: asInt(j['nextStopId']),
      nextStop: asString(j['nextStop']),
      passed: ((j['passedStopIds'] as List?) ?? const []).map((e) => asInt(e) ?? -1).toSet(),
      expected: exp,
      lateMinutes: asInt(j['lateMinutes']),
      estimated: j['estimated'] == true,
      crowdPercent: crowd == null ? null : asInt(crowd['percent']),
      crowdText: crowd == null ? null : asString(crowd['levelText']),
    );
  }
}

/// One departure of the day. [status]: SCHEDULED · RUNNING · ARRIVED · NO_LIVE · DONE.
class TimetableDeparture {
  TimetableDeparture({required this.scheduleId, required this.departure, required this.arrival, required this.status,
      this.busNumber, this.busClass, this.live});
  final int scheduleId;
  final DateTime departure;
  final DateTime arrival;
  final String status;
  final String? busNumber;
  final BusClass? busClass;
  final DepartureLive? live;

  /// Planned time at a stop.
  DateTime at(TimetableStop s) => departure.add(Duration(minutes: s.minutes ?? 0));

  factory TimetableDeparture.fromJson(Map<String, dynamic> j) => TimetableDeparture(
        scheduleId: asInt(j['scheduleId']) ?? 0,
        departure: asDate(j['departure']) ?? DateTime.now(),
        arrival: asDate(j['arrival']) ?? DateTime.now(),
        status: (j['status'] ?? 'SCHEDULED').toString(),
        busNumber: asString(j['busNumber']),
        busClass: BusClass.fromJson(j['busClass']),
        live: asMap(j['live']) == null ? null : DepartureLive.fromJson(asMap(j['live'])!),
      );
}

class Timetable {
  Timetable({required this.routeId, this.routeNumber, required this.routeName, required this.direction, this.from, this.to,
      required this.stops, required this.departures});
  final int routeId;
  final String? routeNumber;
  final String routeName;
  final String direction;
  final String? from;
  final String? to;
  final List<TimetableStop> stops;
  final List<TimetableDeparture> departures;

  factory Timetable.fromJson(Map<String, dynamic> j) {
    final r = asMap(j['route']) ?? const {};
    return Timetable(
      routeId: asInt(r['id']) ?? 0,
      routeNumber: asString(r['number']),
      routeName: (r['name'] ?? '').toString(),
      direction: (j['direction'] ?? 'UP').toString(),
      from: asString(j['from']),
      to: asString(j['to']),
      stops: ((j['stops'] as List?) ?? const [])
          .whereType<Map>()
          .map((s) => TimetableStop(id: asInt(s['id']) ?? 0, name: (s['name'] ?? '').toString(), minutes: asInt(s['minutes'])))
          .toList(),
      departures: ((j['departures'] as List?) ?? const [])
          .whereType<Map>()
          .map((d) => TimetableDeparture.fromJson(Map<String, dynamic>.from(d)))
          .toList(),
    );
  }
}

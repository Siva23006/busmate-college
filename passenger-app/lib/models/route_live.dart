import 'models.dart';

/// Everything about one bus number ("200"), both ways: GET /passenger/route-live.
class RouteLive {
  RouteLive({required this.id, required this.number, required this.name, this.start, this.destination, this.stops = const [],
      this.running = const [], this.upcoming = const []});
  final int id;
  final String number;
  final String name;
  final String? start;
  final String? destination;
  final List<StopInfo> stops;
  final List<RunningBus> running;
  final List<UpcomingBus> upcoming;

  static List<Map<String, dynamic>> _maps(Object? v) =>
      v is List ? v.whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList() : const [];

  factory RouteLive.fromJson(Map<String, dynamic> j) {
    final stops = _maps(j['stops']);
    return RouteLive(
      id: asInt(j['id']) ?? 0,
      number: (j['number'] ?? '').toString(),
      name: (j['name'] ?? '').toString(),
      start: asString(j['start']),
      destination: asString(j['destination']),
      stops: [for (var i = 0; i < stops.length; i++) StopInfo.fromJson({...stops[i], 'order': i + 1})],
      running: _maps(j['running']).map(RunningBus.fromJson).toList(),
      upcoming: _maps(j['upcoming']).map(UpcomingBus.fromJson).toList(),
    );
  }
}

/// Answer for a typed number: routes with that number, or similar numbers.
class RouteLiveResult {
  RouteLiveResult({required this.routes, required this.suggestions});
  final List<RouteLive> routes;
  final List<String> suggestions;

  factory RouteLiveResult.fromJson(Map<String, dynamic> j) => RouteLiveResult(
        routes: RouteLive._maps(j['routes']).map(RouteLive.fromJson).toList(),
        suggestions: RouteLive._maps(j['suggestions']).map((s) => (s['number'] ?? '').toString()).where((s) => s.isNotEmpty).toSet().toList(),
      );
}

/// A bus that has started.
class RunningBus {
  RunningBus({required this.bus, this.towards, this.etaSeconds, this.meters, this.passedStop = false});
  final LiveBus bus;
  final String? towards;

  /// Time to the passenger's stop (null: no stop chosen, or no position yet).
  final int? etaSeconds;
  final int? meters;

  /// It has already crossed the passenger's stop.
  final bool passedStop;

  factory RunningBus.fromJson(Map<String, dynamic> j) {
    final eta = asMap(j['etaToStop']);
    return RunningBus(
      bus: LiveBus.fromJson(j),
      towards: asString(j['towards']),
      etaSeconds: asInt(eta?['seconds']),
      meters: asInt(eta?['meters']),
      passedStop: j['passedStop'] == true,
    );
  }
}

/// A timetable departure that has not started yet.
class UpcomingBus {
  UpcomingBus({required this.direction, this.departure, this.atStop, this.from, this.towards, this.busClass, this.late = false});
  final String direction;
  final DateTime? departure;
  final DateTime? atStop;
  final String? from;
  final String? towards;
  final BusClass? busClass;

  /// Its departure time has passed but no crew has started it.
  final bool late;

  factory UpcomingBus.fromJson(Map<String, dynamic> j) => UpcomingBus(
        direction: (j['direction'] ?? dirUp).toString(),
        departure: asDate(j['departure']),
        atStop: asDate(j['atStop']),
        from: asString(j['from']),
        towards: asString(j['towards']),
        busClass: BusClass.fromJson(j['busClass']),
        late: j['late'] == true,
      );
}

/// "Tell me when any 200 bus is near Gummidipoondi."
class StopAlarm {
  StopAlarm({required this.id, required this.routeId, required this.stopId, required this.stopName, this.routeNumber, this.towards,
      required this.direction, this.minutes = 10, this.everyBus = false});
  final int id;
  final int routeId;
  final int stopId;
  final String stopName;
  final String? routeNumber;
  final String? towards;
  final String direction;
  final int minutes;
  final bool everyBus;

  factory StopAlarm.fromJson(Map<String, dynamic> j) => StopAlarm(
        id: asInt(j['id']) ?? 0,
        routeId: asInt(j['routeId']) ?? 0,
        stopId: asInt(j['stopId']) ?? 0,
        stopName: (j['stopName'] ?? '').toString(),
        routeNumber: asString(j['routeNumber']),
        towards: asString(j['towards']),
        direction: (j['direction'] ?? dirUp).toString(),
        minutes: asInt(j['alertMinutes']) ?? 10,
        everyBus: j['everyBus'] == true,
      );
}

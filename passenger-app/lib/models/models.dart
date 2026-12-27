// Plain data classes parsed from the BusMate API / Socket.IO events.
// Field names follow the real server responses (see API-GOV.md).

int? asInt(dynamic v) => v == null ? null : (v is num ? v.toInt() : int.tryParse(v.toString()));
double? asDouble(dynamic v) => v == null ? null : (v is num ? v.toDouble() : double.tryParse(v.toString()));
DateTime? asDate(dynamic v) => v == null ? null : DateTime.tryParse(v.toString())?.toLocal();
Map<String, dynamic>? asMap(dynamic v) => v is Map ? Map<String, dynamic>.from(v) : null;
String? asString(dynamic v) => v?.toString();

/// Trip direction. A route's stops are stored in UP order (start terminus -> end terminus);
/// a DOWN trip visits them in reverse.
const String dirUp = 'UP';
const String dirDown = 'DOWN';

class AppUser {
  AppUser({required this.id, required this.name, required this.role, this.email, this.phone, this.notificationsEnabled = true, this.alertMinutes});
  final int id;
  final String name;
  final String role;
  final String? email;
  final String? phone;
  final bool notificationsEnabled;
  final int? alertMinutes;

  factory AppUser.fromJson(Map<String, dynamic> j) => AppUser(
        id: asInt(j['id']) ?? 0,
        name: j['name'] as String? ?? '',
        role: j['role'] as String? ?? '',
        email: asString(j['email']),
        phone: asString(j['phone']),
        notificationsEnabled: j['notificationsEnabled'] != false,
        alertMinutes: asInt(j['alertMinutes']),
      );
}

class StopInfo {
  StopInfo({required this.id, required this.name, required this.order, required this.latitude, required this.longitude, this.radius = 150});
  final int id;
  final String name;
  final int order;
  final double latitude;
  final double longitude;
  final int radius;

  /// Accepts both the admin row shape (stop_name, stop_order) and the public share shape (name, order).
  factory StopInfo.fromJson(Map<String, dynamic> j) => StopInfo(
        id: asInt(j['id']) ?? 0,
        name: (j['stop_name'] ?? j['name'] ?? '').toString(),
        order: asInt(j['stop_order'] ?? j['order']) ?? 0,
        latitude: asDouble(j['latitude']) ?? 0,
        longitude: asDouble(j['longitude']) ?? 0,
        radius: asInt(j['geofence_radius']) ?? 150,
      );

  StopInfo withOrder(int order) => StopInfo(id: id, name: name, order: order, latitude: latitude, longitude: longitude, radius: radius);
}

class RouteInfo {
  RouteInfo({required this.id, required this.name, this.number, this.type, this.start, this.destination, this.stops = const [], this.path});
  final int id;
  final String name;
  final String? number;
  final String? type;
  final String? start;
  final String? destination;
  final List<StopInfo> stops; // stored UP order
  final List<List<double>>? path; // [[lat,lng], ...] road line in UP order

  /// Stops in the order the bus visits them, numbered from 1 along that direction.
  List<StopInfo> stopsFor(String? direction) {
    if (direction != dirDown) return stops;
    final reversed = stops.reversed.toList();
    return [for (var i = 0; i < reversed.length; i++) reversed[i].withOrder(i + 1)];
  }

  String fromFor(String? direction) => direction == dirDown
      ? (destination ?? (stops.isNotEmpty ? stops.last.name : ''))
      : (start ?? (stops.isNotEmpty ? stops.first.name : ''));
  String toFor(String? direction) => direction == dirDown
      ? (start ?? (stops.isNotEmpty ? stops.first.name : ''))
      : (destination ?? (stops.isNotEmpty ? stops.last.name : ''));

  factory RouteInfo.fromJson(Map<String, dynamic> j) {
    final stops = ((j['stops'] as List?) ?? const [])
        .whereType<Map>()
        .map((s) => StopInfo.fromJson(Map<String, dynamic>.from(s)))
        .toList()
      ..sort((a, b) => a.order.compareTo(b.order));
    final rawPath = j['path'];
    return RouteInfo(
      id: asInt(j['id']) ?? 0,
      name: (j['route_name'] ?? j['name'] ?? '').toString(),
      number: asString(j['route_number'] ?? j['number']),
      type: asString(j['route_type'] ?? j['type']),
      start: asString(j['start_location'] ?? j['start']),
      destination: asString(j['destination']),
      stops: stops,
      path: rawPath is List
          ? rawPath
              .whereType<List>()
              .where((p) => p.length >= 2)
              .map((p) => [(asDouble(p[0]) ?? 0), (asDouble(p[1]) ?? 0)])
              .toList()
          : null,
    );
  }
}

/// Passenger count on the bus: EMPTY | LOW | MEDIUM | HIGH | FULL.
class Crowd {
  Crowd({required this.level, this.levelText, this.onboard, this.seats, this.capacity, this.percent});
  final String level;

  /// How full the bus is (crew report: 10, 30, 50, 70, 80, 100 %). null = not reported.
  final int? percent;
  final String? levelText;
  final int? onboard;
  final int? seats;
  final int? capacity;

  static Crowd? fromJson(dynamic v) {
    final j = asMap(v);
    if (j == null || j['level'] == null) return null;
    return Crowd(
      level: j['level'].toString(),
      levelText: asString(j['levelText']),
      onboard: asInt(j['onboard']),
      seats: asInt(j['seats']),
      capacity: asInt(j['capacity']),
      percent: asInt(j['percent']),
    );
  }
}

/// What kind of bus runs: Ordinary / Express / Deluxe / Ultra Deluxe / Sleeper, AC or Non-AC.
class BusClass {
  BusClass({required this.serviceClass, required this.isAc, required this.label});
  final String serviceClass;
  final bool isAc;

  /// e.g. "AC Sleeper", "Non-AC Ultra Deluxe", "Ordinary".
  final String label;

  static BusClass? fromJson(dynamic v) {
    final j = asMap(v);
    if (j == null) return null;
    return BusClass(
      serviceClass: (j['serviceClass'] ?? 'ORDINARY').toString(),
      isAc: j['isAc'] == true,
      label: (j['label'] ?? 'Ordinary').toString(),
    );
  }
}

/// One bus stop / bus stand near the passenger, with the buses coming there.
class NearbyStop {
  NearbyStop({required this.name, required this.latitude, required this.longitude, required this.distanceMeters,
      required this.walkMinutes, this.routes = const [], this.buses = const [], this.nextDepartures = const []});
  final String name;
  final double latitude;
  final double longitude;
  final int distanceMeters;
  final int walkMinutes;
  final List<String> routes;
  final List<NearbyBus> buses;
  final List<NearbyDeparture> nextDepartures;

  factory NearbyStop.fromJson(Map<String, dynamic> j) => NearbyStop(
        name: (j['name'] ?? '').toString(),
        latitude: asDouble(j['latitude']) ?? 0,
        longitude: asDouble(j['longitude']) ?? 0,
        distanceMeters: asInt(j['distanceMeters']) ?? 0,
        walkMinutes: asInt(j['walkMinutes']) ?? 1,
        routes: ((j['routes'] as List?) ?? const []).map((e) => e.toString()).toList(),
        buses: ((j['buses'] as List?) ?? const []).whereType<Map>().map((b) => NearbyBus.fromJson(Map<String, dynamic>.from(b))).toList(),
        nextDepartures: ((j['nextDepartures'] as List?) ?? const [])
            .whereType<Map>()
            .map((d) => NearbyDeparture.fromJson(Map<String, dynamic>.from(d)))
            .toList(),
      );
}

/// A running bus coming to a nearby stop.
class NearbyBus {
  NearbyBus({required this.bus, required this.stopId, this.towards, this.etaSeconds, this.meters});
  final LiveBus bus;
  final int stopId;
  final String? towards;
  final int? etaSeconds;
  final int? meters;

  factory NearbyBus.fromJson(Map<String, dynamic> j) {
    final eta = asMap(j['etaToStop']);
    return NearbyBus(
      bus: LiveBus.fromJson(j),
      stopId: asInt(j['stopId']) ?? 0,
      towards: asString(j['towards']),
      etaSeconds: eta == null ? null : asInt(eta['seconds']),
      meters: eta == null ? null : asInt(eta['meters']),
    );
  }
}

/// A timetable departure that will reach a nearby stop soon.
class NearbyDeparture {
  NearbyDeparture({this.routeNumber, this.routeName, this.direction, this.towards, this.atStop, this.busClass});
  final BusClass? busClass;
  final String? routeNumber;
  final String? routeName;
  final String? direction;
  final String? towards;
  final DateTime? atStop;

  factory NearbyDeparture.fromJson(Map<String, dynamic> j) => NearbyDeparture(
        routeNumber: asString(j['routeNumber']),
        routeName: asString(j['routeName']),
        direction: asString(j['direction']),
        towards: asString(j['towards']),
        atStop: asDate(j['atStop']),
        busClass: BusClass.fromJson(j['busClass']),
      );
}

class EtaStop {
  EtaStop({required this.stopId, required this.name, required this.order, required this.passed, this.remainingMeters, this.etaSeconds, this.expectedAt});
  final int stopId;
  final String name;
  final int order;
  final bool passed;
  final int? remainingMeters;
  final int? etaSeconds;
  final DateTime? expectedAt;

  factory EtaStop.fromJson(Map<String, dynamic> j) => EtaStop(
        stopId: asInt(j['stopId']) ?? 0,
        name: j['stopName'] as String? ?? '',
        order: asInt(j['stopOrder']) ?? 0,
        passed: j['passed'] == true,
        remainingMeters: asInt(j['remainingMeters']),
        etaSeconds: asInt(j['etaSeconds']),
        expectedAt: asDate(j['expectedAt']),
      );
}

class Eta {
  Eta({required this.stops, this.nextStop, this.destination, this.computedAt, this.direction, this.estimated = false, this.staleSeconds, this.unreliable = false});
  final List<EtaStop> stops; // in the order the bus visits them
  final String? direction;
  final EtaStop? nextStop;
  final EtaStop? destination;
  final DateTime? computedAt;

  /// True when the bus is in a low network area and the times are worked out from its last position.
  final bool estimated;
  final int? staleSeconds;
  final bool unreliable;

  EtaStop? forStop(int? stopId) {
    if (stopId == null) return null;
    for (final s in stops) {
      if (s.stopId == stopId) return s;
    }
    return null;
  }

  static Eta? fromJson(dynamic v) {
    final j = asMap(v);
    if (j == null) return null;
    return Eta(
      stops: ((j['stops'] as List?) ?? const []).whereType<Map>().map((s) => EtaStop.fromJson(Map<String, dynamic>.from(s))).toList(),
      nextStop: asMap(j['nextStop']) == null ? null : EtaStop.fromJson(asMap(j['nextStop'])!),
      destination: asMap(j['destination']) == null ? null : EtaStop.fromJson(asMap(j['destination'])!),
      computedAt: asDate(j['computedAt']),
      direction: asString(j['direction']),
      estimated: j['estimated'] == true,
      staleSeconds: asInt(j['staleSeconds']),
      unreliable: j['unreliable'] == true,
    );
  }
}

/// ETA of a live bus to the passenger's From stop (search results).
class EtaToFrom {
  EtaToFrom({this.seconds, this.meters, this.expectedAt});
  final int? seconds;
  final int? meters;
  final DateTime? expectedAt;

  static EtaToFrom? fromJson(dynamic v) {
    final j = asMap(v);
    if (j == null) return null;
    return EtaToFrom(seconds: asInt(j['seconds']), meters: asInt(j['meters']), expectedAt: asDate(j['expectedAt']));
  }
}

class LiveLocation {
  LiveLocation({required this.busId, required this.latitude, required this.longitude, required this.timestamp,
      this.tripId, this.speedKmh, this.heading, this.source, this.isSimulation = false, this.atStopId, this.direction});
  final int busId;
  final int? tripId;
  final double latitude;
  final double longitude;
  final double? speedKmh;
  final double? heading;
  final DateTime timestamp;

  /// CREW (crew phone) | POS (ticket machine) | PASSENGER (backup phone).
  final String? source;
  final bool isSimulation;
  final int? atStopId;
  final String? direction;

  /// liveBus.position {latitude, longitude, heading, speedKmh, at, source}.
  static LiveLocation? fromPosition(dynamic v, {required int busId, int? tripId, bool isSimulation = false, String? direction}) {
    final j = asMap(v);
    if (j == null) return null;
    final lat = asDouble(j['latitude']);
    final lng = asDouble(j['longitude']);
    if (lat == null || lng == null) return null;
    return LiveLocation(
      busId: busId,
      tripId: tripId,
      latitude: lat,
      longitude: lng,
      heading: asDouble(j['heading']),
      speedKmh: asDouble(j['speedKmh']),
      timestamp: asDate(j['at']) ?? DateTime.now(),
      source: asString(j['source']),
      isSimulation: isSimulation,
      direction: direction,
    );
  }

  /// From the "bus:location" socket event.
  factory LiveLocation.fromEvent(Map<String, dynamic> j) {
    final kmh = asDouble(j['speedKmh']);
    final ms = asDouble(j['speed']);
    return LiveLocation(
      busId: asInt(j['busId']) ?? 0,
      tripId: asInt(j['tripId']),
      latitude: asDouble(j['latitude']) ?? 0,
      longitude: asDouble(j['longitude']) ?? 0,
      speedKmh: kmh ?? (ms == null ? null : ms * 3.6),
      heading: asDouble(j['heading']),
      timestamp: asDate(j['timestamp']) ?? DateTime.now(),
      source: asString(j['source']),
      isSimulation: j['isSimulation'] == true,
      atStopId: asInt(j['atStopId']),
      direction: asString(j['direction']),
    );
  }

  /// From a live_locations DB row (bus:subscribe ack). speed is m/s there.
  factory LiveLocation.fromRow(Map<String, dynamic> j) {
    final ms = asDouble(j['speed']);
    return LiveLocation(
      busId: asInt(j['bus_id']) ?? 0,
      tripId: asInt(j['trip_id']),
      latitude: asDouble(j['latitude']) ?? 0,
      longitude: asDouble(j['longitude']) ?? 0,
      speedKmh: ms == null ? null : ms * 3.6,
      heading: asDouble(j['heading']),
      timestamp: asDate(j['timestamp']) ?? DateTime.now(),
      source: asString(j['source']),
      isSimulation: j['is_simulation'] == true,
      direction: asString(j['direction']),
    );
  }
}

/// A message the crew sent to everyone on the bus (traffic, breakdown, late...).
class DriverMessage {
  DriverMessage({required this.kind, required this.text, this.minutes, required this.at});
  final String kind; // TRAFFIC, BREAKDOWN, LATE, OTHER
  final String text;
  final int? minutes;
  final DateTime at;

  static DriverMessage? fromJson(dynamic v) {
    final j = asMap(v);
    if (j == null) return null;
    final text = (j['text'] ?? j['message'] ?? '').toString();
    if (text.isEmpty) return null;
    return DriverMessage(
      kind: (j['kind'] as String?) ?? 'OTHER',
      text: text,
      minutes: asInt(j['minutes']),
      at: asDate(j['at'] ?? j['created_at']) ?? DateTime.now(),
    );
  }
}

/// Where the bus is now, in stop names: "Near Tada", "Crossed Tada, next Gummidipoondi".
class BusPlace {
  BusPlace({required this.text, this.last, this.next});
  final String text;
  final String? last;
  final String? next;

  static BusPlace? fromJson(dynamic v) {
    final j = asMap(v);
    final text = j == null ? null : asString(j['text']);
    if (j == null || text == null || text.isEmpty) return null;
    return BusPlace(text: text, last: asString(j['last']), next: asString(j['next']));
  }
}

/// liveBus from /passenger/* endpoints.
class LiveBus {
  LiveBus({required this.id, required this.busNumber, this.busType, this.routeId, this.routeName, this.routeNumber, this.running = false,
      this.tripId, this.direction, this.status, this.position, this.eta, this.crowd, this.message, this.isSimulation = false, this.etaToFrom,
      this.busClass, this.place, this.seats, this.fastest = false});
  final BusClass? busClass;
  final BusPlace? place;
  final int? seats;

  /// Reaches the passenger's stop before every other bus in the list.
  final bool fastest;
  final int id;
  final String busNumber;
  final String? busType;
  final int? routeId;
  final String? routeName;
  final String? routeNumber;
  final bool running;
  final int? tripId;
  final String? direction;
  final String? status;
  final LiveLocation? position;
  final Eta? eta;
  final Crowd? crowd;
  final DriverMessage? message;
  final bool isSimulation;
  final EtaToFrom? etaToFrom;

  factory LiveBus.fromJson(Map<String, dynamic> j) {
    final id = asInt(j['id']) ?? 0;
    final tripId = asInt(j['tripId']);
    final sim = j['isSimulation'] == true;
    final direction = asString(j['direction']);
    return LiveBus(
      id: id,
      busNumber: (j['busNumber'] ?? '').toString(),
      busType: asString(j['busType']),
      routeId: asInt(j['routeId']),
      routeName: asString(j['routeName']),
      routeNumber: asString(j['routeNumber']),
      running: j['running'] == true,
      tripId: tripId,
      direction: direction,
      status: asString(j['status']),
      position: LiveLocation.fromPosition(j['position'], busId: id, tripId: tripId, isSimulation: sim, direction: direction),
      eta: Eta.fromJson(j['eta']),
      crowd: Crowd.fromJson(j['crowd']),
      message: DriverMessage.fromJson(j['message']),
      isSimulation: sim,
      etaToFrom: EtaToFrom.fromJson(j['etaToFrom']),
      busClass: BusClass.fromJson(j['busClass']),
      place: BusPlace.fromJson(j['place']),
      seats: asInt(j['seats']),
      fastest: j['fastest'] == true,
    );
  }
}

/// The passenger's stop alert ("watch") on one bus.
class Watch {
  Watch({required this.id, required this.busId, required this.busNumber, this.routeId, this.routeName, this.routeNumber, this.tripId,
      this.boardingStopId, this.boardingStopName, this.destinationStopId, this.destinationStopName, this.mode = 'WAITING',
      this.alertMinutes = 10, this.alertKm = 2, this.shareToken, this.shareExpiresAt, this.active = true, this.bus});
  final int id;
  final int busId;
  final String busNumber;
  final int? routeId;
  final String? routeName;
  final String? routeNumber;
  final int? tripId;
  final int? boardingStopId;
  final String? boardingStopName;
  final int? destinationStopId;
  final String? destinationStopName;
  final String mode; // WAITING | ONBOARD
  final int alertMinutes;
  final double alertKm;
  final String? shareToken;
  final DateTime? shareExpiresAt;
  final bool active;
  final LiveBus? bus;

  bool get onboard => mode == 'ONBOARD';

  factory Watch.fromJson(Map<String, dynamic> j) => Watch(
        id: asInt(j['id']) ?? 0,
        busId: asInt(j['bus_id']) ?? 0,
        busNumber: (j['bus_number'] ?? '').toString(),
        routeId: asInt(j['route_id']),
        routeName: asString(j['route_name']),
        routeNumber: asString(j['route_number']),
        tripId: asInt(j['trip_id']),
        boardingStopId: asInt(j['boarding_stop_id']),
        boardingStopName: asString(j['boarding_stop_name']),
        destinationStopId: asInt(j['destination_stop_id']),
        destinationStopName: asString(j['destination_stop_name']),
        mode: (j['mode'] ?? 'WAITING').toString(),
        alertMinutes: asInt(j['alert_minutes']) ?? 10,
        alertKm: asDouble(j['alert_km']) ?? 2,
        shareToken: asString(j['share_token']),
        shareExpiresAt: asDate(j['share_expires_at']),
        active: j['active'] != false,
        bus: asMap(j['bus']) == null ? null : LiveBus.fromJson(asMap(j['bus'])!),
      );
}

/// A stop name from GET /passenger/stops (unique names across routes).
class StopSuggestion {
  StopSuggestion({required this.name, this.latitude, this.longitude, this.routes = 0});
  final String name;
  final double? latitude;
  final double? longitude;
  final int routes;

  factory StopSuggestion.fromJson(Map<String, dynamic> j) => StopSuggestion(
        name: (j['stop_name'] ?? j['name'] ?? '').toString(),
        latitude: asDouble(j['latitude']),
        longitude: asDouble(j['longitude']),
        routes: asInt(j['routes']) ?? 0,
      );
}

class Departure {
  Departure({this.scheduleId, this.departure, this.atStop, this.busId, this.busClass});
  final BusClass? busClass;
  final int? scheduleId;
  final DateTime? departure;
  final DateTime? atStop;
  final int? busId;

  factory Departure.fromJson(Map<String, dynamic> j) => Departure(
        scheduleId: asInt(j['scheduleId']),
        departure: asDate(j['departure']),
        atStop: asDate(j['atStop']),
        busId: asInt(j['busId']),
        busClass: BusClass.fromJson(j['busClass']),
      );
}

/// One route that goes From -> To (GET /passenger/search).
class SearchResult {
  SearchResult({required this.routeId, required this.routeName, this.routeNumber, this.routeType, this.routeStart, this.routeDestination,
      this.direction, this.fromId, required this.fromName, this.toId, this.toName, this.stopsBetween, this.minutesBetween,
      this.liveBuses = const [], this.nextDepartures = const []});
  final int routeId;
  final String routeName;
  final String? routeNumber;
  final String? routeType;
  final String? routeStart;
  final String? routeDestination;
  final String? direction;
  final int? fromId;
  final String fromName;
  final int? toId;
  final String? toName;
  final int? stopsBetween;
  final int? minutesBetween;
  final List<LiveBus> liveBuses;
  final List<Departure> nextDepartures;

  /// Where buses in this direction are heading ("Chennai CMBT → Vellore").
  String get directionText {
    final a = direction == dirDown ? routeDestination : routeStart;
    final b = direction == dirDown ? routeStart : routeDestination;
    if (a == null || b == null) return routeName;
    return '$a → $b';
  }

  factory SearchResult.fromJson(Map<String, dynamic> j) {
    final route = asMap(j['route']) ?? const <String, dynamic>{};
    final from = asMap(j['from']) ?? const <String, dynamic>{};
    final to = asMap(j['to']);
    return SearchResult(
      routeId: asInt(route['id']) ?? 0,
      routeName: (route['name'] ?? '').toString(),
      routeNumber: asString(route['number']),
      routeType: asString(route['type']),
      routeStart: asString(route['start']),
      routeDestination: asString(route['destination']),
      direction: asString(j['direction']),
      fromId: asInt(from['id']),
      fromName: (from['name'] ?? '').toString(),
      toId: to == null ? null : asInt(to['id']),
      toName: to == null ? null : asString(to['name']),
      stopsBetween: asInt(j['stopsBetween']),
      minutesBetween: asInt(j['minutesBetween']),
      liveBuses: ((j['liveBuses'] as List?) ?? const []).whereType<Map>().map((b) => LiveBus.fromJson(Map<String, dynamic>.from(b))).toList(),
      nextDepartures:
          ((j['nextDepartures'] as List?) ?? const []).whereType<Map>().map((d) => Departure.fromJson(Map<String, dynamic>.from(d))).toList(),
    );
  }
}

/// Lost & found complaint (POST /lost-items, GET /lost-items/mine).
class LostItem {
  LostItem({required this.id, required this.item, required this.status, this.busNumber, this.travelDate, this.description,
      this.contactPhone, this.adminNote, this.createdAt, this.updatedAt});
  final int id;
  final String item;
  final String status; // OPEN | FOUND | RETURNED | CLOSED
  final String? busNumber;
  final String? travelDate; // YYYY-MM-DD
  final String? description;
  final String? contactPhone;
  final String? adminNote;
  final DateTime? createdAt;
  final DateTime? updatedAt;

  factory LostItem.fromJson(Map<String, dynamic> j) => LostItem(
        id: asInt(j['id']) ?? 0,
        item: (j['item'] ?? '').toString(),
        status: (j['status'] ?? 'OPEN').toString(),
        busNumber: asString(j['bus_number']),
        travelDate: asString(j['travel_date']),
        description: asString(j['description']),
        contactPhone: asString(j['contact_phone']),
        adminNote: asString(j['admin_note']),
        createdAt: asDate(j['created_at']),
        updatedAt: asDate(j['updated_at']),
      );
}

class AppNotification {
  AppNotification({required this.id, required this.title, required this.message, required this.type, required this.read, required this.createdAt});
  final int id;
  final String title;
  final String message;
  final String type;
  bool read;
  final DateTime createdAt;

  factory AppNotification.fromJson(Map<String, dynamic> j) => AppNotification(
        id: asInt(j['id']) ?? 0,
        title: j['title'] as String? ?? '',
        message: j['message'] as String? ?? '',
        type: j['type'] as String? ?? '',
        read: j['read'] == true,
        createdAt: asDate(j['created_at']) ?? DateTime.now(),
      );
}

/// A From -> To search the passenger made (kept on the phone).
class RecentSearch {
  RecentSearch({required this.from, this.to});
  final String from;
  final String? to;

  Map<String, dynamic> toJson() => {'from': from, if (to != null) 'to': to};
  static RecentSearch? fromJson(dynamic v) {
    final j = asMap(v);
    final from = j == null ? null : asString(j['from']);
    if (j == null || from == null || from.isEmpty) return null;
    return RecentSearch(from: from, to: asString(j['to']));
  }
}

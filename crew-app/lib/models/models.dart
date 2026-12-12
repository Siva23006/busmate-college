// Plain data classes parsed from the BusMate (government bus) API.

int? _int(dynamic v) => v == null ? null : (v is num ? v.toInt() : int.tryParse(v.toString()));
double? _double(dynamic v) => v == null ? null : (v is num ? v.toDouble() : double.tryParse(v.toString()));
DateTime? _date(dynamic v) => v == null ? null : DateTime.tryParse(v.toString())?.toLocal();
String? _str(dynamic v) {
  if (v == null) return null;
  final s = v.toString().trim();
  return s.isEmpty ? null : s;
}

/// Trip direction. UP = start terminus -> end terminus (stops in stored order); DOWN = reverse.
const String dirUp = 'UP';
const String dirDown = 'DOWN';

/// "UP" / "DOWN".
String directionLabel(String? direction) => direction == dirDown ? 'DOWN' : 'UP';

/// Crew roles (user.crew.crewRole).
const String roleDriver = 'DRIVER';
const String roleConductor = 'CONDUCTOR';

String roleLabel(String? crewRole) => crewRole == roleConductor ? 'Conductor' : 'Driver';

class AppUser {
  AppUser({required this.id, required this.name, required this.role, this.email, this.phone, this.staffId, this.crewRole, this.depot});
  final int id;
  final String name;
  final String role;
  final String? email;
  final String? phone;

  /// Staff ID given by the depot (employee_id).
  final String? staffId;

  /// DRIVER | CONDUCTOR.
  final String? crewRole;
  final String? depot;

  bool get isConductor => crewRole == roleConductor;

  factory AppUser.fromJson(Map<String, dynamic> j) {
    final c = (j['crew'] is Map<String, dynamic> ? j['crew'] : j['driver']) as Map<String, dynamic>? ?? const {};
    return AppUser(
      id: _int(j['id'])!,
      name: j['name'] as String? ?? '',
      role: j['role'] as String? ?? '',
      email: _str(j['email']),
      phone: _str(c['phone']) ?? _str(j['phone']),
      staffId: _str(c['staffId']) ?? _str(c['employeeId']),
      crewRole: _str(c['crewRole']) ?? roleDriver,
      depot: _str(c['depot']),
    );
  }
}

class StopInfo {
  StopInfo({required this.id, required this.name, required this.order, required this.latitude, required this.longitude, this.scheduledTime, this.minutesFromStart});
  final int id;
  final String name;
  final int order;
  final double latitude;
  final double longitude;
  final String? scheduledTime; // "HH:MM:SS"
  final int? minutesFromStart;

  factory StopInfo.fromJson(Map<String, dynamic> j) => StopInfo(
        id: _int(j['id'])!,
        name: j['stop_name'] as String? ?? '',
        order: _int(j['stop_order']) ?? 0,
        latitude: _double(j['latitude']) ?? 0,
        longitude: _double(j['longitude']) ?? 0,
        scheduledTime: j['estimated_time'] as String?,
        minutesFromStart: _int(j['minutes_from_start']),
      );
}

/// Full route (with stops and road line), from /crew/duty/start or the on-duty bus.
class RouteInfo {
  RouteInfo({required this.id, required this.name, this.number, this.type, this.start, this.destination, this.stops = const [], this.path});
  final int id;
  final String name;

  /// e.g. "57".
  final String? number;

  /// TOWN | MOFUSSIL | EXPRESS | DELUXE | AC.
  final String? type;

  /// Start terminus (UP trips begin here), e.g. Redhills.
  final String? start;

  /// End terminus (UP trips end here), e.g. Broadway.
  final String? destination;
  final List<StopInfo> stops; // stored order = UP
  final List<List<double>>? path; // [[lat,lng], ...] road line, if the backend generated one

  /// "57 · Redhills - Broadway".
  String get title => number == null ? name : '$number · $name';

  /// Stops in the order the bus visits them on a trip in this direction.
  List<StopInfo> stopsFor(String? direction) => direction == dirDown ? stops.reversed.toList() : stops;

  /// Where a trip in this direction begins and ends.
  String? startFor(String? direction) => direction == dirDown ? destination : start;
  String? destinationFor(String? direction) => direction == dirDown ? start : destination;

  factory RouteInfo.fromJson(Map<String, dynamic> j) {
    final stops = ((j['stops'] as List?) ?? []).whereType<Map<String, dynamic>>().map(StopInfo.fromJson).toList()
      ..sort((a, b) => a.order.compareTo(b.order));
    final rawPath = j['path'];
    return RouteInfo(
      id: _int(j['id'])!,
      name: j['route_name'] as String? ?? '',
      number: _str(j['route_number']),
      type: _str(j['route_type']),
      start: _str(j['start_location']) ?? (stops.isNotEmpty ? stops.first.name : null),
      destination: _str(j['destination']) ?? (stops.isNotEmpty ? stops.last.name : null),
      stops: stops,
      // Only [lat, lng] pairs are used (the sample marks truncated paths with a string).
      path: rawPath is List
          ? rawPath.whereType<List>().where((p) => p.length >= 2).map((p) => [(_double(p[0]) ?? 0), (_double(p[1]) ?? 0)]).toList()
          : null,
    );
  }
}

/// A route as listed in GET /crew/home (no stops): used to pick or change the route.
class RouteSummary {
  RouteSummary({required this.id, required this.name, this.number, this.start, this.destination});
  final int id;
  final String name;
  final String? number;
  final String? start;
  final String? destination;

  String get title => number == null ? name : '$number · $name';
  String? startFor(String? direction) => direction == dirDown ? destination : start;
  String? destinationFor(String? direction) => direction == dirDown ? start : destination;

  factory RouteSummary.fromJson(Map<String, dynamic> j) => RouteSummary(
        id: _int(j['id'])!,
        name: j['route_name'] as String? ?? '',
        number: _str(j['route_number']),
        start: _str(j['start_location']),
        destination: _str(j['destination']),
      );
}

/// Where the bus must be parked after duty (depot parking), and whether it is there yet.
class ParkingInfo {
  const ParkingInfo({required this.name, this.latitude, this.longitude, this.radiusM, this.distanceM, this.mustPark = false, this.parked = false});
  final String name;
  final double? latitude;
  final double? longitude;
  final double? radiusM;

  /// Distance from the bus to the parking area when the server last checked (metres).
  final double? distanceM;

  /// true = the bus is not inside its parking area and must drive there ("required").
  final bool mustPark;
  final bool parked;

  bool get hasLocation => latitude != null && longitude != null;

  /// `parking` of POST /crew/duty/end: {required, parked, name, latitude, longitude, radiusM, distanceM}.
  factory ParkingInfo.fromJson(Map<String, dynamic> j) {
    final name = j['name']?.toString().trim();
    return ParkingInfo(
      name: name == null || name.isEmpty ? 'Depot parking' : name,
      latitude: _double(j['latitude']),
      longitude: _double(j['longitude']),
      radiusM: _double(j['radiusM']),
      distanceM: _double(j['distanceM']),
      mustPark: j['required'] == true,
      parked: j['parked'] == true,
    );
  }
}

/// Parking state of a bus: the bus still has to drive back to its depot parking.
const String parkingToPark = 'TO_PARKING';

class BusInfo {
  BusInfo({
    required this.id,
    required this.number,
    required this.status,
    this.registration,
    this.busType,
    this.seats,
    this.capacity,
    this.depot,
    this.routeId,
    this.routeName,
    this.routeNumber,
    this.route,
    this.activeTripId,
    this.driverName,
    this.isDemo = false,
    this.speedLimitKmh,
    this.parkingName,
    this.parkingLatitude,
    this.parkingLongitude,
    this.parkingRadiusM,
    this.parkingState,
    this.serviceClass = 'ORDINARY',
    this.isAc = false,
  });
  final int id;

  /// ORDINARY | EXPRESS | DELUXE | ULTRA_DELUXE | SLEEPER (the bus's usual type, or the running trip's).
  final String serviceClass;
  final bool isAc;

  /// e.g. "TN 01 N 1057".
  final String number;
  final String status;
  final String? registration;
  final String? busType;
  final int? seats;
  final int? capacity;
  final String? depot;

  /// Default route of the bus.
  final int? routeId;
  final String? routeName;
  final String? routeNumber;

  /// Full route (only on the on-duty bus of GET /crew/home).
  final RouteInfo? route;
  final int? activeTripId;
  final String? driverName;
  final bool isDemo;

  /// Speed limit for this bus (km/h).
  final int? speedLimitKmh;

  /// Depot parking area (null when not set).
  final String? parkingName;
  final double? parkingLatitude;
  final double? parkingLongitude;
  final double? parkingRadiusM;

  /// "PARKED" | "TO_PARKING" | "NOT_PARKED" | null.
  final String? parkingState;

  bool get mustDriveToParking => parkingState == parkingToPark;

  /// A trip is running on this bus (e.g. the driver is on duty: a conductor joins it).
  bool get running => activeTripId != null;

  /// "57 · Redhills - Broadway".
  String? get routeTitle {
    final name = routeName ?? route?.name;
    final number = routeNumber ?? route?.number;
    if (name == null) return number;
    return number == null ? name : '$number · $name';
  }

  /// The assigned parking area, or null when none is set.
  ParkingInfo? get parking {
    final name = parkingName?.trim() ?? '';
    if (name.isEmpty && (parkingLatitude == null || parkingLongitude == null)) return null;
    return ParkingInfo(
      name: name.isEmpty ? 'Depot parking' : name,
      latitude: parkingLatitude,
      longitude: parkingLongitude,
      radiusM: parkingRadiusM,
      mustPark: mustDriveToParking,
    );
  }

  factory BusInfo.fromJson(Map<String, dynamic> j) {
    final route = j['route'] is Map<String, dynamic> ? RouteInfo.fromJson(j['route'] as Map<String, dynamic>) : null;
    return BusInfo(
      id: _int(j['id'])!,
      number: j['bus_number'] as String? ?? '',
      status: j['status'] as String? ?? 'INACTIVE',
      registration: _str(j['registration_number']),
      busType: _str(j['bus_type']),
      seats: _int(j['seats']),
      capacity: _int(j['capacity']),
      depot: _str(j['depot']),
      routeId: _int(j['route_id']) ?? route?.id,
      routeName: _str(j['route_name']) ?? route?.name,
      routeNumber: _str(j['route_number']) ?? route?.number,
      route: route,
      activeTripId: _int(j['active_trip_id']),
      driverName: _str(j['driver_name']),
      isDemo: j['is_demo'] == true,
      speedLimitKmh: _int(j['speed_limit_effective']) ?? _int(j['speed_limit_kmh']),
      parkingName: j['parking_name']?.toString(),
      parkingLatitude: _double(j['parking_latitude']),
      parkingLongitude: _double(j['parking_longitude']),
      parkingRadiusM: _double(j['parking_radius_m']),
      parkingState: j['parking_state']?.toString(),
      serviceClass: _str(j['current_service_class']) ?? _str(j['service_class']) ?? 'ORDINARY',
      isAc: (j['current_is_ac'] ?? j['is_ac']) == true,
    );
  }
}

/// Bus types the driver can choose (what passengers see).
const serviceClasses = ['ORDINARY', 'EXPRESS', 'DELUXE', 'ULTRA_DELUXE', 'SLEEPER'];

String serviceClassText(String? c) => switch (c) {
      'EXPRESS' => 'Express',
      'DELUXE' => 'Deluxe',
      'ULTRA_DELUXE' => 'Ultra Deluxe',
      'SLEEPER' => 'Sleeper',
      _ => 'Ordinary',
    };

/// "AC Sleeper", "Non-AC Ultra Deluxe", "Ordinary".
String busClassLabel(String? c, bool ac) {
  final t = serviceClassText(c);
  if (ac) return 'AC ${t == 'Ordinary' ? 'Bus' : t}';
  return (c == 'DELUXE' || c == 'ULTRA_DELUXE' || c == 'SLEEPER') ? 'Non-AC $t' : t;
}

/// Crowd levels: EMPTY | LOW | MEDIUM | HIGH | FULL.
String crowdLevelText(String? level) => switch (level) {
      'EMPTY' => 'Empty',
      'LOW' => 'Seats available',
      'MEDIUM' => 'Filling up',
      'HIGH' => 'Standing only',
      'FULL' => 'Full',
      _ => '-',
    };

/// People on board: {tripId, busId, onboard, seats, capacity, level, levelText, passengersToday, tickets, adjust, peak}.
class Crowd {
  const Crowd({
    this.tripId,
    this.onboard = 0,
    this.seats,
    this.capacity,
    this.level = 'EMPTY',
    this.levelText,
    this.passengersToday,
    this.tickets,
    this.adjust,
    this.peak,
    this.percent,
  });
  final int? tripId;

  /// How full the bus is, as reported by the crew (0, 10, 30, 50, 70, 80, 100). null = not reported yet.
  final int? percent;
  final int onboard;
  final int? seats;
  final int? capacity;
  final String level;
  final String? levelText;

  /// Passengers carried on this trip so far.
  final int? passengersToday;

  /// Tickets issued on this trip.
  final int? tickets;

  /// Manual +1 / -1 correction (pass holders etc.).
  final int? adjust;
  final int? peak;

  String get label => levelText ?? crowdLevelText(level);

  static Crowd? tryParse(Object? j) => j is Map<String, dynamic> ? Crowd.fromJson(j) : null;

  factory Crowd.fromJson(Map<String, dynamic> j) => Crowd(
        tripId: _int(j['tripId']),
        onboard: _int(j['onboard']) ?? 0,
        seats: _int(j['seats']),
        capacity: _int(j['capacity']),
        level: _str(j['level']) ?? 'EMPTY',
        levelText: _str(j['levelText']),
        passengersToday: _int(j['passengersToday']),
        tickets: _int(j['tickets']),
        adjust: _int(j['adjust']),
        peak: _int(j['peak']),
        percent: _int(j['percent']),
      );

  /// The small {onboard, level} of a tracking acknowledgement, keeping the other numbers.
  Crowd withLive({required int onboard, required String level}) => Crowd(
        tripId: tripId,
        onboard: onboard,
        seats: seats,
        capacity: capacity,
        level: level,
        levelText: level == this.level ? levelText : null,
        passengersToday: passengersToday,
        tickets: tickets,
        adjust: adjust,
        peak: peak == null || onboard > peak! ? onboard : peak,
        percent: percent,
      );
}

class Trip {
  Trip({
    required this.id,
    required this.busId,
    required this.busNumber,
    required this.status,
    this.routeId,
    this.routeName,
    this.routeNumber,
    this.routeStart,
    this.routeDestination,
    this.driverName,
    this.startTime,
    this.endTime,
    this.distanceMeters,
    this.durationSeconds,
    this.isSimulation = false,
    this.serviceClass,
    this.isAc,
    this.direction = dirUp,
    this.stopsReached,
    this.stopsTotal,
    this.peakOnboard,
    this.passengers,
    this.crewRole,
  });
  final int id;
  final int busId;
  final String busNumber;
  final String status;
  final int? routeId;
  final String? routeName;
  final String? routeNumber;
  final String? routeStart;
  final String? routeDestination;
  final String? driverName;
  final DateTime? startTime;
  final DateTime? endTime;
  final double? distanceMeters;
  final int? durationSeconds;
  final bool isSimulation;
  final String? serviceClass;
  final bool? isAc;
  final String direction;
  final int? stopsReached;
  final int? stopsTotal;
  final int? peakOnboard;

  /// Passengers carried (GET /crew/trips).
  final int? passengers;

  /// Role this crew member had on the trip (GET /crew/trips).
  final String? crewRole;

  /// Duration from the server, else from the start / end times.
  Duration? get duration {
    if (durationSeconds != null && durationSeconds! > 0) return Duration(seconds: durationSeconds!);
    if (startTime != null && endTime != null) {
      final d = endTime!.difference(startTime!);
      return d.isNegative ? Duration.zero : d;
    }
    return durationSeconds == null ? null : Duration(seconds: durationSeconds!);
  }

  /// Where this trip begins / ends, from the route termini.
  String? get from => direction == dirDown ? routeDestination : routeStart;
  String? get to => direction == dirDown ? routeStart : routeDestination;

  String? get routeTitle {
    if (routeName == null) return routeNumber;
    return routeNumber == null ? routeName : '$routeNumber · $routeName';
  }

  factory Trip.fromJson(Map<String, dynamic> j) => Trip(
        id: _int(j['id'])!,
        busId: _int(j['bus_id']) ?? 0,
        busNumber: j['bus_number'] as String? ?? '',
        status: j['status'] as String? ?? '',
        routeId: _int(j['route_id']),
        routeName: _str(j['route_name']),
        routeNumber: _str(j['route_number']),
        routeStart: _str(j['route_start']),
        routeDestination: _str(j['route_destination']),
        driverName: _str(j['driver_name']),
        startTime: _date(j['start_time']),
        endTime: _date(j['end_time']),
        distanceMeters: _double(j['distance_meters']),
        durationSeconds: _int(j['duration_seconds']),
        isSimulation: j['is_simulation'] == true,
        direction: j['direction'] == dirDown ? dirDown : dirUp,
        stopsReached: _int(j['stops_reached']),
        stopsTotal: _int(j['stops_total']),
        peakOnboard: _int(j['peak_onboard']),
        passengers: _int(j['passengers']),
        crewRole: _str(j['crew_role']),
        serviceClass: _str(j['service_class']),
        isAc: j['is_ac'] is bool ? j['is_ac'] as bool : null,
      );

  /// "AC Sleeper" etc., or null when the trip has no bus type yet.
  String? get busClass => serviceClass == null && isAc == null ? null : busClassLabel(serviceClass, isAc ?? false);
}

/// Current duty of GET /crew/home: {trip, bus (+route), crowd}.
class Duty {
  Duty({required this.trip, this.bus, this.crowd});
  final Trip trip;
  final BusInfo? bus;
  final Crowd? crowd;

  factory Duty.fromJson(Map<String, dynamic> j) => Duty(
        trip: Trip.fromJson(j['trip'] as Map<String, dynamic>),
        bus: j['bus'] is Map<String, dynamic> ? BusInfo.fromJson(j['bus'] as Map<String, dynamic>) : null,
        crowd: Crowd.tryParse(j['crowd']),
      );
}

/// GET /crew/home.
class CrewHome {
  CrewHome({required this.name, required this.staffId, required this.crewRole, required this.buses, required this.routes, this.depot, this.phone, this.duty});
  final String name;
  final String staffId;
  final String crewRole;
  final String? depot;
  final String? phone;
  final Duty? duty;

  /// Buses to choose from when starting duty.
  final List<BusInfo> buses;

  /// Active routes (to change the route of a trip).
  final List<RouteSummary> routes;

  bool get isConductor => crewRole == roleConductor;

  RouteSummary? routeById(int? id) {
    if (id == null) return null;
    for (final r in routes) {
      if (r.id == id) return r;
    }
    return null;
  }

  factory CrewHome.fromJson(Map<String, dynamic> j) {
    final c = j['crew'] as Map<String, dynamic>? ?? const {};
    return CrewHome(
      name: c['name'] as String? ?? '',
      staffId: _str(c['staffId']) ?? '',
      crewRole: _str(c['crewRole']) ?? roleDriver,
      depot: _str(c['depot']),
      phone: _str(c['phone']),
      duty: j['duty'] is Map<String, dynamic> ? Duty.fromJson(j['duty'] as Map<String, dynamic>) : null,
      buses: ((j['buses'] as List?) ?? const []).whereType<Map<String, dynamic>>().map(BusInfo.fromJson).toList(),
      routes: ((j['routes'] as List?) ?? const []).whereType<Map<String, dynamic>>().map(RouteSummary.fromJson).toList(),
    );
  }
}

/// Ticket types the conductor can issue.
const ticketTypes = ['REGULAR', 'CONCESSION', 'PASS', 'LUGGAGE'];

String ticketTypeLabel(String? type) => switch (type) {
      'CONCESSION' => 'Concession',
      'PASS' => 'Pass',
      'LUGGAGE' => 'Luggage',
      'FREE' => 'Free',
      _ => 'Regular',
    };

/// A ticket as stored on the server (GET /crew/trip/:id/tickets), or one still waiting in the
/// phone's queue ([pending] true).
class TicketRecord {
  TicketRecord({
    required this.clientId,
    required this.passengers,
    required this.type,
    this.fromStopId,
    this.toStopId,
    this.fromName,
    this.toName,
    this.fare,
    this.issuedAt,
    this.pending = false,
  });
  final String clientId;
  final int passengers;
  final String type;
  final int? fromStopId;
  final int? toStopId;
  final String? fromName;
  final String? toName;
  final double? fare;
  final DateTime? issuedAt;
  final bool pending;

  /// Server row: fare may come as a string ("90.00") or null.
  factory TicketRecord.fromJson(Map<String, dynamic> j) => TicketRecord(
        clientId: j['client_id']?.toString() ?? '${j['id']}',
        passengers: _int(j['passengers']) ?? 1,
        type: _str(j['ticket_type']) ?? 'REGULAR',
        fromStopId: _int(j['from_stop_id']),
        toStopId: _int(j['to_stop_id']),
        fromName: _str(j['from_stop_name']),
        toName: _str(j['to_stop_name']),
        fare: _double(j['fare']),
        issuedAt: _date(j['issued_at']),
      );

  /// Queue item (see TicketQueue): camelCase fields plus fromName / toName for display.
  factory TicketRecord.fromQueue(Map<String, dynamic> j) => TicketRecord(
        clientId: j['clientId']?.toString() ?? '',
        passengers: _int(j['passengers']) ?? 1,
        type: _str(j['type']) ?? 'REGULAR',
        fromStopId: _int(j['fromStopId']),
        toStopId: _int(j['toStopId']),
        fromName: _str(j['fromName']),
        toName: _str(j['toName']),
        fare: _double(j['fare']),
        issuedAt: _date(j['issuedAt']),
        pending: true,
      );
}

/// "07:30:00" -> "07:30" (null-safe).
String? hhmm(Object? v) {
  if (v is! String || v.length < 5) return null;
  return v.substring(0, 5);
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

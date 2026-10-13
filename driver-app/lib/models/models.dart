// Plain data classes parsed from the BusMate API.

int? _int(dynamic v) => v == null ? null : (v is num ? v.toInt() : int.tryParse(v.toString()));
double? _double(dynamic v) => v == null ? null : (v is num ? v.toDouble() : double.tryParse(v.toString()));
DateTime? _date(dynamic v) => v == null ? null : DateTime.tryParse(v.toString())?.toLocal();

/// Trip direction. A route's stops are stored in TO_COLLEGE order (last stop = college);
/// a FROM_COLLEGE (evening) trip visits them in reverse.
const String toCollege = 'TO_COLLEGE';
const String fromCollege = 'FROM_COLLEGE';

String directionLabel(String? direction) => direction == fromCollege ? 'From College' : 'To College';
String directionShift(String? direction) => direction == fromCollege ? 'EVENING' : 'MORNING';

/// "Morning Trip" / "Evening Trip".
String directionTrip(String? direction) => direction == fromCollege ? 'Evening Trip' : 'Morning Trip';

/// Before 12:00 the next run is the morning one to the college.
String directionForTime(DateTime now) => now.hour < 12 ? toCollege : fromCollege;

class AppUser {
  AppUser({required this.id, required this.name, required this.role, this.email, this.employeeId});
  final int id;
  final String name;
  final String role;
  final String? email;
  final String? employeeId;

  factory AppUser.fromJson(Map<String, dynamic> j) => AppUser(
        id: _int(j['id'])!,
        name: j['name'] as String? ?? '',
        role: j['role'] as String? ?? '',
        email: j['email'] as String?,
        employeeId: (j['driver'] as Map<String, dynamic>?)?['employeeId'] as String?,
      );
}

class StopInfo {
  StopInfo({required this.id, required this.name, required this.order, required this.latitude, required this.longitude, this.scheduledTime});
  final int id;
  final String name;
  final int order;
  final double latitude;
  final double longitude;
  final String? scheduledTime; // "HH:MM:SS"

  factory StopInfo.fromJson(Map<String, dynamic> j) => StopInfo(
        id: _int(j['id'])!,
        name: j['stop_name'] as String? ?? '',
        order: _int(j['stop_order']) ?? 0,
        latitude: _double(j['latitude']) ?? 0,
        longitude: _double(j['longitude']) ?? 0,
        scheduledTime: j['estimated_time'] as String?,
      );
}

class RouteInfo {
  RouteInfo({required this.id, required this.name, this.start, this.destination, this.stops = const [], this.path, this.morningTime, this.eveningTime});
  final int id;
  final String name;
  /// Home area set by the admin (e.g. Redhills): the morning run starts here.
  final String? start;
  /// The college set by the admin (e.g. Dr. MGR University): the evening run starts here.
  final String? destination;
  /// Departure times set by the admin, "HH:MM" (morning from the home area, evening from the college).
  final String? morningTime;
  final String? eveningTime;
  final List<StopInfo> stops; // stored order: towards the college
  final List<List<double>>? path; // [[lat,lng], ...] road line, if the backend generated one

  /// Stops in the order the bus visits them on a trip in this direction.
  List<StopInfo> stopsFor(String? direction) => direction == fromCollege ? stops.reversed.toList() : stops;

  /// Where a trip in this direction begins and ends.
  String? startFor(String? direction) => direction == fromCollege ? destination : start;
  String? destinationFor(String? direction) => direction == fromCollege ? start : destination;

  factory RouteInfo.fromJson(Map<String, dynamic> j) {
    final stops = ((j['stops'] as List?) ?? []).map((s) => StopInfo.fromJson(s as Map<String, dynamic>)).toList()
      ..sort((a, b) => a.order.compareTo(b.order));
    final rawPath = j['path'];
    return RouteInfo(
      id: _int(j['id'])!,
      name: j['route_name'] as String? ?? '',
      start: j['start_location'] as String? ?? (stops.isNotEmpty ? stops.first.name : null),
      destination: j['destination'] as String? ?? (stops.isNotEmpty ? stops.last.name : null),
      stops: stops,
      path: rawPath is List
          ? rawPath.whereType<List>().where((p) => p.length >= 2).map((p) => [(_double(p[0]) ?? 0), (_double(p[1]) ?? 0)]).toList()
          : null,
      morningTime: _hhmm(j['morning_time']),
      eveningTime: _hhmm(j['evening_time']),
    );
  }

  /// Morning: the admin's morning time (or the first stop's time). Evening: the admin's evening time.
  String? timeFor(String? direction) => direction == fromCollege
      ? eveningTime
      : (morningTime ?? (stops.isNotEmpty ? _hhmm(stops.first.scheduledTime) : null));

  /// First stop's scheduled time, used as "scheduled start".
  String? get scheduledStart => timeFor(toCollege);
}

/// Where the bus must be parked after a trip, and (after END TRIP) whether it is there yet.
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

  /// `parking` of POST /trips/end: {required, parked, name, latitude, longitude, radiusM, distanceM}.
  factory ParkingInfo.fromJson(Map<String, dynamic> j) {
    final name = j['name']?.toString().trim();
    return ParkingInfo(
      name: name == null || name.isEmpty ? 'Parking area' : name,
      latitude: _double(j['latitude']),
      longitude: _double(j['longitude']),
      radiusM: _double(j['radiusM']),
      distanceM: _double(j['distanceM']),
      mustPark: j['required'] == true,
      parked: j['parked'] == true,
    );
  }
}

/// Parking state of a bus (GET /driver/home): the bus still has to drive to its parking area.
const String parkingToPark = 'TO_PARKING';

class BusInfo {
  BusInfo({
    required this.id,
    required this.number,
    required this.status,
    this.registration,
    this.route,
    this.activeTripId,
    this.isDemo = false,
    this.speedLimitKmh,
    this.parkingName,
    this.parkingLatitude,
    this.parkingLongitude,
    this.parkingRadiusM,
    this.parkingState,
  });
  final int id;
  final String number;
  final String status;
  final String? registration;
  final RouteInfo? route;
  final int? activeTripId;
  final bool isDemo;

  /// Speed limit set by the admin for this bus (km/h).
  final int? speedLimitKmh;

  /// Parking area assigned by the admin (null when not set).
  final String? parkingName;
  final double? parkingLatitude;
  final double? parkingLongitude;
  final double? parkingRadiusM;

  /// "PARKED" | "TO_PARKING" | "NOT_PARKED" | null.
  final String? parkingState;

  bool get mustDriveToParking => parkingState == parkingToPark;

  /// The assigned parking area, or null when none is set.
  ParkingInfo? get parking {
    final name = parkingName?.trim() ?? '';
    if (name.isEmpty && (parkingLatitude == null || parkingLongitude == null)) return null;
    return ParkingInfo(
      name: name.isEmpty ? 'Parking area' : name,
      latitude: parkingLatitude,
      longitude: parkingLongitude,
      radiusM: parkingRadiusM,
      mustPark: mustDriveToParking,
    );
  }

  factory BusInfo.fromJson(Map<String, dynamic> j) => BusInfo(
        id: _int(j['id'])!,
        number: j['bus_number'] as String? ?? '',
        status: j['status'] as String? ?? 'INACTIVE',
        registration: j['registration_number'] as String?,
        route: j['route'] is Map<String, dynamic> ? RouteInfo.fromJson(j['route'] as Map<String, dynamic>) : null,
        activeTripId: _int(j['active_trip_id']),
        isDemo: j['is_demo'] == true,
        speedLimitKmh: _int(j['speed_limit_effective']) ?? _int(j['speed_limit_kmh']),
        parkingName: j['parking_name']?.toString(),
        parkingLatitude: _double(j['parking_latitude']),
        parkingLongitude: _double(j['parking_longitude']),
        parkingRadiusM: _double(j['parking_radius_m']),
        parkingState: j['parking_state']?.toString(),
      );
}

class Trip {
  Trip({required this.id, required this.busId, required this.busNumber, required this.status, this.routeName, this.startTime, this.endTime, this.distanceMeters, this.durationSeconds, this.isSimulation = false, this.direction = toCollege, this.stopsReached, this.stopsTotal});
  final int id;
  final int busId;
  final String busNumber;
  final String status;
  final String? routeName;
  final DateTime? startTime;
  final DateTime? endTime;
  final double? distanceMeters;
  final int? durationSeconds;
  final bool isSimulation;
  final String direction;
  final int? stopsReached;
  final int? stopsTotal;

  factory Trip.fromJson(Map<String, dynamic> j) => Trip(
        id: _int(j['id'])!,
        busId: _int(j['bus_id'])!,
        busNumber: j['bus_number'] as String? ?? '',
        status: j['status'] as String? ?? '',
        routeName: j['route_name'] as String?,
        startTime: _date(j['start_time']),
        endTime: _date(j['end_time']),
        distanceMeters: _double(j['distance_meters']),
        durationSeconds: _int(j['duration_seconds']),
        isSimulation: j['is_simulation'] == true,
        direction: j['direction'] as String? ?? toCollege,
        stopsReached: _int(j['stops_reached']),
        stopsTotal: _int(j['stops_total']),
      );
}

class DriverHome {
  DriverHome({required this.name, required this.employeeId, required this.buses, this.activeTrip, this.phone});
  final String name;
  final String employeeId;
  final String? phone;
  final List<BusInfo> buses;
  final Trip? activeTrip;

  factory DriverHome.fromJson(Map<String, dynamic> j) {
    final d = j['driver'] as Map<String, dynamic>? ?? {};
    return DriverHome(
      name: d['name'] as String? ?? '',
      employeeId: d['employeeId'] as String? ?? '',
      phone: d['phone']?.toString(),
      buses: ((j['buses'] as List?) ?? []).map((b) => BusInfo.fromJson(b as Map<String, dynamic>)).toList(),
      activeTrip: j['activeTrip'] is Map<String, dynamic> ? Trip.fromJson(j['activeTrip'] as Map<String, dynamic>) : null,
    );
  }
}

/// "07:30:00" -> "07:30" (null-safe).
String? _hhmm(Object? v) {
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

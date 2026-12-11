# BusMate (government buses) — API contract for the front ends

Backend is DONE and tested (55 end-to-end checks). Do not change backend code. Real JSON samples
of every response are in `/home/claude/work/samples/*.json` — read the ones you use; they are the truth.

Base URL: `<apiUrl>/api`. JSON. Auth header `Authorization: Bearer <token>`. Errors: `{ error: { code, message } }`
(show `message` to the user). Times are ISO UTC strings; show them in local time (Asia/Kolkata).

## Product in one paragraph
BusMate tracks government buses (TNSTC town and long-distance). **Crew** (drivers and conductors) log in
with staff ID, start **duty** by typing the bus number; the crew phone sends GPS in the background
(battery-saving, works offline and uploads in batches). The conductor's phone acts as the **ticket
machine**: each ticket has a boarding and destination stop, so the server knows how many people are on
board (**crowd level**). **Passengers** sign up themselves, search From → To, see live buses with ETA and
crowd, set a **stop alert** (alarm ~2 km before their stop), **share the trip** with family (public link),
press **SOS**, get **breakdown / delay** notices, report **lost items**. The **depot** (admin portal) sees
all buses live, timetable vs actual (Today board), alerts (SOS, breakdown, overspeed, sudden braking,
off route, location off, not started…), driver behaviour, crowd and monthly reports, lost items, passengers.

Terms: trip direction **UP** = start terminus → end terminus (stops in stored order); **DOWN** = reverse.
Route has `route_number` (e.g. "57") and `route_name`. Bus has `bus_number` (e.g. "TN 01 N 1057"),
`bus_type` TOWN | MOFUSSIL | EXPRESS | DELUXE | AC, `seats`, `capacity` (seated + standing), `depot`.
Crew = `drivers` table rows with `crew_role` DRIVER | CONDUCTOR (`employee_id` = staff ID).
Roles in tokens: ADMIN, TRANSPORT (= "Depot staff", read-only monitoring), DRIVER (= crew), PASSENGER.
Crowd levels: EMPTY | LOW ("Seats available") | MEDIUM ("Filling up") | HIGH ("Standing only") | FULL ("Full").
Location source on live positions: CREW (crew phone) | POS (ticket machine) | PASSENGER (backup phones).

## Auth
- POST /auth/login {identifier, password} → {token, user}. identifier = email, staff ID, or a passenger's 10-digit mobile.
  user.role; crew users have `user.crew {id, staffId, crewRole, depot, phone}`.
- POST /auth/signup {name, phone, email, password(min 8)} → 201 {token, user} (role PASSENGER). 409 if email/mobile exists.
- POST /auth/forgot-password {identifier}; PUT /me/password {currentPassword, newPassword}
- GET /auth/me, GET /me, PUT /me {name?, email?, phone?}
- PUT /me/fcm-token {token, alarm?: bool}; PUT /me/notifications {enabled?, alertMinutes?, alarmStyle?}
- Notifications inbox: GET /notifications, PATCH /notifications/read-all, PATCH /notifications/:id/read,
  DELETE /notifications, DELETE /notifications/:id. Types include TRIP_STARTED, APPROACHING, NEAR_1KM,
  REACHED_STOP, STOP_ALERT (alarm), REACHED_LAST_STOP, DELAY, LOST_ITEM.

## Crew app (role DRIVER)
- GET /crew/home → {crew{id,name,staffId,crewRole,depot,phone}, duty|null {trip, bus(+route, speed_limit_effective), crowd}, buses[], routes[]}
- POST /crew/duty/start {busNumber | busId, direction 'UP'|'DOWN', routeId?} → {trip, resumed, joined, bus, route{...stops[]}, crowd}.
  201 new trip, 200 resumed/joined (a conductor joins the driver's running trip). 409 if on duty on another bus.
- POST /crew/duty/end {tripId} → {trip, ended, parking}. Driver ends the trip; conductor only leaves (ended=false)
  unless nobody else is on duty. parking (when ended) = null | {required, parked, name, latitude, longitude, radiusM, distanceM}.
- POST /tracking/location {busId, tripId, latitude, longitude, accuracy, speed(m/s), heading, timestamp(ms)}
  → {accepted, reliable, accuracyLevel, speedLimitKmh, crowd{onboard,level}|null, eta{nextStop,destination,stopsPassed,stopsTotal}}
- POST /tracking/batch {busId, tripId, points:[{latitude,longitude,accuracy,speed,heading,timestamp}] (≤300)} → same as above + {received, used}
  (low network: send stored points in one request; server sorts by time).
- POST /tracking/signal {busId, tripId?, kind GPS_OFF|GPS_ON|APP_STOPPED, latitude?, longitude?}
- POST /tracking/parking {busId, latitude, longitude, ...} / POST /tracking/parking/stop {busId}  (drive to depot parking after duty)
- POST /crew/tickets {tripId, tickets:[{clientId (unique, made on phone), fromStopId, toStopId, passengers 1-60,
  type REGULAR|CONCESSION|PASS|LUGGAGE|FREE, fare?, issuedAt?, latitude?, longitude?}] (≤500)} → 201 {stored, received, crowd}
  Re-sending a ticket with the same clientId is safe (not counted twice) → queue offline and retry.
- GET /crew/trip/:tripId/tickets → {tickets[], crowd}
- POST /crew/crowd {tripId, delta ±1..60} → {crowd}  (pass holders / people without ticket)
- POST /crew/driving-events {tripId, events:[{type HARSH_BRAKE|HARSH_ACCEL, value(m/s²), speedKmh, latitude, longitude, at}]} → 201
- POST /crew/sos {busId?, latitude?, longitude?, note?};  POST /crew/delay {busId, kind TRAFFIC|BREAKDOWN|LATE|OTHER, minutes?, note?}
- GET /crew/trips → {trips:[{bus_number, route_number, route_name, direction, status, start_time, end_time, distance_meters, peak_onboard, passengers, crew_role}]}
- crowd object: {tripId, busId, onboard, seats, capacity, level, levelText, passengersToday, tickets, adjust, peak}

## Passenger app (role PASSENGER; the GET search endpoints also work for any role)
- GET /passenger/home → {passenger{id,name,email,phone,alarm_style,notifications_enabled}, watches:[watch + bus(live)], unread}
- GET /passenger/stops?q=&lat=&lng= → {stops:[{stop_name, latitude, longitude, routes}]} (unique names; nearest first with lat/lng)
- GET /passenger/search?from=<stop name>&to=<stop name> → {results:[{route{id,name,number,type,start,destination}, direction,
  from{id,name}, to{id,name}, stopsBetween, minutesBetween, liveBuses:[liveBus + etaToFrom{seconds,meters,expectedAt}], nextDepartures:[{scheduleId, departure, atStop, busId}]}]}
- GET /passenger/bus-by-number?number= → {buses: liveBus[]}
- GET /passenger/bus/:busId → {bus: liveBus, route: {…, path, stops[] (stored UP order; reverse for DOWN)}}
- liveBus: {id, busNumber, busType, routeId, routeName, routeNumber, running, tripId, direction, status,
  position{latitude, longitude, heading, speedKmh, at, source}|null, eta|null, crowd{onboard,seats,capacity,level,levelText}|null,
  message{kind,minutes,text,at}|null, isSimulation}
  eta: {nextStop, destination, stops:[{stopId, stopName, stopOrder, passed, remainingMeters, etaSeconds, expectedAt}], estimated, staleSeconds, unreliable?}
  → when `estimated` is true show "Estimated · last update N min ago" (bus in low network area).
- POST /passenger/watch {busId, boardingStopId?, destinationStopId?, mode WAITING|ONBOARD, alertMinutes 1-60, alertKm 0.5-10} → 201 {watch}
  (one active alert per passenger; new one replaces old). watch: {id, bus_id, bus_number, route_id, route_name, route_number, trip_id,
  boarding_stop_id, boarding_stop_name, destination_stop_id, destination_stop_name, mode, alert_minutes, alert_km, share_token, share_expires_at, active, ...}
- PUT /passenger/watch/:id {mode?, boardingStopId?, destinationStopId?, alertMinutes?, alertKm?} → {watch}; DELETE /passenger/watch/:id → 204
- POST /passenger/watch/:id/share → {token, expiresAt}. Public link = `<ADMIN_PORTAL_URL>/share/<token>` (admin portal page, no login).
- POST /passenger/sos {watchId?, busId?, latitude?, longitude?, note?} → {ok, alertId, message}
- POST /passenger/location {watchId, latitude, longitude, accuracy, speed?, heading?, timestamp?} → {accepted, used}
  Only when watch mode ONBOARD: backup location if crew phone is silent. Send every ~30-60 s while on board, app in foreground only.
- POST /lost-items {busId? | busNumber?, travelDate? YYYY-MM-DD, item, description?, contactPhone?} → 201 {item}; GET /lost-items/mine → {items}
  item.status OPEN | FOUND | RETURNED | CLOSED, admin_note.
- GET /public/share/:token (NO auth) → {passengerName, active, expiresAt, boardingStop, destinationStop, destinationStopId, bus: liveBus | {busNumber, running:false}, route{name, number, path, stops[{id,name,latitude,longitude,order}]}}

## Admin portal (ADMIN; TRANSPORT = depot staff, read-only)
- GET /dashboard/stats → {stats{total_buses, active_buses, offline_buses, todays_trips, active_trips, total_passengers, active_crew,
  passengers_today, onboard_now, passengers_tracking, open_lost_items, open_alerts}}
- Buses: GET/POST/PUT/DELETE /buses (fields bus_number, registration_number, bus_type, seats, capacity, depot, status, route_id (default route), driver_id (optional)).
  Bus rows also have route_number, active_trip_*, location_source, location_received_at, parking_*.
- Routes: GET/POST/PUT/DELETE /routes (route_name, route_number, route_type, description, start_location, destination, path, active).
  Stops: /stops (stop_name, latitude, longitude, stop_order, geofence_radius, minutes_from_start). POST /routes/:id/stops/bulk
  {stops:[{stop_name, latitude, longitude, minutes_from_start? | estimated_time? "HH:MM"}], removeMissing?} (route sheet import).
  POST /routes/:id/generate-path.
- Timetable: GET /routes/:id/schedules → {schedules:[{id, route_id, direction, departure_time "HH:MM:SS", bus_id, bus_number, active}]};
  POST /routes/:id/schedules {direction, departure_time "HH:MM", bus_id?, active?}; PUT /schedules/:id; DELETE /schedules/:id.
- Crew: GET/POST/PUT /drivers (name, email, phone, password, employee_id (staff ID), license_number, status, crew_role DRIVER|CONDUCTOR, depot).
- Passengers: GET /passengers?q= → {passengers:[{id,name,email,phone,is_active,created_at,trips_tracked,last_used}]}; PUT /passengers/:id {is_active}.
- Today board: GET /ops/today?direction=UP|DOWN (optional) → {day, settings, departures:[{key, scheduleId, routeId, routeNumber, routeName,
  from, to, direction, departure, busId, busNumber, trip{id,status,startTime,endTime,isSimulation}|null, crew[{name,role,phone}],
  startLateMinutes, lateMinutes, lateStopName, lastLocation{latitude,longitude,time,source}, crowd, counts{routeChanges,longStops,locationOff,late},
  stops[{id,name,order,scheduledAt,arrivedAt,expectedAt,passed,lateMinutes}]}]}
- Trip logs: GET /ops/logs?date&busId&type, GET /ops/logs/:id (unchanged from college version; bus_id may be null for NOT_STARTED, then route).
- Alerts: GET /alerts, PATCH /alerts/:id/resolve, POST /alerts/resolve-all. Types: SOS, PASSENGER_SOS, BREAKDOWN, OVERSPEED, HARSH_DRIVING,
  BUS_OFFLINE, ROUTE_DEVIATION, LATE, LONG_STOP, LOCATION_OFF, NOT_STARTED, NOT_PARKED. Alert has latitude/longitude, user_id (passenger SOS).
- Lost items: GET /lost-items?status= → {items:[{…, passenger_name, passenger_phone, passenger_email, route_name, route_number}]};
  PUT /lost-items/:id {status?, adminNote?} (passenger gets a notification).
- Reports: GET /reports/monthly?month=YYYY-MM (adds up_trips, down_trips, passengers, peak_onboard per bus & totals);
  GET /reports/behaviour?month= → {drivers:[{crew_id,name,staff_id,crew_role,depot,trips,distance_km,overspeed,harsh_brake,harsh_accel,top_speed,events,events_per_100km,score,rating GOOD|FAIR|POOR}]};
  GET /reports/crowd?month= → {routes:[{route_id,route_number,route_name,trips,passengers,avg_onboard,peak_onboard,avg_occupancy_pct}], hours:[{hour,avg_onboard,peak_onboard}]}
- Settings: GET/PUT /ops/settings {lateAlertMinutes, longStopMinutes, offRouteAlertKm, offRouteAlertBothWays}; GET/PUT /settings/alerts (speed limits).
- Team: /team (ADMIN and TRANSPORT accounts) unchanged.

## Socket.IO (same JWT)
- emit `bus:subscribe {busId}` (ack {ok, location, eta}) / `bus:unsubscribe`.
- Server events: `bus:location` (payload has busId, latitude, longitude, speedKmh, heading, timestamp, source, crowd, eta, lateMinutes, offRoute, isSimulation),
  `bus:status`, `bus:crowd` (crowd object), `bus:message` {busId, kind, minutes, text, at}, `trip:started`, `trip:completed`,
  `notification:new`, admin-only: `admin:alert`, `admin:sos` (kind 'PASSENGER' adds passengerName/passengerPhone), `ops:event`, `bus:parking`, `lost:new`, `trip:crew`.

## Demo data (npm run db:seed:demo, password Demo@12345)
admin demo.admin@busmate.local · driver DEMO-DRV-01 · conductor DEMO-CON-01 · passenger 9000000009.
Route 57 Redhills–Broadway (town, 9 stops), Route 157 Chennai CMBT–Vellore (mofussil). Buses DEMO TN 01 N 1057, DEMO TN 01 N 2057, DEMO TN 23 N 0157.

// End-to-end check of the government-bus flows against a REAL PostgreSQL database, through the
// real HTTP API (Express app in this process). Not part of `npm test` because it needs a database.
//
//   createdb busmate_e2e
//   DATABASE_URL=postgres://user:pass@localhost:5432/busmate_e2e DATABASE_SSL=false node test/e2e/government.e2e.js
//
// The database must be EMPTY: the script applies the migrations itself.
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'e2e-secret-e2e-secret-e2e-secret-0123456';
process.env.DATABASE_SSL = process.env.DATABASE_SSL || 'false';
process.env.APP_TIME_ZONE = 'Asia/Kolkata';

const bcrypt = require('bcryptjs');
const db = require('../../src/config/db');
const { runMigrations } = require('../../src/config/migrations');
const app = require('../../src/app');
const tripState = require('../../src/services/tripState');
const opsService = require('../../src/services/opsService');
const offlineMonitor = require('../../src/services/offlineMonitor');

let base;
let failed = 0;
const ok = (cond, msg, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}${extra ? `  — ${extra}` : ''}`);
  if (!cond) failed += 1;
};
const q = async (sql, p) => (await db.query(sql, p)).rows;

async function call(method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
}

const clock = (minsFromNow) => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(new Date(Date.now() + minsFromNow * 60000));

(async () => {
  await runMigrations(() => {});
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${server.address().port}/api`;

  // ---------- Depot admin sets up a route, timetable, bus and crew ----------
  await q(`INSERT INTO users (name, email, password_hash, role) VALUES ('Depot Admin', 'admin@depot.test', $1, 'ADMIN')`, [await bcrypt.hash('Admin@1234', 10)]);
  const admin = (await call('POST', '/auth/login', null, { identifier: 'admin@depot.test', password: 'Admin@1234' })).body.token;
  ok(!!admin, 'admin logs in');

  const route = (await call('POST', '/routes', admin, {
    route_name: 'Redhills - Broadway', route_number: '57', route_type: 'TOWN', start_location: 'Redhills', destination: 'Broadway',
  })).body.route;
  ok(route && route.route_number === '57', 'admin creates route 57');
  const names = ['Redhills', 'Puzhal', 'Madhavaram', 'Perambur', 'Broadway'];
  const imp = await call('POST', `/routes/${route.id}/stops/bulk`, admin, {
    stops: names.map((n, i) => ({ stop_name: n, latitude: 13.10 + i * 0.02, longitude: 80.2, estimated_time: clock(-3 + i * 5) })),
  });
  ok(imp.status === 200 && imp.body.created === 5, 'route sheet import: 5 stops', JSON.stringify(imp.body.route.stops.map((s) => `${s.stop_name}+${s.minutes_from_start}`)));
  const stops = imp.body.route.stops;
  const S = Object.fromEntries(stops.map((s) => [s.stop_name, s]));

  const noSeats = await call('POST', '/buses', admin, { bus_number: 'TN 01 N 9999', route_id: route.id });
  ok(noSeats.status === 400 && /seats, total capacity, bus type/.test(noSeats.body.error.message), 'a bus cannot get a route before seats, capacity and bus type are entered', noSeats.body.error.message);
  const smallCap = await call('POST', '/buses', admin, { bus_number: 'TN 01 N 9998', seats: 40, capacity: 10, service_class: 'ORDINARY' });
  ok(smallCap.status === 400, 'capacity smaller than the seats is refused');
  const bare = (await call('POST', '/buses', admin, { bus_number: 'TN 01 N 9997' })).body.bus;
  ok((await call('PUT', `/buses/${bare.id}`, admin, { route_id: route.id })).status === 400, 'editing: a route still needs the capacity first');
  await call('DELETE', `/buses/${bare.id}`, admin);
  const bus = (await call('POST', '/buses', admin, { bus_number: 'TN 01 N 1234', seats: 5, capacity: 10, bus_type: 'TOWN', service_class: 'ORDINARY', route_id: route.id })).body.bus;
  ok(bus && bus.seats === 5, 'admin adds bus TN 01 N 1234 (5 seats, 10 capacity for the test)');
  const up = await call('POST', `/routes/${route.id}/schedules`, admin, { direction: 'UP', departure_time: clock(-3), bus_id: bus.id });
  const down = await call('POST', `/routes/${route.id}/schedules`, admin, { direction: 'DOWN', departure_time: clock(-15) });
  ok(up.status === 201 && down.status === 201, 'timetable: UP departure 3 min ago (this bus) and DOWN 15 min ago (no bus)');
  const drv = await call('POST', '/drivers', admin, { name: 'Murugan', email: 'murugan@depot.test', password: 'Driver@123', employee_id: 'TNSTC-D101', crew_role: 'DRIVER', phone: '9000000001' });
  const con = await call('POST', '/drivers', admin, { name: 'Selvi', email: 'selvi@depot.test', password: 'Conductor@1', employee_id: 'TNSTC-C202', crew_role: 'CONDUCTOR', phone: '9000000002' });
  ok(drv.status === 201 && con.status === 201 && con.body.driver.crew_role === 'CONDUCTOR', 'admin adds a driver and a conductor');
  const wrongPlace = await call('PUT', `/buses/${bus.id}`, admin, { driver_id: con.body.driver.id });
  ok(wrongPlace.status === 400, 'a conductor cannot be set as the driver of a bus');
  const crewSet = await call('PUT', `/buses/${bus.id}`, admin, { driver_id: drv.body.driver.id, conductor_id: con.body.driver.id });
  ok(crewSet.status === 200 && crewSet.body.bus.conductor_name === 'Selvi' && crewSet.body.bus.driver_name === 'Murugan', 'admin gives the bus its regular driver and conductor');

  // ---------- Passenger signs up and searches ----------
  const su = await call('POST', '/auth/signup', null, { name: 'Priya R', phone: '+91 98400 12345', email: 'priya@mail.test', password: 'Priya@1234' });
  ok(su.status === 201 && su.body.user.role === 'PASSENGER', 'passenger signs up');
  const dupe = await call('POST', '/auth/signup', null, { name: 'Other', phone: '9840012345', email: 'other@mail.test', password: 'Other@1234' });
  ok(dupe.status === 409, 'same mobile number cannot sign up twice');
  const pax = (await call('POST', '/auth/login', null, { identifier: '9840012345', password: 'Priya@1234' })).body.token;
  ok(!!pax, 'passenger logs in with mobile number');
  const st = await call('GET', '/passenger/stops?q=ramb', pax);
  ok(st.body.stops.some((s) => s.stop_name === 'Perambur'), 'stop search finds Perambur');
  const se = await call('GET', '/passenger/search?from=Puzhal&to=Perambur', pax);
  const r0 = se.body.results[0];
  ok(r0 && r0.direction === 'UP' && r0.minutesBetween === 10 && r0.stopsBetween === 2, 'search Puzhal → Perambur: route 57 UP, 10 min, 2 stops');
  const se2 = await call('GET', '/passenger/search?from=Perambur&to=Puzhal', pax);
  ok(se2.body.results[0] && se2.body.results[0].direction === 'DOWN', 'search the other way gives the DOWN direction');

  // ---------- Crew starts duty by bus number ----------
  const dTok = (await call('POST', '/auth/login', null, { identifier: 'tnstc-d101', password: 'Driver@123' })).body.token;
  const cTok = (await call('POST', '/auth/login', null, { identifier: 'TNSTC-C202', password: 'Conductor@1' })).body;
  ok(!!dTok && cTok.user.crew.crewRole === 'CONDUCTOR', 'driver and conductor log in with staff ID');
  const home = await call('GET', '/crew/home', dTok);
  ok(home.status === 200 && home.body.buses.length === 1 && !home.body.duty, 'crew home lists buses, no duty yet');
  const td = await call('GET', '/crew/today', dTok);
  ok(td.status === 200 && td.body.assigned && td.body.bus.busNumber === 'TN 01 N 1234' && td.body.trips.length === 1 && td.body.trips[0].status === 'NEXT' && td.body.trips[0].minutes === 20 && td.body.trips[0].to === 'Broadway',
    "crew app: today's trips with the time to reach", JSON.stringify(td.body.trips.map((x) => [x.status, x.minutes, x.to])));
  ok((await call('GET', '/crew/today', pax)).status === 403, "passengers cannot open the crew's trips");

  // ---------- Search by bus number "57" and route alarms ----------
  const rl0 = await call('GET', '/passenger/route-live?number=57&stop=Perambur', pax);
  ok(rl0.body.routes.length === 1 && rl0.body.routes[0].running.length === 0 && rl0.body.routes[0].upcoming.some((x) => x.direction === 'UP' && x.busNumber === 'TN 01 N 1234' && x.late),
    'number 57: no bus started yet, the departure is listed as upcoming');
  ok((await call('GET', '/passenger/route-live?number=5', pax)).body.suggestions[0].number === '57', 'number 5: suggests 57');
  ok((await call('GET', '/passenger/route-live?number=%27%3B--', pax)).status === 400, 'an invalid number is refused');
  ok((await call('GET', '/passenger/bus-by-number?number=57', pax)).body.buses[0].routeNumber === '57', 'find bus by "57" works without the TN number');
  const twice = await Promise.all([1, 2, 3].map(() => call('POST', '/passenger/stop-alarms', pax, { stopId: S.Perambur.id, direction: 'UP', alertMinutes: 5 })));
  const al = await call('GET', '/passenger/stop-alarms', pax);
  ok(twice.every((x) => x.status === 201) && al.body.alarms.length === 1 && al.body.alarms[0].stopName === 'Perambur', 'alarm for any 57 bus near Perambur; tapping three times makes one alarm');
  ok((await call('POST', '/passenger/stop-alarms', pax, { stopId: S.Redhills.id, direction: 'UP' })).status === 400, 'no alarm at the stop where buses start');
  ok((await call('POST', '/passenger/stop-alarms', pax, { stopId: 999999, direction: 'UP' })).status === 404, 'alarm for an unknown stop is refused');
  const gone = await call('POST', '/passenger/stop-alarms', pax, { stopId: S.Madhavaram.id, direction: 'UP' });
  ok((await call('DELETE', `/passenger/stop-alarms/${gone.body.alarm.id}`, pax)).status === 204 && (await call('DELETE', '/passenger/stop-alarms/999999', pax)).status === 404, 'alarm removed; removing a wrong one is refused');

  // Passenger waits at Puzhal (alert set before the bus starts); 10-minute "bus coming" alert.
  const ws = await Promise.all([1, 2, 3].map(() => call('POST', '/passenger/watch', pax, { busId: bus.id, boardingStopId: S.Puzhal.id, destinationStopId: S.Perambur.id, alertMinutes: 10, alertKm: 2 })));
  const activeW = (await q('SELECT id FROM passenger_watches WHERE active'))[0];
  const w = ws.find((x) => x.body.watch && String(x.body.watch.id) === String(activeW.id));
  ok((await q('SELECT id FROM passenger_watches WHERE active')).length === 1, 'tapping "Save alert" three times leaves one alert');
  ok(w.status === 201 && !w.body.watch.trip_id, 'passenger sets alert before the bus starts: waiting at Puzhal, getting down at Perambur');
  const FACE = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDVoooriO8//9k='; // tiny JPEG standing in for the driver's selfie
  const notJpeg = await call('POST', '/crew/duty/start', dTok, { busNumber: 'tn-01-n-1234', direction: 'UP', photo: 'iVBORw0KGgoAAAANSUhEUg==' });
  ok(notJpeg.status === 400, 'duty start refuses a photo that is not a JPEG');
  // Double tap on START DUTY: both requests arrive together, one trip must exist.
  const both = await Promise.all([1, 2].map(() => call('POST', '/crew/duty/start', dTok, { busNumber: 'tn-01-n-1234', direction: 'UP', serviceClass: 'ULTRA_DELUXE', isAc: true, photo: FACE, faceCheck: 'OK' })));
  const duty = both.find((x) => x.status === 201) || both[0];
  ok(both.every((x) => x.status === 200 || x.status === 201) && (await q(`SELECT id FROM trips WHERE status = 'ACTIVE'`)).length === 1,
    'double tap on START DUTY gives one trip, no error', both.map((x) => `${x.status} ${x.body.error ? x.body.error.message : ''}`).join(' | '));
  ok(duty.status === 201 && duty.body.trip.status === 'ACTIVE' && duty.body.trip.schedule_id, 'driver starts duty by bus number; matched to the timetable departure');
  const trip = duty.body.trip;
  const join = await call('POST', '/crew/duty/start', cTok.token, { busNumber: 'TN01N1234' });
  const photos = await call('GET', `/trips/${duty.body.trip.id}/photos`, admin);
  ok(photos.status === 200 && photos.body.photos.length >= 1 && photos.body.photos[0].faceCheck === 'OK' && photos.body.photos[0].dataUrl.startsWith('data:image/jpeg;base64,/9j/'),
    "the depot sees the driver's face photo from duty start");
  ok((await call('GET', `/trips/${duty.body.trip.id}/photos`, pax)).status === 403, 'passengers cannot see crew photos');
  ok(duty.body.trip.service_class === 'ULTRA_DELUXE' && duty.body.trip.is_ac === true, 'driver picks the bus type at duty start: AC Ultra Deluxe');
  const cls = await call('GET', `/passenger/bus/${duty.body.trip.bus_id}`, pax);
  ok(cls.body.bus.busClass && cls.body.bus.busClass.label === 'AC Ultra Deluxe', 'passenger sees "AC Ultra Deluxe"', JSON.stringify(cls.body.bus.busClass));
  ok(join.status === 200 && join.body.joined === true && String(join.body.trip.id) === String(trip.id), 'conductor joins the same trip');

  const share = await call('POST', `/passenger/watch/${w.body.watch.id}/share`, pax);
  ok(share.body.token && share.body.token.length > 10, 'share-trip link created');

  // ---------- Bus moves (crew phone): tickets, crowd, alerts ----------
  let t = Date.now() - 100 * 60000;
  const send = (lat, token = dTok, speed = 8) => call('POST', '/tracking/location', token, {
    busId: bus.id, tripId: trip.id, latitude: lat, longitude: 80.2, accuracy: 8, speed, timestamp: (t += 15000),
  });
  let r = await send(13.1);
  ok(r.status === 200 && r.body.accepted && r.body.eta, 'driver location accepted with ETA');
  // Conductor (the app acts as the ticket machine) issues tickets at Redhills.
  const tk = await call('POST', '/crew/tickets', cTok.token, { tripId: trip.id, tickets: [
    { clientId: 'c202-0001', fromStopId: S.Redhills.id, toStopId: S.Madhavaram.id, passengers: 3, latitude: 13.1, longitude: 80.2 },
    { clientId: 'c202-0002', fromStopId: S.Redhills.id, toStopId: S.Broadway.id, passengers: 3 },
  ] });
  ok(tk.status === 201 && tk.body.crowd.onboard === 6 && tk.body.crowd.level === 'HIGH', 'tickets: 6 on board (5 seats) → "Standing only"', tk.body.crowd && tk.body.crowd.levelText);
  const again = await call('POST', '/crew/tickets', cTok.token, { tripId: trip.id, tickets: [{ clientId: 'c202-0001', fromStopId: S.Redhills.id, toStopId: S.Madhavaram.id, passengers: 3 }] });
  ok(again.body.stored === 0 && again.body.crowd.onboard === 6, 'a ticket re-sent after a network drop is not counted twice');
  const adj = await call('POST', '/crew/crowd', cTok.token, { tripId: trip.id, delta: 1 });
  ok(adj.body.crowd.onboard === 7, 'conductor adds a pass holder: 7 on board');

  for (let lat = 13.103; lat <= 13.1195; lat += 0.0035) r = await send(lat);
  const n1 = await q(`SELECT type FROM notifications WHERE user_id = (SELECT id FROM users WHERE email = 'priya@mail.test') ORDER BY id`);
  ok(n1.some((n) => n.type === 'TRIP_STARTED') && n1.some((n) => n.type === 'APPROACHING'), 'passenger got "bus started" and "arriving in ~N min"', n1.map((n) => n.type).join(','));
  r = await send(13.12);
  const n2 = await q(`SELECT type FROM notifications WHERE type = 'REACHED_STOP'`);
  ok(n2.length === 1, 'passenger got "bus has reached your stop" at Puzhal');

  // Passenger boards: on-board mode, destination alarm 2 km before Perambur.
  const onb = await call('PUT', `/passenger/watch/${w.body.watch.id}`, pax, { mode: 'ONBOARD' });
  ok(onb.body.watch.mode === 'ONBOARD', 'passenger switches to "I am on the bus"');
  for (let lat = 13.124; lat <= 13.1405; lat += 0.004) r = await send(lat);
  const crowdAfter = await call('GET', `/passenger/bus/${bus.id}`, pax);
  ok(crowdAfter.body.bus.crowd.onboard === 4, 'after Madhavaram, 3 got down: 4 on board', crowdAfter.body.bus.crowd.levelText);

  // Crew report "how full" instead of tickets: 50 % of capacity 10 = about 5 people, "Filling up".
  const lvl = await call('POST', '/crew/crowd-level', dTok, { tripId: trip.id, percent: 50 });
  ok(lvl.status === 200 && lvl.body.crowd.percent === 50 && lvl.body.crowd.level === 'MEDIUM' && lvl.body.crowd.onboard === 5,
    'driver taps "50%": passengers see 50% · Filling up', JSON.stringify(lvl.body.crowd));
  const badLvl = await call('POST', '/crew/crowd-level', pax, { tripId: trip.id, percent: 50 });
  ok(badLvl.status === 403, 'a passenger cannot set the crowd level');
  const seenLvl = await call('GET', `/passenger/bus/${bus.id}`, pax);
  ok(seenLvl.body.bus.crowd.percent === 50 && seenLvl.body.bus.crowd.levelText === 'Filling up', 'passenger app shows the crew report');
  const full = await call('POST', '/crew/crowd-level', cTok.token, { tripId: trip.id, percent: 100 });
  ok(full.body.crowd.level === 'FULL', 'conductor taps "100%": Full');
  await call('POST', '/crew/crowd-level', cTok.token, { tripId: trip.id, percent: 30 });

  // All-day timetable ("Where is my Train"): every departure with times at each stop, live status for this bus.
  const rl = await call('GET', '/passenger/routes', pax);
  ok(rl.status === 200 && rl.body.routes.some((x) => x.id === route.id && x.departures.UP >= 1), 'route list shows the route with its departures');
  const tt = await call('GET', `/passenger/routes/${route.id}/timetable?direction=UP`, pax);
  ok(tt.status === 200 && tt.body.stops.length === 5 && tt.body.stops[0].minutes === 0 && tt.body.departures.length >= 1, 'timetable lists departures and stop times', JSON.stringify(tt.body.stops && tt.body.stops.map((x) => x.minutes)));
  const runningDep = tt.body.departures && tt.body.departures.find((x) => x.status === 'RUNNING');
  ok(runningDep && runningDep.live && runningDep.live.busId === bus.id && runningDep.live.nextStop && typeof runningDep.live.lateMinutes === 'number',
    'timetable shows the running bus with its next stop and minutes late', runningDep && JSON.stringify({ next: runningDep.live.nextStop, late: runningDep.live.lateMinutes }));
  const ttDown = await call('GET', `/passenger/routes/${route.id}/timetable?direction=DOWN`, pax);
  ok(ttDown.status === 200 && ttDown.body.from === tt.body.to && ttDown.body.stops[ttDown.body.stops.length - 1].minutes === tt.body.route.minutes, 'return direction runs the other way');

  // "Buses near me": standing near Perambur, the bus is coming with an ETA; timetable listed.
  const near = await call('GET', '/passenger/nearby?lat=13.1603&lng=80.2004', pax);
  const n0s = near.body.stops && near.body.stops[0];
  ok(near.status === 200 && n0s && n0s.name === 'Perambur' && n0s.distanceMeters < 100, 'nearby: Perambur is the nearest stop', n0s && `${n0s.name} ${n0s.distanceMeters} m`);
  ok(n0s && n0s.buses.some((x) => x.id === bus.id && x.etaToStop && x.etaToStop.seconds > 0 && x.towards === 'Broadway' && x.crowd.percent === 30),
    'nearby: bus coming to Perambur towards Broadway, with ETA and crowd', JSON.stringify(n0s && n0s.buses.map((x) => [x.busNumber, x.towards, x.etaToStop])));
  for (let lat = 13.143; lat <= 13.1435; lat += 0.003) r = await send(lat);
  await new Promise((res) => setTimeout(res, 600)); // notifications are written in the background
  const routeAlarm = await q(`SELECT title, message FROM notifications WHERE title LIKE '%is near Perambur%'`);
  ok(routeAlarm.length === 1 && (await call('GET', '/passenger/stop-alarms', pax)).body.alarms.length === 0, 'route alarm rang once near Perambur, then switched off', routeAlarm[0] && routeAlarm[0].message);
  const rl1 = await call('GET', '/passenger/route-live?number=57&stop=Broadway', pax);
  const run1 = rl1.body.routes[0].running[0];
  ok(run1 && run1.etaToStop && run1.towards === 'Broadway' && run1.place && run1.place.next === 'Perambur' && !rl1.body.routes[0].upcoming.some((x) => x.direction === 'UP'),
    'number 57 now shows the running bus and where it is', run1 && `${run1.place.text}, ${run1.etaToStop.seconds}s`);
  const rl2 = await call('GET', '/passenger/route-live?number=57&stop=Puzhal', pax);
  ok(rl2.body.routes[0].running[0].passedStop === true, 'a bus that already crossed my stop says so');
  const alarm = await q(`SELECT title FROM notifications WHERE type = 'STOP_ALERT'`);
  ok(alarm.length === 1, 'stop alarm rings ~2 km before Perambur', alarm[0] && alarm[0].title);

  // Public share page (family member, no login).
  const pub = await call('GET', `/public/share/${share.body.token}`, null);
  ok(pub.status === 200 && pub.body.bus.running && pub.body.destinationStop === 'Perambur' && pub.body.passengerName === 'Priya', 'share link shows the live bus, destination and first name only');
  ok((await call('GET', '/public/share/not-a-real-token', null)).status === 404, 'unknown share link → 404');

  // ---------- Low network ----------
  // 1) Crew phone stored points offline and sends them in one batch (out of order on purpose).
  const pts = [3, 1, 2].map((i) => ({ latitude: 13.1435 + i * 0.0015, longitude: 80.2, accuracy: 9, speed: 8, timestamp: t + i * 15000 }));
  t += 45000;
  const batch = await call('POST', '/tracking/batch', dTok, { busId: bus.id, tripId: trip.id, points: pts });
  ok(batch.status === 200 && batch.body.received === 3 && batch.body.used === 3, 'offline batch of 3 points accepted (sorted by time)');
  // 2) Passenger phone is ignored while the crew phone is live...
  const p1 = await call('POST', '/passenger/location', pax, { watchId: w.body.watch.id, latitude: 13.149, longitude: 80.2, accuracy: 10, speed: 8, timestamp: t + 5000 });
  ok(p1.body.accepted && p1.body.used === false, 'passenger GPS not used while crew phone is live');
  // ...and used as backup when crew phone and ticket machine are silent.
  const s1 = await tripState.load(trip.id);
  for (const k of Object.keys(s1.lastSourceAt)) s1.lastSourceAt[k] = Date.now() - 60_000;
  const p2 = await call('POST', '/passenger/location', pax, { watchId: w.body.watch.id, latitude: 13.15, longitude: 80.2, accuracy: 10, speed: 8, timestamp: t + 10000 });
  const live = await q('SELECT source FROM live_locations WHERE bus_id = $1', [bus.id]);
  ok(p2.body.used === true && live[0].source === 'PASSENGER', 'passenger GPS used as backup when crew phone is silent');
  // 3) Passengers see an estimated ETA that keeps counting down while the bus is silent.
  await q(`UPDATE live_locations SET received_at = now() - interval '3 minutes' WHERE bus_id = $1`, [bus.id]);
  const est = await call('GET', `/passenger/bus/${bus.id}`, pax);
  ok(est.body.bus.eta && est.body.bus.eta.estimated === true && est.body.bus.eta.staleSeconds >= 170, 'silent bus: ETA marked "estimated" and counted down');
  // 4) Offline monitor marks the bus offline after 3 min without updates, keeps last location.
  await q(`UPDATE live_locations SET received_at = now() - interval '4 minutes' WHERE bus_id = $1`, [bus.id]);
  await offlineMonitor.check();
  const off = await q(`SELECT type FROM alerts WHERE type = 'BUS_OFFLINE'`);
  ok(off.length === 1, 'bus marked offline after 3 min silence (last location kept)');
  await send(13.152); // back online

  // Location switched off: depot told at once, and again after 10 minutes.
  await call('POST', '/tracking/signal', dTok, { busId: bus.id, tripId: trip.id, kind: 'GPS_OFF' });
  await opsService.checkLocationStillOff();
  const off1 = (await q(`SELECT 1 FROM alerts WHERE type = 'LOCATION_OFF'`)).length;
  await q(`UPDATE trip_events SET started_at = now() - interval '11 minutes' WHERE type = 'LOCATION_OFF' AND ended_at IS NULL`);
  await opsService.checkLocationStillOff(); await opsService.checkLocationStillOff();
  const off2 = await q(`SELECT message FROM alerts WHERE type = 'LOCATION_OFF' ORDER BY id`);
  ok(off2.length === off1 + 1 && /still OFF/.test(off2[off2.length - 1].message), 'location off for 10 minutes: one more depot alert to call the crew', off2[off2.length - 1].message);
  await call('POST', '/tracking/signal', dTok, { busId: bus.id, tripId: trip.id, kind: 'GPS_ON' });

  // ---------- Safety ----------
  const brake = await call('POST', '/crew/driving-events', dTok, { tripId: trip.id, events: [{ type: 'HARSH_BRAKE', value: 5.2, speedKmh: 38, latitude: 13.152, longitude: 80.2 }] });
  ok(brake.status === 201 && (await q(`SELECT 1 FROM alerts WHERE type = 'HARSH_DRIVING'`)).length === 1, 'sudden braking recorded and depot alerted');
  t += 15000;
  await call('POST', '/tracking/location', dTok, { busId: bus.id, tripId: trip.id, latitude: 13.153, longitude: 80.2, accuracy: 8, speed: 25, timestamp: t });
  await new Promise((r) => setTimeout(r, 200)); // saved in the background
  ok((await q(`SELECT 1 FROM driving_events WHERE type = 'OVERSPEED'`)).length === 1, 'overspeed (90 km/h > limit) logged for the behaviour report');
  const dl = await call('POST', '/crew/delay', dTok, { busId: bus.id, kind: 'BREAKDOWN', minutes: 20, note: 'Tyre puncture' });
  await new Promise((r) => setTimeout(r, 500)); // notifications are sent in the background
  const dn = await q(`SELECT 1 FROM notifications WHERE type = 'DELAY'`);
  ok(dl.status === 200 && dn.length === 1 && (await q(`SELECT 1 FROM alerts WHERE type = 'BREAKDOWN'`)).length === 1, 'breakdown: passengers notified, depot alerted');
  const sos = await call('POST', '/passenger/sos', pax, { watchId: w.body.watch.id, latitude: 13.153, longitude: 80.2, note: 'Help' });
  const sa = await q(`SELECT message, user_id FROM alerts WHERE type = 'PASSENGER_SOS'`);
  ok(sos.status === 200 && sa.length === 1 && sa[0].message.includes('Priya R') && sa[0].message.includes('TN 01 N 1234'), 'passenger SOS reaches the depot with name, phone, bus and location');

  // ---------- Lost item ----------
  const lost = await call('POST', '/lost-items', pax, { busNumber: 'TN 01 N 1234', item: 'Black bag', description: 'Left on the last seat' });
  ok(lost.status === 201 && lost.body.item.bus_id, 'passenger reports a lost item (bus found by number)');
  const ll = await call('GET', '/lost-items?status=OPEN', admin);
  const upd = await call('PUT', `/lost-items/${lost.body.item.id}`, admin, { status: 'FOUND', adminNote: 'At Broadway depot office' });
  const ln = await q(`SELECT message FROM notifications WHERE type = 'LOST_ITEM'`);
  ok(ll.body.items.length === 1 && upd.body.item.status === 'FOUND' && ln.length === 1, 'depot marks it FOUND; passenger is notified');

  // ---------- Depot views ----------
  await opsService.checkNotStarted(await opsService.getSettings());
  ok((await q(`SELECT 1 FROM alerts WHERE type = 'NOT_STARTED'`)).length === 0, '"not started" alerts are off by default');
  const on = await call('PUT', '/ops/settings', admin, { notStartedAlerts: true });
  ok(on.status === 200 && on.body.notStartedAlerts === true, 'admin switches on "not started" alerts');
  await opsService.checkNotStarted(await opsService.getSettings());
  const ns = await q(`SELECT message FROM alerts WHERE type = 'NOT_STARTED'`);
  ok(ns.length === 1 && ns[0].message.includes('down departure'), 'timetable DOWN departure with no bus → "not started" alert', ns[0] && ns[0].message);
  const today = await call('GET', '/ops/today', admin);
  const row = today.body.departures.find((d) => d.trip && String(d.trip.id) === String(trip.id));
  ok(today.status === 200 && today.body.departures.length === 2 && row && row.crew.length === 2 && row.stops.length === 5, 'Today board: 2 departures, running one shows both crew and 5 stops', `late at ${row && row.lateStopName}: ${row && row.lateMinutes} min`);
  const stats = await call('GET', '/dashboard/stats', admin);
  ok(stats.body.stats.total_passengers === 1 && stats.body.stats.passengers_today === 6 && stats.body.stats.open_lost_items === 0, 'dashboard numbers', JSON.stringify({ onboard: stats.body.stats.onboard_now, tracking: stats.body.stats.passengers_tracking }));
  const pl = await call('GET', '/passengers', admin);
  ok(pl.body.passengers.length === 1 && pl.body.passengers[0].trips_tracked === 3, 'passengers list');

  // ---------- End of duty ----------
  const cEnd = await call('POST', '/crew/duty/end', cTok.token, { tripId: trip.id });
  ok(cEnd.body.ended === false, 'conductor ends duty: trip continues with the driver');
  const ends = await Promise.all([1, 2].map(() => call('POST', '/crew/duty/end', dTok, { tripId: trip.id })));
  ok(ends.every((x) => x.status < 500), 'double END does not crash', ends.map((x) => x.status).join(','));
  const dEnd = ends.find((x) => x.status === 200 && x.body.ended) || ends[0];
  ok(dEnd.body.ended === true && dEnd.body.trip.status === 'COMPLETED', 'driver ends duty: trip completed');
  const wa = await q('SELECT active FROM passenger_watches');
  ok(wa.every((x) => !x.active), 'passenger alerts end with the trip');
  const pub2 = await call('GET', `/public/share/${share.body.token}`, null);
  ok(pub2.body.active === false && pub2.body.bus.running === false, 'share link now says the trip is over');

  const month = new Date().toISOString().slice(0, 7);
  const rep = await call('GET', `/reports/monthly?month=${month}`, admin);
  ok(rep.body.totals.passengers === 6 && rep.body.totals.up_trips === 1 && rep.body.totals.on_time_pct === 100, 'monthly report: 1 UP trip, 6 passengers, on time', JSON.stringify({ emergencies: rep.body.totals.emergencies }));
  const beh = await call('GET', `/reports/behaviour?month=${month}`, admin);
  const m = beh.body.drivers.find((x) => x.staff_id === 'TNSTC-D101');
  ok(m && m.overspeed === 1 && m.harsh_brake === 1 && m.score != null, 'driver behaviour report', m && `${m.events} events, score ${m.score} (${m.rating})`);
  const cr = await call('GET', `/reports/crowd?month=${month}`, admin);
  ok(cr.body.routes[0].passengers === 6 && cr.body.routes[0].peak_onboard >= 7 && cr.body.hours.length >= 1, 'crowd report: passengers, peak on board, busiest hours');
  const mine = await call('GET', '/crew/trips', dTok);
  ok(mine.body.trips[0].passengers === 6, "crew app 'My duties' shows passengers carried");

  // ---------- Access control ----------
  ok((await call('GET', '/passengers', pax)).status === 403, 'passenger cannot open admin lists');
  ok((await call('POST', '/crew/tickets', pax, { tripId: trip.id, tickets: [{ clientId: 'x0000001' }] })).status === 403, 'passenger cannot issue tickets');
  ok((await call('POST', '/passenger/watch', dTok, { busId: bus.id, boardingStopId: S.Puzhal.id })).status === 403, 'crew cannot use passenger alerts');

  // ---------- Security and validation ----------
  const weak = await call('POST', '/auth/signup', null, { name: 'Weak', phone: '9840099999', email: 'weak@mail.test', password: 'aaaaaaaa' });
  ok(weak.status === 400, 'sign-up refuses a weak password (no number)');
  const badPhone = await call('POST', '/auth/signup', null, { name: 'Bad', phone: '12345', email: 'bad@mail.test', password: 'Good@1234' });
  ok(badPhone.status === 400, 'sign-up refuses an invalid mobile number');
  const busesPax = await call('GET', '/buses', pax);
  ok(busesPax.status === 200 && busesPax.body.buses.every((b) => !('driver_phone' in b) && !('parking_latitude' in b)),
    'passengers do not get crew phone numbers or depot parking from the bus list');
  const busesAdmin = await call('GET', '/buses', admin);
  ok(busesAdmin.body.buses.some((b) => 'driver_phone' in b), 'the depot still sees crew phone numbers');
  const forged = await call('GET', '/passenger/home', pax.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')));
  ok(forged.status === 401, 'a tampered login token is rejected');
  const injection = await call('GET', `/passenger/stops?q=${encodeURIComponent("' OR 1=1 --")}`, pax);
  ok(injection.status === 200 && Array.isArray(injection.body.stops) && injection.body.stops.length === 0, 'SQL-like search text is treated as plain text');
  const tooBig = await call('POST', '/lost-items', pax, { busNumber: 'x', item: 'a'.repeat(5000) });
  ok(tooBig.status === 400, 'over-long input is refused');
  // The depot disables Priya's account: her existing login stops working at once.
  const priyaTok = su.body.token;
  ok((await call('GET', '/passenger/home', priyaTok)).status === 200, 'Priya is logged in');
  const disable = await call('PUT', `/passengers/${su.body.user.id}`, admin, { is_active: false });
  ok(disable.status === 200, 'depot disables an account');
  const after = await call('GET', '/passenger/home', priyaTok);
  ok(after.status === 401 && after.body.error.code === 'SESSION_ENDED', 'a disabled account is logged out immediately', after.body.error && after.body.error.code);
  const relog = await call('POST', '/auth/login', null, { identifier: '9840012345', password: 'Priya@1234' });
  ok(relog.status === 403, 'and cannot log in again');

  server.close();
  await db.pool.end();
  console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll checks passed.');
  process.exit(failed ? 1 : 0);
})().catch(async (e) => {
  console.error('CRASH', e);
  process.exit(1);
});

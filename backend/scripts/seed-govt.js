// Government long-distance network: TNSTC (Tirupati - Chennai routes 200 and 201) and SETC
// (Bengaluru, Trichy, Madurai, Nagercoil, Coimbatore), with timetables both ways, the bus type of
// each departure (Ordinary / Express / Deluxe / Ultra Deluxe / Sleeper, AC or Non-AC), buses and crew.
// Stop positions are the bus stands / main stops; road lines come from OSRM.
//
//   npm run db:seed:govt            -> REPLACES all routes, buses, trips, alerts (keeps admin accounts)
//
// Timings come from published TNSTC / SETC timetables (see ROUTES); the depot can edit them in the
// admin portal (Routes -> Timetable).
const bcrypt = require('bcryptjs');
const db = require('../src/config/db');
const roadRouteService = require('../src/services/roadRouteService');

const PASSWORD = process.env.CREW_PASSWORD || 'Demo@12345';

// Termini and shared stops: [name, lat, lng]
const P = {
  cmbt: ['Koyambedu (CMBT)', 13.0681, 80.2055],
  kcbt: ['Kilambakkam (KCBT)', 12.8722, 80.0806],
  tirupati: ['Tirupati (Central Bus Station)', 13.6280, 79.4230],
  renigunta: ['Renigunta', 13.6370, 79.5100],
  poonamallee: ['Poonamallee', 13.0473, 80.0945],
  sriperumbudur: ['Sriperumbudur', 12.9675, 79.9419],
  melmaruvathur: ['Melmaruvathur', 12.4290, 79.8320],
  tindivanam: ['Tindivanam', 12.2340, 79.6550],
  villupuram: ['Viluppuram', 11.9401, 79.4861],
  ulundurpet: ['Ulundurpet', 11.6880, 79.2880],
  perambalur: ['Perambalur', 11.2342, 78.8807],
  trichy: ['Tiruchirappalli (Central)', 10.7990, 78.6820],
  madurai: ['Madurai (Mattuthavani)', 9.9433, 78.1564],
  vellore: ['Vellore', 12.9346, 79.1390],
  walajapet: ['Walajapet', 12.9248, 79.3664],
  salem: ['Salem (New Bus Stand)', 11.6750, 78.1420],
};
const S = (stop, minutes) => [...stop, minutes];

// Departure lists: d(times, class, ac) -> [[time, class, ac], ...]
const d = (times, sc, ac = false) => times.map((t) => [t, sc, ac]);
const ORD = 'ORDINARY', EXP = 'EXPRESS', DLX = 'DELUXE', UD = 'ULTRA_DELUXE', SLP = 'SLEEPER';

// Timings: TNSTC / SETC timetables published on tickettogetlost.com (Tirupathi bus stand, Chennai
// Koyambedu / Madhavaram, Kilambakkam KCBT pages) and tnstc.in. Where only one direction was published,
// the return uses the same pattern. The depot should check them against the official timetable.
const ROUTES = [
  // ---------------- TNSTC: Tirupati <-> Chennai ----------------
  {
    number: '200', operator: 'TNSTC', name: 'Tirupati - Koyambedu (via Tada, Gummidipoondi)', type: 'MOFUSSIL',
    depot: 'TNSTC Villupuram Division (Chennai - Tirupati)', reg: 'TN 23 N 200',
    stops: [
      S(P.tirupati, 0), S(P.renigunta, 20), S(['Srikalahasti', 13.7499, 79.6984], 50), S(['Varadaiahpalem', 13.5916, 79.9322], 85),
      S(['Tada', 13.5838, 80.0341], 110), S(['Gummidipoondi', 13.4065, 80.1091], 140), S(['Kavaraipettai', 13.3358, 80.1489], 152),
      S(['Red Hills', 13.1916, 80.1847], 185), S(['Madhavaram (MMBT)', 13.1460, 80.2310], 200), S(P.cmbt, 225),
    ],
    // UP = Tirupati -> Koyambedu (published "Tirupathi to Chennai via Tada" timings)
    up: ['04:15', '04:45', '05:30', '09:00', '09:30', '10:00', '10:45', '11:10', '11:30', '12:20', '13:15', '13:45', '14:20',
      '15:00', '15:45', '16:30', '17:30', '18:30', '19:00', '19:30', '20:00', '21:00', '21:30', '22:00', '23:15'],
    // DOWN = Koyambedu -> Tirupati (first 04:20, last 22:05 from Madhavaram; times in between spread out)
    down: ['04:20', '05:00', '05:45', '06:30', '07:30', '08:30', '09:30', '10:30', '11:30', '12:30', '13:30', '14:30', '15:30',
      '16:30', '17:30', '18:30', '19:30', '20:30', '21:15', '22:05'],
    // Ordinary, Deluxe and AC buses share the route: every 4th departure AC, every 3rd Deluxe.
    classFor: (i) => (i % 4 === 3 ? [DLX, true] : i % 3 === 2 ? [DLX, false] : [ORD, false]),
    fleet: [[ORD, false, 5], [DLX, false, 2], [DLX, true, 2]],
  },
  {
    number: '201', operator: 'TNSTC', name: 'Koyambedu - Tirupati (via Thiruvallur, Tiruttani)', type: 'EXPRESS',
    depot: 'TNSTC Villupuram Division (Chennai - Tirupati)', reg: 'TN 23 N 201',
    stops: [
      S(P.cmbt, 0), S(P.poonamallee, 30), S(['Thiruvallur', 13.1430, 79.9070], 65), S(['Tiruttani', 13.1757, 79.6125], 115),
      S(['Nagari', 13.3215, 79.5860], 140), S(['Puttur', 13.4420, 79.5530], 160), S(P.renigunta, 195), S(P.tirupati, 215),
    ],
    upTimes: [
      ...d(['01:30', '05:40', '06:00', '07:15', '07:45', '08:00', '08:15', '10:00', '10:40', '11:00', '11:20', '12:20', '12:50', '13:20',
        '13:40', '14:00', '14:40', '15:20', '15:30', '16:00', '17:00', '17:15', '17:40', '18:00', '18:20', '20:15', '20:40', '21:00',
        '22:25', '22:45', '23:10', '23:20'], EXP),
      ...d(['04:30', '05:00', '06:45', '09:10', '09:20', '11:45', '12:30', '12:45', '13:00', '13:30', '14:10', '15:00', '15:40', '16:45',
        '18:45', '19:10', '22:30'], DLX, true),
    ],
    downTimes: d(['03:30', '04:00', '04:20', '04:40', '05:20', '06:00', '06:20', '06:40', '07:30', '08:00', '08:40', '09:00', '09:40',
      '10:00', '10:20', '10:40', '11:00', '11:20', '11:40', '12:00', '12:20', '12:40', '13:00', '13:20', '13:40', '14:00', '14:20',
      '15:00', '15:20', '15:40', '16:00', '16:20', '16:40', '17:00', '17:20', '18:00', '18:20', '18:40', '19:00', '19:20', '19:40',
      '20:00', '20:20', '20:40', '21:00', '21:20', '21:40', '22:00', '22:20', '22:40', '23:10'], EXP)
      .map((x, i) => (i % 3 === 1 ? [x[0], DLX, true] : x)),
    fleet: [[EXP, false, 7], [DLX, true, 4]],
  },

  // ---------------- SETC: long distance ----------------
  {
    number: '831', operator: 'SETC', name: 'Koyambedu (CMBT) - Bengaluru', type: 'DELUXE', depot: 'SETC Chennai', reg: 'TN 01 AN 831',
    stops: [
      S(P.cmbt, 0), S(P.poonamallee, 30), S(P.sriperumbudur, 55), S(P.walajapet, 150), S(P.vellore, 185),
      S(['Ambur', 12.7916, 78.7166], 235), S(['Vaniyambadi', 12.6824, 78.6198], 255), S(['Krishnagiri', 12.5196, 78.2135], 310),
      S(['Hosur', 12.7400, 77.8253], 370), S(['Electronic City', 12.8452, 77.6602], 400), S(['Bengaluru (Majestic)', 12.9767, 77.5713], 440),
    ],
    upTimes: [...d(['06:00', '08:00', '10:00', '21:00', '22:00'], UD), ...d(['13:30', '22:30'], SLP, true)],
    downTimes: [...d(['06:00', '08:30', '10:30', '21:00', '22:00'], UD), ...d(['12:30', '22:30'], SLP, true)],
    fleet: [[UD, false, 3], [SLP, true, 2]],
  },
  {
    number: '123', operator: 'SETC', name: 'Kilambakkam (KCBT) - Tiruchirappalli', type: 'DELUXE', depot: 'SETC Chennai', reg: 'TN 01 AN 123',
    stops: [
      S(P.kcbt, 0), S(P.melmaruvathur, 65), S(P.tindivanam, 100), S(P.villupuram, 130), S(P.ulundurpet, 170),
      S(P.perambalur, 235), S(['Samayapuram', 10.9220, 78.7400], 275), S(P.trichy, 300),
    ],
    upTimes: [
      ...d(['04:30', '05:30', '06:30', '07:30', '09:00', '09:30', '10:00', '20:00', '21:00', '21:30', '22:00', '22:15', '22:30', '23:00', '23:05'], UD),
      ...d(['10:15', '21:30'], DLX, true),
      ...d(['10:30', '22:45'], SLP),
      ...d(['21:45', '22:10', '22:30', '22:50', '23:05', '23:25', '23:30', '23:50'], SLP, true),
    ],
    fleet: [[UD, false, 6], [DLX, true, 1], [SLP, false, 1], [SLP, true, 4]],
  },
  {
    number: '137', operator: 'SETC', name: 'Kilambakkam (KCBT) - Madurai', type: 'DELUXE', depot: 'SETC Chennai', reg: 'TN 01 AN 137',
    stops: [
      S(P.kcbt, 0), S(P.melmaruvathur, 65), S(P.tindivanam, 100), S(P.villupuram, 130), S(P.ulundurpet, 170),
      S(P.perambalur, 235), S(P.trichy, 300), S(['Melur', 10.0320, 78.3380], 420), S(P.madurai, 450),
    ],
    upTimes: [
      ...d(['04:00', '05:00', '06:00', '18:15', '20:15', '20:30'], UD),
      ...d(['10:00', '21:00', '22:30'], SLP),
      ...d(['09:30', '10:30', '11:00', '11:30', '20:30', '20:45', '21:15', '21:30', '22:00', '22:15'], SLP, true),
    ],
    fleet: [[UD, false, 4], [SLP, false, 2], [SLP, true, 5]],
  },
  {
    number: '198', operator: 'SETC', name: 'Kilambakkam (KCBT) - Nagercoil', type: 'DELUXE', depot: 'SETC Nagercoil', reg: 'TN 01 AN 198',
    stops: [
      S(P.kcbt, 0), S(P.tindivanam, 100), S(P.villupuram, 130), S(P.ulundurpet, 170), S(P.perambalur, 235), S(P.trichy, 300),
      S(P.madurai, 450), S(['Virudhunagar', 9.5850, 77.9570], 520), S(['Kovilpatti', 9.1740, 77.8710], 575),
      S(['Tirunelveli (New Bus Stand)', 8.7139, 77.7567], 640), S(['Nagercoil (Vadasery)', 8.1880, 77.4160], 720),
    ],
    upTimes: [
      ...d(['06:00', '08:00', '11:00', '13:30', '14:45', '15:20', '16:00', '16:30', '16:50', '18:15', '18:45'], UD),
      ...d(['17:30'], DLX, true),
      ...d(['17:00', '17:15'], SLP),
      ...d(['14:00', '15:30', '18:00', '19:00'], SLP, true),
    ],
    fleet: [[UD, false, 6], [DLX, true, 1], [SLP, false, 2], [SLP, true, 3]],
  },
  {
    number: '460', operator: 'SETC', name: 'Kilambakkam (KCBT) - Coimbatore', type: 'DELUXE', depot: 'SETC Coimbatore', reg: 'TN 01 AN 460',
    stops: [
      S(P.kcbt, 0), S(P.tindivanam, 100), S(P.villupuram, 135), S(P.ulundurpet, 180), S(['Kallakurichi', 11.7376, 78.9590], 215),
      S(['Attur', 11.5950, 78.6010], 275), S(P.salem, 360), S(['Sankagiri', 11.4750, 77.8690], 410),
      S(['Perundurai', 11.2750, 77.5880], 480), S(['Avinashi', 11.1920, 77.2690], 535), S(['Coimbatore (Gandhipuram)', 11.0170, 76.9680], 600),
    ],
    upTimes: [
      ...d(['18:00', '20:10', '20:15', '20:30', '20:50', '20:55', '21:15', '21:20', '22:30'], UD),
      ...d(['07:00', '15:45', '19:30', '22:00'], SLP),
      ...d(['09:00', '15:00', '18:15', '19:00', '19:45', '20:15', '20:45', '21:15', '21:30', '22:15', '22:30', '23:15'], SLP, true),
    ],
    downTimes: [
      ...d(['18:00', '19:15', '21:30', '22:30'], UD),
      ...d(['07:00', '15:45', '19:30', '22:00'], SLP),
      ...d(['09:00', '15:00', '18:15', '19:00', '19:45', '20:15', '20:45', '21:15', '21:30', '22:15', '22:30', '23:15'], SLP, true),
    ],
    fleet: [[UD, false, 5], [SLP, false, 2], [SLP, true, 6]],
  },
];

const SEATS = { ORDINARY: [52, 65], EXPRESS: [52, 60], DELUXE: [44, 48], ULTRA_DELUXE: [44, 48], SLEEPER: [30, 30] };
const OLD_TYPE = (sc, ac) => (ac ? 'AC' : sc === 'ORDINARY' ? 'MOFUSSIL' : sc === 'EXPRESS' ? 'EXPRESS' : 'DELUXE');

const FIRST = ['Murugan', 'Senthil', 'Karthik', 'Ravi', 'Arun', 'Saravanan', 'Prakash', 'Vignesh', 'Suresh', 'Ganesh', 'Rajesh', 'Mani', 'Velu', 'Kumar', 'Bala', 'Dinesh'];
const COND = ['Selvi', 'Lakshmi', 'Anand', 'Ramesh', 'Kavitha', 'Muthu', 'Raja', 'Devi', 'Siva', 'Arul', 'Priya', 'Mohan', 'Gopi', 'Sundar', 'Revathi', 'Vasanth'];

async function wipe(client) {
  // Everything operational from the college / demo setup. Admin and depot-staff logins stay.
  await client.query(`TRUNCATE trips, alerts, notifications, live_locations, location_history, trip_stop_events,
    trip_messages, trip_events, trip_crew, tickets, crowd_snapshots, passenger_watches, lost_items, driving_events,
    route_schedules, students RESTART IDENTITY CASCADE`);
  await client.query('DELETE FROM buses');
  await client.query('DELETE FROM stops');
  await client.query('DELETE FROM routes');
  await client.query('DELETE FROM drivers');
  await client.query("DELETE FROM users WHERE role IN ('DRIVER','STUDENT')");
  await client.query("DELETE FROM users WHERE is_demo AND role <> 'ADMIN'");
}

(async () => {
  const routeIds = [];
  const crewList = [];
  try {
    // Few round trips (multi-row inserts): the database can be far away (Neon from India ~250 ms).
    const values = (rows, cols) => {
      const params = [];
      const sql = rows.map((r) => `(${r.map((v) => { params.push(v); return `$${params.length}`; }).join(',')})`).join(',');
      return { sql, params, cols };
    };
    await db.withTransaction(async (client) => {
      await wipe(client);
      const hash = await bcrypt.hash(PASSWORD, 12);
      const crew = []; // [name, staffId, role, phone, depot, demo]
      let phone = 9100000001;
      let n = 0;

      for (const r of ROUTES) {
        const first = r.stops[0][0]; const last = r.stops[r.stops.length - 1][0];
        const hours = Math.round(r.stops[r.stops.length - 1][3] / 6) / 10;
        const routeId = (await client.query(
          `INSERT INTO routes (route_name, route_number, route_type, description, start_location, destination, is_demo)
           VALUES ($1,$2,$3,$4,$5,$6,FALSE) RETURNING id`,
          [r.name, r.number, r.type, `${r.operator} · ${first} to ${last}, about ${hours} h`, first, last])).rows[0].id;
        routeIds.push([routeId, r.number]);
        const st = values(r.stops.map(([name, lat, lng, minutes], i) => [routeId, name, lat, lng, i + 1, 300, minutes]));
        await client.query(`INSERT INTO stops (route_id, stop_name, latitude, longitude, stop_order, geofence_radius, minutes_from_start) VALUES ${st.sql}`, st.params);

        // Fleet: buses of each type, numbered 1..n on the route.
        const fleet = [];
        for (const [sc, ac, count] of r.fleet) for (let k = 0; k < count; k++) fleet.push([sc, ac]);
        const bs = values(fleet.map(([sc, ac], i) => {
          const [seats, cap] = SEATS[sc];
          return [`${r.reg}${i + 1}`, OLD_TYPE(sc, ac), seats, cap, routeId, r.depot, sc, ac];
        }));
        const buses = (await client.query(
          `INSERT INTO buses (bus_number, registration_number, bus_type, seats, capacity, status, route_id, depot, service_class, is_ac, is_demo)
           SELECT v.n, v.n, v.t, v.s::int, v.c::int, 'INACTIVE', v.r::bigint, v.d, v.sc, v.ac::boolean, FALSE
             FROM (VALUES ${bs.sql}) AS v(n, t, s, c, r, d, sc, ac) RETURNING id, bus_number, service_class, is_ac`, bs.params)).rows
          .sort((a, b) => a.bus_number.localeCompare(b.bus_number, 'en', { numeric: true }));
        fleet.forEach((_, i) => {
          n += 1;
          crew.push([`${FIRST[n % FIRST.length]} ${String.fromCharCode(65 + (n % 26))}.`, `D${r.number}${i + 1}`, 'DRIVER', String(phone++), r.depot, false]);
          crew.push([`${COND[n % COND.length]} ${String.fromCharCode(66 + (n % 25))}.`, `C${r.number}${i + 1}`, 'CONDUCTOR', String(phone++), r.depot, false]);
        });

        // Timetable: each departure gets a bus of its own type (round robin within the type).
        const upTimes = r.upTimes || r.up.map((t, i) => [t, ...r.classFor(i)]);
        const downTimes = r.downTimes || (r.down ? r.down.map((t, i) => [t, ...r.classFor(i + 1)]) : upTimes);
        const turn = {};
        const pick = (sc, ac) => {
          const same = buses.filter((b) => b.service_class === sc && b.is_ac === ac);
          const pool = same.length ? same : buses;
          const key = `${sc}:${ac}`;
          turn[key] = (turn[key] || 0) + 1;
          return pool[(turn[key] - 1) % pool.length].id;
        };
        const sched = [];
        for (const [dir, list] of [['UP', upTimes], ['DOWN', downTimes]]) {
          for (const [time, sc, ac] of [...list].sort((a, b) => a[0].localeCompare(b[0]))) sched.push([routeId, dir, time, pick(sc, ac), sc, ac]);
        }
        const sc = values(sched);
        await client.query(
          `INSERT INTO route_schedules (route_id, direction, departure_time, bus_id, service_class, is_ac)
           SELECT v.r::bigint, v.d::trip_direction, v.t::time, v.b::bigint, v.c, v.a::boolean FROM (VALUES ${sc.sql}) AS v(r, d, t, b, c, a)`, sc.params);
      }

      // Testing accounts (flagged DEMO: simulated trips only notify DEMO passengers).
      crew.push(['Test Driver Murugan', 'DEMO-DRV-01', 'DRIVER', '9000000001', 'TNSTC Villupuram Division (Chennai - Tirupati)', true]);
      crew.push(['Test Conductor Selvi', 'DEMO-CON-01', 'CONDUCTOR', '9000000002', 'TNSTC Villupuram Division (Chennai - Tirupati)', true]);
      crew.push(['Test Driver Ravi', 'DEMO-DRV-02', 'DRIVER', '9000000003', 'SETC Chennai', true]);

      const us = values(crew.map(([name, staffId, , ph, , demo]) => [name, `${staffId.toLowerCase()}@crew.busmate.local`, ph, hash, demo]));
      const users = (await client.query(
        `INSERT INTO users (name, email, phone, password_hash, role, is_demo)
         SELECT v.a, v.e, v.p, v.h, 'DRIVER', v.d::boolean FROM (VALUES ${us.sql}) AS v(a, e, p, h, d)
         RETURNING id, email`, us.params)).rows;
      const idByEmail = new Map(users.map((u) => [u.email, u.id]));
      const dr = values(crew.map(([, staffId, role, ph, depot]) => [
        idByEmail.get(`${staffId.toLowerCase()}@crew.busmate.local`), staffId, role === 'DRIVER' ? `TN-DL-${staffId}` : 'N/A', ph, role, depot]));
      await client.query(
        `INSERT INTO drivers (user_id, employee_id, license_number, phone, crew_role, depot)
         SELECT v.u::bigint, v.s, v.l, v.p, v.r, v.d FROM (VALUES ${dr.sql}) AS v(u, s, l, p, r, d)`, dr.params);
      crewList.push(...crew);
      // Each bus gets its regular crew: bus ...2001 -> D2001 and C2001.
      await client.query(`UPDATE buses b SET driver_id = d.id FROM drivers d WHERE d.employee_id = 'D' || substring(b.bus_number from '[0-9]+$')`);
      await client.query(`UPDATE buses b SET conductor_id = d.id FROM drivers d WHERE d.employee_id = 'C' || substring(b.bus_number from '[0-9]+$')`);

      for (const [name, email, role, ph, demo] of [
        ['Test Passenger', 'demo.passenger@busmate.local', 'PASSENGER', '9000000009', true],
        ['Depot Admin', 'demo.admin@busmate.local', 'ADMIN', null, false],
      ]) {
        await client.query(
          `INSERT INTO users (name, email, phone, password_hash, role, is_demo) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, phone = EXCLUDED.phone, password_hash = EXCLUDED.password_hash,
             role = EXCLUDED.role, is_demo = EXCLUDED.is_demo, is_active = TRUE`, [name, email, ph, hash, role, demo]);
      }
    });
    for (const [id, number] of routeIds) {
      const road = await roadRouteService.regenerate(id);
      console.log(road.ok ? `[govt] route ${number}: road line ${road.points} points` : `[govt] route ${number}: ${road.message}`);
    }
    console.log(`[govt] ${ROUTES.length} routes, ${crewList.length} crew. Crew password: ${PASSWORD}`);
    console.log('[govt] staff IDs: D<route><n> = driver, C<route><n> = conductor, e.g. D2001 / C2001 (route 200, bus 1)');
  } catch (err) {
    console.error('[govt] failed:', err.message);
    process.exitCode = 1;
  } finally {
    await db.pool.end();
  }
})();

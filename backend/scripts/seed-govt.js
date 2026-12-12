// Government bus network: Chennai city (MTC) routes and long-distance (TNSTC / SETC) routes from
// Koyambedu (CMBT, north and west) and Kilambakkam (KCBT, south), with timetables both ways,
// buses and crew. Stop positions are the bus stands / main stops; road lines come from OSRM.
//
//   npm run db:seed:govt            -> REPLACES all routes, buses, trips, alerts (keeps admin accounts)
//
// Route numbers and timings are a realistic starting set for the depot to edit in the admin portal
// (Routes -> Timetable); they are not an official TNSTC / SETC timetable.
const bcrypt = require('bcryptjs');
const db = require('../src/config/db');
const roadRouteService = require('../src/services/roadRouteService');

const PASSWORD = process.env.CREW_PASSWORD || 'Demo@12345';

const CMBT = ['Koyambedu (CMBT)', 13.0681, 80.2055];
const KCBT = ['Kilambakkam (KCBT)', 12.8722, 80.0806];
const S = (stop, minutes) => [...stop, minutes];

// [name, lat, lng] reused by several routes
const P = {
  broadway: ['Broadway', 13.0896, 80.2865],
  central: ['Chennai Central', 13.0823, 80.2753],
  poonamallee: ['Poonamallee', 13.0473, 80.0945],
  sriperumbudur: ['Sriperumbudur', 12.9675, 79.9419],
  chengalpattu: ['Chengalpattu', 12.6926, 79.9760],
  tindivanam: ['Tindivanam', 12.2340, 79.6550],
  villupuram: ['Villupuram', 11.9401, 79.4861],
  ulundurpet: ['Ulundurpet', 11.6880, 79.2880],
  trichy: ['Tiruchirappalli (Central)', 10.7990, 78.6820],
  vellore: ['Vellore', 12.9346, 79.1390],
  walajapet: ['Walajapet', 12.9248, 79.3664],
  salem: ['Salem (New Bus Stand)', 11.6750, 78.1420],
  guindy: ['Guindy', 13.0083, 80.2127],
  meenambakkam: ['Meenambakkam', 12.9878, 80.1784],
  pallavaram: ['Pallavaram', 12.9675, 80.1500],
  chromepet: ['Chromepet', 12.9516, 80.1416],
  tambaram: ['Tambaram', 12.9249, 80.1170],
};

const every = (from, to, stepMin) => {
  const out = [];
  const [fh, fm] = from.split(':').map(Number); const [th, tm] = to.split(':').map(Number);
  for (let m = fh * 60 + fm; m <= th * 60 + tm; m += stepMin) out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  return out;
};

const ROUTES = [
  // ---------------- Chennai city (MTC) ----------------
  {
    number: '57', name: 'Redhills - Broadway', type: 'TOWN', depot: 'Redhills Depot (MTC)', seats: 40, cap: 70, busType: 'TOWN',
    stops: [
      S(['Redhills', 13.1916, 80.1847], 0), S(['Puzhal', 13.1588, 80.2045], 8), S(['Retteri', 13.1335, 80.2116], 14),
      S(['Madhavaram Roundtana', 13.1223, 80.2235], 19), S(['Moolakadai', 13.1172, 80.2402], 25), S(['Perambur', 13.1121, 80.2459], 30),
      S(['Vyasarpadi', 13.1007, 80.2592], 37), S(['Basin Bridge', 13.0924, 80.2700], 43), S(P.broadway, 50),
    ],
    up: every('05:30', '21:30', 30), down: every('06:00', '22:00', 30), buses: 4, reg: 'TN 01 N 57',
  },
  {
    number: '21G', name: 'Broadway - Tambaram', type: 'TOWN', depot: 'Tambaram Depot (MTC)', seats: 40, cap: 70, busType: 'TOWN',
    stops: [
      S(P.broadway, 0), S(P.central, 8), S(['Thousand Lights', 13.0590, 80.2545], 18), S(['Teynampet', 13.0449, 80.2483], 24),
      S(['Nandanam', 13.0306, 80.2412], 30), S(['Saidapet', 13.0213, 80.2232], 37), S(P.guindy, 43), S(P.meenambakkam, 52),
      S(P.pallavaram, 60), S(P.chromepet, 66), S(P.tambaram, 78),
    ],
    up: every('05:00', '22:00', 20), down: every('05:30', '22:30', 20), buses: 5, reg: 'TN 01 N 21',
  },
  {
    number: '70', name: 'Koyambedu (CMBT) - Tambaram', type: 'TOWN', depot: 'Tambaram Depot (MTC)', seats: 40, cap: 70, busType: 'TOWN',
    stops: [
      S(CMBT, 0), S(['Vadapalani', 13.0503, 80.2121], 10), S(['Ashok Pillar', 13.0358, 80.2108], 17), S(P.guindy, 27),
      S(['Alandur', 13.0035, 80.2010], 31), S(P.meenambakkam, 40), S(P.pallavaram, 48), S(P.chromepet, 54), S(P.tambaram, 66),
    ],
    up: every('05:15', '22:15', 30), down: every('05:45', '22:45', 30), buses: 4, reg: 'TN 01 N 70',
  },
  {
    number: '102', name: 'Broadway - Kelambakkam (OMR)', type: 'TOWN', depot: 'Adyar Depot (MTC)', seats: 40, cap: 70, busType: 'TOWN',
    stops: [
      S(P.broadway, 0), S(['Mylapore', 13.0336, 80.2665], 20), S(['Adyar', 13.0063, 80.2574], 35), S(['Thiruvanmiyur', 12.9830, 80.2594], 45),
      S(['Perungudi', 12.9653, 80.2461], 55), S(['Thoraipakkam', 12.9370, 80.2337], 65), S(['Sholinganallur', 12.9010, 80.2279], 75),
      S(['Navalur', 12.8459, 80.2265], 90), S(['Siruseri', 12.8240, 80.2230], 97), S(['Kelambakkam', 12.7884, 80.2208], 108),
    ],
    up: every('05:30', '21:30', 30), down: every('06:00', '22:00', 30), buses: 4, reg: 'TN 01 N 102',
  },

  // ---------------- Long distance from Koyambedu (north / west) ----------------
  {
    number: '201', name: 'Koyambedu (CMBT) - Tirupati', type: 'EXPRESS', depot: 'Koyambedu Depot (TNSTC)', seats: 52, cap: 65, busType: 'EXPRESS',
    stops: [
      S(CMBT, 0), S(P.poonamallee, 30), S(['Thiruvallur', 13.1430, 79.9070], 65), S(['Tiruttani', 13.1757, 79.6125], 115),
      S(['Nagari', 13.3215, 79.5860], 140), S(['Puttur', 13.4420, 79.5530], 160), S(['Renigunta', 13.6370, 79.5100], 195),
      S(['Tirupati (Central Bus Station)', 13.6280, 79.4230], 215),
    ],
    up: ['04:30', '05:30', '06:30', '07:30', '09:00', '10:30', '12:00', '14:00', '16:00', '18:00', '20:00', '22:00', '23:30'],
    down: ['04:00', '05:00', '06:00', '07:30', '09:00', '10:30', '12:30', '14:30', '16:30', '18:30', '20:30', '22:30'],
    buses: 6, reg: 'TN 01 AN 201',
  },
  {
    number: '157', name: 'Koyambedu (CMBT) - Vellore', type: 'MOFUSSIL', depot: 'Koyambedu Depot (TNSTC)', seats: 52, cap: 70, busType: 'MOFUSSIL',
    stops: [
      S(CMBT, 0), S(P.poonamallee, 25), S(P.sriperumbudur, 50), S(['Kancheepuram By-pass', 12.8642, 79.7535], 80),
      S(['Kaveripakkam', 12.9028, 79.4693], 120), S(P.walajapet, 140), S(['Ranipet', 12.9272, 79.3330], 148), S(P.vellore, 175),
    ],
    up: every('05:00', '22:00', 60), down: every('05:00', '22:00', 60), buses: 6, reg: 'TN 23 N 157',
  },
  {
    number: '831', name: 'Koyambedu (CMBT) - Bengaluru', type: 'DELUXE', depot: 'Koyambedu Depot (SETC)', seats: 44, cap: 50, busType: 'AC',
    stops: [
      S(CMBT, 0), S(P.poonamallee, 30), S(P.sriperumbudur, 55), S(P.walajapet, 150), S(P.vellore, 185),
      S(['Ambur', 12.7916, 78.7166], 235), S(['Vaniyambadi', 12.6824, 78.6198], 255), S(['Krishnagiri', 12.5196, 78.2135], 310),
      S(['Hosur', 12.7400, 77.8253], 370), S(['Electronic City', 12.8452, 77.6602], 400), S(['Bengaluru (Majestic)', 12.9767, 77.5713], 440),
    ],
    up: ['06:00', '08:00', '10:00', '13:00', '15:00', '21:00', '22:00', '23:00'],
    down: ['06:00', '08:30', '10:30', '13:30', '15:30', '21:00', '22:00', '23:00'],
    buses: 6, reg: 'TN 01 AN 831',
  },

  // ---------------- Long distance from Kilambakkam (south) ----------------
  {
    number: '188', name: 'Kilambakkam (KCBT) - Puducherry', type: 'EXPRESS', depot: 'Kilambakkam Depot (TNSTC)', seats: 52, cap: 65, busType: 'EXPRESS',
    stops: [
      S(KCBT, 0), S(P.chengalpattu, 30), S(['Madurantakam', 12.5106, 79.8857], 55), S(['Melmaruvathur', 12.4290, 79.8320], 70),
      S(P.tindivanam, 100), S(['Puducherry', 11.9340, 79.8250], 150),
    ],
    up: every('04:30', '23:00', 45), down: every('04:30', '23:00', 45), buses: 6, reg: 'TN 01 AN 188',
  },
  {
    number: '123', name: 'Kilambakkam (KCBT) - Tiruchirappalli', type: 'DELUXE', depot: 'Kilambakkam Depot (SETC)', seats: 44, cap: 50, busType: 'DELUXE',
    stops: [
      S(KCBT, 0), S(P.chengalpattu, 30), S(P.tindivanam, 95), S(P.villupuram, 125), S(P.ulundurpet, 165),
      S(['Perambalur', 11.2342, 78.8807], 230), S(['Samayapuram', 10.9220, 78.7400], 270), S(P.trichy, 290),
    ],
    up: ['05:00', '07:00', '09:00', '11:00', '13:00', '15:00', '18:00', '21:00', '22:30', '23:30'],
    down: ['05:00', '07:00', '09:00', '11:00', '13:00', '15:00', '18:00', '21:00', '22:30', '23:30'],
    buses: 6, reg: 'TN 01 AN 123',
  },
  {
    number: '137', name: 'Kilambakkam (KCBT) - Madurai', type: 'AC', depot: 'Kilambakkam Depot (SETC)', seats: 40, cap: 44, busType: 'AC',
    stops: [
      S(KCBT, 0), S(P.chengalpattu, 30), S(P.tindivanam, 95), S(P.villupuram, 125), S(P.ulundurpet, 165),
      S(['Perambalur', 11.2342, 78.8807], 235), S(P.trichy, 300), S(['Viralimalai', 10.6020, 78.5470], 345),
      S(['Melur', 10.0320, 78.3380], 425), S(['Madurai (Mattuthavani)', 9.9433, 78.1564], 455),
    ],
    up: ['07:00', '09:30', '13:00', '19:30', '20:30', '21:30', '22:30'],
    down: ['07:00', '09:30', '13:00', '19:30', '20:30', '21:30', '22:30'],
    buses: 5, reg: 'TN 01 AN 137',
  },
  {
    number: '309', name: 'Kilambakkam (KCBT) - Salem', type: 'EXPRESS', depot: 'Kilambakkam Depot (TNSTC)', seats: 52, cap: 65, busType: 'EXPRESS',
    stops: [
      S(KCBT, 0), S(P.chengalpattu, 30), S(P.tindivanam, 95), S(P.villupuram, 125), S(P.ulundurpet, 165),
      S(['Kallakurichi', 11.7376, 78.9590], 195), S(['Chinnasalem', 11.6340, 78.8730], 210), S(['Attur', 11.5950, 78.6010], 245),
      S(['Vazhapadi', 11.6560, 78.4020], 295), S(P.salem, 330),
    ],
    up: ['05:30', '08:00', '10:30', '13:30', '16:00', '20:00', '22:00', '23:30'],
    down: ['05:30', '08:00', '10:30', '13:30', '16:00', '20:00', '22:00', '23:30'],
    buses: 5, reg: 'TN 30 N 309',
  },
  {
    number: '460', name: 'Salem - Coimbatore', type: 'MOFUSSIL', depot: 'Salem Depot (TNSTC)', seats: 52, cap: 70, busType: 'MOFUSSIL',
    stops: [
      S(P.salem, 0), S(['Sankagiri', 11.4750, 77.8690], 45), S(['Perundurai', 11.2750, 77.5880], 100),
      S(['Avinashi', 11.1920, 77.2690], 140), S(['Coimbatore (Gandhipuram)', 11.0170, 76.9680], 190),
    ],
    up: every('05:00', '22:00', 45), down: every('05:00', '22:00', 45), buses: 5, reg: 'TN 30 N 460',
  },
];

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
        const routeId = (await client.query(
          `INSERT INTO routes (route_name, route_number, route_type, description, start_location, destination, is_demo)
           VALUES ($1,$2,$3,$4,$5,$6,FALSE) RETURNING id`,
          [r.name, r.number, r.type, `${first} to ${last}, about ${Math.round(r.stops[r.stops.length - 1][3] / 60 * 10) / 10} h`, first, last])).rows[0].id;
        routeIds.push([routeId, r.number]);
        const st = values(r.stops.map(([name, lat, lng, minutes], i) => {
          // Bus stands are big: a wider arrival circle at the termini and long-distance stops.
          const radius = r.type === 'TOWN' ? (i === 0 || i === r.stops.length - 1 ? 200 : 150) : 300;
          return [routeId, name, lat, lng, i + 1, radius, minutes];
        }));
        await client.query(`INSERT INTO stops (route_id, stop_name, latitude, longitude, stop_order, geofence_radius, minutes_from_start) VALUES ${st.sql}`, st.params);
        const bs = values(Array.from({ length: r.buses }, (_, i) => [`${r.reg}${i + 1}`, r.busType, r.seats, r.cap, routeId, r.depot]));
        const busIds = (await client.query(
          `INSERT INTO buses (bus_number, registration_number, bus_type, seats, capacity, status, route_id, depot, is_demo)
           SELECT v.n, v.n, v.t, v.s::int, v.c::int, 'INACTIVE', v.r::bigint, v.d, FALSE
             FROM (VALUES ${bs.sql}) AS v(n, t, s, c, r, d) RETURNING id, bus_number`, bs.params)).rows
          .sort((a, b) => a.bus_number.localeCompare(b.bus_number, 'en', { numeric: true })).map((x) => x.id);
        for (let b = 1; b <= r.buses; b++) {
          n += 1;
          crew.push([`${FIRST[n % FIRST.length]} ${String.fromCharCode(65 + (n % 26))}.`, `D${r.number}${b}`, 'DRIVER', String(phone++), r.depot, false]);
          crew.push([`${COND[n % COND.length]} ${String.fromCharCode(66 + (n % 25))}.`, `C${r.number}${b}`, 'CONDUCTOR', String(phone++), r.depot, false]);
        }
        const sched = [];
        let k = 0;
        for (const [dir, times] of [['UP', r.up], ['DOWN', r.down]]) {
          for (const time of times) { sched.push([routeId, dir, time, busIds[k % busIds.length]]); k += 1; }
        }
        const sc = values(sched);
        await client.query(
          `INSERT INTO route_schedules (route_id, direction, departure_time, bus_id)
           SELECT v.r::bigint, v.d::trip_direction, v.t::time, v.b::bigint FROM (VALUES ${sc.sql}) AS v(r, d, t, b)`, sc.params);
      }

      // Testing accounts (flagged DEMO: simulated trips only notify DEMO passengers).
      crew.push(['Test Driver Murugan', 'DEMO-DRV-01', 'DRIVER', '9000000001', 'Koyambedu Depot (TNSTC)', true]);
      crew.push(['Test Conductor Selvi', 'DEMO-CON-01', 'CONDUCTOR', '9000000002', 'Koyambedu Depot (TNSTC)', true]);
      crew.push(['Test Driver Ravi', 'DEMO-DRV-02', 'DRIVER', '9000000003', 'Kilambakkam Depot (TNSTC)', true]);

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
    console.log('[govt] staff IDs: D<route><n> = driver, C<route><n> = conductor, e.g. D2011 / C2011 (route 201, bus 1)');
  } catch (err) {
    console.error('[govt] failed:', err.message);
    process.exitCode = 1;
  } finally {
    await db.pool.end();
  }
})();

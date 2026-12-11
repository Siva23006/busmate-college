// DEMO / SIMULATION seed for government buses. Everything created here is flagged is_demo = TRUE
// and named "DEMO". It is for trying the system before you enter your real depot data.
// Remove it any time with:  npm run db:seed:demo -- --remove
const bcrypt = require('bcryptjs');
const db = require('../src/config/db');
const roadRouteService = require('../src/services/roadRouteService');

const PASSWORD = process.env.DEMO_PASSWORD || 'Demo@12345';

// DEMO coordinates only (approximate points in and around Chennai). Replace with your real stops.
// [name, lat, lng, minutes from the start terminus]
const ROUTES = [
  {
    number: '57', name: 'DEMO Redhills - Broadway', type: 'TOWN', from: 'Redhills', to: 'Broadway',
    stops: [
      ['Redhills', 13.1916, 80.1847, 0], ['Puzhal', 13.1588, 80.2045, 8], ['Retteri', 13.1335, 80.2116, 14],
      ['Madhavaram Roundtana', 13.1223, 80.2235, 19], ['Moolakadai', 13.1172, 80.2402, 25], ['Perambur', 13.1121, 80.2459, 30],
      ['Vyasarpadi', 13.1007, 80.2592, 37], ['Basin Bridge', 13.0924, 80.2700, 43], ['Broadway', 13.0896, 80.2865, 50],
    ],
    // Departures from Redhills (UP) and Broadway (DOWN)
    up: ['06:00', '06:30', '07:00', '07:30', '08:00', '09:00', '10:00', '12:00', '14:00', '16:00', '17:00', '18:00', '19:00'],
    down: ['07:00', '07:45', '08:30', '09:30', '11:00', '13:00', '15:00', '17:00', '18:00', '19:00', '20:00', '21:00'],
    buses: [['DEMO TN 01 N 1057', 'TOWN', 40, 70], ['DEMO TN 01 N 2057', 'TOWN', 40, 70]],
  },
  {
    number: '157', name: 'DEMO Chennai (CMBT) - Vellore', type: 'MOFUSSIL', from: 'Chennai CMBT', to: 'Vellore',
    stops: [
      ['Chennai CMBT', 13.0694, 80.2058, 0], ['Poonamallee', 13.0473, 80.0945, 25], ['Sriperumbudur', 12.9675, 79.9419, 50],
      ['Kancheepuram By-pass', 12.8642, 79.7535, 80], ['Kaveripakkam', 12.9028, 79.4693, 120], ['Walajapet', 12.9248, 79.3664, 140],
      ['Ranipet', 12.9272, 79.3330, 148], ['Vellore', 12.9165, 79.1325, 175],
    ],
    up: ['05:30', '07:00', '09:00', '11:00', '14:00', '17:00', '20:00', '22:30'],
    down: ['05:00', '06:30', '08:30', '11:30', '14:30', '17:30', '21:00'],
    buses: [['DEMO TN 23 N 0157', 'MOFUSSIL', 52, 70]],
  },
];

async function remove(client) {
  await client.query('DELETE FROM buses WHERE is_demo');
  await client.query('DELETE FROM routes WHERE is_demo');
  await client.query('DELETE FROM users WHERE is_demo');
}

(async () => {
  const routeIds = [];
  try {
    await db.withTransaction(async (client) => {
      await remove(client);
      if (process.argv.includes('--remove')) { console.log('[demo] demo data removed'); return; }

      const hash = await bcrypt.hash(PASSWORD, 12);
      const mkUser = async (name, email, role, phone = null) => (await client.query(
        `INSERT INTO users (name, email, phone, password_hash, role, is_demo) VALUES ($1,$2,$3,$4,$5,TRUE) RETURNING id`,
        [name, email, phone, hash, role])).rows[0].id;

      for (const r of ROUTES) {
        const routeId = (await client.query(
          `INSERT INTO routes (route_name, route_number, route_type, description, start_location, destination, is_demo)
           VALUES ($1,$2,$3,'DEMO / SIMULATION route for testing',$4,$5,TRUE) RETURNING id`,
          [r.name, r.number, r.type, r.from, r.to])).rows[0].id;
        routeIds.push(routeId);
        for (let i = 0; i < r.stops.length; i++) {
          const [name, lat, lng, minutes] = r.stops[i];
          await client.query(
            `INSERT INTO stops (route_id, stop_name, latitude, longitude, stop_order, geofence_radius, minutes_from_start)
             VALUES ($1,$2,$3,$4,$5,150,$6)`, [routeId, name, lat, lng, i + 1, minutes]);
        }
        const busIds = [];
        for (const [number, type, seats, capacity] of r.buses) {
          busIds.push((await client.query(
            `INSERT INTO buses (bus_number, registration_number, bus_type, seats, capacity, status, route_id, depot, is_demo)
             VALUES ($1,$2,$3,$4,$5,'INACTIVE',$6,'DEMO Depot',TRUE) RETURNING id`,
            [number, number.replace('DEMO ', ''), type, seats, capacity, routeId])).rows[0].id);
        }
        // Timetable: departures shared out over the route's buses.
        let k = 0;
        for (const [dir, times] of [['UP', r.up], ['DOWN', r.down]]) {
          for (const time of times) {
            await client.query(
              'INSERT INTO route_schedules (route_id, direction, departure_time, bus_id) VALUES ($1,$2,$3,$4)',
              [routeId, dir, time, busIds[k % busIds.length]]);
            k += 1;
          }
        }
      }

      const crew = [
        ['DEMO Driver Murugan', 'demo.driver@busmate.local', 'DEMO-DRV-01', 'DRIVER', '9000000001'],
        ['DEMO Conductor Selvi', 'demo.conductor@busmate.local', 'DEMO-CON-01', 'CONDUCTOR', '9000000002'],
        ['DEMO Driver Ravi', 'demo.driver2@busmate.local', 'DEMO-DRV-02', 'DRIVER', '9000000003'],
      ];
      for (const [name, email, staffId, role, phone] of crew) {
        const uid = await mkUser(name, email, 'DRIVER', phone);
        await client.query(
          `INSERT INTO drivers (user_id, employee_id, license_number, phone, crew_role, depot) VALUES ($1,$2,'DEMO-LICENSE',$3,$4,'DEMO Depot')`,
          [uid, staffId, phone, role]);
      }
      await mkUser('DEMO Passenger', 'demo.passenger@busmate.local', 'PASSENGER', '9000000009');
      await mkUser('DEMO Admin', 'demo.admin@busmate.local', 'ADMIN');
    });
    for (const id of routeIds) {
      // Make the demo routes follow real roads (falls back to straight lines if OSRM is unreachable).
      const road = await roadRouteService.regenerate(id);
      console.log(road.ok ? `[demo] road line for route ${id} generated (${road.points} points)` : `[demo] ${road.message}`);
    }
    if (!process.argv.includes('--remove')) {
      console.log('[demo] DEMO data created (all labeled DEMO). Logins (password for all: %s):', PASSWORD);
      console.log('       admin     : demo.admin@busmate.local');
      console.log('       driver    : DEMO-DRV-01   (conductor: DEMO-CON-01)');
      console.log('       passenger : 9000000009    (or demo.passenger@busmate.local)');
    }
  } catch (err) {
    console.error('[demo] failed:', err.message);
    process.exitCode = 1;
  } finally {
    await db.pool.end();
  }
})();

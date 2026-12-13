// Load test: many buses and passengers using the system at the same time.
//
//   DATABASE_URL=... JWT_SECRET=... node test/load/load.js [buses=40] [passengers=400] [seconds=120]
//
// Needs a database loaded with `npm run db:seed:govt` (it uses the real routes and crew).
// Starts the API in this process on a free port, then:
//   - every bus: crew logs in, starts duty, sends GPS batches every 3 s along its real road line
//     (sped up so buses pass stops and trigger ETAs, crowd and alerts);
//   - every passenger: keeps a live socket on a running bus and, every ~15 s, searches,
//     opens "Buses near me" or the bus page, like a person using the app.
// Prints request latency (p50 / p95 / p99), errors, socket updates and server memory.
const http = require('http');
const { io } = require('socket.io-client');
const app = require('../../src/app');
const db = require('../../src/config/db');
const { initSockets } = require('../../src/sockets');
const { signToken } = require('../../src/middleware/auth');
const offlineMonitor = require('../../src/services/offlineMonitor');

const BUSES = Number(process.argv[2] || 40);
const PASSENGERS = Number(process.argv[3] || 400);
const SECONDS = Number(process.argv[4] || 120);

const stats = new Map(); // name -> { ms: [], errors, codes }
const rec = (name, ms, ok, code) => {
  const s = stats.get(name) || { ms: [], errors: 0, codes: {} };
  s.ms.push(ms);
  if (!ok) { s.errors += 1; s.codes[code] = (s.codes[code] || 0) + 1; }
  stats.set(name, s);
};
const pct = (arr, p) => {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
};

let base;
async function call(name, method, path, token, body) {
  const t0 = performance.now();
  try {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    rec(name, performance.now() - t0, res.ok, res.status);
    return { status: res.status, body: json };
  } catch (e) {
    rec(name, performance.now() - t0, false, 'NET');
    return { status: 0, body: {} };
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = Date.now() + SECONDS * 1000;
const jitter = (ms) => ms * (0.5 + Math.random());

(async () => {
  const server = http.createServer(app);
  initSockets(server);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}/api`;
  offlineMonitor.start && offlineMonitor.start();

  // ---- Data: buses with their road lines, crew, passengers ----
  const { rows: buses } = await db.query(
    `SELECT b.id, b.bus_number, b.route_id, r.path, r.route_number FROM buses b JOIN routes r ON r.id = b.route_id ORDER BY b.id LIMIT $1`, [BUSES]);
  const { rows: crew } = await db.query(`SELECT d.employee_id, d.user_id FROM drivers d WHERE d.crew_role = 'DRIVER'`);
  const crewByStaff = new Map(crew.map((c) => [c.employee_id, c.user_id]));
  for (const b of buses) {
    const last = b.bus_number.split(' ').pop(); // e.g. "2001" = route 200, bus 1
    b.crew_user = crewByStaff.get(`D${b.route_number}${last.slice(b.route_number.length)}`);
  }
  const ready = buses.filter((b) => b.crew_user && b.path);
  const { rows: crewUsers } = await db.query('SELECT id, name, role, token_version FROM users WHERE id = ANY($1)', [ready.map((b) => b.crew_user)]);
  const crewToken = new Map(crewUsers.map((u) => [u.id, signToken(u)]));

  const bcryptHash = '$2a$12$0000000000000000000000000000000000000000000000000000.'; // never used to log in
  await db.query("DELETE FROM users WHERE email LIKE 'load-%@test.local'");
  const { rows: pax } = await db.query(
    `INSERT INTO users (name, email, phone, password_hash, role)
     SELECT 'Load ' || g, 'load-' || g || '@test.local', NULL, $1, 'PASSENGER' FROM generate_series(1, $2) g
     RETURNING id, name, role, token_version`, [bcryptHash, PASSENGERS]);
  const paxTokens = pax.map((u) => signToken(u));
  const { rows: stops } = await db.query('SELECT stop_name, latitude, longitude FROM stops');
  console.log(`[load] ${ready.length} buses, ${pax.length} passengers, ${SECONDS} s`);

  // ---- Buses ----
  const running = [];
  const busLoop = async (b) => {
    const token = crewToken.get(b.crew_user);
    const duty = await call('duty start', 'POST', '/crew/duty/start', token, { busId: b.id, direction: 'UP' });
    if (!duty.body.trip) return;
    const tripId = duty.body.trip.id;
    running.push(b.id);
    const path = typeof b.path === 'string' ? JSON.parse(b.path) : b.path;
    let i = Math.floor(Math.random() * Math.min(200, path.length / 4));
    let n = 0;
    while (Date.now() < until) {
      const points = [];
      for (let k = 0; k < 3 && i < path.length - 1; k++) {
        i = Math.min(path.length - 1, i + 2);
        const [lat, lng] = path[i];
        points.push({ latitude: lat, longitude: lng, speed: 13.9, accuracy: 8, heading: 0, timestamp: Date.now() - (2 - k) * 1000 });
      }
      if (points.length) await call('GPS batch', 'POST', '/tracking/batch', token, { busId: b.id, tripId, points });
      if (++n % 10 === 0) await call('crowd %', 'POST', '/crew/crowd-level', token, { tripId, percent: [10, 30, 50, 70, 80, 100][n % 6] });
      await sleep(jitter(3000));
    }
    await call('duty end', 'POST', '/crew/duty/end', token, { tripId });
  };

  // ---- Passengers ----
  let socketUpdates = 0, socketErrors = 0, socketsOpen = 0;
  const sockets = [];
  const paxLoop = async (token, k) => {
    await sleep(Math.random() * 15000); // people open the app at different moments
    const s = io(base.replace('/api', ''), { auth: { token }, transports: ['websocket'], reconnection: true });
    sockets.push(s);
    s.on('connect', () => { socketsOpen += 1; });
    s.on('connect_error', () => { socketErrors += 1; });
    s.on('bus:location', () => { socketUpdates += 1; });
    let watching = null;
    while (Date.now() < until) {
      if (running.length && !watching) {
        watching = running[k % running.length];
        const t0 = performance.now();
        s.emit('bus:subscribe', { busId: watching }, (ack) => rec('socket subscribe', performance.now() - t0, ack && ack.ok, 'ACK'));
      }
      const st = stops[Math.floor(Math.random() * stops.length)];
      const r = Math.random();
      if (r < 0.35) await call('search From→To', 'GET', `/passenger/search?from=${encodeURIComponent(st.stop_name)}&to=${encodeURIComponent(stops[(k * 7) % stops.length].stop_name)}`, token);
      else if (r < 0.6) await call('buses near me', 'GET', `/passenger/nearby?lat=${st.latitude}&lng=${st.longitude}`, token);
      else if (r < 0.9 && watching) await call('bus page', 'GET', `/passenger/bus/${watching}`, token);
      else await call('stop search', 'GET', `/passenger/stops?q=${encodeURIComponent(st.stop_name.slice(0, 4))}`, token);
      await sleep(jitter(15000));
    }
  };

  const t0 = Date.now();
  const cpu0 = process.cpuUsage();
  let peakRss = 0;
  const mem = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 1000);
  await Promise.all([...ready.map(busLoop), ...paxTokens.map(paxLoop)]);
  clearInterval(mem);
  const cpu = process.cpuUsage(cpu0);
  sockets.forEach((s) => s.close());

  // ---- Report ----
  const total = [...stats.values()].reduce((a, s) => a + s.ms.length, 0);
  const errs = [...stats.values()].reduce((a, s) => a + s.errors, 0);
  console.log(`\n${'request'.padEnd(18)} ${'count'.padStart(6)} ${'p50 ms'.padStart(7)} ${'p95 ms'.padStart(7)} ${'p99 ms'.padStart(7)}  errors`);
  for (const [name, s] of stats) {
    console.log(`${name.padEnd(18)} ${String(s.ms.length).padStart(6)} ${pct(s.ms, 50).toFixed(0).padStart(7)} ${pct(s.ms, 95).toFixed(0).padStart(7)} ${pct(s.ms, 99).toFixed(0).padStart(7)}  ${s.errors}${s.errors ? ' ' + JSON.stringify(s.codes) : ''}`);
  }
  const secs = (Date.now() - t0) / 1000;
  console.log(`\nrequests: ${total} in ${secs.toFixed(0)} s (${(total / secs).toFixed(1)}/s), errors: ${errs} (${((errs / Math.max(1, total)) * 100).toFixed(2)}%)`);
  console.log(`sockets: ${socketsOpen} connected, ${socketErrors} connect errors, ${socketUpdates} live updates delivered`);
  console.log(`server CPU: ${((cpu.user + cpu.system) / 1e6 / secs * 100).toFixed(0)}% of one core (test client included), peak memory ${(peakRss / 1048576).toFixed(0)} MB`);

  await db.query("DELETE FROM users WHERE email LIKE 'load-%@test.local'");
  server.close();
  await db.pool.end();
  process.exit(0);
})().catch((e) => { console.error('CRASH', e); process.exit(1); });

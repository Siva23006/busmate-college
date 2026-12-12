// DEMO / SIMULATION crew phone. Pretends to be the crew app so you can try the passenger app and
// admin dashboard without driving: starts duty, drives the route, reports how full the bus is at
// each stop (like the crew would), then ends duty. Requires ALLOW_SIMULATION=true on the server.
// Every trip it creates is flagged is_simulation and shown as "DEMO / SIMULATION".
//
// Usage:
//   npm run simulate -- --id DEMO-DRV-01 --password Demo@12345 --bus "TN 01 AN 2011" [--direction DOWN]
//                       [--speedup 5] [--url http://localhost:4000]
//   Extra flags: --poor-gps (sometimes sends bad accuracy)
//                --drop 60  (go silent for 60 s midway, then send the stored points as one batch: low network)
//                --no-crowd (no crowd reports)
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => {
  if (a.startsWith('--')) acc.push([a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]);
  return acc;
}, []));
const URL = args.url || process.env.SIM_API_URL || 'http://localhost:4000';
const SPEEDUP = Number(args.speedup || 5);
const SPEED_KMH = Number(args.kmh || 30);
const INTERVAL_MS = 2000;
const DIRECTION = String(args.direction || 'UP').toUpperCase();

const toRad = (d) => (d * Math.PI) / 180;
function dist(a, b) {
  const h = Math.sin(toRad(b.lat - a.lat) / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(toRad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

async function api(path, { token, method = 'GET', body } = {}) {
  const res = await fetch(`${URL}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error?.message || `HTTP ${res.status}`);
  return json;
}

(async () => {
  if (!args.id || !args.password) {
    console.error('Usage: npm run simulate -- --id <staff id/email> --password <password> --bus "<bus number>" [--direction UP|DOWN]');
    process.exit(1);
  }
  const { token } = await api('/auth/login', { method: 'POST', body: { identifier: args.id, password: args.password } });
  const home = await api('/crew/home', { token });
  const busNumber = args.bus || (home.buses.find((b) => b.route_id) || {}).bus_number;
  if (!busNumber) throw new Error('No bus found. Pass --bus "<bus number>".');

  const duty = await api('/crew/duty/start', { token, method: 'POST', body: { busNumber, simulation: true, direction: DIRECTION } });
  const { trip, route, bus } = duty;
  if (!route || route.stops.length < 2) throw new Error('The bus route needs at least 2 stops.');
  const points = (route.path && route.path.length >= 2)
    ? route.path.map(([lat, lng]) => ({ lat, lng }))
    : route.stops.map((s) => ({ lat: s.latitude, lng: s.longitude }));
  const stops = [...route.stops].sort((a, b) => a.stop_order - b.stop_order);
  if (DIRECTION === 'DOWN') { points.reverse(); stops.reverse(); }
  console.log(`[DEMO / SIMULATION] trip ${trip.id} on ${bus.bus_number} (route ${route.route_number || ''} ${route.route_name}, ${trip.direction}), x${SPEEDUP} speed`);

  let seg = 0, t = 0, sent = 0, silentUntil = 0;
  const offline = []; // points stored while "out of network"
  const ticketed = new Set();
  const totalSegments = points.length - 1;
  // Where each stop sits on the road line (nearest point index), to issue tickets as the bus passes it.
  const stopSeg = stops.map((s) => {
    let best = 0;
    points.forEach((p, i) => { if (dist(p, { lat: s.latitude, lng: s.longitude }) < dist(points[best], { lat: s.latitude, lng: s.longitude })) best = i; });
    return best;
  });

  const timer = setInterval(async () => {
    let move = (SPEED_KMH / 3.6) * (INTERVAL_MS / 1000) * SPEEDUP;
    while (move > 0 && seg < totalSegments) {
      const segLen = dist(points[seg], points[seg + 1]);
      const left = segLen * (1 - t);
      if (move < left) { t += move / segLen; move = 0; } else { move -= left; seg += 1; t = 0; }
    }
    const a = points[Math.min(seg, totalSegments)];
    const b = points[Math.min(seg + 1, totalSegments)];
    const pos = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
    const poor = args['poor-gps'] && Math.random() < 0.1;
    const point = {
      latitude: pos.lat + (Math.random() - 0.5) * 0.00006,
      longitude: pos.lng + (Math.random() - 0.5) * 0.00006,
      accuracy: poor ? 150 + Math.random() * 100 : 5 + Math.random() * 15,
      speed: (SPEED_KMH / 3.6) * (0.8 + Math.random() * 0.4),
      heading: bearing(a, b),
      timestamp: Date.now(),
    };

    if (Date.now() < silentUntil) {
      offline.push(point);
      console.log(`[DEMO] no network: stored point #${offline.length}`);
    } else {
      try {
        let ack;
        if (offline.length) {
          ack = await api('/tracking/batch', { token, method: 'POST', body: { busId: bus.id, tripId: trip.id, points: [...offline, point] } });
          console.log(`[DEMO] network back: sent ${ack.received} stored points in one batch`);
          offline.length = 0;
        } else {
          ack = await api('/tracking/location', { token, method: 'POST', body: { busId: bus.id, tripId: trip.id, ...point } });
        }
        sent += 1;
        const next = ack.eta?.nextStop;
        console.log(`[DEMO] #${sent} ${point.latitude.toFixed(5)},${point.longitude.toFixed(5)} ±${Math.round(point.accuracy)}m`
          + (next ? `  next: ${next.stopName} ~${Math.round(next.etaSeconds / 60)} min` : '')
          + (ack.crowd ? `  on board: ${ack.crowd.onboard}` : ''));
      } catch (e) {
        console.log(`[DEMO] send failed: ${e.message}`);
      }
    }

    // Crew "how full is the bus" report at each stop (10 / 30 / 50 / 70 / 80 / 100 %).
    if (!args['no-crowd']) {
      const here = stops.findIndex((s, i) => !ticketed.has(s.id) && stopSeg[i] <= seg);
      if (here >= 0 && here < stops.length - 1) {
        ticketed.add(stops[here].id);
        const steps = [10, 30, 50, 70, 80, 100];
        // Fills up towards the middle of the route, empties near the end.
        const mid = 1 - Math.abs((here / Math.max(1, stops.length - 1)) * 2 - 1);
        const percent = steps[Math.min(steps.length - 1, Math.max(0, Math.round(mid * 4 + Math.random() * 1.5)))];
        api('/crew/crowd-level', { token, method: 'POST', body: { tripId: trip.id, percent } })
          .then((r) => console.log(`[DEMO] at ${stops[here].stop_name}: bus ${r.crowd.percent}% full (${r.crowd.levelText})`))
          .catch((e) => console.log(`[DEMO] crowd report failed: ${e.message}`));
      }
    }

    if (args.drop && sent === 15 && !silentUntil) {
      console.log(`[DEMO] entering a no-network area for ${args.drop}s`);
      silentUntil = Date.now() + Number(args.drop) * 1000;
    }
    if (seg >= totalSegments) {
      clearInterval(timer);
      setTimeout(async () => {
        try {
          const end = await api('/crew/duty/end', { token, method: 'POST', body: { tripId: trip.id } });
          console.log(`[DEMO] duty ended, trip ${end.trip.status}, distance ${end.trip.distance_meters} m`);
        } catch (e) { console.log(`[DEMO] end failed: ${e.message}`); }
      }, 3000);
    }
  }, INTERVAL_MS);

  process.on('SIGINT', async () => {
    console.log('\n[DEMO] stopping, ending duty...');
    clearInterval(timer);
    await api('/crew/duty/end', { token, method: 'POST', body: { tripId: trip.id } }).catch(() => {});
    process.exit(0);
  });
})().catch((err) => {
  console.error('[DEMO] failed:', err.message);
  process.exit(1);
});

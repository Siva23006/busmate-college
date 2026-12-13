# BusMate – Government bus tracking

Live location, ETA and crowd level of government (TNSTC town and long‑distance) buses, using the
crew's phone and ticket data – no new hardware in the bus.

| Part | Folder | Who uses it |
|---|---|---|
| Server (Node.js + PostgreSQL) | `backend/`, `database/` | everyone, through the apps |
| Admin dashboard (Next.js) | `admin-dashboard/` | depot / admin |
| Crew app (Flutter) | `crew-app/` | drivers and conductors |
| Passenger app (Flutter) | `passenger-app/` | the public (self sign‑up) |

The full "how it works" explanation is in **[HOW-IT-WORKS.md](HOW-IT-WORKS.md)**.

## Run it on your PC

```powershell
# terminal 1 – server
cd backend
npm install
npm run db:migrate                 # adds the government tables to your database
npm run db:seed:govt               # TNSTC + SETC long-distance routes (200, 201, 831, 123, 137, 198, 460)
npm run dev                        # http://localhost:4000

# terminal 2 – admin dashboard
cd admin-dashboard
npm install
npm run dev                        # http://localhost:3000

# terminal 3 – crew app on a phone (USB debugging on)
cd crew-app
flutter pub get
flutter run --dart-define=API_URL=http://<your-PC-IP>:4000

# terminal 4 – passenger app on a second phone / emulator
cd passenger-app
flutter pub get
flutter run --dart-define=API_URL=http://<your-PC-IP>:4000

# optional – a simulated bus driving Route 57 (needs ALLOW_SIMULATION=true in backend/.env)
cd backend
npm run simulate -- --id DEMO-DRV-01 --password Demo@12345 --bus "TN 23 N 2001"   # route 200 Tirupati -> Koyambedu
#   add --direction DOWN for the return trip, --drop 60 to test low network
```

**Use a new database** (a second Neon project or branch) for the government version, so the
college data stays as it is. Put its connection string in `backend/.env` → `DATABASE_URL`.

## Demo accounts (testing only – change before going live)

| App | Login | Password |
|---|---|---|
| Admin dashboard | demo.admin@busmate.local | Demo@12345 |
| Crew app – test driver | DEMO-DRV-01 | Demo@12345 |
| Crew app – test conductor | DEMO-CON-01 | Demo@12345 |
| Crew app – route crew | D2001 (driver, route 200 bus 1), C2001 (conductor) – same pattern for every route and bus | Demo@12345 |
| Passenger app | 9000000009 | Demo@12345 |

## Checks

```powershell
cd backend
npm test                                   # 19 unit tests
# end-to-end (83 checks) against an EMPTY test database:
$env:DATABASE_URL="postgres://..."; node test/e2e/government.e2e.js
```

## Rules this project follows
- No secrets in code: `.env`, `.env.local`, `local.properties`, `google-services.json` stay on your PC only.
- Keep `ALLOW_SIMULATION=false` on the live server.
- Simulated buses are labelled **DEMO** and only notify demo passengers.
- Route lines follow real roads using the free OSRM server (light use only).

More: [API](documentation/API.md) · [Deploy](documentation/DEPLOY.md) · [Push notifications](documentation/PUSH-NOTIFICATIONS.md)

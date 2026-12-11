# How BusMate works (government buses)

## 1. A normal day

1. **Depot (admin dashboard)** adds buses (number, type, seats, depot), routes (number, stops with
   "minutes from start") and the timetable (UP and DOWN departure times). Crew accounts are added on
   the **Crew** page.
2. **Driver** opens the crew app → *Start duty* → types the bus number (e.g. `TN 01 N 1057`) →
   picks UP or DOWN. The server matches it to the nearest timetable departure (±90 min).
3. **Conductor** types the same bus number → *Join duty*. Now both phones belong to that trip.
4. The crew app shows a notification "On duty" and keeps sending the bus location **in the
   background**, even with the screen off.
5. **Passenger** opens the passenger app → From / To → sees the buses on that route with ETA,
   "Seats available / Standing only" and how fresh the location is → taps a bus → *Set stop alert*.
6. The passenger gets: *bus started* → *arriving in N min* → *bus at your stop* → a full‑screen
   **alarm 2–3 km before the destination**.
7. The driver holds *End duty*. Every passenger alert on that trip ends automatically.

## 2. Tickets and crowd count

The conductor's phone works as the ticket (POS) machine:

- Tickets tab → **From** stop (filled automatically from where the bus is) → **To** stop →
  number of passengers → type (Regular / Concession / Pass / Luggage) → **ISSUE**.
- **People on board = passengers on tickets whose destination is not yet reached + manual ±.**
  When the bus passes a stop, everyone whose ticket ends there is removed.
- The − / + buttons are for pass holders or people who got down early.
- Crowd level shown to passengers:

  | Level | When |
  |---|---|
  | Seats available | below 60 % of seats |
  | Filling up | 60 % of seats or more |
  | Standing only | more people than seats |
  | Full | 1.5 × seats (bus capacity) |

- **No signal?** The ticket is saved on the phone first and sent later. Each ticket has its own ID,
  so a ticket sent twice is still counted once.
- The server can accept tickets from the real ETM/POS machine the same way later (`POST /crew/tickets`).

## 3. Battery saving (crew app)

| Bus state | GPS | Sending |
|---|---|---|
| Moving | high accuracy, every ~5 s / 10 m | together every ~15 s |
| Stopped 60 s or more | balanced accuracy, every 30 s | one heartbeat a minute |

- The phone radio wakes up about 4 times a minute instead of 12.
- The motion sensor (sudden braking) runs only on the driver's phone and only while moving.
- On first duty the app asks to **turn off battery optimisation** for BusMate Crew – please allow
  it, otherwise some phones (Xiaomi, Oppo, Vivo) stop background apps.
- Keep the phone on the bus's USB charging port on long‑distance routes.

## 4. Running in the background

The crew app uses an Android **foreground service** (the permanent "On duty" notification). Android
does not kill a foreground service, so tracking continues with the screen off or another app
open. If the phone restarts the service, saved points are not lost – they are stored on the phone.

## 5. Low network areas

- **Crew phone offline:** locations are stored on the phone (up to 1,500 points) and sent in one
  batch when the signal returns. The server processes them in time order, so the trip history and
  stop arrivals are still correct.
- **Passengers meanwhile** see the ETA keep counting down, marked **"Estimated · last update N
  min ago"**. After 20 minutes with no signal it says the ETA may not be reliable.
- **Backup locations** (used only when the crew phone has been silent for 45 s):
  1. the ticket machine (location sent with each ticket),
  2. a passenger on the bus who set "I'm on this bus" (accuracy 40 m or better).
- The admin dashboard marks such buses as *Estimated* and shows where the location came from.
- A bus is shown as offline only after 3 minutes of silence (not 1 minute), to avoid false alarms
  on poor roads.

## 6. Safety

- **Passenger SOS** (hold 2 s): sends location, bus and trip to the depot (red alarm on the
  dashboard) and offers to call 112 / 181 and share the trip with family.
- **Share trip:** a link valid for 12 hours that opens a live map in any browser, no app needed.
- **Crew SOS / delay / breakdown:** one tap; all passengers waiting for that bus are notified.
- **Driving behaviour:** overspeed (from GPS) and sudden braking/acceleration (phone sensor) are
  recorded per trip. *Reports → Driver behaviour* gives each driver a score.
- **Lost & Found:** passenger reports bus + date + item; the depot updates the status and the
  passenger gets a notification.

## 7. Admin dashboard pages

Dashboard · Live map · Today (timetable vs actual) · Buses · Routes (stops + timetable) · Crew ·
Passengers · Alerts · Lost & Found · Reports (Monthly / Driver behaviour / Crowd) · Trip logs ·
Settings.

## 8. Going live (important)

This version changes the database (new tables, UP/DOWN directions). **Do not point it at the
college database or deploy it over the college Render service** – that would break the college
apps. Instead:

1. Neon → create a new project (or branch) → copy its connection string.
2. Render → *New Web Service* from this folder's `backend` (same settings as the college one) →
   set `DATABASE_URL`, `JWT_SECRET`, `CORS_ORIGINS`, Firebase variables, `ALLOW_SIMULATION=false`.
   Then run `npm run db:migrate` and `npm run create-admin` once (Render shell).
3. Vercel → new project from `admin-dashboard` → set `NEXT_PUBLIC_API_URL` to the new Render URL.
4. In `crew-app/lib/core/config.dart` and `passenger-app/lib/core/config.dart`, change
   `productionApiUrl` to the new Render URL, and in the passenger app `productionShareUrl` to the
   new Vercel URL. Then build the APKs: `flutter build apk --release`.

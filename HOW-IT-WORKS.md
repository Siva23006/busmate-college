# How BusMate works (government buses)

## 1. A normal day

1. **Depot (admin dashboard)** adds buses (number, type, seats, depot), routes (number, stops with
   "minutes from start") and the timetable (UP and DOWN departure times). Crew accounts are added on
   the **Crew** page.
2. **Driver** opens the crew app → *Start duty* → types the bus number (e.g. `TN 01 N 1057`) →
   picks UP or DOWN. The server matches it to the nearest timetable departure (±90 min).
3. **Conductor** types the same bus number → *Join duty*. Now both phones belong to that trip.
   Either of them updates how full the bus is (section 2).
4. The crew app shows a notification "On duty" and keeps sending the bus location **in the
   background**, even with the screen off.
5. **Passenger** opens the passenger app → From / To (or **Buses near me**, which finds the nearest
   bus stops / bus stands from the phone's location and lists the buses coming there with their
   arrival times) → taps a bus → *Set stop alert*.
6. The passenger gets: *bus started* → *arriving in N min* → *bus at your stop* → a full‑screen
   **alarm 2–3 km before the destination**.
7. The driver holds *End duty*. Every passenger alert on that trip ends automatically.

## 2. How full the bus is (crowd)

The driver or conductor taps one button on the duty screen: **10 % · 30 % · 50 % · 70 % · 80 % · 100 %**
(100 % = full capacity, standing included). They tap again whenever it changes, usually at a big stop.

| Tap | Passengers see |
|---|---|
| 10 – 30 % | Seats available |
| 50 % | Filling up |
| 70 – 80 % | Standing only |
| 100 % | Full |

Passengers see it at once on the bus card ("50% · Filling up"), and the depot sees it on the live map.
Each report is also saved per stop for the monthly **Crowd** report (busiest routes and hours).

## 3. Battery saving (crew app)

| Bus state | GPS | Sending |
|---|---|---|
| Moving | best GPS accuracy, every ~4 s / 5 m | together every ~10 s |
| Stopped 60 s or more | GPS, one fix every 20 s | one heartbeat a minute |

- The phone radio wakes up about 6 times a minute instead of 15.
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
  1. a passenger on the bus who set "I'm on this bus" (accuracy 40 m or better),
  2. the ticket machine, if one is connected later.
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

## 7. Routes in the system (TNSTC and SETC only)

| Route | From → To (via) | Operator |
|---|---|---|
| 200 | Tirupati → Koyambedu (Renigunta, Srikalahasti, Tada, **Gummidipoondi**, Red Hills, Madhavaram) | TNSTC |
| 201 | Koyambedu → Tirupati (Poonamallee, Thiruvallur, Tiruttani, Nagari, Puttur) | TNSTC |
| 831 | Koyambedu → Bengaluru (Vellore, Krishnagiri, Hosur) | SETC |
| 123 | Kilambakkam → Tiruchirappalli (Melmaruvathur, Tindivanam, Viluppuram) | SETC |
| 137 | Kilambakkam → Madurai (via Trichy, Melur) | SETC |
| 198 | Kilambakkam → Nagercoil (via Trichy, Madurai, Tirunelveli) | SETC |
| 460 | Kilambakkam → Coimbatore (via Attur, Salem) | SETC |

Every route runs both ways with its own timetable (route 200 DOWN = Koyambedu → Tirupati).
Departure times come from published TNSTC / SETC timetables; where only one direction was published
the return trips follow the same pattern, so check them against the depot's official timetable.

**Bus type.** Each departure says what runs (Ordinary, Express, Deluxe, Ultra Deluxe or Sleeper, AC or
Non-AC). At duty start the driver confirms or changes it (4 · Bus type). Passengers see it on every
bus and timetable entry, for example "AC Sleeper" or "Non-AC Ultra Deluxe".

To reload this network: `npm run db:seed:govt` (replaces all routes, buses, crew and trips; admin logins stay).

## 8. Admin dashboard pages

Dashboard · Live map · Today (timetable vs actual) · Buses · Routes (stops + timetable) · Crew ·
Passengers · Alerts · Lost & Found · Reports (Monthly / Driver behaviour / Crowd) · Trip logs ·
Settings.

## 9. Going live (important)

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

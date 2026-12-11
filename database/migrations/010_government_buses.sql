-- BusMate for government buses (town and long-distance).
--
--   * Passengers sign themselves up (role PASSENGER) and "watch" a bus: waiting at a stop, or on board
--     with a destination stop alarm. Watches drive notifications, share-trip links and passenger SOS.
--   * Crew = drivers and conductors (drivers table + crew_role). Any crew member starts duty by bus
--     number; a second crew member joins the same running trip (trip_crew).
--   * Trip directions are UP (stops in stored order: start terminus -> end terminus) and DOWN (reverse).
--   * Routes have a route number and timetable (route_schedules); stops have minutes_from_start (UP).
--   * Tickets issued in the crew app (acting as the ticket POS machine) give a live crowd count.
--   * Location sources: CREW phone (main), POS (ticket machine / ticket GPS), PASSENGER phones (backup).
--   * Driving events (overspeed, harsh braking / acceleration) for the driver behaviour report.
--   * Lost item complaints.

ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'PASSENGER';

DO $$ BEGIN
  ALTER TYPE trip_direction RENAME VALUE 'TO_COLLEGE' TO 'UP';
EXCEPTION WHEN invalid_parameter_value THEN NULL; -- already renamed
END $$;
DO $$ BEGIN
  ALTER TYPE trip_direction RENAME VALUE 'FROM_COLLEGE' TO 'DOWN';
EXCEPTION WHEN invalid_parameter_value THEN NULL;
END $$;

-- ---------- Crew ----------
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS crew_role TEXT NOT NULL DEFAULT 'DRIVER';
DO $$ BEGIN
  ALTER TABLE drivers ADD CONSTRAINT drivers_crew_role_check CHECK (crew_role IN ('DRIVER', 'CONDUCTOR'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS depot TEXT;

-- ---------- Buses ----------
ALTER TABLE buses ADD COLUMN IF NOT EXISTS bus_type TEXT NOT NULL DEFAULT 'TOWN';
DO $$ BEGIN
  ALTER TABLE buses ADD CONSTRAINT buses_type_check CHECK (bus_type IN ('TOWN', 'MOFUSSIL', 'EXPRESS', 'DELUXE', 'AC'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- seats = seated passengers; capacity (existing) = seated + standing (crowd level FULL above it).
ALTER TABLE buses ADD COLUMN IF NOT EXISTS seats INT NOT NULL DEFAULT 40;
DO $$ BEGIN
  ALTER TABLE buses ADD CONSTRAINT buses_seats_range CHECK (seats BETWEEN 5 AND 120);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
ALTER TABLE buses ADD COLUMN IF NOT EXISTS depot TEXT;

-- ---------- Routes and timetable ----------
ALTER TABLE routes ADD COLUMN IF NOT EXISTS route_number TEXT;
ALTER TABLE routes ADD COLUMN IF NOT EXISTS route_type TEXT NOT NULL DEFAULT 'TOWN';
ALTER TABLE stops  ADD COLUMN IF NOT EXISTS minutes_from_start INT;
DO $$ BEGIN
  ALTER TABLE stops ADD CONSTRAINT stops_minutes_range CHECK (minutes_from_start IS NULL OR minutes_from_start BETWEEN 0 AND 2880);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS route_schedules (
  id             BIGSERIAL PRIMARY KEY,
  route_id       BIGINT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  direction      trip_direction NOT NULL DEFAULT 'UP',
  departure_time TIME NOT NULL,
  bus_id         BIGINT REFERENCES buses(id) ON DELETE SET NULL,
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS route_schedules_route_idx ON route_schedules (route_id, direction, departure_time);

-- Carry the college morning/evening times over as the first timetable entries.
INSERT INTO route_schedules (route_id, direction, departure_time)
SELECT id, 'UP', morning_time FROM routes r
 WHERE morning_time IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM route_schedules s WHERE s.route_id = r.id AND s.direction = 'UP' AND s.departure_time = r.morning_time);
INSERT INTO route_schedules (route_id, direction, departure_time)
SELECT id, 'DOWN', evening_time FROM routes r
 WHERE evening_time IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM route_schedules s WHERE s.route_id = r.id AND s.direction = 'DOWN' AND s.departure_time = r.evening_time);

-- ---------- Trips ----------
ALTER TABLE trips ADD COLUMN IF NOT EXISTS schedule_id BIGINT REFERENCES route_schedules(id) ON DELETE SET NULL;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS scheduled_departure TIMESTAMPTZ;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS crowd_adjust INT NOT NULL DEFAULT 0;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS peak_onboard INT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS trip_crew (
  id        BIGSERIAL PRIMARY KEY,
  trip_id   BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  crew_id   BIGINT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  crew_role TEXT NOT NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at   TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS trip_crew_trip_member_idx ON trip_crew (trip_id, crew_id);
-- Existing trips: their driver becomes the first crew member.
INSERT INTO trip_crew (trip_id, crew_id, crew_role, joined_at, left_at)
SELECT t.id, t.driver_id, 'DRIVER', COALESCE(t.start_time, t.created_at), t.end_time
  FROM trips t WHERE t.driver_id IS NOT NULL
ON CONFLICT DO NOTHING;

-- ---------- Location sources ----------
ALTER TABLE location_history ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'CREW';
ALTER TABLE live_locations   ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'CREW';

-- ---------- Tickets and crowd ----------
CREATE TABLE IF NOT EXISTS tickets (
  id           BIGSERIAL PRIMARY KEY,
  trip_id      BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  bus_id       BIGINT NOT NULL REFERENCES buses(id) ON DELETE CASCADE,
  from_stop_id BIGINT REFERENCES stops(id) ON DELETE SET NULL,
  to_stop_id   BIGINT REFERENCES stops(id) ON DELETE SET NULL,
  passengers   INT NOT NULL DEFAULT 1 CHECK (passengers BETWEEN 1 AND 60),
  ticket_type  TEXT NOT NULL DEFAULT 'REGULAR',
  fare         NUMERIC(8,2),
  issued_by    BIGINT REFERENCES drivers(id) ON DELETE SET NULL,
  issued_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  latitude     DOUBLE PRECISION,
  longitude    DOUBLE PRECISION,
  -- Made on the device; a ticket re-sent after a network drop is stored once.
  client_id    TEXT UNIQUE,
  alighted     BOOLEAN NOT NULL DEFAULT FALSE,
  alighted_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS tickets_trip_idx ON tickets (trip_id, alighted);

CREATE TABLE IF NOT EXISTS crowd_snapshots (
  id       BIGSERIAL PRIMARY KEY,
  trip_id  BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  bus_id   BIGINT NOT NULL REFERENCES buses(id) ON DELETE CASCADE,
  route_id BIGINT REFERENCES routes(id) ON DELETE SET NULL,
  stop_id  BIGINT REFERENCES stops(id) ON DELETE SET NULL,
  onboard  INT NOT NULL,
  seats    INT NOT NULL,
  at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crowd_snapshots_time_idx ON crowd_snapshots (at DESC);

-- ---------- Passengers ----------
CREATE TABLE IF NOT EXISTS passenger_watches (
  id                  BIGSERIAL PRIMARY KEY,
  user_id             BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bus_id              BIGINT NOT NULL REFERENCES buses(id) ON DELETE CASCADE,
  route_id            BIGINT REFERENCES routes(id) ON DELETE SET NULL,
  trip_id             BIGINT REFERENCES trips(id) ON DELETE SET NULL,
  boarding_stop_id    BIGINT REFERENCES stops(id) ON DELETE SET NULL,
  destination_stop_id BIGINT REFERENCES stops(id) ON DELETE SET NULL,
  -- WAITING: at the boarding stop · ONBOARD: inside the bus (destination alarm, backup location)
  mode                TEXT NOT NULL DEFAULT 'WAITING' CHECK (mode IN ('WAITING', 'ONBOARD')),
  alert_minutes       INT NOT NULL DEFAULT 10 CHECK (alert_minutes BETWEEN 1 AND 60),
  alert_km            NUMERIC(4,1) NOT NULL DEFAULT 2 CHECK (alert_km BETWEEN 0.5 AND 10),
  share_token         TEXT UNIQUE,
  share_expires_at    TIMESTAMPTZ,
  alarm_fired_at      TIMESTAMPTZ,
  active              BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at            TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS passenger_watches_bus_idx ON passenger_watches (bus_id) WHERE active;
CREATE INDEX IF NOT EXISTS passenger_watches_user_idx ON passenger_watches (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS lost_items (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT REFERENCES users(id) ON DELETE SET NULL,
  bus_id        BIGINT REFERENCES buses(id) ON DELETE SET NULL,
  trip_id       BIGINT REFERENCES trips(id) ON DELETE SET NULL,
  route_id      BIGINT REFERENCES routes(id) ON DELETE SET NULL,
  bus_number    TEXT,
  travel_date   DATE,
  item          TEXT NOT NULL,
  description   TEXT,
  contact_phone TEXT,
  status        TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'FOUND', 'RETURNED', 'CLOSED')),
  admin_note    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lost_items_status_idx ON lost_items (status, created_at DESC);

-- ---------- Driving behaviour ----------
CREATE TABLE IF NOT EXISTS driving_events (
  id        BIGSERIAL PRIMARY KEY,
  trip_id   BIGINT REFERENCES trips(id) ON DELETE CASCADE,
  bus_id    BIGINT NOT NULL REFERENCES buses(id) ON DELETE CASCADE,
  crew_id   BIGINT REFERENCES drivers(id) ON DELETE SET NULL,
  type      TEXT NOT NULL CHECK (type IN ('OVERSPEED', 'HARSH_BRAKE', 'HARSH_ACCEL')),
  value     DOUBLE PRECISION,           -- km/h for OVERSPEED, m/s^2 for braking / acceleration
  speed_kmh DOUBLE PRECISION,
  latitude  DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS driving_events_time_idx ON driving_events (at DESC);
CREATE INDEX IF NOT EXISTS driving_events_crew_idx ON driving_events (crew_id, at DESC);

ALTER TABLE alerts ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id) ON DELETE SET NULL;

-- A timetable departure that never started may have no bus: the log entry then names the route.
ALTER TABLE trip_events ALTER COLUMN bus_id DROP NOT NULL;

-- Passenger "stop alarms": tell me when ANY bus of a route is near my stop (e.g. a 200 bus near
-- Gummidipoondi), without picking one bus first. Plus the regular conductor of a bus and the
-- result of the on-phone face check. Only adds columns / a table: older apps keep working.
CREATE TABLE IF NOT EXISTS stop_alarms (
  id            BIGSERIAL PRIMARY KEY,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  route_id      BIGINT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  stop_id       BIGINT NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
  direction     trip_direction NOT NULL,
  alert_minutes INT NOT NULL DEFAULT 10 CHECK (alert_minutes BETWEEN 1 AND 60),
  every_bus     BOOLEAN NOT NULL DEFAULT FALSE,   -- FALSE: rings for the next bus, then switches off
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  fired_trips   BIGINT[] NOT NULL DEFAULT '{}',   -- trips that already rang (never twice for one bus)
  last_fired_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL DEFAULT now() + interval '18 hours'
);
-- One active alarm per passenger, stop and direction (a double tap cannot create two).
CREATE UNIQUE INDEX IF NOT EXISTS stop_alarms_one_active_idx ON stop_alarms (user_id, stop_id, direction) WHERE active;
CREATE INDEX IF NOT EXISTS stop_alarms_route_idx ON stop_alarms (route_id, direction) WHERE active;

-- Regular crew of a bus (used for "Today's trips for you" in the crew app).
ALTER TABLE buses ADD COLUMN IF NOT EXISTS conductor_id BIGINT REFERENCES drivers(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS buses_driver_idx    ON buses (driver_id);
CREATE INDEX IF NOT EXISTS buses_conductor_idx ON buses (conductor_id);
CREATE INDEX IF NOT EXISTS trip_crew_crew_idx  ON trip_crew (crew_id, trip_id DESC);
CREATE INDEX IF NOT EXISTS trips_date_idx      ON trips (trip_date);

-- The seeded crew are numbered like their bus (bus ...2001 -> D2001 / C2001). Fill only empty places.
UPDATE buses b SET driver_id = d.id FROM drivers d
 WHERE b.driver_id IS NULL AND d.crew_role = 'DRIVER' AND d.employee_id = 'D' || substring(b.bus_number from '[0-9]+$')
   AND NOT EXISTS (SELECT 1 FROM buses x WHERE x.driver_id = d.id);
UPDATE buses b SET conductor_id = d.id FROM drivers d
 WHERE b.conductor_id IS NULL AND d.crew_role = 'CONDUCTOR' AND d.employee_id = 'C' || substring(b.bus_number from '[0-9]+$')
   AND NOT EXISTS (SELECT 1 FROM buses x WHERE x.conductor_id = d.id);

-- OK = one clear face was found on the phone; NULL / NOT_CHECKED = older app or the check could not run.
ALTER TABLE duty_photos ADD COLUMN IF NOT EXISTS face_check TEXT;

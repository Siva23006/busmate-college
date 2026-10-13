-- BusMate College: transport team operations.
--   * TRANSPORT role: transport staff who track buses and handle alerts (no editing of master data)
--   * stops.estimated_time is the route sheet's MORNING reach time for that stop
--   * buses.parking_* : where each bus must be parked, and whether it is parked now
--   * trip_events     : the admin log (route changes, long stops, late running, location off, parking)
--   * alerts.latitude/longitude : where an alert happened (map link in the portal)

ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'TRANSPORT';

-- Parking area per bus
ALTER TABLE buses ADD COLUMN IF NOT EXISTS parking_name      TEXT;
ALTER TABLE buses ADD COLUMN IF NOT EXISTS parking_latitude  DOUBLE PRECISION;
ALTER TABLE buses ADD COLUMN IF NOT EXISTS parking_longitude DOUBLE PRECISION;
ALTER TABLE buses ADD COLUMN IF NOT EXISTS parking_radius_m  INT NOT NULL DEFAULT 150;
-- PARKED, TO_PARKING (driving to parking after a trip), NOT_PARKED (left outside the parking area)
ALTER TABLE buses ADD COLUMN IF NOT EXISTS parking_state     TEXT;
ALTER TABLE buses ADD COLUMN IF NOT EXISTS parking_state_at  TIMESTAMPTZ;
DO $$ BEGIN
  ALTER TABLE buses ADD CONSTRAINT buses_parking_radius_range CHECK (parking_radius_m BETWEEN 30 AND 2000);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Admin log of everything unusual on a trip
CREATE TABLE IF NOT EXISTS trip_events (
  id          BIGSERIAL PRIMARY KEY,
  trip_id     BIGINT REFERENCES trips(id) ON DELETE CASCADE,
  bus_id      BIGINT NOT NULL REFERENCES buses(id) ON DELETE CASCADE,
  -- ROUTE_CHANGE, LONG_STOP, LATE, NOT_STARTED, LOCATION_OFF, APP_STOPPED,
  -- TRIP_STARTED, TRIP_ENDED, PARKED, NOT_PARKED
  type        TEXT NOT NULL,
  direction   TEXT,
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at    TIMESTAMPTZ,
  latitude    DOUBLE PRECISION,
  longitude   DOUBLE PRECISION,
  end_latitude  DOUBLE PRECISION,
  end_longitude DOUBLE PRECISION,
  message     TEXT,
  details     JSONB NOT NULL DEFAULT '{}'::jsonb,
  alerted     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trip_events_time_idx ON trip_events (started_at DESC);
CREATE INDEX IF NOT EXISTS trip_events_bus_idx  ON trip_events (bus_id, started_at DESC);
CREATE INDEX IF NOT EXISTS trip_events_trip_idx ON trip_events (trip_id);

ALTER TABLE alerts ADD COLUMN IF NOT EXISTS latitude  DOUBLE PRECISION;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS event_id  BIGINT REFERENCES trip_events(id) ON DELETE SET NULL;

-- The old 300 m "route deviation" alerts were too noisy; deviation is now logged and alerted at 2 km.
UPDATE alerts SET resolved = TRUE, resolved_at = now() WHERE type = 'ROUTE_DEVIATION' AND NOT resolved;

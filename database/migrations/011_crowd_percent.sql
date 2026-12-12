-- Crew report how full the bus is (0, 10, 30, 50, 70, 80, 100 %) instead of issuing tickets.
ALTER TABLE trips ADD COLUMN IF NOT EXISTS crowd_percent SMALLINT CHECK (crowd_percent BETWEEN 0 AND 100);
ALTER TABLE trips ADD COLUMN IF NOT EXISTS crowd_set_at TIMESTAMPTZ;
ALTER TABLE crowd_snapshots ADD COLUMN IF NOT EXISTS percent SMALLINT;
CREATE INDEX IF NOT EXISTS stops_lat_lng_idx ON stops (latitude, longitude);

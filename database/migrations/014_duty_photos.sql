-- Face photo the driver / conductor takes with the front camera when starting or joining duty.
-- Small JPEGs (about 30-60 KB). The depot sees them on the live map and the trip page.
CREATE TABLE IF NOT EXISTS duty_photos (
  id          BIGSERIAL PRIMARY KEY,
  trip_id     BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  crew_id     BIGINT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  taken_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  bytes       INTEGER NOT NULL CHECK (bytes BETWEEN 1 AND 300000),
  photo       BYTEA NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS duty_photos_trip_idx ON duty_photos (trip_id);
CREATE INDEX IF NOT EXISTS duty_photos_crew_idx ON duty_photos (crew_id, taken_at DESC);

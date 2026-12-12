-- Bus type shown to passengers: Ordinary / Express / Deluxe / Ultra Deluxe / Sleeper, and AC or Non-AC.
-- The bus has a default; each timetable departure can say what runs; the driver confirms at duty start.
ALTER TABLE buses ADD COLUMN IF NOT EXISTS service_class TEXT NOT NULL DEFAULT 'ORDINARY'
  CHECK (service_class IN ('ORDINARY','EXPRESS','DELUXE','ULTRA_DELUXE','SLEEPER'));
ALTER TABLE buses ADD COLUMN IF NOT EXISTS is_ac BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE route_schedules ADD COLUMN IF NOT EXISTS service_class TEXT
  CHECK (service_class IN ('ORDINARY','EXPRESS','DELUXE','ULTRA_DELUXE','SLEEPER'));
ALTER TABLE route_schedules ADD COLUMN IF NOT EXISTS is_ac BOOLEAN;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS service_class TEXT
  CHECK (service_class IN ('ORDINARY','EXPRESS','DELUXE','ULTRA_DELUXE','SLEEPER'));
ALTER TABLE trips ADD COLUMN IF NOT EXISTS is_ac BOOLEAN;

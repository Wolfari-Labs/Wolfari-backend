-- Additive: a saved order for a Trip's selected locations (the route). Existing rows keep the order
-- they were shown in (creation order); new rows start without a position and follow the ordered ones.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;
ALTER TABLE selected_locations ADD COLUMN position integer CHECK (position >= 0);
UPDATE selected_locations s SET position = ordered.n
FROM (
  SELECT id, row_number() OVER (PARTITION BY trip_id ORDER BY created_at, id) - 1 AS n
  FROM selected_locations
) ordered
WHERE ordered.id = s.id;
CREATE INDEX ix_selected_locations_order ON selected_locations (trip_id, position);
INSERT INTO schema_migrations(version) VALUES ('V007');
COMMIT;

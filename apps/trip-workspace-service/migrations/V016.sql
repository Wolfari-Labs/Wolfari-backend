-- Stable curated outfit references are separate from private uploaded media and never store client URLs.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;

CREATE FUNCTION dresscode_v11_valid_outfit_reference(attribute_name text, rule jsonb, outfit_id text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT outfit_id IS NULL OR coalesce(
    attribute_name='GARMENT' AND rule->>'mode' IN ('REQUIRED','RECOMMENDED')
    AND rule->>'name'=CASE outfit_id
      WHEN 'ao-dai' THEN 'Áo dài'
      WHEN 'ao-ngu-than' THEN 'Áo ngũ thân'
      WHEN 'ao-ba-ba' THEN 'Áo bà ba'
      WHEN 'ao-tu-than' THEN 'Áo tứ thân'
      WHEN 'ao-nhat-binh' THEN 'Áo Nhật Bình'
      WHEN 'thai-traditional' THEN 'Trang phục người Thái'
      WHEN 'red-dao-traditional' THEN 'Trang phục Dao Đỏ'
      WHEN 'trekking' THEN 'Trang phục trekking'
      ELSE NULL END,false);
$$;

ALTER TABLE dresscode_v11_options ADD COLUMN outfit_id text;
ALTER TABLE dresscode_v11_options ADD CONSTRAINT dresscode_v11_option_outfit_reference
  CHECK(dresscode_v11_valid_outfit_reference(attribute,value,outfit_id));

INSERT INTO schema_migrations(version) VALUES('V016');
COMMIT;

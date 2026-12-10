-- Import v4 concept references without rewriting historical options, votes or decisions.
BEGIN;
DO $$ BEGIN IF current_database() <> 'trip_db' THEN RAISE EXCEPTION 'Wrong database'; END IF; END $$;

CREATE OR REPLACE FUNCTION dresscode_v11_valid_outfit_reference(attribute_name text, rule jsonb, outfit_id text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT outfit_id IS NULL OR coalesce(
    attribute_name='GARMENT' AND rule->>'mode' IN ('REQUIRED','RECOMMENDED')
    AND rule->>'name'=CASE outfit_id
      -- Historical names remain exact; legacy references are not canonicalized in stored evidence.
      WHEN 'ao-dai' THEN 'Áo dài'
      WHEN 'ao-ngu-than' THEN 'Áo ngũ thân'
      WHEN 'ao-ba-ba' THEN 'Áo bà ba'
      WHEN 'ao-tu-than' THEN 'Áo tứ thân'
      WHEN 'ao-nhat-binh' THEN 'Áo Nhật Bình'
      WHEN 'thai-traditional' THEN 'Trang phục người Thái'
      WHEN 'red-dao-traditional' THEN 'Trang phục Dao Đỏ'
      WHEN 'trekking' THEN 'Trang phục trekking'
      WHEN 'ao-tac' THEN 'Việt phục áo tấc'
      WHEN 'tay-traditional' THEN 'Áo chàm Tày'
      WHEN 'ede-traditional' THEN 'Trang phục Ê Đê'
      WHEN 'co-ba-sai-gon' THEN 'Cô Ba Sài Gòn'
      WHEN 'european-debay' THEN 'Quý tộc châu Âu'
      WHEN 'breton-navy' THEN 'Trắng–xanh navy'
      WHEN 'vintage' THEN 'Vintage nâu–kem'
      WHEN 'linen' THEN 'Linen trắng–be'
      WHEN 'boho' THEN 'Boho tông cát'
      WHEN 'tropical' THEN 'Sơ mi họa tiết nhiệt đới'
      WHEN 'denim' THEN 'Denim nhóm'
      WHEN 'pastel-picnic' THEN 'Picnic pastel'
      -- Exact IDs and names from wolfari_concepts_anh_theo_dia_diem_v4_ngu_than.json.
      WHEN 'linen_casual' THEN 'Linen Casual'
      WHEN 'retro_vintage' THEN 'Retro Vintage'
      WHEN 'minimal_casual' THEN 'Minimalist Casual'
      WHEN 'modern_preppy' THEN 'Modern Preppy'
      WHEN 'parisian_chic' THEN 'Parisian Chic'
      WHEN 'smart_casual' THEN 'Smart Casual'
      WHEN 'korean_casual' THEN 'Korean Casual'
      WHEN 'retro_street' THEN 'Retro Street'
      WHEN 'city_streetwear' THEN 'Modern Streetwear'
      WHEN 'casual_denim' THEN 'Denim Casual'
      WHEN 'normcore' THEN 'Normcore Everyday'
      WHEN 'athleisure' THEN 'Athleisure'
      WHEN 'traditional_ao_dai' THEN 'Áo dài truyền thống'
      WHEN 'modern_ao_dai' THEN 'Áo dài cách tân'
      WHEN 'heritage_modest' THEN 'Heritage Smart'
      WHEN 'cottagecore' THEN 'Cottagecore'
      WHEN 'romantic_vintage' THEN 'Romantic Vintage'
      WHEN 'soft_casual' THEN 'Soft Casual'
      WHEN 'cozy_knit' THEN 'Cozy Knit'
      WHEN 'layered_autumn' THEN 'Autumn Layering'
      WHEN 'academia_vintage' THEN 'Academia Vintage'
      WHEN 'outdoor_gorpcore' THEN 'Gorpcore'
      WHEN 'functional_trekking' THEN 'Functional Trekking'
      WHEN 'camping_utility' THEN 'Camping Utility'
      WHEN 'rustic_outdoor' THEN 'Rustic Outdoor'
      WHEN 'coastal_chic' THEN 'Coastal Chic'
      WHEN 'mediterranean_linen' THEN 'Mediterranean Linen'
      WHEN 'resort_tropical' THEN 'Tropical Resort'
      WHEN 'boho_resort' THEN 'Boho Resort'
      WHEN 'nautical_casual' THEN 'Nautical Casual'
      WHEN 'crochet_resort' THEN 'Crochet Resort'
      WHEN 'surf_casual' THEN 'Surf Casual'
      WHEN 'resort_evening' THEN 'Resort Evening'
      WHEN 'sand_dune_explorer' THEN 'Desert Explorer'
      WHEN 'elegant_evening' THEN 'Evening Elegant'
      WHEN 'festival_casual' THEN 'Festival Casual'
      WHEN 'european_royalty' THEN 'European Royalty (minh họa)'
      WHEN 'ngu_than_hue' THEN 'Áo ngũ thân Huế'
      ELSE NULL END,false);
$$;

INSERT INTO schema_migrations(version) VALUES('V017');
COMMIT;

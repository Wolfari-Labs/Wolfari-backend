-- Retain the release-matched canonical mappings, including merges recorded in the
-- legacy catalog. Reapply current lifecycle semantics only after region assignment.
CREATE TABLE old_ids AS
 SELECT p.wolfari_key,p.province_code,s.gers_id source_id,p.category FROM old p, unnest(p.sources) u(s)
 UNION ALL SELECT g.wolfari_key,'48',g.gers_id,k.category FROM old_golden_sources g JOIN golden k USING(wolfari_key);

CREATE MACRO fold(s) AS trim(regexp_replace(lower(strip_accents(replace(replace(coalesce(s,''),'đ','d'),'Đ','D'))),'[^a-z0-9]+',' ','g'));
CREATE TABLE basic_paths AS SELECT basic_category,mode(array_to_string(taxonomy.hierarchy,'>') ORDER BY array_to_string(taxonomy.hierarchy,'>')) path FROM raw WHERE taxonomy.hierarchy IS NOT NULL AND basic_category IS NOT NULL GROUP BY 1;
CREATE TABLE ov_inputs AS
 WITH selected AS (
 SELECT r.id source_id, bbox.xmin longitude,bbox.ymin latitude, addresses[1].country country,
   names."primary" name_vi,list_filter(names.rules, x->x."language"='en')[1].value AS name_en,
   list_sort(list_distinct(list_transform(coalesce(names.rules,[]),x->x.value))) AS aliases,
   addresses[1].freeform address,coalesce(array_to_string(taxonomy.hierarchy,'>'),bp.path) AS path,r.confidence,
   operating_status,list_sort(list_distinct(list_filter(list_transform(sources,s->s.license),v->v IS NOT NULL))) licenses,
   list_sort(list_distinct(list_filter(list_transform(sources,s->s.dataset),v->v IS NOT NULL))) attribution,
   websites[1] website FROM raw r LEFT JOIN basic_paths bp USING(basic_category)
 )
 SELECT 'overture' AS source,s.*,m.wolfari_key previous_key,m.province_code previous_province,coalesce(m.category,t.category,'other') category,
  CASE WHEN m.wolfari_key IS NOT NULL THEN NULL
    WHEN NOT regexp_matches(coalesce(s.name_vi,''),'\pL') OR (fold(s.name_vi)<>'' AND fold(s.name_vi)=fold(s.address))
      OR regexp_matches(fold(s.name_vi),'^(so nha|so|hem|kiet|ngo|ngach|lo|to) [0-9]')
      OR (regexp_matches(fold(s.name_vi),'^[0-9]+[a-z]?( [0-9]+[a-z]?)* ') AND starts_with(fold(s.address),fold(s.name_vi))) THEN 'bad_name'
    ELSE t.excluded END AS excluded
 FROM selected s LEFT JOIN old_ids m USING(source_id) LEFT JOIN taxonomy t ON t.path IS NOT DISTINCT FROM s.path;

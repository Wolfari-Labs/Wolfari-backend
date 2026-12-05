CREATE TABLE records AS SELECT o.source,o.source_id,coalesce(o.previous_key,'ov-'||o.source_id) AS identity_key,
 o.name_en,o.aliases,o.address,o.confidence,o.previous_province,o.longitude,o.latitude,o.name_vi,o.category, o.operating_status,o.excluded, array_to_string(o.licenses,'; ') license,
 '© Overture Maps Foundation; '||array_to_string(o.attribution,'; ') attribution,o.website,'PROVIDER_REPORTED' quality,
 ov_release() source_release,ov_fetched() fetched_at, NULL::VARCHAR raw_hours,NULL::DOUBLE duration_min
 FROM ov_inputs o
 UNION ALL BY NAME SELECT s.source,s.source_id,coalesce(s.previous_key,'osm-'||replace(s.source_id,'/','-')) identity_key,
 s.name_en,s.aliases,s.address,NULL::DOUBLE confidence,s.longitude,s.latitude,s.name_vi,s.category,s.operating_status,CASE WHEN nullif(trim(s.name_vi),'') IS NULL THEN 'bad_name' END excluded,
 'ODbL-1.0' license,'© OpenStreetMap contributors' attribution,s.website,s.quality,osm_release() source_release,s.raw_hours FROM osm_inputs s
 UNION ALL BY NAME SELECT 'golden' AS source,g.wolfari_key source_id,g.wolfari_key identity_key,g.lon::DOUBLE longitude,g.lat::DOUBLE latitude,
 g.name_vi,g.category,'ODbL-1.0' license,'© OpenStreetMap contributors' attribution,'PROVIDER_REPORTED' quality,
 'golden-csv-v1' source_release,g.duration::DOUBLE duration_min FROM golden g;
CREATE TABLE reviewed AS
 SELECT r.*,a.province_code,a.assignment_method,
 CASE WHEN NOT coalesce(valid_coord(longitude,latitude),false) THEN 'INVALID_COORDINATE'
      WHEN a.province_code IS NULL OR a.province_code NOT IN (SELECT code FROM scope) THEN 'OUTSIDE_SCOPE'
      WHEN previous_province IS NOT NULL AND previous_province NOT IN (SELECT code FROM scope) THEN 'OUTSIDE_MAPPING_COLLISION'
      WHEN excluded IS NOT NULL THEN excluded
      WHEN nullif(license,'') IS NULL THEN 'LICENSE_MISSING' END reason
 FROM records r LEFT JOIN assignment a USING(source,source_id);

CREATE TABLE chosen AS SELECT *,count(*) OVER(PARTITION BY round(latitude,6),round(longitude,6))>=20 coord_pileup
 FROM (SELECT * FROM reviewed WHERE reason IS NULL
 QUALIFY row_number() OVER(PARTITION BY identity_key ORDER BY
 CASE WHEN source='golden' OR identity_key='ov-'||source_id THEN 0 ELSE 1 END,source_id)=1);
CREATE TABLE dispositions AS SELECT r.source,r.source_id,
 CASE WHEN r.reason IS NULL THEN r.identity_key END wolfari_key,r.province_code,r.category,
 CASE WHEN r.reason='OUTSIDE_SCOPE' THEN 'out-of-scope' WHEN r.reason IN ('INVALID_COORDINATE','OUTSIDE_MAPPING_COLLISION','LICENSE_MISSING') THEN 'quarantined'
      WHEN r.reason IS NOT NULL THEN 'excluded-by-rule' WHEN c.source=r.source AND c.source_id=r.source_id THEN 'accepted' ELSE 'merged' END disposition,
 coalesce(r.reason, CASE WHEN c.source=r.source AND c.source_id=r.source_id THEN 'SOURCE_ID' ELSE 'RETAINED_EXACT_SOURCE_MAPPING' END) reason,
 r.license,r.source_release,r.fetched_at FROM reviewed r LEFT JOIN chosen c ON c.identity_key=r.identity_key;

CREATE TABLE field_evidence AS
 SELECT d.wolfari_key,o.source_id,'osm' AS source, osm_release() source_release,kind,raw, 
 CASE WHEN kind='ACCESS' THEN coalesce(h.status,'NOT_AVAILABLE') ELSE 'UNKNOWN' END status,h.normalized
 FROM osm_inputs o JOIN dispositions d ON d.source=o.source AND d.source_id=o.source_id
 CROSS JOIN LATERAL (VALUES ('ACCESS',o.raw_hours),('SERVICE',o.service_times),('COLLECTION',o.collection_times),('LAST_ADMISSION',o.last_admission)) t(kind,raw)
 LEFT JOIN hours h ON t.kind='ACCESS' AND h.raw_hours=t.raw WHERE d.wolfari_key IS NOT NULL AND (kind='ACCESS' OR raw IS NOT NULL);
CREATE MACRO ev(src,id,rev,lic,credit,fetched) AS json_object('source',src,'record_id',id,'revision',rev,'license',lic,'attribution',credit,'fetched_at',fetched);
CREATE MACRO field_value(v,s,e,st) AS json_object('value',v,'origin','PROVIDER','status',s,'evidence',e,'stale',st);

CREATE TABLE catalog AS
 WITH hs AS (SELECT wolfari_key,first(source_id ORDER BY source_id) source_id,first(status ORDER BY source_id) status,
  first(normalized ORDER BY source_id) normalized,count(DISTINCT raw) raw_variants
  FROM field_evidence WHERE kind='ACCESS' GROUP BY 1),
 enriched AS (SELECT c.*, ev(c.source,c.source_id,c.source_release,c.license,c.attribution,c.fetched_at) src_ev,
 ev('boundary',c.province_code,boundary_rev(),'MIT','thanglequoc/vietnamese-provinces-database',NULL) region_ev,
 h.source_id hours_id,CASE WHEN h.raw_variants>1 THEN 'CONFLICT' ELSE coalesce(h.status,'NOT_FETCHED') END hours_status,
 CASE WHEN h.raw_variants<=1 THEN h.normalized::JSON END hours_value FROM chosen c LEFT JOIN hs h ON h.wolfari_key=c.identity_key)
 SELECT identity_key wolfari_key,name_vi,name_en,aliases,address,confidence,category,latitude,longitude,province_code,source source_dataset,source_release,fetched_at,license,attribution,operating_status,
 operating_status IS DISTINCT FROM 'permanently_closed' discoverable,coord_pileup,website,
 json_object('version','dss-facts-v1','canonical_key',identity_key,'catalog_revision',catalog_rev(),
 'coordinates',field_value(json_object('latitude',latitude,'longitude',longitude,'quality',CASE WHEN coord_pileup THEN 'SUSPECT' ELSE quality END,'pileup',coord_pileup),'SOURCE_SUPPORTED',src_ev,NULL),
 'region',field_value(json_object('code',province_code,'boundary_revision',boundary_rev()),'SOURCE_SUPPORTED',region_ev,NULL),
 'hours',field_value(hours_value,hours_status,CASE WHEN hours_id IS NOT NULL THEN ev('osm',hours_id,osm_release(),'ODbL-1.0','© OpenStreetMap contributors',NULL) END,NULL),
 'duration_minutes',field_value(duration_min,CASE WHEN duration_min>0 THEN 'SOURCE_SUPPORTED' ELSE 'NOT_FETCHED' END,CASE WHEN duration_min>0 THEN src_ev END,NULL)) AS planning_facts
 FROM enriched;

-- A shared name and nearby coordinate can nominate a pair, never authorize a merge.
CREATE TABLE possible_duplicates AS
 WITH names AS (SELECT wolfari_key,source_dataset,province_code,fold(name_vi) f,category,latitude,longitude FROM catalog),
 pairs AS (SELECT a.wolfari_key first_key,b.wolfari_key second_key,
  ST_Distance_Sphere(ST_Point(a.latitude,a.longitude),ST_Point(b.latitude,b.longitude)) distance_m
  FROM names a JOIN names b ON a.source_dataset='osm' AND b.source_dataset<>'osm' AND a.province_code=b.province_code
   AND a.category=b.category AND a.f=b.f AND a.f<>'' AND abs(a.latitude-b.latitude)<0.0014 AND abs(a.longitude-b.longitude)<0.0015)
 SELECT *,'SAME_NAME_CATEGORY_NEARBY' reason FROM pairs WHERE distance_m<=150;

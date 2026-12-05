-- PBF eligibility: supported tourism/amenity/leisure/heritage/retail/transport
-- objects and exact previously retained golden IDs. No public geocoder request.
CREATE MACRO osm_category(t) AS CASE
 WHEN t['tourism'] IN ('hotel','motel','guest_house','hostel','resort','apartment','chalet') THEN 'accommodation'
 WHEN t['tourism'] IN ('museum','gallery','zoo','theme_park','viewpoint','attraction') THEN t['tourism']
 WHEN t['tourism']='aquarium' THEN 'zoo' WHEN t['tourism']='camp_site' THEN 'campground'
 WHEN t['tourism']='artwork' THEN 'attraction' WHEN t['historic'] IS NOT NULL THEN 'historic'
 WHEN t['amenity'] IN ('restaurant','fast_food','food_court') THEN 'restaurant'
 WHEN t['amenity']='cafe' THEN 'cafe' WHEN t['amenity']='place_of_worship' THEN 'temple'
 WHEN t['amenity']='marketplace' THEN 'market' WHEN t['amenity'] IN ('bar','pub','nightclub') THEN 'bar_nightlife'
 WHEN t['amenity'] IN ('theatre','arts_centre') THEN 'performance_venue'
 WHEN t['amenity'] IN ('bus_station','ferry_terminal') OR t['railway']='station' OR t['aeroway']='aerodrome' THEN 'transport_hub'
 WHEN t['amenity'] IN ('atm','post_office','bureau_de_change') OR t['tourism']='information' THEN 'traveler_service'
 WHEN t['leisure'] IN ('playground','park','water_park') THEN t['leisure']
 WHEN t['leisure'] IN ('sports_centre','stadium','golf_course') THEN 'sports_recreation'
 WHEN t['leisure']='nature_reserve' THEN 'nature_area'
 WHEN t['natural']='beach' THEN 'beach' WHEN t['natural']='cave_entrance' THEN 'cave'
 WHEN t['waterway']='waterfall' THEN 'waterfall' WHEN t['shop'] IS NOT NULL THEN 'shopping' END;

CREATE TABLE osm_selected AS
 SELECT o.kind::VARCHAR kind,o.id,o.kind::VARCHAR||'/'||o.id source_id,o.tags,o.refs,o.ref_types,o.ref_roles,
  o.lat,o.lon,coalesce(g.category,osm_category(o.tags)) category,g.wolfari_key previous_key
 FROM (SELECT * FROM pbf_source WHERE tags IS NOT NULL AND cardinality(tags)>0) o
 LEFT JOIN golden g ON o.kind::VARCHAR||'/'||o.id=g.osm_ref
 WHERE osm_category(o.tags) IS NOT NULL OR g.wolfari_key IS NOT NULL;

-- Recover geometry of mapped ways from ordered member nodes. Missing refs
-- invalidate the geometry. A representative surface point is never called an entrance.
CREATE TABLE osm_way_refs AS SELECT id,unnest(refs) node_id,generate_subscripts(refs,1) seq,length(refs) expected FROM osm_selected WHERE kind='way';
CREATE TABLE osm_wanted_nodes AS SELECT DISTINCT node_id FROM osm_way_refs UNION SELECT unnest(refs) FROM osm_selected WHERE kind='relation';
CREATE TABLE osm_nodes AS SELECT id,lon,lat FROM pbf_source o SEMI JOIN osm_wanted_nodes n ON n.node_id=o.id WHERE kind='node';
CREATE TABLE osm_way_points AS WITH lines AS (
 SELECT w.id,ST_MakeLine(list(ST_Point(n.lon,n.lat) ORDER BY seq)) line
 FROM osm_way_refs w JOIN osm_nodes n ON w.node_id=n.id
 GROUP BY w.id HAVING count(*)=max(w.expected) AND count(*)>=2
), shapes AS (SELECT id,CASE WHEN ST_IsClosed(line) AND ST_NPoints(line)>=4 AND ST_IsSimple(line) THEN ST_MakePolygon(line) ELSE line END shape FROM lines)
 SELECT id,ST_PointOnSurface(shape) pt FROM shapes;

-- A relation with an explicit label node can use the label. Otherwise leave
-- geometry unresolved unless a reviewed exact match supplies its location.
CREATE TABLE osm_labels AS WITH refs AS (
 SELECT id,unnest(refs) AS member_id,unnest(ref_roles) AS role,unnest(ref_types) AS ref_type FROM osm_selected WHERE kind='relation')
 SELECT r.id,first(n.lon) lon,first(n.lat) lat FROM refs r JOIN osm_nodes n ON r.member_id=n.id
 WHERE r.ref_type='node' AND role='label' GROUP BY r.id HAVING count(*)=1;
CREATE TABLE osm_inputs AS SELECT 'osm' AS source,o.source_id,coalesce(o.lon,ST_X(w.pt),l.lon,g.lon::DOUBLE) longitude,
 coalesce(o.lat,ST_Y(w.pt),l.lat,g.lat::DOUBLE) latitude,
 NULL::VARCHAR country,coalesce(o.tags['name:vi'],o.tags['name'],o.tags['name:en'],g.name_vi) name_vi,
 o.tags['name:en'] name_en,string_split(o.tags['alt_name'],';') aliases,coalesce(o.tags['addr:full'],nullif(concat_ws(' ',o.tags['addr:housenumber'],o.tags['addr:street']),'')) address, o.category,o.previous_key,o.tags['opening_hours'] raw_hours,o.tags['service_times'] service_times,
 o.tags['collection_times'] collection_times,o.tags['opening_hours:last_admission'] last_admission,
 coalesce(o.tags['website'],o.tags['contact:website']) website,
 CASE WHEN coalesce(o.tags['disused'],o.tags['abandoned'])='yes' THEN 'permanently_closed' END operating_status,
 CASE WHEN o.tags['entrance'] IN ('main','yes') AND o.kind='node' THEN 'ENTRANCE' ELSE 'PROVIDER_REPORTED' END quality
 FROM osm_selected o LEFT JOIN osm_way_points w ON o.kind='way' AND w.id=o.id
 LEFT JOIN osm_labels l ON o.kind='relation' AND l.id=o.id LEFT JOIN golden g ON g.wolfari_key=o.previous_key;

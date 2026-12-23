-- Wolfari trip_db. Install once on an empty database with its application role.
-- Final schema of 90336eb, including constraints, triggers, and required reference rows.
BEGIN;
DO $$ BEGIN
    IF current_database() <> 'trip_db' OR current_user <> 'trip_app' THEN
        RAISE EXCEPTION 'Wrong database or role';
    END IF;
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO trip_app;
SET LOCAL search_path = public;
-- Trigger functions may refer to tables declared later in the same transaction.
SET LOCAL check_function_bodies = false;

CREATE FUNCTION public.dresscode_lock_options() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE proposal_status text; proposal uuid;
BEGIN
  proposal := CASE WHEN TG_OP='DELETE' THEN OLD.proposal_id ELSE NEW.proposal_id END;
  SELECT status INTO proposal_status FROM dresscode_proposals WHERE id=proposal FOR UPDATE;
  IF proposal_status='DRAFT' THEN
    RETURN CASE WHEN TG_OP='DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP='INSERT' AND proposal_status='VOTING' THEN
    PERFORM 1 FROM dresscode_polls
      WHERE proposal_id=proposal AND status='OPEN' AND closes_at>clock_timestamp()
      FOR UPDATE;
    IF FOUND THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Published dresscode choices cannot change; additions require an open poll'
    USING ERRCODE='23514';
END $$;

CREATE FUNCTION public.dresscode_v11_combination_decision_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE selected_count integer; combination_count integer;
BEGIN
  IF EXISTS(SELECT 1 FROM jsonb_each(NEW.attributes) a JOIN dresscode_v11_options o
    ON o.id=(a.value->'provenance'->>'option_id')::uuid
    WHERE o.proposal_id=NEW.proposal_id AND o.combination_id IS NOT NULL) THEN
    SELECT count(*),count(DISTINCT o.combination_id) INTO selected_count,combination_count
      FROM jsonb_each(NEW.attributes) a JOIN dresscode_v11_options o
      ON o.id=(a.value->'provenance'->>'option_id')::uuid
      WHERE o.proposal_id=NEW.proposal_id AND o.combination_id IS NOT NULL;
    IF selected_count<>2 OR combination_count<>1 THEN
      RAISE EXCEPTION 'A decision must choose one complete combination' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.dresscode_v11_combination_identity_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.round_id IS NOT NULL AND NEW.combination_id IS DISTINCT FROM OLD.combination_id THEN
    RAISE EXCEPTION 'Published combination identity is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.dresscode_v11_combination_options_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE bucket record;
BEGIN
  IF TG_OP='DELETE' THEN bucket:=OLD; ELSE bucket:=NEW; END IF;
    IF EXISTS(SELECT 1 FROM dresscode_v11_options WHERE proposal_id=bucket.proposal_id
      AND round_id IS NOT DISTINCT FROM bucket.round_id AND combination_id IS NOT NULL) THEN
      IF NOT EXISTS(SELECT 1 FROM dresscode_v11_proposals WHERE id=bucket.proposal_id
        AND required_attributes @> ARRAY['COLOR','GARMENT']::text[])
        OR (bucket.round_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dresscode_v11_rounds
          WHERE id=bucket.round_id AND attributes @> ARRAY['COLOR','GARMENT']::text[]))
        OR EXISTS(SELECT 1 FROM dresscode_v11_options WHERE proposal_id=bucket.proposal_id
        AND round_id IS NOT DISTINCT FROM bucket.round_id AND
        (combination_id IS NULL OR
          (attribute='COLOR' AND value->>'mode' NOT IN ('FIXED','FREE')) OR
          (attribute='GARMENT' AND value->>'mode' NOT IN ('REQUIRED','FREE'))))
        OR EXISTS(SELECT combination_id FROM dresscode_v11_options
          WHERE proposal_id=bucket.proposal_id AND round_id IS NOT DISTINCT FROM bucket.round_id
          GROUP BY combination_id HAVING count(*)<>2 OR count(DISTINCT attribute)<>2) THEN
        RAISE EXCEPTION 'Complete color and garment combinations required' USING ERRCODE='23514';
      END IF;
    END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.dresscode_v11_combination_vote_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE answer_count integer; combination_count integer;
BEGIN
  IF EXISTS(SELECT 1 FROM dresscode_v11_options WHERE round_id=NEW.poll_id AND combination_id IS NOT NULL) THEN
    SELECT count(*),count(DISTINCT o.combination_id) INTO answer_count,combination_count
      FROM dresscode_v11_votes v JOIN dresscode_v11_options o ON o.id=v.option_id
      WHERE v.poll_id=NEW.poll_id AND v.member_id=NEW.member_id AND o.combination_id IS NOT NULL;
    IF answer_count<>2 OR combination_count<>1 THEN
      RAISE EXCEPTION 'A ballot must choose one complete combination' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.dresscode_v11_decision_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE proposal record; attribute_name text; evidence jsonb; frozen jsonb; cached jsonb; option_rule jsonb;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Official decisions are retained as history' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM trips WHERE id=NEW.trip_id FOR UPDATE;
  IF TG_OP='UPDATE' THEN
    IF (to_jsonb(NEW)-ARRAY['active','ended_at']) IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['active','ended_at']) OR (NOT OLD.active AND NEW.active) THEN
      RAISE EXCEPTION 'Decision content is immutable; confirm a replacement instead' USING ERRCODE='23514';
    END IF;
  ELSE
    IF NOT EXISTS(
      SELECT 1 FROM trip_members m JOIN trips t ON t.id=m.trip_id
      WHERE m.trip_id=NEW.trip_id AND m.user_id=NEW.decided_by AND m.role='OWNER'
        AND m.left_at IS NULL AND t.archived_at IS NULL AND t.deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'Only the current trip owner can confirm a decision' USING ERRCODE='23514';
    END IF;
    SELECT * INTO proposal FROM dresscode_v11_proposals
      WHERE id=NEW.proposal_id AND trip_id=NEW.trip_id FOR UPDATE;
    IF NOT FOUND OR proposal.status NOT IN ('DRAFT','CLOSED')
      OR NOT (NEW.attributes ?& proposal.required_attributes) THEN
      RAISE EXCEPTION 'Every required attribute must be included in the official decision'
        USING ERRCODE='23514';
    END IF;
    IF EXISTS(SELECT 1 FROM dresscode_v11_rounds WHERE proposal_id=NEW.proposal_id) THEN
      IF NOT (proposal.ready_results ?& proposal.required_attributes) THEN
        RAISE EXCEPTION 'Every question must have a frozen ready result before confirmation'
          USING ERRCODE='23514';
      END IF;
      FOREACH attribute_name IN ARRAY proposal.required_attributes LOOP
        evidence:=NEW.attributes->attribute_name->'provenance';
        cached:=proposal.ready_results->attribute_name;
        IF evidence->>'origin' IS DISTINCT FROM 'POLL'
          OR coalesce(evidence->>'poll_id','') !~ '^[0-9a-f-]{36}$'
          OR coalesce(evidence->>'option_id','') !~ '^[0-9a-f-]{36}$'
          OR cached->>'poll_id' IS DISTINCT FROM evidence->>'poll_id' THEN
          RAISE EXCEPTION 'A poll proposal cannot fall back to a direct or missing result'
            USING ERRCODE='23514';
        END IF;
        SELECT r.results->attribute_name,o.value INTO frozen,option_rule
          FROM dresscode_v11_rounds r JOIN dresscode_v11_options o
            ON o.round_id=r.id AND o.proposal_id=r.proposal_id AND o.trip_id=r.trip_id
              AND o.attribute=attribute_name AND o.id=(evidence->>'option_id')::uuid
          WHERE r.id=(evidence->>'poll_id')::uuid AND r.proposal_id=NEW.proposal_id
            AND r.trip_id=NEW.trip_id AND r.status='CLOSED';
        IF NOT FOUND OR jsonb_typeof(frozen->'winning_option_ids') IS DISTINCT FROM 'array'
          OR jsonb_typeof(cached->'winning_option_ids') IS DISTINCT FROM 'array'
          OR NOT ((frozen->'winning_option_ids') ? (evidence->>'option_id'))
          OR NOT ((cached->'winning_option_ids') ? (evidence->>'option_id'))
          OR option_rule IS DISTINCT FROM NEW.attributes->attribute_name->'rule'
          OR coalesce(frozen->>'total_votes','') !~ '^[1-9][0-9]*$' THEN
          RAISE EXCEPTION 'Only a winning option with valid frozen votes can be confirmed'
            USING ERRCODE='23514';
        END IF;
      END LOOP;
    END IF;
  END IF;
  RETURN NEW;
END $_$;

CREATE FUNCTION public.dresscode_v11_option_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE selected record; proposal record; round_row record; asset_count integer; published boolean;
BEGIN
  IF TG_OP='DELETE' THEN selected:=OLD; ELSE selected:=NEW; END IF;
  PERFORM 1 FROM trips WHERE id=selected.trip_id FOR UPDATE;
  SELECT * INTO proposal FROM dresscode_v11_proposals
    WHERE id=selected.proposal_id AND trip_id=selected.trip_id FOR UPDATE;
  IF NOT FOUND OR proposal.status IN ('CONFIRMED','CANCELLED') THEN
    RAISE EXCEPTION 'Published proposal options cannot be edited' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND
    ROW(NEW.id,NEW.trip_id,NEW.proposal_id,NEW.attribute)
      IS DISTINCT FROM ROW(OLD.id,OLD.trip_id,OLD.proposal_id,OLD.attribute) THEN
    RAISE EXCEPTION 'Option identity is immutable' USING ERRCODE='23514';
  END IF;
  SELECT EXISTS(SELECT 1 FROM dresscode_v11_rounds WHERE proposal_id=selected.proposal_id)
    INTO published;
  IF TG_OP IN ('UPDATE','DELETE') THEN
    IF OLD.round_id IS NOT NULL THEN
      RAISE EXCEPTION 'Published option content is immutable' USING ERRCODE='23514';
    END IF;
    IF published AND (
      TG_OP='DELETE' OR NEW.round_id IS NULL OR
      (to_jsonb(NEW)-'round_id') IS DISTINCT FROM (to_jsonb(OLD)-'round_id')
    ) THEN
      RAISE EXCEPTION 'Published proposal draft options are immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF selected.round_id IS NOT NULL THEN
    SELECT * INTO round_row FROM dresscode_v11_rounds
      WHERE id=selected.round_id AND proposal_id=selected.proposal_id
        AND trip_id=selected.trip_id FOR UPDATE;
    IF NOT FOUND OR round_row.status<>'OPEN' OR round_row.closes_at<=clock_timestamp()
      OR NOT (selected.attribute=ANY(round_row.attributes)) THEN
      RAISE EXCEPTION 'New options require an open unexpired round' USING ERRCODE='23514';
    END IF;
  ELSIF published OR proposal.status<>'DRAFT' THEN
    RAISE EXCEPTION 'New draft options require an unpublished draft' USING ERRCODE='23514';
  END IF;
  IF TG_OP<>'DELETE' THEN
    SELECT count(DISTINCT id) INTO asset_count FROM dresscode_v11_media_assets
      WHERE id=ANY(NEW.media_ids) AND trip_id=NEW.trip_id AND status<>'HIDDEN';
    IF asset_count<>cardinality(NEW.media_ids) THEN
      RAISE EXCEPTION 'Images must be distinct assets of the same trip' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN selected;
END $$;

CREATE FUNCTION public.dresscode_v11_poll_option_rule_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.round_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NEW.round_id IS NOT DISTINCT FROM OLD.round_id
    AND NEW.attribute IS NOT DISTINCT FROM OLD.attribute
    AND NEW.value IS NOT DISTINCT FROM OLD.value THEN RETURN NEW; END IF;
  IF (NEW.attribute='COLOR' AND coalesce(NEW.value->>'mode','') NOT IN ('FIXED','FREE'))
    OR (NEW.attribute='GARMENT' AND coalesce(NEW.value->>'mode','') NOT IN ('REQUIRED','FREE')) THEN
    RAISE EXCEPTION 'New poll options require a fixed color, a required garment or an explicit free choice'
      USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.dresscode_v11_proposal_deletion_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM 1 FROM trips WHERE id=OLD.trip_id FOR UPDATE;
  IF OLD.deleted_at IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Deleted Dresscode history is immutable' USING ERRCODE='23514';
  END IF;
  IF ROW(NEW.deleted_at,NEW.deleted_by) IS DISTINCT FROM ROW(OLD.deleted_at,OLD.deleted_by) THEN
    IF OLD.status<>'CANCELLED' OR NEW.status<>'CANCELLED' OR NEW.deleted_at IS NULL
      OR NEW.deleted_by IS NULL
      OR EXISTS(SELECT 1 FROM dresscode_v11_decisions WHERE proposal_id=OLD.id AND active)
      OR EXISTS(SELECT 1 FROM dresscode_v11_rounds WHERE proposal_id=OLD.id AND status='OPEN') THEN
      RAISE EXCEPTION 'Only an inactive cancelled Dresscode can leave the listings'
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.dresscode_v11_proposal_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM 1 FROM trips WHERE id=OLD.trip_id FOR UPDATE;
  IF NEW.id<>OLD.id OR NEW.trip_id<>OLD.trip_id THEN
    RAISE EXCEPTION 'Dresscode proposal identity is immutable' USING ERRCODE='23514';
  END IF;
  IF ROW(NEW.scope_type,NEW.scope_key,NEW.target_id,NEW.plan_date,NEW.session,NEW.title,
      NEW.instruction,NEW.required_attributes,NEW.selection_mode,NEW.activity_ids,NEW.base_fingerprint)
      IS DISTINCT FROM
     ROW(OLD.scope_type,OLD.scope_key,OLD.target_id,OLD.plan_date,OLD.session,OLD.title,
      OLD.instruction,OLD.required_attributes,OLD.selection_mode,OLD.activity_ids,OLD.base_fingerprint)
    AND EXISTS(SELECT 1 FROM dresscode_v11_rounds WHERE proposal_id=OLD.id) THEN
    RAISE EXCEPTION 'Dresscode proposal content is immutable after publication' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.dresscode_v11_replacement_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE proposal record; prior record; preserved jsonb;
BEGIN
  -- Serialize every replacement against the latest scope history, including inactive heads.
  PERFORM 1 FROM trips WHERE id=NEW.trip_id FOR UPDATE;
  SELECT * INTO proposal FROM dresscode_v11_proposals
    WHERE id=NEW.proposal_id AND trip_id=NEW.trip_id AND scope_key=NEW.scope_key FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A decision must belong to its typed scope proposal' USING ERRCODE='23514';
  END IF;
  SELECT * INTO prior FROM dresscode_v11_decisions
    WHERE trip_id=NEW.trip_id AND scope_key=NEW.scope_key
    ORDER BY scope_version DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    IF NEW.scope_version<>1 OR NEW.superseded_id IS NOT NULL
      OR (NEW.attributes-proposal.required_attributes)<>'{}'::jsonb THEN
      RAISE EXCEPTION 'A first decision must contain only its requested attributes at scope version one'
        USING ERRCODE='23514';
    END IF;
  ELSE
    IF NEW.superseded_id IS DISTINCT FROM prior.id
      OR NEW.scope_version::bigint<>prior.scope_version::bigint+1 THEN
      RAISE EXCEPTION 'A replacement must supersede the latest scope decision at its next version'
        USING ERRCODE='23514';
    END IF;
    preserved:=prior.attributes-proposal.required_attributes;
    IF (NEW.attributes-proposal.required_attributes) IS DISTINCT FROM preserved THEN
      RAISE EXCEPTION 'An unrequested attribute and its confirmation source must be preserved exactly'
        USING ERRCODE='23514';
    END IF;
    IF preserved<>'{}'::jsonb AND (
      NEW.snapshot->'selection_mode' IS DISTINCT FROM prior.snapshot->'selection_mode'
      OR NEW.snapshot->'activity_ids' IS DISTINCT FROM prior.snapshot->'activity_ids'
    ) THEN
      RAISE EXCEPTION 'Changing shared scope selection requires replacing every existing attribute'
        USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.dresscode_v11_round_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE eligible_count integer; completed_count integer;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Dresscode rounds are retained as history' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM trips WHERE id=NEW.trip_id FOR UPDATE;
  IF TG_OP='INSERT' THEN
    IF NOT EXISTS(SELECT 1 FROM dresscode_v11_proposals
      WHERE id=NEW.proposal_id AND trip_id=NEW.trip_id AND required_attributes @> NEW.attributes
        AND status NOT IN ('CONFIRMED','CANCELLED')) THEN
      RAISE EXCEPTION 'Round questions must belong to the pending proposal' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF ROW(NEW.id,NEW.trip_id,NEW.proposal_id,NEW.round_number,NEW.attributes,NEW.opened_at,NEW.closes_at,NEW.opened_by)
    IS DISTINCT FROM
     ROW(OLD.id,OLD.trip_id,OLD.proposal_id,OLD.round_number,OLD.attributes,OLD.opened_at,OLD.closes_at,OLD.opened_by) THEN
    RAISE EXCEPTION 'Published round identity, questions and deadline are immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.first_vote_at IS NOT NULL AND NEW.first_vote_at IS DISTINCT FROM OLD.first_vote_at THEN
    RAISE EXCEPTION 'The first-vote lock cannot be reset' USING ERRCODE='23514';
  END IF;
  IF OLD.status<>'OPEN' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Closed round results are frozen' USING ERRCODE='23514';
  END IF;
  IF NEW.status='CLOSED' AND OLD.status='OPEN' THEN
    IF clock_timestamp()>=OLD.closes_at THEN
      IF NEW.cutoff_at IS DISTINCT FROM OLD.closes_at THEN
        RAISE EXCEPTION 'Expired round cutoff must equal its published deadline' USING ERRCODE='23514';
      END IF;
    ELSE
      SELECT count(*) INTO eligible_count FROM trip_members
        WHERE trip_id=NEW.trip_id AND left_at IS NULL;
      SELECT count(*) INTO completed_count FROM trip_members m
        WHERE m.trip_id=NEW.trip_id AND m.left_at IS NULL
          AND NOT EXISTS(SELECT 1 FROM unnest(OLD.attributes) a(attribute)
            WHERE NOT EXISTS(SELECT 1 FROM dresscode_v11_votes v
              WHERE v.poll_id=OLD.id AND v.member_id=m.id AND v.attribute=a.attribute));
      IF eligible_count=0 OR completed_count<>eligible_count
        OR NEW.cutoff_at IS NULL OR NEW.cutoff_at>clock_timestamp() THEN
        RAISE EXCEPTION 'Early closure requires every current member to answer every question'
          USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.dresscode_v11_valid_attributes(value jsonb) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    AS $$
DECLARE item record;
BEGIN
  IF jsonb_typeof(value) IS DISTINCT FROM 'object' OR value='{}'::jsonb THEN
    RETURN false;
  END IF;
  FOR item IN SELECT key, val FROM jsonb_each(value) AS attrs(key,val) LOOP
    IF item.key NOT IN ('COLOR','GARMENT')
      OR jsonb_typeof(item.val) IS DISTINCT FROM 'object'
      OR NOT dresscode_v11_valid_rule(item.key,item.val->'rule')
      OR jsonb_typeof(item.val->'provenance') IS DISTINCT FROM 'object'
      OR coalesce(item.val->'provenance'->>'origin','') NOT IN ('DIRECT','POLL','LEGACY_UNKNOWN')
    THEN RETURN false; END IF;
  END LOOP;
  RETURN true;
END $$;

CREATE FUNCTION public.dresscode_v11_valid_outfit_reference(attribute_name text, rule jsonb, outfit_id text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT outfit_id IS NULL OR coalesce(
    attribute_name='GARMENT' AND rule->>'mode' IN ('REQUIRED','RECOMMENDED')
    AND CASE
      WHEN outfit_id='casual_nang_dong' AND rule->>'name'='Casual' THEN 'Casual dạo phố'
      ELSE rule->>'name'
    END=CASE outfit_id
      -- Keep the original ID/name pairs valid for saved options, votes and decisions.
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
      WHEN 'casual_nang_dong' THEN 'Casual dạo phố'
      WHEN 'nu_tinh_dao_pho' THEN 'Nữ tính dạo phố'
      WHEN 'vay_bay_bong' THEN 'Váy bay bổng'
      WHEN 'streetwear_phom_rong' THEN 'Streetwear phom rộng'
      WHEN 'y2k_duong_pho' THEN 'Y2K đường phố'
      WHEN 'retro_70s' THEN 'Retro thập niên 70'
      WHEN 'preppy_hoc_duong' THEN 'Preppy nhẹ'
      WHEN 'sporty_nang_dong' THEN 'Sporty casual'
      WHEN 'phoi_lop_troi_mat' THEN 'Layering nhiều lớp'
      WHEN 'thanh_lich_thanh_thi' THEN 'Thanh lịch tối giản'
      WHEN 'nghi_duong_bien' THEN 'Resort casual'
      WHEN 'do_bo_di_bien' THEN 'Đồ bộ đi biển'
      WHEN 'do_bo_nhiet_doi' THEN 'Đồ bộ nhiệt đới'
      WHEN 'outdoor_trekking' THEN 'Outdoor dã ngoại'
      WHEN 'ao_dai' THEN 'Áo dài'
      WHEN 'ao_ngu_than' THEN 'Áo ngũ thân tay chẽn'
      WHEN 'ao_ba_ba' THEN 'Áo bà ba'
      WHEN 'ao_tu_than' THEN 'Áo tứ thân'
      WHEN 'co_phuc_chau_au_ba_na' THEN 'Cổ phục châu Âu'
      WHEN 'ao_nhat_binh' THEN 'Áo Nhật Bình'
      WHEN 'ao_tac_tay_thung' THEN 'Áo tấc tay thụng'
      WHEN 'trang_phuc_mong' THEN 'Trang phục người Mông'
      WHEN 'trang_phuc_dao_do' THEN 'Trang phục Dao đỏ'
      WHEN 'trang_phuc_lo_lo' THEN 'Trang phục Lô Lô'
      WHEN 'ao_com_vay_thai' THEN 'Áo cóm & váy Thái'
      WHEN 'ao_cham_tay' THEN 'Trang phục người Tày'
      WHEN 'trang_phuc_e_de' THEN 'Trang phục Ê Đê'
      WHEN 'trang_phuc_co_tu' THEN 'Trang phục Cơ Tu'
      WHEN 'trang_phuc_khmer_nam_bo' THEN 'Trang phục Khmer Nam Bộ'
      WHEN 'trang_phuc_cham' THEN 'Trang phục Chăm truyền thống'
      WHEN 'boho_doi_cat' THEN 'Boho phóng khoáng'
      WHEN 'old_money_co_dien' THEN 'Old Money cổ điển'
      WHEN 'sporty_chic' THEN 'Sporty Chic'
      WHEN 'blokecore_ao_dau' THEN 'Blokecore áo đấu'
      WHEN 'tenniscore' THEN 'Tenniscore'
      WHEN 'balletcore' THEN 'Balletcore'
      WHEN 'coquette_lang_man' THEN 'Coquette lãng mạn'
      WHEN 'cottagecore_dong_que' THEN 'Cottagecore đồng quê'
      WHEN 'gorpcore_do_thi' THEN 'Gorpcore đường phố'
      WHEN 'workwear_utility' THEN 'Workwear casual'
      WHEN 'western_cowboy' THEN 'Western / Cowboy'
      WHEN 'rock_chic' THEN 'Rock Chic'
      WHEN 'kpop_stage' THEN 'K-pop Stage Style'
      WHEN 'festival_chic' THEN 'Festival Chic'
      WHEN 'pajama_party' THEN 'Đồ ngủ đồng bộ'
      WHEN 'ao_nhom_du_lich' THEN 'Áo nhóm du lịch'
      WHEN 'suit_chic' THEN 'Suit Chic'
      WHEN 'anime_cosplay' THEN 'Cosplay nhân vật'
      WHEN 'do_boi_nhom' THEN 'Đồ bơi nhóm'
      WHEN 'polo_casual' THEN 'Polo casual'
      WHEN 'so_mi_du_lich' THEN 'Sơ mi du lịch'
      WHEN 'casual_khoac_ngoai' THEN 'Casual khoác ngoài'
      WHEN 'set_dong_bo_dao_pho' THEN 'Set đồng bộ dạo phố'
      WHEN 'college_casual' THEN 'College casual'
      WHEN 'clean_fit' THEN 'Clean Fit'
      WHEN 'denim_on_denim' THEN 'Denim on Denim'
      WHEN 'retro_tracksuit_90s' THEN 'Retro Tracksuit 90s'
      WHEN 'city_boy_casual' THEN 'City Boy Casual'
      WHEN 'skater_casual' THEN 'Skater Casual'
      WHEN 'tropical_casual' THEN 'Tropical Casual'
      WHEN 'v13:nautical_casual' THEN 'Nautical – Thủy thủ'
      WHEN 'rugby_casual' THEN 'Rugby Casual'
      WHEN 'safari_casual' THEN 'Safari Casual'
      WHEN 'motorsport_casual' THEN 'Motorsport Casual'
      WHEN 'v13:normcore' THEN 'Normcore'
      WHEN 'techwear_urban' THEN 'Techwear đô thị'
      WHEN 'dark_academia' THEN 'Dark Academia'
      WHEN 'light_academia' THEN 'Light Academia'
      WHEN 'grunge_90s' THEN 'Grunge 90s'
      WHEN 'soft_girl' THEN 'Soft Girl'
      WHEN 'soft_boy' THEN 'Soft Boy'
      WHEN 'acubi_korean' THEN 'Acubi Korean'
      WHEN 'blokette' THEN 'Blokette'
      WHEN 'kidcore' THEN 'Kidcore'
      WHEN 'j_streetwear' THEN 'Japanese Streetwear'
      WHEN 'smart_casual_du_lich' THEN 'Smart Casual du lịch'
      WHEN 'hiphop_2000s' THEN 'Hip-hop 2000s'
      ELSE NULL END,false);
$$;

CREATE FUNCTION public.dresscode_v11_valid_rule(attribute_name text, rule jsonb) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    AS $_$
DECLARE mode text;
BEGIN
  IF jsonb_typeof(rule) IS DISTINCT FROM 'object'
    OR jsonb_typeof(rule->'mode') IS DISTINCT FROM 'string' THEN RETURN false; END IF;
  mode := rule->>'mode';
  IF mode IN ('FREE','INHERIT') THEN
    RETURN rule - 'mode' = '{}'::jsonb;
  END IF;
  IF attribute_name='COLOR' AND mode='FIXED' THEN
    RETURN coalesce(rule - ARRAY['mode','primary_color']::text[] = '{}'::jsonb
      AND jsonb_typeof(rule->'primary_color')='object'
      AND ((rule->'primary_color') - ARRAY['name_vi','hex']::text[]) = '{}'::jsonb
      AND jsonb_typeof(rule->'primary_color'->'name_vi')='string'
      AND jsonb_typeof(rule->'primary_color'->'hex')='string'
      AND coalesce(length(btrim(rule->'primary_color'->>'name_vi')),0) BETWEEN 1 AND 80
      AND coalesce(rule->'primary_color'->>'hex','') ~ '^#[0-9A-Fa-f]{6}$',false);
  END IF;
  IF attribute_name='GARMENT' AND mode IN ('REQUIRED','RECOMMENDED') THEN
    IF rule - ARRAY['mode','name','accepted_variants']::text[] <> '{}'::jsonb
      OR jsonb_typeof(rule->'name') IS DISTINCT FROM 'string'
      OR coalesce(length(btrim(rule->>'name')),0) NOT BETWEEN 1 AND 100
      OR jsonb_typeof(rule->'accepted_variants') IS DISTINCT FROM 'array' THEN
      RETURN false;
    END IF;
    IF jsonb_array_length(rule->'accepted_variants') NOT BETWEEN 0 AND 20 THEN RETURN false; END IF;
    RETURN NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(rule->'accepted_variants') item
      WHERE jsonb_typeof(item)<>'string'
        OR length(btrim(item #>> '{}')) NOT BETWEEN 1 AND 100
    ) AND (
      SELECT count(DISTINCT lower(normalize(btrim(item #>> '{}'),NFKC)))
      FROM jsonb_array_elements(rule->'accepted_variants') item
    )=jsonb_array_length(rule->'accepted_variants');
  END IF;
  RETURN false;
END $_$;

CREATE FUNCTION public.dresscode_v11_vote_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE round_row record;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Votes are retained as history' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM trips WHERE id=NEW.trip_id FOR UPDATE;
  SELECT * INTO round_row FROM dresscode_v11_rounds
    WHERE id=NEW.poll_id AND trip_id=NEW.trip_id AND proposal_id=NEW.proposal_id FOR UPDATE;
  IF NOT FOUND OR round_row.status<>'OPEN' OR round_row.closes_at<=clock_timestamp()
    OR NOT(NEW.attribute=ANY(round_row.attributes)) THEN
    RAISE EXCEPTION 'Voting is closed or the question does not belong to this round' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM trip_members WHERE id=NEW.member_id AND trip_id=NEW.trip_id
    AND left_at IS NULL AND joined_at<=clock_timestamp()) THEN
    RAISE EXCEPTION 'Only a current trip member can vote' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND
    ROW(NEW.poll_id,NEW.trip_id,NEW.proposal_id,NEW.attribute,NEW.member_id)
      IS DISTINCT FROM ROW(OLD.poll_id,OLD.trip_id,OLD.proposal_id,OLD.attribute,OLD.member_id) THEN
    RAISE EXCEPTION 'Vote identity is immutable' USING ERRCODE='23514';
  END IF;
  NEW.updated_at:=clock_timestamp();
  IF round_row.first_vote_at IS NULL THEN
    UPDATE dresscode_v11_rounds SET first_vote_at=NEW.updated_at WHERE id=NEW.poll_id;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.dresscode_valid_colors() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
BEGIN
  IF TG_OP='UPDATE' AND OLD.proposal_id<>NEW.proposal_id THEN
    RAISE EXCEPTION 'Dresscode option cannot change proposal' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.colors) c
    WHERE jsonb_typeof(c)<>'object' OR coalesce(c->>'hex','') !~ '^#[0-9A-Fa-f]{6}$'
      OR coalesce(length(btrim(c->>'name_vi')),0) NOT BETWEEN 1 AND 80) THEN
    RAISE EXCEPTION 'Invalid dresscode color' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $_$;

CREATE TABLE public.activities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    selected_location_id uuid,
    title character varying(255) NOT NULL,
    description text,
    starts_at timestamp with time zone,
    ends_at timestamp with time zone,
    "position" integer NOT NULL,
    status character varying(16) DEFAULT 'TODO'::character varying NOT NULL,
    completed_by_user_id uuid,
    completed_at timestamp with time zone,
    created_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    source character varying(20) DEFAULT 'MANUAL'::character varying NOT NULL,
    public_description text,
    activity_type character varying(40) DEFAULT 'OTHER'::character varying NOT NULL,
    scheduled_date date,
    duration_minutes numeric,
    duration_origin text,
    duration_policy_version text,
    CONSTRAINT activities_check CHECK (((duration_minutes IS NULL) = (duration_origin IS NULL))),
    CONSTRAINT activities_check1 CHECK (((duration_origin IS DISTINCT FROM 'POLICY_ESTIMATE'::text) OR (duration_policy_version IS NOT NULL))),
    CONSTRAINT activities_duration_minutes_check CHECK ((duration_minutes > (0)::numeric)),
    CONSTRAINT ck_activities_1 CHECK ((((starts_at IS NULL) AND (ends_at IS NULL)) OR ((starts_at IS NOT NULL) AND (ends_at IS NOT NULL) AND (ends_at > starts_at)))),
    CONSTRAINT ck_activities_2 CHECK (("position" >= 0)),
    CONSTRAINT ck_activities_3 CHECK (((status)::text = ANY ((ARRAY['TODO'::character varying, 'COMPLETED'::character varying])::text[]))),
    CONSTRAINT ck_activities_4 CHECK (((((status)::text = 'TODO'::text) AND (completed_at IS NULL) AND (completed_by_user_id IS NULL)) OR (((status)::text = 'COMPLETED'::text) AND (completed_at IS NOT NULL) AND (completed_by_user_id IS NOT NULL)))),
    CONSTRAINT ck_activities_5 CHECK (((source)::text = ANY ((ARRAY['MANUAL'::character varying, 'DSS'::character varying])::text[]))),
    CONSTRAINT ck_activities_scheduled_date CHECK (((scheduled_date IS NULL) OR ((starts_at IS NULL) AND (ends_at IS NULL) AND ((scheduled_date >= '0001-01-01'::date) AND (scheduled_date <= '9999-12-31'::date)))))
);

COMMENT ON COLUMN public.activities.completed_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.activities.created_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.activities.scheduled_date IS 'Calendar day in Trip timezone, only for untimed activities; NULL means unscheduled or timed.';

CREATE TABLE public.dress_codes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    scope_type character varying(16) NOT NULL,
    plan_date date,
    activity_id uuid,
    label character varying(100) NOT NULL,
    description text,
    created_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    source character varying(20) DEFAULT 'MANUAL'::character varying NOT NULL,
    public_description text,
    reference_image_key text,
    CONSTRAINT ck_dress_codes_1 CHECK (((((scope_type)::text = 'TRIP'::text) AND (plan_date IS NULL) AND (activity_id IS NULL)) OR (((scope_type)::text = 'DAY'::text) AND (plan_date IS NOT NULL) AND (activity_id IS NULL)) OR (((scope_type)::text = 'ACTIVITY'::text) AND (plan_date IS NULL) AND (activity_id IS NOT NULL)))),
    CONSTRAINT ck_dress_codes_2 CHECK (((source)::text = ANY ((ARRAY['MANUAL'::character varying, 'DSS'::character varying])::text[]))),
    CONSTRAINT ck_dress_reference_image_scope CHECK (((reference_image_key IS NULL) OR ((reference_image_key ~~ (('trips/'::text || (trip_id)::text) || '/dress-images/%'::text)) AND (reference_image_key ~ '^trips/[0-9a-f-]{36}/dress-images/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'::text))))
);

COMMENT ON COLUMN public.dress_codes.created_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.dresscode_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    proposal_id uuid,
    action text NOT NULL,
    actor_user_id uuid,
    correlation_id uuid NOT NULL,
    plan_version integer,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT dresscode_audit_plan_version_check CHECK (((plan_version IS NULL) OR (plan_version > 0)))
);

CREATE TABLE public.dresscode_decisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    proposal_id uuid NOT NULL,
    option_id uuid NOT NULL,
    scope_key text NOT NULL,
    scope_version integer NOT NULL,
    active boolean DEFAULT true NOT NULL,
    superseded_id uuid,
    legacy_dress_code_id uuid,
    effective_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    ended_at timestamp with time zone,
    decided_by uuid NOT NULL,
    CONSTRAINT dresscode_decisions_check CHECK (((active AND (ended_at IS NULL)) OR ((NOT active) AND (ended_at IS NOT NULL)))),
    CONSTRAINT dresscode_decisions_scope_version_check CHECK ((scope_version > 0))
);

CREATE TABLE public.dresscode_options (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    proposal_id uuid NOT NULL,
    label character varying(100) NOT NULL,
    colors jsonb NOT NULL,
    instruction text,
    "position" integer NOT NULL,
    CONSTRAINT dresscode_options_colors_check CHECK (((jsonb_typeof(colors) = 'array'::text) AND ((jsonb_array_length(colors) >= 1) AND (jsonb_array_length(colors) <= 8)))),
    CONSTRAINT dresscode_options_instruction_check CHECK ((length(instruction) <= 10000)),
    CONSTRAINT dresscode_options_label_check CHECK ((length(btrim((label)::text)) > 0)),
    CONSTRAINT dresscode_options_position_check CHECK ((("position" >= 0) AND ("position" <= 9)))
);

CREATE TABLE public.dresscode_pairwise_challenges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    recommendation_id uuid NOT NULL,
    participant_hash text NOT NULL,
    color_a text NOT NULL,
    color_b text NOT NULL,
    display_order jsonb NOT NULL,
    expires_at timestamp with time zone DEFAULT (clock_timestamp() + '00:30:00'::interval) NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT dresscode_pairwise_challenges_check CHECK ((color_b <> color_a)),
    CONSTRAINT dresscode_pairwise_challenges_participant_hash_check CHECK ((participant_hash ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE public.dresscode_pairwise_feedback (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    challenge_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    participant_hash text NOT NULL,
    context_snapshot jsonb NOT NULL,
    model_version text NOT NULL,
    color_a text NOT NULL,
    color_b text NOT NULL,
    chosen_color_id text NOT NULL,
    display_order jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT dresscode_pairwise_feedback_check CHECK (((chosen_color_id = color_a) OR (chosen_color_id = color_b))),
    CONSTRAINT dresscode_pairwise_feedback_participant_hash_check CHECK ((participant_hash ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE public.dresscode_poll_electorate (
    poll_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    member_id uuid NOT NULL
);

CREATE TABLE public.dresscode_polls (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    proposal_id uuid NOT NULL,
    status text DEFAULT 'OPEN'::text NOT NULL,
    opened_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    closes_at timestamp with time zone NOT NULL,
    closed_at timestamp with time zone,
    tally jsonb,
    opened_by uuid NOT NULL,
    CONSTRAINT dresscode_polls_check CHECK ((closes_at > opened_at)),
    CONSTRAINT dresscode_polls_check1 CHECK ((((status = 'OPEN'::text) AND (closed_at IS NULL)) OR ((status <> 'OPEN'::text) AND (closed_at IS NOT NULL)))),
    CONSTRAINT dresscode_polls_status_check CHECK ((status = ANY (ARRAY['OPEN'::text, 'CLOSED'::text, 'CANCELLED'::text])))
);

CREATE TABLE public.dresscode_proposals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    scope_type text NOT NULL,
    scope_key text NOT NULL,
    target_id text,
    plan_date date,
    session text,
    title character varying(100) NOT NULL,
    instruction text,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    source text DEFAULT 'MANUAL'::text NOT NULL,
    recommendation_id uuid,
    reference_image_key text,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT dresscode_proposals_check CHECK ((((scope_type = 'TRIP'::text) AND (scope_key = 'TRIP'::text) AND (target_id IS NULL) AND (plan_date IS NULL) AND (session IS NULL)) OR ((scope_type = 'ACTIVITY'::text) AND (target_id ~ '^[0-9a-f-]{36}$'::text) AND (scope_key = ('ACTIVITY:'::text || target_id)) AND (plan_date IS NULL) AND (session IS NULL)) OR ((scope_type = 'DAY'::text) AND (plan_date IS NOT NULL) AND (target_id = to_char((plan_date)::timestamp with time zone, 'YYYY-MM-DD'::text)) AND (scope_key = ('DAY:'::text || target_id)) AND (session IS NULL)) OR ((scope_type = 'SESSION'::text) AND (plan_date IS NOT NULL) AND (target_id IS NULL) AND (session = ANY (ARRAY['MORNING'::text, 'AFTERNOON'::text, 'EVENING'::text])) AND (scope_key = ((('SESSION:'::text || to_char((plan_date)::timestamp with time zone, 'YYYY-MM-DD'::text)) || ':'::text) || session))))),
    CONSTRAINT dresscode_proposals_check1 CHECK (((reference_image_key IS NULL) OR (reference_image_key ~~ (('trips/'::text || (trip_id)::text) || '/dress-images/%'::text)))),
    CONSTRAINT dresscode_proposals_instruction_check CHECK ((length(instruction) <= 10000)),
    CONSTRAINT dresscode_proposals_scope_type_check CHECK ((scope_type = ANY (ARRAY['ACTIVITY'::text, 'SESSION'::text, 'DAY'::text, 'TRIP'::text]))),
    CONSTRAINT dresscode_proposals_source_check CHECK ((source = ANY (ARRAY['MANUAL'::text, 'DSS'::text]))),
    CONSTRAINT dresscode_proposals_status_check CHECK ((status = ANY (ARRAY['DRAFT'::text, 'VOTING'::text, 'CLOSED'::text, 'CONFIRMED'::text, 'CANCELLED'::text]))),
    CONSTRAINT dresscode_proposals_title_check CHECK ((length(btrim((title)::text)) > 0)),
    CONSTRAINT dresscode_proposals_version_check CHECK ((version > 0))
);

CREATE TABLE public.dresscode_recommendations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    requested_by uuid NOT NULL,
    base_plan_version integer NOT NULL,
    context_hash text NOT NULL,
    context_snapshot jsonb NOT NULL,
    result jsonb NOT NULL,
    expires_at timestamp with time zone DEFAULT (clock_timestamp() + '00:30:00'::interval) NOT NULL,
    invalidated_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT dresscode_recommendations_base_plan_version_check CHECK ((base_plan_version > 0)),
    CONSTRAINT dresscode_recommendations_context_hash_check CHECK ((context_hash ~ '^[a-f0-9]{64}$'::text))
);

CREATE TABLE public.dresscode_v11_decisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    proposal_id uuid NOT NULL,
    scope_key text NOT NULL,
    scope_version integer NOT NULL,
    active boolean DEFAULT true NOT NULL,
    attributes jsonb NOT NULL,
    snapshot jsonb NOT NULL,
    coverage uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    superseded_id uuid,
    decided_by uuid NOT NULL,
    effective_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    ended_at timestamp with time zone,
    CONSTRAINT dresscode_v11_decisions_attributes_check CHECK (public.dresscode_v11_valid_attributes(attributes)),
    CONSTRAINT dresscode_v11_decisions_check CHECK (((active AND (ended_at IS NULL)) OR ((NOT active) AND (ended_at IS NOT NULL)))),
    CONSTRAINT dresscode_v11_decisions_coverage_check CHECK ((array_position(coverage, NULL::uuid) IS NULL)),
    CONSTRAINT dresscode_v11_decisions_scope_version_check CHECK ((scope_version > 0)),
    CONSTRAINT dresscode_v11_decisions_snapshot_check CHECK ((jsonb_typeof(snapshot) = 'object'::text))
);

CREATE TABLE public.dresscode_v11_media_assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    uploader_id uuid NOT NULL,
    storage_key text NOT NULL,
    source text DEFAULT 'UPLOAD'::text NOT NULL,
    library_asset_id text,
    status text DEFAULT 'STAGED'::text NOT NULL,
    mime_type text DEFAULT 'image/jpeg'::text NOT NULL,
    size_bytes integer NOT NULL,
    caption character varying(1000),
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    hidden_at timestamp with time zone,
    hidden_by uuid,
    CONSTRAINT dresscode_v11_media_assets_check CHECK ((storage_key ~~ (('trips/'::text || (trip_id)::text) || '/dress-images/%'::text))),
    CONSTRAINT dresscode_v11_media_assets_check1 CHECK ((((status = 'HIDDEN'::text) AND (hidden_at IS NOT NULL) AND (hidden_by IS NOT NULL)) OR ((status <> 'HIDDEN'::text) AND (hidden_at IS NULL) AND (hidden_by IS NULL)))),
    CONSTRAINT dresscode_v11_media_assets_mime_type_check CHECK ((mime_type = 'image/jpeg'::text)),
    CONSTRAINT dresscode_v11_media_assets_size_bytes_check CHECK (((size_bytes >= 1) AND (size_bytes <= 2097152))),
    CONSTRAINT dresscode_v11_media_assets_source_check CHECK ((source = ANY (ARRAY['UPLOAD'::text, 'LIBRARY'::text]))),
    CONSTRAINT dresscode_v11_media_assets_status_check CHECK ((status = ANY (ARRAY['STAGED'::text, 'AVAILABLE'::text, 'HIDDEN'::text])))
);

CREATE TABLE public.dresscode_v11_options (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    proposal_id uuid NOT NULL,
    round_id uuid,
    attribute text NOT NULL,
    label character varying(100) NOT NULL,
    value jsonb NOT NULL,
    "position" integer NOT NULL,
    media_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    description text,
    outfit_id text,
    combination_id uuid,
    CONSTRAINT dresscode_v11_option_outfit_reference CHECK (public.dresscode_v11_valid_outfit_reference(attribute, value, outfit_id)),
    CONSTRAINT dresscode_v11_options_attribute_check CHECK ((attribute = ANY (ARRAY['COLOR'::text, 'GARMENT'::text]))),
    CONSTRAINT dresscode_v11_options_check CHECK (public.dresscode_v11_valid_rule(attribute, value)),
    CONSTRAINT dresscode_v11_options_description_check CHECK (((description IS NULL) OR (length(description) <= 1000))),
    CONSTRAINT dresscode_v11_options_label_check CHECK ((length(btrim((label)::text)) > 0)),
    CONSTRAINT dresscode_v11_options_media_ids_check CHECK (((cardinality(media_ids) <= 6) AND (array_position(media_ids, NULL::uuid) IS NULL))),
    CONSTRAINT dresscode_v11_options_position_check CHECK ((("position" >= 0) AND ("position" <= 9)))
);

CREATE TABLE public.dresscode_v11_proposals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    scope_type text NOT NULL,
    scope_key text NOT NULL,
    target_id text,
    plan_date date,
    session text,
    title character varying(100) NOT NULL,
    instruction text,
    status text DEFAULT 'DRAFT'::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    required_attributes text[] NOT NULL,
    selection_mode text DEFAULT 'ALL'::text NOT NULL,
    activity_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    base_fingerprint text DEFAULT ''::text NOT NULL,
    ready_results jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    CONSTRAINT dresscode_v11_deleted_proposal_state CHECK ((((deleted_at IS NULL) AND (deleted_by IS NULL)) OR ((deleted_at IS NOT NULL) AND (deleted_by IS NOT NULL) AND (status = 'CANCELLED'::text)))),
    CONSTRAINT dresscode_v11_proposals_activity_ids_check CHECK (((cardinality(activity_ids) <= 200) AND (array_position(activity_ids, NULL::uuid) IS NULL))),
    CONSTRAINT dresscode_v11_proposals_check CHECK ((((selection_mode = 'ALL'::text) AND (cardinality(activity_ids) = 0)) OR ((selection_mode = 'SELECTED'::text) AND (cardinality(activity_ids) > 0) AND (scope_type <> 'ACTIVITY'::text)))),
    CONSTRAINT dresscode_v11_proposals_check1 CHECK ((((scope_type = 'TRIP'::text) AND (scope_key = 'TRIP'::text) AND (target_id IS NULL) AND (plan_date IS NULL) AND (session IS NULL)) OR ((scope_type = 'ACTIVITY'::text) AND (target_id ~ '^[0-9a-f-]{36}$'::text) AND (scope_key = ('ACTIVITY:'::text || target_id)) AND (plan_date IS NULL) AND (session IS NULL)) OR ((scope_type = 'DAY'::text) AND (plan_date IS NOT NULL) AND ((target_id IS NULL) OR (target_id = to_char((plan_date)::timestamp with time zone, 'YYYY-MM-DD'::text))) AND (scope_key = ('DAY:'::text || to_char((plan_date)::timestamp with time zone, 'YYYY-MM-DD'::text))) AND (session IS NULL)) OR ((scope_type = 'SESSION'::text) AND (plan_date IS NOT NULL) AND (target_id IS NULL) AND (session = ANY (ARRAY['MORNING'::text, 'AFTERNOON'::text, 'EVENING'::text])) AND (scope_key = ((('SESSION:'::text || to_char((plan_date)::timestamp with time zone, 'YYYY-MM-DD'::text)) || ':'::text) || session))))),
    CONSTRAINT dresscode_v11_proposals_instruction_check CHECK ((length(instruction) <= 10000)),
    CONSTRAINT dresscode_v11_proposals_ready_results_check CHECK ((jsonb_typeof(ready_results) = 'object'::text)),
    CONSTRAINT dresscode_v11_proposals_required_attributes_check CHECK (((required_attributes <@ ARRAY['COLOR'::text, 'GARMENT'::text]) AND ((cardinality(required_attributes) >= 1) AND (cardinality(required_attributes) <= 2)) AND (array_position(required_attributes, NULL::text) IS NULL) AND ((cardinality(required_attributes) = 1) OR (required_attributes[1] <> required_attributes[2])))),
    CONSTRAINT dresscode_v11_proposals_scope_type_check CHECK ((scope_type = ANY (ARRAY['TRIP'::text, 'DAY'::text, 'SESSION'::text, 'ACTIVITY'::text]))),
    CONSTRAINT dresscode_v11_proposals_selection_mode_check CHECK ((selection_mode = ANY (ARRAY['ALL'::text, 'SELECTED'::text]))),
    CONSTRAINT dresscode_v11_proposals_status_check CHECK ((status = ANY (ARRAY['DRAFT'::text, 'VOTING'::text, 'CLOSED'::text, 'CONFIRMED'::text, 'CANCELLED'::text]))),
    CONSTRAINT dresscode_v11_proposals_title_check CHECK ((length(btrim((title)::text)) > 0)),
    CONSTRAINT dresscode_v11_proposals_version_check CHECK ((version > 0))
);

CREATE TABLE public.dresscode_v11_rounds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    proposal_id uuid NOT NULL,
    round_number integer NOT NULL,
    attributes text[] NOT NULL,
    status text DEFAULT 'OPEN'::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    opened_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    closes_at timestamp with time zone NOT NULL,
    cutoff_at timestamp with time zone,
    first_vote_at timestamp with time zone,
    results jsonb DEFAULT '{}'::jsonb NOT NULL,
    opened_by uuid NOT NULL,
    CONSTRAINT dresscode_v11_rounds_attributes_check CHECK (((attributes <@ ARRAY['COLOR'::text, 'GARMENT'::text]) AND ((cardinality(attributes) >= 1) AND (cardinality(attributes) <= 2)) AND (array_position(attributes, NULL::text) IS NULL) AND ((cardinality(attributes) = 1) OR (attributes[1] <> attributes[2])))),
    CONSTRAINT dresscode_v11_rounds_check CHECK ((closes_at > opened_at)),
    CONSTRAINT dresscode_v11_rounds_check1 CHECK (((first_vote_at IS NULL) OR (first_vote_at >= opened_at))),
    CONSTRAINT dresscode_v11_rounds_check2 CHECK ((((status = 'OPEN'::text) AND (cutoff_at IS NULL)) OR ((status = 'CLOSED'::text) AND (cutoff_at IS NOT NULL) AND (cutoff_at >= opened_at) AND (cutoff_at <= closes_at)) OR ((status = 'CANCELLED'::text) AND ((cutoff_at IS NULL) OR (cutoff_at >= opened_at))))),
    CONSTRAINT dresscode_v11_rounds_results_check CHECK ((jsonb_typeof(results) = 'object'::text)),
    CONSTRAINT dresscode_v11_rounds_round_number_check CHECK ((round_number > 0)),
    CONSTRAINT dresscode_v11_rounds_status_check CHECK ((status = ANY (ARRAY['OPEN'::text, 'CLOSED'::text, 'CANCELLED'::text]))),
    CONSTRAINT dresscode_v11_rounds_version_check CHECK ((version > 0))
);

CREATE TABLE public.dresscode_v11_session_assignments (
    activity_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    session text NOT NULL,
    updated_by uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT dresscode_v11_session_assignments_session_check CHECK ((session = ANY (ARRAY['MORNING'::text, 'AFTERNOON'::text, 'EVENING'::text])))
);

CREATE TABLE public.dresscode_v11_votes (
    poll_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    proposal_id uuid NOT NULL,
    attribute text NOT NULL,
    member_id uuid NOT NULL,
    option_id uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT dresscode_v11_votes_attribute_check CHECK ((attribute = ANY (ARRAY['COLOR'::text, 'GARMENT'::text])))
);

CREATE TABLE public.dresscode_votes (
    poll_id uuid NOT NULL,
    proposal_id uuid NOT NULL,
    member_id uuid NOT NULL,
    option_id uuid NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

CREATE TABLE public.dss_validation_snapshots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    base_plan_version integer NOT NULL,
    candidate_hash text NOT NULL,
    evidence_hash text NOT NULL,
    result_hash text NOT NULL,
    schema_version text NOT NULL,
    compact_input jsonb NOT NULL,
    leg_evidence jsonb NOT NULL,
    counts jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT dss_validation_snapshots_check CHECK ((expires_at > created_at))
);

CREATE TABLE public.export_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    requested_by_user_id uuid NOT NULL,
    format character varying(16) NOT NULL,
    scope character varying(20) NOT NULL,
    status character varying(16) DEFAULT 'PREPARING'::character varying NOT NULL,
    export_preset_id uuid,
    export_preset_version integer,
    attempt_id uuid NOT NULL,
    snapshot_schema_version smallint NOT NULL,
    snapshot_captured_at timestamp with time zone,
    snapshot_plan_version integer,
    snapshot_finance_version integer,
    snapshot_object_key text,
    snapshot_hash character varying(128),
    result_object_key text,
    error_code character varying(60),
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    snapshot_export_revision integer,
    client_request_id uuid NOT NULL,
    request_hash character varying(128) NOT NULL,
    claim_owner character varying(100),
    claim_until timestamp with time zone,
    options jsonb DEFAULT '{}'::jsonb NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT ck_export_jobs_1 CHECK ((snapshot_schema_version > 0)),
    CONSTRAINT ck_export_jobs_2 CHECK ((version > 0)),
    CONSTRAINT ck_export_jobs_3 CHECK (((status)::text = ANY ((ARRAY['PREPARING'::character varying, 'QUEUED'::character varying, 'RUNNING'::character varying, 'SUCCEEDED'::character varying, 'FAILED'::character varying, 'EXPIRED'::character varying])::text[]))),
    CONSTRAINT ck_export_jobs_4 CHECK (((format)::text = ANY ((ARRAY['XLSX'::character varying, 'PDF'::character varying, 'PNG'::character varying])::text[]))),
    CONSTRAINT ck_export_jobs_5 CHECK (((scope)::text = ANY ((ARRAY['PLAN'::character varying, 'PLAN_FINANCE'::character varying])::text[])))
);

COMMENT ON COLUMN public.export_jobs.requested_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.export_presets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code character varying(60) NOT NULL,
    name character varying(150) NOT NULL,
    preset_type character varying(20) NOT NULL,
    config jsonb NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    updated_by_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_export_presets_1 CHECK ((version > 0)),
    CONSTRAINT ck_export_presets_2 CHECK (((preset_type)::text = ANY ((ARRAY['EXCEL'::character varying, 'PDF'::character varying, 'INFOGRAPHIC'::character varying])::text[])))
);

COMMENT ON COLUMN public.export_presets.updated_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.inbox_events (
    consumer_name character varying(80) NOT NULL,
    event_id uuid NOT NULL,
    event_type character varying(100) NOT NULL,
    aggregate_version integer,
    processed_at timestamp with time zone DEFAULT now() NOT NULL,
    result jsonb,
    CONSTRAINT ck_inbox_events_1 CHECK ((aggregate_version > 0))
);

CREATE TABLE public.invitation_acceptances (
    invitation_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    member_id uuid NOT NULL,
    user_id uuid NOT NULL,
    accepted_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

CREATE TABLE public.invitations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    email character varying(255),
    invited_by_user_id uuid NOT NULL,
    token_hash character varying(128) NOT NULL,
    status character varying(16) DEFAULT 'PENDING'::character varying NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    resolved_by_user_id uuid,
    resolved_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    invitation_type character varying(10) NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    delivery_token_ciphertext text,
    delivery_token_expires_at timestamp with time zone,
    accepted_member_id uuid,
    code_hash character varying(128),
    code_hint character varying(4),
    max_uses integer DEFAULT 1 NOT NULL,
    use_count integer DEFAULT 0 NOT NULL,
    CONSTRAINT ck_invitations_1 CHECK ((version > 0)),
    CONSTRAINT ck_invitations_2 CHECK (((status)::text = ANY ((ARRAY['PENDING'::character varying, 'ACCEPTED'::character varying, 'DECLINED'::character varying, 'REVOKED'::character varying, 'EXPIRED'::character varying])::text[]))),
    CONSTRAINT ck_invitations_3 CHECK (((invitation_type)::text = ANY ((ARRAY['EMAIL'::character varying, 'LINK'::character varying])::text[]))),
    CONSTRAINT ck_invitations_4 CHECK (((((invitation_type)::text = 'EMAIL'::text) AND (email IS NOT NULL)) OR (((invitation_type)::text = 'LINK'::text) AND (email IS NULL)))),
    CONSTRAINT ck_invitations_5 CHECK ((expires_at > created_at)),
    CONSTRAINT ck_invitations_code CHECK ((((code_hash IS NULL) AND (code_hint IS NULL)) OR (((invitation_type)::text = 'LINK'::text) AND (code_hash IS NOT NULL) AND ((code_hint)::text ~ '^[0-9A-HJKMNP-TV-Z]{4}$'::text)))),
    CONSTRAINT ck_invitations_uses CHECK ((((max_uses >= 1) AND (max_uses <= 50)) AND ((use_count >= 0) AND (use_count <= max_uses)) AND (((invitation_type)::text = 'LINK'::text) OR (max_uses = 1)))),
    CONSTRAINT invitations_acceptance_link_check CHECK ((((status)::text = 'ACCEPTED'::text) = (accepted_member_id IS NOT NULL)))
);

COMMENT ON COLUMN public.invitations.invited_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.invitations.resolved_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.outbox_events (
    event_id uuid NOT NULL,
    event_type character varying(100) NOT NULL,
    schema_version smallint NOT NULL,
    aggregate_id uuid NOT NULL,
    aggregate_version integer NOT NULL,
    correlation_id uuid NOT NULL,
    payload jsonb NOT NULL,
    status character varying(16) DEFAULT 'PENDING'::character varying NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    published_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    aggregate_type character varying(40) NOT NULL,
    producer character varying(40) NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    causation_id uuid,
    operation_id uuid,
    trip_id uuid,
    actor_user_id uuid,
    system_actor character varying(60),
    claim_owner character varying(100),
    claim_until timestamp with time zone,
    CONSTRAINT ck_outbox_events_1 CHECK (((status)::text = ANY ((ARRAY['PENDING'::character varying, 'PUBLISHED'::character varying, 'FAILED'::character varying])::text[]))),
    CONSTRAINT ck_outbox_events_2 CHECK ((jsonb_typeof(payload) = 'object'::text)),
    CONSTRAINT ck_outbox_events_3 CHECK (((actor_user_id IS NULL) <> (system_actor IS NULL))),
    CONSTRAINT ck_outbox_events_4 CHECK ((schema_version > 0)),
    CONSTRAINT ck_outbox_events_5 CHECK ((aggregate_version > 0)),
    CONSTRAINT ck_outbox_events_6 CHECK ((attempt_count >= 0))
);

COMMENT ON COLUMN public.outbox_events.actor_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.packing_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    name character varying(200) NOT NULL,
    quantity numeric(10,2) DEFAULT 1 NOT NULL,
    unit character varying(30),
    assigned_member_id uuid,
    source character varying(20) DEFAULT 'MANUAL'::character varying NOT NULL,
    due_at timestamp with time zone,
    status character varying(16) DEFAULT 'TODO'::character varying NOT NULL,
    completed_by_user_id uuid,
    completed_at timestamp with time zone,
    created_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    note text,
    category character varying(80),
    CONSTRAINT ck_packing_items_1 CHECK ((quantity > (0)::numeric)),
    CONSTRAINT ck_packing_items_2 CHECK (((source)::text = ANY ((ARRAY['MANUAL'::character varying, 'DSS'::character varying])::text[]))),
    CONSTRAINT ck_packing_items_3 CHECK (((status)::text = ANY ((ARRAY['TODO'::character varying, 'COMPLETED'::character varying])::text[]))),
    CONSTRAINT ck_packing_items_4 CHECK (((((status)::text = 'TODO'::text) AND (completed_at IS NULL) AND (completed_by_user_id IS NULL)) OR (((status)::text = 'COMPLETED'::text) AND (completed_at IS NOT NULL) AND (completed_by_user_id IS NOT NULL))))
);

COMMENT ON COLUMN public.packing_items.completed_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.packing_items.created_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.recommendation_receipts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    requested_by_user_id uuid NOT NULL,
    rule_version character varying(40) NOT NULL,
    base_plan_version integer NOT NULL,
    proposal jsonb NOT NULL,
    apply_request_id uuid,
    status character varying(16) NOT NULL,
    applied_plan_version integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    applied_at timestamp with time zone,
    input_hash character varying(128) NOT NULL,
    recommendation_type character varying(30) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    evidence_hash character varying(128),
    apply_fingerprint character varying(128),
    apply_outcome jsonb,
    proposal_schema_version text,
    CONSTRAINT ck_recommendation_receipts_1 CHECK (((status)::text = ANY ((ARRAY['PREVIEWED'::character varying, 'APPLIED'::character varying, 'REJECTED'::character varying, 'EXPIRED'::character varying])::text[]))),
    CONSTRAINT ck_recommendation_receipts_2 CHECK ((expires_at > created_at))
);

COMMENT ON COLUMN public.recommendation_receipts.requested_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.schema_migrations (
    version character varying(30) NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    sha256 text DEFAULT current_setting('wolfari.migration_sha256'::text) NOT NULL,
    checksum_source text DEFAULT 'executed'::text NOT NULL,
    CONSTRAINT ck_migration_sha256 CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT ck_migration_source CHECK ((checksum_source = ANY (ARRAY['baseline'::text, 'executed'::text])))
);

CREATE TABLE public.selected_locations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    provider character varying(40),
    provider_place_id character varying(2048),
    name character varying(255) NOT NULL,
    address text,
    latitude numeric(9,6),
    longitude numeric(9,6),
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    source character varying(20) DEFAULT 'MANUAL'::character varying NOT NULL,
    opening_hours jsonb,
    fetched_at timestamp with time zone,
    planning_facts jsonb,
    "position" integer,
    CONSTRAINT ck_selected_locations_1 CHECK (((latitude IS NULL) = (longitude IS NULL))),
    CONSTRAINT ck_selected_locations_2 CHECK (((latitude >= ('-90'::integer)::numeric) AND (latitude <= (90)::numeric))),
    CONSTRAINT ck_selected_locations_3 CHECK (((longitude >= ('-180'::integer)::numeric) AND (longitude <= (180)::numeric))),
    CONSTRAINT ck_selected_locations_4 CHECK (((source)::text = ANY ((ARRAY['MANUAL'::character varying, 'PROVIDER'::character varying])::text[]))),
    CONSTRAINT ck_selected_locations_position CHECK (("position" >= 0)),
    CONSTRAINT selected_locations_planning_facts_check CHECK (((planning_facts IS NULL) OR ((((planning_facts ->> 'version'::text) = 'dss-facts-v1'::text) AND (planning_facts ?& ARRAY['coordinates'::text, 'region'::text, 'hours'::text, 'duration_minutes'::text])) IS TRUE)))
);

COMMENT ON COLUMN public.selected_locations.created_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.share_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    token_hash character varying(128) NOT NULL,
    password_hash text,
    show_timeline boolean DEFAULT true NOT NULL,
    show_locations boolean DEFAULT true NOT NULL,
    show_dress_code boolean DEFAULT true NOT NULL,
    show_packing boolean DEFAULT false NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    created_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_share_links_1 CHECK ((expires_at > created_at))
);

COMMENT ON COLUMN public.share_links.created_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.trip_audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    actor_user_id uuid,
    action character varying(60) NOT NULL,
    entity_type character varying(40) NOT NULL,
    entity_id uuid,
    from_version integer,
    to_version integer,
    reason text,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    correlation_id uuid NOT NULL,
    system_actor character varying(60)
);

COMMENT ON COLUMN public.trip_audit_logs.actor_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.trip_destination_drafts (
    trip_member_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    names text[] NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_trip_destination_drafts_names CHECK (((cardinality(names) <= 20) AND (array_position(names, NULL::text) IS NULL))),
    CONSTRAINT ck_trip_destination_drafts_version CHECK ((version > 0))
);

CREATE TABLE public.trip_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    trip_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role character varying(16) NOT NULL,
    joined_at timestamp with time zone NOT NULL,
    left_at timestamp with time zone,
    left_reason character varying(40),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_trip_members_1 CHECK (((role)::text = ANY ((ARRAY['OWNER'::character varying, 'MEMBER'::character varying])::text[])))
);

COMMENT ON COLUMN public.trip_members.user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.trip_operations (
    operation_id uuid NOT NULL,
    trip_id uuid NOT NULL,
    operation_type character varying(40) NOT NULL,
    actor_user_id uuid,
    request_hash character varying(128) NOT NULL,
    state character varying(24) NOT NULL,
    context_revision integer NOT NULL,
    outcome jsonb,
    started_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    retry_count integer DEFAULT 0 NOT NULL,
    next_retry_at timestamp with time zone,
    command_payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    system_actor character varying(60),
    CONSTRAINT ck_trip_operations_1 CHECK ((retry_count >= 0)),
    CONSTRAINT ck_trip_operations_2 CHECK (((state)::text = ANY ((ARRAY['PROCESSING'::character varying, 'PENDING_RECOVERY'::character varying, 'SUCCEEDED'::character varying, 'FAILED'::character varying, 'NEEDS_REVIEW'::character varying])::text[])))
);

COMMENT ON COLUMN public.trip_operations.actor_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.trip_plan_editors (
    trip_id uuid NOT NULL,
    trip_member_id uuid NOT NULL,
    granted_by_user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

COMMENT ON COLUMN public.trip_plan_editors.granted_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

CREATE TABLE public.trip_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code character varying(60) NOT NULL,
    name character varying(150) NOT NULL,
    description text,
    category character varying(40) NOT NULL,
    plan_blueprint jsonb NOT NULL,
    schema_version smallint NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_trip_templates_1 CHECK ((schema_version > 0)),
    CONSTRAINT ck_trip_templates_2 CHECK ((version > 0))
);

CREATE TABLE public.trips (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(200) NOT NULL,
    description text,
    start_at timestamp with time zone NOT NULL,
    end_at timestamp with time zone NOT NULL,
    timezone character varying(64) NOT NULL,
    plan_edit_policy character varying(24) DEFAULT 'OWNER_ONLY'::character varying NOT NULL,
    source_template_id uuid,
    source_template_version integer,
    created_by_user_id uuid NOT NULL,
    plan_version integer DEFAULT 1 NOT NULL,
    membership_revision integer DEFAULT 1 NOT NULL,
    export_revision integer DEFAULT 1 NOT NULL,
    closure_lock_id uuid,
    archived_at timestamp with time zone,
    deleted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    public_description text,
    budget_amount bigint,
    cover_image_key text,
    CONSTRAINT ck_trips_1 CHECK ((plan_version > 0)),
    CONSTRAINT ck_trips_2 CHECK ((membership_revision > 0)),
    CONSTRAINT ck_trips_3 CHECK ((export_revision > 0)),
    CONSTRAINT ck_trips_4 CHECK ((end_at > start_at)),
    CONSTRAINT ck_trips_5 CHECK (((plan_edit_policy)::text = ANY ((ARRAY['OWNER_ONLY'::character varying, 'SELECTED_MEMBERS'::character varying, 'ALL_MEMBERS'::character varying])::text[]))),
    CONSTRAINT ck_trips_budget CHECK (((budget_amount IS NULL) OR ((budget_amount > 0) AND (budget_amount <= '999999999999'::bigint)))),
    CONSTRAINT ck_trips_cover_scope CHECK (((cover_image_key IS NULL) OR ((cover_image_key ~~ (('trips/'::text || (id)::text) || '/cover/%'::text)) AND (cover_image_key ~ '^trips/[0-9a-f-]{36}/cover/[0-9a-f-]{36}\.jpg$'::text))))
);

COMMENT ON COLUMN public.trips.created_by_user_id IS 'Logical reference to Identity.users; no cross-service FK';

COMMENT ON COLUMN public.trips.closure_lock_id IS 'Logical reference to Finance; no cross-service FK';

ALTER TABLE ONLY public.dresscode_audit
    ADD CONSTRAINT dresscode_audit_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_decisions
    ADD CONSTRAINT dresscode_decisions_id_trip_id_scope_key_key UNIQUE (id, trip_id, scope_key);

ALTER TABLE ONLY public.dresscode_decisions
    ADD CONSTRAINT dresscode_decisions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_decisions
    ADD CONSTRAINT dresscode_decisions_trip_id_scope_key_scope_version_key UNIQUE (trip_id, scope_key, scope_version);

ALTER TABLE ONLY public.dresscode_options
    ADD CONSTRAINT dresscode_options_id_proposal_id_key UNIQUE (id, proposal_id);

ALTER TABLE ONLY public.dresscode_options
    ADD CONSTRAINT dresscode_options_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_options
    ADD CONSTRAINT dresscode_options_proposal_id_position_key UNIQUE (proposal_id, "position");

ALTER TABLE ONLY public.dresscode_pairwise_challenges
    ADD CONSTRAINT dresscode_pairwise_challenges_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_pairwise_challenges
    ADD CONSTRAINT dresscode_pairwise_challenges_recommendation_id_participant_key UNIQUE (recommendation_id, participant_hash);

ALTER TABLE ONLY public.dresscode_pairwise_feedback
    ADD CONSTRAINT dresscode_pairwise_feedback_challenge_id_key UNIQUE (challenge_id);

ALTER TABLE ONLY public.dresscode_pairwise_feedback
    ADD CONSTRAINT dresscode_pairwise_feedback_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_poll_electorate
    ADD CONSTRAINT dresscode_poll_electorate_pkey PRIMARY KEY (poll_id, member_id);

ALTER TABLE ONLY public.dresscode_polls
    ADD CONSTRAINT dresscode_polls_id_proposal_id_key UNIQUE (id, proposal_id);

ALTER TABLE ONLY public.dresscode_polls
    ADD CONSTRAINT dresscode_polls_id_trip_id_key UNIQUE (id, trip_id);

ALTER TABLE ONLY public.dresscode_polls
    ADD CONSTRAINT dresscode_polls_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_polls
    ADD CONSTRAINT dresscode_polls_proposal_id_key UNIQUE (proposal_id);

ALTER TABLE ONLY public.dresscode_proposals
    ADD CONSTRAINT dresscode_proposals_id_trip_id_key UNIQUE (id, trip_id);

ALTER TABLE ONLY public.dresscode_proposals
    ADD CONSTRAINT dresscode_proposals_id_trip_id_scope_key_key UNIQUE (id, trip_id, scope_key);

ALTER TABLE ONLY public.dresscode_proposals
    ADD CONSTRAINT dresscode_proposals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_recommendations
    ADD CONSTRAINT dresscode_recommendations_id_trip_id_key UNIQUE (id, trip_id);

ALTER TABLE ONLY public.dresscode_recommendations
    ADD CONSTRAINT dresscode_recommendations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_v11_decisions
    ADD CONSTRAINT dresscode_v11_decisions_id_trip_id_scope_key_key UNIQUE (id, trip_id, scope_key);

ALTER TABLE ONLY public.dresscode_v11_decisions
    ADD CONSTRAINT dresscode_v11_decisions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_v11_decisions
    ADD CONSTRAINT dresscode_v11_decisions_trip_id_scope_key_scope_version_key UNIQUE (trip_id, scope_key, scope_version);

ALTER TABLE ONLY public.dresscode_v11_media_assets
    ADD CONSTRAINT dresscode_v11_media_assets_id_trip_id_key UNIQUE (id, trip_id);

ALTER TABLE ONLY public.dresscode_v11_media_assets
    ADD CONSTRAINT dresscode_v11_media_assets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_v11_media_assets
    ADD CONSTRAINT dresscode_v11_media_assets_storage_key_key UNIQUE (storage_key);

ALTER TABLE ONLY public.dresscode_v11_options
    ADD CONSTRAINT dresscode_v11_options_id_round_id_attribute_proposal_id_tri_key UNIQUE (id, round_id, attribute, proposal_id, trip_id);

ALTER TABLE ONLY public.dresscode_v11_options
    ADD CONSTRAINT dresscode_v11_options_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_v11_options
    ADD CONSTRAINT dresscode_v11_options_proposal_id_round_id_attribute_positi_key UNIQUE (proposal_id, round_id, attribute, "position");

ALTER TABLE ONLY public.dresscode_v11_proposals
    ADD CONSTRAINT dresscode_v11_proposals_id_trip_id_key UNIQUE (id, trip_id);

ALTER TABLE ONLY public.dresscode_v11_proposals
    ADD CONSTRAINT dresscode_v11_proposals_id_trip_id_scope_key_key UNIQUE (id, trip_id, scope_key);

ALTER TABLE ONLY public.dresscode_v11_proposals
    ADD CONSTRAINT dresscode_v11_proposals_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_v11_rounds
    ADD CONSTRAINT dresscode_v11_rounds_id_trip_id_key UNIQUE (id, trip_id);

ALTER TABLE ONLY public.dresscode_v11_rounds
    ADD CONSTRAINT dresscode_v11_rounds_id_trip_id_proposal_id_key UNIQUE (id, trip_id, proposal_id);

ALTER TABLE ONLY public.dresscode_v11_rounds
    ADD CONSTRAINT dresscode_v11_rounds_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.dresscode_v11_rounds
    ADD CONSTRAINT dresscode_v11_rounds_proposal_id_round_number_key UNIQUE (proposal_id, round_number);

ALTER TABLE ONLY public.dresscode_v11_session_assignments
    ADD CONSTRAINT dresscode_v11_session_assignments_pkey PRIMARY KEY (activity_id);

ALTER TABLE ONLY public.dresscode_v11_votes
    ADD CONSTRAINT dresscode_v11_votes_pkey PRIMARY KEY (poll_id, attribute, member_id);

ALTER TABLE ONLY public.dresscode_votes
    ADD CONSTRAINT dresscode_votes_pkey PRIMARY KEY (poll_id, member_id);

ALTER TABLE ONLY public.dss_validation_snapshots
    ADD CONSTRAINT dss_validation_snapshots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.activities
    ADD CONSTRAINT pk_activities PRIMARY KEY (id);

ALTER TABLE ONLY public.dress_codes
    ADD CONSTRAINT pk_dress_codes PRIMARY KEY (id);

ALTER TABLE ONLY public.export_jobs
    ADD CONSTRAINT pk_export_jobs PRIMARY KEY (id);

ALTER TABLE ONLY public.export_presets
    ADD CONSTRAINT pk_export_presets PRIMARY KEY (id);

ALTER TABLE ONLY public.inbox_events
    ADD CONSTRAINT pk_inbox_events PRIMARY KEY (consumer_name, event_id);

ALTER TABLE ONLY public.invitation_acceptances
    ADD CONSTRAINT pk_invitation_acceptances PRIMARY KEY (invitation_id, member_id);

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT pk_invitations PRIMARY KEY (id);

ALTER TABLE ONLY public.outbox_events
    ADD CONSTRAINT pk_outbox_events PRIMARY KEY (event_id);

ALTER TABLE ONLY public.packing_items
    ADD CONSTRAINT pk_packing_items PRIMARY KEY (id);

ALTER TABLE ONLY public.recommendation_receipts
    ADD CONSTRAINT pk_recommendation_receipts PRIMARY KEY (id);

ALTER TABLE ONLY public.selected_locations
    ADD CONSTRAINT pk_selected_locations PRIMARY KEY (id);

ALTER TABLE ONLY public.share_links
    ADD CONSTRAINT pk_share_links PRIMARY KEY (id);

ALTER TABLE ONLY public.trip_audit_logs
    ADD CONSTRAINT pk_trip_audit_logs PRIMARY KEY (id);

ALTER TABLE ONLY public.trip_members
    ADD CONSTRAINT pk_trip_members PRIMARY KEY (id);

ALTER TABLE ONLY public.trip_operations
    ADD CONSTRAINT pk_trip_operations PRIMARY KEY (operation_id);

ALTER TABLE ONLY public.trip_plan_editors
    ADD CONSTRAINT pk_trip_plan_editors PRIMARY KEY (trip_id, trip_member_id);

ALTER TABLE ONLY public.trip_templates
    ADD CONSTRAINT pk_trip_templates PRIMARY KEY (id);

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT pk_trips PRIMARY KEY (id);

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);

ALTER TABLE ONLY public.trip_destination_drafts
    ADD CONSTRAINT trip_destination_drafts_pkey PRIMARY KEY (trip_member_id);

ALTER TABLE ONLY public.activities
    ADD CONSTRAINT uq_activities_1 UNIQUE (id, trip_id);

ALTER TABLE ONLY public.activities
    ADD CONSTRAINT uq_activities_2 UNIQUE (trip_id, "position") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.export_jobs
    ADD CONSTRAINT uq_export_jobs_1 UNIQUE (requested_by_user_id, client_request_id);

ALTER TABLE ONLY public.export_presets
    ADD CONSTRAINT uq_export_presets_1 UNIQUE (code);

ALTER TABLE ONLY public.invitation_acceptances
    ADD CONSTRAINT uq_invitation_acceptances_member UNIQUE (member_id);

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT uq_invitations_1 UNIQUE (token_hash);

ALTER TABLE ONLY public.recommendation_receipts
    ADD CONSTRAINT uq_recommendation_receipts_1 UNIQUE (apply_request_id);

ALTER TABLE ONLY public.selected_locations
    ADD CONSTRAINT uq_selected_locations_1 UNIQUE (id, trip_id);

ALTER TABLE ONLY public.selected_locations
    ADD CONSTRAINT uq_selected_locations_position UNIQUE (trip_id, "position") DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.share_links
    ADD CONSTRAINT uq_share_links_1 UNIQUE (token_hash);

ALTER TABLE ONLY public.trip_members
    ADD CONSTRAINT uq_trip_members_1 UNIQUE (id, trip_id);

ALTER TABLE ONLY public.trip_templates
    ADD CONSTRAINT uq_trip_templates_1 UNIQUE (code);

CREATE UNIQUE INDEX invitations_pending_email_uq ON public.invitations USING btree (trip_id, lower(btrim((email)::text))) WHERE (((invitation_type)::text = 'EMAIL'::text) AND ((status)::text = 'PENDING'::text));

CREATE INDEX invitations_pending_expiry_idx ON public.invitations USING btree (expires_at, trip_id) WHERE ((status)::text = 'PENDING'::text);

CREATE INDEX ix_activities_1 ON public.activities USING btree (trip_id);

CREATE INDEX ix_dress_reference_image ON public.dress_codes USING btree (reference_image_key) WHERE (reference_image_key IS NOT NULL);

CREATE INDEX ix_dresscode_audit_trip ON public.dresscode_audit USING btree (trip_id, created_at, id);

CREATE INDEX ix_dresscode_audit_version ON public.dresscode_audit USING btree (trip_id, plan_version);

CREATE INDEX ix_dresscode_feedback_created ON public.dresscode_pairwise_feedback USING btree (created_at);

CREATE INDEX ix_dresscode_polls_due ON public.dresscode_polls USING btree (closes_at) WHERE (status = 'OPEN'::text);

CREATE INDEX ix_dresscode_proposals_trip ON public.dresscode_proposals USING btree (trip_id, created_at, id);

CREATE INDEX ix_dresscode_v11_options_proposal ON public.dresscode_v11_options USING btree (proposal_id, round_id, attribute, "position");

CREATE INDEX ix_dresscode_v11_proposals_trip ON public.dresscode_v11_proposals USING btree (trip_id, created_at, id);

CREATE INDEX ix_dresscode_v11_rounds_due ON public.dresscode_v11_rounds USING btree (closes_at) WHERE (status = 'OPEN'::text);

CREATE INDEX ix_dss_validation_expiry ON public.dss_validation_snapshots USING btree (expires_at);

CREATE INDEX ix_export_jobs_1 ON public.export_jobs USING btree (status, created_at);

CREATE INDEX ix_invitation_acceptances_user ON public.invitation_acceptances USING btree (invitation_id, user_id);

CREATE INDEX ix_invitations_1 ON public.invitations USING btree (trip_id, status);

CREATE INDEX ix_invitations_pending_email ON public.invitations USING btree (lower(btrim((email)::text))) WHERE (((invitation_type)::text = 'EMAIL'::text) AND ((status)::text = 'PENDING'::text));

CREATE INDEX ix_outbox_events_1 ON public.outbox_events USING btree (next_attempt_at) WHERE ((status)::text = 'PENDING'::text);

CREATE INDEX ix_selected_locations_1 ON public.selected_locations USING btree (trip_id);

CREATE INDEX ix_trip_members_1 ON public.trip_members USING btree (user_id, left_at);

CREATE INDEX ix_trip_operations_1 ON public.trip_operations USING btree (state, next_retry_at);

CREATE UNIQUE INDEX uq_dresscode_active_scope ON public.dresscode_decisions USING btree (trip_id, scope_key) WHERE active;

CREATE UNIQUE INDEX uq_dresscode_v11_active_scope ON public.dresscode_v11_decisions USING btree (trip_id, scope_key) WHERE active;

CREATE UNIQUE INDEX uq_dresscode_v11_combination_attribute ON public.dresscode_v11_options USING btree (proposal_id, COALESCE(round_id, '00000000-0000-0000-0000-000000000000'::uuid), combination_id, attribute) WHERE (combination_id IS NOT NULL);

CREATE UNIQUE INDEX uq_dresscode_v11_draft_option_position ON public.dresscode_v11_options USING btree (proposal_id, attribute, "position") WHERE (round_id IS NULL);

CREATE UNIQUE INDEX uq_dresscode_v11_open_round ON public.dresscode_v11_rounds USING btree (proposal_id) WHERE (status = 'OPEN'::text);

CREATE UNIQUE INDEX uq_dresscode_v11_pending_scope ON public.dresscode_v11_proposals USING btree (trip_id, scope_key) WHERE (status = ANY (ARRAY['DRAFT'::text, 'VOTING'::text, 'CLOSED'::text]));

CREATE UNIQUE INDEX uq_selected_locations_2 ON public.selected_locations USING btree (trip_id, provider, provider_place_id) WHERE ((provider IS NOT NULL) AND (provider_place_id IS NOT NULL));

CREATE UNIQUE INDEX uq_trip_members_2 ON public.trip_members USING btree (trip_id, user_id) WHERE (left_at IS NULL);

CREATE UNIQUE INDEX uq_trip_members_3 ON public.trip_members USING btree (trip_id) WHERE (((role)::text = 'OWNER'::text) AND (left_at IS NULL));

CREATE UNIQUE INDEX uq_trip_operations_1 ON public.trip_operations USING btree (trip_id) WHERE ((state)::text = ANY ((ARRAY['PROCESSING'::character varying, 'PENDING_RECOVERY'::character varying, 'NEEDS_REVIEW'::character varying])::text[]));

CREATE UNIQUE INDEX ux_invitations_code_hash ON public.invitations USING btree (code_hash) WHERE (code_hash IS NOT NULL);

CREATE TRIGGER dresscode_options_colors BEFORE INSERT OR UPDATE ON public.dresscode_options FOR EACH ROW EXECUTE FUNCTION public.dresscode_valid_colors();

CREATE TRIGGER dresscode_options_immutable BEFORE INSERT OR DELETE OR UPDATE ON public.dresscode_options FOR EACH ROW EXECUTE FUNCTION public.dresscode_lock_options();

CREATE CONSTRAINT TRIGGER dresscode_v11_combination_ballot AFTER INSERT OR UPDATE ON public.dresscode_v11_votes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_combination_vote_guard();

CREATE TRIGGER dresscode_v11_combination_decision BEFORE INSERT OR UPDATE ON public.dresscode_v11_decisions FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_combination_decision_guard();

CREATE TRIGGER dresscode_v11_combination_identity BEFORE UPDATE ON public.dresscode_v11_options FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_combination_identity_guard();

CREATE CONSTRAINT TRIGGER dresscode_v11_complete_combinations AFTER INSERT OR DELETE OR UPDATE ON public.dresscode_v11_options DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_combination_options_guard();

CREATE TRIGGER dresscode_v11_decision_history BEFORE INSERT OR DELETE OR UPDATE ON public.dresscode_v11_decisions FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_decision_guard();

CREATE TRIGGER dresscode_v11_decision_replacement BEFORE INSERT ON public.dresscode_v11_decisions FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_replacement_guard();

CREATE TRIGGER dresscode_v11_option_content BEFORE INSERT OR DELETE OR UPDATE ON public.dresscode_v11_options FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_option_guard();

CREATE TRIGGER dresscode_v11_poll_option_rule BEFORE INSERT OR UPDATE ON public.dresscode_v11_options FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_poll_option_rule_guard();

CREATE TRIGGER dresscode_v11_proposal_content BEFORE UPDATE ON public.dresscode_v11_proposals FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_proposal_guard();

CREATE TRIGGER dresscode_v11_proposal_deletion BEFORE UPDATE ON public.dresscode_v11_proposals FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_proposal_deletion_guard();

CREATE TRIGGER dresscode_v11_round_lifecycle BEFORE INSERT OR DELETE OR UPDATE ON public.dresscode_v11_rounds FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_round_guard();

CREATE TRIGGER dresscode_v11_vote_deadline BEFORE INSERT OR DELETE OR UPDATE ON public.dresscode_v11_votes FOR EACH ROW EXECUTE FUNCTION public.dresscode_v11_vote_guard();

ALTER TABLE ONLY public.dresscode_audit
    ADD CONSTRAINT dresscode_audit_proposal_id_fkey FOREIGN KEY (proposal_id) REFERENCES public.dresscode_proposals(id);

ALTER TABLE ONLY public.dresscode_audit
    ADD CONSTRAINT dresscode_audit_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.dresscode_decisions
    ADD CONSTRAINT dresscode_decisions_option_id_proposal_id_fkey FOREIGN KEY (option_id, proposal_id) REFERENCES public.dresscode_options(id, proposal_id);

ALTER TABLE ONLY public.dresscode_decisions
    ADD CONSTRAINT dresscode_decisions_proposal_id_trip_id_fkey FOREIGN KEY (proposal_id, trip_id) REFERENCES public.dresscode_proposals(id, trip_id);

ALTER TABLE ONLY public.dresscode_decisions
    ADD CONSTRAINT dresscode_decisions_proposal_id_trip_id_scope_key_fkey FOREIGN KEY (proposal_id, trip_id, scope_key) REFERENCES public.dresscode_proposals(id, trip_id, scope_key);

ALTER TABLE ONLY public.dresscode_decisions
    ADD CONSTRAINT dresscode_decisions_superseded_id_fkey FOREIGN KEY (superseded_id) REFERENCES public.dresscode_decisions(id);

ALTER TABLE ONLY public.dresscode_decisions
    ADD CONSTRAINT dresscode_decisions_superseded_id_trip_id_scope_key_fkey FOREIGN KEY (superseded_id, trip_id, scope_key) REFERENCES public.dresscode_decisions(id, trip_id, scope_key);

ALTER TABLE ONLY public.dresscode_options
    ADD CONSTRAINT dresscode_options_proposal_id_fkey FOREIGN KEY (proposal_id) REFERENCES public.dresscode_proposals(id);

ALTER TABLE ONLY public.dresscode_pairwise_challenges
    ADD CONSTRAINT dresscode_pairwise_challenges_recommendation_id_trip_id_fkey FOREIGN KEY (recommendation_id, trip_id) REFERENCES public.dresscode_recommendations(id, trip_id);

ALTER TABLE ONLY public.dresscode_pairwise_challenges
    ADD CONSTRAINT dresscode_pairwise_challenges_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.dresscode_pairwise_feedback
    ADD CONSTRAINT dresscode_pairwise_feedback_challenge_id_fkey FOREIGN KEY (challenge_id) REFERENCES public.dresscode_pairwise_challenges(id);

ALTER TABLE ONLY public.dresscode_pairwise_feedback
    ADD CONSTRAINT dresscode_pairwise_feedback_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.dresscode_poll_electorate
    ADD CONSTRAINT dresscode_poll_electorate_member_id_trip_id_fkey FOREIGN KEY (member_id, trip_id) REFERENCES public.trip_members(id, trip_id);

ALTER TABLE ONLY public.dresscode_poll_electorate
    ADD CONSTRAINT dresscode_poll_electorate_poll_id_trip_id_fkey FOREIGN KEY (poll_id, trip_id) REFERENCES public.dresscode_polls(id, trip_id);

ALTER TABLE ONLY public.dresscode_polls
    ADD CONSTRAINT dresscode_polls_proposal_id_trip_id_fkey FOREIGN KEY (proposal_id, trip_id) REFERENCES public.dresscode_proposals(id, trip_id);

ALTER TABLE ONLY public.dresscode_proposals
    ADD CONSTRAINT dresscode_proposals_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.dresscode_recommendations
    ADD CONSTRAINT dresscode_recommendations_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.dresscode_v11_decisions
    ADD CONSTRAINT dresscode_v11_decisions_proposal_id_trip_id_scope_key_fkey FOREIGN KEY (proposal_id, trip_id, scope_key) REFERENCES public.dresscode_v11_proposals(id, trip_id, scope_key);

ALTER TABLE ONLY public.dresscode_v11_decisions
    ADD CONSTRAINT dresscode_v11_decisions_superseded_id_trip_id_scope_key_fkey FOREIGN KEY (superseded_id, trip_id, scope_key) REFERENCES public.dresscode_v11_decisions(id, trip_id, scope_key);

ALTER TABLE ONLY public.dresscode_v11_media_assets
    ADD CONSTRAINT dresscode_v11_media_assets_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.dresscode_v11_options
    ADD CONSTRAINT dresscode_v11_options_proposal_id_trip_id_fkey FOREIGN KEY (proposal_id, trip_id) REFERENCES public.dresscode_v11_proposals(id, trip_id);

ALTER TABLE ONLY public.dresscode_v11_options
    ADD CONSTRAINT dresscode_v11_options_round_id_trip_id_proposal_id_fkey FOREIGN KEY (round_id, trip_id, proposal_id) REFERENCES public.dresscode_v11_rounds(id, trip_id, proposal_id);

ALTER TABLE ONLY public.dresscode_v11_proposals
    ADD CONSTRAINT dresscode_v11_proposals_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.dresscode_v11_rounds
    ADD CONSTRAINT dresscode_v11_rounds_proposal_id_trip_id_fkey FOREIGN KEY (proposal_id, trip_id) REFERENCES public.dresscode_v11_proposals(id, trip_id);

ALTER TABLE ONLY public.dresscode_v11_session_assignments
    ADD CONSTRAINT dresscode_v11_session_assignments_activity_id_trip_id_fkey FOREIGN KEY (activity_id, trip_id) REFERENCES public.activities(id, trip_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.dresscode_v11_votes
    ADD CONSTRAINT dresscode_v11_votes_member_id_trip_id_fkey FOREIGN KEY (member_id, trip_id) REFERENCES public.trip_members(id, trip_id);

ALTER TABLE ONLY public.dresscode_v11_votes
    ADD CONSTRAINT dresscode_v11_votes_option_id_poll_id_attribute_proposal_i_fkey FOREIGN KEY (option_id, poll_id, attribute, proposal_id, trip_id) REFERENCES public.dresscode_v11_options(id, round_id, attribute, proposal_id, trip_id);

ALTER TABLE ONLY public.dresscode_v11_votes
    ADD CONSTRAINT dresscode_v11_votes_poll_id_trip_id_proposal_id_fkey FOREIGN KEY (poll_id, trip_id, proposal_id) REFERENCES public.dresscode_v11_rounds(id, trip_id, proposal_id);

ALTER TABLE ONLY public.dresscode_votes
    ADD CONSTRAINT dresscode_votes_option_id_proposal_id_fkey FOREIGN KEY (option_id, proposal_id) REFERENCES public.dresscode_options(id, proposal_id);

ALTER TABLE ONLY public.dresscode_votes
    ADD CONSTRAINT dresscode_votes_poll_id_member_id_fkey FOREIGN KEY (poll_id, member_id) REFERENCES public.dresscode_poll_electorate(poll_id, member_id);

ALTER TABLE ONLY public.dresscode_votes
    ADD CONSTRAINT dresscode_votes_poll_id_proposal_id_fkey FOREIGN KEY (poll_id, proposal_id) REFERENCES public.dresscode_polls(id, proposal_id);

ALTER TABLE ONLY public.dss_validation_snapshots
    ADD CONSTRAINT dss_validation_snapshots_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.trips(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.activities
    ADD CONSTRAINT fk_activities_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.activities
    ADD CONSTRAINT fk_activities_2 FOREIGN KEY (selected_location_id, trip_id) REFERENCES public.selected_locations(id, trip_id);

ALTER TABLE ONLY public.dress_codes
    ADD CONSTRAINT fk_dress_codes_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.dress_codes
    ADD CONSTRAINT fk_dress_codes_2 FOREIGN KEY (activity_id, trip_id) REFERENCES public.activities(id, trip_id);

ALTER TABLE ONLY public.dresscode_proposals
    ADD CONSTRAINT fk_dresscode_recommendation FOREIGN KEY (recommendation_id, trip_id) REFERENCES public.dresscode_recommendations(id, trip_id);

ALTER TABLE ONLY public.export_jobs
    ADD CONSTRAINT fk_export_jobs_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.export_jobs
    ADD CONSTRAINT fk_export_jobs_2 FOREIGN KEY (export_preset_id) REFERENCES public.export_presets(id);

ALTER TABLE ONLY public.invitation_acceptances
    ADD CONSTRAINT fk_invitation_acceptances_invitation FOREIGN KEY (invitation_id) REFERENCES public.invitations(id);

ALTER TABLE ONLY public.invitation_acceptances
    ADD CONSTRAINT fk_invitation_acceptances_member FOREIGN KEY (member_id, trip_id) REFERENCES public.trip_members(id, trip_id);

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT fk_invitations_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.packing_items
    ADD CONSTRAINT fk_packing_items_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.packing_items
    ADD CONSTRAINT fk_packing_items_2 FOREIGN KEY (assigned_member_id, trip_id) REFERENCES public.trip_members(id, trip_id);

ALTER TABLE ONLY public.recommendation_receipts
    ADD CONSTRAINT fk_recommendation_receipts_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.selected_locations
    ADD CONSTRAINT fk_selected_locations_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.share_links
    ADD CONSTRAINT fk_share_links_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.trip_audit_logs
    ADD CONSTRAINT fk_trip_audit_logs_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.trip_destination_drafts
    ADD CONSTRAINT fk_trip_destination_drafts_member FOREIGN KEY (trip_member_id, trip_id) REFERENCES public.trip_members(id, trip_id);

ALTER TABLE ONLY public.trip_members
    ADD CONSTRAINT fk_trip_members_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.trip_operations
    ADD CONSTRAINT fk_trip_operations_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.trip_plan_editors
    ADD CONSTRAINT fk_trip_plan_editors_1 FOREIGN KEY (trip_id) REFERENCES public.trips(id);

ALTER TABLE ONLY public.trip_plan_editors
    ADD CONSTRAINT fk_trip_plan_editors_2 FOREIGN KEY (trip_member_id, trip_id) REFERENCES public.trip_members(id, trip_id);

ALTER TABLE ONLY public.trips
    ADD CONSTRAINT fk_trips_1 FOREIGN KEY (source_template_id) REFERENCES public.trip_templates(id);

ALTER TABLE ONLY public.invitations
    ADD CONSTRAINT invitations_accepted_member_fk FOREIGN KEY (accepted_member_id, trip_id) REFERENCES public.trip_members(id, trip_id);

INSERT INTO public.schema_migrations(version) VALUES ('V001');
COMMIT;

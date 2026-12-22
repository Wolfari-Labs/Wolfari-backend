-- Run only in an isolated finance_db after V010. Everything is rolled back.
BEGIN;
DO $$
DECLARE
  fund uuid := gen_random_uuid(); request uuid := gen_random_uuid(); other uuid := gen_random_uuid();
  member uuid := gen_random_uuid(); old_id uuid := gen_random_uuid(); new_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO funds(id,trip_id,holder_user_id,currency) VALUES(fund,gen_random_uuid(),gen_random_uuid(),'VND');
  INSERT INTO contribution_requests(id,fund_id,title,created_by_user_id)
    VALUES(request,fund,'V010',member),(other,fund,'V010 other',member);
  INSERT INTO contributions(id,request_id,fund_id,member_user_id,amount,destination_snapshot,destination_version)
    VALUES(old_id,request,fund,member,100,'{}',1);
  BEGIN
    INSERT INTO contributions(request_id,fund_id,member_user_id,amount,destination_snapshot,destination_version)
      VALUES(request,fund,member,100,'{}',1);
    RAISE EXCEPTION 'FAIL: two open contributions for one member in one request';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  UPDATE contributions SET status='CANCELLED' WHERE id=old_id;
  INSERT INTO contributions(id,request_id,fund_id,member_user_id,amount,destination_snapshot,destination_version,replaces_contribution_id)
    VALUES(new_id,request,fund,member,100,'{}',1,old_id);
  UPDATE contributions SET status='CANCELLED' WHERE id=new_id;
  BEGIN
    INSERT INTO contributions(request_id,fund_id,member_user_id,amount,destination_snapshot,destination_version,replaces_contribution_id)
      VALUES(request,fund,member,100,'{}',1,old_id);
    RAISE EXCEPTION 'FAIL: one contribution replaced twice';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    INSERT INTO contributions(request_id,fund_id,member_user_id,amount,destination_snapshot,destination_version,replaces_contribution_id)
      VALUES(other,fund,member,100,'{}',1,new_id);
    RAISE EXCEPTION 'FAIL: replacement moved to another request';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;
ROLLBACK;

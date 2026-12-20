// The two-int advisory lock space is separate from the bigint user and inbox locks.
// Both callers take their own user/event lock first, then source keys in numeric order.
// Creators may validate the same activity concurrently. A delete waits for every
// in-flight creator before the next READ COMMITTED statement cancels its reminders.
const activityKeys = `FROM (
  SELECT DISTINCT hashtext(activity_id) AS source_key
  FROM unnest($2::text[]) AS activity(activity_id)
  ORDER BY source_key
) AS activity_keys`;
const tripKey = "hashtext('activity-reminder:' || $1::text)";

export const LOCK_ACTIVITY_REMINDER_CREATE = `SELECT pg_advisory_xact_lock_shared(${tripKey}, source_key) ${activityKeys}`;
export const LOCK_ACTIVITY_REMINDER_DELETE = `SELECT pg_advisory_xact_lock(${tripKey}, source_key) ${activityKeys}`;

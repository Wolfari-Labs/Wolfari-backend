// Only the two historical renumberings have a repair path. No production data is used as
// a detector. Names, column types, ownership, constraint/index validity and keys must agree.
const indexes = [
  'uq_reminders_personal_operation',
  'ix_reminders_self_trip',
  'ix_reminders_due',
  'ix_notification_deliveries_due',
];

const drift = () => {
  throw new Error('SCHEMA_DRIFT');
};
export const receiptAt = { identity: 3, trip: 25, travel: 10, finance: 9, automation: 11 };

export async function legacyShape(client, service, n) {
  if (!n) return null;
  const { rows } = await client.query(
    `
    SELECT c.relname AS name, c.relkind AS kind, c.relowner = current_user::regrole AS owned,
      (SELECT jsonb_object_agg(a.attname,jsonb_build_array(format_type(a.atttypid,a.atttypmod),a.attnotnull,pg_get_expr(d.adbin,d.adrelid)))
       FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
       WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS cols,
      (SELECT jsonb_object_agg(k.conname,pg_get_constraintdef(k.oid))
       FROM pg_constraint k WHERE k.conrelid=c.oid AND k.convalidated) AS constraints,
      CASE WHEN i.indisvalid AND i.indisready THEN pg_get_indexdef(i.indexrelid) END AS ddl
    FROM pg_class c LEFT JOIN pg_index i ON c.oid=i.indexrelid
    WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1::text[])`,
    [
      [
        'schema_migrations',
        'dress_codes',
        'selected_locations',
        'ix_dress_reference_image',
        'activities',
        'trips',
        'invitations',
        'dresscode_v11_proposals',
        'ix_inbox_events_finance_terminal',
        'reminders',
        'notification_deliveries',
        'device_tokens',
        'price_provider_limits',
        'price_provider_limits_pkey',
        'finance_reminder_schedules',
        'users',
        'one_time_tokens',
        'pois',
        'dresscode_colors',
        'payment_attempts',
        ...indexes,
      ],
    ],
  );
  const catalog = new Map(rows.map((r) => [r.name, r]));
  function table(name) {
    const t = catalog.get(name);
    if (!t?.owned || t.kind !== 'r') drift();
    return t;
  }
  const col = (t, k, type, required = false, def = null) =>
    JSON.stringify(t.cols[k]) === JSON.stringify([type, required, def]);
  const history = table('schema_migrations');
  const hasReceipts = n >= receiptAt[service];
  if (
    !col(history, 'version', 'character varying(30)', true) ||
    history.constraints?.schema_migrations_pkey !== 'PRIMARY KEY (version)' ||
    !col(history, 'applied_at', 'timestamp with time zone', true, 'now()') ||
    ['sha256', 'checksum_source'].some((name) =>
      hasReceipts
        ? history.cols[name]?.[0] !== 'text' || !history.cols[name]?.[1]
        : !!history.cols[name],
    )
  )
    drift();
  if (service === 'identity') {
    table('users');
    if (n >= 2 && !col(table('one_time_tokens'), 'code_hash', 'character varying(128)')) drift();
  }
  if (
    service === 'finance' &&
    n >= 8 &&
    !table('payment_attempts').constraints?.ck_payment_attempts_3?.includes('PAYOS')
  )
    drift();
  if (service === 'travel' && n >= 3) table('pois');
  if (service === 'travel' && n >= 9) table('dresscode_colors');
  if (service === 'trip') {
    const location = table('selected_locations'),
      dress = table('dress_codes');
    const trips = table('trips'),
      invitations = table('invitations'),
      activities = table('activities');
    if (n >= 3 ? !col(activities, 'scheduled_date', 'date') : !!activities.cols.scheduled_date)
      drift();
    if (
      n >= 5
        ? !col(trips, 'budget_amount', 'bigint') ||
          !col(trips, 'cover_image_key', 'text') ||
          !col(invitations, 'code_hash', 'character varying(128)') ||
          !col(invitations, 'code_hint', 'character varying(4)')
        : trips.cols.budget_amount ||
          trips.cols.cover_image_key ||
          invitations.cols.code_hash ||
          invitations.cols.code_hint
    )
      drift();
    if (
      n >= 24 &&
      (!col(table('dresscode_v11_proposals'), 'deleted_at', 'timestamp with time zone') ||
        !col(table('dresscode_v11_proposals'), 'deleted_by', 'uuid'))
    )
      drift();
    const wide = col(location, 'provider_place_id', 'character varying(2048)');
    const check = dress.constraints?.ck_dress_reference_image_scope;
    const index = catalog.get('ix_dress_reference_image');
    const absent = !dress.cols.reference_image_key && !check && !index;
    const image =
      col(dress, 'reference_image_key', 'text') &&
      check?.includes('dress-images') &&
      check.includes('trip_id') &&
      check.includes('reference_image_key ~') &&
      index?.ddl ===
        'CREATE INDEX ix_dress_reference_image ON public.dress_codes USING btree (reference_image_key) WHERE (reference_image_key IS NOT NULL)';
    if (n >= 4 && !hasReceipts && absent && wide) return 'TRIP_V004';
    if (
      (n >= 4 ? !image : !absent) ||
      (n >= 6
        ? !wide
        : !(n >= 4 && wide) && !col(location, 'provider_place_id', 'character varying(255)'))
    )
      drift();
  }
  if (service === 'automation') {
    const reminders = table('reminders'),
      devices = table('device_tokens');
    table('notification_deliveries');
    if (
      n >= 6 &&
      !catalog.get('ix_inbox_events_finance_terminal')?.ddl?.includes('ON public.inbox_events ')
    )
      drift();
    if (n >= 8 ? !col(devices, 'session_family_id', 'uuid') : !!devices.cols.session_family_id)
      drift();
    const limits = catalog.get('price_provider_limits');
    if (limits) {
      table('price_provider_limits');
      if (
        Object.keys(limits.cols).length !== 2 ||
        !col(limits, 'provider', 'character varying(50)', true) ||
        !col(limits, 'next_call_at', 'timestamp with time zone', true) ||
        limits.constraints?.price_provider_limits_pkey !== 'PRIMARY KEY (provider)' ||
        Object.keys(limits.constraints).length !== 1 ||
        catalog.get('price_provider_limits_pkey')?.ddl !==
          'CREATE UNIQUE INDEX price_provider_limits_pkey ON public.price_provider_limits USING btree (provider)'
      )
        drift();
    } else if (catalog.has('price_provider_limits_pkey')) drift();
    if (n >= 10 !== catalog.has('finance_reminder_schedules')) drift();
    if (n >= 10) table('finance_reminder_schedules');
    const absent = !reminders.cols.private_context && indexes.every((k) => !catalog.has(k));
    const modern =
      col(reminders, 'private_context', 'jsonb', true, "'{}'::jsonb") &&
      indexes.every((name, i) => {
        const ddl = catalog.get(name)?.ddl;
        const keys = [
          '(user_id, occurrence_key)',
          '(user_id, trip_id, created_at DESC, id DESC)',
          '(remind_at, id)',
          '(next_attempt_at, id)',
        ][i];
        const relation = i === 3 ? 'notification_deliveries' : 'reminders';
        return (
          ddl?.startsWith(
            'CREATE ' +
              (i === 0 ? 'UNIQUE ' : '') +
              'INDEX ' +
              name +
              ' ON public.' +
              relation +
              ' USING btree ' +
              keys,
          ) &&
          (i === 0
            ? ddl.includes('private_context ?') && ddl.includes('request_hash')
            : i === 1
              ? !ddl.includes(' WHERE ')
              : ddl.includes('PENDING') && ddl.includes(i === 2 ? 'PROCESSING' : 'SENDING'))
        );
      });
    if ((n === 7 || n === 8) && limits && absent) return 'AUTOMATION_V007';
    if ((n >= 7 ? !modern : !absent) || n >= 9 !== !!limits) drift();
  }
  return null;
}

// Caller has the migration advisory lock and an open transaction. The two old versions
// already exist in the history. Preserve their original timestamps and all business rows.
export async function repairLegacy(client, shape, n) {
  if (shape === 'TRIP_V004') {
    await client.query(String.raw`
      ALTER TABLE dress_codes ADD COLUMN reference_image_key text;
      ALTER TABLE dress_codes ADD CONSTRAINT ck_dress_reference_image_scope CHECK (
        reference_image_key IS NULL OR (
          reference_image_key LIKE 'trips/' || trip_id::text || '/dress-images/%'
          AND reference_image_key ~ '^trips/[0-9a-f-]{36}/dress-images/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
        )
      );
      CREATE INDEX ix_dress_reference_image ON dress_codes(reference_image_key) WHERE reference_image_key IS NOT NULL;`);
    // V004/V005 from the old lineage already have the widening. It is safe to replay
    // canonical V006 after V005. V004 alone must remain a contiguous history.
    return;
  }
  if (shape !== 'AUTOMATION_V007') drift();
  await client.query(`
    ALTER TABLE reminders ADD COLUMN private_context jsonb NOT NULL DEFAULT '{}'::jsonb;
    CREATE UNIQUE INDEX uq_reminders_personal_operation ON reminders(user_id,occurrence_key) WHERE private_context ? 'request_hash';
    CREATE INDEX ix_reminders_self_trip ON reminders(user_id,trip_id,created_at DESC,id DESC);
    CREATE INDEX ix_reminders_due ON reminders(remind_at,id) WHERE status IN ('PENDING','PROCESSING');
    CREATE INDEX ix_notification_deliveries_due ON notification_deliveries(next_attempt_at,id) WHERE status IN ('PENDING','SENDING');`);
  if (n === 7) {
    // Mirror V008 exactly once for old installations. This case is displayed before --apply.
    await client.query(`
      ALTER TABLE device_tokens ADD COLUMN session_family_id uuid;
      UPDATE device_tokens SET active=false,updated_at=clock_timestamp();
      INSERT INTO schema_migrations(version) VALUES ('V008');`);
  }
  await client.query("INSERT INTO schema_migrations(version) VALUES ('V009')");
}

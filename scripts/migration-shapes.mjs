// Validate the installed baseline with the owning service role. Never infer an upgrade from data.
const indexes = [
  'uq_reminders_personal_operation',
  'ix_reminders_self_trip',
  'ix_reminders_due',
  'ix_notification_deliveries_due',
];

const drift = () => {
  throw new Error('SCHEMA_DRIFT');
};
export async function verifyShape(client, service) {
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
        'admin_audit_logs',
        'poi_curation',
        'poi_entities',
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
  if (['identity', 'travel', 'automation'].includes(service)) table('admin_audit_logs');
  if (
    !col(history, 'version', 'character varying(30)', true) ||
    history.constraints?.schema_migrations_pkey !== 'PRIMARY KEY (version)' ||
    !col(history, 'applied_at', 'timestamp with time zone', true, 'now()') ||
    ['sha256', 'checksum_source'].some((name) => !colWithText(history, name))
  )
    drift();
  function colWithText(t, name) {
    return t.cols[name]?.[0] === 'text' && t.cols[name]?.[1];
  }
  if (service === 'identity') {
    table('users');
    if (!col(table('one_time_tokens'), 'code_hash', 'character varying(128)')) drift();
  }
  if (
    service === 'finance' &&
    !table('payment_attempts').constraints?.ck_payment_attempts_3?.includes('PAYOS')
  )
    drift();
  if (service === 'travel') {
    for (const name of ['pois', 'poi_curation', 'poi_entities', 'dresscode_colors']) table(name);
  }
  if (service === 'trip') {
    const location = table('selected_locations'),
      dress = table('dress_codes');
    const trips = table('trips'),
      invitations = table('invitations'),
      activities = table('activities');
    if (
      !col(activities, 'scheduled_date', 'date') ||
      !col(trips, 'budget_amount', 'bigint') ||
      !col(trips, 'cover_image_key', 'text') ||
      !col(invitations, 'code_hash', 'character varying(128)') ||
      !col(invitations, 'code_hint', 'character varying(4)') ||
      !col(table('dresscode_v11_proposals'), 'deleted_at', 'timestamp with time zone') ||
      !col(table('dresscode_v11_proposals'), 'deleted_by', 'uuid')
    )
      drift();
    const wide = col(location, 'provider_place_id', 'character varying(2048)');
    const check = dress.constraints?.ck_dress_reference_image_scope;
    const index = catalog.get('ix_dress_reference_image');
    const image =
      col(dress, 'reference_image_key', 'text') &&
      check?.includes('dress-images') &&
      check.includes('trip_id') &&
      check.includes('reference_image_key ~') &&
      index?.ddl ===
        'CREATE INDEX ix_dress_reference_image ON public.dress_codes USING btree (reference_image_key) WHERE (reference_image_key IS NOT NULL)';
    if (!image || !wide || !location.cols.position) drift();
  }
  if (service === 'automation') {
    const reminders = table('reminders'),
      devices = table('device_tokens');
    table('notification_deliveries');
    if (!catalog.get('ix_inbox_events_finance_terminal')?.ddl?.includes('ON public.inbox_events '))
      drift();
    if (!col(devices, 'session_family_id', 'uuid')) drift();
    const limits = table('price_provider_limits');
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
    table('finance_reminder_schedules');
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
    if (!modern) drift();
  }
}

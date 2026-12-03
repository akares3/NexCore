-- NexCore ERP V1.0 — Idempotent Supabase / PostgreSQL Cloud Sync Schema
-- Matches @nexcore/sync-engine SupabaseHttpCloudSyncTransport (ON CONFLICT (idempotency_key) DO NOTHING).
-- Safe to re-run repeatedly without dropping existing sync records.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.nexcore_sync_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key text NOT NULL,
  outbox_id text NOT NULL,
  device_id text NOT NULL,
  branch_id text NOT NULL DEFAULT 'branch_br1',
  action_name text NOT NULL,
  payload_json text NOT NULL,
  created_at timestamptz NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT nexcore_sync_records_idempotency_key_unique UNIQUE (idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_nexcore_sync_records_branch_created
  ON public.nexcore_sync_records (branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nexcore_sync_records_action_synced
  ON public.nexcore_sync_records (action_name, synced_at DESC);

-- Owner KPI projection view (respects caller RLS via security_invoker = true)
CREATE OR REPLACE VIEW public.nexcore_branch_sync_summary
WITH (security_invoker = true) AS
SELECT
  branch_id,
  COUNT(*)::bigint AS total_records_synced,
  COUNT(*) FILTER (WHERE action_name = 'sync.order.upsert')::bigint AS orders_synced,
  COUNT(*) FILTER (WHERE action_name = 'sync.payment.append')::bigint AS payments_synced,
  COUNT(*) FILTER (WHERE action_name = 'sync.shift.upsert')::bigint AS shifts_synced,
  COUNT(*) FILTER (WHERE action_name = 'sync.expense.append')::bigint AS expenses_synced,
  COUNT(*) FILTER (WHERE action_name = 'sync.journal_entry.append')::bigint AS journal_entries_synced,
  COUNT(*) FILTER (WHERE action_name = 'sync.stock_movement.append')::bigint AS stock_movements_synced,
  COALESCE(
    SUM(
      CASE
        WHEN action_name = 'sync.order.upsert'
          AND payload_json ~ '^\s*\{'
          AND (payload_json::jsonb ->> 'status') = 'completed'
          AND (payload_json::jsonb ->> 'total_piasters') ~ '^-?[0-9]+$'
        THEN (payload_json::jsonb ->> 'total_piasters')::bigint
        ELSE 0
      END
    ),
    0
  )::bigint AS completed_orders_total_piasters,
  COALESCE(
    SUM(
      CASE
        WHEN action_name = 'sync.expense.append'
          AND payload_json ~ '^\s*\{'
          AND (payload_json::jsonb ->> 'amount_piasters') ~ '^-?[0-9]+$'
        THEN (payload_json::jsonb ->> 'amount_piasters')::bigint
        ELSE 0
      END
    ),
    0
  )::bigint AS expenses_total_piasters,
  MIN(synced_at) AS first_synced_at,
  MAX(synced_at) AS last_synced_at
FROM public.nexcore_sync_records
GROUP BY branch_id;

ALTER TABLE public.nexcore_sync_records ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS nexcore_sync_service_role_all ON public.nexcore_sync_records;
CREATE POLICY nexcore_sync_service_role_all
  ON public.nexcore_sync_records
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS nexcore_sync_authenticated_branch_select ON public.nexcore_sync_records;
CREATE POLICY nexcore_sync_authenticated_branch_select
  ON public.nexcore_sync_records
  FOR SELECT
  TO authenticated
  USING (
    coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'owner'
    OR branch_id = coalesce(
      auth.jwt() -> 'app_metadata' ->> 'branch_id',
      auth.jwt() ->> 'branch_id'
    )
  );

DROP POLICY IF EXISTS nexcore_sync_authenticated_branch_insert ON public.nexcore_sync_records;
CREATE POLICY nexcore_sync_authenticated_branch_insert
  ON public.nexcore_sync_records
  FOR INSERT
  TO authenticated
  WITH CHECK (
    length(trim(idempotency_key)) > 0
    AND length(trim(branch_id)) > 0
    AND (
      coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'owner'
      OR branch_id = coalesce(
        auth.jwt() -> 'app_metadata' ->> 'branch_id',
        auth.jwt() ->> 'branch_id'
      )
    )
  );

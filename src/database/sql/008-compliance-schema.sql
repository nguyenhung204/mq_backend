-- 008 internal-admin-compliance schema (idempotent)
-- Prefer: TYPEORM_SYNC=true pnpm db:sync
-- Or apply: psql "$DATABASE_URL" -f src/database/sql/008-compliance-schema.sql

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS pending_roles text NULL;

CREATE TABLE IF NOT EXISTS audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ts timestamptz NOT NULL DEFAULT now(),
  level varchar(10) NOT NULL,
  action varchar(120) NOT NULL,
  outcome varchar(20) NOT NULL,
  actor_id uuid NULL,
  actor_email varchar(320) NULL,
  actor_ip varchar(64) NULL,
  resource_type varchar(64) NULL,
  resource_id varchar(64) NULL,
  before_json jsonb NULL,
  after_json jsonb NULL,
  reason text NULL,
  meta jsonb NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_ts ON audit_logs (ts);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs (action);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id ON audit_logs (actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_email ON audit_logs (actor_email);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_ip ON audit_logs (actor_ip);

CREATE TABLE IF NOT EXISTS backups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_type varchar(16) NOT NULL,
  status varchar(16) NOT NULL,
  storage_key varchar(512) NULL,
  file_name varchar(255) NULL,
  file_size bigint NULL,
  checksum varchar(64) NULL,
  progress smallint NOT NULL DEFAULT 0,
  postgres_version varchar(255) NULL,
  started_at timestamptz NULL,
  finished_at timestamptz NULL,
  created_by uuid NOT NULL,
  error text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_backups_status ON backups (status);
CREATE INDEX IF NOT EXISTS idx_backups_created_by ON backups (created_by);

CREATE TABLE IF NOT EXISTS dsar_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id uuid NOT NULL,
  status varchar(20) NOT NULL,
  created_by uuid NOT NULL,
  source varchar(20) NOT NULL,
  approved_by uuid NULL,
  executed_by uuid NULL,
  note text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dsar_requests_target_user_id ON dsar_requests (target_user_id);
CREATE INDEX IF NOT EXISTS idx_dsar_requests_target_status ON dsar_requests (target_user_id, status);

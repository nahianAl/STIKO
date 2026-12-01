-- lib/migrations/022-client-reports.sql
--
-- Operational reports from the browser (2026-12-01): uploads that failed or were skipped, and tabs
-- that died. Mirrored in lib/schema.sql. Before this, "the site crashed" left no trace anywhere.
--
-- Codes, sizes and timings only: never a file name, a URL or anything a person typed
-- (lib/clientReports.ts holds the list of keys). Rows are deleted after 90 days by the nightly job.
--
-- Read it in the Neon console:
--   SELECT created_at, kind, details, user_id FROM client_reports ORDER BY created_at DESC LIMIT 50;
--
-- Additive only, and the code tolerates this table being absent, so it may be applied before or
-- after the deploy.
CREATE TABLE IF NOT EXISTS client_reports (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_reports_created_at_idx ON client_reports (created_at DESC);
CREATE INDEX IF NOT EXISTS client_reports_user_id_idx ON client_reports (user_id, created_at DESC);

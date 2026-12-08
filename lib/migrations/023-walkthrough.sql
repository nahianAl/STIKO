-- lib/migrations/023-walkthrough.sql
--
-- Onboarding walkthrough (2026-12-07, docs/superpowers/specs/2026-12-07-onboarding-walkthrough-design.md).
-- Mirrored in lib/schema.sql.
--
-- users.walkthrough_status: NULL = never offered; 'active' while it runs (or waits for a wide window);
--   'finished' or 'skipped' once it ends. Set to 'active' by the /welcome `full` submission only.
-- users.walkthrough_step: 1..8 while active. Steps 9 and 10 live only in the browser.
-- users.walkthrough_project_id: the practice project; SET NULL when it is purged.
-- projects.is_walkthrough: the practice project. Left out of the Free limits, closed to every upload
--   but the server's demo copy, and purged when the walkthrough ends or after 7 days.
--
-- Additive only. The deployed code reads these columns, so apply this BEFORE the merge deploys.
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_status TEXT
  CHECK (walkthrough_status IN ('active', 'finished', 'skipped'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_step SMALLINT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_project_id TEXT
  REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_started_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS walkthrough_ended_at TIMESTAMPTZ;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS is_walkthrough BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS projects_walkthrough_created_idx
  ON projects (created_at) WHERE is_walkthrough;

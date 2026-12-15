-- Auth.js managed tables
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT,
  email TEXT UNIQUE NOT NULL,
  email_verified TIMESTAMPTZ,
  image TEXT,
  password_hash TEXT,
  workos_user_id TEXT,
  job_title TEXT,
  company TEXT,
  email_paused_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- The column above is only created on a FRESH database. scripts/migrate.mjs
-- applies this file before any migration, so on an existing database the
-- CREATE TABLE above is a no-op and the indexes below would fail with
-- 42703 (column does not exist) — taking the whole migration run down before
-- 010 ever applies. Same mirror-the-migration pattern as
-- ai_summaries_enabled further down this file.
ALTER TABLE users ADD COLUMN IF NOT EXISTS workos_user_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS users_workos_user_id_key
  ON users (workos_user_id) WHERE workos_user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_key
  ON users (lower(email));

-- The column above is only created on a FRESH database. scripts/migrate.mjs applies
-- this file before any migration, so on an existing database the CREATE TABLE above
-- is a no-op and a column listed only in it would never land. Mirrored in
-- lib/migrations/011-plans.sql — same pattern already used for ai_summaries_enabled
-- further down this file.
ALTER TABLE users ADD COLUMN IF NOT EXISTS plan TEXT NOT NULL DEFAULT 'free';

-- Stripe billing, mirrored in lib/migrations/018-stripe-billing.sql.
ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_subscription_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_subscription_status TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_stripe_customer_id_key
  ON users (stripe_customer_id) WHERE stripe_customer_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_account_id TEXT NOT NULL,
  refresh_token TEXT,
  access_token TEXT,
  expires_at BIGINT,
  token_type TEXT,
  scope TEXT,
  id_token TEXT,
  session_state TEXT,
  UNIQUE(provider, provider_account_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  session_token TEXT UNIQUE NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS verification_tokens (
  identifier TEXT NOT NULL,
  token TEXT NOT NULL,
  expires TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(identifier, token)
);

-- Application tables
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  archived_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS portals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  tag TEXT,
  archived_at TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  deleted_with_project BOOLEAN NOT NULL DEFAULT FALSE,
  link_access BOOLEAN NOT NULL DEFAULT FALSE,
  last_version_number INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS invite_tokens (
  id TEXT PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,
  portal_id TEXT NOT NULL REFERENCES portals(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'commenter', 'uploader')),
  all_versions BOOLEAN NOT NULL DEFAULT TRUE,
  can_download BOOLEAN NOT NULL DEFAULT FALSE,
  -- Null for a share link, which has no named recipient. See 003-share-links.sql.
  email TEXT,
  -- A share link is not consumed by the first person to accept it.
  multi_use BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY,
  portal_id TEXT NOT NULL REFERENCES portals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'commenter', 'uploader')),
  all_versions BOOLEAN NOT NULL DEFAULT TRUE,
  can_download BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(portal_id, user_id)
);

CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY,
  portal_id TEXT NOT NULL REFERENCES portals(id) ON DELETE CASCADE,
  version_number INT NOT NULL,
  changelog TEXT,
  published_at TIMESTAMPTZ,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  name TEXT,
  renamed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS participant_versions (
  id TEXT PRIMARY KEY,
  participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  UNIQUE(participant_id, version_id)
);

CREATE TABLE IF NOT EXISTS invite_token_versions (
  id TEXT PRIMARY KEY,
  token_id TEXT NOT NULL REFERENCES invite_tokens(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  UNIQUE(token_id, version_id)
);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  file_size BIGINT NOT NULL,
  file_type TEXT NOT NULL,
  conversion_status TEXT DEFAULT NULL CHECK (conversion_status IN ('pending', 'processing', 'completed', 'failed')),
  converted_storage_key TEXT DEFAULT NULL,
  -- conversion_job_id: for a DWG/DXF, the claim of a running drawing->PDF conversion,
  -- 'drawing:<ISO time>' (lib/drawingConversion.ts). For a STEP file it may hold the id of a
  -- CloudConvert job: the old STEP->GLB trigger set it, and app/api/conversions/webhook still
  -- finds files by it. Native CAD->GLB conversions claim 'cad:<attempt>:<ISO time>' (lib/cadConversion.ts);
  -- STEP/IGES/BREP server copies claim 'copy:<attempt>:<ISO time>' (lib/serverCopy.ts).
  conversion_job_id TEXT DEFAULT NULL,
  folder_path TEXT DEFAULT NULL,
  uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  position_x FLOAT NOT NULL DEFAULT 0,
  position_y FLOAT NOT NULL DEFAULT 0,
  position_z FLOAT NOT NULL DEFAULT 0,
  rotation_x FLOAT NOT NULL DEFAULT 0,
  rotation_y FLOAT NOT NULL DEFAULT 0,
  rotation_z FLOAT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  parent_comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  x_position FLOAT,
  y_position FLOAT,
  -- 3D pin position, in the MODEL's own frame, not the world's — so a pin travels with its
  -- object when someone moves or rotates it. Rows written before object placement existed are
  -- already correct: they were placed at the identity transform, where the frames coincide.
  world_x FLOAT,
  world_y FLOAT,
  world_z FLOAT,
  snapshot_url TEXT,
  attachments JSONB DEFAULT '[]',
  page_number INT DEFAULT NULL,
  timestamp DOUBLE PRECISION DEFAULT NULL,
  author TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  -- Set by PUT /api/comments/[id]. Read by the portal's change feed, which
  -- cannot otherwise see an edit: an edit leaves created_at untouched and the
  -- row count unchanged. See lib/migrations/013-comment-edits.sql.
  edited_at TIMESTAMPTZ DEFAULT NULL,
  -- Who the comment mentions: [{ "userId", "name" }]. The text stays plain.
  -- See lib/migrations/016-comment-mentions.sql.
  mentions JSONB NOT NULL DEFAULT '[]'
);

-- Legacy per-object markup persistence. Nothing reads or writes this table today — markup is
-- flattened into a snapshot image instead, and the app/api/markups routes have no callers — so
-- this type list has drifted behind the live one and does not include every object type the
-- editor can create (e.g. 'ellipse', 'cloud'). If per-object persistence is ever revived, bring
-- this CHECK up to date against AnnotationObjectType in components/markup/useAnnotationObjects.ts
-- first.
CREATE TABLE IF NOT EXISTS markups (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('freehand', 'line', 'arrow', 'rect', 'text')),
  data JSONB NOT NULL,
  style JSONB NOT NULL,
  page_number INT DEFAULT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Per-part colours for a 3D model, saved on the file so everyone opening the
-- package sees the same thing. Mirrored in lib/migrations/009-part-colors.sql.
--
-- A table rather than a JSONB column on files, specifically so two reviewers
-- colouring different parts of the same model cannot clobber one another's
-- writes. Rows are sparse: only deliberate overrides land here, because the
-- automatic colouring is a deterministic function of the part tree and needs
-- no storage.
--
-- part_key is an index path into the model's node hierarchy ("0/2/1"), stable
-- only because an uploaded file's bytes never change. Re-optimizing a stored
-- file would renumber every part and silently reassign every colour here.
--
-- This also holds for a file whose converted_storage_key changes after the fact — a STEP
-- upload whose client-side tessellation failed is coloured against the STEPLoader/stepToGlb
-- tree, and a later CloudConvert conversion replaces it with an unrelated tree under the
-- same file id. Every place that assigns converted_storage_key must attempt to delete this
-- file's part_colors rows immediately alongside it — NOT necessarily in the same transaction;
-- see the deletion (and its own comment, and why it tolerates its own failure) beside the
-- UPDATE in app/api/conversions/webhook/route.ts.
--
-- One exception: a STEP / IGES / BREP file's copy, whether kept by the uploader's browser
-- (app/api/files/[id]/variant/route.ts) or made by the copy worker
-- (app/api/conversions/copy-callback/route.ts), has the same part tree and the same coordinates as
-- the browser's conversion the rows were made on, so attaching it keeps them.
CREATE TABLE IF NOT EXISTS part_colors (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  part_key TEXT NOT NULL,
  color TEXT NOT NULL,
  set_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (file_id, part_key)
);

CREATE INDEX IF NOT EXISTS part_colors_file_id_idx ON part_colors(file_id);

-- Calibration for the measure tool: how many real millimetres one INTRINSIC unit of a file
-- spans. Mirrored in lib/migrations/012-measure-calibration.sql.
--
-- "Intrinsic unit" is per surface, and each definition is a trap if got wrong:
--   image — one NATURAL pixel of the source image. Not displayed px, not snapshot px: both
--           change with zoom and viewport, so a calibration stored in either is wrong the next
--           time the file is opened.
--   pdf   — one PDF point (1/72"). The viewer renders pages at PDF_RENDER_SCALE (2), so page
--           coordinates are twice the points; dividing by that scale before storing is what
--           keeps every PDF calibration from being exactly 2x wrong.
--   3D    — one world unit of the LOADED GLB, i.e. converted_storage_key when one exists.
--
-- Rows are per PAGE, not just per file: a multi-sheet PDF genuinely mixes scales, e.g. a 1:50
-- plan and a 1:20 detail in one document.
--
-- page_number is NOT NULL DEFAULT 0 rather than nullable, and that is load-bearing. Postgres
-- treats NULLs as DISTINCT inside a UNIQUE constraint, so a nullable column would silently
-- permit duplicate calibration rows for the same image, and whichever row the read happened to
-- order first would win. 0 means "this file has no pages".
--
-- A 3D calibration is anchored to the loaded GLB's scale. Every place that assigns
-- converted_storage_key must therefore delete this file's rows alongside it — the same
-- obligation part_colors carries, for the same reason. See the DELETE in
-- app/api/conversions/webhook/route.ts and its comment on why it tolerates its own failure.
-- The same STEP / IGES / BREP exception as part_colors applies: those copies keep the file's scale.
CREATE TABLE IF NOT EXISTS file_calibrations (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  page_number INT NOT NULL DEFAULT 0,
  mm_per_unit DOUBLE PRECISION NOT NULL CHECK (mm_per_unit > 0),
  set_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (file_id, page_number)
);

CREATE INDEX IF NOT EXISTS file_calibrations_file_id_idx ON file_calibrations(file_id);

-- Which unit measurements are READ in. File-scoped and single-valued, so a column rather than a
-- third table. NULL means nobody has chosen, and the client falls back to millimetres.
ALTER TABLE files ADD COLUMN IF NOT EXISTS measure_unit TEXT DEFAULT NULL;

-- ===========================================================================
-- Redesign tables. Mirrored in lib/migrations/001-redesign.sql, which brings an
-- existing database up to this shape. Keep the two in step.
-- ===========================================================================

CREATE TABLE IF NOT EXISTS verdicts (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verdict TEXT NOT NULL CHECK (verdict IN ('approved', 'changes_requested')),
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(version_id, user_id)
);

CREATE INDEX IF NOT EXISTS verdicts_version_idx ON verdicts(version_id);

CREATE TABLE IF NOT EXISTS project_members (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'coordinator')),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(project_id, user_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN (
    'mention', 'new_version', 'comment_reply', 'new_comment',
    'invite_accepted', 'changes_requested', 'approved'
  )),
  portal_id TEXT REFERENCES portals(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  excerpt TEXT,
  href TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS notifications_user_idx
  ON notifications(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_prefs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event TEXT NOT NULL,
  in_app BOOLEAN NOT NULL DEFAULT TRUE,
  email BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE(user_id, event)
);

CREATE TABLE IF NOT EXISTS portal_mutes (
  id TEXT PRIMARY KEY,
  portal_id TEXT NOT NULL REFERENCES portals(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(portal_id, user_id)
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  token TEXT UNIQUE NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS version_views (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(version_id, user_id)
);

-- ===========================================================================
-- AI summaries (2026-08-23). Mirrored in lib/migrations/004-ai-summaries.sql.
-- ===========================================================================

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS ai_summaries_enabled BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS version_summaries (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL UNIQUE REFERENCES versions(id) ON DELETE CASCADE,
  headline TEXT NOT NULL,
  themes JSONB NOT NULL DEFAULT '[]',
  covered_count INT NOT NULL,
  covered_through TIMESTAMPTZ NOT NULL,
  model TEXT NOT NULL,
  generated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS project_summaries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  headline TEXT NOT NULL,
  sections JSONB NOT NULL DEFAULT '[]',
  covered_through TIMESTAMPTZ NOT NULL,
  model TEXT NOT NULL,
  generated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS comments_file_created_idx ON comments(file_id, created_at);
CREATE INDEX IF NOT EXISTS files_version_idx ON files(version_id);
-- The portal change feed re-filters versions by portal_id every six seconds per
-- open tab; without this it seq-scans. Added in 013-comment-edits.sql.
CREATE INDEX IF NOT EXISTS versions_portal_idx ON versions(portal_id);

-- Refused uploads by extension. Added in 017-rejected-uploads.sql.
CREATE TABLE IF NOT EXISTS rejected_uploads (
  extension TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  last_seen TIMESTAMPTZ NOT NULL
);

-- KYC + analytics (migration 019). users columns MUST stay as ALTERs: see the note on workos_user_id above.

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  pillar TEXT,
  segment_id TEXT,
  business_type_other TEXT,
  client_model TEXT,
  company_size_band TEXT,
  track TEXT,
  country TEXT,
  region TEXT,
  is_business_email BOOLEAN,
  utm_first JSONB,
  activated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_completed_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_source TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS inviter_workspace_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS invite_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_business_email BOOLEAN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS marketing_consent BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS marketing_consent_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS marketing_consent_method TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS analytics_consent TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS utm_first JSONB;
ALTER TABLE users ADD COLUMN IF NOT EXISTS utm_last JSONB;
ALTER TABLE users ADD COLUMN IF NOT EXISTS click_ids JSONB;

CREATE TABLE IF NOT EXISTS analytics_outbox (
  id BIGSERIAL PRIMARY KEY,
  uuid TEXT NOT NULL UNIQUE,
  event TEXT NOT NULL,
  distinct_id TEXT NOT NULL,
  properties JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ,
  attempts INT NOT NULL DEFAULT 0,
  last_attempt_at TIMESTAMPTZ,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS analytics_outbox_unsent_idx
  ON analytics_outbox (id) WHERE sent_at IS NULL;

-- KYC v2 (migration 020). users/workspaces columns MUST stay as ALTERs: see the note on workos_user_id above.
CREATE TABLE IF NOT EXISTS company_profiles (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  submitted_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  onboarding_version INT NOT NULL,
  source TEXT NOT NULL,
  answered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  company_domain TEXT,
  website_source TEXT,
  industry TEXT,
  industry_other_text TEXT,
  parent_segment TEXT,
  client_model TEXT,
  company_size TEXT,
  size_min INT,
  size_max INT,
  review_team_size TEXT,
  rt_min INT,
  rt_max INT,
  primary_market TEXT,
  market_other_text TEXT,
  file_type_other_text TEXT,
  icp_size_fit BOOLEAN,
  legacy JSONB
);
CREATE INDEX IF NOT EXISTS company_profiles_workspace_idx ON company_profiles (workspace_id, answered_at DESC);
CREATE INDEX IF NOT EXISTS company_profiles_domain_idx ON company_profiles (company_domain) WHERE company_domain IS NOT NULL;

CREATE TABLE IF NOT EXISTS company_profile_markets (
  profile_id TEXT NOT NULL REFERENCES company_profiles(id) ON DELETE CASCADE,
  market_code TEXT NOT NULL,
  pick_order INT NOT NULL,
  PRIMARY KEY (profile_id, market_code)
);

CREATE TABLE IF NOT EXISTS company_profile_reviewers (
  profile_id TEXT NOT NULL REFERENCES company_profiles(id) ON DELETE CASCADE,
  reviewer_code TEXT NOT NULL,
  PRIMARY KEY (profile_id, reviewer_code)
);

CREATE TABLE IF NOT EXISTS company_profile_file_types (
  profile_id TEXT NOT NULL REFERENCES company_profiles(id) ON DELETE CASCADE,
  file_type_code TEXT NOT NULL,
  supported_at_signup BOOLEAN NOT NULL,
  PRIMARY KEY (profile_id, file_type_code)
);

CREATE TABLE IF NOT EXISTS user_roles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  onboarding_version INT NOT NULL,
  source TEXT NOT NULL,
  answered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  role_code TEXT,
  role_other_text TEXT,
  role_family TEXT,
  seniority TEXT,
  decision_maker BOOLEAN,
  non_buyer BOOLEAN
);
CREATE INDEX IF NOT EXISTS user_roles_user_idx ON user_roles (user_id, answered_at DESC);

ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS current_profile_id TEXT REFERENCES company_profiles(id) ON DELETE SET NULL;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS company_domain TEXT;

ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarding_version INT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_type TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS invited_by_user_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_country TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_region TEXT;

-- Payment records, mirrored in lib/migrations/021-payments.sql (see it for why).
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  stripe_customer_id TEXT NOT NULL,
  stripe_invoice_id TEXT NOT NULL UNIQUE,
  stripe_invoice_number TEXT,
  stripe_subscription_id TEXT,
  stripe_payment_intent_id TEXT,
  stripe_checkout_session_id TEXT,
  stripe_price_id TEXT,
  plan TEXT NOT NULL,
  billing_interval TEXT,
  billing_reason TEXT,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  livemode BOOLEAN NOT NULL,
  paid_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_user_id_paid_at_idx ON payments (user_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS payments_stripe_customer_id_idx ON payments (stripe_customer_id);
CREATE INDEX IF NOT EXISTS payments_checkout_session_idx
  ON payments (stripe_checkout_session_id) WHERE stripe_checkout_session_id IS NOT NULL;

-- Browser reports, mirrored in lib/migrations/022-client-reports.sql (see it for why).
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

-- Onboarding walkthrough, mirrored in lib/migrations/023-walkthrough.sql (see it for why).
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

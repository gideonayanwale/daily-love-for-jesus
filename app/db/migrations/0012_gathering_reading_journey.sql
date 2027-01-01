-- 0012_gathering_reading_journey (renumbered after existing production migration history)
-- Apply to the application content database (Neon primary; Supabase fallback if used).

CREATE TABLE IF NOT EXISTS gathering_boxes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title varchar(180) NOT NULL,
  description text,
  status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed','archived')),
  opens_at timestamptz,
  closes_at timestamptz,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (closes_at IS NULL OR opens_at IS NULL OR closes_at > opens_at)
);
CREATE INDEX IF NOT EXISTS idx_gathering_boxes_status_created ON gathering_boxes(status, created_at DESC);

CREATE TABLE IF NOT EXISTS gathering_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  box_id uuid NOT NULL REFERENCES gathering_boxes(id) ON DELETE RESTRICT,
  title varchar(180) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','locked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gathering_threads_box_updated ON gathering_threads(box_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS gathering_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES gathering_threads(id) ON DELETE RESTRICT,
  parent_post_id uuid REFERENCES gathering_posts(id) ON DELETE RESTRICT,
  body text NOT NULL DEFAULT '',
  attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
  author_alias varchar(40) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'visible' CHECK (status IN ('visible','hidden')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gathering_posts_thread_created ON gathering_posts(thread_id, created_at);

-- This table contains only ciphertext + a keyed lookup hash, never a plaintext account ID.
CREATE TABLE IF NOT EXISTS gathering_identity_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES gathering_threads(id) ON DELETE RESTRICT,
  alias varchar(40) NOT NULL,
  lookup_hash varchar(64) NOT NULL,
  user_id_ciphertext text NOT NULL,
  user_id_iv varchar(32) NOT NULL,
  user_id_auth_tag varchar(32) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_gathering_identity_thread_hash UNIQUE(thread_id, lookup_hash),
  CONSTRAINT uq_gathering_identity_thread_alias UNIQUE(thread_id, alias)
);

CREATE TABLE IF NOT EXISTS gathering_reports (
  id bigserial PRIMARY KEY,
  post_id uuid NOT NULL REFERENCES gathering_posts(id) ON DELETE RESTRICT,
  reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason text NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_gathering_report_post_reporter UNIQUE(post_id, reporter_id)
);
CREATE INDEX IF NOT EXISTS idx_gathering_reports_status_created ON gathering_reports(status, created_at);

CREATE TABLE IF NOT EXISTS gathering_moderation_actions (
  id bigserial PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  box_id uuid REFERENCES gathering_boxes(id) ON DELETE RESTRICT,
  post_id uuid REFERENCES gathering_posts(id) ON DELETE RESTRICT,
  thread_id uuid REFERENCES gathering_threads(id) ON DELETE RESTRICT,
  action varchar(30) NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gathering_moderation_created ON gathering_moderation_actions(created_at);

CREATE TABLE IF NOT EXISTS personal_reading_plan_catalog (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug varchar(80) NOT NULL UNIQUE,
  name varchar(180) NOT NULL,
  scope varchar(30) NOT NULL CHECK (scope IN ('old_testament','new_testament','whole_bible')),
  duration_days integer NOT NULL CHECK (duration_days > 0),
  description text,
  schedule_version integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS user_reading_plan_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id uuid NOT NULL REFERENCES personal_reading_plan_catalog(id) ON DELETE RESTRICT,
  start_date timestamptz NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','changed','completed')),
  schedule_version integer NOT NULL DEFAULT 1,
  started_at timestamptz NOT NULL DEFAULT now(),
  paused_at timestamptz,
  ended_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_user_reading_enrollments_user_status ON user_reading_plan_enrollments(user_id, status);

CREATE TABLE IF NOT EXISTS user_reading_plan_days (
  id bigserial PRIMARY KEY,
  enrollment_id uuid NOT NULL REFERENCES user_reading_plan_enrollments(id) ON DELETE CASCADE,
  day_number integer NOT NULL,
  scheduled_date timestamptz NOT NULL,
  readings jsonb NOT NULL DEFAULT '[]'::jsonb,
  status varchar(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed')),
  completed_at timestamptz,
  CONSTRAINT uq_user_reading_plan_day UNIQUE(enrollment_id, day_number)
);
CREATE INDEX IF NOT EXISTS idx_user_reading_plan_days_date ON user_reading_plan_days(scheduled_date);

CREATE TABLE IF NOT EXISTS user_reading_completions (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_number integer NOT NULL,
  chapter integer NOT NULL,
  verse_count integer NOT NULL DEFAULT 0,
  completed_at timestamptz NOT NULL DEFAULT now(),
  source varchar(30) NOT NULL DEFAULT 'reading_journey',
  CONSTRAINT uq_user_reading_completion_chapter UNIQUE(user_id, book_number, chapter)
);
CREATE INDEX IF NOT EXISTS idx_user_reading_completions_user_date ON user_reading_completions(user_id, completed_at);

-- New tables are server-managed. No direct anon/authenticated Data API access is granted.
ALTER TABLE gathering_boxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE gathering_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE gathering_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE gathering_identity_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE gathering_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE gathering_moderation_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE personal_reading_plan_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_reading_plan_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_reading_plan_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_reading_completions ENABLE ROW LEVEL SECURITY;

INSERT INTO gathering_boxes (title, description)
SELECT 'General Suggestions', 'A shared space for ideas, questions and constructive discussions across the Daily Love for Jesus community.'
WHERE NOT EXISTS (SELECT 1 FROM gathering_boxes WHERE title = 'General Suggestions' AND status = 'active');

INSERT INTO personal_reading_plan_catalog (slug, name, scope, duration_days, description) VALUES
('old-testament-1-year','Old Testament in 1 Year','old_testament',365,'Read the Old Testament with a balanced daily schedule.'),
('old-testament-6-months','Old Testament in 6 Months','old_testament',183,'A focused six-month journey through the Old Testament.'),
('old-testament-4-months','Old Testament in 4 Months','old_testament',122,'A more intensive four-month Old Testament plan.'),
('old-testament-3-months','Old Testament in 3 Months','old_testament',92,'A concentrated three-month Old Testament plan.'),
('new-testament-2-months','New Testament in 2 Months','new_testament',61,'Read through the New Testament in approximately two months.'),
('new-testament-1-month','New Testament in 1 Month','new_testament',30,'A focused one-month New Testament reading plan.'),
('entire-bible-1-year','Entire Bible in 1 Year','whole_bible',365,'Read through the complete Bible in one year.')
ON CONFLICT (slug) DO NOTHING;

-- Preserve existing chapter-completion history when introducing the normalized,
-- idempotent completion ledger used by Reading Journey analytics.
INSERT INTO user_reading_completions (user_id, book_number, chapter, verse_count, completed_at, source)
SELECT
  progress.user_id,
  books.book_number,
  progress.chapter,
  COALESCE(verses.verse_count, progress.last_verse, 0),
  progress.updated_at,
  'legacy_progress'
FROM user_reading_progress AS progress
JOIN bible_books AS books ON books.id = progress.book_id
LEFT JOIN (
  SELECT book_number, chapter, COUNT(*)::int AS verse_count
  FROM bible_verses
  WHERE translation = 'KJV'
  GROUP BY book_number, chapter
) AS verses ON verses.book_number = books.book_number AND verses.chapter = progress.chapter
WHERE progress.completed = true
ON CONFLICT (user_id, book_number, chapter) DO NOTHING;

-- 0007: production schema parity and safe, repeatable reference-content seeding.
-- Additive only: no user, role, reading, notification, community, audit or private-study rows are deleted.
BEGIN;

-- Translation-aware Bible content and devotional media.
ALTER TABLE public.bible_verses
  ADD COLUMN IF NOT EXISTS translation varchar(20) NOT NULL DEFAULT 'KJV';
CREATE UNIQUE INDEX IF NOT EXISTS uq_bible_verses_translation_ref
  ON public.bible_verses (translation, book_number, chapter, verse);

CREATE TABLE IF NOT EXISTS public.bible_translations (
  code varchar(20) PRIMARY KEY,
  short_name varchar(20) NOT NULL,
  full_name varchar(255) NOT NULL,
  language varchar(100) NOT NULL,
  language_code varchar(10) NOT NULL,
  publisher varchar(255),
  publication_year integer,
  license varchar(255),
  attribution text,
  source_url text,
  license_url text,
  external_url text,
  delivery_mode varchar(20) NOT NULL DEFAULT 'local',
  is_popular boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 100,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bible_translations_delivery_mode_check
    CHECK (delivery_mode IN ('local', 'external', 'provider'))
);
CREATE INDEX IF NOT EXISTS idx_bible_translations_language ON public.bible_translations(language_code);
CREATE INDEX IF NOT EXISTS idx_bible_translations_active_order ON public.bible_translations(is_active, sort_order);
ALTER TABLE public.bible_translations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Bible translations are publicly viewable" ON public.bible_translations;
CREATE POLICY "Bible translations are publicly viewable"
  ON public.bible_translations FOR SELECT TO anon, authenticated USING (is_active = true);

ALTER TABLE public.devotionals ADD COLUMN IF NOT EXISTS media_url text;
ALTER TABLE public.devotionals ADD COLUMN IF NOT EXISTS seed_key varchar(100);
CREATE UNIQUE INDEX IF NOT EXISTS uq_devotionals_seed_key ON public.devotionals(seed_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_hymns_hymn_number ON public.hymns(hymn_number);
DROP INDEX IF EXISTS public.idx_hymns_number;

-- Backfill stable keys for the two known sample devotionals without touching their content.
UPDATE public.devotionals
SET seed_key = 'seed:inaugural:walking-in-the-light'
WHERE id = (
  SELECT id FROM public.devotionals
  WHERE title = 'Walking in the Light of His Unfailing Love'
    AND source = 'manual' AND seed_key IS NULL
  ORDER BY id LIMIT 1
);
UPDATE public.devotionals
SET seed_key = 'seed:inaugural:strength-for-the-weary-soul'
WHERE id = (
  SELECT id FROM public.devotionals
  WHERE title = 'Strength for the Weary Soul'
    AND source = 'manual' AND seed_key IS NULL
  ORDER BY id LIMIT 1
);

-- Tables present in the application/Neon schema but missing from the Supabase fallback.
CREATE TABLE IF NOT EXISTS public.announcement_reads (
  id serial PRIMARY KEY,
  announcement_id integer NOT NULL REFERENCES public.announcements(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_announcement_reads_ann_user
  ON public.announcement_reads(announcement_id, user_id);
ALTER TABLE public.announcement_reads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view their own announcement reads" ON public.announcement_reads;
CREATE POLICY "Users can view their own announcement reads"
  ON public.announcement_reads FOR SELECT TO authenticated USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert their own announcement reads" ON public.announcement_reads;
CREATE POLICY "Users can insert their own announcement reads"
  ON public.announcement_reads FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id serial PRIMARY KEY,
  community_id uuid,
  group_id integer,
  actor_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  action varchar(100) NOT NULL,
  resource_type varchar(50) NOT NULL,
  resource_id varchar(100),
  metadata jsonb,
  ip_address varchar(50),
  user_agent text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_comm ON public.audit_logs(community_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_occurred ON public.audit_logs(occurred_at);
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins can view audit logs" ON public.audit_logs;
CREATE POLICY "Admins can view audit logs"
  ON public.audit_logs FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role IN ('admin', 'elevated_admin', 'superadmin')
  ));

CREATE TABLE IF NOT EXISTS public.media_uploads (
  id serial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  cloudinary_url text NOT NULL,
  supabase_url text,
  file_name varchar(500) NOT NULL,
  mime_type varchar(100) NOT NULL,
  file_size integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_media_uploads_user ON public.media_uploads(user_id);
ALTER TABLE public.media_uploads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can insert own media" ON public.media_uploads;
CREATE POLICY "Users can insert own media"
  ON public.media_uploads FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can view own media" ON public.media_uploads;
CREATE POLICY "Users can view own media"
  ON public.media_uploads FOR SELECT TO authenticated USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Admins can view all media" ON public.media_uploads;
CREATE POLICY "Admins can view all media"
  ON public.media_uploads FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role IN ('admin', 'elevated_admin', 'superadmin')
  ));

CREATE TABLE IF NOT EXISTS public.reading_plans (
  id serial PRIMARY KEY,
  community_id uuid REFERENCES public.communities(id) ON DELETE CASCADE,
  group_id integer REFERENCES public.groups(id) ON DELETE CASCADE,
  title varchar(255) NOT NULL,
  description text,
  author_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  duration_days integer NOT NULL DEFAULT 7,
  is_public boolean NOT NULL DEFAULT true,
  schedule jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reading_plans_community ON public.reading_plans(community_id);
CREATE INDEX IF NOT EXISTS idx_reading_plans_group ON public.reading_plans(group_id);
ALTER TABLE public.reading_plans ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Members can view public reading plans" ON public.reading_plans;
CREATE POLICY "Members can view public reading plans"
  ON public.reading_plans FOR SELECT TO authenticated
  USING (
    is_public = true OR auth.uid() = author_id OR EXISTS (
      SELECT 1 FROM public.community_members cm
      WHERE cm.community_id = public.reading_plans.community_id AND cm.user_id = auth.uid()
    )
  );

CREATE TABLE IF NOT EXISTS public.reflections (
  id serial PRIMARY KEY,
  submission_id integer REFERENCES public.assignment_submissions(id) ON DELETE CASCADE,
  reading_assignment_id integer REFERENCES public.reading_assignments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  group_id integer REFERENCES public.groups(id) ON DELETE CASCADE,
  content text NOT NULL,
  visibility varchar(50) NOT NULL DEFAULT 'teacher_only',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reflections_user ON public.reflections(user_id);
CREATE INDEX IF NOT EXISTS idx_reflections_assignment ON public.reflections(reading_assignment_id);
ALTER TABLE public.reflections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Users can view their own reflections" ON public.reflections;
CREATE POLICY "Users can view their own reflections"
  ON public.reflections FOR SELECT TO authenticated USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Teachers can view reflections in their group" ON public.reflections;
CREATE POLICY "Teachers can view reflections in their group"
  ON public.reflections FOR SELECT TO authenticated
  USING (
    visibility IN ('teacher_only', 'group_members') AND EXISTS (
      SELECT 1 FROM public.group_members gm
      WHERE gm.group_id = public.reflections.group_id
        AND gm.user_id = auth.uid()
        AND gm.role IN ('teacher', 'assistant_teacher')
    )
  );
DROP POLICY IF EXISTS "Users can insert their own reflections" ON public.reflections;
CREATE POLICY "Users can insert their own reflections"
  ON public.reflections FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update their own reflections" ON public.reflections;
CREATE POLICY "Users can update their own reflections"
  ON public.reflections FOR UPDATE TO authenticated
  USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

COMMIT;

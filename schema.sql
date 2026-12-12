-- Happy Class 4K — Supabase PostgreSQL schema
-- Run the whole file in Supabase Dashboard > SQL Editor.
-- IMPORTANT: RLS is enabled and no browser-facing anon policies are created.
-- The supplied MVP talks to PostgreSQL only from the Express server.

create extension if not exists pgcrypto;

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.students (
  id uuid primary key default gen_random_uuid(),
  full_name varchar(120) not null,
  class_name varchar(30) not null,
  email varchar(255) not null unique,
  phone varchar(30) not null,
  nickname varchar(60) not null,
  password_hash text not null,
  share_contact boolean not null default false,
  integrity_commitment boolean not null default false,
  integrity_committed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger students_updated_at before update on public.students
for each row execute function public.set_updated_at();

create table if not exists public.app_settings (
  key varchar(80) primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

insert into public.app_settings(key, value) values
  ('class_name', '"Lớp 9"'::jsonb),
  ('teacher_name', '"Giáo viên chủ nhiệm"'::jsonb),
  ('exam_date', '"2027-06-01"'::jsonb),
  ('weekly_plan', '""'::jsonb),
  ('class_schedule', '""'::jsonb),
  ('support_note', '"Khi cần, em có thể đặt lịch trao đổi riêng với GVCN."'::jsonb)
on conflict (key) do nothing;

create table if not exists public.class_announcements (
  id uuid primary key default gen_random_uuid(),
  title varchar(180) not null,
  body text not null,
  kind varchar(30) not null default 'notice' check (kind in ('notice','exam','study')),
  event_date date,
  is_published boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.appointments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  contact_method varchar(20) not null check (contact_method in ('zalo','direct')),
  preferred_time varchar(160) not null,
  message varchar(600),
  status varchar(30) not null default 'new'
    check (status in ('new','contacted_zalo','met')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists appointments_status_created_idx on public.appointments(status, created_at desc);
create trigger appointments_updated_at before update on public.appointments
for each row execute function public.set_updated_at();

create table if not exists public.emotional_checkins (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  emotion varchar(24) not null check (emotion in ('full','stable','low','overloaded','red')),
  questions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists emotional_checkins_created_idx on public.emotional_checkins(created_at desc);
create index if not exists emotional_checkins_emotion_idx on public.emotional_checkins(emotion, created_at desc);

create table if not exists public.checkin_answers (
  id uuid primary key default gen_random_uuid(),
  checkin_id uuid not null references public.emotional_checkins(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  question_id varchar(40) not null,
  question_text varchar(500) not null,
  answer_text varchar(1200) not null,
  created_at timestamptz not null default now(),
  unique(checkin_id, question_id)
);

create table if not exists public.confessions (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  identity_mode varchar(16) not null default 'nickname' check (identity_mode in ('real','nickname')),
  content varchar(3000) not null,
  priority varchar(16) not null default 'normal' check (priority in ('normal','priority')),
  status varchar(20) not null default 'unread' check (status in ('unread','reviewed','follow_up')),
  teacher_note varchar(1200),
  created_at timestamptz not null default now()
);
create index if not exists confessions_priority_created_idx on public.confessions(priority, created_at desc);

-- K3: posts no longer have a tag/label column.
create table if not exists public.posts (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  content varchar(500) not null,
  image_data bytea,
  image_mime varchar(50),
  status varchar(16) not null default 'published' check (status in ('published','hidden')),
  created_at timestamptz not null default now()
);
-- Migration for databases created with the old schema (safe to re-run):
alter table public.posts drop column if exists tag;
create index if not exists posts_status_created_idx on public.posts(status, created_at desc);

create table if not exists public.post_reactions (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  reaction varchar(24) not null check (reaction in ('fire','hug','cheer')),
  created_at timestamptz not null default now(),
  unique(post_id, student_id)
);

create table if not exists public.post_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  content varchar(300) not null,
  created_at timestamptz not null default now()
);
create index if not exists post_comments_post_idx on public.post_comments(post_id, created_at asc);

create table if not exists public.help_requests (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts(id) on delete cascade,
  requester_id uuid not null references public.students(id) on delete cascade,
  status varchar(16) not null default 'requested' check (status in ('requested','connected','closed')),
  created_at timestamptz not null default now(),
  unique(post_id, requester_id)
);

create table if not exists public.student_notes (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  title varchar(140) not null,
  content varchar(1200) not null default '',
  subject varchar(60),
  due_date date,
  color varchar(20) not null default 'cream' check (color in ('cream','mint','lavender','peach','sky')),
  is_done boolean not null default false,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists student_notes_owner_idx on public.student_notes(student_id, created_at desc);
create trigger student_notes_updated_at before update on public.student_notes
for each row execute function public.set_updated_at();

create table if not exists public.weekly_reflections (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  week_start date not null,
  k1 varchar(20) not null check (k1 in ('good','okay','improve')),
  k2 varchar(20) not null check (k2 in ('good','okay','improve')),
  k3 varchar(20) not null check (k3 in ('good','okay','improve')),
  k4 varchar(20) not null check (k4 in ('good','okay','improve')),
  note varchar(600),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(student_id, week_start)
);
create trigger weekly_reflections_updated_at before update on public.weekly_reflections
for each row execute function public.set_updated_at();

-- K3 · Ghép đội học tập (study groups)
-- A study group belongs to exactly one class (copied from the owner at creation time).
-- current_members counts the owner plus approved members and is maintained by the API
-- inside a transaction (SELECT ... FOR UPDATE) so it can never exceed capacity.
create table if not exists public.study_groups (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students(id) on delete cascade,
  class_name varchar(30) not null,
  subject varchar(60) not null,
  title varchar(140) not null,
  description varchar(1000) not null default '',
  mode varchar(10) not null check (mode in ('online','offline','both')),
  preferred_time varchar(160) not null,
  location varchar(120),
  current_members integer not null default 1,
  capacity integer not null,
  status varchar(10) not null default 'open' check (status in ('open','full','closed')),
  share_contact boolean not null default false,
  is_hidden boolean not null default false,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint study_groups_capacity_chk check (capacity between 2 and 10),
  constraint study_groups_current_members_chk check (current_members between 1 and capacity),
  constraint study_groups_location_chk check (
    (mode = 'online' and location is null)
    or (mode in ('offline','both') and location is not null and char_length(btrim(location)) >= 2)
  ),
  constraint study_groups_closed_at_chk check (status <> 'closed' or closed_at is not null)
);
create index if not exists study_groups_class_status_idx on public.study_groups(class_name, status, created_at desc);
create index if not exists study_groups_status_idx on public.study_groups(status);
create index if not exists study_groups_student_idx on public.study_groups(student_id);
drop trigger if exists study_groups_updated_at on public.study_groups;
create trigger study_groups_updated_at before update on public.study_groups
for each row execute function public.set_updated_at();

-- One row per (group, student): a duplicate join can never create a second record.
create table if not exists public.study_group_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.study_groups(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  status varchar(10) not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint study_group_members_unique unique (group_id, student_id)
);
create index if not exists study_group_members_group_status_idx on public.study_group_members(group_id, status);
create index if not exists study_group_members_student_idx on public.study_group_members(student_id);
drop trigger if exists study_group_members_updated_at on public.study_group_members;
create trigger study_group_members_updated_at before update on public.study_group_members
for each row execute function public.set_updated_at();

-- Reports for teacher moderation. One report per student per group.
create table if not exists public.study_group_reports (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.study_groups(id) on delete cascade,
  reporter_id uuid not null references public.students(id) on delete cascade,
  reason varchar(20) not null check (reason in ('spam','offensive','unsafe','personal_info','other')),
  detail varchar(500),
  status varchar(10) not null default 'open' check (status in ('open','reviewed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint study_group_reports_unique unique (group_id, reporter_id)
);
create index if not exists study_group_reports_group_idx on public.study_group_reports(group_id);
create index if not exists study_group_reports_status_idx on public.study_group_reports(status, created_at desc);
create index if not exists study_group_reports_reporter_idx on public.study_group_reports(reporter_id);
drop trigger if exists study_group_reports_updated_at on public.study_group_reports;
create trigger study_group_reports_updated_at before update on public.study_group_reports
for each row execute function public.set_updated_at();

-- Private-by-default database posture. The Express server uses DATABASE_URL and
-- authenticates/authorizes requests before querying. Do not create broad anon policies.
do $$
declare t text;
begin
  foreach t in array array[
    'students','app_settings','class_announcements','appointments','emotional_checkins',
    'checkin_answers','confessions','posts','post_reactions','post_comments','help_requests',
    'student_notes','weekly_reflections','study_groups','study_group_members','study_group_reports'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;

-- No policies are intentionally created for anon/authenticated. The browser never
-- connects to the database. The app server connects with its server-only DB credential.

-- Team dashboard: private programme data plus one read-only summary function.
--
-- Raw survey and booth rows live in dashboard_private, which the API never
-- exposes. Names, email addresses and phone numbers are stripped before upload
-- (see dashboard/load_private_data.py), so the only identifier is the HKU UID
-- needed to pair pre- and post-surveys and to count unique students.
--
-- public.team_dashboard() is the only door. It returns aggregates (counts,
-- means, distributions), never a row per person, and only to signed-in
-- accounts whose email is listed in dashboard_private.team_members.

create schema if not exists dashboard_private;
revoke all on schema dashboard_private from public, anon, authenticated;

create table dashboard_private.team_members (
  email text primary key check (email = lower(email))
);

-- Staff and test UIDs left out of every figure (booth, surveys, check-ins).
create table dashboard_private.excluded_uids (
  uid text primary key check (uid ~ '^\d{10}$'),
  reason text not null default 'staff'
);

create table dashboard_private.survey_responses (
  wave text not null check (wave in ('pre', 'post')),
  response_id integer not null,
  submitted_at timestamptz not null,
  uid text,
  is_hku boolean,
  behaviour smallint[] check (cardinality(behaviour) = 3),
  attitude smallint[] check (cardinality(attitude) = 3),
  knowledge smallint[] check (cardinality(knowledge) = 4),
  outcomes smallint[] check (outcomes is null or cardinality(outcomes) = 4),
  satisfaction smallint check (satisfaction between 1 and 5),
  formal_education text,
  invest_experience text,
  interest text,
  products text[] not null default '{}',
  channels text[] not null default '{}',
  feedback text,
  primary key (wave, response_id)
);

create table dashboard_private.booth_games (
  attempt_id uuid primary key,
  uid text not null,
  game text not null,
  score integer,
  finished_at timestamptz not null
);

-- Numbers that live outside our systems (WhatsApp members, IG followers),
-- typed in with the date they were read.
create table dashboard_private.channel_counts (
  channel text not null,
  as_of date not null,
  value integer not null check (value >= 0),
  source text,
  primary key (channel, as_of)
);

create table dashboard_private.targets (
  key text primary key,
  value numeric not null,
  label text not null
);

create table dashboard_private.milestones (
  id integer generated always as identity primary key,
  due date not null,
  title text not null,
  owner text,
  status text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  note text
);

alter table dashboard_private.team_members enable row level security;
alter table dashboard_private.excluded_uids enable row level security;
alter table dashboard_private.survey_responses enable row level security;
alter table dashboard_private.booth_games enable row level security;
alter table dashboard_private.channel_counts enable row level security;
alter table dashboard_private.targets enable row level security;
alter table dashboard_private.milestones enable row level security;

create function dashboard_private.is_team_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from dashboard_private.team_members
    where email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

create function public.team_dashboard() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  result jsonb;
begin
  if not dashboard_private.is_team_member() then
    raise exception 'team_only' using errcode = '42501';
  end if;

  with
  excluded as (select uid, substring(uid from 3 for 7) as uid7 from dashboard_private.excluded_uids),
  -- HKU student email u1234567@connect.hku.hk carries digits 3-9 of the UID.
  accounts as (
    select p.id, p.created_at,
      case when lower(u.email) ~ '^u\d{7}@connect\.hku\.hk$' then substring(lower(u.email) from 2 for 7) end as uid7
    from public.profiles p join auth.users u on u.id = p.id
  ),
  members as (select * from accounts where uid7 is null or uid7 not in (select uid7 from excluded)),
  valid as (
    select c.user_id, c.day_number, c.checked_in_at, (c.choice = k.letter) as correct
    from public.check_ins c
    join members m on m.id = c.user_id
    left join private.check_in_answers k on k.day_number = c.day_number
    where c.choice in ('A', 'B', 'C') and c.student_confirmed and c.day_number between 1 and 21
  ),
  per_member as (
    select user_id, count(distinct day_number) as days,
      count(distinct (checked_in_at at time zone 'Asia/Hong_Kong')::date) as visit_dates
    from valid group by user_id
  ),
  -- One response per student per wave: the first pre-survey and the last post-survey.
  surveys as (
    select distinct on (wave, uid) *
    from dashboard_private.survey_responses
    where uid ~ '^30\d{8}$' and coalesce(is_hku, true)
      and uid not in (select uid from excluded)
    order by wave, uid,
      case when wave = 'pre' then extract(epoch from submitted_at) else -extract(epoch from submitted_at) end
  ),
  scored as (
    select wave, uid, submitted_at, satisfaction, outcomes,
      (select avg(x) from unnest(behaviour) x) as b,
      (select avg(x) from unnest(attitude) x) as a,
      (select avg(x) from unnest(knowledge) x) as k,
      (select avg(x) from unnest(behaviour || attitude || knowledge) x) as total
    from surveys
  ),
  paired as (
    select pre.uid, pre.b as pb, post.b as qb, pre.a as pa, post.a as qa, pre.k as pk, post.k as qk,
      pre.total as pt, post.total as qt,
      extract(epoch from post.submitted_at - pre.submitted_at) / 3600 as gap_hours
    from scored pre
    join scored post on post.uid = pre.uid and post.wave = 'post'
    where pre.wave = 'pre' and post.submitted_at > pre.submitted_at
  ),
  booth as (
    select g.uid, g.game, (g.finished_at at time zone 'Asia/Hong_Kong')::date as day
    from dashboard_private.booth_games g
    where g.uid not in (select uid from excluded)
  ),
  reach as (
    select substring(uid from 3 for 7) as uid7, 'booth' as channel from booth
    union select substring(uid from 3 for 7), wave from surveys
    union select uid7, 'website' from members where uid7 is not null
  )
  select jsonb_build_object(
    'generated_at', now(),
    'excluded_uids', (select count(*) from excluded),
    'targets', (select coalesce(jsonb_object_agg(key, jsonb_build_object('value', value, 'label', label)), '{}') from dashboard_private.targets),
    'milestones', (select coalesce(jsonb_agg(jsonb_build_object('due', due, 'title', title, 'owner', owner, 'status', status, 'note', note) order by due, id), '[]') from dashboard_private.milestones),
    'channel_counts', (select coalesce(jsonb_agg(jsonb_build_object('channel', channel, 'as_of', as_of, 'value', value, 'source', source) order by channel, as_of), '[]') from dashboard_private.channel_counts),
    'reach', jsonb_build_object(
      'unique_students', (select count(distinct uid7) from reach),
      'unmapped_accounts', (select count(*) from members where uid7 is null),
      'in_channels', (select coalesce(jsonb_object_agg(n, students), '{}') from (
        select n, count(*) as students from (select uid7, count(distinct channel) as n from reach group by uid7) x group by n) y),
      'booth_with_pre', (select count(distinct b.uid) from booth b where b.uid in (select uid from surveys where wave = 'pre')),
      'booth_with_post', (select count(distinct b.uid) from booth b where b.uid in (select uid from surveys where wave = 'post')),
      'booth_with_account', (select count(distinct b.uid) from booth b where substring(b.uid from 3 for 7) in (select uid7 from members))
    ),
    'website', jsonb_build_object(
      'accounts', (select count(*) from members),
      'signups_by_day', (select coalesce(jsonb_agg(jsonb_build_array(d, n) order by d), '[]') from (
        select (created_at at time zone 'Asia/Hong_Kong')::date as d, count(*) as n from members group by 1) s),
      'answers', (select count(*) from valid),
      'accuracy', (select round(avg(correct::int), 4) from valid),
      'active', (select count(*) from per_member),
      'at_least', jsonb_build_object(
        '7', (select count(*) from per_member where days >= 7),
        '14', (select count(*) from per_member where days >= 14),
        '17', (select count(*) from per_member where days >= 17),
        '21', (select count(*) from per_member where days = 21)),
      'days_histogram', (select coalesce(jsonb_agg(jsonb_build_array(days, n) order by days), '[]') from (
        select days, count(*) as n from per_member group by days) h),
      'visit_dates_histogram', (select coalesce(jsonb_agg(jsonb_build_array(visit_dates, n) order by visit_dates), '[]') from (
        select visit_dates, count(*) as n from per_member group by visit_dates) h),
      'reached_17_in_2_visits_or_fewer', (select count(*) from per_member where days >= 17 and visit_dates <= 2),
      'by_day', (select coalesce(jsonb_agg(jsonb_build_array(day_number, people, accuracy) order by day_number), '[]') from (
        select day_number, count(distinct user_id) as people, round(avg(correct::int), 4) as accuracy from valid group by day_number) d),
      'by_date', (select coalesce(jsonb_agg(jsonb_build_array(d, answers, people) order by d), '[]') from (
        select (checked_in_at at time zone 'Asia/Hong_Kong')::date as d, count(*) as answers, count(distinct user_id) as people
        from valid group by 1) d)
    ),
    'survey', jsonb_build_object(
      'pre', (select count(*) from surveys where wave = 'pre'),
      'post', (select count(*) from surveys where wave = 'post'),
      'paired', (select count(*) from paired),
      'constructs', jsonb_build_array(
        jsonb_build_object('key', 'knowledge', 'pre', (select round(avg(pk), 3) from paired), 'post', (select round(avg(qk), 3) from paired)),
        jsonb_build_object('key', 'attitude', 'pre', (select round(avg(pa), 3) from paired), 'post', (select round(avg(qa), 3) from paired)),
        jsonb_build_object('key', 'behaviour', 'pre', (select round(avg(pb), 3) from paired), 'post', (select round(avg(qb), 3) from paired)),
        jsonb_build_object('key', 'total', 'pre', (select round(avg(pt), 3) from paired), 'post', (select round(avg(qt), 3) from paired))),
      -- Paired differences sorted by size, with no UID attached, for the signed-rank test.
      'total_diffs', (select coalesce(jsonb_agg(round(qt - pt, 4) order by qt - pt), '[]') from paired),
      'delayed_diffs', (select coalesce(jsonb_agg(round(qt - pt, 4) order by qt - pt), '[]') from paired where gap_hours >= 168),
      'gap_hours', jsonb_build_object(
        'under_1h', (select count(*) from paired where gap_hours < 1),
        '1h_to_7d', (select count(*) from paired where gap_hours >= 1 and gap_hours < 168),
        '7d_plus', (select count(*) from paired where gap_hours >= 168)),
      'satisfaction', (select jsonb_agg(jsonb_build_array(s, (select count(*) from surveys where wave = 'post' and satisfaction = s)) order by s)
        from generate_series(1, 5) s),
      'outcomes', (select jsonb_agg(m order by i) from (
        select i, round(avg(outcomes[i]), 3) as m from surveys, generate_series(1, 4) i
        where wave = 'post' and outcomes is not null group by i) o),
      'products', (select coalesce(jsonb_agg(jsonb_build_array(p, n) order by n desc), '[]') from (
        select p, count(*) as n from surveys, unnest(products) p where wave = 'pre' group by p) x),
      'channels', (select coalesce(jsonb_agg(jsonb_build_array(c, n) order by n desc), '[]') from (
        select c, count(*) as n from surveys, unnest(channels) c where wave = 'pre' group by c) x),
      'formal_education', (select coalesce(jsonb_object_agg(coalesce(formal_education, '?'), n), '{}') from (
        select formal_education, count(*) as n from surveys where wave = 'pre' group by 1) x),
      'invest_experience', (select coalesce(jsonb_object_agg(coalesce(invest_experience, '?'), n), '{}') from (
        select invest_experience, count(*) as n from surveys where wave = 'pre' group by 1) x),
      'interest', (select coalesce(jsonb_object_agg(coalesce(interest, '?'), n), '{}') from (
        select interest, count(*) as n from surveys where wave = 'pre' group by 1) x),
      'feedback', (select coalesce(jsonb_agg(feedback order by submitted_at), '[]') from surveys
        where wave = 'post' and length(trim(coalesce(feedback, ''))) > 3)
    ),
    'booth', jsonb_build_object(
      'games', (select count(*) from booth),
      'players', (select count(distinct uid) from booth),
      'sessions', (select coalesce(jsonb_agg(jsonb_build_array(day, games, players) order by day), '[]') from (
        select day, count(*) as games, count(distinct uid) as players from booth group by day) s),
      'by_game', (select coalesce(jsonb_agg(jsonb_build_array(game, games, players) order by games desc), '[]') from (
        select game, count(*) as games, count(distinct uid) as players from booth group by game) g),
      'both_sessions', (select count(*) from (select uid from booth group by uid having count(distinct day) > 1) x)
    )
  ) into result;

  return result;
end;
$$;

revoke all on function dashboard_private.is_team_member(), public.team_dashboard() from public, anon;
grant execute on function public.team_dashboard() to authenticated;

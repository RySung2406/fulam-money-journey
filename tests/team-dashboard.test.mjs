import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../supabase/migrations');

async function database() {
  const db = await PGlite.create();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role supabase_auth_admin;
    create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, is_anonymous boolean);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
    $$;
    grant usage on schema auth to authenticated;
  `);
  for (const name of ['001_school_auth.sql', '003_hku_member_email_domains.sql']) {
    await db.exec(readFileSync(path.join(migrationsDir, '..', name), 'utf8'));
  }
  for (const name of readdirSync(migrationsDir).filter(n => n.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(path.join(migrationsDir, name), 'utf8'));
  }
  return db;
}

const as = (email) => `set role authenticated; set request.jwt.claims = '${JSON.stringify({ email })}';`;

test('team_dashboard answers team members only, with aggregates and no UIDs', async () => {
  const db = await database();
  try {
    await db.exec(`
      insert into auth.users values
        ('11111111-1111-4111-8111-111111111111', 'u3600001@connect.hku.hk', now(), false),
        ('22222222-2222-4222-8222-222222222222', 'u3600002@connect.hku.hk', now(), false),
        ('33333333-3333-4333-8333-333333333333', 'u3699999@connect.hku.hk', now(), false),
        ('44444444-4444-4444-8444-444444444444', 'staff.tester@connect.hku.hk', now(), false),
        ('55555555-5555-4555-8555-555555555555', 'u3600003@connect.hku.hk', null, false);
      insert into private.check_in_answers
        select d, 'A', 'n', 'z', 'e', 's', 's', 'https://example.com', 't', 't' from generate_series(1, 21) d;
      -- Student 1 answers all 21 days in one sitting; student 2 answers day 1 and 2 on different days.
      insert into public.check_ins (user_id, day_number, checked_in_at, student_confirmed, choice)
        select '11111111-1111-4111-8111-111111111111', d, '2026-11-30T12:00:00+08', true, case when d <= 15 then 'A' else 'B' end
        from generate_series(1, 21) d;
      insert into public.check_ins (user_id, day_number, checked_in_at, student_confirmed, choice) values
        ('22222222-2222-4222-8222-222222222222', 1, '2026-11-11T09:00:00+08', true, 'A'),
        ('22222222-2222-4222-8222-222222222222', 2, '2026-11-12T09:00:00+08', true, 'C'),
        ('33333333-3333-4333-8333-333333333333', 1, '2026-11-11T09:00:00+08', true, 'A'),
        ('44444444-4444-4444-8444-444444444444', 1, '2026-11-11T09:00:00+08', true, 'A');
      insert into dashboard_private.excluded_emails values ('staff.tester@connect.hku.hk', 'staff');
      insert into dashboard_private.team_members values ('u3600002@connect.hku.hk');
      insert into dashboard_private.excluded_uids values ('3036999990', 'staff');
      insert into dashboard_private.survey_responses
        (wave, response_id, submitted_at, uid, is_hku, behaviour, attitude, knowledge, outcomes, satisfaction, products, channels, feedback) values
        ('pre', 1, '2026-11-20T10:00:00+08', '3036000011', true, '{3,3,3}', '{2,2,2}', '{2,2,2,2}', null, null, '{Stocks,Funds}', '{YouTube}', null),
        ('pre', 2, '2026-11-20T10:05:00+08', '3036000011', true, '{5,5,5}', '{5,5,5}', '{5,5,5,5}', null, null, '{}', '{}', null),
        ('post', 1, '2026-11-20T10:20:00+08', '3036000011', null, '{4,4,4}', '{4,4,4}', '{4,4,4,4}', '{5,5,5,5}', 5, '{}', '{}', 'very useful'),
        ('pre', 3, '2026-11-20T11:00:00+08', '3036999990', true, '{1,1,1}', '{1,1,1}', '{1,1,1,1}', null, null, '{Stocks}', '{}', null),
        ('pre', 4, '2026-11-20T11:00:00+08', '3036000022', false, '{1,1,1}', '{1,1,1}', '{1,1,1,1}', null, null, '{Stocks}', '{}', null);
      insert into dashboard_private.booth_games values
        ('aaaaaaaa-0000-4000-8000-000000000001', '3036000011', 'One Slice', 100, '2026-11-20T03:00:00Z'),
        ('aaaaaaaa-0000-4000-8000-000000000002', '3036000011', 'FuLam Catch', 90, '2026-11-30T03:00:00Z'),
        ('aaaaaaaa-0000-4000-8000-000000000003', '3036999990', 'One Slice', 1, '2026-11-20T03:00:00Z');
    `);

    await db.exec(as('u3600001@connect.hku.hk'));
    await assert.rejects(db.query('select public.team_dashboard()'), { message: 'team_only' });
    await db.exec('reset role;');
    await db.exec(as(''));
    await assert.rejects(db.query('select public.team_dashboard()'), { message: 'team_only' });
    await db.exec('reset role;');
    await assert.rejects(db.exec('set role authenticated; select * from dashboard_private.survey_responses'), /permission denied/);
    await db.exec('reset role;');

    await db.exec(as('U3600002@connect.hku.hk'));
    const { rows: [{ team_dashboard: d }] } = await db.query('select public.team_dashboard()');
    await db.exec('reset role;');

    // The staff UID (digits 3-9 = 3699999) is removed from accounts, booth and surveys.
    // The staff account with a non-UID email is removed by dashboard_private.excluded_emails.
    assert.equal(d.excluded_uids, 2);
    assert.deepEqual(d.workstreams.map((x) => x.key), ['games', 'booth', 'website', 'database', 'dashboard', 'quality']);
    assert.ok(d.workstreams.every((x) => ['live', 'doing', 'todo'].includes(x.status) && x.commits > 0));
    assert.equal(d.website.accounts, 3);
    // u3600003 signed up but never confirmed a sign-in.
    assert.equal(d.website.logged_in, 2);
    assert.equal(d.website.active, 2);
    assert.equal(d.website.answers, 23);
    assert.deepEqual(d.website.at_least, { 7: 1, 14: 1, 17: 1, 21: 1 });
    assert.equal(d.website.reached_17_in_2_visits_or_fewer, 1);
    assert.deepEqual(d.website.by_day[0], [1, 2, 1]);
    assert.equal(Number(d.website.accuracy).toFixed(4), (16 / 23).toFixed(4));

    // First pre-survey and last post-survey per UID; the non-HKU response is dropped.
    assert.equal(d.survey.pre, 1);
    assert.equal(d.survey.post, 1);
    assert.equal(d.survey.paired, 1);
    const total = d.survey.constructs.find(c => c.key === 'total');
    assert.equal(Number(total.pre), 2.3);
    assert.equal(Number(total.post), 4);
    assert.equal(d.survey.gap_hours.under_1h, 1);
    assert.deepEqual(d.survey.satisfaction, [[1, 0], [2, 0], [3, 0], [4, 0], [5, 1]]);
    assert.deepEqual(d.survey.products.map(([name]) => name).sort(), ['Funds', 'Stocks']);

    assert.equal(d.booth.games, 2);
    assert.equal(d.booth.players, 1);
    assert.equal(d.booth.both_sessions, 1);
    assert.equal(d.reach.booth_with_pre, 1);
    // UID 3036000011 and account u3600001 are the same student.
    assert.equal(d.reach.unique_students, 3);
    // Open-text answers are never returned.
    assert.equal('feedback' in d.survey, false);
    assert.equal(d.reach.booth_with_account, 1);
    // Hand-maintained facts (build and test counts) come from the database, not the page.
    assert.equal(Number(d.facts.ci_runs.value), 100);
    assert.equal(d.facts.tests.label, 'Automated tests');

    const text = JSON.stringify(d);
    for (const secret of ['3036000011', '3036999990', '3600001', 'connect.hku.hk', '11111111-1111', 'staff.tester', 'very useful']) {
      assert.equal(text.includes(secret), false, `dashboard output must not contain ${secret}`);
    }
  } finally {
    await db.close();
  }
});

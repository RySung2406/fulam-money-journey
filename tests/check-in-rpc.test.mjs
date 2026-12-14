import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../supabase/migrations');

function loadMigrations() {
  return readdirSync(migrationsDir)
    .filter(name => name.endsWith('.sql'))
    .sort()
    .map(name => readFileSync(path.join(migrationsDir, name), 'utf8'));
}

// Walk migrations in filename order and keep the check-in RPCs that would
// still exist after the full chain. A two-argument overload can insert a row
// with no answer, so it must not survive a later migration.
function checkInRpcState(sqlFiles) {
  const token = /create(?:\s+or\s+replace)?\s+function\s+(public|private)\.submit_check_in\(\s*p_day_number\s+integer\s*,\s*p_student_confirmed\s+boolean(\s*,\s*p_choice\s+text)?\s*\)|drop\s+function\s+(?:if\s+exists\s+)?(public|private)\.submit_check_in\(\s*integer\s*,\s*boolean(\s*,\s*text)?\s*\)|alter\s+table\s+public\.check_ins\s+alter\s+column\s+choice\s+(set|drop)\s+not\s+null/gi;
  const present = new Map();
  let choiceNotNull = false;
  const sql = sqlFiles.join('\n');
  for (const match of sql.matchAll(token)) {
    if (match[1]) {
      const signature = `${match[1]}(${match[2] ? 'integer, boolean, text' : 'integer, boolean'})`;
      const start = sql.indexOf('as $$', match.index);
      const end = sql.indexOf('$$', start + 4);
      present.set(signature, sql.slice(start, end));
    } else if (match[3]) {
      present.delete(`${match[3]}(${match[4] ? 'integer, boolean, text' : 'integer, boolean'})`);
    } else {
      choiceNotNull = match[5].toLowerCase() === 'set';
    }
  }
  return { present, choiceNotNull };
}

test('check-in cannot be recorded by the old RPC that omits the answer', () => {
  const { present, choiceNotNull } = checkInRpcState(loadMigrations());
  assert.equal(present.has('public(integer, boolean)'), false);
  assert.equal(present.has('private(integer, boolean)'), false);
  assert.equal(choiceNotNull, true);

  const publicBody = present.get('public(integer, boolean, text)');
  assert.match(publicBody, /private\.submit_check_in\(p_day_number, p_student_confirmed, p_choice\)/);

  const privateBody = present.get('private(integer, boolean, text)');
  assert.match(privateBody, /p_choice is null or p_choice not in \('A', 'B', 'C'\)/);
  assert.match(privateBody, /check_in_choice_invalid/);
  assert.match(privateBody, /insert into public\.check_ins\(user_id, day_number, checked_in_at, student_confirmed, choice\)/);
});

test('a member can submit all 21 days, reveal answered questions, and retry without changing their choice', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-30T01:00:00+08:00') });
  const db = await PGlite.create();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role supabase_auth_admin;
      create schema auth;
      create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, is_anonymous boolean);
      create function auth.uid() returns uuid language sql stable as $$
        select current_setting('request.jwt.claim.sub', true)::uuid;
      $$;
      create function auth.jwt() returns jsonb language sql stable as $$
        select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
      $$;
      grant usage on schema auth to authenticated;
    `);
    for (const name of ['001_school_auth.sql', '003_hku_member_email_domains.sql']) {
      await db.exec(readFileSync(path.join(migrationsDir, '..', name), 'utf8'));
    }
    for (const sql of loadMigrations()) await db.exec(sql);
    await db.exec(`
      insert into auth.users values ('11111111-1111-4111-8111-111111111111', 'qa@connect.hku.hk', now(), false);
      insert into private.check_in_answers
        select day_number, 'A', 'sample', '範例', 'sample', '來源', 'source', 'https://example.com', '重點', 'takeaway'
        from generate_series(1, 21) as days(day_number);
      set role authenticated;
      set request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
    `);
    const { rows: schedule } = await db.query('select * from public.get_check_in_schedule()');
    const days = Array.from({ length: 21 }, (_, index) => index + 1);
    assert.deepEqual(schedule, days.map(day_number => ({ day_number, is_open: true })));
    const reveals = () => db.query('select day_number from public.get_check_in_reveals() order by day_number');
    assert.deepEqual((await reveals()).rows, []);
    const submit = (day, choice) => db.query('select * from public.submit_check_in($1, true, $2)', [day, choice]);
    await assert.rejects(submit(22, 'A'), { message: 'check_in_day_invalid' });
    for (const day of days) {
      const { rows: [saved] } = await submit(day, 'B');
      assert.equal(saved.day_number, day);
      assert.equal(saved.choice, 'B');
      assert.deepEqual((await submit(day, 'C')).rows, [saved]);
      assert.deepEqual((await reveals()).rows, days.slice(0, day).map(day_number => ({ day_number })));
    }
    assert.equal((await db.query('select count(*)::int as total from public.check_ins')).rows[0].total, 21);
  } finally {
    await db.close();
  }
});

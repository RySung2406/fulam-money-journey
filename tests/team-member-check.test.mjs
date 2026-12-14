import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.join(root, 'supabase/migrations');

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
const check = async (db) => (await db.query('select public.am_i_team_member() as ok')).rows[0].ok;

test('am_i_team_member answers true or false for the caller only', async () => {
  const db = await database();
  try {
    await db.exec("insert into dashboard_private.team_members values ('u3600002@connect.hku.hk');");
    await db.exec(as('U3600002@connect.hku.hk'));
    assert.equal(await check(db), true);
    await db.exec('reset role;');
    await db.exec(as('u3600001@connect.hku.hk'));
    assert.equal(await check(db), false);
    await db.exec('reset role;');
    await db.exec(as(''));
    assert.equal(await check(db), false);
    await db.exec('reset role;');
    await assert.rejects(db.exec('set role anon; select public.am_i_team_member()'), /permission denied/);
    await db.exec('reset role;');
  } finally {
    await db.close();
  }
});

test('account page shows the dashboard link only after the team check passes', () => {
  const html = readFileSync(path.join(root, 'site/account/index.html'), 'utf8');
  const js = readFileSync(path.join(root, 'site/app.js'), 'utf8');
  assert.match(html, /<a id="team-dashboard-link"[^>]*href="\.\.\/team\/"[^>]*hidden/);
  assert.match(js, /rpc\('am_i_team_member'\)/);
  assert.match(js, /\$\('team-dashboard-link'\)\.hidden = true/);
});

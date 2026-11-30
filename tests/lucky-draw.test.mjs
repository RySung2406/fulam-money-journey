import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';

const source = fs.readFileSync(new URL('../site/lucky-draw.js', import.meta.url), 'utf8');
function memory() {
  const data = new Map();
  return {getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: k => data.delete(k)};
}
function load() {
  const env = {crypto: webcrypto};
  vm.runInNewContext(source, env);
  return env.FuLamLuckyDraw;
}

test('Default box holds one grand prize, nine prizes and twenty Christmas wishes', () => {
  const api = load();
  const state = api.create(api.defaults);
  assert.deepEqual({...state.remaining}, {grand: 1, small: 9, blessing: 20});
  assert.equal(api.left(state), 30);
});

test('Drawing empties the box exactly, without replacement', () => {
  const api = load();
  let state = api.create({grand: 1, small: 4, blessing: 5});
  const seen = {grand: 0, small: 0, blessing: 0};
  for (let i = 0; i < 10; i++) {
    const out = api.draw(state, api.secureRandom);
    seen[out.kind]++;
    state = out.state;
    assert(api.valid(state));
  }
  assert.deepEqual(seen, {grand: 1, small: 4, blessing: 5});
  assert.equal(api.draw(state, api.secureRandom), null);
});

test('Each ticket left is equally likely, including the edges of the random range', () => {
  const api = load();
  const state = api.create({grand: 1, small: 2, blessing: 1});
  assert.equal(api.draw(state, () => 0).kind, 'grand');
  assert.equal(api.draw(state, () => 0.25).kind, 'small');
  assert.equal(api.draw(state, () => 0.74).kind, 'small');
  assert.equal(api.draw(state, () => 0.9999999).kind, 'blessing');
  assert.equal(api.draw(state, () => 1).kind, 'blessing');
  const gone = api.create({grand: 0, small: 1, blessing: 0});
  assert.equal(api.draw(gone, () => 0).kind, 'small');
});

test('Undo returns the last ticket to the box', () => {
  const api = load();
  const start = api.create({grand: 1, small: 0, blessing: 0});
  const out = api.draw(start, () => 0);
  assert.equal(out.state.remaining.grand, 0);
  const back = api.undo(out.state);
  assert.equal(back.remaining.grand, 1);
  assert.equal(back.history.length, 0);
  assert.equal(api.undo(back), back);
});

test('Settings reject bad counts and an empty box; names are trimmed', () => {
  const api = load();
  for (const bad of [{grand: -1}, {small: 1.5}, {blessing: 501}, {small: 'x'}, {grand: 0, small: 0, blessing: 0}]) {
    assert.throws(() => api.create(bad));
  }
  const c = api.config({grand: '2', small: '3', blessing: '0', grandName: '  AirPods   Pro ', smallName: ''});
  assert.equal(c.grand, 2);
  assert.equal(c.grandName, 'AirPods Pro');
  assert.equal(c.smallName, api.defaults.smallName);
});

test('Saved box survives reloads, and tampered data falls back to a fresh box', () => {
  const api = load();
  const storage = memory();
  let state = api.create({grand: 1, small: 2, blessing: 3});
  state = api.draw(state, () => 0.5).state;
  api.save(storage, state);
  assert.deepEqual(api.load(storage), state);
  storage.setItem(api.storeKey, JSON.stringify({...state, remaining: {...state.remaining, grand: 5}}));
  assert.equal(api.left(api.load(storage)), 30);
  storage.setItem(api.storeKey, '{oops');
  assert.equal(api.left(api.load(storage)), 30);
});

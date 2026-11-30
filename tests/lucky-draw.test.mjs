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
const count = (slots, kind) => slots.filter(k => k === kind).length;

test('Default wheel has 3 grand-prize slots and 17 prize slots, with the grand slots spread apart', () => {
  const api = load();
  const state = api.create(api.defaults);
  const slots = api.layout(state.config);
  assert.equal(slots.length, 20);
  assert.equal(count(slots, 'grand'), 3);
  assert.equal(count(slots, 'small'), 17);
  for (let i = 0; i < slots.length; i++) {
    if (slots[i] === 'grand') assert.notEqual(slots[(i + 1) % slots.length], 'grand');
  }
});

test('Custom slot counts lay out exactly, including Christmas wishes', () => {
  const api = load();
  for (const [g, s, b] of [[1, 5, 4], [2, 10, 0], [0, 3, 3], [5, 0, 7], [3, 17, 16]]) {
    const slots = api.layout(api.config({grandSlots: g, smallSlots: s, blessingSlots: b}));
    assert.deepEqual([count(slots, 'grand'), count(slots, 'small'), count(slots, 'blessing')], [g, s, b]);
  }
});

test('Spins land on any open slot with equal chance, and grand slots close when stock runs out', () => {
  const api = load();
  let state = api.create({grandSlots: 3, smallSlots: 17, grandStock: 1, smallStock: ''});
  const grandSlots = api.layout(state.config).map((k, i) => k === 'grand' ? i : -1).filter(i => i >= 0);
  const out = api.spin(state, () => 0);
  assert.equal(out.slot, 0);
  assert.equal(out.kind, 'grand');
  state = out.state;
  assert.equal(api.left(state, 'grand'), 0);
  assert.equal(api.openSlots(state).length, 17);
  for (let i = 0; i < 200; i++) {
    const next = api.spin(state, api.secureRandom);
    assert.equal(next.kind, 'small');
    assert(!grandSlots.includes(next.slot));
    state = next.state;
  }
  assert.equal(api.left(state, 'small'), null);
  assert(api.valid(state));
});

test('Random values at the edges stay on the wheel', () => {
  const api = load();
  const state = api.create({grandSlots: 1, smallSlots: 3});
  assert.equal(api.spin(state, () => 0.9999999).slot, 3);
  assert.equal(api.spin(state, () => 1).slot, 3);
  assert.equal(api.spin(state, () => NaN).slot, 0);
});

test('The wheel stops when every limited prize is gone, unless there are wishes slots', () => {
  const api = load();
  let state = api.create({grandSlots: 1, smallSlots: 1, grandStock: 1, smallStock: 1});
  state = api.spin(state, () => 0).state;
  state = api.spin(state, () => 0).state;
  assert.equal(api.spin(state, () => 0), null);
  let wishes = api.create({grandSlots: 1, smallSlots: 0, blessingSlots: 2, grandStock: 0});
  assert.equal(api.spin(wishes, () => 0).kind, 'blessing');
});

test('Undo puts the last prize back in stock', () => {
  const api = load();
  const start = api.create({grandSlots: 1, smallSlots: 1, grandStock: 1});
  const out = api.spin(start, () => 0);
  assert.equal(api.available(out.state, 'grand'), false);
  const back = api.undo(out.state);
  assert.equal(api.left(back, 'grand'), 1);
  assert.equal(back.history.length, 0);
  assert.equal(api.undo(back), back);
});

test('Settings reject bad numbers and wheel sizes; names are trimmed', () => {
  const api = load();
  for (const bad of [{grandSlots: -1}, {smallSlots: 1.5}, {grandStock: 501}, {smallStock: 'x'}, {grandSlots: 1, smallSlots: 0}, {grandSlots: 20, smallSlots: 17}]) {
    assert.throws(() => api.create(bad));
  }
  const c = api.config({grandSlots: '2', smallSlots: '8', grandStock: ' 3 ', smallStock: '', grandName: '  AirPods   Pro ', smallName: ''});
  assert.equal(c.grandSlots, 2);
  assert.equal(c.grandStock, 3);
  assert.equal(c.smallStock, null);
  assert.equal(c.grandName, 'AirPods Pro');
  assert.equal(c.smallName, api.defaults.smallName);
});

test('Saved wheel survives reloads, and tampered data falls back to a fresh wheel', () => {
  const api = load();
  const storage = memory();
  let state = api.create({grandSlots: 2, smallSlots: 6, grandStock: 2});
  state = api.spin(state, () => 0.5).state;
  api.save(storage, state);
  assert.deepEqual(api.load(storage), state);
  storage.setItem(api.storeKey, JSON.stringify({...state, given: {grand: 9, small: 0}}));
  assert.equal(api.layout(api.load(storage).config).length, 20);
  storage.setItem(api.storeKey, '{oops');
  assert.equal(api.load(storage).history.length, 0);
});

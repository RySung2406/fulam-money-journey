import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(root, 'site/season.js'), 'utf8');

// Run season.js against a fixed clock and return the <html> attributes it sets.
function run(iso, { search = '', stored = {} } = {}) {
  const attrs = new Map();
  const store = new Map(Object.entries(stored));
  const RealDate = Date;
  class FixedDate extends RealDate { constructor(...a) { super(...(a.length ? a : [iso])); } }
  const context = vm.createContext({
    Date: FixedDate, Intl, URLSearchParams,
    location: { search },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    document: {
      documentElement: { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k) },
      addEventListener() {}
    }
  });
  vm.runInContext(source, context);
  return { season: attrs.get('data-season') ?? null, available: attrs.has('data-season-available') };
}

test('Christmas decorations follow Hong Kong December', () => {
  assert.deepEqual(run('2026-12-01T00:30:00+08:00'), { season: 'christmas', available: true });
  assert.deepEqual(run('2026-12-31T23:30:00+08:00'), { season: 'christmas', available: true });
  // 30 Nov 17:00 UTC is already 1 Dec in Hong Kong; 31 Dec 16:30 UTC is already January.
  assert.equal(run('2026-11-30T17:00:00Z').season, 'christmas');
  assert.deepEqual(run('2026-12-31T16:30:00Z'), { season: null, available: false });
  assert.deepEqual(run('2026-11-15T12:00:00+08:00'), { season: null, available: false });
});

test('Christmas decorations can be switched off and previewed', () => {
  assert.equal(run('2026-12-15T12:00:00+08:00', { search: '?theme=default' }).season, null);
  assert.equal(run('2026-12-15T12:00:00+08:00', { stored: { 'fulam-christmas-2026': 'off' } }).season, null);
  // Last year's "off" does not carry into this December.
  assert.equal(run('2027-12-15T12:00:00+08:00', { stored: { 'fulam-christmas-2026': 'off' } }).season, 'christmas');
  assert.equal(run('2026-07-01T12:00:00+08:00', { search: '?theme=christmas' }).season, 'christmas');
});

test('public pages load the seasonal files in <head> and keep them CSP-safe', () => {
  for (const page of ['index.html', 'account/index.html', 'hub/index.html', 'questionnaire/index.html']) {
    const html = readFileSync(path.join(root, 'site', page), 'utf8');
    const head = html.slice(0, html.indexOf('</head>'));
    assert.match(head, /<link rel="stylesheet" href="(\.\/|\.\.\/)season\.css\?v=\d+">/, page);
    assert.match(head, /<script src="(\.\/|\.\.\/)season\.js\?v=\d+"><\/script>/, page);
    assert.match(html, /data-season-toggle="off">關閉聖誕裝飾<\/button>/, page);
  }
  assert.doesNotMatch(source, /innerHTML|style=|\.style\./);
  const css = readFileSync(path.join(root, 'site/season.css'), 'utf8');
  // Every decoration is behind the December attribute; nothing shows by default.
  for (const rule of css.split('}').map((r) => r.trim()).filter((r) => r && !r.startsWith('/*') && !r.startsWith(':root'))) {
    const selector = rule.slice(rule.lastIndexOf('*/') + 1, rule.indexOf('{')).trim();
    if (/display:\s*none/.test(rule) || selector.startsWith('.season-greeting::before')) continue;
    assert.match(selector, /html\[data-season/, `ungated rule: ${selector}`);
  }
});

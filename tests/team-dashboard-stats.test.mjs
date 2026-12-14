import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { wilcoxonSignedRank, median, binChanges, foldSmall, normalCdf } from '../site/team/dashboard-stats.js';

test('normal CDF matches known values', () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(normalCdf(1.96) - 0.975) < 1e-4);
  assert.ok(Math.abs(normalCdf(-1.96) - 0.025) < 1e-4);
});

test('Wilcoxon signed-rank matches scipy (zero_method=wilcox, correction=True)', () => {
  // scipy.stats.wilcoxon([-0.1, 0.1, 0.2, 0.4, 0.5, 1.4], method="approx", correction=True) -> W=1.5, p=0.07394
  const small = wilcoxonSignedRank([-0.1, 0.1, 0.2, 0.4, 0.5, 1.4]);
  assert.equal(small.n, 6);
  assert.equal(small.wMinus, 1.5);
  assert.ok(Math.abs(small.p - 0.07394) < 1e-4);
  // Zeros are dropped and ties share ranks.
  const ties = wilcoxonSignedRank([0, 0, 1, 1, -1, 2, 2, 2, 3]);
  assert.equal(ties.zeros, 2);
  assert.equal(ties.n, 7);
  assert.equal(ties.wPlus + ties.wMinus, 28);
  assert.equal(wilcoxonSignedRank([0, 0]).p, 1);
});

test('median, bins and folding', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
  const bins = binChanges([-0.8, -0.1, 0, 0.1, 0.5, 1.0, 2.0, 0.30000000000000004]);
  assert.deepEqual(bins.map((b) => b[1]), [1, 1, 1, 2, 1, 1, 1]);
  assert.deepEqual(foldSmall([['a', 9], ['b', 2], ['c', 1]], 5), [['a', 9], ['Other', 3]]);
});

test('team page is private, loads only local scripts and holds no data', () => {
  const html = readFileSync(new URL('../site/team/index.html', import.meta.url), 'utf8');
  assert.match(html, /name="robots" content="noindex, nofollow"/);
  assert.match(html, /script-src 'self';/);
  assert.doesNotMatch(html, /dashboard-snapshot/);
  const js = readFileSync(new URL('../site/team/dashboard.js', import.meta.url), 'utf8');
  assert.match(js, /rpc\('team_dashboard'\)/);
  assert.doesNotMatch(js, /service_role|\b30\d{8}\b|@connect\.hku\.hk/);
});

test('team page fonts are self-hosted and every font file exists', () => {
  const html = readFileSync(new URL('../site/team/index.html', import.meta.url), 'utf8');
  assert.match(html, /href="fonts\.css/);
  assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic/);
  const fontsCss = readFileSync(new URL('../site/team/fonts.css', import.meta.url), 'utf8');
  const urls = [...fontsCss.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(urls.length > 100, 'Inter and the Noto Sans TC chunks are listed');
  for (const url of urls) assert.ok(existsSync(new URL(`../site/team/${url}`, import.meta.url)), `missing ${url}`);
  assert.match(fontsCss, /font-family: 'Inter'/);
  assert.match(fontsCss, /font-family: 'Noto Sans TC'/);
});

test('Christmas theme is on in December (HKT) and can be switched either way', () => {
  const js = readFileSync(new URL('../site/team/dashboard.js', import.meta.url), 'utf8');
  assert.match(js, /themeChoice === 'christmas'/);
  assert.match(js, /themeChoice !== 'default' && todayHK\(\)\.slice\(5, 7\) === '12'/);
  assert.match(js, /timeZone: 'Asia\/Hong_Kong'/);
});

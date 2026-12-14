// Pure statistics helpers for the team dashboard. No DOM, so tests can import them.

// Standard normal CDF (Abramowitz & Stegun 7.1.26 erf approximation, |error| < 1.5e-7).
export function normalCdf(z) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

// Wilcoxon signed-rank test on paired differences (post - pre).
// Zero differences are dropped (Wilcoxon's method); tied |d| get average ranks;
// the variance carries the tie correction; p is two-sided from the normal approximation
// with a continuity correction. r = |z| / sqrt(n) is the usual effect size.
export function wilcoxonSignedRank(diffs) {
  const nonZero = diffs.map((d) => Math.round(d * 1e4) / 1e4).filter((d) => d !== 0);
  const n = nonZero.length;
  if (n === 0) return { n: 0, zeros: diffs.length, wPlus: 0, wMinus: 0, z: 0, p: 1, r: 0 };
  const sorted = nonZero.map((d) => ({ d, a: Math.abs(d) })).sort((x, y) => x.a - y.a);
  let tieTerm = 0;
  for (let i = 0; i < n;) {
    let j = i;
    while (j + 1 < n && sorted[j + 1].a === sorted[i].a) j += 1;
    const rank = (i + j + 2) / 2;
    for (let k = i; k <= j; k += 1) sorted[k].rank = rank;
    const t = j - i + 1;
    tieTerm += t ** 3 - t;
    i = j + 1;
  }
  const wPlus = sorted.filter((x) => x.d > 0).reduce((s, x) => s + x.rank, 0);
  const wMinus = n * (n + 1) / 2 - wPlus;
  const mean = n * (n + 1) / 4;
  const variance = n * (n + 1) * (2 * n + 1) / 24 - tieTerm / 48;
  const diff = wPlus - mean;
  const z = variance > 0 ? (diff - Math.sign(diff) * 0.5) / Math.sqrt(variance) : 0;
  const p = Math.min(1, 2 * (1 - normalCdf(Math.abs(z))));
  return { n, zeros: diffs.length - n, wPlus, wMinus, z, p, r: Math.abs(z) / Math.sqrt(n) };
}

export function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Bin paired changes for a histogram. Bins are [label, count, sign].
export function binChanges(diffs) {
  const bins = [
    ['≤ −0.5', (d) => d <= -0.5, -1],
    ['−0.4 to −0.1', (d) => d < 0 && d > -0.5, -1],
    ['0', (d) => d === 0, 0],
    ['+0.1 to +0.4', (d) => d > 0 && d < 0.5, 1],
    ['+0.5 to +0.9', (d) => d >= 0.5 && d < 1, 1],
    ['+1.0 to +1.9', (d) => d >= 1 && d < 2, 1],
    ['≥ +2.0', (d) => d >= 2, 1]
  ];
  const rounded = diffs.map((d) => Math.round(d * 1e4) / 1e4);
  return bins.map(([label, test, sign]) => [label, rounded.filter(test).length, sign]);
}

// Keep the largest categories and fold the rest into "Other", so no chart needs a 9th colour or row.
export function foldSmall(pairs, minCount, keep = 8) {
  const sorted = [...pairs].sort((a, b) => b[1] - a[1]);
  const main = sorted.filter(([, n], i) => n >= minCount && i < keep);
  const rest = sorted.filter((p) => !main.includes(p)).reduce((s, [, n]) => s + n, 0);
  return rest ? [...main, ['Other', rest]] : main;
}

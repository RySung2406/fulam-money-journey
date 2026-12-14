// Team dashboard entry point (bundled by esbuild into dashboard.bundle.js).
// Data flow: signed-in session -> RPC public.team_dashboard() -> aggregates only -> charts.
// A JSON snapshot in <script id="dashboard-snapshot" type="application/json"> takes the
// place of the RPC for offline previews; the page never holds row-level personal data.
import { createClient } from '@supabase/supabase-js';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, PieChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, MarkLineComponent, AriaComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { persistentAuthOptions } from '../auth-session.js';
import { wilcoxonSignedRank, median, binChanges, foldSmall } from './dashboard-stats.js';

echarts.use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, MarkLineComponent, AriaComponent, SVGRenderer]);

// Public build facts from GitHub (the repository is public). Update when you refresh the report.
const BUILD = { asOf: '2026-12-14', ciRuns: 100, ciSuccess: 96, ciFailure: 3, ciCancelled: 1, mergedPrs: 77, testFiles: 20, tests: 189, window: '1 Nov – 12 Dec 2026' };
const BOOTH_DAYS = new Set(['2026-11-20', '2026-11-30']);
const REPORT_DUE = '2026-12-15';

const app = document.getElementById('app');
const charts = [];

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (part, whole, digits = 0) => (whole ? (100 * part / whole).toFixed(digits) : '0') + '%';
const fmt = (n, digits = 2) => Number(n).toFixed(digits);
const signed = (n, digits = 2) => (n >= 0 ? '+' : '−') + Math.abs(n).toFixed(digits);
const shortDate = (iso) => new Date(iso + 'T00:00:00+08:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Hong_Kong' });
const todayHK = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Hong_Kong' });

// Seasonal theme: Christmas through December (HK time). ?theme=christmas forces it on, ?theme=default off.
const themeParam = new URLSearchParams(location.search).get('theme');
if (themeParam === 'christmas' || (themeParam !== 'default' && todayHK().slice(5, 7) === '12')) document.documentElement.dataset.theme = 'christmas';

// Decorative SVGs (aria-hidden). The tree is a stacked bar chart with a star on top.
const TREE_ROWS = [22, 38, 54, 70, 86, 102, 118];
const TREE_BALLS = [[1, 70, 'b'], [2, 86, 'g'], [3, 54, 'c'], [3, 98, 'b'], [4, 62, 'g'], [4, 104, 'b'], [5, 40, 'b'], [5, 84, 'c'], [6, 28, 'g'], [6, 66, 'b'], [6, 118, 'g']];
const XMAS_COLORS = { b: '#d4505c', g: '#e2c37a', c: '#f3ede0' };
const XMAS_TREE = `<svg class="tree" viewBox="0 0 150 160" aria-hidden="true">
  <polygon points="75,4 78,13 87,13 80,18 83,27 75,21 67,27 70,18 63,13 72,13" fill="#e2c37a"/>
  ${TREE_ROWS.map((w, i) => `<rect x="${75 - w / 2}" y="${30 + 16 * i}" width="${w}" height="12" rx="4" fill="${i % 2 ? '#3a7d58' : '#2f6b4a'}"/>`).join('')}
  ${TREE_BALLS.map(([row, x, c]) => `<circle cx="${x}" cy="${36 + 16 * row}" r="3.2" fill="${XMAS_COLORS[c]}"/>`).join('')}
  <rect x="68" y="142" width="14" height="18" rx="2" fill="#8a6a2a"/>
</svg>`;
const XMAS_BAUBLES = `<svg class="baubles" viewBox="0 0 170 96" aria-hidden="true">
  ${[[20, 34, 11, 'b'], [62, 58, 13, 'g'], [104, 26, 9, 'c'], [146, 46, 12, 'b']].map(([x, len, r, c]) => `
  <line x1="${x}" y1="0" x2="${x}" y2="${len}" stroke="#c79032" stroke-opacity=".55" stroke-width="1"/>
  <rect x="${x - 3}" y="${len}" width="6" height="5" rx="1" fill="#c79032"/>
  <circle cx="${x}" cy="${len + 5 + r}" r="${r}" fill="${XMAS_COLORS[c]}"/>
  <ellipse cx="${x - r / 3}" cy="${len + 5 + r * 0.6}" rx="${r / 4}" ry="${r / 6}" fill="#fff" fill-opacity=".35"/>`).join('')}
</svg>`;
const XMAS_HOLLY = `<svg class="holly" viewBox="0 0 40 30" aria-hidden="true">
  <ellipse cx="12" cy="18" rx="11" ry="5" transform="rotate(-25 12 18)" fill="#3a7d58"/>
  <ellipse cx="28" cy="18" rx="11" ry="5" transform="rotate(25 28 18)" fill="#2f6b4a"/>
  <circle cx="20" cy="12" r="3.4" fill="#d4505c"/><circle cx="15.5" cy="9" r="3" fill="#d4505c"/><circle cx="24" cy="8.5" r="2.8" fill="#b8404c"/>
</svg>`;
const XMAS_DRIFT = `<svg class="xmas xmas-drift" viewBox="0 0 1200 46" preserveAspectRatio="none" aria-hidden="true">
  <path d="M0 46V30C150 12 300 34 450 22S750 6 900 24S1100 14 1200 26V46Z" fill="#f3ede0" fill-opacity=".06"/>
  <path d="M0 46V38C200 26 380 44 600 34S1000 28 1200 36V46Z" fill="#f3ede0" fill-opacity=".09"/>
</svg>`;

function css(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function palette() {
  return {
    ink: css('--ink'), muted: css('--muted'), faint: css('--faint'), grid: css('--grid'), line: css('--line'),
    surface: css('--surface'), panel: css('--panel'), s1: css('--series-1'), s2: css('--series-2'), s3: css('--series-3'),
    neutral: css('--neutral'), accent: css('--accent'),
    hero: { ink: css('--hero-ink'), muted: css('--hero-muted'), faint: css('--hero-muted'), grid: css('--hero-grid'), line: css('--hero-grid'), surface: css('--hero'), s1: css('--hero-s1'), s2: css('--hero-s2') }
  };
}

// ---------- Chart option builders (one axis each, thin marks, recessive grid) ----------
function base(p, extra = {}) {
  return {
    animationDuration: 500,
    aria: { enabled: true },
    textStyle: { fontFamily: getComputedStyle(document.body).fontFamily, color: p.muted },
    grid: { left: 8, right: 16, top: 24, bottom: 8, containLabel: true },
    tooltip: {
      trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: p.grid, opacity: 0.6 } },
      backgroundColor: p.surface, borderColor: p.line, textStyle: { color: p.ink, fontSize: 12 },
      extraCssText: 'border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.12);'
    },
    ...extra
  };
}
const catAxis = (p, data, extra = {}) => ({
  type: 'category', data, axisTick: { show: false }, axisLine: { lineStyle: { color: p.line } },
  axisLabel: { color: p.muted, fontSize: 11 }, ...extra
});
const valAxis = (p, extra = {}) => ({
  type: 'value', splitLine: { lineStyle: { color: p.grid } }, axisLabel: { color: p.faint, fontSize: 11 }, ...extra
});
const bar = (p, name, data, color, extra = {}) => ({
  type: 'bar', name, data, barMaxWidth: 26, barGap: '12%',
  itemStyle: { color, borderRadius: extra.horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0], borderColor: p.surface, borderWidth: 1 },
  label: { show: !!extra.labels, position: extra.horizontal ? 'right' : 'top', color: p.ink, fontSize: 11, formatter: extra.formatter },
  emphasis: { focus: 'none', itemStyle: { opacity: 0.85 } },
  ...(extra.series || {})
});

// Context bars: neutral fill with diagonal stripes, so the solid highlight reads first.
const striped = (p, radius = [4, 4, 0, 0]) => ({ color: p.neutral, borderRadius: radius, decal: { symbol: 'rect', symbolSize: 1, dashArrayX: [1, 0], dashArrayY: [2, 5], rotation: -Math.PI / 4, color: 'rgba(255,255,255,0.07)' } });

function hbar(p, rows, color, { name = 'Count', formatter } = {}) {
  const r = [...rows].reverse();
  return base(p, {
    grid: { left: 8, right: 36, top: 4, bottom: 4, containLabel: true },
    xAxis: valAxis(p, { show: false }),
    yAxis: catAxis(p, r.map((x) => x[0]), { axisLine: { show: false }, axisLabel: { color: p.ink, fontSize: 11.5 } }),
    series: [bar(p, name, r.map((x) => x[1]), color, { horizontal: true, labels: true, formatter })]
  });
}

function chartOptions(d, p) {
  const w = d.website; const s = d.survey; const b = d.booth;
  const threshold = d.targets?.checkin_days?.value ?? 17;
  const h = { ...p, ...p.hero };
  const bins = binChanges(s.total_diffs);
  return {
    touchpoints: base(p, {
      xAxis: catAxis(p, Object.keys(d.reach.in_channels).map((k) => `${k} channel${k === '1' ? '' : 's'}`)),
      yAxis: valAxis(p),
      series: [bar(p, 'Students', Object.values(d.reach.in_channels), p.s1, { labels: true })]
    }),
    boothFollow: hbar(p, [
      ['Booth players', b.players], ['… made a web account', d.reach.booth_with_account],
      ['… did the pre-survey', d.reach.booth_with_pre], ['… did the post-survey', d.reach.booth_with_post]
    ], p.s1, { name: 'Students' }),
    byDay: base(p, {
      xAxis: catAxis(p, w.by_day.map((x) => `D${x[0]}`), { axisLabel: { color: p.muted, fontSize: 10, interval: 1 } }),
      yAxis: valAxis(p),
      series: [bar(p, 'People who answered', w.by_day.map((x) => ({
        value: x[1], itemStyle: x[0] <= threshold ? { color: p.s1, borderRadius: [4, 4, 0, 0] } : striped(p)
      })), p.s1, { series: { markLine: {
        symbol: 'none', silent: true, lineStyle: { color: p.ink, type: 'dashed', width: 1 },
        label: { show: false },
        data: [{ xAxis: `D${threshold}` }]
      } } })]
    }),
    accuracy: base(p, {
      tooltip: { ...base(p).tooltip, axisPointer: { type: 'line', lineStyle: { color: p.faint } }, valueFormatter: (v) => pct(v, 1) },
      xAxis: catAxis(p, w.by_day.map((x) => `D${x[0]}`), { boundaryGap: false, axisLabel: { color: p.muted, fontSize: 10, interval: 3 } }),
      yAxis: valAxis(p, { min: 0.5, max: 1, axisLabel: { color: p.faint, fontSize: 11, formatter: (v) => `${Math.round(v * 100)}%` } }),
      series: [{ type: 'line', name: 'Accuracy', data: w.by_day.map((x) => x[2]), smooth: 0.35, areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: p.s1 + '55' }, { offset: 1, color: p.s1 + '00' }]) }, symbolSize: 8, symbol: 'circle',
        lineStyle: { width: 2, color: p.s1 }, itemStyle: { color: p.s1, borderColor: p.surface, borderWidth: 2 },
        markLine: { symbol: 'none', silent: true, lineStyle: { color: p.faint, type: 'dashed' },
          label: { show: false }, data: [{ yAxis: w.accuracy }] } }]
    }),
    byDate: base(h, {
      xAxis: catAxis(h, w.by_date.map((x) => shortDate(x[0])), { axisLabel: { color: h.muted, fontSize: 10, interval: 'auto', hideOverlap: true } }),
      yAxis: valAxis(h),
      tooltip: { ...base(h).tooltip, formatter: (items) => {
        const i = items[0].dataIndex; const [date, answers, people] = w.by_date[i];
        return `<b>${shortDate(date)}</b>${BOOTH_DAYS.has(date) ? ' · booth day' : ''}<br>${answers} answers from ${people} people`;
      } },
      series: [bar(h, 'Answers', w.by_date.map(([date, n]) => ({ value: n, itemStyle: BOOTH_DAYS.has(date) ? { color: h.s1, borderRadius: [4, 4, 0, 0] } : striped(h) })), h.s1,
        { labels: true, formatter: (x) => (BOOTH_DAYS.has(w.by_date[x.dataIndex][0]) ? x.value : '') })]
    }),
    visits: base(p, {
      xAxis: catAxis(p, w.visit_dates_histogram.map((x) => String(x[0])), { name: 'distinct dates', nameLocation: 'middle', nameGap: 26, nameTextStyle: { color: p.faint, fontSize: 11 } }),
      yAxis: valAxis(p),
      series: [bar(p, 'Accounts', w.visit_dates_histogram.map((x) => x[1]), p.s1, { labels: true })]
    }),
    sessions: base(p, {
      xAxis: catAxis(p, b.sessions.map((x) => shortDate(x[0]))),
      yAxis: valAxis(p),
      series: [bar(p, 'Games played', b.sessions.map((x) => x[1]), p.s1, { labels: true }), bar(p, 'Players', b.sessions.map((x) => x[2]), p.s2, { labels: true })]
    }),
    games: base(p, {
      xAxis: catAxis(p, b.by_game.map((x) => x[0])),
      yAxis: valAxis(p),
      series: [bar(p, 'Games played', b.by_game.map((x) => x[1]), p.s1, { labels: true }), bar(p, 'Players', b.by_game.map((x) => x[2]), p.s2, { labels: true })]
    }),
    constructs: base(p, {
      grid: { left: 8, right: 36, top: 8, bottom: 4, containLabel: true },
      tooltip: { ...base(p).tooltip, valueFormatter: (v) => fmt(v) },
      xAxis: valAxis(p, { min: 1, max: 5, interval: 1 }),
      yAxis: catAxis(p, [...s.constructs].reverse().map((c) => cap(c.key)), { axisLabel: { color: p.ink, fontSize: 12 } }),
      series: [
        bar(p, 'Pre', [...s.constructs].reverse().map((c) => ({ value: c.pre, itemStyle: striped(p, [0, 4, 4, 0]) })), p.neutral, { horizontal: true, labels: true, formatter: (x) => fmt(x.value) }),
        bar(p, 'Post', [...s.constructs].reverse().map((c) => c.post), p.s1, { horizontal: true, labels: true, formatter: (x) => fmt(x.value) })
      ]
    }),
    changes: base(p, {
      xAxis: catAxis(p, bins.map((x) => x[0]), { axisLabel: { color: p.muted, fontSize: 10, interval: 0, rotate: 0, hideOverlap: false, formatter: (v) => v.replace(' to ', '…') } }),
      yAxis: valAxis(p),
      series: [bar(p, 'Students', bins.map(([, n, sign]) => ({ value: n, itemStyle: sign > 0 ? { color: p.s1, borderRadius: [4, 4, 0, 0] } : striped(p) })), p.s1, { labels: true })]
    }),
    gap: hbar(p, [['Within 1 hour', s.gap_hours.under_1h], ['1 hour – 7 days', s.gap_hours['1h_to_7d']], ['7 days or more', s.gap_hours['7d_plus']]], p.s1, { name: 'Pairs' }),
    satisfaction: base(p, {
      xAxis: catAxis(p, s.satisfaction.map((x) => `${x[0]}★`)),
      yAxis: valAxis(p),
      series: [bar(p, 'Responses', s.satisfaction.map((x) => x[1]), p.s1, { labels: true })]
    }),
    products: hbar(p, s.products, p.s1, { name: 'Students' }),
    channels: hbar(p, foldSmall(s.channels, 5, 7), p.s1, { name: 'Students' }),
    experience: hbar(p, orderExperience(s.invest_experience), p.s1, { name: 'Students' }),
    interest: {
      aria: { enabled: true }, textStyle: base(p).textStyle,
      tooltip: { ...base(p).tooltip, trigger: 'item', formatter: (x) => `${esc(x.name)}<br><b>${x.value}</b> (${x.percent}%)` },
      series: [{ type: 'pie', radius: ['58%', '82%'], center: ['50%', '50%'], padAngle: 2, itemStyle: { borderRadius: 8, borderColor: p.surface, borderWidth: 2 },
        label: { show: true, position: 'center', formatter: () => `${s.pre}\nstudents`, color: p.ink, fontSize: 16, fontWeight: 700, lineHeight: 20 }, labelLine: { show: false },
        emphasis: { scale: false, label: { show: true } },
        data: interestRows(s.interest).map(([name, value], i) => ({ name, value, itemStyle: [{ color: p.s1 }, { color: p.s3 }, striped(p, 8), { color: p.s2 }][i] || striped(p, 8) })) }]
    }
  };
}

function interestRows(obj) {
  // Keep every answer as its own slice; never fold a different answer into another.
  return Object.entries(obj).sort((x, y) => y[1] - x[1]).map(([k, v]) => [k === 'Yes' ? 'Yes (no detail)' : k, v]);
}
function cap(word) { return word[0].toUpperCase() + word.slice(1); }
function orderExperience(obj) {
  const order = ['No experience', 'Less than 1 year', '1–3 years', '3–5 years', 'More than 5 years'];
  return order.filter((k) => k in obj).map((k) => [k, obj[k]]);
}

// ---------- Page ----------
function status(kind, text) { return `<span class="status ${kind}">${kind === 'good' ? '✓' : kind === 'warn' ? '!' : '✕'} ${esc(text)}</span>`; }

function kpi(label, value, unit, note, target) {
  let meter = '';
  if (target) {
    const share = Math.min(1, value / target);
    const kind = share >= 1 ? 'good' : share >= 0.6 ? 'warn' : 'bad';
    meter = `<div class="meter" role="img" aria-label="${esc(pct(value, target))} of target ${target}"><span style="width:${(share * 100).toFixed(1)}%"></span></div>${status(kind, `${pct(value, target)} of ${target}`)}`;
  }
  return `<div class="kpi"><div class="kpi-label">${label}</div><div class="kpi-value">${value}${unit ? `<small>${unit}</small>` : ''}</div>${meter}<div class="kpi-note">${note}</div></div>`;
}

function card(id, title, finding, { cls = '', height = '', legend = '' } = {}) {
  return `<div class="card ${cls}"><h3>${title}</h3><p class="finding">${finding}</p><div class="chart ${height}" data-chart="${id}" role="img" aria-label="${esc(title)}"></div>${legend}</div>`;
}
const legend = (...items) => `<div class="legend">${items.map(([c, t]) => `<span><i style="background:var(${c})"></i>${t}</span>`).join('')}</div>`;

function table(caption, head, rows) {
  return `<table><caption>${esc(caption)}</caption><thead><tr>${head.map((h, i) => `<th${i ? ' class="n"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ' class="n"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function render(d, mode) {
  const w = d.website; const s = d.survey; const b = d.booth; const r = d.reach;
  const total = s.constructs.find((c) => c.key === 'total');
  const test = wilcoxonSignedRank(s.total_diffs);
  const delayed = wilcoxonSignedRank(s.delayed_diffs);
  const satisfied = s.satisfaction.filter((x) => x[0] >= 4).reduce((a, x) => a + x[1], 0);
  const satTotal = s.satisfaction.reduce((a, x) => a + x[1], 0);
  const wa = (d.channel_counts || []).find((c) => c.channel === 'whatsapp');
  const ig = (d.channel_counts || []).find((c) => c.channel === 'instagram');
  const reached17 = w.at_least['17'] ?? 0;
  const catchUp = w.reached_17_in_2_visits_or_fewer;
  const multiDate = w.visit_dates_histogram.filter((x) => x[0] >= 7).reduce((a, x) => a + x[1], 0);
  const today = todayHK();
  const daysLeft = Math.round((new Date(REPORT_DUE) - new Date(today)) / 864e5);
  const generated = new Date(d.generated_at).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', dateStyle: 'medium', timeStyle: 'short' });

  let milestones = ''; let todayShown = false;
  for (const m of d.milestones || []) {
    if (!todayShown && m.due > today) { milestones += `<li class="today-line" aria-hidden="true">Today · ${shortDate(today)}</li>`; todayShown = true; }
    milestones += `<li class="${esc(m.status)}"><span class="date">${shortDate(m.due)}</span><span class="dot" aria-hidden="true"></span><span class="title">${esc(m.title)}</span><span class="owner">${esc(m.owner || '')} · ${esc(m.status)}</span></li>`;
  }

  app.innerHTML = `
  <div class="hero"><header class="masthead"><div class="wrap">
    <span><b>富臨錢進號 Team dashboard</b> <span class="zh">團隊儀表板</span></span>
    <span>${mode === 'live' ? '<span class="live">Live data</span>' : 'Snapshot'} · as of ${esc(generated)} HKT</span>
  </div></header>

  <div class="wrap">
    <div class="xmas xmas-banner">
      <p class="eyebrow">Season’s edition · 聖誕版</p>
      <h2>${XMAS_HOLLY}Merry Christmas <span class="zh">聖誕快樂</span></h2>
      <p>Thank you, team. The outcome report is due ${shortDate(REPORT_DUE)}${daysLeft >= 0 ? ` (${daysLeft === 0 ? 'today' : `${daysLeft} day${daysLeft === 1 ? '' : 's'} left`})` : ''}; here is where the term landed.</p>
      ${XMAS_BAUBLES}${XMAS_TREE}
    </div>
    <div class="lead">
      <div>
        <h1>Reached ${r.unique_students} students and lifted self-rated scores from ${fmt(total.pre)} to ${fmt(total.post)}, but the 21-day habit is not shown.</h1>
        <p class="dek">${s.paired} students did both surveys (p ${test.p < 0.001 ? '< 0.001' : '= ' + fmt(test.p, 3)}, Wilcoxon). ${catchUp} of the ${reached17} accounts past the day-${d.targets?.checkin_days?.value ?? 17} prize line got there on two calendar dates or fewer, so check-ins show completion, not daily behaviour.</p>
        <p class="note">Aggregates only. Raw rows stay in the private database.</p>
      </div>
      <div class="lead-chart">
        <h3>Check-in answers by calendar date</h3>
        <p class="finding">${pct(w.by_date.filter((x) => BOOTH_DAYS.has(x[0])).reduce((a, x) => a + x[1], 0), w.answers)} of ${w.answers} answers came on the two booth days.</p>
        <div class="chart tall" data-chart="byDate" role="img" aria-label="Check-in answers by calendar date"></div>
        ${legend(['--series-1', 'Booth day'], ['--neutral', 'Other day'])}
      </div>
    </div>
  </div></div>

  <div class="wrap">
    <div class="kpis">
      ${kpi('Unique students <span class="zh">觸及人數</span>', r.unique_students, '', `Web, booth and surveys · ${r.unmapped_accounts} non-HKU accounts unlinked`)}
      ${kpi('Booth players <span class="zh">攤位</span>', b.players, '', `${b.games} games over ${b.sessions.length} sessions`, d.targets?.booth_people?.value)}
      ${kpi('WhatsApp community <span class="zh">社群</span>', wa ? wa.value : '—', '', wa ? `As of ${shortDate(wa.as_of)} · needs screenshot` : 'Not recorded', d.targets?.community_people?.value)}
      ${kpi('Paired surveys <span class="zh">前後測</span>', s.paired, '', `${s.pre} pre · ${s.post} post`)}
      ${kpi('Score change <span class="zh">分數變化</span>', signed(total.post - total.pre), '/5', `${fmt(total.pre)} → ${fmt(total.post)} · r = ${fmt(test.r)}`)}
      ${kpi('Satisfied <span class="zh">滿意度</span>', pct(satisfied, satTotal), '', `${satisfied} of ${satTotal} rated 4–5★`)}
    </div>
  </div>

  <nav class="nav" aria-label="Sections"><div class="wrap">
    <a href="#reach">Reach</a><a href="#checkin">Check-in</a><a href="#booth">Booth</a><a href="#survey">Outcomes</a><a href="#audience">Audience</a><a href="#plan">Plan</a><a href="#integrity">Data caveats</a><a href="#build">Build &amp; QA</a><a href="#tables">Tables</a>
  </div></nav>

  <main>
    <section id="reach"><div class="wrap">
      <h2>Most students met us in three or more places <span class="zh">觸及</span></h2>
      <p class="section-lede">Students are counted once across channels by HKU UID. Most people touched three or more channels, so the booth worked as a funnel into the surveys and website.</p>
      <div class="grid">
        ${card('touchpoints', 'Students by number of channels used', `${r.in_channels['3'] + r.in_channels['4']} of ${r.unique_students} used 3+ of: website, booth, pre-survey, post-survey.`)}
        ${card('boothFollow', 'What booth players did next', `${pct(r.booth_with_post, b.players)} of booth players also completed the post-survey.`)}
      </div>
    </div></section>

    <section id="checkin" class="alt"><div class="wrap">
      <h2>Check-ins look steady by day, but came in two bursts <span class="zh">21日打卡</span></h2>
      <p class="section-lede">${w.accounts} accounts, ${w.active} active, ${w.answers} answers at ${pct(w.accuracy, 1)} accuracy. The day-by-day curve looks like steady retention; the calendar view shows it was mostly catch-up on two booth days.</p>
      <div class="grid">
        ${card('byDay', 'People who answered each programme day', `${w.by_day[0][1]} started; ${reached17} reached day 17; ${w.at_least['21']} finished all 21.`, { cls: 'two-thirds', legend: legend(['--series-1', 'Up to the prize threshold'], ['--neutral', 'After the threshold']) + `<p class="finding">Dashed line: day ${d.targets?.checkin_days?.value ?? 17}, the prize-draw threshold.</p>` })}
        ${card('visits', 'Distinct dates each active account visited', `${w.visit_dates_histogram[0][1]} of ${w.active} active accounts used the site on one date only; ${multiDate} on 7+ dates.`, { cls: 'third' })}
        ${card('accuracy', 'Answer accuracy by programme day', `Ranges ${pct(Math.min(...w.by_day.map((x) => x[2])), 1)}–${pct(Math.max(...w.by_day.map((x) => x[2])), 1)}, no upward trend. Dashed line: overall ${pct(w.accuracy, 1, 1)}.`, { cls: 'wide', height: 'short' })}
      </div>
    </div></section>

    <section id="booth"><div class="wrap">
      <h2>The booth reached ${pct(b.players, d.targets?.booth_people?.value || 300)} of its ${d.targets?.booth_people?.value || 300}-player target <span class="zh">聖誕攤位</span></h2>
      <p class="section-lede">${b.games} games by ${b.players} players; only ${b.both_sessions} came to both sessions. Test UIDs (${d.excluded_uids}) are excluded.</p>
      <div class="grid">
        ${card('sessions', 'Games and players per session', `Session 2 had fewer games per player (${fmt(b.sessions[1][1] / b.sessions[1][2], 1)} vs ${fmt(b.sessions[0][1] / b.sessions[0][2], 1)}).`, { legend: legend(['--series-1', 'Games played'], ['--series-2', 'Players']) })}
        ${card('games', 'Games and players by game', `${esc(b.by_game[0][0])} drew the most players.`, { legend: legend(['--series-1', 'Games played'], ['--series-2', 'Players']) })}
      </div>
    </div></section>

    <section id="survey" class="alt"><div class="wrap">
      <h2>Scores rose on every scale, measured within the hour <span class="zh">前後測成效</span></h2>
      <p class="section-lede">Self-rated 1–5 scales, ${s.paired} paired students (first pre, last post). Knowledge moved most; behaviour started highest and moved least.</p>
      <div class="grid">
        ${card('constructs', 'Mean score before and after', `Total ${fmt(total.pre)} → ${fmt(total.post)} (${signed(total.post - total.pre)}).`, { height: 'tall', legend: legend(['--neutral', 'Pre'], ['--series-1', 'Post']) })}
        <div class="card"><h3>Change per student (total score)</h3><p class="finding">Median change ${signed(median(s.total_diffs), 1)}; ${s.total_diffs.filter((x) => x > 0).length} improved, ${test.zeros} unchanged, ${s.total_diffs.filter((x) => x < 0).length} dropped.</p>
          <div class="chart short" data-chart="changes" role="img" aria-label="Histogram of score changes"></div>
          ${legend(['--series-1', 'Improved'], ['--neutral', 'No change or lower'])}
          <div class="stat-row">
            <div class="stat"><b>${test.p < 0.001 ? '< 0.001' : fmt(test.p, 3)}</b><span>p, Wilcoxon signed-rank</span></div>
            <div class="stat"><b>${fmt(test.z)}</b><span>z (n = ${test.n})</span></div>
            <div class="stat"><b>${fmt(test.r)}</b><span>effect size r</span></div>
          </div>
        </div>
        ${card('gap', 'Time between pre- and post-survey', `${pct(s.gap_hours.under_1h, s.paired)} of pairs were done within an hour — this measures the immediate effect of the session, not retention.`, { height: 'short' })}
        <div class="card"><h3>Delayed post-tests only (7+ days)</h3><p class="finding">The honest test of retention, but the sample is tiny.</p>
          <div class="stat-row">
            <div class="stat"><b>${s.delayed_diffs.length}</b><span>students</span></div>
            <div class="stat"><b>${signed(median(s.delayed_diffs), 2)}</b><span>median change</span></div>
            <div class="stat"><b>${fmt(delayed.p, 2)}</b><span>p (not significant)</span></div>
          </div>
          <p class="finding" style="margin-top:12px">Report this as a limitation, and as the design fix for next time: schedule the post-test 2–3 weeks after the booth.</p>
        </div>
        ${card('satisfaction', 'Satisfaction (post-survey)', `${pct(satisfied, satTotal)} rated 4 or 5 stars.`, { height: 'short' })}
        <div class="card"><h3>What students wrote</h3><p class="finding">${s.feedback.length} open comments in the post-survey.</p><div class="quotes">${s.feedback.map((f) => `<blockquote>${esc(f)}</blockquote>`).join('')}</div></div>
      </div>
    </div></section>

    <section id="audience"><div class="wrap">
      <h2>Mostly beginners who learn from friends and family <span class="zh">受眾</span></h2>
      <p class="section-lede">${pct(s.invest_experience['No experience'] || 0, s.pre)} had never invested and ${pct(s.formal_education.No || 0, s.pre)} had no formal finance education. Friends and family are the main information source.</p>
      <div class="grid">
        ${card('experience', 'Investing experience', 'Mostly beginners: the target audience was hit.', { height: 'short' })}
        ${card('channels', 'Where they get investing information', 'Multi-select. Categories under 5 folded into Other.', { height: 'short' })}
        ${card('products', 'Products they want to learn about', 'Multi-select.', { height: 'short' })}
        ${card('interest', 'Interest in the community', `${s.interest['Interested, will join later'] || 0} said they would join later; ${s.interest['Already joined!'] || 0} had already joined.`, { height: 'short', legend: legend(...interestRows(s.interest).map(([n, v], i) => [['--series-1', '--series-3', '--neutral', '--series-2'][i] || '--neutral', `${esc(n)} · ${v}`])) })}
      </div>
    </div></section>

    <section id="plan" class="alt"><div class="wrap">
      <h2>${daysLeft > 1 ? `Report due in ${daysLeft} days` : daysLeft === 1 ? 'Report due tomorrow' : daysLeft === 0 ? 'Report due today' : 'Report deadline passed'}; ${(d.milestones || []).filter((m) => m.status === 'done').length} of ${(d.milestones || []).length} milestones done <span class="zh">進度</span></h2>
      <p class="section-lede">${daysLeft > 0 ? `${daysLeft} day${daysLeft === 1 ? '' : 's'} to the outcome report deadline (${shortDate(REPORT_DUE)}).` : daysLeft === 0 ? 'The outcome report is due today.' : 'Outcome report deadline has passed.'} Milestones are edited in the database table <code>dashboard_private.milestones</code>.</p>
      <div class="grid"><div class="card wide"><ol class="timeline">${milestones}</ol></div></div>
    </div></section>

    <section id="integrity" class="dark"><div class="wrap">
      <h2>Five things to fix or disclose before submitting <span class="zh">數據可信度</span></h2>
      <p class="section-lede">Judges score insight (15%) as well as outcomes. Naming these limits yourself is stronger than having a judge find them.</p>
      <div class="callouts">
        <div class="callout">${status('bad', 'Claim at risk')}<p><b>"Sustained daily check-in" is not supported.</b> ${catchUp} of ${reached17} accounts that reached day ${d.targets?.checkin_days?.value ?? 17} did so in ≤ 2 calendar dates; only ${multiDate} visited on 7+ dates. Describe it as content completion, not habit.</p></div>
        <div class="callout">${status('warn', 'Limitation')}<p><b>Post-tests were mostly immediate.</b> ${s.gap_hours.under_1h} of ${s.paired} pairs were within one hour, so the gain is short-term self-report. The ${s.delayed_diffs.length} delayed pairs point the same way but are not significant.</p></div>
        <div class="callout">${status('warn', 'Units')}<p><b>Do not add answers, games and surveys into one "人次" total.</b> Report people (unique students: ${r.unique_students}) and activity (answers ${w.answers}, games ${b.games}, surveys ${s.pre + s.post}) separately.</p></div>
        <div class="callout">${status('warn', 'Evidence')}<p><b>Community counts need proof.</b> WhatsApp ${wa ? wa.value : '—'} and Instagram ${ig ? ig.value : '—'} come from the draft report, not a screenshot. Attach dated screenshots.</p></div>
        <div class="callout">${status('bad', 'Integrity')}<p><b>Every booth number here comes from recorded game attempts.</b> Any section planned around invented data must be removed before submission; use these real figures instead.</p></div>
      </div>
    </div></section>

    <section id="build"><div class="wrap">
      <h2>Every release was tested before deploy <span class="zh">開發測試</span></h2>
      <p class="section-lede">Public facts from the GitHub repository (${esc(BUILD.window)}).</p>
      <div class="grid"><div class="card wide"><div class="stat-row">
        <div class="stat"><b>${BUILD.ciRuns}</b><span>deploy runs (latest 100)</span></div>
        <div class="stat"><b>${pct(BUILD.ciSuccess, BUILD.ciRuns)}</b><span>succeeded (${BUILD.ciFailure} failed, ${BUILD.ciCancelled} cancelled)</span></div>
        <div class="stat"><b>${BUILD.mergedPrs}</b><span>pull requests merged</span></div>
        <div class="stat"><b>${BUILD.tests}</b><span>automated tests in ${BUILD.testFiles} files</span></div>
      </div><p class="finding" style="margin-top:10px">Every deploy runs <code>npm run check</code> and <code>npm test</code> first; a failing test blocks the release.</p></div></div>
    </div></section>

    <section id="tables" class="alt"><div class="wrap">
      <h2>Data tables <span class="zh">數據表</span></h2>
      <details class="tables"><summary>Show every number behind the charts</summary><div class="table-grid">
        ${table('Students by channels used', ['Channels', 'Students'], Object.entries(r.in_channels))}
        ${table('Check-in by programme day', ['Day', 'People', 'Accuracy'], w.by_day.map((x) => [x[0], x[1], pct(x[2], 1)]))}
        ${table('Answers by date', ['Date', 'Answers', 'People'], w.by_date.map((x) => [x[0] + (BOOTH_DAYS.has(x[0]) ? ' (booth)' : ''), x[1], x[2]]))}
        ${table('Distinct visit dates', ['Dates', 'Accounts'], w.visit_dates_histogram)}
        ${table('Booth sessions', ['Session', 'Games', 'Players'], b.sessions)}
        ${table('Booth games', ['Game', 'Games', 'Players'], b.by_game)}
        ${table('Survey constructs (paired)', ['Construct', 'Pre', 'Post'], s.constructs.map((c) => [cap(c.key), fmt(c.pre), fmt(c.post)]))}
        ${table('Change per student', ['Change', 'Students'], binChanges(s.total_diffs).map((x) => [x[0], x[1]]))}
        ${table('Satisfaction', ['Stars', 'Responses'], s.satisfaction)}
        ${table('Self-rated outcome items (post)', ['Item', 'Mean'], s.outcomes.map((v, i) => [`Q${i + 1}`, fmt(v)]))}
        ${table('Information channels', ['Channel', 'Students'], s.channels)}
        ${table('Products', ['Product', 'Students'], s.products)}
      </div></details>
    </div></section>

    <footer>${XMAS_DRIFT}<div class="wrap">Aggregates only, from <code>public.team_dashboard()</code>; raw rows stay in the private <code>dashboard_private</code> schema. Staff and test UIDs excluded: ${d.excluded_uids}. Built with Apache ECharts.</div></footer>
  </main>`;

  drawCharts(d);
}

function drawCharts(d) {
  charts.splice(0).forEach((c) => c.dispose());
  const p = palette();
  const options = chartOptions(d, p);
  for (const node of app.querySelectorAll('[data-chart]')) {
    const chart = echarts.init(node, null, { renderer: 'svg' });
    chart.setOption(options[node.dataset.chart]);
    charts.push(chart);
  }
}

function gate(title, text, action = '') {
  app.innerHTML = `<div class="gate"><p class="kicker">FuLam team only</p><h1>${esc(title)}</h1><p>${esc(text)}</p>${action}</div>`;
}

let current = null;

async function load() {
  const embedded = document.getElementById('dashboard-snapshot');
  if (embedded) return { data: JSON.parse(embedded.textContent), mode: 'snapshot' };
  const config = window.FULIN_CONFIG;
  if (!config?.supabaseUrl) throw new Error('config');
  const client = createClient(config.supabaseUrl, config.supabasePublishableKey, { auth: persistentAuthOptions() });
  const { data: { session } } = await client.auth.getSession();
  if (!session) return { gate: 'signin' };
  const { data, error } = await client.rpc('team_dashboard');
  if (error) return { gate: /team_only/.test(error.message) || error.code === '42501' ? 'forbidden' : 'error', error };
  return { data, mode: 'live' };
}

load().then((result) => {
  if (result.gate === 'signin') return gate('Sign in first', 'This dashboard is for the FuLam team. Sign in with your HKU email, then come back to this page.', '<a class="button" href="../account/">Sign in</a>');
  if (result.gate === 'forbidden') return gate('Team members only', 'Your account is signed in but is not on the team list. Ask the dashboard owner to add your email to dashboard_private.team_members.');
  if (result.gate === 'error') return gate('Could not load data', 'The database did not answer. Try again in a minute.');
  current = result.data;
  render(current, result.mode);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (!document.documentElement.dataset.theme) drawCharts(current); });
  let timer;
  addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => charts.forEach((c) => c.resize()), 120); });
}).catch((error) => { console.error(error); gate('Could not load data', 'Check your connection and reload.'); });

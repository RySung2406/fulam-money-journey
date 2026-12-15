// Team dashboard entry point (bundled by esbuild into dashboard.bundle.js).
// Data flow: signed-in session -> RPC public.team_dashboard() -> aggregates only -> charts.
// Every figure on the page comes from that RPC (hand-kept numbers live in dashboard_private.facts).
// A JSON snapshot in <script id="dashboard-snapshot" type="application/json"> takes the
// place of the RPC for offline previews; the page never holds row-level personal data.
//
// Views (hash routes): #overview shows the KPIs and one summary card per area; each card
// opens its detail view (#reach, #checkins, #booth, #survey). #progress tracks milestones and targets (#notes still works).
import { createClient } from '@supabase/supabase-js';
import * as echarts from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, MarkLineComponent, AriaComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { persistentAuthOptions } from '../auth-session.js';
import { wilcoxonSignedRank, median, binChanges, foldSmall } from './dashboard-stats.js';

echarts.use([BarChart, LineChart, GridComponent, TooltipComponent, MarkLineComponent, AriaComponent, SVGRenderer]);

const REPORT_DUE = '2026-12-15';
const VIEWS = ['overview', 'reach', 'checkins', 'booth', 'survey', 'progress'];
const app = document.getElementById('app');
const charts = new Map();
let chartSpecs = {};

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (part, whole, digits = 0) => (whole ? (100 * part / whole).toFixed(digits) : '0') + '%';
const fmt = (n, digits = 2) => Number(n).toFixed(digits);
const int = (n) => Number(n || 0).toLocaleString('en-US');
const signed = (n, digits = 2) => (n >= 0 ? '+' : '−') + Math.abs(n).toFixed(digits);
const shortDate = (iso) => new Date(iso + 'T00:00:00+08:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Hong_Kong' });
const todayHK = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Hong_Kong' });
const cap = (word) => word[0].toUpperCase() + word.slice(1);
const pval = (p) => (p < 0.001 ? '< 0.001' : '= ' + fmt(p, 3));
const sum = (rows, i = 1) => rows.reduce((a, r) => a + r[i], 0);

// Christmas look: on through December (Hong Kong time). ?theme=christmas / #christmas forces it on,
// ?theme=default / #default turns it off (the hash form is for viewers that drop query strings).
const themeChoice = new URLSearchParams(location.search).get('theme') || location.hash.slice(1);
const christmas = themeChoice === 'christmas' || (themeChoice !== 'default' && todayHK().slice(5, 7) === '12');
if (christmas) document.documentElement.dataset.theme = 'christmas';

function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function palette() {
  return { ink: css('--ink'), muted: css('--muted'), faint: css('--faint'), grid: css('--grid'), border: css('--border'),
    card: css('--card'), raise: css('--raise'), accent: css('--accent'), neutral: css('--neutral') };
}

// ---------- Charts (one axis each, thin marks, recessive grid) ----------
function base(p, extra = {}) {
  return {
    animationDuration: 400,
    aria: { enabled: true },
    textStyle: { fontFamily: css('--font'), color: p.muted },
    grid: { left: 4, right: 12, top: 18, bottom: 4, containLabel: true },
    tooltip: {
      trigger: 'axis', backgroundColor: p.raise, borderColor: p.border, borderWidth: 1, padding: [8, 10],
      textStyle: { color: p.ink, fontSize: 12, fontFamily: css('--font') }, extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.4);'
    },
    ...extra
  };
}
const axisLabel = (p, extra = {}) => ({ color: p.faint, fontSize: 11, ...extra });
const catAxis = (p, data, extra = {}) => ({ type: 'category', data, axisTick: { show: false }, axisLine: { lineStyle: { color: p.border } }, axisLabel: axisLabel(p, { hideOverlap: true }), ...extra });
const valAxis = (p, extra = {}) => ({ type: 'value', splitLine: { lineStyle: { color: p.grid } }, axisLabel: axisLabel(p), ...extra });
const barStyle = (color) => ({ color, borderRadius: [3, 3, 0, 0] });

// Every calendar date from the first to the last row, so quiet days show as zero.
function fillDates(rows) {
  if (!rows.length) return [];
  const byDate = new Map(rows.map((r) => [r[0], r]));
  const out = [];
  const last = rows[rows.length - 1][0];
  for (let t = new Date(rows[0][0] + 'T00:00:00Z'); out.length < 400; t.setUTCDate(t.getUTCDate() + 1)) {
    const iso = t.toISOString().slice(0, 10);
    out.push(byDate.get(iso) || [iso, 0, 0]);
    if (iso === last) break;
  }
  return out;
}

function chartOptions(d, p, ctx) {
  const { days, boothDays, threshold } = ctx;
  const w = d.website; const s = d.survey;
  const rows = [...s.constructs].reverse();
  const bins = binChanges(s.total_diffs);
  let running = 0;
  const signups = fillDates(w.signups_by_day).map(([date, n]) => [date, (running += n)]);
  return {
    checkins: base(p, {
      tooltip: { ...base(p).tooltip, axisPointer: { type: 'line', lineStyle: { color: p.faint, type: 'dashed' } },
        formatter: (items) => { const [date, answers, people] = days[items[0].dataIndex];
          return `<b>${shortDate(date)}</b>${boothDays.has(date) ? ' · booth day' : ''}<br>${answers} answers · ${people} people`; } },
      xAxis: catAxis(p, days.map((x) => shortDate(x[0])), { boundaryGap: false }),
      yAxis: valAxis(p),
      series: [{
        type: 'line', name: 'Answers', data: days.map((x) => x[1]), showSymbol: true,
        symbol: 'circle', symbolSize: (v, params) => (boothDays.has(days[params.dataIndex][0]) ? 9 : 0),
        lineStyle: { width: 2, color: p.accent }, itemStyle: { color: p.accent, borderColor: p.card, borderWidth: 2 },
        areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: p.accent + '40' }, { offset: 1, color: p.accent + '00' }]) },
        label: { show: true, position: 'top', color: p.ink, fontSize: 11, formatter: (x) => (boothDays.has(days[x.dataIndex][0]) ? x.value : '') },
        markLine: { symbol: 'none', silent: true, lineStyle: { color: p.faint, type: 'dashed', width: 1 },
          label: { show: true, position: 'insideEndTop', color: p.faint, fontSize: 10, formatter: 'Booth' },
          data: days.filter((x) => boothDays.has(x[0])).map((x) => ({ xAxis: shortDate(x[0]) })) }
      }]
    }),
    byDay: base(p, {
      tooltip: { ...base(p).tooltip, axisPointer: { type: 'shadow', shadowStyle: { color: p.grid } } },
      xAxis: catAxis(p, w.by_day.map((x) => `D${x[0]}`)),
      yAxis: valAxis(p),
      series: [{ type: 'bar', name: 'People', barMaxWidth: 18,
        data: w.by_day.map((x) => ({ value: x[1], itemStyle: barStyle(x[0] <= threshold ? p.accent : p.neutral) })),
        markLine: { symbol: 'none', silent: true, lineStyle: { color: p.faint, type: 'dashed', width: 1 },
          label: { show: true, position: 'insideEndTop', color: p.faint, fontSize: 10, formatter: `Prize line D${threshold}` },
          data: [{ xAxis: `D${threshold}` }] } }]
    }),
    survey: base(p, {
      grid: { left: 4, right: 36, top: 4, bottom: 4, containLabel: true },
      tooltip: { ...base(p).tooltip, axisPointer: { type: 'shadow', shadowStyle: { color: p.grid } }, valueFormatter: (v) => fmt(v) },
      xAxis: valAxis(p, { min: 1, max: 5, interval: 1 }),
      yAxis: catAxis(p, rows.map((c) => cap(c.key)), { axisLine: { show: false }, axisLabel: axisLabel(p, { color: p.muted, fontSize: 12 }) }),
      series: [['Before', 'pre', p.neutral], ['After', 'post', p.accent]].map(([name, key, color]) => ({
        type: 'bar', name, data: rows.map((c) => c[key]), barWidth: 10, barGap: '40%',
        itemStyle: { color, borderRadius: [0, 3, 3, 0] },
        label: { show: true, position: 'right', color: key === 'post' ? p.ink : p.faint, fontSize: 11, formatter: (x) => fmt(x.value) }
      }))
    }),
    changes: base(p, {
      tooltip: { ...base(p).tooltip, axisPointer: { type: 'shadow', shadowStyle: { color: p.grid } } },
      xAxis: catAxis(p, bins.map((x) => x[0].replace(' to ', '…')), { axisLabel: axisLabel(p, { fontSize: 10, interval: 0 }) }),
      yAxis: valAxis(p),
      series: [{ type: 'bar', name: 'Students', barMaxWidth: 28,
        data: bins.map(([, n, sign]) => ({ value: n, itemStyle: barStyle(sign > 0 ? p.accent : p.neutral) })),
        label: { show: true, position: 'top', color: p.ink, fontSize: 11 } }]
    }),
    signups: base(p, {
      tooltip: { ...base(p).tooltip, axisPointer: { type: 'line', lineStyle: { color: p.faint, type: 'dashed' } } },
      xAxis: catAxis(p, signups.map((x) => shortDate(x[0])), { boundaryGap: false }),
      yAxis: valAxis(p),
      series: [{ type: 'line', name: 'Accounts', data: signups.map((x) => x[1]), showSymbol: false, step: 'end',
        lineStyle: { width: 2, color: p.accent },
        areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: p.accent + '30' }, { offset: 1, color: p.accent + '00' }]) } }]
    })
  };
}

// ---------- HTML pieces ----------
const legend = (...items) => `<div class="legend">${items.map(([color, text, dot]) => `<span><i class="${dot ? 'dot' : ''}" style="background:var(${color})"></i>${text}</span>`).join('')}</div>`;
const status = (kind, text) => `<span class="status ${kind}">${kind === 'good' ? '✓' : kind === 'warn' ? '!' : kind === 'neutral' ? '○' : '✕'} ${esc(text)}</span>`;
const head = (title, zh, sub = '') => `<div class="card-h"><h2>${title}<span class="zh">${zh}</span></h2>${sub ? `<p class="sub">${sub}</p>` : ''}</div>`;
const chart = (id, label, cls = '') => `<div class="chart ${cls}" data-chart="${id}" role="img" aria-label="${esc(label)}"></div>`;

function kpi(zh, en, value, note, hero = false) {
  return `<div class="card kpi${hero ? ' hero' : ''}"><div class="kpi-label"><span class="zh">${zh}</span>${en}</div><div class="kpi-value">${value}</div><div class="kpi-note">${note}</div></div>`;
}

function funnel(stages) {
  const top = stages[0].n || 1;
  return `<ol class="funnel">${stages.map((s, i) => `<li>
    <div class="f-head"><span>${s.zh}<span class="en">${s.en}</span></span><b>${s.n}</b></div>
    <div class="f-track"><span style="width:${(100 * s.n / top).toFixed(1)}%"></span></div>
    <div class="f-note">${i ? `${pct(s.n, stages[i - 1].n)} of previous step · ${pct(s.n, top)} of all` : esc(s.note || '')}</div></li>`).join('')}</ol>`;
}

function bars(rows, { muted = false } = {}) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return `<ul class="bars${muted ? ' muted' : ''}">${rows.map(([label, n, note]) => `<li><span>${esc(label)}</span><b>${esc(n)}${note ? `<small>${esc(note)}</small>` : ''}</b>
    <div class="b-track"><span style="width:${(100 * n / max).toFixed(1)}%"></span></div></li>`).join('')}</ul>`;
}

function table(caption, header, rows) {
  return `<table><caption>${esc(caption)}</caption><thead><tr>${header.map((h, i) => `<th${i ? ' class="n"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ' class="n"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}
const tables = (...items) => `<details class="card"><summary>Data tables<span class="zh">數據表</span><span class="sub">Every number behind this view</span></summary><div class="table-grid">${items.join('')}</div></details>`;

// Small inline visuals for the overview cards (plain SVG/HTML, no chart library).
function sparkline(values, marks, caption = '') {
  const max = Math.max(1, ...values); const n = Math.max(1, values.length - 1);
  const pts = values.map((v, i) => [(i / n) * 300, 58 - (v / max) * 52]);
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 300 62" preserveAspectRatio="none" aria-hidden="true">
    <polygon points="0,62 ${line} 300,62" fill="var(--accent)" fill-opacity=".14"/>
    <polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    ${pts.filter((_, i) => marks[i]).map(([x, y]) => `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${y.toFixed(1)}" y2="62" stroke="var(--accent)" stroke-opacity=".5" stroke-dasharray="2 2" vector-effect="non-scaling-stroke"/>`).join('')}
  </svg>${caption ? `<p class="spark-cap">${esc(caption)}</p>` : ''}`;
}
const cumulative = (values) => { let t = 0; return values.map((v) => (t += v)); };
function columns(rows) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return `<div class="cols" aria-hidden="true">${rows.map(([label, n]) => `<div><span class="col-bar" style="height:${Math.max(4, 100 * n / max).toFixed(0)}%"></span><span class="col-label">${esc(label)}</span></div>`).join('')}</div>`;
}
function dumbbells(constructs) {
  const x = (v) => ((v - 1) / 4 * 100).toFixed(1);
  return `<ul class="dumbbells" aria-hidden="true">${constructs.map((c) => `<li><span>${esc(cap(c.key))}</span>
    <span class="db-track"><span class="db-line" style="left:${x(Math.min(c.pre, c.post))}%;width:${Math.abs(x(c.post) - x(c.pre)).toFixed(1)}%"></span>
    <i class="db-pre" style="left:${x(c.pre)}%"></i><i class="db-post" style="left:${x(c.post)}%"></i></span></li>`).join('')}</ul>`;
}
const meter = (value, target) => `<div class="meter" aria-hidden="true"><span style="width:${Math.min(100, 100 * value / (target || 1)).toFixed(1)}%"></span></div>`;

function category(id, zh, en, big, unit, viz, facts) {
  return `<a class="card cat" href="#${id}" aria-label="${esc(en)}: open details">
    <div class="cat-h"><span class="cat-name">${zh}<span class="en">${en}</span></span><span class="go">Details<span aria-hidden="true"> →</span></span></div>
    <div class="cat-big">${big}<small>${unit}</small></div>
    <div class="cat-viz">${viz}</div>
    <ul class="cat-facts">${facts.map(([v, label]) => `<li><b>${v}</b>${label}</li>`).join('')}</ul>
  </a>`;
}

function detailHead(zh, en, sub) {
  return `<div class="view-h"><a class="back" href="#overview"><span aria-hidden="true">←</span> Overview</a>
    <h2>${en}<span class="zh">${zh}</span></h2><p class="sub">${sub}</p></div>`;
}

// ---------- Christmas decorations (aria-hidden SVG; the tree is a stacked bar chart) ----------
const XC = { berry: '#e0636b', gold: '#d9b26a', cream: '#f3efe6', pine: '#2f6b4a', pine2: '#3a7d58' };
const TREE = `<svg class="tree" viewBox="0 0 150 160" aria-hidden="true">
  <polygon points="75,4 78,13 87,13 80,18 83,27 75,21 67,27 70,18 63,13 72,13" fill="${XC.gold}"/>
  ${[22, 38, 54, 70, 86, 102, 118].map((w, i) => `<rect x="${75 - w / 2}" y="${30 + 16 * i}" width="${w}" height="12" rx="4" fill="${i % 2 ? XC.pine2 : XC.pine}"/>`).join('')}
  ${[[1, 70, 'berry'], [2, 86, 'gold'], [3, 54, 'cream'], [3, 98, 'berry'], [4, 62, 'gold'], [4, 104, 'berry'], [5, 40, 'berry'], [5, 84, 'cream'], [6, 28, 'gold'], [6, 66, 'berry'], [6, 118, 'gold']]
    .map(([row, x, c]) => `<circle cx="${x}" cy="${36 + 16 * row}" r="3.2" fill="${XC[c]}"/>`).join('')}
  <rect x="68" y="142" width="14" height="18" rx="2" fill="#8a6a2a"/>
</svg>`;
const BAUBLES = `<svg class="baubles" viewBox="0 0 170 96" aria-hidden="true">${[[20, 30, 11, 'berry'], [62, 54, 13, 'gold'], [104, 22, 9, 'cream'], [146, 42, 12, 'berry']].map(([x, len, r, c]) => `
  <line x1="${x}" y1="0" x2="${x}" y2="${len}" stroke="${XC.gold}" stroke-opacity=".5"/>
  <rect x="${x - 3}" y="${len}" width="6" height="5" rx="1" fill="${XC.gold}"/>
  <circle cx="${x}" cy="${len + 5 + r}" r="${r}" fill="${XC[c]}"/>
  <ellipse cx="${x - r / 3}" cy="${len + 5 + r * 0.6}" rx="${r / 4}" ry="${r / 6}" fill="#fff" fill-opacity=".35"/>`).join('')}
</svg>`;
const HOLLY = `<svg class="holly" viewBox="0 0 40 30" aria-hidden="true">
  <ellipse cx="12" cy="18" rx="11" ry="5" transform="rotate(-25 12 18)" fill="${XC.pine2}"/>
  <ellipse cx="28" cy="18" rx="11" ry="5" transform="rotate(25 28 18)" fill="${XC.pine}"/>
  <circle cx="20" cy="12" r="3.4" fill="${XC.berry}"/><circle cx="15.5" cy="9" r="3" fill="${XC.berry}"/><circle cx="24" cy="8.5" r="2.8" fill="#b8404c"/>
</svg>`;
const DRIFT = `<svg class="drift" viewBox="0 0 1200 36" preserveAspectRatio="none" aria-hidden="true">
  <path d="M0 36V22C150 6 300 26 450 16S750 2 900 18S1100 10 1200 20V36Z" fill="${XC.cream}" fill-opacity=".05"/>
  <path d="M0 36V30C200 20 380 34 600 26S1000 22 1200 28V36Z" fill="${XC.cream}" fill-opacity=".08"/>
</svg>`;

// Falling snow on a canvas: light flakes that sway, fade out down the screen (CSS mask),
// pause when the tab is hidden, and stay off for people who ask for reduced motion.
function startSnow() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.querySelector('canvas.snow')) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'snow';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  const ctx = canvas.getContext('2d');
  let width = 0; let height = 0; let frame = 0; let last = 0;
  const flakes = [];
  const flake = (anywhere) => { const z = Math.random();
    return { x: Math.random() * width, y: anywhere ? Math.random() * height : -6, r: 0.7 + z * 1.9, speed: 14 + z * 32, alpha: 0.25 + z * 0.5, phase: Math.random() * 6.28, sway: 4 + z * 12 }; };
  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    width = innerWidth; height = innerHeight;
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const want = Math.round(Math.min(110, width * height / 14000));
    while (flakes.length < want) flakes.push(flake(true));
    flakes.length = want;
  };
  const tick = (t) => {
    const dt = Math.min(0.05, (t - last) / 1000 || 0); last = t;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = XC.cream;
    for (const f of flakes) {
      f.y += f.speed * dt; f.phase += dt * 0.9;
      if (f.y > height + 6) Object.assign(f, flake(false));
      ctx.globalAlpha = f.alpha;
      ctx.beginPath(); ctx.arc(f.x + Math.sin(f.phase) * f.sway, f.y, f.r, 0, 6.2832); ctx.fill();
    }
    frame = requestAnimationFrame(tick);
  };
  resize();
  addEventListener('resize', resize);
  document.addEventListener('visibilitychange', () => {
    cancelAnimationFrame(frame);
    if (!document.hidden) { last = performance.now(); frame = requestAnimationFrame(tick); }
  });
  frame = requestAnimationFrame(tick);
}

// ---------- Page ----------
function render(d, mode) {
  const w = d.website; const s = d.survey; const b = d.booth; const r = d.reach;
  const total = s.constructs.find((c) => c.key === 'total');
  const test = wilcoxonSignedRank(s.total_diffs);
  const delayed = wilcoxonSignedRank(s.delayed_diffs);
  const boothDays = new Set(b.sessions.map((x) => x[0]));
  const days = fillDates(w.by_date);
  const boothAnswers = w.by_date.filter((x) => boothDays.has(x[0])).reduce((a, x) => a + x[1], 0);
  const threshold = Number(d.targets?.checkin_days?.value ?? 17);
  const reached = w.at_least[String(threshold)] ?? 0;
  const multiDate = w.visit_dates_histogram.filter((x) => x[0] >= 7).reduce((a, x) => a + x[1], 0);
  const satisfied = s.satisfaction.filter((x) => x[0] >= 4).reduce((a, x) => a + x[1], 0);
  const satTotal = sum(s.satisfaction);
  const gapTotal = (s.gap_hours.under_1h || 0) + (s.gap_hours['1h_to_7d'] || 0) + (s.gap_hours['7d_plus'] || 0);
  const latest = (channel) => (d.channel_counts || []).filter((c) => c.channel === channel).at(-1);
  const wa = latest('whatsapp'); const ig = latest('instagram');
  const boothTarget = Number(d.targets?.booth_people?.value) || 0;
  const communityTarget = Number(d.targets?.community_people?.value) || 0;
  const surveys = (s.pre || 0) + (s.post || 0);
  // 人次 = participations, repeats included: check-in answers + booth games + survey responses.
  // Sign-ups and WhatsApp/IG members are not participations, so they stay out of this total.
  const participations = (w.answers || 0) + (b.games || 0) + surveys;
  const improved = s.total_diffs.filter((x) => x > 0).length;
  const threePlus = Object.entries(r.in_channels).filter(([k]) => Number(k) >= 3).reduce((a, [, n]) => a + n, 0);
  const facts = d.facts || {};
  const fact = (key) => facts[key]?.value;
  const today = todayHK();
  const daysLeft = Math.round((new Date(REPORT_DUE) - new Date(today)) / 864e5);
  const dueText = daysLeft > 1 ? `${daysLeft} days` : daysLeft === 1 ? '1 day' : daysLeft === 0 ? 'Due today' : 'Passed';
  const generated = new Date(d.generated_at).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  const stages = [
    { zh: '報名', en: 'Signed up', n: w.accounts, note: 'Accounts created on the website' },
    ...(w.logged_in == null ? [] : [{ zh: '登入', en: 'Signed in', n: w.logged_in }]),
    { zh: '開始答題', en: 'Answered once', n: w.active },
    // Finished = at least 80% of the 21 lessons (the day-17 prize line); full 21-day counts stay in the detail view.
    { zh: '完成 80%', en: `Finished · ${threshold}+ of 21 lessons`, n: reached }
  ];
  const experience = ['No experience', 'Less than 1 year', '1–3 years', '3–5 years', 'More than 5 years'].filter((k) => k in s.invest_experience).map((k) => [k, s.invest_experience[k]]);
  const interest = Object.entries(s.interest).sort((x, y) => y[1] - x[1]).map(([k, v]) => [k === 'Yes' ? 'Yes (no detail)' : k, v]);

  let milestones = ''; let todayShown = false;
  for (const m of d.milestones || []) {
    if (!todayShown && m.due >= today) { milestones += `<li class="today-line" aria-hidden="true">Today · ${shortDate(today)}</li>`; todayShown = true; }
    milestones += `<li class="${esc(m.status)}"><span class="date">${shortDate(m.due)}</span><span class="dot" aria-hidden="true"></span><span class="title">${esc(m.title)}</span><span class="owner">${esc(m.owner || '')} · ${esc(m.status)}</span></li>`;
  }
  const streams = d.workstreams || [];
  const maxCommits = Math.max(1, ...streams.map((x) => x.commits || 0));
  const streamStatus = { live: ['good', 'Live 已上線'], doing: ['warn', 'In progress 進行中'], todo: ['neutral', 'To do 未開始'] };
  const streamRows = streams.map((x) => {
    const [tone, label] = streamStatus[x.status] || ['neutral', x.status];
    const span = x.first_date ? (x.first_date === x.last_date ? shortDate(x.first_date) : `${shortDate(x.first_date)} → ${shortDate(x.last_date)}`) : '';
    return `<li class="stream"><div class="stream-name"><b>${esc(x.zh)}</b><span>${esc(x.en)}</span></div>
      <div class="stream-body"><p>${esc(x.note || '')}${x.owner ? ` · <span class="owner">${esc(x.owner)}</span>` : ''}</p>
      <div class="stream-bar" aria-hidden="true"><span style="width:${(100 * (x.commits || 0) / maxCommits).toFixed(1)}%"></span></div></div>
      <div class="stream-meta">${status(tone, label)}<span>${int(x.commits)} commits${span ? ` · ${span}` : ''}</span></div></li>`;
  }).join('');
  const liveCount = streams.filter((x) => x.status === 'live').length;
  const allMilestones = d.milestones || [];
  const doneCount = allMilestones.filter((m) => m.status === 'done').length;
  const nextUp = allMilestones.find((m) => m.status !== 'done');
  const daysTo = (date) => Math.round((new Date(date) - new Date(today)) / 864e5);
  const whenText = (n) => n > 1 ? `in ${n} days` : n === 1 ? 'tomorrow' : n === 0 ? 'today' : n === -1 ? '1 day overdue' : `${-n} days overdue`;
  const goal = (zh, en, value, target, unit, of = 'of target') => `<div class="goal"><div class="goal-head"><span>${zh}<span class="en">${en}</span></span><b>${int(value)}<span class="of"> / ${target ? int(target) : '—'} ${unit}</span></b></div>${meter(value, target)}<p class="goal-note">${target ? `${pct(value, target)} ${of}` : 'No target set'}</p></div>`;

  app.innerHTML = `
  <header class="top">
    <div class="wrap top-row">
      <div class="brand"><a class="back-site" href="../account/" aria-label="返回網站 Back to website"><span aria-hidden="true">←</span> 返回</a><span class="logo" aria-hidden="true"></span><div>
        <h1>Team dashboard<span class="zh">富臨錢進號</span></h1>
        <p class="meta">${mode === 'live' ? '<span class="live">Live</span>' : 'Snapshot'} · updated ${esc(generated)} HKT</p>
      </div></div>
      <div class="due ${daysLeft <= 2 ? 'soon' : ''}"><b>${dueText}</b><span>${daysLeft > 0 ? 'to outcome report' : 'outcome report'} · ${shortDate(REPORT_DUE)}</span></div>
    </div>
    <div class="wrap"><nav class="tabs" aria-label="Views">
      <a href="#overview" data-tab="overview">Overview<span class="zh">總覽</span></a>
      <a href="#progress" data-tab="progress">Progress<span class="zh">進度追蹤</span></a>
    </nav></div>
  </header>

  <main class="wrap">
    <div class="view" id="overview">
      ${christmas ? `<section class="card xmas-banner" aria-label="Season's greetings">
        <div class="xmas-text">
          <p class="eyebrow">Season’s greetings · 聖誕版</p>
          <h2>${HOLLY}Merry Christmas <span class="zh">聖誕快樂</span></h2>
          <p>Thank you, team. Here is where the term landed.</p>
        </div>
        <div class="xmas-art" aria-hidden="true">${BAUBLES}${TREE}</div>
      </section>` : ''}
      <div class="kpis">
        ${kpi('總參與人次', 'Total participations', int(participations), `${int(w.answers)} check-ins · ${int(b.games)} booth games · ${int(surveys)} surveys`, true)}
        ${kpi('觸及學生', 'Students reached', int(r.unique_students), `${int(threePlus)} joined 3+ parts · ${int(w.accounts)} web accounts`)}
        ${kpi('攤位遊戲', 'Booth games played', int(b.games), `${int(b.players)} players over ${b.sessions.length} booth days`)}
        ${kpi('信心前後', 'Score before → after', `${fmt(total.pre)}<span class="arrow">→</span><span class="up">${fmt(total.post)}</span>`, `${improved} of ${s.paired} improved (${pct(improved, s.paired)}) · p ${pval(test.p)}`)}
      </div>
      <div class="cats">
        ${category('reach', '觸及', 'Reach', r.unique_students, 'unique students', columns(Object.entries(r.in_channels).map(([k, n]) => [`${k} ch`, n])),
          [[threePlus, ' used 3+ channels'], [w.accounts, ' web accounts'], [wa ? wa.value : '—', ' WhatsApp']])}
        ${category('checkins', '打卡', 'Check-ins', w.active, 'active accounts', sparkline(cumulative(days.map((x) => x[1])), days.map((x) => boothDays.has(x[0])), `累計打卡 Cumulative check-ins → ${int(w.answers)}`),
          [[w.answers, ' answers'], [pct(boothAnswers, w.answers), ' on booth days'], [reached, ` finished (${threshold}+ of 21)`]])}
        ${category('booth', '攤位', 'Booth', b.players, 'players', `${meter(b.players, boothTarget)}<p class="cat-note">${boothTarget ? `${pct(b.players, boothTarget)} of the ${boothTarget}-player target` : 'No target set'}</p>`,
          [[b.games, ' games'], [b.sessions.length, ' sessions'], [r.booth_with_post, ' did the post-survey']])}
        ${category('survey', '前後測', 'Survey', int(surveys), `responses (${int(s.pre)} pre + ${int(s.post)} post)`, dumbbells(s.constructs.filter((c) => c.key !== 'total')),
          [[s.paired, ' paired'], [signed(total.post - total.pre), ' total score'], [pct(satisfied, satTotal), ' satisfied']])}
      </div>
      <p class="hint">Open a card for the detailed charts and tables. Milestones, targets and data caveats are under Progress.</p>
    </div>

    <div class="view" id="reach" hidden>
      ${detailHead('觸及', 'Reach', `${r.unique_students} unique students, counted once across website, booth and surveys by HKU UID`)}
      <div class="row">
        <section class="card span-6">${head('Channels per student', '接觸點', `${threePlus} of ${r.unique_students} used three or more`)}
          ${bars(Object.entries(r.in_channels).map(([k, n]) => [`${k} channel${k === '1' ? '' : 's'}`, n]))}</section>
        <section class="card span-6">${head('Website sign-ups', '註冊', `${w.accounts} accounts · ${r.unmapped_accounts} not linked to an HKU email`)}
          ${chart('signups', 'Cumulative website accounts by date', 'short')}</section>
      </div>
      <div class="row">
        <section class="card span-6">${head('Community', '社群', 'Manual counts: attach dated screenshots')}
          ${bars([['WhatsApp', wa ? wa.value : 0, wa ? `as of ${shortDate(wa.as_of)}` : 'not recorded'], ['Instagram', ig ? ig.value : 0, ig ? `as of ${shortDate(ig.as_of)}` : 'not recorded']])}
          ${communityTarget ? `<p class="cat-note">Target ${communityTarget} WhatsApp members · ${wa ? pct(wa.value, communityTarget) : '0%'} reached</p>` : ''}</section>
        <section class="card span-6">${head('Where students get money info', '資訊來源', 'Pre-survey, multi-select')}
          ${bars(foldSmall(s.channels, 5, 6))}</section>
      </div>
      ${tables(table('Students by channels used', ['Channels', 'Students'], Object.entries(r.in_channels)),
        table('Sign-ups by date', ['Date', 'Accounts'], w.signups_by_day),
        table('Community counts', ['Channel', 'As of', 'Value'], (d.channel_counts || []).map((c) => [c.channel, c.as_of, c.value])),
        table('Information sources', ['Source', 'Students'], s.channels))}
    </div>

    <div class="view" id="checkins" hidden>
      ${detailHead('打卡', 'Check-ins', `${w.answers} answers from ${w.active} people · ${pct(w.accuracy, 1)} correct`)}
      <div class="row">
        <section class="card span-8">${head('Daily check-ins', '每日打卡', `${pct(boothAnswers, w.answers)} of answers came on ${boothDays.size} booth days`)}
          ${chart('checkins', 'Check-in answers per calendar date, booth days marked')}
          ${legend(['--accent', 'Answers per day'], ['--accent', 'Booth day', true])}</section>
        <section class="card span-4">${head('Funnel', '轉化', '21-day programme')}${funnel(stages)}</section>
      </div>
      <div class="row">
        <section class="card span-7">${head('People per programme day', '逐日人數', `Day ${threshold} is the prize-draw line`)}
          ${chart('byDay', 'People who answered each programme day', 'short')}
          ${legend(['--accent', `Up to day ${threshold}`], ['--neutral', 'After'])}</section>
        <section class="card span-5">${head('Visit dates per account', '到訪日數', `${w.visit_dates_histogram[0]?.[1] ?? 0} used one date only · ${multiDate} used 7+`)}
          ${bars(w.visit_dates_histogram.map(([n, c]) => [`${n} date${n === 1 ? '' : 's'}`, c]))}</section>
      </div>
      ${tables(table('Funnel', ['Stage', 'Accounts'], stages.map((x) => [`${x.zh} ${x.en}`, x.n])),
        table('Answers by date', ['Date', 'Answers', 'People'], w.by_date.map((x) => [x[0] + (boothDays.has(x[0]) ? ' (booth)' : ''), x[1], x[2]])),
        table('By programme day', ['Day', 'People', 'Accuracy'], w.by_day.map((x) => [x[0], x[1], pct(x[2], 1)])),
        table('Days completed', ['Days', 'Accounts'], w.days_histogram),
        table('Distinct visit dates', ['Dates', 'Accounts'], w.visit_dates_histogram))}
    </div>

    <div class="view" id="booth" hidden>
      ${detailHead('攤位', 'Booth', `${b.players} players · ${b.games} games over ${b.sessions.length} sessions${boothTarget ? ` · ${pct(b.players, boothTarget)} of the ${boothTarget}-player target` : ''}`)}
      <div class="row">
        <section class="card span-6">${head('Players by game', '遊戲', 'Players, with games played')}
          ${bars(b.by_game.map(([game, games, players]) => [game, players, `${games} games`]))}</section>
        <section class="card span-6">${head('Sessions', '場次', `${b.both_sessions} came to both`)}
          ${bars(b.sessions.map(([day, games, players]) => [shortDate(day), players, `${games} games · ${fmt(games / (players || 1), 1)} per player`]))}</section>
      </div>
      <div class="row">
        <section class="card span-12">${head('What booth players did next', '後續', 'Same student across booth, website and surveys')}
          ${bars([['Booth players', b.players], ['… made a website account', r.booth_with_account], ['… did the pre-survey', r.booth_with_pre], ['… did the post-survey', r.booth_with_post]])}</section>
      </div>
      ${tables(table('Booth sessions', ['Session', 'Games', 'Players'], b.sessions), table('Booth games', ['Game', 'Games', 'Players'], b.by_game))}
    </div>

    <div class="view" id="survey" hidden>
      ${detailHead('前後測', 'Survey', `${s.pre} pre · ${s.post} post · ${s.paired} paired (first pre, last post)`)}
      <div class="row">
        <section class="card span-6">${head('Before and after', '前後比較', 'Mean self-rating, 1–5')}
          ${chart('survey', 'Mean survey scores before and after, by scale', 'short')}
          ${legend(['--neutral', 'Before'], ['--accent', 'After'])}
          <div class="stats-line"><span>Change <b>${signed(total.post - total.pre)}</b></span><span>Wilcoxon p <b>${pval(test.p)}</b></span><span>z <b>${fmt(test.z)}</b></span><span>Effect r <b>${fmt(test.r)}</b></span></div></section>
        <section class="card span-6">${head('Change per student', '個人變化', `Median ${signed(median(s.total_diffs) ?? 0, 1)} · ${s.total_diffs.filter((x) => x > 0).length} up, ${test.zeros} same, ${s.total_diffs.filter((x) => x < 0).length} down`)}
          ${chart('changes', 'Histogram of change in total score per student', 'short')}
          ${legend(['--accent', 'Improved'], ['--neutral', 'Same or lower'])}</section>
      </div>
      <div class="row">
        <section class="card span-4">${head('Time between surveys', '相隔時間', `${pct(s.gap_hours.under_1h, gapTotal)} of ${gapTotal} pairs within an hour`)}
          ${bars([['Within 1 hour', s.gap_hours.under_1h], ['1 hour – 7 days', s.gap_hours['1h_to_7d']], ['7 days or more', s.gap_hours['7d_plus']]])}
          <p class="cat-note">7+ days only: n ${s.delayed_diffs.length}, median ${signed(median(s.delayed_diffs) ?? 0)}, p ${pval(delayed.p)}</p></section>
        <section class="card span-4">${head('Satisfaction', '滿意度', `${pct(satisfied, satTotal)} rated 4–5 stars`)}
          ${bars([...s.satisfaction].reverse().map(([stars, n]) => [`${stars} star${stars === 1 ? '' : 's'}`, n]))}</section>
        <section class="card span-4">${head('Community interest', '社群意向', 'Pre-survey')}${bars(interest)}</section>
      </div>
      <div class="row">
        <section class="card span-6">${head('Investing experience', '投資經驗', `${pct(s.invest_experience['No experience'] || 0, s.pre)} had never invested`)}${bars(experience)}</section>
        <section class="card span-6">${head('Products they want to learn', '想學產品', 'Multi-select')}${bars(s.products)}</section>
      </div>
      ${tables(table('Survey (paired means)', ['Scale', 'Before', 'After'], s.constructs.map((c) => [cap(c.key), fmt(c.pre), fmt(c.post)])),
        table('Change per student', ['Change', 'Students'], binChanges(s.total_diffs).map((x) => [x[0], x[1]])),
        table('Satisfaction', ['Stars', 'Responses'], s.satisfaction),
        table('Self-rated outcome items (post)', ['Item', 'Mean'], s.outcomes.map((v, i) => [`Q${i + 1}`, fmt(v)])),
        table('Formal finance education', ['Answer', 'Students'], Object.entries(s.formal_education)),
        table('Products wanted', ['Product', 'Students'], s.products))}
    </div>

    <div class="view" id="progress" hidden>
      ${streams.length ? `<section class="card">${head('Work streams', '開發進度', `${liveCount} of ${streams.length} live · commits per area from GitHub (one commit can touch several) · as of ${shortDate(streams[0].as_of)}`)}
        <ol class="streams">${streamRows}</ol></section>` : ''}
      <div class="row">
        <section class="card span-7">${head('Milestones', '里程碑', `${doneCount} of ${allMilestones.length} done`)}
          ${meter(doneCount, allMilestones.length)}
          ${nextUp ? `<p class="next-up"><span>Next 下一步</span><b>${esc(nextUp.title)}</b> · ${esc(nextUp.owner || '')} · ${shortDate(nextUp.due)}, ${whenText(daysTo(nextUp.due))}</p>` : ''}
          <ol class="timeline">${milestones || '<li>No milestones in the database yet.</li>'}</ol></section>
        <section class="card span-5">${head('Targets', '目標達成', 'Actual against the targets in dashboard_private.targets')}
          <div class="goals">
            ${goal('攤位參與', 'Booth players', b.players, boothTarget, 'players')}
            ${goal('WhatsApp 社群', 'Community members', wa ? wa.value : 0, communityTarget, 'members')}
            ${goal('完成 80%', `Finished · ${threshold}+ of 21 lessons`, reached, w.active, 'started', 'of those who started')}
          </div></section>
      </div>
      <section class="card">
        ${head('Before submitting', '數據可信度', 'Disclose these before judges find them')}
        <div class="callouts">
          <div class="callout">${status('bad', 'Claim at risk')}<p><b>Daily habit is not shown.</b> ${w.reached_17_in_2_visits_or_fewer} of ${reached} accounts that reached day ${threshold} did so on two calendar dates or fewer; ${multiDate} visited on 7+ dates. Call it content completion, not habit.</p></div>
          <div class="callout">${status('warn', 'Limitation')}<p><b>Post-tests were mostly immediate.</b> ${s.gap_hours.under_1h} of ${gapTotal} pairs were within an hour, so the gain is short-term self-report. ${s.delayed_diffs.length} delayed pairs: median ${signed(median(s.delayed_diffs) ?? 0)}, p ${pval(delayed.p)}.</p></div>
          <div class="callout">${status('warn', 'Units')}<p><b>人次 is activity, not people.</b> Always quote ${int(participations)} 總參與人次 (${int(w.answers)} answers + ${int(b.games)} games + ${int(surveys)} surveys) next to ${r.unique_students} unique students, and leave sign-ups and WhatsApp members out of it.</p></div>
          <div class="callout">${status('warn', 'Evidence')}<p><b>Community counts need proof.</b> WhatsApp ${wa ? `${wa.value} (${shortDate(wa.as_of)})` : '—'} and Instagram ${ig ? `${ig.value} (${shortDate(ig.as_of)})` : '—'} are manual entries. Attach dated screenshots.</p></div>
          <div class="callout">${status('bad', 'Integrity')}<p><b>Use recorded data only.</b> Booth numbers come from recorded game attempts; remove anything planned around invented data before submitting.</p></div>
        </div>
      </section>
      <div class="row">
        <section class="card span-12">${head('Build & QA', '開發測試', facts.ci_runs ? `From GitHub, as of ${shortDate(facts.ci_runs.as_of)}` : '')}
          ${facts.ci_runs ? `<div class="stat-grid">
            <div class="stat"><b>${fact('ci_runs')}</b><span>${esc(facts.ci_runs.label)}</span></div>
            <div class="stat"><b>${pct(fact('ci_success'), fact('ci_runs'))}</b><span>Succeeded (${fact('ci_failure') ?? 0} failed, ${fact('ci_cancelled') ?? 0} cancelled)</span></div>
            <div class="stat"><b>${fact('merged_prs') ?? '—'}</b><span>Pull requests merged</span></div>
            <div class="stat"><b>${fact('tests') ?? '—'}</b><span>Automated tests in ${fact('test_files') ?? '—'} files</span></div>
          </div>` : '<p class="sub">No build facts yet: add rows to <code>dashboard_private.facts</code>.</p>'}</section>
      </div>
    </div>
  </main>
  ${christmas ? DRIFT : ''}
  <footer class="wrap foot">Aggregates only, from <code>public.team_dashboard()</code>; raw rows stay in the private <code>dashboard_private</code> schema. ${d.excluded_uids} staff and test UIDs excluded.</footer>`;

  chartSpecs = chartOptions(d, palette(), { days, boothDays, threshold });
  charts.forEach((c) => c.dispose());
  charts.clear();
  route(false);
  if (christmas) startSnow();
}

// Draw a view's charts the first time it is shown (hidden elements have no width).
function drawVisible(view) {
  for (const node of view.querySelectorAll('[data-chart]')) {
    const existing = charts.get(node);
    if (existing) { existing.resize(); continue; }
    const instance = echarts.init(node, null, { renderer: 'svg' });
    instance.setOption(chartSpecs[node.dataset.chart]);
    charts.set(node, instance);
  }
}

function route(scroll = true) {
  const hash = location.hash.slice(1) === 'notes' ? 'progress' : location.hash.slice(1);
  const name = VIEWS.includes(hash) ? hash : 'overview';
  for (const view of app.querySelectorAll('.view')) view.hidden = view.id !== name;
  for (const tab of app.querySelectorAll('[data-tab]')) {
    const on = tab.dataset.tab === (name === 'progress' ? 'progress' : 'overview');
    if (on) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current');
  }
  const view = document.getElementById(name);
  if (view) drawVisible(view);
  if (scroll) scrollTo({ top: 0 });
}

function gate(title, text, action = '') {
  app.innerHTML = `<div class="gate"><p class="kicker">FuLam team only</p><h1>${esc(title)}</h1><p>${esc(text)}</p>${action}</div>`;
}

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
  render(result.data, result.mode);
  addEventListener('hashchange', () => route());
  let timer;
  addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => charts.forEach((c) => c.resize()), 120); });
}).catch((error) => { console.error(error); gate('Could not load data', 'Check your connection and reload.'); });

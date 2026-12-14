// Team dashboard entry point (bundled by esbuild into dashboard.bundle.js).
// Data flow: signed-in session -> RPC public.team_dashboard() -> aggregates only -> charts.
// Every figure on the page comes from that RPC (hand-kept numbers live in dashboard_private.facts).
// A JSON snapshot in <script id="dashboard-snapshot" type="application/json"> takes the
// place of the RPC for offline previews; the page never holds row-level personal data.
import { createClient } from '@supabase/supabase-js';
import * as echarts from 'echarts/core';
import { BarChart, LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, MarkLineComponent, AriaComponent } from 'echarts/components';
import { SVGRenderer } from 'echarts/renderers';
import { persistentAuthOptions } from '../auth-session.js';
import { wilcoxonSignedRank, median, binChanges, foldSmall } from './dashboard-stats.js';

echarts.use([BarChart, LineChart, GridComponent, TooltipComponent, MarkLineComponent, AriaComponent, SVGRenderer]);

const REPORT_DUE = '2026-12-15';
const app = document.getElementById('app');
const charts = [];

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (part, whole, digits = 0) => (whole ? (100 * part / whole).toFixed(digits) : '0') + '%';
const fmt = (n, digits = 2) => Number(n).toFixed(digits);
const signed = (n, digits = 2) => (n >= 0 ? '+' : '−') + Math.abs(n).toFixed(digits);
const shortDate = (iso) => new Date(iso + 'T00:00:00+08:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Hong_Kong' });
const todayHK = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Hong_Kong' });
const cap = (word) => word[0].toUpperCase() + word.slice(1);
const pval = (p) => (p < 0.001 ? '< 0.001' : '= ' + fmt(p, 3));

// Christmas look only on request: ?theme=christmas (or #christmas, for viewers that drop query strings).
const christmas = new URLSearchParams(location.search).get('theme') === 'christmas' || location.hash === '#christmas';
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
    grid: { left: 4, right: 12, top: 16, bottom: 4, containLabel: true },
    tooltip: {
      trigger: 'axis', backgroundColor: p.raise, borderColor: p.border, borderWidth: 1, padding: [8, 10],
      textStyle: { color: p.ink, fontSize: 12, fontFamily: css('--font') }, extraCssText: 'border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.4);'
    },
    ...extra
  };
}
const axisLabel = (p, extra = {}) => ({ color: p.faint, fontSize: 11, ...extra });

// Every calendar date from the first to the last answer, so quiet days show as zero.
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

function chartOptions(d, p, boothDays) {
  const days = fillDates(d.website.by_date);
  const rows = [...d.survey.constructs].reverse();
  return {
    checkins: base(p, {
      tooltip: { ...base(p).tooltip, axisPointer: { type: 'line', lineStyle: { color: p.faint, type: 'dashed' } },
        formatter: (items) => { const [date, answers, people] = days[items[0].dataIndex];
          return `<b>${shortDate(date)}</b>${boothDays.has(date) ? ' · booth day' : ''}<br>${answers} answers · ${people} people`; } },
      xAxis: { type: 'category', boundaryGap: false, data: days.map((x) => shortDate(x[0])), axisTick: { show: false },
        axisLine: { lineStyle: { color: p.border } }, axisLabel: axisLabel(p, { hideOverlap: true }) },
      yAxis: { type: 'value', splitLine: { lineStyle: { color: p.grid } }, axisLabel: axisLabel(p) },
      series: [{
        type: 'line', name: 'Answers', data: days.map((x) => x[1]), smooth: false, showSymbol: true,
        symbol: 'circle', symbolSize: (v, params) => (boothDays.has(days[params.dataIndex][0]) ? 9 : 0),
        lineStyle: { width: 2, color: p.accent }, itemStyle: { color: p.accent, borderColor: p.card, borderWidth: 2 },
        areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: p.accent + '40' }, { offset: 1, color: p.accent + '00' }]) },
        label: { show: true, position: 'top', color: p.ink, fontSize: 11, formatter: (x) => (boothDays.has(days[x.dataIndex][0]) ? x.value : '') },
        markLine: { symbol: 'none', silent: true, lineStyle: { color: p.faint, type: 'dashed', width: 1 },
          label: { show: true, position: 'insideEndTop', color: p.faint, fontSize: 10, formatter: 'Booth' },
          data: days.filter((x) => boothDays.has(x[0])).map((x) => ({ xAxis: shortDate(x[0]) })) }
      }]
    }),
    survey: base(p, {
      grid: { left: 4, right: 36, top: 4, bottom: 4, containLabel: true },
      tooltip: { ...base(p).tooltip, axisPointer: { type: 'shadow', shadowStyle: { color: p.grid } }, valueFormatter: (v) => fmt(v) },
      xAxis: { type: 'value', min: 1, max: 5, interval: 1, splitLine: { lineStyle: { color: p.grid } }, axisLabel: axisLabel(p) },
      yAxis: { type: 'category', data: rows.map((c) => cap(c.key)), axisTick: { show: false }, axisLine: { show: false }, axisLabel: axisLabel(p, { color: p.muted, fontSize: 12 }) },
      series: [['Pre', 'pre', p.neutral], ['Post', 'post', p.accent]].map(([name, key, color]) => ({
        type: 'bar', name, data: rows.map((c) => c[key]), barWidth: 10, barGap: '40%',
        itemStyle: { color, borderRadius: [0, 3, 3, 0] },
        label: { show: true, position: 'right', color: key === 'post' ? p.ink : p.faint, fontSize: 11, formatter: (x) => fmt(x.value) }
      }))
    })
  };
}

// ---------- HTML pieces ----------
const legend = (...items) => `<div class="legend">${items.map(([color, text, dot]) => `<span><i class="${dot ? 'dot' : ''}" style="background:var(${color})"></i>${text}</span>`).join('')}</div>`;
const status = (kind, text) => `<span class="status ${kind}">${kind === 'good' ? '✓' : kind === 'warn' ? '!' : '✕'} ${esc(text)}</span>`;

function kpi(zh, en, value, note) {
  return `<div class="card kpi"><div class="kpi-label"><span class="zh">${zh}</span>${en}</div><div class="kpi-value">${value}</div><div class="kpi-note">${note}</div></div>`;
}

function funnel(stages) {
  const top = stages[0].n || 1;
  return `<ol class="funnel">${stages.map((s, i) => `<li>
    <div class="f-head"><span>${s.zh}<span class="en">${s.en}</span></span><b>${s.n}</b></div>
    <div class="f-track"><span style="width:${(100 * s.n / top).toFixed(1)}%"></span></div>
    <div class="f-note">${i ? `${pct(s.n, stages[i - 1].n)} of previous step · ${pct(s.n, top)} of all` : s.note}</div></li>`).join('')}</ol>`;
}

function bars(rows) {
  const max = Math.max(1, ...rows.map((r) => r[1]));
  return `<ul class="bars">${rows.map(([label, n, note]) => `<li><span>${esc(label)}</span><b>${esc(n)}${note ? `<small>${esc(note)}</small>` : ''}</b>
    <div class="b-track"><span style="width:${(100 * n / max).toFixed(1)}%"></span></div></li>`).join('')}</ul>`;
}

function table(caption, head, rows) {
  return `<table><caption>${esc(caption)}</caption><thead><tr>${head.map((h, i) => `<th${i ? ' class="n"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ' class="n"' : ''}>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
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
  const boothAnswers = w.by_date.filter((x) => boothDays.has(x[0])).reduce((a, x) => a + x[1], 0);
  const threshold = d.targets?.checkin_days?.value ?? 17;
  const reached = w.at_least[String(threshold)] ?? w.at_least['17'] ?? 0;
  const finished = w.at_least['21'] ?? 0;
  const multiDate = w.visit_dates_histogram.filter((x) => x[0] >= 7).reduce((a, x) => a + x[1], 0);
  const satisfied = s.satisfaction.filter((x) => x[0] >= 4).reduce((a, x) => a + x[1], 0);
  const satTotal = s.satisfaction.reduce((a, x) => a + x[1], 0);
  const wa = (d.channel_counts || []).filter((c) => c.channel === 'whatsapp').at(-1);
  const ig = (d.channel_counts || []).filter((c) => c.channel === 'instagram').at(-1);
  const facts = d.facts || {};
  const fact = (key) => facts[key]?.value;
  const today = todayHK();
  const daysLeft = Math.round((new Date(REPORT_DUE) - new Date(today)) / 864e5);
  const dueText = daysLeft > 1 ? `${daysLeft} days` : daysLeft === 1 ? '1 day' : daysLeft === 0 ? 'Due today' : 'Passed';
  const generated = new Date(d.generated_at).toLocaleString('en-GB', { timeZone: 'Asia/Hong_Kong', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  const stages = [
    { zh: '登入', en: 'Signed in', n: w.accounts, note: 'Accounts on the website' },
    { zh: '開始答題', en: 'Answered once', n: w.active },
    { zh: `${threshold} 課`, en: `Reached day ${threshold}`, n: reached },
    { zh: '21 課', en: 'Finished', n: finished }
  ];
  const boothRows = b.by_game.map(([game, games, players]) => [game, players, `${games} games`]);
  const sourceRows = foldSmall(s.channels, 5, 5);

  let milestones = ''; let todayShown = false;
  for (const m of d.milestones || []) {
    if (!todayShown && m.due >= today) { milestones += `<li class="today-line" aria-hidden="true">Today · ${shortDate(today)}</li>`; todayShown = true; }
    milestones += `<li class="${esc(m.status)}"><span class="date">${shortDate(m.due)}</span><span class="dot" aria-hidden="true"></span><span class="title">${esc(m.title)}</span><span class="owner">${esc(m.owner || '')} · ${esc(m.status)}</span></li>`;
  }
  const doneCount = (d.milestones || []).filter((m) => m.status === 'done').length;

  app.innerHTML = `
  <header class="top">
    <div class="wrap top-row">
      <div class="brand"><span class="logo" aria-hidden="true"></span><div>
        <h1>Team dashboard<span class="zh">富臨錢進號</span></h1>
        <p class="meta">${mode === 'live' ? '<span class="live">Live</span>' : 'Snapshot'} · updated ${esc(generated)} HKT</p>
      </div></div>
      <div class="due ${daysLeft <= 2 ? 'soon' : ''}"><b>${dueText}</b><span>${daysLeft > 0 ? 'to outcome report' : 'outcome report'} · ${shortDate(REPORT_DUE)}</span></div>
    </div>
    <div class="wrap"><nav class="tabs" role="tablist" aria-label="Views">
      <a href="#overview" role="tab" id="tab-overview" aria-controls="overview">Overview<span class="zh">總覽</span></a>
      <a href="#notes" role="tab" id="tab-notes" aria-controls="notes">Report notes<span class="zh">報告備註</span></a>
    </nav></div>
  </header>

  <main class="wrap">
    ${christmas ? `<section class="card xmas-banner" aria-label="Season's greetings">
      <div class="xmas-text">
        <p class="eyebrow">Season’s greetings · 聖誕版</p>
        <h2>${HOLLY}Merry Christmas <span class="zh">聖誕快樂</span></h2>
        <p>Thank you, team. Here is where the term landed.</p>
      </div>
      <div class="xmas-art" aria-hidden="true">${BAUBLES}${TREE}</div>
    </section>` : ''}

    <div class="panel" id="overview" role="tabpanel" aria-labelledby="tab-overview">
      <div class="kpis">
        ${kpi('報名', 'Sign-ups', w.accounts, `${r.unique_students} unique students across all channels`)}
        ${kpi('總打卡', 'Check-ins', w.answers, `${pct(w.accuracy, 1)} correct · ${w.active} people`)}
        ${kpi('完成 21 日', 'Finished 21 days', finished, `${pct(finished, w.active)} of those who started`)}
        ${kpi('信心前後', 'Score before → after', `${fmt(total.pre)}<span class="arrow">→</span><span class="up">${fmt(total.post)}</span>`, `Self-rated total, 1–5 · ${s.paired} paired · p ${pval(test.p)}`)}
      </div>

      <div class="row">
        <section class="card span-8">
          <div class="card-h"><h2>Daily check-ins<span class="zh">每日打卡</span></h2><p class="sub">${pct(boothAnswers, w.answers)} of answers came on ${boothDays.size} booth days</p></div>
          <div class="chart" data-chart="checkins" role="img" aria-label="Check-in answers per calendar date, booth days marked"></div>
          ${legend(['--accent', 'Answers per day'], ['--accent', 'Booth day', true])}
        </section>
        <section class="card span-4">
          <div class="card-h"><h2>Funnel<span class="zh">轉化</span></h2><p class="sub">21-day programme</p></div>
          ${funnel(stages)}
        </section>
      </div>

      <div class="row">
        <section class="card span-6">
          <div class="card-h"><h2>Survey<span class="zh">前後測</span></h2><p class="sub">Mean self-rating, 1–5, paired students</p></div>
          <div class="chart short" data-chart="survey" role="img" aria-label="Mean survey scores before and after, by construct"></div>
          ${legend(['--neutral', 'Before'], ['--accent', 'After'])}
          <div class="stats-line"><span>n <b>${s.paired}</b></span><span>Change <b>${signed(total.post - total.pre)}</b></span><span>Wilcoxon p <b>${pval(test.p)}</b></span><span>Effect r <b>${fmt(test.r)}</b></span><span>Satisfied <b>${pct(satisfied, satTotal)}</b></span></div>
        </section>
        <section class="card span-6">
          <div class="card-h"><h2>Booth &amp; sources<span class="zh">攤位與來源</span></h2><p class="sub">${b.players} players · ${b.games} games</p></div>
          <div class="split">
            <div><h3>Players by game</h3>${bars(boothRows)}</div>
            <div><h3>Where students get money info</h3>${bars(sourceRows)}</div>
          </div>
        </section>
      </div>

      <details class="card">
        <summary>Detail tables<span class="zh">數據表</span><span class="sub">Every number behind the charts</span></summary>
        <div class="table-grid">
          ${table('Funnel', ['Stage', 'Accounts'], stages.map((x) => [`${x.zh} ${x.en}`, x.n]))}
          ${table('Answers by date', ['Date', 'Answers', 'People'], w.by_date.map((x) => [x[0] + (boothDays.has(x[0]) ? ' (booth)' : ''), x[1], x[2]]))}
          ${table('Check-in by programme day', ['Day', 'People', 'Accuracy'], w.by_day.map((x) => [x[0], x[1], pct(x[2], 1)]))}
          ${table('Distinct visit dates', ['Dates', 'Accounts'], w.visit_dates_histogram)}
          ${table('Survey (paired means)', ['Scale', 'Before', 'After'], s.constructs.map((c) => [cap(c.key), fmt(c.pre), fmt(c.post)]))}
          ${table('Change per student', ['Change', 'Students'], binChanges(s.total_diffs).map((x) => [x[0], x[1]]))}
          ${table('Satisfaction', ['Stars', 'Responses'], s.satisfaction)}
          ${table('Booth sessions', ['Session', 'Games', 'Players'], b.sessions)}
          ${table('Booth games', ['Game', 'Games', 'Players'], b.by_game)}
          ${table('Information sources', ['Source', 'Students'], s.channels)}
          ${table('Products wanted', ['Product', 'Students'], s.products)}
          ${table('Students by channels used', ['Channels', 'Students'], Object.entries(r.in_channels))}
        </div>
      </details>
    </div>

    <div class="panel" id="notes" role="tabpanel" aria-labelledby="tab-notes" hidden>
      <section class="card">
        <div class="card-h"><h2>Data caveats<span class="zh">數據可信度</span></h2><p class="sub">Disclose these before judges find them</p></div>
        <div class="callouts">
          <div class="callout">${status('bad', 'Claim at risk')}<p><b>Daily habit is not shown.</b> ${w.reached_17_in_2_visits_or_fewer} of ${reached} accounts that reached day ${threshold} did so on two calendar dates or fewer; ${multiDate} visited on 7+ dates. Call it content completion, not habit.</p></div>
          <div class="callout">${status('warn', 'Limitation')}<p><b>Post-tests were mostly immediate.</b> ${s.gap_hours.under_1h} of ${s.paired} pairs were within an hour, so the gain is short-term self-report. ${s.delayed_diffs.length} delayed pairs: median ${signed(median(s.delayed_diffs))}, p ${pval(delayed.p)}.</p></div>
          <div class="callout">${status('warn', 'Units')}<p><b>Keep people and activity apart.</b> Report ${r.unique_students} unique students separately from ${w.answers} answers, ${b.games} games and ${s.pre + s.post} surveys; don't add them into one 人次 total.</p></div>
          <div class="callout">${status('warn', 'Evidence')}<p><b>Community counts need proof.</b> WhatsApp ${wa ? `${wa.value} (${shortDate(wa.as_of)})` : '—'} and Instagram ${ig ? `${ig.value} (${shortDate(ig.as_of)})` : '—'} are manual entries. Attach dated screenshots.</p></div>
          <div class="callout">${status('bad', 'Integrity')}<p><b>Use recorded data only.</b> Booth numbers come from recorded game attempts; remove anything planned around invented data before submitting.</p></div>
        </div>
      </section>
      <div class="row">
        <section class="card span-7">
          <div class="card-h"><h2>Plan<span class="zh">進度</span></h2><p class="sub">${doneCount} of ${(d.milestones || []).length} milestones done</p></div>
          <ol class="timeline">${milestones || '<li>No milestones in the database yet.</li>'}</ol>
        </section>
        <section class="card span-5">
          <div class="card-h"><h2>Build &amp; QA<span class="zh">開發測試</span></h2><p class="sub">${facts.ci_runs ? `From GitHub, as of ${shortDate(facts.ci_runs.as_of)}` : ''}</p></div>
          ${facts.ci_runs ? `<div class="stat-grid">
            <div class="stat"><b>${fact('ci_runs')}</b><span>${esc(facts.ci_runs.label)}</span></div>
            <div class="stat"><b>${pct(fact('ci_success'), fact('ci_runs'))}</b><span>Succeeded (${fact('ci_failure') ?? 0} failed, ${fact('ci_cancelled') ?? 0} cancelled)</span></div>
            <div class="stat"><b>${fact('merged_prs') ?? '—'}</b><span>Pull requests merged</span></div>
            <div class="stat"><b>${fact('tests') ?? '—'}</b><span>Automated tests in ${fact('test_files') ?? '—'} files</span></div>
          </div>` : '<p class="sub">No build facts yet: add rows to <code>dashboard_private.facts</code>.</p>'}
        </section>
      </div>
      <section class="card">
        <div class="card-h"><h2>Student comments<span class="zh">學生意見</span></h2><p class="sub">${s.feedback.length} open answers, post-survey</p></div>
        <div class="quotes">${s.feedback.map((f) => `<blockquote>${esc(f)}</blockquote>`).join('')}</div>
      </section>
    </div>
  </main>
  ${christmas ? DRIFT : ''}
  <footer class="wrap foot">Aggregates only, from <code>public.team_dashboard()</code>; raw rows stay in the private <code>dashboard_private</code> schema. ${d.excluded_uids} staff and test UIDs excluded.</footer>`;

  drawCharts(d, boothDays);
  showTab();
  if (christmas) startSnow();
}

function drawCharts(d, boothDays) {
  charts.splice(0).forEach((c) => c.dispose());
  const options = chartOptions(d, palette(), boothDays);
  for (const node of app.querySelectorAll('[data-chart]')) {
    const chart = echarts.init(node, null, { renderer: 'svg' });
    chart.setOption(options[node.dataset.chart]);
    charts.push(chart);
  }
}

function showTab() {
  const name = location.hash === '#notes' ? 'notes' : 'overview';
  for (const tab of app.querySelectorAll('[role="tab"]')) {
    const on = tab.getAttribute('aria-controls') === name;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  for (const panel of app.querySelectorAll('[role="tabpanel"]')) panel.hidden = panel.id !== name;
  if (name === 'overview') charts.forEach((c) => c.resize());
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
  addEventListener('hashchange', showTab);
  app.addEventListener('click', (e) => {
    const tab = e.target.closest('[role="tab"]');
    if (!tab) return;
    e.preventDefault();
    history.replaceState(null, '', tab.getAttribute('href'));
    showTab();
  });
  app.addEventListener('keydown', (e) => {
    if (e.target.getAttribute('role') !== 'tab' || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const tabs = [...app.querySelectorAll('[role="tab"]')];
    const next = tabs[(tabs.indexOf(e.target) + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    next.focus(); next.click();
  });
  let timer;
  addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(() => charts.forEach((c) => c.resize()), 120); });
}).catch((error) => { console.error(error); gate('Could not load data', 'Check your connection and reload.'); });

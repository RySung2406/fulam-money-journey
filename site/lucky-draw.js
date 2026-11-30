/* Christmas lucky wheel for the campus booth. The wheel and prize stock live on this browser only. */
(function (root) {
  'use strict';
  const storeKey = 'fulam.booth.lucky-wheel.v1';
  const unlockKey = 'fulam.booth.lucky-draw.unlock.v1';
  const unlockHours = 10;
  const kinds = ['grand', 'small', 'blessing'];
  const minSlots = 2;
  const maxSlots = 36;
  const maxStock = 500;
  /* Stock null means unlimited. */
  const defaults = Object.freeze({grandSlots: 3, smallSlots: 17, blessingSlots: 0, grandStock: 1, smallStock: null, grandName: '聖誕大獎', smallName: '聖誕小禮物'});

  function cleanName(value, fallback) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
    return text || fallback;
  }
  function whole(value, min, max) {
    const n = typeof value === 'string' ? Number(value.trim()) : Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error('Invalid number');
    return n;
  }
  function stock(value) {
    if (value === null || value === undefined || String(value).trim() === '') return null;
    return whole(value, 0, maxStock);
  }
  function config(input = {}) {
    const pick = key => input[key] === undefined ? defaults[key] : input[key];
    const out = {
      grandSlots: whole(pick('grandSlots'), 0, maxSlots),
      smallSlots: whole(pick('smallSlots'), 0, maxSlots),
      blessingSlots: whole(pick('blessingSlots'), 0, maxSlots),
      grandStock: stock(pick('grandStock')),
      smallStock: stock(pick('smallStock')),
      grandName: cleanName(input.grandName, defaults.grandName),
      smallName: cleanName(input.smallName, defaults.smallName)
    };
    const total = out.grandSlots + out.smallSlots + out.blessingSlots;
    if (total < minSlots || total > maxSlots) throw new Error('Invalid wheel size');
    return out;
  }
  /* Spread each prize evenly around the wheel so grand prizes are not side by side. */
  function layout(c) {
    const counts = {grand: c.grandSlots, small: c.smallSlots, blessing: c.blessingSlots};
    const total = counts.grand + counts.small + counts.blessing;
    const slots = new Array(total).fill(null);
    for (let i = 0; i < counts.grand; i++) slots[Math.floor((i * total) / counts.grand)] = 'grand';
    const open = slots.map((kind, i) => kind ? -1 : i).filter(i => i >= 0);
    for (let i = 0; i < open.length; i++) {
      const before = Math.floor((i * counts.blessing) / open.length);
      const after = Math.floor(((i + 1) * counts.blessing) / open.length);
      slots[open[i]] = after > before ? 'blessing' : 'small';
    }
    return slots;
  }
  function create(input) {
    return {version: 1, config: config(input), given: {grand: 0, small: 0}, history: []};
  }
  function left(state, kind) {
    if (kind === 'blessing') return null;
    const limit = state.config[kind + 'Stock'];
    return limit === null ? null : Math.max(0, limit - state.given[kind]);
  }
  function available(state, kind) {
    const n = left(state, kind);
    return n === null || n > 0;
  }
  function openSlots(state) {
    return layout(state.config).map((kind, i) => available(state, kind) ? i : -1).filter(i => i >= 0);
  }
  function valid(state) {
    try {
      if (!state || state.version !== 1 || !Array.isArray(state.history)) return false;
      const c = config(state.config);
      const wheel = layout(c);
      for (const kind of ['grand', 'small']) {
        const n = state.given?.[kind];
        if (!Number.isInteger(n) || n < 0) return false;
        if (n !== state.history.filter(row => row?.kind === kind).length) return false;
        if (c[kind + 'Stock'] !== null && n > c[kind + 'Stock']) return false;
      }
      return state.history.every(row => kinds.includes(row?.kind) && wheel[row.slot] === row.kind);
    } catch { return false; }
  }
  /* Every segment still in play is equally likely to stop under the pointer. */
  function spin(state, random) {
    const open = openSlots(state);
    if (!open.length) return null;
    let pick = Math.floor(random() * open.length);
    if (!(pick >= 0)) pick = 0;
    if (pick >= open.length) pick = open.length - 1;
    const slot = open[pick];
    const kind = layout(state.config)[slot];
    const given = kind === 'blessing' ? state.given : {...state.given, [kind]: state.given[kind] + 1};
    return {state: {...state, given, history: [...state.history, {kind, slot, at: new Date().toISOString()}]}, kind, slot};
  }
  function undo(state) {
    const last = state.history[state.history.length - 1];
    if (!last) return state;
    const given = last.kind === 'blessing' ? state.given : {...state.given, [last.kind]: state.given[last.kind] - 1};
    return {...state, given, history: state.history.slice(0, -1)};
  }
  function load(storage) {
    try {
      const saved = JSON.parse(storage.getItem(storeKey));
      if (valid(saved)) return saved;
    } catch { /* Fall back to a fresh wheel. */ }
    return create(defaults);
  }
  function save(storage, state) { storage.setItem(storeKey, JSON.stringify(state)); }
  function secureRandom() {
    const value = new Uint32Array(1);
    root.crypto.getRandomValues(value);
    return value[0] / 4294967296;
  }

  root.FuLamLuckyDraw = {storeKey, unlockKey, defaults, kinds, minSlots, maxSlots, config, layout, create, left, available, openSlots, valid, spin, undo, load, save, secureRandom};

  if (!root.document || typeof root.document.getElementById !== 'function') return;

  /* One copy of the wheel markup, shared by the homepage and the booth station. */
  const markup = level => `
<div class="draw-heading">
  <div>
    <span class="draw-kicker" lang="en">Christmas Lucky Wheel</span>
    <h${level} id="lucky-draw-title">聖誕幸運大轉盤</h${level}>
  </div>
  <p class="draw-intro">攤位現場限定。完成遊戲後由工作人員開啟，每人轉一次。</p>
</div>
<div class="draw-layout">
  <div class="draw-stage" data-draw="stage" data-state="ready">
    <div class="draw-snow" aria-hidden="true"></div>
    <div class="wheel-wrap" aria-hidden="true">
      <span class="wheel-pointer"></span>
      <svg class="wheel" data-draw="wheel" viewBox="-106 -106 212 212"></svg>
      <span class="wheel-hub">轉</span>
    </div>
    <div class="draw-result" data-draw="result" role="status" aria-live="polite" hidden>
      <span data-draw="result-label"></span>
      <strong data-draw="result-name"></strong>
      <small data-draw="result-note"></small>
      <small class="draw-meta" data-draw="result-meta" data-no-i18n></small>
    </div>
    <p class="draw-status" data-draw="status">只限攤位現場：完成攤位遊戲後，請工作人員開啟轉盤。</p>
    <button class="draw-button" type="button" data-draw="draw" disabled>轉！</button>
    <button class="draw-button draw-next" type="button" data-draw="next" hidden>下一位</button>
  </div>
  <aside class="draw-board" aria-labelledby="draw-board-title">
    <h3 id="draw-board-title">獎池</h3>
    <p class="draw-flag" data-draw="grand-flag" aria-live="polite"></p>
    <ul class="draw-prizes">
      <li data-kind="grand"><span class="draw-tag">大獎</span><span class="draw-name" data-name>聖誕大獎</span><span class="draw-count"><b data-slots data-no-i18n>3</b> 格<br><small>剩 <span data-left data-no-i18n>1</span> 份</small></span></li>
      <li data-kind="small"><span class="draw-tag">小獎</span><span class="draw-name" data-name>聖誕小禮物</span><span class="draw-count"><b data-slots data-no-i18n>17</b> 格<br><small>剩 <span data-left>不限</span> 份</small></span></li>
      <li data-kind="blessing" hidden><span class="draw-tag">祝福</span><span class="draw-name" data-name>聖誕祝福</span><span class="draw-count"><b data-slots data-no-i18n>0</b> 格</span></li>
    </ul>
    <dl class="draw-totals">
      <div><dt>已轉次數</dt><dd data-draw="spins" data-no-i18n>0</dd></div>
      <div><dt>已送出獎品</dt><dd data-draw="won" data-no-i18n>0</dd></div>
    </dl>
    <div class="draw-staff" data-draw="staff"></div>
    <p class="draw-message" data-draw="message" role="status" aria-live="polite"></p>
  </aside>
</div>
<template id="lucky-staff-setup">
  <form class="draw-pin"><p>首次使用：為這部攤位裝置設定 4 至 8 位數字工作人員 PIN。</p><label>設定 PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,8}" maxlength="8" required autocomplete="new-password"></label><button type="submit">開啟轉盤</button></form>
</template>
<template id="lucky-staff-lock">
  <form class="draw-pin"><label>工作人員 PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,8}" maxlength="8" required autocomplete="off"></label><button type="submit">開啟轉盤</button></form>
</template>
<template id="lucky-staff-open">
  <details class="draw-settings-wrap">
    <summary>轉盤設定</summary>
    <form class="draw-settings" data-draw="settings">
      <p class="draw-hint">格數決定機會：例如大獎 3 格、小獎 17 格，即每次轉中大獎的機會是 3／20。數量留空代表不限；大獎送完後，大獎格會變灰並不會再轉中。</p>
      <label>大獎名稱<input name="grandName" maxlength="24"></label>
      <label>大獎格數<input name="grandSlots" type="number" min="0" max="36" step="1" required></label>
      <label>大獎數量<input name="grandStock" type="number" min="0" max="500" step="1" placeholder="不限"></label>
      <label>小獎名稱<input name="smallName" maxlength="24"></label>
      <label>小獎格數<input name="smallSlots" type="number" min="0" max="36" step="1" required></label>
      <label>小獎數量<input name="smallStock" type="number" min="0" max="500" step="1" placeholder="不限"></label>
      <label class="draw-wide">聖誕祝福（不中獎）格數<input name="blessingSlots" type="number" min="0" max="36" step="1" required></label>
      <button type="submit">儲存並重設轉盤</button>
    </form>
    <div class="draw-staff-actions"><button type="button" data-draw="undo">撤回上一次</button><button type="button" data-draw="lock">鎖定轉盤</button></div>
  </details>
</template>`;
  const svgNS = 'http://www.w3.org/2000/svg';
  const shortLabel = {grand: '大獎', small: '小獎', blessing: '祝福'};

  function start() {
    const section = root.document.getElementById('lucky-draw');
    if (!section) return;
    if (!section.querySelector('[data-draw="stage"]')) section.innerHTML = markup(section.dataset.headingLevel === '1' ? 1 : 2);
    const $ = name => section.querySelector('[data-draw="' + name + '"]');
    const stage = $('stage');
    const wheel = $('wheel');
    const spinButton = $('draw');
    const nextButton = $('next');
    const result = $('result');
    const status = $('status');
    const staffPanel = $('staff');
    const message = $('message');
    const station = root.FuLamStation;
    const reduceMotion = root.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let state = create(defaults);
    let storageOK = true;
    let busy = false;
    let turn = 0;

    try { state = load(root.localStorage); } catch { storageOK = false; }

    const unlocked = () => {
      try { return Number(root.sessionStorage.getItem(unlockKey)) > Date.now(); } catch { return false; }
    };
    const setUnlocked = on => {
      try {
        if (on) root.sessionStorage.setItem(unlockKey, String(Date.now() + unlockHours * 3600e3));
        else root.sessionStorage.removeItem(unlockKey);
      } catch { /* Locked by default. */ }
    };
    const say = text => { message.textContent = text; };
    function persist(next) {
      save(root.localStorage, next);
      state = next;
    }
    const prizeName = kind => kind === 'grand' ? state.config.grandName : kind === 'small' ? state.config.smallName : '聖誕祝福';
    const el = (name, attrs) => {
      const node = root.document.createElementNS(svgNS, name);
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
      return node;
    };

    function drawWheel() {
      const slots = layout(state.config);
      const n = slots.length;
      const r = 100;
      wheel.replaceChildren();
      let smallIndex = 0;
      slots.forEach((kind, i) => {
        const a0 = (i / n) * 2 * Math.PI;
        const a1 = ((i + 1) / n) * 2 * Math.PI;
        const p = a => [(r * Math.sin(a)).toFixed(3), (-r * Math.cos(a)).toFixed(3)];
        const [x0, y0] = p(a0);
        const [x1, y1] = p(a1);
        const off = !available(state, kind);
        const tone = kind === 'small' ? (smallIndex++ % 2 ? 'small-b' : 'small-a') : kind;
        const g = el('g', {class: 'wheel-slot slot-' + tone + (off ? ' is-off' : '')});
        g.append(el('path', {d: `M0 0L${x0} ${y0}A${r} ${r} 0 0 1 ${x1} ${y1}Z`}));
        const mid = ((i + 0.5) / n) * 360;
        const label = el('text', {x: r * 0.62, y: 0, transform: `rotate(${(mid - 90).toFixed(3)})`, 'text-anchor': 'middle', 'dominant-baseline': 'central'});
        label.textContent = off ? '已送出' : shortLabel[kind];
        if (n > 24) label.setAttribute('font-size', '8');
        g.append(label);
        wheel.append(g);
      });
      wheel.append(el('circle', {class: 'wheel-rim', r: r, cx: 0, cy: 0}));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * 2 * Math.PI;
        wheel.append(el('circle', {class: 'wheel-bulb', r: 2.2, cx: (r * Math.sin(a)).toFixed(3), cy: (-r * Math.cos(a)).toFixed(3)}));
      }
    }

    function renderBoard() {
      for (const kind of kinds) {
        const row = section.querySelector('.draw-prizes [data-kind="' + kind + '"]');
        const slots = state.config[kind + 'Slots'];
        row.hidden = slots === 0;
        row.querySelector('[data-name]').textContent = prizeName(kind);
        row.querySelector('[data-slots]').textContent = slots;
        const leftCell = row.querySelector('[data-left]');
        if (leftCell) {
          const n = left(state, kind);
          leftCell.textContent = n === null ? '不限' : n;
          leftCell.toggleAttribute('data-no-i18n', n !== null);
        }
        row.classList.toggle('is-gone', !available(state, kind));
      }
      $('spins').textContent = state.history.length;
      $('won').textContent = state.given.grand + state.given.small;
      $('grand-flag').textContent = state.config.grandSlots === 0 ? '' : available(state, 'grand') ? '大獎仍未送出，快來轉！' : '大獎已送出，小獎繼續送！';
    }

    function renderStage() {
      const open = unlocked();
      const empty = openSlots(state).length === 0;
      section.classList.toggle('is-open', open);
      spinButton.disabled = !open || empty || busy || !storageOK;
      if (!storageOK) status.textContent = '這個瀏覽器無法儲存抽獎紀錄，請工作人員檢查設定。';
      else if (!open) status.textContent = '只限攤位現場：完成攤位遊戲後，請工作人員開啟轉盤。';
      else if (busy) status.textContent = '轉緊……';
      else if (stage.dataset.state === 'open') status.textContent = '領獎後，請工作人員按「下一位」。';
      else if (empty) status.textContent = '獎品已全部送出，請工作人員重設。';
      else status.textContent = '準備好就按「轉！」，每人一次。';
    }

    function renderStaff() {
      const open = unlocked();
      staffPanel.replaceChildren();
      const tpl = root.document.getElementById(open ? 'lucky-staff-open' : station?.hasPin?.() ? 'lucky-staff-lock' : 'lucky-staff-setup');
      if (!tpl) return;
      staffPanel.append(tpl.content.cloneNode(true));
      if (open) {
        const settings = staffPanel.querySelector('[data-draw="settings"]');
        for (const field of ['grandName', 'grandSlots', 'grandStock', 'smallName', 'smallSlots', 'smallStock', 'blessingSlots']) {
          settings.elements[field].value = state.config[field] ?? '';
        }
        settings.onsubmit = event => {
          event.preventDefault();
          let next;
          try {
            next = create(Object.fromEntries(new FormData(settings)));
          } catch { say('格數合共要有 2 至 36 格；數量請填 0 至 500，或留空代表不限。'); return; }
          if (state.history.length && !root.confirm('儲存後會清空已轉紀錄並重新計算獎品數量，確定？')) return;
          try { persist(next); } catch { say('無法儲存，請檢查瀏覽器設定。'); return; }
          resetStage();
          say('轉盤設定已儲存。');
          renderAll();
        };
        staffPanel.querySelector('[data-draw="undo"]').onclick = () => {
          if (!state.history.length) { say('暫時未有抽獎紀錄。'); return; }
          if (!root.confirm('撤回上一次結果，並把獎品數量加回？')) return;
          try { persist(undo(state)); } catch { say('無法儲存，請檢查瀏覽器設定。'); return; }
          resetStage();
          say('已撤回上一次結果。');
          renderAll();
        };
        staffPanel.querySelector('[data-draw="lock"]').onclick = () => { setUnlocked(false); resetStage(); say('轉盤已鎖定。'); renderAll(); };
        return;
      }
      const form = staffPanel.querySelector('form');
      form.onsubmit = async event => {
        event.preventDefault();
        const pin = form.elements.pin;
        const value = pin.value;
        pin.value = '';
        if (!station) { say('無法載入工作人員設定，請重新整理。'); return; }
        try {
          if (!station.hasPin()) {
            if (!/^\d{4,8}$/.test(value)) { say('PIN 需要 4 至 8 位數字。'); return; }
            await station.setupPin(value);
          } else if (!await station.checkPin(value)) { say('工作人員 PIN 不正確。'); pin.focus(); return; }
        } catch { say('無法讀寫這個瀏覽器的紀錄。'); return; }
        setUnlocked(true);
        say('轉盤已開啟。');
        renderAll();
        spinButton.focus();
      };
    }

    function resetStage() {
      stage.dataset.state = 'ready';
      stage.removeAttribute('data-result');
      result.hidden = true;
      nextButton.hidden = true;
      spinButton.hidden = false;
    }

    function renderAll() { drawWheel(); renderBoard(); renderStage(); renderStaff(); }

    spinButton.addEventListener('click', () => {
      if (busy || !unlocked()) return;
      const out = spin(state, secureRandom);
      if (!out) return;
      try { persist(out.state); } catch { say('無法儲存，今次結果未有計算。'); return; }
      busy = true;
      say('');
      const n = layout(state.config).length;
      const width = 360 / n;
      const jitter = (secureRandom() - 0.5) * width * 0.7;
      const target = 360 - ((out.slot + 0.5) * width + jitter);
      const base = turn - (turn % 360);
      turn = base + (reduceMotion ? 360 : 360 * 6) + ((target % 360) + 360) % 360;
      wheel.classList.toggle('is-instant', !!reduceMotion);
      wheel.style.transform = 'rotate(' + turn.toFixed(2) + 'deg)';
      stage.dataset.state = 'spinning';
      renderStage();
      root.setTimeout(() => {
        busy = false;
        stage.dataset.state = 'open';
        stage.dataset.result = out.kind;
        $('result-label').textContent = out.kind === 'grand' ? '恭喜！你抽中大獎' : out.kind === 'small' ? '恭喜！你抽中小獎' : '多謝參與';
        $('result-name').textContent = prizeName(out.kind);
        $('result-note').textContent = out.kind === 'blessing' ? '今次未中獎，祝你聖誕快樂！' : '請向工作人員出示此畫面領獎。';
        const time = new Date().toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'});
        $('result-meta').textContent = '#' + state.history.length + ' · ' + time;
        result.hidden = false;
        spinButton.hidden = true;
        nextButton.hidden = false;
        drawWheel();
        renderBoard();
        renderStage();
        nextButton.focus();
      }, reduceMotion ? 450 : 5200);
    });
    nextButton.addEventListener('click', () => { resetStage(); renderStage(); spinButton.focus(); });

    renderAll();
  }

  if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', start);
  else start();
})(typeof window === 'undefined' ? globalThis : window);

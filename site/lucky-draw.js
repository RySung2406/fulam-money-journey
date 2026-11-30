/* Christmas lucky draw for the campus booth. The prize box lives on this browser only. */
(function (root) {
  'use strict';
  const storeKey = 'fulam.booth.lucky-draw.v1';
  const unlockKey = 'fulam.booth.lucky-draw.unlock.v1';
  const unlockHours = 10;
  const kinds = ['grand', 'small', 'blessing'];
  const defaults = Object.freeze({grand: 1, small: 9, blessing: 20, grandName: '聖誕大獎', smallName: '聖誕小禮物'});
  const limit = 500;

  function cleanName(value, fallback) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return text || fallback;
  }
  function config(input = {}) {
    const out = {};
    for (const kind of kinds) {
      const raw = input[kind] ?? defaults[kind];
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > limit) throw new Error('Invalid count: ' + kind);
      out[kind] = n;
    }
    if (out.grand + out.small + out.blessing < 1) throw new Error('Empty prize box');
    out.grandName = cleanName(input.grandName, defaults.grandName);
    out.smallName = cleanName(input.smallName, defaults.smallName);
    return out;
  }
  function create(input) {
    const c = config(input);
    return {version: 1, config: c, remaining: {grand: c.grand, small: c.small, blessing: c.blessing}, history: []};
  }
  function left(state) { return kinds.reduce((sum, kind) => sum + state.remaining[kind], 0); }
  function valid(state) {
    try {
      if (!state || state.version !== 1 || !Array.isArray(state.history)) return false;
      const c = config(state.config);
      return kinds.every(kind => {
        const n = state.remaining?.[kind];
        const drawn = state.history.filter(row => row?.kind === kind).length;
        return Number.isInteger(n) && n >= 0 && n + drawn === c[kind];
      });
    } catch { return false; }
  }
  /* Every ticket left in the box is equally likely, like a real lucky dip. */
  function draw(state, random) {
    const total = left(state);
    if (total < 1) return null;
    let pick = Math.floor(random() * total);
    if (!(pick >= 0)) pick = 0;
    if (pick >= total) pick = total - 1;
    let kind = kinds[0];
    for (const k of kinds) {
      if (pick < state.remaining[k]) { kind = k; break; }
      pick -= state.remaining[k];
    }
    const remaining = {...state.remaining, [kind]: state.remaining[kind] - 1};
    const row = {kind, at: new Date().toISOString()};
    return {state: {...state, remaining, history: [...state.history, row]}, kind};
  }
  function undo(state) {
    const last = state.history[state.history.length - 1];
    if (!last) return state;
    return {...state, remaining: {...state.remaining, [last.kind]: state.remaining[last.kind] + 1}, history: state.history.slice(0, -1)};
  }
  function load(storage) {
    try {
      const saved = JSON.parse(storage.getItem(storeKey));
      if (valid(saved)) return saved;
    } catch { /* Fall back to a fresh box. */ }
    return create(defaults);
  }
  function save(storage, state) { storage.setItem(storeKey, JSON.stringify(state)); }
  function secureRandom() {
    const value = new Uint32Array(1);
    root.crypto.getRandomValues(value);
    return value[0] / 4294967296;
  }

  root.FuLamLuckyDraw = {storeKey, unlockKey, defaults, kinds, config, create, left, valid, draw, undo, load, save, secureRandom};

  if (!root.document || typeof root.document.getElementById !== 'function') return;

  function start() {
    const section = root.document.getElementById('lucky-draw');
    if (!section) return;
    const $ = name => section.querySelector('[data-draw="' + name + '"]');
    const stage = $('stage');
    const drawButton = $('draw');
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

    function renderBoard() {
      for (const kind of kinds) {
        const row = section.querySelector('.draw-prizes [data-kind="' + kind + '"]');
        row.hidden = kind === 'blessing' && state.config.blessing === 0;
        row.querySelector('[data-name]').textContent = prizeName(kind);
        row.querySelector('[data-left]').textContent = state.remaining[kind];
        row.querySelector('[data-total]').textContent = state.config[kind];
        row.classList.toggle('is-gone', state.remaining[kind] === 0);
      }
      $('left').textContent = left(state);
      $('drawn').textContent = state.history.length;
      const grandStill = state.remaining.grand > 0;
      $('grand-flag').textContent = state.config.grand === 0 ? '' : grandStill ? '大獎仍在獎池中！' : '大獎已被抽出，小獎繼續送！';
    }

    function renderStage() {
      const open = unlocked();
      const empty = left(state) === 0;
      section.classList.toggle('is-open', open);
      drawButton.disabled = !open || empty || busy || !storageOK;
      if (!storageOK) status.textContent = '這個瀏覽器無法儲存抽獎紀錄，請工作人員檢查設定。';
      else if (!open) status.textContent = '只限攤位現場：完成攤位遊戲後，請工作人員開啟抽獎。';
      else if (stage.dataset.state === 'open') status.textContent = '領獎後，請工作人員按「下一位」。';
      else if (empty) status.textContent = '獎池已全部抽出，請工作人員重設。';
      else status.textContent = '準備好就按「抽獎」，每人一次。';
    }

    function renderStaff() {
      const open = unlocked();
      staffPanel.replaceChildren();
      const tpl = root.document.getElementById(open ? 'lucky-staff-open' : station?.hasPin?.() ? 'lucky-staff-lock' : 'lucky-staff-setup');
      if (!tpl) return;
      staffPanel.append(tpl.content.cloneNode(true));
      const form = staffPanel.querySelector('form');
      if (open) {
        const settings = staffPanel.querySelector('[data-draw="settings"]');
        for (const field of ['grand', 'small', 'blessing', 'grandName', 'smallName']) settings.elements[field].value = state.config[field];
        settings.onsubmit = event => {
          event.preventDefault();
          let next;
          try {
            next = create(Object.fromEntries(new FormData(settings)));
          } catch { say('請輸入 0 至 500 的整數，而且獎池最少要有一張。'); return; }
          if (state.history.length && !root.confirm('重設後會清空已抽紀錄，確定重設獎池？')) return;
          try { persist(next); } catch { say('無法儲存，請檢查瀏覽器設定。'); return; }
          resetStage();
          say('獎池已重設。');
          renderAll();
        };
        staffPanel.querySelector('[data-draw="undo"]').onclick = () => {
          if (!state.history.length) { say('暫時未有抽獎紀錄。'); return; }
          if (!root.confirm('撤回上一次抽獎，並把獎放回獎池？')) return;
          try { persist(undo(state)); } catch { say('無法儲存，請檢查瀏覽器設定。'); return; }
          resetStage();
          say('已撤回上一次抽獎。');
          renderAll();
        };
        staffPanel.querySelector('[data-draw="lock"]').onclick = () => { setUnlocked(false); resetStage(); say('抽獎已鎖定。'); renderAll(); };
        return;
      }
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
        say('抽獎已開啟。');
        renderAll();
        drawButton.focus();
      };
    }

    function resetStage() {
      stage.dataset.state = 'ready';
      stage.removeAttribute('data-kind');
      result.hidden = true;
      nextButton.hidden = true;
      drawButton.hidden = false;
    }

    function renderAll() { renderBoard(); renderStage(); renderStaff(); }

    drawButton.addEventListener('click', () => {
      if (busy || !unlocked()) return;
      const out = draw(state, secureRandom);
      if (!out) return;
      try { persist(out.state); } catch { say('無法儲存，今次抽獎未有計算。'); return; }
      busy = true;
      say('');
      stage.dataset.state = 'shaking';
      renderStage();
      root.setTimeout(() => {
        busy = false;
        stage.dataset.state = 'open';
        stage.dataset.kind = out.kind;
        $('result-label').textContent = out.kind === 'grand' ? '恭喜！你抽中大獎' : out.kind === 'small' ? '恭喜！你抽中小獎' : '多謝參與';
        $('result-name').textContent = prizeName(out.kind);
        const time = new Date().toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'});
        $('result-meta').textContent = '#' + state.history.length + ' · ' + time;
        $('result-note').textContent = out.kind === 'blessing' ? '今次未中獎，祝你聖誕快樂！' : '請向工作人員出示此畫面領獎。';
        result.hidden = false;
        drawButton.hidden = true;
        nextButton.hidden = false;
        renderBoard();
        renderStage();
        nextButton.focus();
      }, reduceMotion ? 350 : 1600);
    });
    nextButton.addEventListener('click', () => { resetStage(); renderStage(); drawButton.focus(); });

    renderAll();
  }

  if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', start);
  else start();
})(typeof window === 'undefined' ? globalThis : window);

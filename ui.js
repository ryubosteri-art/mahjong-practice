// ===== UI =====
(function () {
  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const WIND = k => MJ.NAMES[k];
  const KAN = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const TYPE_ICON = { human: '🙂', cpu: '🎲', cpu2: '🔥', claude: '✨', miai: '🧠', miaiA: '🧠', miaiC: '🧠', pxr: '⚡', epsilon: '🔷' };
  const TYPE_LABEL = { human: 'あなた', cpu: 'CPU 標準', cpu2: 'CPU 強め', claude: 'Claude', miai: 'MiaiB', miaiA: 'MiaiA', miaiC: 'MiaiC', pxr: 'pxr', epsilon: 'Epsilon' };
  // Miai の打ち方 (同じ AI で、順位ごとのボーナスだけが違う)。'miai' は、選べるようになる前からの記録・設定と同じ B
  const MIAI_BOT = { miaiA: 'A', miai: 'B', miaiC: 'C' }, MIAI_KEY = { A: 'miaiA', B: 'miai', C: 'miaiC' };
  const isMiai = t => Object.prototype.hasOwnProperty.call(MIAI_BOT, t);
  // 相手の名前。同じ相手が 2 人以上いるときだけ番号を付ける
  function nameSeats(seats) {
    const all = {}, cnt = {};
    for (const p of seats) all[p.type] = (all[p.type] || 0) + 1;
    for (const p of seats) if (p.type !== 'human') { cnt[p.type] = (cnt[p.type] || 0) + 1; p.name = TYPE_LABEL[p.type] + (all[p.type] > 1 ? '①②③'[cnt[p.type] - 1] : ''); }
  }

  // ---------- Miai (Web Worker で推論) ----------
  const AI_CACHE = window.AIData ? AIData.CACHE : 'mj-ai-v1';
  const aiFetch = url => window.AIData ? AIData.fetch(url) : fetch(url);
  // Miai を動かす Web Worker の集まり。席ごとに別のワーカーに割り振って並列に考えさせる
  const MiaiWorker = {
    ws: [], n: 0, wait: {}, bytes: null, next: 0,
    size() {
      const hc = navigator.hardwareConcurrency || 2, mem = navigator.deviceMemory || 8;
      return Math.max(1, Math.min(4, hc, mem <= 4 ? 2 : 4));
    },
    call(w, msg) {
      if (w.dead) return Promise.reject(new Error('Miai worker error'));
      return new Promise((res, rej) => { const id = ++this.n; this.wait[id] = { res, rej, w }; w.postMessage(Object.assign({ id }, msg)); });
    },
    async fetchBytes(url, onProgress) {
      if (window.AIData) return AIData.bytes(url, onProgress);
      const res = await fetch(url);
      if (!res.ok) throw new Error(url + ' を読み込めません (' + res.status + ')');
      return new Uint8Array(await res.arrayBuffer());
    },
    // mode: '4p' (四人麻雀) / '3p' (三人麻雀)。モデルが違うので、切り替えたらワーカーを作り直す
    // 読み込みに失敗したら全部捨てて、次はまっさらな状態から読み直す
    hardReset() { this.ws.forEach(w => w.terminate()); this.ws = []; this.next = 0; this.bytes = null; this.mode = null; for (const id in this.wait) { this.wait[id].rej(new Error('reset')); delete this.wait[id]; } },
    async load(want, onProgress, mode = '4p') {
      const n = Math.min(want, this.size());
      if (this.mode !== mode) { this.ws.forEach(w => w.terminate()); this.ws = []; this.next = 0; if (this.bytes) this.bytes.model = null; this.mode = mode; }
      if (this.ws.length >= n) return;
      if (!this.bytes) this.bytes = { wasm: await this.fetchBytes(new URL('mikiri.wasm', location.href).href), model: null };
      if (!this.bytes.model) this.bytes.model = await this.fetchBytes(new URL(`models/riichi-${mode}-2613.safetensors`, location.href).href, onProgress);
      while (this.ws.length < n) {
        const w = new Worker('miai-worker.js' + (window.APP_VER ? '?v=' + window.APP_VER : ''));
        w.onmessage = ({ data }) => { const p = this.wait[data.id]; if (!p) return; delete this.wait[data.id]; data.ok ? p.res(data) : p.rej(new Error(data.error)); };
        // 部品 (miai-worker.js・miai.js) を読み込めないときや、途中で止まったときは、待ち続けずに失敗にする
        w.onerror = e => { w.dead = true; for (const id in this.wait) if (this.wait[id].w === w) { this.wait[id].rej(new Error(e.message || 'Miai worker error')); delete this.wait[id]; } };
        try { await this.call(w, { op: 'load', wasm: this.bytes.wasm, model: this.bytes.model }); } catch (e) { w.terminate(); throw e; }
        this.ws.push(w);
      }
    },
    backend() {
      return {
        session: async (seat, eastOnly, bot, near) => {
          const w = near ? near.w : this.ws[this.next++ % this.ws.length];
          const sid = (await this.call(w, { op: 'session', seat, eastOnly, bot, topK: 6 })).sid;
          return { w, sid };
        },
        feed: async (h, events) => (await this.call(h.w, { op: 'feed', sid: h.sid, events })).result
      };
    },
    async reset() { this.next = 0; await Promise.all(this.ws.map(w => this.call(w, { op: 'reset' }))); }
  };
  // ---------- pxr (Web Worker で推論。3 席とも 1 つのワーカーで順番に考える) ----------
  const PxrWorker = {
    w: null, n: 0, wait: {}, loading: null, onProgress: null,
    call(msg) {
      return new Promise((res, rej) => { const id = ++this.n; this.wait[id] = { res, rej }; this.w.postMessage(Object.assign({ id }, msg)); });
    },
    load(onProgress) {
      this.onProgress = onProgress;
      if (!this.loading) {
        this.w = new Worker('pxr-worker.js' + (window.APP_VER ? '?v=' + window.APP_VER : ''));
        this.w.onmessage = ({ data }) => {
          if (data.progress != null) { this.onProgress && this.onProgress(data.progress); return; }
          const p = this.wait[data.id]; if (!p) return; delete this.wait[data.id]; data.ok ? p.res(data) : p.rej(new Error(data.error));
        };
        this.w.onerror = e => { for (const id in this.wait) { this.wait[id].rej(new Error(e.message || 'pxr worker error')); delete this.wait[id]; } };
        this.loading = this.call({ op: 'load' }).catch(e => { this.loading = null; this.w.terminate(); throw e; });
      }
      return this.loading;
    },
    client() {
      return {
        decide: async (game, seat, lines, legal, drawn) => (await this.call({ op: 'decide', game, seat, lines, legal, drawn })).k,
        advise: async (game, seat, lines, legal, drawn) => { const r = await this.call({ op: 'advise', game, seat, lines, legal, drawn }); return { k: r.k, logits: r.logits }; }
      };
    }
  };
  // Epsilon-Prism (四人麻雀) を動かす Web Worker
  const EpsWorker = {
    w: null, n: 0, wait: {}, loading: null, onProgress: null,
    call(msg) { return new Promise((res, rej) => { const id = ++this.n; this.wait[id] = { res, rej }; this.w.postMessage(Object.assign({ id }, msg)); }); },
    mode: '4p',
    load(onProgress, mode = '4p') {
      this.onProgress = onProgress; this.mode = mode;
      if (!this.w) {
        this.w = new Worker('epsilon-worker.js' + (window.APP_VER ? '?v=' + window.APP_VER : ''));
        this.w.onmessage = ({ data }) => {
          if (data.progress != null) { this.onProgress && this.onProgress(data.progress); return; }
          const p = this.wait[data.id]; if (!p) return; delete this.wait[data.id]; data.ok ? p.res(data) : p.rej(new Error(data.error));
        };
        this.w.onerror = e => { for (const id in this.wait) { this.wait[id].rej(new Error(e.message || 'epsilon worker error')); delete this.wait[id]; } };
      }
      return this.call({ op: 'load', mode }).catch(e => { this.w.terminate(); this.w = null; throw e; });
    },
    client() { const mode = this.mode; return { decide: async state => (await this.call({ op: 'decide', state, mode })).k, advise: async state => { const r = await this.call({ op: 'advise', state, mode }); return { k: r.k, scores: r.scores }; } }; }
  };
  const MB = window.MiaiBridge;
  const CPU_WAIT = { 1: 1600, 2: 1000, 3: 550, 4: 250, 5: 0 };
  // CPUの速さはバーで 1〜5 の間を細かく選べる。間の値は前後の段階の待ち時間をなめらかにつなぐ
  const waitOf = lv => { lv = Math.min(5, Math.max(1, +lv || 3)); const i = Math.floor(lv); return i >= 5 ? 0 : Math.round(CPU_WAIT[i] + (CPU_WAIT[i + 1] - CPU_WAIT[i]) * (lv - i)); };
  const speedName = lv => lv >= 5 ? '最速' : ['とても遅い', '遅い', '普通', '速い'][Math.min(3, Math.max(0, Math.round(lv) - 1))];
  // 最近の Miai の考える時間(手番ごと)。目標時間を「たいていの手番で考え終わる長さ」に合わせる
  const MIAI_T = [];
  function paceTarget(type) {
    const ms = waitOf(S.speedLv);
    if (!isMiai(type) || S.speedLv >= 5 || MIAI_T.length < 4) return ms;
    const s = MIAI_T.slice().sort((a, b) => a - b), p75 = s[Math.floor(s.length * 0.75)];
    return Math.max(ms, Math.min(p75, 2500));
  }
  // Miai の推奨手を画面用にまとめる
  function miaiView(r, bot) {
    if (!r || !r.top_k || !r.top_k.length) return null;
    const list = r.top_k.filter(c => c.prob >= 0.005).slice(0, 5).map(c => ({ label: MB.label(MJ, c), prob: c.prob, d: MB.discardOf(c), type: (c.mjai || {}).type }));
    return list.length ? { list, best: list[0], src: 'Miai' + (bot || 'B') } : null;
  }
  // pxr の推奨手を画面用にまとめる
  function pxrView(r) {
    if (!r || !r.list || !r.list.length) return null;
    const list = r.list.filter(c => c.prob >= 0.005).slice(0, 5);
    return list.length ? { list, best: list[0], src: 'pxr' } : null;
  }

  // Epsilon の推奨手: 確率ではなく評価点なので、1 位との差 (×1000) を出す
  function epsView(r) {
    if (!r || !r.list || !r.list.length) return null;
    const top = r.list[0].score;
    const list = r.list.slice(0, 5).map(c => Object.assign({}, c, { diff: (c.score - top) * 1000 }));
    return { list, best: list[0], src: 'Epsilon', diff: true };
  }
  // 推奨手の数字の書き方 (Miai・pxr は確率、Epsilon は 1 位との差)
  const advNum = (M, c, i) => M.diff ? (i === 0 ? '最善' : c.diff > -0.05 ? '差 ≒0' : '差 ' + c.diff.toFixed(1)) : Math.round(c.prob * 100) + '%';
  const advBar = (M, c) => M.diff ? Math.max(2, Math.round(100 * Math.exp(c.diff / 5))) : Math.max(2, Math.round(c.prob * 100));

  // 理・鳴・和・切・北のボタン。雀魂と同じで、1局ごとに「理だけ ON」に戻す
  const autoDefault = () => ({ sort: true, nocall: false, win: false, tsumogiri: false, kita: false });
  const S = {
    G: null, me: 0, pending: null, reveal: false, hint: true, tilt: true, dcor: true, waits: true, same: true, hov: null, sfx: true, tap2: true, lift: null,
    // 雀魂風の切り替え: 理牌・鳴きなし・自動和了・自動ツモ切り・自動北抜き
    auto: autoDefault(), handOrder: null,
    freq: 'every', tier: 'quick', oppTier: 'quick',
    sample: null, sampleOK: false, adviceCtl: null, adviceKey: '',
    resultWait: null, convo: [], speedLv: 3, log: [], analysis: null, riichiMode: false, chiPick: false, kanPick: false
  };
  // AI のデータ (Miai/pxr のモデルなど) は端末の Cache Storage に保存して、2回目からはそこから読む。
  // 中身を差し替えるときは AI_CACHE の名前の数字を上げる (古いものは自動で消す)
  // 入れ替えた古い Miai のデータも消す (端末の容量を空ける)
  try { if (window.caches) caches.open(AI_CACHE).then(c => c.keys().then(ks => ks.filter(k => /\/models\/riichi-[34]p-2612\.safetensors$/.test(k.url)).forEach(k => c.delete(k)))).catch(() => { }); } catch (e) { }
  try { if (window.caches) caches.keys().then(ks => ks.filter(k => k.startsWith('mj-ai-') && k !== AI_CACHE).forEach(k => caches.delete(k))).catch(() => { }); } catch (e) { }
  let S_setup0 = null;
  try { const sv = JSON.parse(localStorage.getItem('mj-settings') || '{}'); S_setup0 = sv.setup || null; if (sv.reveal) S.reveal = true; Object.assign(S, { freq: sv.freq || S.freq, tier: sv.tier || S.tier, hint: sv.hint ?? S.hint, speedLv: sv.speedLv || S.speedLv, tilt: sv.tilt !== false, dcor: sv.dcor !== false, waits: sv.waits !== false, same: sv.same !== false, sfx: sv.sound !== false, tap2: sv.tap2 ?? true, players: sv.players === 3 ? 3 : 4, rule: sv.rule === 'tenhou' ? 'tenhou' : 'majsoul' }); } catch (e) { }
  // 2タップで打牌: 指で操作する端末 (スマホ・タブレット) だけで選べる。PC はマウスを乗せると牌が上がり、1クリックで切る (雀魂の PC 版と同じ)
  const TOUCH = (() => { try { return matchMedia('(hover: none)').matches; } catch (e) { return false; } })();
  const tap2On = () => TOUCH && !!S.tap2;
  const saveSettings = () => { try { localStorage.setItem('mj-settings', JSON.stringify({ freq: S.freq, tier: S.tier, hint: S.hint, speedLv: S.speedLv, tilt: S.tilt, dcor: !!S.dcor, waits: !!S.waits, same: !!S.same, sound: !!S.sfx, tap2: !!S.tap2, players: S.players, rule: S.rule, setup: S.setup || S_setup0, reveal: !!S.reveal })); } catch (e) { } };

  // ---------- 牌 ----------
  // 筒子・索子は SVG で絵柄を描く (viewBox 30x40)
  const FACE = {};
  const PIN_POS = [
    [[15, 20, 11.5, 'o']],
    [[15, 11, 6, 'g'], [15, 29, 6, 'b']],
    [[7.5, 8.5, 5, 'b'], [15, 20, 5, 'r'], [22.5, 31.5, 5, 'g']],
    [[9, 11, 5.3, 'b'], [21, 11, 5.3, 'g'], [9, 29, 5.3, 'g'], [21, 29, 5.3, 'b']],
    [[8.5, 9, 4.8, 'b'], [21.5, 9, 4.8, 'g'], [15, 20, 4.8, 'r'], [8.5, 31, 4.8, 'g'], [21.5, 31, 4.8, 'b']],
    [[9, 8, 4.5, 'g'], [21, 8, 4.5, 'g'], [9, 21.5, 4.5, 'r'], [21, 21.5, 4.5, 'r'], [9, 32.5, 4.5, 'r'], [21, 32.5, 4.5, 'r']],
    [[6.5, 5.5, 3.8, 'g'], [15, 9, 3.8, 'g'], [23.5, 12.5, 3.8, 'g'], [9.5, 22.5, 4.2, 'r'], [20.5, 22.5, 4.2, 'r'], [9.5, 33, 4.2, 'r'], [20.5, 33, 4.2, 'r']],
    [[9.5, 6.5, 3.9, 'b'], [20.5, 6.5, 3.9, 'b'], [9.5, 15.5, 3.9, 'b'], [20.5, 15.5, 3.9, 'b'], [9.5, 24.5, 3.9, 'b'], [20.5, 24.5, 3.9, 'b'], [9.5, 33.5, 3.9, 'b'], [20.5, 33.5, 3.9, 'b']],
    [[6.5, 8, 4, 'b'], [15, 8, 4, 'b'], [23.5, 8, 4, 'b'], [6.5, 20, 4, 'r'], [15, 20, 4, 'r'], [23.5, 20, 4, 'r'], [6.5, 32, 4, 'g'], [15, 32, 4, 'g'], [23.5, 32, 4, 'g']]
  ];
  const SOU_POS = [
    null,
    [[15, 11, 'g'], [15, 29, 'b']],
    [[15, 11, 'g'], [9, 29, 'g'], [21, 29, 'g']],
    [[9, 11, 'g'], [21, 11, 'b'], [9, 29, 'b'], [21, 29, 'g']],
    [[8, 11, 'g'], [22, 11, 'b'], [15, 20, 'r'], [8, 29, 'b'], [22, 29, 'g']],
    [[7, 11, 'g'], [15, 11, 'g'], [23, 11, 'g'], [7, 29, 'b'], [15, 29, 'b'], [23, 29, 'b']],
    [[15, 7, 'r', 10], [7, 21, 'g', 10.5], [15, 21, 'g', 10.5], [23, 21, 'g', 10.5], [7, 33, 'b', 10.5], [15, 33, 'b', 10.5], [23, 33, 'b', 10.5]],
    [[4.8, 11, 'g', 0, 12], [11.6, 11, 'g', 0, -12], [18.4, 11, 'g', 0, 12], [25.2, 11, 'g', 0, -12], [4.8, 29, 'b', 0, -12], [11.6, 29, 'b', 0, 12], [18.4, 29, 'b', 0, -12], [25.2, 29, 'b', 0, 12]],
    [[7, 7, 'g', 10.5], [15, 7, 'r', 10.5], [23, 7, 'g', 10.5], [7, 20, 'b', 10.5], [15, 20, 'r', 10.5], [23, 20, 'b', 10.5], [7, 33, 'g', 10.5], [15, 33, 'r', 10.5], [23, 33, 'g', 10.5]]
  ];
  function pinSVG(n, red) {
    if (n === 0) return `<circle cx="15" cy="20" r="12" class="fg"/><circle cx="15" cy="20" r="9.6" class="ft"/><circle cx="15" cy="20" r="8.2" class="fb"/><circle cx="15" cy="20" r="5.6" class="ft"/><circle cx="15" cy="20" r="4.2" class="fr"/><circle cx="15" cy="20" r="1.6" class="ft"/>`
      + [0, 45, 90, 135, 180, 225, 270, 315].map(d => `<circle cx="${(15 + 6.9 * Math.cos(d * Math.PI / 180)).toFixed(2)}" cy="${(20 + 6.9 * Math.sin(d * Math.PI / 180)).toFixed(2)}" r=".7" class="ft"/>`).join('');
    return PIN_POS[n].map(([x, y, r, c]) => { const cl = red ? 'r' : c; return `<circle cx="${x}" cy="${y}" r="${r}" class="f${cl}"/><circle cx="${x}" cy="${y}" r="${(r * .58).toFixed(2)}" class="ft"/><circle cx="${x}" cy="${y}" r="${(r * .28).toFixed(2)}" class="f${cl}"/>`; }).join('');
  }
  function stick(x, y, c, h = 13, rot = 0) {
    const t = y - h / 2;
    return `<g transform="rotate(${rot} ${x} ${y})"><rect x="${x - 2.6}" y="${t}" width="5.2" height="${h}" rx="2.2" class="f${c}"/><rect x="${x - 2.6}" y="${y - .5}" width="5.2" height="1" class="ft"/><rect x="${x - .5}" y="${t + 1.2}" width="1" height="${h / 2 - 2}" class="ft" opacity=".55"/><rect x="${x - .5}" y="${y + .9}" width="1" height="${h / 2 - 2}" class="ft" opacity=".55"/></g>`;
  }
  function souSVG(n, red) {
    if (n === 0) {
      // 一索: 鳥
      return `<path d="M15 25 C8 30 5 36 6 39 C10 36 12 33 15 30 C18 33 20 36 24 39 C25 36 22 30 15 25Z" class="fb"/>
        <path d="M15 27 C11 31 10 35 11 38 C13 35 14 33 15 31 C16 33 17 35 19 38 C20 35 19 31 15 27Z" class="fr"/>
        <ellipse cx="15" cy="21" rx="6.2" ry="7.5" class="fg"/><ellipse cx="15" cy="22.5" rx="3" ry="4.5" class="ft" opacity=".5"/>
        <circle cx="15" cy="11" r="4.3" class="fg"/><circle cx="16.4" cy="10.2" r="1.1" class="ft"/><circle cx="16.6" cy="10.2" r=".5" class="fk"/>
        <path d="M18.8 11 L23 12.2 L18.8 13.2Z" class="fy"/><path d="M13 7.2 C12.5 4 14 2.5 15.5 2 C15 3.5 16.5 4.5 15.8 7Z" class="fr"/>`;
    }
    return SOU_POS[n].map(([x, y, c, h, rot]) => stick(x, y, red ? 'r' : c, h || 13, rot || 0)).join('');
  }
  function faceSVG(k, red) {
    const key = k + (red ? 'r' : '');
    if (!FACE[key]) {
      const n = k % 9, inner = k < 18 ? pinSVG(n, red) : souSVG(n, red);
      FACE[key] = `<svg class="face" viewBox="0 0 30 40" aria-hidden="true">${inner}</svg>`;
    }
    return FACE[key];
  }
  // 牌の絵柄: FluffyStuff/riichi-mahjong-tiles (CC0, パブリックドメイン)
  const HONOR_FILE = ['Ton', 'Nan', 'Shaa', 'Pei', 'Haku', 'Hatsu', 'Chun'];
  function tileFile(k, red) {
    if (k >= 27) return HONOR_FILE[k - 27];
    return ['Man', 'Pin', 'Sou'][Math.floor(k / 9)] + (k % 9 + 1) + (red ? '-Dora' : '');
  }
  function tileHTML(id, cls = '', attrs = '') {
    if (id == null || id < 0) return `<span class="t back ${cls}" ${attrs}></span>`;
    const k = id >> 2, red = MJ.isRed(id);
    const suit = k < 27 ? ' s-' + 'mps'[Math.floor(k / 9)] : ' hon h' + k;
    const dora = S.doraNow && (red || S.doraNow.has(k)) && !/\bmini\b|\bsm\b/.test(cls) ? ' dora' : '';
    if (id === S.winTile && !/\bwint\b/.test(cls)) cls += ' wint'; // 「卓を見る」のとき、卓の上の和了牌にも赤い枠
    return `<span data-k="${k}" class="t fi${suit}${red ? ' red' : ''}${dora} ${cls}" ${attrs} title="${MJ.tileName(id)}"><img class="fimg" src="tiles/${tileFile(k, red)}.svg" alt="${MJ.tileName(id)}" draggable="false"></span>`;
  }
  window.__tileHTML = tileHTML;
  // 牌の絵柄 (tiles/*.svg) の読み込みに失敗したら、少し待って読み直す (読み直さないと白い牌のままになる)
  document.addEventListener('error', e => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('fimg')) return;
    const n = (+img.dataset.retry || 0) + 1; if (n > 6) return;
    img.dataset.retry = n;
    setTimeout(() => { if (img.isConnected) img.src = img.src.split('?')[0] + '?r=' + n; }, 500 * 2 ** Math.min(n, 5));
  }, true);
  // 牌の絵柄を最初に全部読んでおく (回線が遅いと、初めて出た牌が読み終わるまで白く見えるため)。読んだ絵は持ち続けて、対局中は通信しない
  const tilePics = [];
  const preloadTiles = () => {
    const names = Array.from({ length: 34 }, (_, k) => tileFile(k)).concat([4, 13, 22].map(k => tileFile(k, true)));
    names.forEach((f, i) => {
      let tries = 0;
      const load = () => { const img = tilePics[i] = new Image(); img.onerror = () => { if (++tries <= 6) setTimeout(load, 500 * 2 ** Math.min(tries, 5)); }; img.src = `tiles/${f}.svg`; };
      load();
    });
  };
  // ページを開くのを遅らせないよう、操作できるようになってから読み始める
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', preloadTiles, { once: true }); else preloadTiles();
  const kindHTML = (k, cls = '') => tileHTML(k * 4 + 3, cls);
  const kindsText = ks => ks.map(k => MJ.NAMES[k]).join(' ');

  // ---------- 表示ヘルパー ----------
  // 席の見た目の位置: 0自分 1下家(右) 2対面(上) 3上家(左)。三麻は対面が空席で、2 人目は上家(左)
  const NP = () => (S.G && S.G.n) || 4;
  const posOf = raw => NP() === 3 && raw === 2 ? 3 : raw;
  const rel = s => posOf((s - S.me + NP()) % NP());
  const RELNAME = ['自分', '下家', '対面', '上家'];
  function seatLabel(s) { const G = S.G; return `${WIND(G.seatWind(s))}家 ${G.players[s].name}`; }
  function addLog(text, cls = '') { S.log.push({ text, cls }); if (S.log.length > 200) S.log.shift(); renderLog(); }

  const yk = (inner, cls = '') => `<span class="yk ${cls}">${inner}</span>`;
  function meldHTML(m, owner) {
    if (m.type === 'ankan') return `<span class="meld">${tileHTML(-1)}${tileHTML(m.tiles[1])}${tileHTML(m.tiles[2])}${tileHTML(-1)}</span>`;
    const r = posOf((m.from - owner + NP()) % NP()); // 1下家 2対面 3上家
    const tiles = m.tiles.filter(id => id !== m.called && id !== m.added);
    const calledEl = m.added != null ? yk(tileHTML(m.added) + tileHTML(m.called), 'dbl') : yk(tileHTML(m.called));
    const parts = tiles.map(id => tileHTML(id));
    const pos = r === 3 ? 0 : r === 2 ? 1 : parts.length;
    parts.splice(pos, 0, calledEl);
    return `<span class="meld">${parts.join('')}</span>`;
  }
  function riverHTML(s) {
    const h = S.G.h, P = h.P[s], rows = [];
    P.river.forEach((r, i) => {
      const last = h.last && h.last.seat === s && i === P.river.length - 1 ? ' last' : '';
      const el = tileHTML(r.id, (r.called ? 'gone ' : '') + (r.tsumogiri ? 'tg' : '') + last);
      (rows[Math.min(3, Math.floor(i / 6))] = rows[Math.min(3, Math.floor(i / 6))] || []).push(r.riichi ? yk(el) : el);
    });
    return rows.map(r => `<div class="rrow">${r.join('')}</div>`).join('');
  }
  // 相手の手牌を表にするか: 「他家の手牌を公開」か、「卓を見る」で倒した人 (和了した人・流局で聴牌していた人)
  const handOpen = s => !!(S.reveal || (S.laid && S.laid.includes(s)));
  function layerHTML(s) {
    const G = S.G, h = G.h, P = h.P[s], p = G.players[s], r = rel(s);
    const turn = h.turn === s ? ' turn' : '';
    const stick = P.riichi ? '<span class="stick" title="立直"></span>' : '';
    let edge = '';
    if (r !== 0) {
      const ids = P.hand.slice();
      const showDrawn = P.drawn != null && h.turn === s && ids.includes(P.drawn);
      const body = showDrawn ? ids.filter(id => id !== P.drawn) : ids;
      const t = id => handOpen(s) ? tileHTML(id) : tileHTML(-1);
      edge = `<div class="edge"><span class="hand-s">${body.map(t).join('')}${showDrawn ? `<span class="dgap"></span>${t(P.drawn)}` : ''}</span><span class="melds-s">${P.melds.map(m => meldHTML(m, s)).join('')}${kitaHTML(P)}</span></div>`;
    }
    return `<div class="layer r${r}">
      <div class="plate${turn}"><span class="wind">${WIND(G.seatWind(s))}</span><span class="pn">${s === S.me ? '' : (TYPE_ICON[p.type] || '') + ' '}${esc(p.name)}</span><span class="sc">${p.score.toLocaleString()}</span>${stick}</div>
      <div class="riv">${riverHTML(s)}</div>${edge}</div>`;
  }
  // 抜いた北 (三麻)
  function kitaHTML(P) { return P.kita && P.kita.length ? `<span class="meld kita" title="抜きドラ ${P.kita.length}枚">${P.kita.map(id => tileHTML(id)).join('')}</span>` : ''; }
  function centerHTML() {
    const G = S.G, h = G.h;
    const inds = [0, 1, 2, 3, 4].map(i => tileHTML(i < h.doraCount ? h.doraInds[i] : -1)).join('');
    return `<div class="cbox">
      <div class="rname">${G.roundName()}</div>
      <div class="rmeta">${G.honba}本場 ・ 供託${G.kyotaku}</div>
      <div class="inds" title="ドラ表示牌">${inds}</div>
      <div class="wall">残り <b>${h.wall.length}</b></div>
    </div>`;
  }

  // 立体表示用: 卓の状態を three.js 側に渡す形にまとめる
  function snap3d() {
    const G = S.G, h = G.h, seats = [];
    for (let raw = 0; raw < G.n; raw++) {
      const s = (S.me + raw) % G.n, P = h.P[s], p = G.players[s], r = posOf(raw);
      const river = P.river.map((x, i) => ({ id: x.id, riichi: !!x.riichi, called: !!x.called, tg: !!x.tsumogiri, last: !!(h.last && h.last.seat === s && i === P.river.length - 1) }));
      let hand = P.hand.slice(), drawn = false, pull = -1, riv = river;
      if (P.drawn != null && h.turn === s && hand.includes(P.drawn)) { hand = hand.filter(id => id !== P.drawn).concat([P.drawn]); drawn = true; }
      // 打牌の直前の手牌を少しだけ見せる (どこから切ったか = 手出し / ツモ切り が分かるように)
      if (S.pull && S.pull.seat === s) { hand = S.pull.hand; drawn = S.pull.drawnSep; pull = S.pull.idx; riv = river.slice(0, -1); }
      const melds = P.melds.map(m => {
        if (m.type === 'ankan') return { tiles: [{ id: m.tiles[0], down: true }, { id: m.tiles[1] }, { id: m.tiles[2] }, { id: m.tiles[3], down: true }] };
        const rr = posOf((m.from - s + G.n) % G.n), rest = m.tiles.filter(id => id !== m.called && id !== m.added).map(id => ({ id }));
        const called = { id: m.called, side: true, stack: m.added != null ? m.added : null };
        rest.splice(rr === 3 ? 0 : rr === 2 ? 1 : rest.length, 0, called);
        return { tiles: rest };
      });
      if (P.kita && P.kita.length) melds.push({ tiles: P.kita.map(id => ({ id })) }); // 抜いた北は鳴きの横に表向きで
      seats.push({ r, wind: WIND(G.seatWind(s)), name: p.name, icon: TYPE_ICON[p.type] || '', type: p.type, score: p.score, turn: h.turn === s, riichi: !!P.riichi, river: riv, hand, drawn, pull, melds: r === 0 ? [] : melds, show: handOpen(s) });
    }
    const dora = []; for (let i = 0; i < h.doraCount; i++) dora.push(h.doraInds[i]);
    return { round: G.roundName(), honba: G.honba, kyotaku: G.kyotaku, wall: h.wall.length, dora, doraKinds: doraKinds(), seats, win: S.winTile ?? null };
  }
  // 効果音: 打牌は合成した「パチッ」を 3 種類 (毎回少しずつ違う音に)、立直は「シュッ＋強打」、和了は「手牌を倒すパタパタ」、鳴き・カン・北抜きは「シュッ＋カチッ」、押せるボタンが出たお知らせは「コンッ」。iPhone は画面を触ったときに音を許可する決まりがあるので、そのときに準備する
  const Sfx = {
    ctx: null, bufs: null, extra: {}, loading: null, extraLoading: null, i: 0, VOL: 0.35, last: 0, waiting: null, unlocked: false,
    // 音のファイルは、効果音が ON ならページを開いた時点で読み込んでおく (第一打牌に間に合うように)。
    // 読み込みと準備はタップ前でもできる。音を出すのだけはタップが必要 (iPhone の決まり)
    prepare() {
      if (!S.sfx) return;
      try {
        if (!this.ctx) { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; this.ctx = new AC(); }
        const get = name => fetch('sound/' + name + '.wav' + (window.APP_VER ? '?v=' + window.APP_VER : '')).then(r => r.arrayBuffer()).then(b => new Promise((ok, ng) => this.ctx.decodeAudioData(b, ok, ng)));
        if (!this.loading) this.loading = Promise.all([1, 2, 3].map(n => get('discard' + n))).then(b => { this.bufs = b; this.flush(); }).catch(() => { this.loading = null; });
        if (!this.extraLoading) this.extraLoading = Promise.all(['riichi', 'win', 'call', 'alert'].map(k => get(k).then(buf => { this.extra[k] = buf; }))).catch(() => { this.extraLoading = null; });
      } catch (e) { }
    },
    // 止まっていたら動かし直す。iPhone はほかのアプリに切り替えると「中断 (interrupted)」になるので、それも含めて戻す
    wake(gesture) {
      if (!S.sfx) return;
      this.prepare();
      const c = this.ctx; if (!c) return;
      try {
        if (c.state !== 'running') c.resume().catch(() => { });
        // タップの中で無音を 1 回鳴らすと、iPhone で音が出せる状態になる
        if (gesture && !this.unlocked) { const b = c.createBuffer(1, 1, 22050), src = c.createBufferSource(); src.buffer = b; src.connect(c.destination); src.start(); this.unlocked = true; }
      } catch (e) { }
    },
    // 準備が間に合わなかった音は、1 秒以内に準備できたらその場で鳴らす
    flush() { const w = this.waiting; this.waiting = null; if (w && performance.now() - w.t < 1000) this.play(w.kind); },
    play(kind) {
      if (!S.sfx) return;
      if (!this.ctx || !this.bufs) { this.prepare(); this.waiting = { kind, t: performance.now() }; return; }
      if ((kind === 'call' || kind === 'alert') && !this.extra[kind]) return; // まだ読めていない: 打牌の音で代わりに鳴らすと紛らわしい
      const buf = kind && this.extra[kind] || this.bufs[this.i++ % this.bufs.length];
      try {
        if (this.ctx.state !== 'running') this.ctx.resume().catch(() => { });
        const src = this.ctx.createBufferSource(), g = this.ctx.createGain();
        src.buffer = buf; g.gain.value = this.VOL * (kind === 'alert' ? 1.26 : 1); // お知らせは打牌より丸い音で小さく聞こえるので、+2dB
        src.connect(g); g.connect(this.ctx.destination);
        // お知らせは、直前の打牌などの音と重ならないように少しずらす
        const now = this.ctx.currentTime, at = kind === 'alert' ? Math.max(now, this.last + 0.2) : now;
        src.start(at); this.last = at;
      } catch (e) { }
    },
  };
  // 押せるボタン (ロン・ポン・チー・カン・ツモ・立直・北抜き・九種九牌) が出たときのお知らせ。
  // 見送ったまま出続けているカン・北抜き・立直は、毎巡は鳴らさない (新しく出たときと、また北をツモったときだけ)
  function alertChoice({ type, opts: o }) {
    if (type === 'call') return Sfx.play('alert');
    const now = [...o.ankan.map(k => 'a' + k), ...o.kakan.map(k => 'k' + k)];
    if (o.kita) now.push('kita'); if (o.riichi.length) now.push('riichi');
    const prev = S.alerted || [], fresh = now.some(k => !prev.includes(k));
    S.alerted = now;
    if (fresh || o.tsumo || o.kyuushu || (o.kita && o.drawn != null && o.drawn >> 2 === 30)) Sfx.play('alert');
  }
  for (const ev of ['pointerdown', 'touchend', 'keydown']) addEventListener(ev, () => Sfx.wake(true), { capture: true });
  // ページに戻ってきたとき (アプリの切り替え・タブの切り替え・戻るボタン) にも動かし直す
  document.addEventListener('visibilitychange', () => { if (!document.hidden) Sfx.wake(false); });
  addEventListener('pageshow', () => Sfx.wake(false));
  addEventListener('focus', () => Sfx.wake(false));
  Sfx.prepare();
  function use3d() { return !!(S.tilt && window.Table3D && window.Table3D.ok); }
  // 3D 用のファイル (three.js) は、立体表示をオンにしたときだけ読み込む
  function load3d() {
    if (window.Table3D || load3d.started) return;
    load3d.started = true;
    const sc = document.createElement('script');
    sc.type = 'module'; sc.src = 'table3d.js' + (window.APP_VER ? '?v=' + window.APP_VER : '');
    sc.onerror = () => { load3d.started = false; };
    document.head.appendChild(sc);
  }

  // 画面の更新。牌の要素はできるだけ作り直さず、変わった所だけ書き換える
  // (作り直すとマウスを乗せている牌の「浮く」アニメーションがやり直しになり、震えて見える)
  // 今のドラ (表示牌の次の牌) の種類
  function doraKinds() {
    const h = S.G && S.G.h; if (!h) return [];
    const out = []; for (let i = 0; i < h.doraCount; i++) out.push((S.G.n === 3 ? MJ.nextDora3 : MJ.nextDora)(h.doraInds[i] >> 2));
    return out;
  }
  function render() {
    const G = S.G; if (!G || !G.h) return;
    S.doraNow = new Set(doraKinds());
    try { renderInner(G); } finally { S.doraNow = null; }
    fitActions();
  }
  // 鳴きの確認でボタンが 1 行に収まらないときだけ、ボタンを横いっぱいに広げて自動ボタンを下の行へ回す
  function fitActions() {
    const A = $('#actions'); if (!A) return;
    const row = A.parentElement; row.classList.remove('wide');
    if (!A.querySelector('.call-tile')) return;
    const tops = new Set([...A.querySelectorAll('.act')].map(b => b.offsetTop));
    if (tops.size > 1) row.classList.add('wide');
  }
  // 立体表示: ドラ表示牌を卓の左上にも大きく出す (雀魂と同じ場所)。まだめくれていない分は裏向き
  function doraCorner(board, on) {
    let el = board.querySelector(':scope > .dcor');
    if (!on) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.className = 'dcor'; el.title = 'ドラ表示牌'; board.appendChild(el); }
    const h = S.G.h, html = '<span class="dt">' + [0, 1, 2, 3, 4].map(i => tileHTML(i < h.doraCount ? h.doraInds[i] : -1, 'sm')).join('') + `</span><span class="ds"><span title="供託"><i class="tenbo k"></i>${S.G.kyotaku}</span><span title="本場"><i class="tenbo h"></i>${S.G.honba}</span></span>`;
    if (S.doraCor !== html || !el.firstChild) { el.innerHTML = html; S.doraCor = html; }
  }
  // ---------- 待ち牌の表示と、同じ牌を青くする表示 ----------
  // 見ている牌: マウスを乗せた牌 (PC) か、2タップで浮かせた牌
  const focusTile = P => [S.hov, S.lift].find(id => id != null && P.hand.includes(id)) ?? null;
  function waitInfo(P, out) {
    const hand = out == null ? P.hand : P.hand.filter(x => x !== out);
    if (hand.length % 3 !== 1) return null;
    const ws = MJ.waitValues(S.G, S.me, hand, !!P.riichi);
    if (!ws.length) return null;
    const fu = P.riichiFuriten || P.furitenTemp || ws.some(w => P.discKinds.has(w.k) || (out != null && w.k === out >> 2));
    const note = fu ? 'フリテン' : ws.some(w => w.ron) || P.riichi ? '' : '役なし'; // 門前でも「役なし」(雀魂と同じ)
    // 片あがり: 役のある待ちと無い待ちが混ざっているときは、無い方の牌に印を付ける
    const part = ws.some(w => w.ron) && !P.riichi ? '役なし' : '';
    return { ws, note, part };
  }
  function focusView() {
    const G = S.G, board = $('#table > .board'); if (!G || !G.h || !board) return;
    const P = G.h.P[S.me], f = S.laid ? null : focusTile(P), k = S.same && f != null ? f >> 2 : -1;
    if (use3d()) window.Table3D.setSame(k);
    else board.querySelectorAll('.t.fi:not(.gone)').forEach(e => e.classList.toggle('same', k >= 0 && !e.closest('.inds,.waits') && +e.dataset.k === k));
    // 14 枚あるときは「見ている牌を切ったら」、13 枚のときは今の待ち
    const info = S.waits && !S.laid ? (P.hand.length % 3 === 1 ? waitInfo(P, null) : f != null ? waitInfo(P, f) : null) : null;
    let el = board.querySelector(':scope > .waits');
    if (!info) { if (el) el.remove(); return; }
    if (!el) { el = document.createElement('div'); el.className = 'waits'; board.appendChild(el); }
    const n = info.ws.length; // 待ちが多いときは数字だけにして、国士無双十三面待ちでも 1 列に収める
    const html = `<span class="wl">待ち${info.note ? `<b>${info.note}</b>` : ''}</span>` + info.ws.map(w => `<span class="w${w.rem ? '' : ' none'}${info.part && !w.ron ? ' ny' : ''}">${tileHTML(w.k * 4 + 1, 'sm')}<i>${w.rem}${n > 5 ? '' : '枚'}</i>${info.part && !w.ron ? `<b>${info.part}</b>` : ''}</span>`).join('');
    el.classList.toggle('many', n > 5);
    el.style.setProperty('--w', (n > 5 ? Math.min(5, 80 / n - 1) : 5.6).toFixed(2) + 'cqw');
    if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; }
  }
  function renderInner(G) { renderTable(G); focusView(); }
  function renderTable(G) {
    const order = [1, 2, 3, 0].slice(0, NP() - 1).concat([0]).map(i => (S.me + i) % NP()).filter((v, i, a) => a.indexOf(v) === i);
    const d3 = use3d();
    const boardInner = d3 ? '' : centerHTML() + order.map(layerHTML).join('');
    const handHTML = handAreaHTML();
    const tbl = $('#table');
    const board = tbl.querySelector(':scope > .board'), hand = tbl.querySelector(':scope > .hand-area');
    if (!board || !hand) {
      tbl.innerHTML = `<div class="board">${boardInner}</div>` + handHTML;
      S.boardInner = boardInner;
      if (d3) { const b = tbl.querySelector('.board'); b.classList.add('b3d'); window.Table3D.mount(b); window.Table3D.update(snap3d()); doraCorner(b, S.dcor); }
      return;
    }
    if (S.boardInner !== boardInner) {
      const overlays = [...board.querySelectorAll(':scope > .callout, :scope > .badge')];
      board.innerHTML = boardInner; overlays.forEach(o => board.appendChild(o));
      S.boardInner = boardInner;
    }
    board.classList.toggle('b3d', d3);
    if (d3) { window.Table3D.mount(board); window.Table3D.update(snap3d()); }
    else if (window.Table3D) window.Table3D.unmount();
    doraCorner(board, d3 && S.dcor);
    patchHand(hand, handHTML);
  }
  function patchHand(hand, html) {
    const tpl = document.createElement('template'); tpl.innerHTML = html.trim();
    const nh = tpl.content.firstElementChild;
    const oldT = [...hand.querySelectorAll('.hand .t')], newT = [...nh.querySelectorAll('.hand .t')];
    const same = oldT.length === newT.length && oldT.every((e, i) => e.dataset.id === newT[i].dataset.id &&
      !!e.closest('.drawn') === !!newT[i].closest('.drawn'));
    if (!same) { hand.replaceWith(nh); return; }
    oldT.forEach((e, i) => {
      const n = newT[i];
      if (e.className !== n.className) e.className = n.className;
      for (const a of ['role', 'tabindex']) {
        const v = n.getAttribute(a);
        if (v == null) e.removeAttribute(a); else if (e.getAttribute(a) !== v) e.setAttribute(a, v);
      }
    });
    for (const sel of ['.melds.mine', '#actions', '.autobar']) {
      const o = hand.querySelector(sel), n = nh.querySelector(sel);
      if (o && n && o.innerHTML !== n.innerHTML) o.innerHTML = n.innerHTML;
    }
  }

  // 理牌 OFF のときは、配牌の並び (理牌済み) を保ったまま、新しく入った牌を右に足していく
  function handOrder(P) {
    if (S.auto.sort) { S.handOrder = null; return P.hand; }
    const has = new Set(P.hand);
    const ord = (S.handOrder || P.hand.filter(id => id !== P.drawn)).filter(id => has.has(id));
    for (const id of P.hand) if (id !== P.drawn && !ord.includes(id)) ord.push(id);
    S.handOrder = ord;
    return ord;
  }
  function autobarHTML() {
    const A = S.auto, three = S.G && S.G.n === 3;
    const btn = (k, label, title) => `<button class="ab${A[k] ? ' on' : ''}" data-auto="${k}" title="${title}: ${A[k] ? 'ON' : 'OFF'}" aria-pressed="${A[k]}">${label}</button>`;
    return btn('sort', '理', '理牌(自動で並べ替え)') + btn('nocall', '鳴', '鳴きなし(ONならポン・チー・カンを聞かずにスキップ)') + btn('win', '和', '自動和了') + btn('tsumogiri', '切', '自動ツモ切り') + (three ? btn('kita', '北', '自動北抜き') : '');
  }
  function handAreaHTML() {
    const G = S.G, P = G.h.P[S.me], pd = S.pending;
    const turnReq = pd && pd.req.type === 'turn' ? pd.req : null;
    const allowed = new Set();
    if (turnReq) {
      const src = S.riichiMode ? turnReq.opts.riichi : turnReq.opts.discards;
      src.forEach(id => allowed.add(id));
    }
    // 予約中: 予約した牌をもう一度押すと取り消し
    if (!pd && S.reserve != null && P.hand.includes(S.reserve)) allowed.add(S.reserve);
    // 2タップ: 自分の番以外 (相手の番・鳴きの確認中) でも、次に切る牌を選んで上げておける
    const pre = tap2On() && !turnReq;
    if (S.lift != null && !P.hand.includes(S.lift)) S.lift = null;
    // 印はアシスタントのおすすめと同じ頻度で出す (毎打牌: 毎回 / 重要な場面: その場面だけ / 出さない: 出さない)
    const hintK = S.hint && S.analysis && S.analysis.type === 'turn' && adviceOn(S.analysis) ? S.analysis.bestK : -1;
    // 印を付ける 1 枚 (赤・ツモ切りまで決まっていればその牌、決まっていなければ種類で選ぶ)
    const hintId = hintK >= 0 && S.analysis.bestId != null && allowed.has(S.analysis.bestId) ? S.analysis.bestId : null;
    let hintUsed = hintK < 0;
    const drawn = P.drawn;
    const body = handOrder(P).filter(id => id !== drawn);
    const mk = id => {
      const can = allowed.has(id);
      let cls = can ? 'can' : (turnReq ? 'no' : pre ? 'pre' : '');
      if (id === S.reserve) cls += ' resv';
      if (id === S.lift && (can || pre) && !S.riichiMode) cls += ' up';
      if (!hintUsed && (hintId != null ? id === hintId : (id >> 2) === hintK) && can) { cls += ' hint'; hintUsed = true; }
      return tileHTML(id, 'big ' + cls, `data-id="${id}" ${can || pre ? 'role="button" tabindex="0"' : ''}`);
    };
    // ヒントはツモ牌優先で付ける
    let drawnHTML = '';
    if (drawn != null && P.hand.includes(drawn)) {
      if (!hintUsed && (hintId != null ? drawn === hintId : (drawn >> 2) === hintK) && allowed.has(drawn)) { hintUsed = true; drawnHTML = tileHTML(drawn, 'big can hint' + (drawn === S.lift && !S.riichiMode ? ' up' : ''), `data-id="${drawn}" role="button" tabindex="0"`); }
    }
    const bodyHTML = body.map(mk).join('');
    if (drawn != null && P.hand.includes(drawn) && !drawnHTML) drawnHTML = mk(drawn);
    return `<div class="hand-area">
      <div class="hand-row"><div class="hand">${bodyHTML}${drawnHTML ? `<span class="drawn">${drawnHTML}</span>` : ''}</div>
      <div class="melds mine">${P.melds.map(m => meldHTML(m, S.me)).join('')}${kitaHTML(P)}</div></div>
      <div class="act-row"><div class="actions" id="actions">${actionsHTML()}</div><div class="autobar">${autobarHTML()}</div></div>
    </div>`;
  }

  function actionsHTML() {
    const pd = S.pending;
    if (!pd && S.reserve != null && S.G.h.P[S.me].hand.includes(S.reserve)) return `<span class="wait-note">次の手番で ${tileHTML(S.reserve, 'sm')} を切ります(予約中・もう一度押すと取り消し)</span>`;
    if (!pd) return `<span class="wait-note">${S.G.h.turn === S.me ? '' : '他家の手番'}</span>`;
    const o = pd.req.opts, b = [];
    if (pd.req.type === 'turn') {
      if (S.kanPick) {
        b.push('<span class="pick-lbl">カンする牌:</span>');
        o.ankan.forEach(k => b.push(`<button class="act" data-act="ankan" data-k="${k}">${kindHTML(k, 'sm')} 暗槓</button>`));
        o.kakan.forEach(k => b.push(`<button class="act" data-act="kakan" data-k="${k}">${kindHTML(k, 'sm')} 加槓</button>`));
        b.push('<button class="act ghost" data-act="cancel">戻る</button>');
        return b.join('');
      }
      if (o.tsumo) b.push('<button class="act win" data-act="tsumo">ツモ</button>');
      if (o.riichi.length) b.push(`<button class="act rch ${S.riichiMode ? 'on' : ''}" data-act="riichi">${S.riichiMode ? '立直: 切る牌を選択' : '立直'}</button>`);
      if (o.ankan.length || o.kakan.length) b.push('<button class="act" data-act="kan">カン</button>');
      if (o.kyuushu) b.push('<button class="act" data-act="kyuushu">九種九牌</button>');
      if (o.kita) b.push(`<button class="act" data-act="kita"><span class="kita-pic">${kindHTML(30, 'sm')} </span>北抜き</button>`);
      // 立直中のツモは「スキップ」で見逃せる (立直中はツモ切りしかできないので、そのまま切る)
      // カン・北抜きだけのときは普通の大きさ。和了を逃すツモのときは、押し間違えないように小さい方
      if ((o.tsumo || o.ankan.length || o.kita) && S.G.h.P[S.me].riichi && o.discards.includes(o.drawn)) b.push(`<button class="act skip" data-act="skip-${o.tsumo ? 'tsumo' : 'turn'}">スキップ</button>`);
      if (!b.length) b.push(`<span class="wait-note">${tap2On() && S.lift != null ? 'もう一度押すと切ります' : '切る牌を選んでください'}</span>`);
      return b.join('');
    }
    if (S.chiPick) {
      b.push('<span class="pick-lbl">チーの組合せ:</span>');
      o.chi.forEach((cb, i) => b.push(`<button class="act" data-act="chi" data-i="${i}">${tileHTML(cb[0], 'sm')}${tileHTML(cb[1], 'sm')}</button>`));
      b.push('<button class="act ghost" data-act="cancel">戻る</button>');
      return b.join('');
    }
    b.push(`<span class="call-tile">${seatLabel(o.from)}の ${tileHTML(o.tile, 'sm')}</span>`);
    if (o.ron) b.push('<button class="act win" data-act="ron">ロン</button>');
    if (o.pon) b.push('<button class="act" data-act="pon">ポン</button>');
    if (o.chi.length) b.push('<button class="act" data-act="chi-open">チー</button>');
    if (o.kan) b.push('<button class="act" data-act="kan-call">カン</button>');
    b.push('<button class="act skip" data-act="pass">スキップ</button>');
    return b.join('');
  }

  // クリック・キー操作は卓全体でまとめて受ける(要素を書き換えても効くように)
  function bindHand() { }
  function toggleAuto(k) {
    S.auto[k] = !S.auto[k];
    if (k === 'sort') S.handOrder = null;
    render();
    // 今まさに自分の判断待ちなら、切り替えた内容をすぐ反映する
    const pd = S.pending; if (!pd) return;
    const o = pd.req.opts, A = S.auto;
    if (pd.req.type === 'turn') {
      if (k === 'win' && A.win && o.tsumo) return resolve({ type: 'tsumo' });
      if (k === 'kita' && A.kita && o.kita) return resolve({ type: 'kita' });
      if (k === 'tsumogiri' && A.tsumogiri && !o.tsumo && o.drawn != null && o.discards.includes(o.drawn)) return resolve({ type: 'discard', tile: o.drawn });
    } else if (pd.req.type === 'call') {
      if (k === 'win' && A.win && o.ron) return resolve({ type: 'ron' });
      if (k === 'nocall' && A.nocall && !o.ron) return resolve({ type: 'pass' });
    }
  }
  function bindTable() {
    const tbl = $('#table');
    // マウスのある端末では、牌に乗せただけで待ちと同じ牌を見られる
    const hov = id => { if (S.hov !== id) { S.hov = id; focusView(); } };
    tbl.addEventListener('pointerover', e => { if (e.pointerType !== 'mouse') return; const t = e.target.closest('.hand .t[data-id]'); hov(t ? +t.dataset.id : null); });
    tbl.addEventListener('pointerleave', () => hov(null));
    tbl.addEventListener('click', e => {
      const t = e.target.closest('.hand .t.can, .hand .t.pre');
      if (t) return onTile(+t.dataset.id);
      const b = e.target.closest('#actions [data-act]');
      if (b) return onAct(b.dataset.act, b.dataset);
      const ab = e.target.closest('.autobar [data-auto]');
      if (ab) return toggleAuto(ab.dataset.auto);
    });
    tbl.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const t = e.target.closest('.hand .t.can, .hand .t.pre');
      if (t) { e.preventDefault(); onTile(+t.dataset.id); }
    });
  }
  function resolve(r) {
    const pd = S.pending; if (!pd) return;
    S.pending = null; S.riichiMode = false; S.chiPick = false; S.kanPick = false;
    if (r.type !== 'pass') S.reserve = null;
    if (r.type === 'discard') S.lift = null;
    if (coachKind === 'advice') stopCoach('(打牌したので中断)');
    const act = r.type === 'discard' ? `打${MJ.tileName(r.tile)}${r.riichi ? 'で立直' : ''}` : ({ tsumo: 'ツモ和了', ron: 'ロン', pon: 'ポン', chi: 'チー', kan: 'カン', ankan: '暗槓', kakan: '加槓', pass: 'スルー', kyuushu: '九種九牌で流局' })[r.type];
    if (act && S.convo) S.convo.push({ role: 'user', content: `[あなたの選択] ${act}${S.analysis && S.analysis.type === 'turn' && r.type === 'discard' ? ` (エンジン推奨は打${MJ.NAMES[S.analysis.engK]})` : ''}` });
    $('#ask').disabled = true;
    pd.resolve(r); render();
  }
  function onTile(id) {
    const pd = S.pending;
    // 2タップ: 1回目で牌を上げ、上がっている牌をもう一度押すと切る。自分の番以外は上げるだけ (自動では切らない)
    if (tap2On() && !S.riichiMode && (!pd || pd.req.type !== 'turn' || S.lift !== id)) {
      if (!pd || pd.req.type === 'call' || pd.req.type === 'turn') { S.lift = S.lift === id && (!pd || pd.req.type !== 'turn') ? null : id; render(); }
      return;
    }
    if (!pd) { if (S.reserve === id) { S.reserve = null; render(); } return; }
    if (pd.req.type === 'call') return; // 鳴くかどうかはボタンで決める
    if (pd.req.type !== 'turn') return;
    if (S.riichiMode) return resolve({ type: 'discard', tile: id, riichi: true });
    resolve({ type: 'discard', tile: id });
  }
  function onAct(a, ds) {
    const pd = S.pending; if (!pd) return;
    const o = pd.req.opts;
    if (a === 'tsumo') return resolve({ type: 'tsumo' });
    // 出た直後の 0.5 秒は効かせない (ポンなどの「スキップ」を続けて押した勢いで、和了を逃さないように)
    if (a === 'skip-turn') return resolve({ type: 'discard', tile: o.drawn });
    if (a === 'skip-tsumo') return performance.now() - pd.at < 500 ? undefined : resolve({ type: 'discard', tile: o.drawn });
    if (a === 'kyuushu') return resolve({ type: 'kyuushu' });
    if (a === 'kita') return resolve({ type: 'kita' });
    if (a === 'riichi') { S.riichiMode = !S.riichiMode; return render(); }
    if (a === 'kan') {
      if (o.ankan.length + o.kakan.length === 1) return resolve(o.ankan.length ? { type: 'ankan', kind: o.ankan[0] } : { type: 'kakan', kind: o.kakan[0] });
      S.kanPick = true; return render();
    }
    if (a === 'ankan' || a === 'kakan') return resolve({ type: a, kind: +ds.k });
    if (a === 'cancel') { S.kanPick = false; S.chiPick = false; return render(); }
    if (a === 'ron') return resolve({ type: 'ron' });
    if (a === 'pon') { S.reserve = null; return resolve({ type: 'pon' }); }
    if (a === 'kan-call') return resolve({ type: 'kan' });
    if (a === 'pass') return resolve({ type: 'pass' });
    if (a === 'chi-open') { if (o.chi.length === 1) return resolve({ type: 'chi', combo: o.chi[0] }); S.chiPick = true; return render(); }
    if (a === 'chi') return resolve({ type: 'chi', combo: o.chi[+ds.i] });
  }

  // ---------- 局面テキスト (Claude用) ----------
  function stateText(seat) {
    const G = S.G, h = G.h, P = h.P[seat];
    const rk = G.ranking();
    const lines = [];
    lines.push(`局: ${G.roundName()} ${G.honba}本場 / 供託 ${G.kyotaku * 1000}点 / 残り山 ${h.wall.length}枚 / ${G.length === 1 ? '東風戦: 東4局がオーラス(30000点未満なら南入)' : '東南戦: 南4局がオーラス(30000点未満なら西入)'}`);
    lines.push(`ドラ表示牌: ${G.doraInds().map(MJ.tileName).join(' ')} → ドラ: ${G.doraInds().map(id => MJ.NAMES[MJ.nextDora(id >> 2)]).join(' ')} (赤5は各1枚)`);
    lines.push('点数: ' + G.seats().map(i => (seat + i) % G.n).map(s => `${s === seat ? 'あなた' : RELNAME[posOf((s - seat + G.n) % G.n)]}(${WIND(G.seatWind(s))}家${G.dealer === s ? '・親' : ''}) ${G.players[s].score}点 ${rk.indexOf(s) + 1}位`).join(' / '));
    lines.push('河 (古い順, *=立直宣言牌, ~=ツモ切り, [鳴]=鳴かれた):');
    for (let i = 0; i < G.n; i++) {
      const s = (seat + i) % G.n, Q = h.P[s];
      const rv = Q.river.map(r => (r.riichi ? '*' : '') + MJ.tileName(r.id) + (r.tsumogiri ? '~' : '') + (r.called ? '[鳴]' : '')).join(' ') || '(なし)';
      const ml = Q.melds.map(m => ({ chi: 'チー', pon: 'ポン', minkan: '明槓', kakan: '加槓', ankan: '暗槓' }[m.type]) + ' ' + MJ.sortIds(m.tiles).map(MJ.tileName).join('')).join(', ');
      lines.push(` ${i === 0 ? 'あなた' : RELNAME[i]}(${WIND(G.seatWind(s))}家)${Q.riichi ? ` 【立直中 ${Q.riichiTurn + 1}巡目】` : ''}: ${rv}${ml ? ' / 副露: ' + ml : ''}`);
    }
    const hand = P.hand.filter(id => id !== P.drawn);
    lines.push(`あなたの手牌: ${MJ.sortIds(hand).map(MJ.tileName).join(' ')}${P.drawn != null ? ` / ツモ: ${MJ.tileName(P.drawn)}` : ''}${P.melds.length ? ` / 副露 ${P.melds.length}組` : ''}`);
    lines.push(`あなたの自風: ${WIND(G.seatWind(seat))} / 場風: ${WIND(G.roundWind())}`);
    return lines.join('\n');
  }

  // ---------- エンジン解析 ----------
  function analyzeTurn(seat, o) {
    const G = S.G, P = G.h.P[seat], vis = G.visible(seat);
    const allowed = new Set(o.discards.map(MJ.kindOf));
    const an = MJ.analyze(P.hand, P.melds.length, vis).filter(a => allowed.has(a.k));
    const threats = MJ.threatsOf(G, seat);
    an.forEach(a => a.d = threats.length ? MJ.maxDanger(G, seat, a.k, threats) : null);
    const cpu = MJ.cpuDecide(G, seat, { type: 'turn', opts: o }, true);
    const bestK = cpu.type === 'discard' ? cpu.tile >> 2 : an[0].k;
    const tenpai = [];
    for (const a of an.filter(a => a.sh === 0)) {
      const id = MJ.pickId(P.hand, a.k, P.drawn);
      const h13 = P.hand.filter(x => x !== id);
      const canR = o.riichi.includes(id);
      const wv = MJ.waitValues(G, seat, h13, false), wr = canR ? MJ.waitValues(G, seat, h13, true) : null;
      // フリテン: 待ちのどれか 1 つでも自分の河にある (この打牌で切る牌も含む)
      const fu = P.riichiFuriten || wv.some(w => w.k === a.k || P.discKinds.has(w.k));
      tenpai.push({ k: a.k, canR, waits: wv, waitsR: wr, fu, menzen: P.melds.every(m => m.type === 'ankan') });
    }
    const engId = cpu.type === 'discard' ? cpu.tile : null;
    return { type: 'turn', an, threats, bestK, engK: bestK, bestId: engId, engId, cpu, sh: an[0].sh, tenpai, tsumo: o.tsumo };
  }
  function analyzeCall(seat, o) {
    const G = S.G, e = MJ.callEval(G, seat, o);
    const cpu = MJ.cpuDecide(G, seat, { type: 'call', opts: o }, true);
    return { type: 'call', e, cpu, o, threats: MJ.threatsOf(G, seat) };
  }
  // 和了結果 → 「立直・平和・ドラ1」のような役の一覧
  function yakuStr(r) {
    if (!r) return '役なし';
    if (r.yakuman.length) return r.yakuman.map(y => y.name).join('・');
    return r.yaku.map(y => y.name).concat(r.dora ? ['ドラ' + r.dora] : [], r.aka ? ['赤' + r.aka] : [], r.ura ? ['裏' + r.ura] : [], r.kita ? ['抜き' + r.kita] : []).join('・');
  }
  const ptsStr = r => r.yakuman.length ? r.limit : `${r.fu}符${r.han}飜${r.limit ? ' ' + r.limit : ''}`;
  // 待ちの中で一番よく出る役構成を代表として表示
  function waitYaku(ws) {
    const w = ws.find(x => x.rem > 0 && x.ronInfo) || ws.find(x => x.ronInfo);
    return w ? yakuStr(w.ronInfo) : '役なし';
  }
  function wyHTML(ws, t) {
    if (!ws.length) return '<span class="muted">待ちがすべて自分の手の中にあるので、聴牌になりません</span>';
    const y = waitYaku(ws);
    if (y === '役なし') return `役なし <span class="muted">${t.menzen ? '(ロンできない・ツモなら門前清自摸和)' : '(このままでは和了れない)'}</span>`;
    if (t.fu) return `${y} <span class="muted">(ロンできない・ツモなら和了)</span>`;
    return `${y} <b>${rangeTxt(ws, 'ron')}</b>`;
  }
  const shTxt = s => s < 0 ? '和了' : s === 0 ? '聴牌' : s + '向聴';
  const yakuTxt = y => ({ yakuhai: '役牌', 'yakuhai-pair': '役牌対子あり', tanyao: 'タンヤオ', honitsu: '混一色' }[y] || '役なし');
  function rangeTxt(ws, key) {
    const v = ws.filter(w => w.rem > 0).map(w => w[key]).filter(x => x > 0);
    if (!v.length) return ws.some(w => w[key] > 0) ? '(残り0枚)' : '役なし';
    const lo = Math.min(...v), hi = Math.max(...v);
    return lo === hi ? `${lo}` : `${lo}〜${hi}`;
  }

  function engineHTML(A) {
    if (!A) return '<p class="muted">あなたの手番になると解析を表示します。</p>';
    if (A.miai) return miaiHTML(A.miai) + '<div class="eng-sub">簡易エンジンの計算</div>' + engineHTMLBase(A);
    return engineHTMLBase(A);
  }
  function miaiHTML(M) {
    return `<div class="miai"><div class="miai-h">${esc(M.src || 'Miai')} の推奨</div>${M.list.map((c, i) => `<div class="mrow${i ? '' : ' top'}"><span class="ml">${c.d ? kindHTML(c.d.kind, 'sm') : ''}${esc(c.label)}</span><span class="bar"><i style="width:${advBar(M, c)}%"></i></span><span class="num">${M.diff && i ? advNum(M, c, i).replace('差 ', '') : advNum(M, c, i)}</span></div>`).join('')}${M.diff ? '<div class="muted" style="font-size:11px;margin-top:4px">数字は最善手との評価の差 (×1000)。0 に近いほど僅差です</div>' : ''}</div>`;
  }
  function engineHTMLBase(A) {
    if (A.type === 'turn') {
      const rows = A.an.slice(0, 6).map(a => `<tr class="${a.k === A.engK ? 'best' : ''}"><td>${kindHTML(a.k, 'sm')}</td><td>${shTxt(a.sh)}</td><td class="num">${a.uk}枚</td><td class="uk">${a.ukKinds.slice(0, 8).map(k => MJ.NAMES[k]).join(' ')}${a.ukKinds.length > 8 ? ' …' : ''}</td>${A.threats.length ? `<td><span class="dg d${a.d === 0 ? 0 : a.d <= 2 ? 1 : a.d <= 4 ? 2 : a.d <= 7 ? 3 : 4}">${MJ.dangerLabel(a.d)}</span></td>` : ''}</tr>`).join('');
      let ten = '';
      if (A.tenpai.length) {
        ten = '<div class="tenpai">' + A.tenpai.slice(0, 3).map(t => `<div>打${MJ.NAMES[t.k]} → 待ち ${t.waits.map(w => `${MJ.NAMES[w.k]}(${w.rem})`).join(' ')}${t.fu ? ' <span class="chip rch">フリテン</span>' : ''}<div class="wy"><span class="lbl">ダマ</span> ${wyHTML(t.waits, t)}</div>${t.canR ? `<div class="wy"><span class="lbl r">立直</span> ${wyHTML(t.waitsR, t)} <span class="muted">(裏なし)</span></div>` : ''}</div>`).join('') + '</div>';
      }
      return `<div class="eng-sum"><b>${shTxt(A.sh)}</b>${A.threats.length ? `<span class="chip rch">立直者: ${A.threats.map(s => RELNAME[rel(s)]).join('・')}</span>` : ''}${A.tsumo ? '<span class="chip win">ツモ和了可能</span>' : ''}</div>${A.tsumo ? `<div class="wy">ツモ: ${yakuStr(A.tsumo)} <b>${ptsStr(A.tsumo)}</b></div>` : ''}
      <table class="eng"><thead><tr><th>打牌</th><th>向聴</th><th>受入</th><th>有効牌</th>${A.threats.length ? '<th>安全度</th>' : ''}</tr></thead><tbody>${rows}</tbody></table>${A.threats.length ? dangerWhy(A) : ''}${ten}`;
    }
    const e = A.e, o = A.o, L = [];
    L.push(`<div class="eng-sum"><b>鳴き判断</b> ${tileHTML(o.tile, 'sm')} <span class="muted">現在 ${shTxt(e.cur)}</span></div>`);
    if (o.ron) L.push(`<div class="wy">ロン可能: ${yakuStr(o.ron)} <b>${ptsStr(o.ron)}</b></div>`);
    const notes = x => `<ul class="cnotes">${x.notes.map(n => `<li class="${/不可|確定しない/.test(n) ? 'ng' : /確定|可能$/.test(n) ? 'ok' : ''}">${esc(n)}</li>`).join('')}</ul>`;
    if (e.pon) L.push(`<div class="copt"><b>ポン</b> → ${shTxt(e.pon.sh)}${notes(e.pon)}</div>`);
    e.chi.forEach(c => L.push(`<div class="copt"><b>チー</b> ${c.meld.map(k => kindHTML(k, 'sm')).join('')} → ${shTxt(c.sh)}${notes(c)}</div>`));
    L.push(`<div class="muted">エンジン推奨: ${cpuCallTxt(A.cpu)}</div>`);
    return L.join('');
  }
  // 「なぜ危険？」: 候補ごとに、立直者それぞれに対する理由を出す
  function dangerWhy(A) {
    const G = S.G; if (!G) return '';
    const items = A.an.slice(0, 6).map(a => {
      const per = A.threats.map(t => `${A.threats.length > 1 ? RELNAME[rel(t)] + ': ' : ''}${esc(MJ.dangerReason(G, S.me, a.k, t))}`);
      return `<li>${kindHTML(a.k, 'sm')} <span class="dg d${a.d === 0 ? 0 : a.d <= 2 ? 1 : a.d <= 4 ? 2 : a.d <= 7 ? 3 : 4}">${MJ.dangerLabel(a.d)}</span> ${per.join('<br>')}</li>`;
    }).join('');
    return `<details class="dgwhy"><summary>なぜ危険？</summary><ul>${items}</ul><div class="muted">スジ・壁・字牌の枚数による目安です。シャンポン・カンチャン・単騎待ちには当たることがあります</div></details>`;
  }
  const cpuCallTxt = c => c.type === 'pass' ? 'スルー' : ({ ron: 'ロン', pon: 'ポン', chi: 'チー', kan: 'カン' }[c.type]);

  // おすすめ打牌の「狙い」を手牌から推測する (AI は理由を返さないので、あくまで推測)
  function intentNote(A, k) {
    const G = S.G, P = G && G.h && G.h.P[S.me];
    if (!P || A.type !== 'turn' || k == null || k < 0 || P.riichi) return '';
    const N = x => MJ.NAMES[x];
    const meldK = P.melds.flatMap(m => m.tiles.map(id => id >> 2));
    // 作戦の候補は切る前の手牌 (14枚) で見て、切る牌がそれに使えるかを調べる
    const before = P.hand.map(id => id >> 2);
    const c = new Array(34).fill(0); before.forEach(x => c[x]++);
    const all = before.concat(meldK), yao = x => x >= 27 || x % 9 === 0 || x % 9 === 8;
    const yh = x => MJ.isYakuhai(G, S.me, x);
    const plans = [];   // [名前, その作戦に k が使えるか]
    // 役牌: 対子・刻子(鳴き含む)がある役牌
    const yk = [...new Set(all.filter(x => yh(x) && (c[x] >= 2 || P.melds.some(m => m.type !== 'chi' && (m.tiles[0] >> 2) === x))))];
    if (yk.length) plans.push([`役牌(${yk.map(N).join('・')})`, yh(k) && yk.includes(k)]);
    // 混一色・清一色
    for (let s = 0; s < 3; s++) {
      const inS = all.filter(x => x < 27 && Math.floor(x / 9) === s).length, hon = all.filter(x => x >= 27).length, other = all.length - inS - hon;
      const sn = ['萬子', '筒子', '索子'][s];
      if (other === 0 && hon === 0 && inS >= 10) plans.push([`${sn}の清一色`, k < 27 && Math.floor(k / 9) === s]);
      else if (other <= 4 && inS >= 4 && inS + hon >= 9) plans.push([`${sn}の混一色`, k >= 27 || Math.floor(k / 9) === s]);
    }
    // チャンタ: 4〜6 がほとんどなく、么九牌が多い
    const mid = all.filter(x => x < 27 && x % 9 >= 3 && x % 9 <= 5).length, nYao = all.filter(yao).length;
    if (mid <= 2 && nYao >= 6 && !P.melds.some(m => m.type === 'chi' && m.tiles.every(id => !yao(id >> 2)))) plans.push(['チャンタ', !(k < 27 && k % 9 >= 3 && k % 9 <= 5)]);
    // タンヤオ: 么九牌がほとんどない
    if (nYao <= 3 && !meldK.some(yao)) plans.push(['タンヤオ', !yao(k)]);
    // 対子が多い: 七対子・対々
    const pairs = c.filter(n => n >= 2).length;
    if (!P.melds.some(m => m.type === 'chi') && pairs >= 4) plans.push([P.melds.length ? '対々' : '七対子・対々', c[k] >= 2]);
    const out = [];
    const a = A.an.find(x => x.k === k), bestUk = Math.max(...A.an.filter(x => x.sh === A.an[0].sh).map(x => x.uk));
    if (A.threats.length && a && a.d != null && a.d <= 2 && A.an.some(x => x.sh < a.sh || (x.sh === a.sh && x.uk > a.uk && x.d > 4)))
      out.push(`立直者がいるので、安全な${N(k)}を選んでいる(${MJ.dangerLabel(a.d)})`);
    // 聴牌をとる打牌: 作戦の話より、待ちの話
    if (a && a.sh === 0) {
      const ten = A.an.filter(x => x.sh === 0), mx = Math.max(...ten.map(x => x.uk));
      out.push(a.uk === mx ? '聴牌をとる打牌(受入れが一番多い形)' : '聴牌をとる打牌。受入れより打点・待ちの良さ・安全を優先していそう');
      return '・狙い(推測): ' + out.join(' ／ ');
    }
    // 役牌の対子を崩す打牌
    if (yh(k) && c[k] >= 2) {
      out.push(`${N(k)}の対子を崩す(ほかの形を優先)`);
      for (let i = plans.length - 1; i >= 0; i--) if (plans[i][0].startsWith('役牌') && yk.length === 1) plans.splice(i, 1);
    }
    if (plans.length) {
      out.push(plans.map(p => p[0]).join('・'));
      const useless = plans.every(p => !p[1]);
      if (useless) out.push(`打${N(k)}はどの狙いにも使わない牌`);
      else if (plans.some(p => !p[1])) out.push(`打${N(k)}は${plans.filter(p => !p[1]).map(p => p[0]).join('・')}に使わない牌`);
    }
    if (a && a.sh === A.an[0].sh && a.uk === bestUk) out.push('受入れが一番多い打牌');
    else if (a && a.sh > A.an[0].sh) out.push('向聴数を戻してでも手の形や打点・安全を優先');
    if (yh(k) && P.hand.filter(id => (id >> 2) === k).length === 1 && G.visible(S.me)[k] >= 2) out.push(`${N(k)}は他で見えていて重なりにくい`);
    return out.length ? '・狙い(推測): ' + out.join(' ／ ') : '';
  }

  const furitenNote = (A, k) => A.tenpai.some(t => t.k === k && t.fu) ? '\n・フリテンになるので、ロンはできない（ツモだけ）' : '';
  function localComment(A) {
    if (A.miai) {
      const M = A.miai, b = M.best;
      let s = `おすすめ: ${b.label}（${M.src || 'Miai'}${M.diff ? '' : ' ' + advNum(M, b, 0)}）`;
      if (A.type === 'turn' && b.d) {
        const a = A.an.find(a => a.k === b.d.kind);
        if (a) s += `\n・${shTxt(a.sh)}、受入れ ${a.uk}枚${A.threats.length ? `、立直者に対して${MJ.dangerLabel(a.d)}` : ''}`;
        s += furitenNote(A, b.d.kind);
        const why = intentNote(A, b.d.kind); if (why) s += '\n' + why;
      }
      if (M.list[1]) s += `\n・次点: ${M.list[1].label} ${advNum(M, M.list[1], 1)}`;
      return s;
    }
    if (A.type === 'turn') {
      if (A.tsumo) return 'おすすめ: ツモ！';
      const b = A.an.find(a => a.k === A.engK) || A.an[0];
      const t = A.tenpai.find(t => t.k === b.k);
      const redTxt = A.engId != null && (A.engId >> 2) === b.k && MJ.isRed(A.engId) ? '赤' : '';
      let s = `おすすめ: 打${redTxt}${MJ.NAMES[b.k]}${t && t.canR ? 'で立直' : ''}\n・${shTxt(b.sh)}、受入れ ${b.uk}枚`;
      s += furitenNote(A, b.k);
      if (A.threats.length) s += `\n・立直者あり。打${MJ.NAMES[b.k]}は${MJ.dangerLabel(b.d)}`;
      const why = intentNote(A, b.k); if (why) s += '\n' + why;
      return s;
    }
    return `おすすめ: ${cpuCallTxt(A.cpu)}`;
  }

  function engineLinesForPrompt(A) {
    if (A.type === 'turn') {
      const L = [`現在の向聴: ${shTxt(A.sh)}`, '打牌候補 (打牌後の向聴 / 受入枚数 / 有効牌' + (A.threats.length ? ' / 立直者への安全度' : '') + '):'];
      A.an.slice(0, 6).forEach(a => L.push(` 打${MJ.NAMES[a.k]}: ${shTxt(a.sh)} / ${a.uk}枚 / ${kindsText(a.ukKinds.slice(0, 10))}${a.d != null ? ' / ' + MJ.dangerLabel(a.d) : ''}`));
      A.tenpai.slice(0, 3).forEach(t => L.push(` 打${MJ.NAMES[t.k]}で聴牌: 待ち ${t.waits.map(w => MJ.NAMES[w.k] + '(残' + w.rem + ')').join(' ')} / ダマ: 役 ${waitYaku(t.waits)} ロン ${rangeTxt(t.waits, 'ron')}点${t.canR ? ` / 立直: 役 ${waitYaku(t.waitsR)} ロン ${rangeTxt(t.waitsR, 'ron')}点(裏ドラ抜き)` : ' / 立直不可'}`));
      L.push(`エンジンの推奨打牌: 打${MJ.NAMES[A.engK]}`);
      return L.join('\n');
    }
    const e = A.e, o = A.o, L = [`鳴き前: ${shTxt(e.cur)}`];
    if (o.ron) L.push(`ロン可能: ${yakuStr(o.ron)} ${ptsStr(o.ron)}`);
    if (e.pon) L.push(`ポンした場合: 最善打牌後 ${shTxt(e.pon.sh)} / 役判定: ${e.pon.notes.join(' / ')}`);
    e.chi.forEach(c => L.push(`チー(${c.meld.map(k => MJ.NAMES[k]).join('')}を晒す)した場合: ${shTxt(c.sh)} / 役判定: ${c.notes.join(' / ')}`));
    if (o.kan) L.push('大明槓も可能');
    L.push(`エンジン推奨: ${cpuCallTxt(A.cpu)}`);
    return L.join('\n');
  }

  function shouldAutoAsk(A) {
    if (!S.sampleOK || S.freq === 'manual') return false;
    if (S.freq === 'every') return true;
    if (A.type === 'call') return true;
    return A.tenpai.length > 0 || A.threats.length > 0 || A.sh <= 1;
  }

  // Claudeの鳴き推奨がエンジンの役判定と食い違うときに注記する
  function callCheck(A, text) {
    if (!A || A.type !== 'call') return '';
    const first = text.split('\n')[0];
    const opts = /チー/.test(first) ? A.e.chi : /ポン/.test(first) && A.e.pon ? [A.e.pon] : [];
    if (!opts.length) return '';
    const warn = [];
    if (opts.every(x => !x.yaku)) warn.push('この鳴きは役が確定しません');
    if (/タンヤオ|断幺/.test(text) && opts.every(x => x.notes.some(n => n.startsWith('タンヤオ不可')))) warn.push(opts[0].notes.find(n => n.startsWith('タンヤオ不可')));
    return warn.length ? '\n\n⚠ エンジン判定: ' + warn.join(' / ') : '';
  }

  // ---------- 質問チャット ----------
  // 色ごとの枚数と、ホンイツ/チンイツ・七対子の向聴目安
  function handFacts(seat) {
    const G = S.G, P = G.h.P[seat], f = P.melds.length;
    const c = MJ.counts(P.hand), meldK = P.melds.flatMap(m => m.tiles.map(MJ.kindOf));
    const tot = c.slice(); meldK.forEach(k => tot[k]++);
    const sum = (a, b) => { let n = 0; for (let k = a; k < b; k++) n += tot[k]; return n; };
    const L = [`色別枚数(手牌+副露): 萬子${sum(0, 9)} 筒子${sum(9, 18)} 索子${sum(18, 27)} 字牌${sum(27, 34)}`];
    const full = P.hand.length % 3 === 2;
    const sh = cc => { let b = MJ.shanten(cc, f); if (full) { b = 9; for (let k = 0; k < 34; k++) if (cc[k]) { cc[k]--; b = Math.min(b, MJ.shanten(cc, f)); cc[k]++; } } return b; };
    L.push(`通常の向聴(最善打牌後): ${sh(c.slice())}`);
    ['萬子', '筒子', '索子'].forEach((nm, i) => {
      const s0 = i * 9;
      if (meldK.some(k => k < 27 && (k < s0 || k >= s0 + 9))) { L.push(`${nm}ホンイツ: 不可(他色を副露済み)`); return; }
      const ch = c.slice(); for (let k = 0; k < 27; k++) if (k < s0 || k >= s0 + 9) ch[k] = 0;
      const other = sum(0, 27) - sum(s0, s0 + 9);
      const ci = ch.slice(); for (let k = 27; k < 34; k++) ci[k] = 0;
      const chinOK = !meldK.some(k => k >= 27);
      L.push(`${nm}ホンイツ: 他色${other}枚を切る必要 / 他色を全部切った場合の向聴目安 ${MJ.shanten(ch, f)}${chinOK ? ` / チンイツ目安 ${MJ.shanten(ci, f)}` : ''}`);
    });
    if (f === 0) { const cc = c.slice(); let pairs = 0, kinds = 0; for (let k = 0; k < 34; k++) { if (cc[k]) kinds++; if (cc[k] >= 2) pairs++; } L.push(`七対子: 対子${pairs}組`); }
    else L.push('副露あり: 立直・七対子・門前役は不可。ホンイツは喰い下がり(2飜)');
    L.push('※向聴目安は「その色+字牌以外を引き直す前提」の理論値。実際は有効牌の残り枚数や巡目も考慮すること');
    return L.join('\n');
  }
  // ---------- 相談 (自動コメントと質問をひとつの会話にまとめる) ----------
  const COACH_RULES = `あなたは麻雀の上級者コーチで、プレイヤーの対局を横で見ながら会話して一緒に練習している。ルールは雀魂の段位戦準拠(四人打ち, 赤ドラ3枚, 喰いタンあり, 後付けあり, 25000点持ち30000点返し)。
- 毎回、最新の局面とエンジン解析が添付される。過去のやり取りは前の局面の話なので、局面が変わっていれば最新の局面を優先する。自分の前の助言と矛盾するなら、どう状況が変わったかを一言添える
- 向聴数・受入枚数・役の成否はエンジンの値を正とする(么九牌=1・9・字牌を晒したらタンヤオ不可、など役の条件を必ず守る)。役が確定しない鳴きは明確な理由がない限り勧めない
- 結論を1行目に書き、理由は「・」で2〜4行。必要なら具体的な打牌順(例: 打1p→打9s)も示す
- 日本語のくだけた口調。前置き・挨拶・まとめは不要。最大8行`;
  const DENIED = ['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'];
  let coachCtl = null, coachKind = '', coachEl = null;
  // 最新のアドバイスを欄の先頭に出す(PC・スマホ共通)
  const newestTop = () => true;
  function msgAdd(cls, text, meta) {
    const think = /thinking/.test(cls); const el = document.createElement('div'); el.className = 'msg ' + cls.replace('thinking', '').trim();
    if (meta) { const m = document.createElement('div'); m.className = 'meta'; m.textContent = meta; el.appendChild(m); }
    const body = document.createElement('div'); body.className = 'body' + (think ? ' thinking' : ''); body.textContent = text; el.appendChild(body);
    const log = $('#chat-log');
    if (newestTop()) { log.insertBefore(el, log.firstChild); log.scrollTop = 0; }
    else { log.appendChild(el); log.scrollTop = log.scrollHeight; }
    return body;
  }
  function junme() { return S.G.h.P[S.me].river.length + 1; }
  function postEvent(text, toModel = true) {
    msgAdd('sys', text);
    if (toModel) S.convo.push({ role: 'user', content: '[出来事] ' + text });
  }
  function stopCoach(note) {
    if (!coachCtl) return;
    coachCtl.abort(); coachCtl = null;
    if (coachEl && note) { coachEl.textContent = (coachEl.textContent === '考え中…' ? '' : coachEl.textContent + '\n') + note; coachEl.classList.remove('thinking'); }
  }
  function adviceTask(A, o) {
    if (A.type === 'turn') return {
      meta: `${S.G.roundName()} ${junme()}巡目 ・ 打牌`,
      task: `【お願い】次の打牌について助言して。${o.riichi.length ? '立直も可能(立直かダマかも判断して)。' : ''}${o.tsumo ? 'ツモ和了も可能。' : ''}${o.kyuushu ? '九種九牌で流局も可能。' : ''}
1行目は「おすすめ: 打○○」(立直なら「打○○で立直」、聴牌ダマなら「打○○でダマ」、和了なら「ツモ」)。続けて「・」で理由を2〜4行(牌効率/打点/点数状況/場況・安全度のうち重要なもの)。エンジンと違う牌を選ぶなら理由を書く。最大6行。`
    };
    const opts = [o.ron && 'ロン', o.pon && 'ポン', o.chi.length && 'チー', o.kan && 'カン'].filter(Boolean).join('/');
    return {
      meta: `${S.G.roundName()} ・ 鳴き判断 (${RELNAME[rel(o.from)]}の${MJ.tileName(o.tile)})`,
      task: `【お願い】${RELNAME[rel(o.from)]}が ${MJ.tileName(o.tile)} を打牌した。あなたは ${opts} が可能。鳴くべきか助言して。
1行目は「おすすめ: ポン(打○○)」「おすすめ: チー(○○○)」「おすすめ: ロン」「おすすめ: スルー」のどれか。続けて「・」で理由を2〜3行(速度・打点・役の有無・点数状況・守備)。最大5行。`
    };
  }
  async function coach(kind, q) {
    const G = S.G;
    if (!G || !G.h) { msgAdd('a', '対局が始まってから話しかけてね。'); return; }
    if (!S.sampleOK) { msgAdd('a', 'Claudeを呼び出せない状態なので、エンジン解析だけ表示しています。'); return; }
    const pd = S.pending, A = pd && S.analysis ? S.analysis : null;
    if (kind === 'advice' && !A) return;
    stopCoach('(中断)');
    const ctl = coachCtl = new AbortController(); coachKind = kind;
    let meta, task, compact;
    if (kind === 'advice') {
      ({ meta, task } = adviceTask(A, pd.req.opts));
      const P = G.h.P[S.me];
      compact = `[${meta}の相談] 手牌: ${MJ.sortIds(P.hand.filter(id => id !== P.drawn)).map(MJ.tileName).join(' ')}${P.drawn != null ? ' ツモ ' + MJ.tileName(P.drawn) : ''}`;
    } else {
      meta = `${G.roundName()} ${junme()}巡目`;
      msgAdd('q', q);
      task = `【プレイヤーの発言】\n${q}`;
      compact = `[${meta}] ${q}`;
    }
    const el = coachEl = msgAdd('a thinking', '考え中…', meta);
    const callNote = pd && pd.req.type === 'call' ? `\n(今は${RELNAME[rel(pd.req.opts.from)]}の${MJ.tileName(pd.req.opts.tile)}に対する鳴き判断の場面)` : '';
    const ctx = `【現在の局面】\n${stateText(S.me)}\n\n【エンジン解析】\n${handFacts(S.me)}${A ? '\n' + engineLinesForPrompt(A) : ''}${callNote}\n\n${task}`;
    const turns = [{ role: 'user', content: COACH_RULES }, ...S.convo.slice(-16), { role: 'user', content: ctx }];
    try {
      const { text } = await S.sample(turns, { signal: ctl.signal, modelTier: S.tier, cache: false, onText: ({ text }) => { el.textContent = text; el.classList.remove('thinking'); } });
      const final = text + (kind === 'advice' ? callCheck(A, text) : '');
      el.textContent = final; el.classList.remove('thinking');
      S.convo.push({ role: 'user', content: compact }, { role: 'assistant', content: final });
      if (S.convo.length > 40) S.convo.splice(0, S.convo.length - 40);
    } catch (e) {
      el.classList.remove('thinking');
      if (e.code === 'cancelled') return;
      if (DENIED.includes(e.code)) { disableClaude('Claudeの利用が許可されていないため、エンジン解析のみで続けます。'); el.textContent = 'Claudeの利用が許可されていません。エンジン解析を参考にしてね。'; return; }
      el.textContent = (e.text ? e.text + '\n' : '') + (e.code === 'rate_limited' ? '(利用上限に達しました。少し待ってから送ってね)' : '(応答が途切れました。もう一度送ってみて)');
    } finally { if (coachCtl === ctl) { coachCtl = null; coachEl = null; } }
  }

  // 手牌の「おすすめ牌に印」: AI の 1 位の牌。赤5と普通の5、ツモ切りと手出しも区別して、その 1 枚に印を付ける
  function setBest(A) {
    if (A.type !== 'turn') return;
    if (!A.miai) { A.bestK = A.engK; A.bestId = A.engId; return; }
    const d = A.miai.best.d;
    if (!d) { A.bestK = -1; A.bestId = null; return; }
    A.bestK = d.kind; A.bestId = hintId(d);
  }
  function hintId(d) {
    const P = S.G && S.G.h && S.G.h.P[S.me]; if (!P) return null;
    if (d.id != null && P.hand.includes(d.id)) return d.id;
    const same = P.hand.filter(id => (id >> 2) === d.kind);
    const match = d.red == null ? same : same.filter(id => MJ.isRed(id) === d.red);
    const drawn = P.drawn;
    if (drawn != null && match.includes(drawn) && d.tsumogiri !== false) return drawn;
    return match.find(id => id !== drawn) ?? match[0] ?? null;
  }
  function startAdvice() {
    const pd = S.pending; if (!pd) return;
    const o = pd.req.opts;
    S.analysis = pd.req.type === 'turn' ? analyzeTurn(S.me, o) : analyzeCall(S.me, o);
    S.analysis.miai = null;
    const usePxr = !!(S.pxr && S.assistPxr && !S.pxr.broken);
    const useEps = !usePxr && !!(S.eps && S.assistEps && !S.eps.broken);
    const useMiai = !usePxr && !useEps && S.miai && S.assistMiai;
    S.analysis.ai = !!(useMiai || usePxr || useEps); // AI が考え終わるまでは A.miai が空
    $('#engine').innerHTML = `<div class="eng-rec">${esc(localComment(S.analysis))}</div>` + engineHTML(S.analysis);
    if (S.assistNote) { postEvent(S.assistNote); say(S.assistNote); S.assistNote = ''; }
    if (useMiai) {
      // Miai の推奨は裏で計算が終わりしだい差し替える。それまで手牌の印は出さない
      // (簡易エンジンの印が先に出て、あとから Miai の牌に移るのを防ぐ)
      const A = S.analysis;
      if (A.type === 'turn') { A.bestK = -1; A.bestId = null; }
      $('#engine').insertAdjacentHTML('afterbegin', '<p class="muted miai-wait">Miai' + S.miai.bots[S.me] + ' が考え中…' + (S.catchUp ? '（この局の流れを読み込んでいます）' : '') + '</p>');
      S.catchUp = false;
      S.miai.ready(S.me).then(() => {
        if (S.analysis !== A || S.pending !== pd) return;
        A.miai = miaiView(S.miai.advice(S.me), S.miai.bots[S.me]);
        // 印は Miai の 1 位の牌。1 位が打牌でない(ツモ・カンなど)ときは印なし。Miai が使えなければ簡易エンジンの牌
        setBest(A);
        $('#engine').innerHTML = `<div class="eng-rec">${esc(localComment(A))}</div>` + engineHTML(A);
        render();
        sayAdvice(A);
        if (!S.sampleOK) engineNote(A, o);
      });
    }
    if (usePxr) {
      const A = S.analysis;
      if (A.type === 'turn') { A.bestK = -1; A.bestId = null; }
      $('#engine').insertAdjacentHTML('afterbegin', '<p class="muted miai-wait">pxr が考え中…</p>');
      S.pxr.advise(S.G, S.me, pd.req).then(r => {
        if (S.analysis !== A || S.pending !== pd) return;
        if (!r) return assistFailed('pxr');
        A.miai = pxrView(r);
        setBest(A);
        $('#engine').innerHTML = `<div class="eng-rec">${esc(localComment(A))}</div>` + engineHTML(A);
        render();
        sayAdvice(A);
        if (!S.sampleOK) engineNote(A, o);
      });
    }
    if (useEps) {
      const A = S.analysis;
      if (A.type === 'turn') { A.bestK = -1; A.bestId = null; }
      $('#engine').insertAdjacentHTML('afterbegin', '<p class="muted miai-wait">Epsilon が考え中…</p>');
      S.eps.advise(S.G, S.me, pd.req).then(r => {
        if (S.analysis !== A || S.pending !== pd) return;
        if (!r) return assistFailed('Epsilon');
        A.miai = epsView(r);
        setBest(A);
        $('#engine').innerHTML = `<div class="eng-rec">${esc(localComment(A))}</div>` + engineHTML(A);
        render();
        sayAdvice(A);
        if (!S.sampleOK) engineNote(A, o);
      });
    }
    $('#ask').disabled = !S.sampleOK;
    render();
    if (shouldAutoAsk(S.analysis)) coach('advice');
    else if (!S.sampleOK && !useMiai && !usePxr && !useEps) engineNote(S.analysis, o);
    if ((useMiai || usePxr || useEps) && adviceOn(S.analysis)) say('考え中…'); else sayAdvice(S.analysis);
  }
  // Claudeなしのときは、エンジンのおすすめを相談欄に流す
  // おすすめを出すか (毎打牌 / 重要な場面のみ / 出さない)
  function adviceOn(A) {
    if (S.freq === 'manual') return false;
    if (S.freq === 'key') return A.type === 'call' || A.tenpai.length > 0 || A.threats.length > 0 || A.sh <= 1;
    return true;
  }
  // 対局中に頻度を「出さない」から切り替えたとき、今の打牌のアシスタント欄の文章をその場で出す
  // (AI が考え中なら、考え終わったときに出るので何もしない)
  function noteNow() {
    const A = S.analysis, pd = S.pending;
    if (!A || !pd || S.sampleOK || (A.ai && !A.miai)) return;
    engineNote(A, pd.req.opts);
  }
  function engineNote(A, o) {
    if (!adviceOn(A) || A.noted) return;
    A.noted = true; // 同じ打牌で 2 回出さない
    msgAdd('a', localComment(A), adviceTask(A, o).meta);
  }
  // 「出さない」のときはアシスタント欄の中身をしまう (おすすめ表示の選択欄だけ残す)
  function syncCoach() { $('.coach').classList.toggle('off', S.freq === 'manual'); }

  // ---------- 成績 (このブラウザの中だけに保存) ----------
  const Stats = {
    KEY: 'mj-stats-v1', cur: null, hand: null,
    load() { try { const d = JSON.parse(localStorage.getItem(this.KEY) || 'null'); if (!d || !Array.isArray(d.games)) return { games: [] }; d.games = d.games.filter(g => g && typeof g.id === 'number' && Array.isArray(g.opp)); return d; } catch (e) { return { games: [] }; } },
    save(d) { try { localStorage.setItem(this.KEY, JSON.stringify(d)); } catch (e) { } },
    put() {
      if (!this.cur) return;
      const d = this.load(), i = d.games.findIndex(g => g.id === this.cur.id);
      if (i >= 0) d.games[i] = this.cur; else d.games.push(this.cur);
      if (d.games.length > 2000) d.games.splice(0, d.games.length - 2000);
      this.save(d);
    },
    // 2026-12-22 より前の三麻は、ツモの打点を 3 人払いで数えていた。牌譜が残っている対局だけ、牌譜から数え直す
    fixOldSanma() { try { this.fixOldSanma0(); } catch (e) { console.warn(e); } },
    fixOldSanma0() {
      const d = this.load(), pf = new Map(PaifuStore.load().map(x => [x.id, x])); let changed = false;
      for (const g of d.games) {
        if (g.n !== 3 || g.tsumoFix || !g.tsumo) continue;
        const x = pf.get(g.id); if (!x || !x.json || !Array.isArray(x.json.log)) continue;
        let win = 0, tsumo = 0, pts = 0, ok = true;
        for (const k of x.json.log) {
          const res = k[k.length - 1]; if (!Array.isArray(res) || res[0] !== '和了') continue;
          for (let i = 2; i < res.length; i += 2) {
            const w = res[i]; if (w[0] !== x.me) continue;
            const m = /(?:(\d+)-)?(\d+)点(∀)?/.exec(w[3]); if (!m) { ok = false; continue; }
            win++; if (w[0] === w[1]) tsumo++;
            pts += m[1] ? +m[1] + +m[2] : m[3] ? +m[2] * 2 : +m[2];
          }
        }
        if (!ok || win !== g.win || tsumo !== g.tsumo) continue; // 牌譜と回数が合わない対局は触らない
        g.winPts = pts; g.tsumoFix = 1; changed = true;
      }
      if (changed) this.save(d);
    },
    startGame(G) {
      const opp = G.players.filter((p, s) => s !== S.me).map(p => p.type).sort();
      this.cur = { id: Date.now(), at: new Date().toISOString(), rule: G.rule, length: G.length, n: G.n, opp, done: false, tsumoFix: 1,
        hands: 0, win: 0, tsumo: 0, winPts: 0, dealin: 0, dealinPts: 0, riichi: 0, furo: 0, draw: 0, drawTen: 0, rank: null, score: null };
      this.hand = null;
      this.put();
    },
    onEvent(G, type, d) {
      const c = this.cur; if (!c) return;
      const me = S.me;
      // 局数・立直・副露は、局が終わったときに数える (途中でやめた局は数えない)
      if (type === 'handStart') { this.hand = { riichi: false, furo: false }; return; }
      if (type === 'gameover') {
        c.done = true; c.rank = d.ranking.indexOf(me) + 1; c.score = G.players[me].score;
        this.put(); return;
      }
      const H = this.hand; if (!H) return;
      if (type === 'riichi' && d.seat === me) H.riichi = true;
      if (type === 'call' && d.seat === me) H.furo = true;
      if (type === 'result') {
        c.hands++; if (H.riichi) c.riichi++; if (H.furo) c.furo++;
        const val = (w, tsumo) => {
          const isD = w.seat === G.dealer;
          if (!tsumo) return MJ.payOf(w.result.base, isD, false).ron;
          // 三麻はツモ損 (払うのは 2 人)
          const p = MJ.payOf(w.result.base, isD, true);
          return isD ? p.all * (G.n - 1) : p.dealer + p.child * (G.n - 2);
        };
        if (d.kind === 'tsumo' || d.kind === 'ron') {
          const mine = d.winners.find(w => w.seat === me);
          if (mine) { c.win++; c.winPts += val(mine, d.kind === 'tsumo'); if (d.kind === 'tsumo') c.tsumo++; }
          else if (d.kind === 'ron' && d.from === me) { c.dealin++; c.dealinPts += d.winners.reduce((a, w) => a + val(w, false), 0); }
        } else if (d.kind === 'draw') { c.draw++; if (d.tenpai.includes(me)) c.drawTen++; }
        this.hand = null;
        this.put();
      }
    }
  };
  const OPP_NAME = { miai: 'MiaiB', miaiA: 'MiaiA', miaiC: 'MiaiC', pxr: 'pxr', epsilon: 'Epsilon', cpu2: 'CPU 強め', cpu: 'CPU 標準', claude: 'Claude' };
  function oppLabel(opp) {
    const cnt = {};
    for (const t of opp) cnt[t] = (cnt[t] || 0) + 1;
    return Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a] || a.localeCompare(b)).map(t => OPP_NAME[t] + (cnt[t] > 1 ? '×' + cnt[t] : '')).join('・');
  }
  // ---------- 牌譜の保存・書き出し ----------
  const PaifuStore = {
    KEY: 'mj-paifu-v1', MAX: 30,
    load() { try { const l = JSON.parse(localStorage.getItem(this.KEY) || '[]'); return Array.isArray(l) ? l.filter(x => x && x.json) : []; } catch (e) { return []; } },
    save(list) {
      // 容量がいっぱいなら古いものから消して入れ直す
      for (;;) { try { localStorage.setItem(this.KEY, JSON.stringify(list)); return true; } catch (e) { if (list.length <= 1) return false; list = list.slice(1); } }
    },
    put(item) { const l = this.load().filter(x => x.id !== item.id); l.push(item); l.sort((a, b) => a.id - b.id); this.save(l.slice(-this.MAX)); },
    get(id) { return this.load().find(x => x.id === id); },
    // 対局中の牌譜を保存 (1局終わるごと)
    keep() { if (S.rec && !S.rec.broken && S.rec.log.length) this.put(Object.assign({}, S.recInfo, { json: S.rec.json() })); }
  };
  const fmtAt = at => { const dt = new Date(at); return `${dt.getMonth() + 1}/${dt.getDate()} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`; };
  const modeLabel = g => `${g.n === 3 ? '三麻' : '四麻'}・${g.rule === 'tenhou' ? '天鳳' : '雀魂'}・${g.length === 2 ? '東南' : '東風'}`;
  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) { }
    try { const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok; } catch (e) { return false; }
  }
  function download(name, text) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  const ymd = at => { const d = new Date(at); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`; };
  // 牌譜の画面: コピー・保存・検討サイトへ
  function showPaifu(id) {
    const g = PaifuStore.get(id), ov = $('#paifu');
    if (!g) return;
    const text = JSON.stringify(g.json);
    const hands = g.json.log.length;
    ov.innerHTML = `<div class="dlg pf"><h2>牌譜</h2>
      <p class="pf-info">${fmtAt(g.at)} ・ ${modeLabel(g)} ・ ${hands}局${g.done ? ` ・ ${g.rank}位` : ' ・ 途中まで'}<br>検討サイトでは、席「<b>${esc(g.json.name[g.me])}</b>」を選んでください。</p>
      <div class="pf-btns">
        <a class="primary pf-a" data-site="miai" href="https://riichi.miai.moe/" target="_blank" rel="noopener">🧠 Miai で検討する</a>
        ${g.n === 4 ? '<a class="stats-btn pf-a" data-site="mortal" href="https://mjai.ekyu.moe/" target="_blank" rel="noopener">🔍 Mortal で検討する</a>' : ''}
        <a class="stats-btn pf-a" href="https://tenhou.net/6/#json=${encodeURIComponent(text)}" target="_blank" rel="noopener">▶ 天鳳の牌譜ビューアで再生</a>
        <button class="stats-btn" data-pf="copy">📋 牌譜をコピー</button>
        <button class="stats-btn" data-pf="file">💾 ファイルで保存</button>
      </div>
      <p class="pf-msg" id="pf-msg" aria-live="polite"></p>
      <p class="st-note">牌譜は天鳳形式 (tenhou.net/6) です。「検討する」を押すと牌譜をコピーして検討サイトを開くので、サイトの入力欄に貼り付けて、席「${esc(g.json.name[g.me])}」を選んでください。${g.n === 4 ? 'Mortal (mjai.ekyu.moe) は「Custom log」に貼り付けます (四人麻雀のみ。東風戦は検討できないことがあります)。' : ''}直近${PaifuStore.MAX}対局ぶんをこの端末に保存しています。</p>
      <div class="st-actions"><button class="primary" id="pf-close">閉じる</button></div></div>`;
    ov.hidden = false;
    const msg = t => { $('#pf-msg').textContent = t; };
    ov.querySelectorAll('[data-pf]').forEach(b => b.onclick = async () => {
      const k = b.dataset.pf;
      if (k === 'file') { download(`麻雀練習卓_牌譜_${ymd(g.at)}.json`, text); return msg('ファイルを保存しました。'); }
      const ok = await copyText(text);
      msg(ok ? '牌譜をコピーしました。' : 'コピーできませんでした。「ファイルで保存」を使ってください。');
    });
    // 検討サイトのリンク: 押したときに牌譜をコピーしてから、新しいタブで開く (リンクなのでスマホでもブロックされない)
    ov.querySelectorAll('[data-site]').forEach(a => a.onclick = () => {
      copyText(text).then(ok => msg(ok ? '牌譜をコピーしました。開いたサイトの入力欄に貼り付けてください。' : 'コピーできませんでした。「ファイルで保存」して、サイトに読み込ませてください。'));
    });
    $('#pf-close').onclick = () => { ov.hidden = true; };
  }
  // 成績と牌譜のバックアップ (書き出し・読み込み)
  function exportBackup() {
    const data = { app: 'mahjong-practice', kind: 'backup', v: 1, at: new Date().toISOString(), stats: Stats.load(), paifu: PaifuStore.load() };
    download(`麻雀練習卓_成績_${ymd(Date.now())}.json`, JSON.stringify(data));
  }
  // 読み込んだファイルの中身は信用しない: 決まった項目だけを、決まった型で写し取る (使えない記録は null)
  const okNum = x => typeof x === 'number' && isFinite(x);
  function cleanHead(g) {
    if (!g || !okNum(g.id) || !Array.isArray(g.opp)) return null;
    const n = g.n === 3 ? 3 : 4, t = new Date(typeof g.at === 'string' ? g.at : g.id);
    return { id: g.id, at: (isNaN(t) ? new Date(0) : t).toISOString(), rule: g.rule === 'tenhou' ? 'tenhou' : 'majsoul', length: g.length === 2 ? 2 : 1, n,
      opp: g.opp.filter(x => typeof x === 'string' && Object.prototype.hasOwnProperty.call(OPP_NAME, x)).slice(0, 3), done: g.done === true && [1, 2, 3, 4].includes(g.rank) && g.rank <= n, rank: [1, 2, 3, 4].includes(g.rank) && g.rank <= n ? g.rank : null };
  }
  function cleanGame(g) {
    const o = cleanHead(g); if (!o) return null;
    for (const k of ['hands', 'win', 'tsumo', 'winPts', 'dealin', 'dealinPts', 'riichi', 'furo', 'draw', 'drawTen']) o[k] = okNum(g[k]) && g[k] >= 0 ? g[k] : 0;
    o.score = okNum(g.score) ? g.score : null;
    if (g.tsumoFix === 1) o.tsumoFix = 1;
    return o;
  }
  function cleanPaifu(x) {
    const o = cleanHead(x), j = x && x.json;
    if (!o || !j || !Array.isArray(j.name) || !j.name.every(s => typeof s === 'string') || !Array.isArray(j.log) || !j.log.every(Array.isArray)) return null;
    if (![0, 1, 2, 3].includes(x.me) || x.me >= o.n) return null;
    return Object.assign(o, { me: x.me, json: j });
  }
  function importBackup(file, done) {
    const fr = new FileReader();
    fr.onload = () => {
      let d;
      try { d = JSON.parse(fr.result); } catch (e) { return done('ファイルを読めませんでした（JSON ではありません）。'); }
      if (!d || d.app !== 'mahjong-practice' || !d.stats || !Array.isArray(d.stats.games)) return done('麻雀練習卓の成績ファイルではないようです。');
      const cur = Stats.load(), have = new Set(cur.games.map(g => g.id));
      const games = d.stats.games.map(cleanGame).filter(Boolean), add = games.filter(g => !have.has(g.id) && have.add(g.id));
      cur.games = cur.games.concat(add).sort((a, b) => a.id - b.id); Stats.save(cur);
      let pf = 0;
      if (Array.isArray(d.paifu)) { const l = PaifuStore.load(), ids = new Set(l.map(x => x.id)); for (const x of d.paifu.map(cleanPaifu)) if (x && !ids.has(x.id)) { ids.add(x.id); l.push(x); pf++; } l.sort((a, b) => a.id - b.id); PaifuStore.save(l.slice(-PaifuStore.MAX)); }
      Stats.fixOldSanma();
      const dup = games.length - add.length;
      done(add.length ? `${add.length}対局ぶんの成績を読み込みました${dup ? `（すでにあった${dup}対局は飛ばしました）` : ''}。${pf ? `牌譜も${pf}件読み込みました。` : ''}` : `新しい成績はありませんでした（このファイルの${dup}対局は、もう読み込まれています）。${pf ? `牌譜は${pf}件読み込みました。` : ''}`);
    };
    fr.onerror = () => done('ファイルを読めませんでした。');
    fr.readAsText(file);
  }
  // 四人麻雀と三人麻雀は分けて見せる。開いたときは最後に遊んだほう
  function openStats(back) {
    const g = Stats.load().games, last = g[g.length - 1];
    showStats.f = Object.assign({ opp: 'all', rule: 'all' }, showStats.f, { n: last && last.n === 3 ? 3 : 4 });
    showStats(back);
  }
  function showStats(back) {
    const ov = $('#stats'), f = showStats.f, all = Stats.load().games.filter(g => (g.n || 4) === f.n);
    const opps = [...new Set(all.map(g => oppLabel(g.opp)))];
    if (f.opp !== 'all' && !opps.includes(f.opp)) f.opp = 'all';
    const gs = all.filter(g => (f.opp === 'all' || oppLabel(g.opp) === f.opp) && (f.rule === 'all' || g.rule === f.rule));
    const sum = k => gs.reduce((a, g) => a + (g[k] || 0), 0);
    const hands = sum('hands'), done = gs.filter(g => g.done && g.rank);
    const pct = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '—';
    const ranks = [1, 2, 3, 4].map(r => done.filter(g => g.rank === r).length);
    const lastRank = done.filter(g => g.rank === (g.n || 4)).length;
    const avgRank = done.length ? (done.reduce((a, g) => a + g.rank, 0) / done.length).toFixed(2) : '—';
    const avg = (a, b) => b ? Math.round(a / b).toLocaleString() : '—';
    const card = (k, v, s) => `<div class="st-card"><div class="k">${k}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
    const bar = done.length ? `<div class="st-ranks">${ranks.map((n, i) => n ? `<span class="r${i + 1}" style="flex:${n}">${i + 1}位 ${n}</span>` : '').join('')}</div>` : '';
    const pfIds = new Set(PaifuStore.load().map(x => x.id));
    const recent = gs.slice().reverse().slice(0, 10).map(g => {
      const dt = new Date(g.at), ds = `${dt.getMonth() + 1}/${dt.getDate()} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
      return `<tr><td>${ds}</td><td>${g.done ? `<b>${g.rank}位</b>` : '<span class="muted">途中まで</span>'}</td><td class="num">${g.score != null ? g.score.toLocaleString() + '点' : ''}</td><td>${esc(oppLabel(g.opp))}</td><td>${g.rule === 'tenhou' ? '天鳳' : '雀魂'}${g.length === 2 ? '・東南' : ''}</td><td>${pfIds.has(g.id) ? `<button class="mini" data-pfid="${g.id}">牌譜</button>` : ''}</td></tr>`;
    }).join('');
    const sel = (id, cur, opts) => `<select id="${id}">${opts.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    ov.innerHTML = `<div class="dlg"><h2>成績</h2>
      <div class="st-tabs" role="group">${[[4, '四人麻雀'], [3, '三人麻雀']].map(([n, l]) => `<button type="button" data-stn="${n}" aria-pressed="${f.n === n}">${l}</button>`).join('')}</div>
      <div class="st-filters">対戦相手 ${sel('st-opp', f.opp, [['all', 'すべて'], ...opps.map(o => [o, o])])} ルール ${sel('st-rule', f.rule, [['all', 'すべて'], ['majsoul', '雀魂'], ['tenhou', '天鳳']])}</div>
      ${gs.length ? `
      <div class="st-grid">
        ${card('平均順位', avgRank, `${done.length}戦`)}
        ${card('トップ率', pct(ranks[0], done.length))}
        ${card('ラス率', pct(lastRank, done.length))}
        ${card('和了率', pct(sum('win'), hands), `${sum('win')} / ${hands}局`)}
        ${card('放銃率', pct(sum('dealin'), hands), `${sum('dealin')} / ${hands}局`)}
        ${card('立直率', pct(sum('riichi'), hands), `${sum('riichi')} / ${hands}局`)}
        ${card('副露率', pct(sum('furo'), hands), `${sum('furo')} / ${hands}局`)}
        ${card('ツモ率', pct(sum('tsumo'), sum('win')), '和了のうち')}
        ${card('平均打点', avg(sum('winPts'), sum('win')), '和了1回あたり')}
        ${card('平均放銃点', avg(sum('dealinPts'), sum('dealin')), '放銃1回あたり')}
        ${card('流局時聴牌率', pct(sum('drawTen'), sum('draw')), `${sum('drawTen')} / ${sum('draw')}回`)}
      </div>
      ${bar}
      <table class="st-recent"><tbody>${recent}</tbody></table>` : '<p class="muted">まだ記録がありません。対局すると自動で記録されます。</p>'}
      <p class="st-note">局ごとの数字は途中でやめた対局も含みます。順位は最後まで打った対局だけ。成績と牌譜はこのブラウザの中に保存されます。ほかの端末やブラウザに移すときや、念のための控えには「書き出す」を使ってください。</p>
      <div class="st-io"><button class="stats-btn" id="st-export">💾 成績と牌譜を書き出す</button><button class="stats-btn" id="st-import">📂 読み込む</button><input type="file" id="st-file" accept=".json,application/json" hidden></div>
      <p class="pf-msg" id="st-msg" aria-live="polite">${esc(showStats.msg || '')}</p>
      <div class="st-actions"><button class="danger" id="st-reset">記録を消す</button><button class="primary" id="st-close">${back ? '戻る' : '閉じる'}</button></div></div>`;
    showStats.msg = '';
    ov.querySelectorAll('[data-pfid]').forEach(b => b.onclick = () => showPaifu(+b.dataset.pfid));
    $('#st-export').onclick = exportBackup;
    $('#st-import').onclick = () => $('#st-file').click();
    $('#st-file').onchange = e => { const f = e.target.files[0]; if (f) importBackup(f, m => { showStats.msg = m; showStats(back); }); };
    ov.hidden = false;
    $('#st-opp').onchange = e => { f.opp = e.target.value; showStats(back); };
    $('#st-rule').onchange = e => { f.rule = e.target.value; showStats(back); };
    ov.querySelectorAll('[data-stn]').forEach(b => b.onclick = () => { f.n = +b.dataset.stn; showStats(back); $(`#stats [data-stn="${f.n}"]`).focus(); });
    $('#st-close').onclick = () => { ov.hidden = true; };
    $('#st-reset').onclick = () => {
      if (!$('#st-reset').dataset.sure) { $('#st-reset').dataset.sure = '1'; $('#st-reset').textContent = 'もう一度押すと、四人・三人とも全部消えます'; return; }
      Stats.save({ games: [] }); PaifuStore.save([]);
      // 対局中なら、その対局はここから先だけ数える
      if (Stats.cur && !Stats.cur.done) { Object.assign(Stats.cur, { hands: 0, win: 0, tsumo: 0, winPts: 0, dealin: 0, dealinPts: 0, riichi: 0, furo: 0, draw: 0, drawTen: 0 }); Stats.put(); }
      else Stats.cur = null;
      showStats(back);
    };
  }

  // ---------- エージェント ----------
  // 対局を途中でやめたら、その対局の進行をここで止める
  const QUIT = new Error('quit');
  async function agent(seat, req) {
    const G = S.G; if (G.quit) throw QUIT;
    const r = await agentInner(seat, req);
    if (G.quit) throw QUIT;
    return r;
  }
  async function agentInner(seat, req) {
    const p = S.G.players[seat];
    if (p.type === 'human') return humanDecide(seat, req);
    if (p.type === 'claude' && S.sampleOK && req.type === 'turn') { await sleep(waitOf(S.speedLv)); return claudeTurn(seat, req); }
    // 暗槓への国士無双ロン (雀魂ルール): AI 側は迷わずロン (AI の学習データにほとんど無い場面のため)
    if (req.type === 'call' && req.opts.ankan) return req.opts.ron ? { type: 'ron' } : { type: 'pass' };
    // 打牌のテンポをそろえる: 手番が来てから「目標時間」になるまで待つ(考えがそれより長ければ待たない)
    const t0 = performance.now();
    let r = null;
    if (isMiai(p.type) && S.miai) {
      r = await S.miai.decide(S.G, seat, req);
      if (req.type === 'turn') { MIAI_T.push(performance.now() - t0); if (MIAI_T.length > 24) MIAI_T.shift(); }
    }
    if (p.type === 'pxr' && S.pxr) r = await S.pxr.decide(S.G, seat, req);
    if (p.type === 'epsilon' && S.eps) r = await S.eps.decide(S.G, seat, req);
    if (!r) r = MJ.cpuDecide(S.G, seat, req, p.type !== 'cpu');
    if (req.type === 'turn') await sleep(Math.max(0, paceTarget(p.type) - (performance.now() - t0)));
    return r;
  }
  async function humanDecide(seat, req) {
    const G = S.G, P = G.h.P[seat], o = req.opts, A = S.auto;
    // 自動和了
    if (A.win && ((req.type === 'turn' && o.tsumo) || (req.type === 'call' && o.ron))) { await sleep(300); return { type: req.type === 'turn' ? 'tsumo' : 'ron' }; }
    if (req.type === 'turn') {
      // 自動北抜き (三麻)
      if (A.kita && o.kita) { await sleep(300); return { type: 'kita' }; }
      // 自動ツモ切り (和了できるときは聞く)
      if (A.tsumogiri && !o.tsumo && o.drawn != null && o.discards.includes(o.drawn)) { await sleep(350); return { type: 'discard', tile: o.drawn }; }
    }
    if (req.type === 'call' && A.nocall) {
      // 鳴きなし ON (雀魂と同じ): ロン以外は聞かずにスキップ
      if (!o.ron) return { type: 'pass' };
      req = { type: 'call', opts: Object.assign({}, o, { pon: false, kan: false, chi: [] }) };
    }
    // 立直後: 和了・カンがなければ自動ツモ切り
    if (req.type === 'turn' && P.riichi && !o.tsumo && !o.ankan.length && !o.kita) { await sleep(450); return { type: 'discard', tile: o.drawn }; }
    if (S.reserve != null) {
      const id = S.reserve; S.reserve = null;
      // ツモ和了できるときは予約を使わず、いつも通り選ばせる
      if (req.type === 'turn' && !o.tsumo && o.discards.includes(id)) {
        render(); await sleep(400);
        addLog(`予約していた打${MJ.tileName(id)}を切りました`);
        return { type: 'discard', tile: id };
      }
    }
    alertChoice(req);
    return new Promise(res => { S.pending = { at: performance.now(), seat, req, resolve: res }; startAdvice(); });
  }
  async function claudeTurn(seat, req) {
    const G = S.G, o = req.opts, P = G.h.P[seat];
    if (o.tsumo) return { type: 'tsumo' };
    const cpu = MJ.cpuDecide(G, seat, req, true);
    if (cpu.type !== 'discard') return cpu;
    if (P.riichi) return cpu;
    const A = analyzeTurn(seat, o);
    const allowedNames = [...new Set(o.discards.map(id => MJ.NAMES[id >> 2]))];
    const rList = [...new Set(o.riichi.map(id => MJ.NAMES[id >> 2]))];
    const prompt = `あなたは麻雀(雀魂ルール: 四人打ち, 赤ドラ3枚, 喰いタンあり, 25000点持ち)の対戦者として、勝つために打っている。次に切る牌を1枚選べ。

${stateText(seat)}

エンジン解析(参考):
${engineLinesForPrompt(A)}

切れる牌: ${allowedNames.join(' ')}
${rList.length ? '立直できる打牌: ' + rList.join(' ') : '立直はできない'}
JSONのみで回答: {"discard":"5m","riichi":false}  (牌表記は 1m〜9m, 1p〜9p, 1s〜9s, 東 南 西 北 白 發 中)`;
    try {
      const r = await S.sample.json(prompt, { modelTier: S.oppTier });
      const k = MJ.parseKind(r && r.discard);
      const ids = o.discards.filter(id => (id >> 2) === k);
      if (!ids.length) throw { code: 'bad_tile' };
      const tile = MJ.pickId(ids, k, o.drawn);
      return { type: 'discard', tile, riichi: !!r.riichi && o.riichi.includes(tile) };
    } catch (e) {
      if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(e.code)) disableClaude('Claudeの利用が許可されていないため、Claude席はCPU(強め)で打ちます。');
      else addLog(`${G.players[seat].name}: 応答を読めなかったのでCPUの判断で打牌`, 'muted');
      return cpu;
    }
  }
  function disableClaude(msg) {
    if (!S.sampleOK) return;
    S.sampleOK = false; addLog(msg, 'warn');
    $('#ask').disabled = true;
  }

  // ---------- イベント ----------
  async function emit(type, d) {
    const G = S.G; if (G.quit) throw QUIT;
    await emitInner(type, d);
    if (G.quit) throw QUIT;
  }
  // 3D: 他家が切る牌を、手牌のその位置で持ち上げて見せる。右端 (ツモってきた牌) ならツモ切り、手の中からなら手出し
  async function showPull(G, d) {
    const cur = G.h.P[d.seat].hand.slice(), byId = (a, b) => (a >> 2) - (b >> 2) || a - b;
    let hand, drawnSep = false;
    if (d.drawn == null || (d.tile !== d.drawn && !cur.includes(d.drawn))) hand = cur.concat([d.tile]).sort(byId); // 鳴いた後の打牌
    else if (d.tile === d.drawn) { hand = cur.slice().sort(byId).concat([d.tile]); drawnSep = true; }
    else { hand = cur.filter(id => id !== d.drawn).concat([d.tile]).sort(byId).concat([d.drawn]); drawnSep = true; }
    S.pull = { seat: d.seat, hand, drawnSep, idx: hand.indexOf(d.tile) };
    render();
    await sleep(S.speedLv >= 4.5 ? 260 : 420);
    S.pull = null;
  }
  async function emitInner(type, d) {
    const G = S.G;
    if (S.rec) { S.rec.onEvent(G, type, d); if (type === 'result') PaifuStore.keep(); if (type === 'gameover') { S.recInfo.done = true; S.recInfo.rank = d.ranking.indexOf(S.me) + 1; PaifuStore.keep(); } }
    if (S.miai) await S.miai.onEvent(G, type, d);
    if (S.pxr) await S.pxr.onEvent(G, type, d);
    if (S.eps) await S.eps.onEvent(G, type, d);
    Stats.onEvent(G, type, d);
    if (type === 'handStart') {
      S.reserve = null; S.lift = null; S.handOrder = null; S.alerted = null;
      S.auto = autoDefault(); // 連荘でも途中流局のあとでも、配り直すたびに戻す
      if (S.handsSeen++) $('#chat-log').innerHTML = ''; // 1局ごとにアドバイス欄をクリーンアップ(初回は開始メモを残す)
      S.log = []; addLog(`${G.roundName()} ${G.honba}本場 開始 ・ 親: ${G.players[G.dealer].name}`, 'head');
      if (S.aiFrom) { addLog('AI データの読み込み元: ' + S.aiFrom); S.aiFrom = null; }
      S.analysis = null; $('#engine').innerHTML = engineHTML(null);
      const rk = G.ranking().indexOf(S.me) + 1;
      postEvent(`${G.roundName()} ${G.honba}本場 開始 ・ あなたは${WIND(G.seatWind(S.me))}家 ${G.players[S.me].score}点 (${rk}位)`);
      say(`${G.roundName()}${G.honba ? ' ' + G.honba + '本場' : ''} スタート！あなたは${WIND(G.seatWind(S.me))}家、今${rk}位だよ`);
    }
    if (type === 'discard' && d.seat !== S.me && use3d()) await showPull(G, d);
    if (type === 'discard') Sfx.play(d.riichi ? 'riichi' : null);
    if (type === 'call' || type === 'kan' || type === 'kita') Sfx.play('call');
    if (type === 'discard' && d.riichi) {
      say(d.seat === S.me ? '立直！がんばれ〜' : `${G.players[d.seat].name}が立直！危ない牌に気をつけて`);
      addLog(`${seatLabel(d.seat)} 立直 (宣言牌 ${MJ.tileName(d.tile)})`, 'rch');
      render();
      await callout('立直', 'riichi', [d.seat]);
    }
    if (type === 'call') {
      addLog(`${seatLabel(d.seat)} ${({ chi: 'チー', pon: 'ポン', minkan: 'カン' })[d.type]} ${MJ.tileName(d.tile)}`);
      render(); await callBadge({ chi: 'チー', pon: 'ポン', minkan: 'カン' }[d.type], d.seat);
    }
    if (type === 'kita') {
      addLog(`${seatLabel(d.seat)} 北抜き`);
      render(); await callBadge('北', d.seat);
    }
    if (type === 'kan') {
      addLog(`${seatLabel(d.seat)} ${d.type === 'ankan' ? '暗槓' : '加槓'} ${MJ.NAMES[d.kind]}`);
      render(); await callBadge('カン', d.seat);
    }
    if (type === 'result') {
      render();
      if (d.kind === 'tsumo' || d.kind === 'ron') Sfx.play('win');
      if (d.kind === 'tsumo' || d.kind === 'ron') await callout(d.kind === 'tsumo' ? 'ツモ' : 'ロン', d.kind, d.winners.map(w => w.seat));
      // 流局: 最後の打牌を少し見せてから「流局」を出す
      if (d.kind === 'draw' || d.kind === 'abort') {
        await sleep(1000);
        await callout(d.kind === 'draw' ? (d.nagashi && d.nagashi.length ? '流し満貫' : '流局') : d.reason, 'draw', d.kind === 'abort' ? [] : (d.nagashi || []));
      }
      if (G.quit) throw QUIT; // 演出中に「対局設定に戻る」を押したら、結果の画面は出さない
      return showResult(d);
    }
    if (type === 'gameover') return showGameOver(d);
    render();
  }

  function yakuListHTML(r) {
    if (r.yakuman.length) return r.yakuman.map(y => `<li><span>・${y.name}</span><span>${y.mult > 1 ? y.mult + '倍役満' : '役満'}</span></li>`).join('');
    const L = r.yaku.map(y => `<li><span>・${y.name}</span><span>${y.han}飜</span></li>`);
    if (r.dora) L.push(`<li><span>・ドラ</span><span>${r.dora}飜</span></li>`);
    if (r.aka) L.push(`<li><span>・赤ドラ</span><span>${r.aka}飜</span></li>`);
    if (r.ura) L.push(`<li><span>・裏ドラ</span><span>${r.ura}飜</span></li>`);
    if (r.kita) L.push(`<li><span>・抜きドラ</span><span>${r.kita}飜</span></li>`);
    return L.join('');
  }
  // 和了・立直の瞬間に卓の上へ「ロン」「ツモ」「立直」を約1.5秒表示する
  async function callout(word, cls, seats) {
    const board = document.querySelector('#table .board');
    if (!board) return;
    const G = S.G;
    const el = document.createElement('div');
    el.className = 'callout ' + cls;
    el.setAttribute('role', 'status');
    // 宣言した人の側に寄せて出す (ダブロンは和了った人それぞれの側)。流局・流し満貫は真ん中 (長い文字は横に寄せるとはみ出す)
    const nm = s => esc(s === S.me ? 'あなた' : G.players[s].name);
    el.innerHTML = cls === 'draw' ? `<span class="cw">${word}</span><span class="cn">${seats.map(nm).join('・')}</span>`
      : seats.map(s => `<div class="cg p${rel(s)}"><span class="cw">${word}</span><span class="cn">${nm(s)}</span></div>`).join('');
    board.appendChild(el);
    await sleep(1500);
    el.remove();
  }
  // 鳴きは控えめに: 鳴いた人の側に小さく約1.1秒
  async function callBadge(word, seat) {
    const board = document.querySelector('#table .board');
    if (!board) return;
    const el = document.createElement('div');
    el.className = 'badge p' + rel(seat);
    el.setAttribute('role', 'status');
    el.textContent = word;
    board.appendChild(el);
    await sleep(1100);
    el.remove();
  }
  function showResult(d) {
    {
      const me = S.me, G0 = S.G;
      if (d.kind === 'tsumo' || d.kind === 'ron') {
        const mine = d.winners.find(w => w.seat === me);
        if (mine) say(`やったね！ +${mine.gain.toLocaleString()}点`);
        else if (d.kind === 'ron' && d.from === me) say('どんまい…次は押し引きを見直そう');
        else say(`${G0.players[d.winners[0].seat].name}の和了。次いこう！`);
      } else if (d.kind === 'draw') say(d.nagashi && d.nagashi.includes(me) ? '流し満貫！やったね' : d.tenpai.includes(me) ? '流局。聴牌でよかった！' : '流局だね');
      else say(`${d.reason}で流局だって`);
    }
    const G = S.G, ov = $('#result');
    let head = '', body = '';
    if (d.kind === 'tsumo' || d.kind === 'ron') {
      head = d.kind === 'tsumo' ? 'ツモ' : 'ロン';
      body = d.winners.map(w => {
        const r = w.result;
        const hand = MJ.sortIds(w.hand.filter(id => id !== w.tile));
        if (d.kind === 'tsumo') { /* tile in hand */ }
        const handHTML = hand.map(id => tileHTML(id)).join('') + `<span class="gap"></span>${tileHTML(w.tile, 'wint')}` + `<span class="gap"></span>` + w.melds.map(m => meldHTML(m, w.seat)).join('');
        const pts = r.yakuman.length ? r.limit : `${r.fu}符 ${r.han}飜${r.limit ? ' ' + r.limit : ''}`;
        return `<div class="win-block">
          <div class="win-who"><b>${esc(seatLabel(w.seat))}</b>${d.kind === 'ron' ? ` <span class="muted">← ${esc(G.players[d.from].name)}</span>` : ''}</div>
          <div class="res-hand">${handHTML}</div>
          <ul class="yaku">${yakuListHTML(r)}</ul>${w.pao ? `<p class="muted">包: ${esc(G.players[w.pao.seat].name)}の責任払い(${w.pao.name})</p>` : ''}
          <div class="pts">${pts} <b>+${w.gain.toLocaleString()}</b></div></div>`;
      }).join('');
      body += `<div class="res-dora"><span>ドラ表示 ${d.dora.map(id => tileHTML(id, 'sm')).join('')}</span>${d.ura.length ? `<span>裏 ${d.ura.map(id => tileHTML(id, 'sm')).join('')}</span>` : ''}</div>`;
    } else if (d.kind === 'draw') {
      head = d.nagashi && d.nagashi.length ? '流し満貫' : '流局';
      body = (d.nagashi && d.nagashi.length ? `<p>流し満貫: ${d.nagashi.map(s => esc(G.players[s].name)).join('、')}</p>` : '') + `<p>${d.tenpai.length ? '聴牌: ' + d.tenpai.map(s => esc(G.players[s].name)).join('、') : '全員ノーテン'}</p>` +
        d.tenpai.map(s => `<div class="res-hand small"><span class="muted">${esc(G.players[s].name)}</span> ${d.hands[s].map(id => tileHTML(id, 'sm')).join('')}</div>`).join('');
    } else {
      head = '途中流局';
      // 九種九牌は、宣言した人の名前と手牌も出す
      body = `<p>${d.reason}</p>` + (d.seat != null ? `<div class="res-hand small"><span class="muted">${esc(G.players[d.seat].name)}</span> ${MJ.sortIds(G.h.P[d.seat].hand).map(id => tileHTML(id, 'sm')).join('')}</div>` : '');
    }
    const tbl = G.seats().map(s => `<tr class="${s === S.me ? 'me' : ''}"><td>${WIND(G.seatWind(s))}</td><td>${esc(G.players[s].name)}</td><td class="num">${d.before[s].toLocaleString()}</td><td class="num ${d.deltas[s] > 0 ? 'up' : d.deltas[s] < 0 ? 'down' : ''}">${d.deltas[s] > 0 ? '+' : ''}${d.deltas[s] ? d.deltas[s].toLocaleString() : '±0'}</td><td class="num"><b>${G.players[s].score.toLocaleString()}</b></td></tr>`).join('');
    ov.innerHTML = `<div class="dlg"><h2>${head}</h2>${body}<table class="scores">${tbl}</table><div class="res-btns"><button type="button" class="stats-btn" id="res-min">卓を見る</button><button class="primary" id="next">次へ</button></div></div>` + resultBar(d, head);
    S.laid = S.winTile = null; ov.className = 'ov'; ov.hidden = false;
    addLog(`結果: ${head}`, 'head');
    postEvent(resultSummary(d, head));
    // 「卓を見る」: 結果の窓を画面の下に細くたたみ、全員の河と和了形を見比べられるようにする
    $('#res-min').onclick = () => {
      ov.classList.add('mini');
      // 手牌を倒す人: 和了した人 / 流局は聴牌していた人 / 九種九牌は宣言した人 / 四家立直は全員
      S.laid = d.kind === 'draw' ? d.tenpai : d.kind === 'abort' ? (d.seat != null ? [d.seat] : d.reason === '四家立直' ? G.seats() : []) : d.winners.map(w => w.seat); S.winTile = d.winners && d.winners[0] ? d.winners[0].tile : null; if (S.laid.length) render();
      const t = $('#table').getBoundingClientRect(), bar = ov.querySelector('.res-bar'), room = document.documentElement.clientWidth - t.right - 28;
      // 横に広い画面では、卓の右の空いている所に置く (自分の手牌に重ならないように)
      const side = room >= 330;
      ov.classList.toggle('side', side); bar.style.width = side ? Math.min(560, room) + 'px' : '';
      if (t.top < 0 || (!side && t.bottom > bar.getBoundingClientRect().top)) scrollBy({ top: t.top - 8 });
      $('#res-back').focus({ preventScroll: true });
    };
    $('#res-back').onclick = () => { ov.className = 'ov'; $('#next').focus(); };
    return new Promise(res => { $('#next').onclick = $('#next2').onclick = () => { ov.hidden = true; ov.className = 'ov'; if (S.laid) { S.laid = S.winTile = null; render(); } res(); }; $('#next').focus(); });
  }
  // たたんだときの帯: 和了した人 (流局なら聴牌していた人) の手牌とボタンだけ
  function resultBar(d, head) {
    const G = S.G, row = (s, tiles) => `<div class="rb-row"><b>${esc(G.players[s].name)}</b><div class="res-hand">${tiles}</div></div>`;
    let rows = '';
    if (d.kind === 'tsumo' || d.kind === 'ron') rows = d.winners.map(w => row(w.seat, MJ.sortIds(w.hand.filter(id => id !== w.tile)).map(id => tileHTML(id)).join('') + `<span class="gap"></span>${tileHTML(w.tile, 'wint')}` + (w.melds.length ? '<span class="gap"></span>' + w.melds.map(m => meldHTML(m, w.seat)).join('') : ''))).join('');
    else if (d.kind === 'draw') rows = d.tenpai.map(s => row(s, d.hands[s].map(id => tileHTML(id)).join(''))).join('') || '<p class="muted">全員ノーテン</p>';
    else rows = `<p>${d.reason}</p>` + (d.seat != null ? row(d.seat, MJ.sortIds(G.h.P[d.seat].hand).map(id => tileHTML(id)).join('')) : '');
    return `<div class="res-bar"><div class="rb-hands">${rows}</div><div class="res-btns"><b class="rb-head">${head}</b><button type="button" class="stats-btn" id="res-back">結果に戻る</button><button class="primary" id="next2">次へ</button></div></div>`;
  }
  function resultSummary(d, head) {
    const G = S.G, who = s => s === S.me ? 'あなた' : `${RELNAME[rel(s)]}(${G.players[s].name})`;
    if (d.kind === 'tsumo' || d.kind === 'ron') {
      return d.winners.map(w => {
        const r = w.result;
        const yk = r.yakuman.length ? r.yakuman.map(y => y.name).join('・') : r.yaku.map(y => y.name).concat(r.dora ? ['ドラ' + r.dora] : [], r.aka ? ['赤' + r.aka] : [], r.ura ? ['裏' + r.ura] : [], r.kita ? ['抜き' + r.kita] : []).join('・');
        const pts = r.yakuman.length ? r.limit : `${r.fu}符${r.han}飜${r.limit ? ' ' + r.limit : ''}`;
        const hand = MJ.sortIds(w.hand.filter(id => id !== w.tile)).map(MJ.tileName).join(' ') + (w.melds.length ? ' / 副露 ' + w.melds.map(m => MJ.sortIds(m.tiles).map(MJ.tileName).join('')).join(' ') : '');
        return `結果: ${who(w.seat)}が${head}${d.kind === 'ron' ? `(放銃: ${who(d.from)})` : ''} ${pts} +${w.gain} / 役: ${yk} / 和了牌 ${MJ.tileName(w.tile)} / 手牌 ${hand}`;
      }).join('\n') + ` ／ あなたの点数 ${G.players[S.me].score}`;
    }
    if (d.kind === 'draw') return `結果: 流局${d.nagashi && d.nagashi.length ? '(流し満貫: ' + d.nagashi.map(who).join('、') + ')' : ''} ・ 聴牌: ${d.tenpai.length ? d.tenpai.map(who).join('、') : 'なし'} ／ あなたの点数 ${G.players[S.me].score}`;
    return `結果: 途中流局(${d.reason})`;
  }
  function showGameOver(d) {
    { const rk = d.ranking.indexOf(S.me) + 1; say(rk === 1 ? 'トップ！おめでとう🎉' : rk === 4 ? 'ラスかぁ…もう1回やろう！' : `${rk}位！おつかれさま`); }
    const G = S.G, ov = $('#result');
    // 天鳳: 30000点返し・ウマ10-20 (オカ+20はトップ)
    // 三麻: 40000点返し・ウマ +20/0/-20 (オカ+15はトップ)
    const tenhou = G.rule === 'tenhou', UMA = G.n === 3 ? [20, 0, -20] : [20, 10, -10, -20], RET = G.n === 3 ? 40000 : 30000, OKA = G.n === 3 ? 15 : 20;
    const pt = (s, i) => { const v = (G.players[s].score - RET) / 1000 + UMA[i] + (i === 0 ? OKA : 0); return (v > 0 ? '+' : '') + v.toFixed(1); };
    const rows = d.ranking.map((s, i) => `<tr class="${s === S.me ? 'me' : ''}"><td>${i + 1}位</td><td>${esc(G.players[s].name)}</td><td class="num"><b>${G.players[s].score.toLocaleString()}</b></td>${tenhou ? `<td class="num">${pt(s, i)}</td>` : ''}</tr>`).join('');
    ov.innerHTML = `<div class="dlg"><h2>終局</h2><table class="scores">${rows}</table><div class="st-actions"><button class="stats-btn" id="go-paifu">📄 牌譜・検討</button><button class="stats-btn" id="go-stats">📊 成績を見る</button><button class="primary" id="again">新しく対局する</button></div></div>`;
    $('#go-stats').onclick = () => openStats(true);
    const pfId = S.recInfo && S.recInfo.id;
    if (pfId && PaifuStore.get(pfId)) $('#go-paifu').onclick = () => showPaifu(pfId); else $('#go-paifu').hidden = true;
    ov.className = 'ov'; ov.hidden = false;
    $('#again').onclick = () => { ov.hidden = true; $('#setup').hidden = false; };
  }

  function renderLog() {
    const el = $('#log'); if (!el) return;
    el.innerHTML = S.log.map(l => `<li class="${l.cls}">${esc(l.text)}</li>`).join('');
    el.scrollTop = el.scrollHeight;
  }

  // ---------- 開始 ----------
  // 左のマスコットにしゃべらせる
  function say(text) {
    const b = $('#bubble'); if (!b) return;
    b.textContent = text; b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
  }
  function sayAdvice(A) {
    // おすすめを出さない設定・場面では、マスコットもおすすめを言わない
    if (!S.hint || !A || !adviceOn(A)) return say('じっくり考えてね');
    if (A.miai) return say(`${A.miai.best.label}がおすすめ！（${A.miai.src || 'Miai'}${A.miai.diff ? '' : ' ' + advNum(A.miai, A.miai.best, 0)}）`);
    const first = localComment(A).split('\n')[0].replace(/^おすすめ: /, '');
    say(`${first}がおすすめ！`);
  }
  function alertBox(msg) { S.startNote = msg; }
  // AI を読み込めなかったとき: 対局を始めずに「再読み込み / CPU 強めで始める」を選んでもらう
  function loadFailChoice(name, e) {
    return new Promise(res => {
      const ov = document.createElement('div'); ov.className = 'ov lf-ov';
      ov.innerHTML = `<div class="dlg" role="alertdialog" aria-labelledby="lf-h"><h2 id="lf-h">${esc(name)} を読み込めませんでした</h2>
        <p>通信が不安定だったり、端末のメモリが足りなかったりすると失敗することがあります。</p>
        <p class="lf-err">${esc(String(e && e.message || e))}</p>
        <div class="st-actions"><button class="stats-btn" data-c="cpu">CPU 強めで始める</button><button class="primary" data-c="retry">再読み込みする</button></div></div>`;
      ov.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { ov.remove(); res(b.dataset.c); });
      document.body.appendChild(ov); ov.querySelector('[data-c="retry"]').focus();
    });
  }
  // 使うときに初めて AI のデータを読み込む窓口 (推奨手を対局中に切り替えたとき用)
  function lazyClient(kind, mode) {
    const prog = name => p => { const el = document.querySelector('#engine .miai-wait'); if (el) el.textContent = `${name} を読み込み中… ${Math.round(p * 100)}%`; };
    const ready = () => kind === 'pxr' ? PxrWorker.load(prog('pxr')) : EpsWorker.load(prog('Epsilon'), mode);
    const cl = () => kind === 'pxr' ? PxrWorker.client() : EpsWorker.client();
    return { decide: async (...a) => { await ready(); return cl().decide(...a); }, advise: async (...a) => { await ready(); return cl().advise(...a); } };
  }
  // アシスタント欄の「推奨手」: 対局中に切り替える。Miai は対局開始時に読み込んだときだけ選べる
  function syncAssist2() {
    const sel = $('#assist2'); if (!sel) return;
    const three = (S.G ? S.G.n : S.players) === 3, miaiOK = !!(S.miai && S.miai.seats.includes(S.me));
    sel.querySelector('option[value="pxr"]').disabled = three;
    for (const k in MIAI_BOT) sel.querySelector(`option[value="${k}"]`).disabled = !miaiOK;
    const cur = curAssist();
    sel.value = isMiai(cur) && !miaiOK ? 'engine' : cur;
  }
  const curAssist = () => S.assistPxr ? 'pxr' : S.assistEps ? 'epsilon' : S.assistMiai ? (S.miai && S.miai.bots[S.me] ? MIAI_KEY[S.miai.bots[S.me]] : 'miai') : 'engine';
  const setAssist = v => { S.assistPxr = v === 'pxr'; S.assistEps = v === 'epsilon'; S.assistMiai = isMiai(v); };
  function switchAssist(v) {
    S.prevAssist = curAssist();
    setAssist(v);
    if (S.pxr && v === 'pxr') S.pxr.broken = false;
    if (S.eps && v === 'epsilon') S.eps.broken = false;
    // Miai の打ち方を変える (初めて選んだときは、この局の流れを読み直すので少し待つ)
    if (isMiai(v) && S.miai && S.miai.seats.includes(S.me)) S.catchUp = S.miai.setBot(S.me, MIAI_BOT[v]) > 12;
    // 対局中の切り替えは、その対局だけ (対局設定の「推奨手」は変えない)
    if (S.pending && S.pending.seat === S.me) startAdvice();
  }
  // 切り替えた AI が使えなかったとき (読み込み失敗・端末のメモリ不足など): 元の AI に戻して、そのことを知らせる
  function assistFailed(name, key = name === 'pxr' ? 'pxr' : 'epsilon') {
    const miaiOK = !!(S.miai && S.miai.seats.includes(S.me));
    let back = S.prevAssist && S.prevAssist !== key ? S.prevAssist : 'engine';
    if (isMiai(back) && (!miaiOK || MIAI_BOT[back] !== S.miai.bots[S.me])) back = miaiOK ? MIAI_KEY[S.miai.bots[S.me]] : 'engine';
    setAssist(back);
    syncAssist2();
    S.assistNote = `${name} を読み込めなかったので、推奨手を${back === 'engine' ? '簡易エンジン' : TYPE_LABEL[back]}に戻しました（通信が不安定だったり、端末のメモリが足りなかったりすると起きます）`;
    addLog(S.assistNote, 'warn');
    if (S.pending && S.pending.seat === S.me) startAdvice();
  }
  async function start() {
    const NPL = +$('#players').value === 3 ? 3 : 4;
    const types = ['opp1', 'opp2', 'opp3'].slice(0, NPL - 1).map(id => $('#' + id).value).map(t => NPL === 3 && t === 'pxr' ? 'miai' : t);
    S.keepAi(NPL);
    S.setup = { ai4: { ...S.ai[4] }, ai3: { ...S.ai[3] }, length: $('#length').value };
    S.freq = $('#freq').value; $('#freq2').value = S.freq; syncCoach(); S.tier = $('#tier').value; S.oppTier = $('#oppTier').value; S.rule = $('#rule').value; S.players = +$('#players').value === 3 ? 3 : 4; saveSettings();
    S.me = Math.floor(Math.random() * NPL);
    const seats = [];
    let oi = 0;
    for (let s = 0; s < NPL; s++) {
      if (s === S.me) seats.push({ name: 'あなた', type: 'human' });
      else seats.push({ name: '', type: types[oi++] });
    }
    nameSeats(seats);
    // 推奨手: pxr は四人麻雀だけ (三人麻雀では Miai)
    S.assistPxr = $('#assist').value === 'pxr' && NPL === 4;
    S.assistMiai = isMiai($('#assist').value) || ($('#assist').value === 'pxr' && NPL === 3);
    S.assistEps = $('#assist').value === 'epsilon';
    S.miai = null;
    const miaiSeats = seats.map((p, s) => s).filter(s => isMiai(seats[s].type) || (s === S.me && S.assistMiai));
    const miaiBots = {};
    for (const s of miaiSeats) miaiBots[s] = MIAI_BOT[s === S.me ? $('#assist').value : seats[s].type] || 'B';
    if (miaiSeats.length) {
      const btn = $('#start'), label = btn.textContent;
      btn.disabled = true;
      try {
      for (;;) {
        try {
          btn.textContent = 'Miai を読み込み中…';
          await MiaiWorker.load(miaiSeats.length, p => { btn.textContent = `Miai を読み込み中… ${Math.round(p * 100)}%`; }, NPL === 3 ? '3p' : '4p');
          await MiaiWorker.reset();
          const t = new MB.MiaiTable(MJ, MiaiWorker.backend(), miaiSeats, { bots: miaiBots, onSwitchError: (s, bot, e) => { console.warn(e); if (S.miai === t && S.assistMiai) assistFailed('Miai' + bot, MIAI_KEY[bot]); }, onError: e => { console.warn(e); addLog('Miai でエラーが起きたので、この局は CPU 強めで代打ちします', 'warn'); } });
          await t.init(+$('#length').value === 1);
          S.miai = t;
          if (window.AIData) { const src = [...new Set(Object.values(AIData.from))]; S.aiFrom = src.map(x => ({ cache: '端末に保存済み', cdn: 'Cloudflare', site: 'GitHub' })[x]).join('・'); }
          break;
        } catch (e) {
          console.error(e); MiaiWorker.hardReset();
          if (await loadFailChoice('Miai', e) === 'retry') continue;
          seats.forEach(p => { if (isMiai(p.type)) p.type = 'cpu2'; }); nameSeats(seats);
          S.assistMiai = false;
          alertBox('Miai を読み込めなかったので、CPU 強めと簡易エンジンで始めました。');
          break;
        }
      }
      } finally { btn.disabled = false; btn.textContent = label; }
    }
    S.pxr = null;
    // 推奨手は対局中に切り替えられるので、自分の席はいつも入れておく (データの読み込みは、使うときまで待つ)
    const pxrSeats = seats.map((p, s) => s).filter(s => seats[s].type === 'pxr' || (s === S.me && NPL === 4));
    if (pxrSeats.some(s => seats[s].type === 'pxr') || S.assistPxr) {
      const btn = $('#start'), label = btn.textContent;
      btn.disabled = true;
      try {
      for (;;) {
        try {
          btn.textContent = 'pxr を読み込み中…';
          await PxrWorker.load(p => { btn.textContent = `pxr を読み込み中… ${Math.round(p * 100)}%`; });
          S.pxr = new window.PxrBridge.PxrTable(MJ, PxrWorker.client(), pxrSeats, { onError: e => { console.warn(e); addLog('pxr でエラーが起きたので、この対局の残りは CPU 強めで代打ちします', 'warn'); } });
          break;
        } catch (e) {
          console.error(e);
          if (await loadFailChoice('pxr', e) === 'retry') continue;
          seats.forEach(p => { if (p.type === 'pxr') p.type = 'cpu2'; }); nameSeats(seats);
          S.assistPxr = false;
          alertBox('pxr を読み込めなかったので、' + (seats.some(p => p.name.includes('CPU 強め')) ? 'CPU 強めと' : '') + '簡易エンジンで始めました。');
          break;
        }
      }
      } finally { btn.disabled = false; btn.textContent = label; }
    }
    if (!S.pxr && NPL === 4) S.pxr = new window.PxrBridge.PxrTable(MJ, lazyClient('pxr'), pxrSeats, { onError: e => console.warn(e) });
    S.eps = null;
    const epsSeats = seats.map((p, s) => s).filter(s => seats[s].type === 'epsilon' || s === S.me);
    if (epsSeats.some(s => seats[s].type === 'epsilon') || S.assistEps) {
      const btn = $('#start'), label = btn.textContent;
      btn.disabled = true;
      try {
      for (;;) {
        try {
          btn.textContent = 'Epsilon を読み込み中…';
          await EpsWorker.load(p => { btn.textContent = `Epsilon を読み込み中… ${Math.round(p * 100)}%`; }, NPL === 3 ? '3p' : '4p');
          S.eps = new window.EpsilonBridge.EpsilonTable(MJ, EpsWorker.client(), epsSeats, { onError: e => { console.warn(e); addLog('Epsilon でエラーが起きたので、この対局の残りは CPU 強めで代打ちします', 'warn'); } });
          break;
        } catch (e) {
          console.error(e);
          if (await loadFailChoice('Epsilon', e) === 'retry') continue;
          seats.forEach(p => { if (p.type === 'epsilon') p.type = 'cpu2'; }); nameSeats(seats);
          S.assistEps = false;
          alertBox('Epsilon を読み込めなかったので、' + (seats.some(p => p.name.includes('CPU 強め')) ? 'CPU 強めと' : '') + '簡易エンジンで始めました。');
          break;
        }
      }
      } finally { btn.disabled = false; btn.textContent = label; }
    }
    if (!S.eps) S.eps = new window.EpsilonBridge.EpsilonTable(MJ, lazyClient('epsilon', NPL === 3 ? '3p' : '4p'), epsSeats, { onError: e => console.warn(e) });
    syncAssist2();
    $('#setup').hidden = true;
    S.G = new MJ.Game({ players: seats, agent, emit, length: +$('#length').value, rule: S.rule });
    S.G.onRepair = () => { console.warn('手牌に残っていた牌を直しました'); addLog('手牌の表示のずれを自動で直しました', 'warn'); };
    Stats.startGame(S.G);
    // 牌譜 (天鳳形式) の記録
    S.rec = window.Paifu ? new Paifu.Recorder(MJ, { names: seats.map(p => p.name), length: +$('#length').value, title: '麻雀練習卓' }) : null;
    S.recInfo = { id: Stats.cur.id, at: Stats.cur.at, n: NPL, rule: S.rule, length: +$('#length').value, me: S.me, opp: Stats.cur.opp, done: false };
    $('#subline').innerHTML = `<span>${NPL === 3 ? '三人' : '四人'}${$('#length').value === '2' ? '東南戦' : '東風戦'}</span><span>${S.rule === 'tenhou' ? '天鳳ルール準拠' : '雀魂ルール準拠'}</span>`;
    fitTable();
    // 小さいスマホでは、対局が始まったら卓の上端まで自動でスクロールする (卓と手牌を1画面に)
    if (matchMedia('(max-width:385px),(max-width:980px) and (max-height:600px)').matches && !matchMedia('(orientation:landscape) and (max-height:500px) and (pointer:coarse)').matches) setTimeout(() => $('#table').scrollIntoView({ block: 'start', behavior: 'smooth' }), 300);
    S.log = []; S.convo = []; S.handsSeen = 0; $('#chat-log').innerHTML = '';
    if (S.startNote) { const n = document.createElement('div'); n.className = 'msg sys'; n.textContent = S.startNote; $('#chat-log').appendChild(n); S.startNote = ''; }
    $('#quit-btn').hidden = false;
    const G = S.G;
    try { await G.run(); } catch (e) { if (e === QUIT) return; console.error(e); addLog('エラーが起きました: ' + e.message, 'warn'); }
    if (S.G === G) $('#quit-btn').hidden = true;
  }
  // 「対局設定に戻る」: 今の対局をやめて設定画面を出す
  function quitGame() {
    const G = S.G; if (!G || G.over || G.quit) { $('#setup').hidden = false; return; }
    if (!confirm('今の対局をやめて、対局設定に戻りますか？')) return;
    G.quit = true; S.laid = S.winTile = null; stopCoach();
    const pd = S.pending; if (pd) { S.pending = null; S.riichiMode = false; S.chiPick = false; S.kanPick = false; pd.resolve({ type: 'pass' }); }
    $('#result').hidden = true; $('#quit-btn').hidden = true;
    $('#setup').hidden = false;
    say('設定を選んで、またはじめよう！');
  }

  function initClaude() {
    const set = ok => {
      S.sampleOK = ok;
      document.querySelectorAll('option[value="claude"]').forEach(op => op.disabled = !ok);
      $('#claude-note').textContent = ok ? 'Claudeの呼び出しはあなたのClaude利用枠を使います(初回に許可ダイアログが出ます)。' : 'この表示ではClaudeを呼び出せないため、CPUとエンジン解析だけで遊べます。';
      if (!ok) ['opp1', 'opp2', 'opp3'].forEach(id => { if ($('#' + id).value === 'claude') $('#' + id).value = 'cpu2'; });
      $('#ask').disabled = !ok;
    };
    if (window.LocalLLM && !(window.claude && window.claude.use)) {
      const L = window.LocalLLM, row = $('#keyrow'), inp = $('#apikey');
      row.hidden = false; inp.value = L.getKey();
      const apply = () => {
        L.setKey(inp.value.trim()); S.sample = L.sample; set(!!L.getKey());
        if (L.getKey()) $('#claude-note').textContent = 'APIキーで Claude を呼びます(料金はAPIの従量課金)。キーはこのブラウザ内だけに保存されます。';
      };
      inp.onchange = apply; apply();
      return;
    }
    if (!window.claude || !window.claude.use) return set(false);
    window.claude.use('sample').then(fn => { S.sample = fn; set(!!fn); }).catch(() => set(false));
  }

  // PCでは卓と手牌がちょうど画面の高さに収まる大きさにする(電脳麻将のように)
  function fitTable() {
    const root = document.documentElement, table = $('#table');
    // スマホの横画面: 画面の高さに卓と手牌が収まるように、卓の大きさと手牌1枚の幅を決める
    if (matchMedia('(orientation:landscape) and (max-height:500px) and (pointer:coarse)').matches) {
      const H = innerHeight, W = document.documentElement.clientWidth;
      const bs = Math.floor(Math.max(220, Math.min(H - 8, W * 0.5)));
      const hw = Math.max(16, Math.min((W - bs - 8 - 16 - 24) / 16.2, 34));
      root.style.setProperty('--bs', bs + 'px'); root.style.setProperty('--hw', hw.toFixed(1) + 'px');
      $('.coach').style.maxHeight = ''; return;
    }
    if (innerWidth <= 980) { root.style.removeProperty('--bs'); root.style.removeProperty('--hw'); $('.coach').style.maxHeight = ''; return; }
    const top = table.getBoundingClientRect().top + scrollY;
    const actions = 48, gaps = 10 + 8, pad = 24, bottom = 8, lift = 10;
    // 手牌1枚の幅 = 卓の幅 / 15.5、手牌の高さ ≒ 幅 × 1.43
    // 立体表示では卓が奥に倒れて低く見えるぶん、少し大きくできる
    const flat = 1;
    const byHeight = (innerHeight - top - actions - gaps - pad - bottom - lift) / (flat + 1.6 / 15.5);
    // 設定を卓の左に並べるとき (PC と、タブレットの横置き。index.html の @media と同じ条件) は、その欄の幅を空ける
    const TAB_LAND = matchMedia('(min-width:1000px) and (max-width:1199px) and (min-aspect-ratio:7/5) and (min-height:501px) and (pointer:coarse)').matches;
    const side = matchMedia('(min-width:1200px)').matches ? 184 : TAB_LAND ? 164 : 0;
    const byWidth = innerWidth - 32 - 340 - 14 - side - pad;
    const bs = Math.floor(Math.max(360, Math.min(byHeight, byWidth, 1200)));
    root.style.setProperty('--bs', bs + 'px');
    root.style.setProperty('--hw', (bs / 15.5).toFixed(1) + 'px');
    const coach = $('.coach'); coach.style.maxHeight = (innerHeight - (coach.getBoundingClientRect().top + scrollY) - 8) + 'px';
  }
  addEventListener('resize', fitTable);

  document.addEventListener('DOMContentLoaded', () => {
    bindTable();
    fitTable();
    document.querySelectorAll('[data-idle]').forEach(el => { el.outerHTML = el.dataset.red ? tileHTML(16) : tileHTML(+el.dataset.idle * 4 + 1); });
    $('#freq').value = S.freq; $('#tier').value = S.tier; $('#hint').checked = S.hint;
    $('#start').onclick = start;
    $('#ask').onclick = () => coach('advice');
    $('#reveal').onchange = e => { S.reveal = e.target.checked; saveSettings(); render(); };
    $('#tap2-row').hidden = !TOUCH; document.body.classList.toggle('tap2', tap2On());
    // 2タップの切り替えは、上の欄 (対局中) と対局設定の両方に置く。スマホでは対局設定を開いている間は上の欄を押せないため
    $('#tap2srow').hidden = !TOUCH;
    const setTap2 = v => { S.tap2 = !!v; if (!S.tap2) S.lift = null; $('#tap2').checked = S.tap2; $('#tap2s').value = S.tap2 ? '1' : '0'; document.body.classList.toggle('tap2', tap2On()); saveSettings(); if (S.G) render(); };
    $('#tap2').checked = !!S.tap2; $('#tap2s').value = S.tap2 ? '1' : '0';
    $('#tap2').onchange = e => setTap2(e.target.checked); $('#tap2s').onchange = e => setTap2(e.target.value === '1');
    // 左上のドラ表示牌は立体表示のときだけなので、平面のときはチェックボックスも出さない
    const dcorRow = () => { $('#dcor-row').hidden = !S.tilt; };
    $('#dcor').checked = !!S.dcor; dcorRow();
    $('#dcor').onchange = e => { S.dcor = e.target.checked; saveSettings(); const b = $('#table > .board'); if (S.G && b) doraCorner(b, use3d() && S.dcor); };
    for (const id of ['waits', 'same']) { $('#' + id).checked = !!S[id]; $('#' + id).onchange = e => { S[id] = e.target.checked; saveSettings(); focusView(); }; }
    $('#sfx').checked = !!S.sfx; $('#sfx').onchange = e => { S.sfx = e.target.checked; saveSettings(); if (S.sfx) { Sfx.wake(true); setTimeout(() => Sfx.play(), 300); } };
    $('#tilt').checked = !!S.tilt; document.body.classList.toggle('tilt', !!S.tilt); if (S.tilt) load3d();
    $('#tilt').onchange = e => { S.tilt = e.target.checked; dcorRow(); document.body.classList.toggle('tilt', S.tilt); if (S.tilt) load3d(); saveSettings(); fitTable(); S.boardInner = null; render(); };
    addEventListener('table3d-ready', () => { S.boardInner = null; if (S.G) render(); });
    addEventListener('table3d-failed', () => { S.tilt = false; saveSettings(); $('#tilt').checked = false; dcorRow(); document.body.classList.remove('tilt'); S.boardInner = null; if (S.G) render(); addLog('この端末では立体表示を使えないので、平面の卓に戻しました', 'warn'); });
    $('#speed').value = String(S.speedLv); $('#speed-lab').textContent = speedName(S.speedLv);
    $('#rule').value = S.rule || 'majsoul';
    // 相手と推奨手の AI は、四麻用と三麻用を別々に覚える (S.ai[4] と S.ai[3])。三麻では相手は 2 人、pxr は選べない
    const AI_IDS = ['opp1', 'opp2', 'opp3', 'assist'];
    const has = (id, v) => v != null && !!$('#' + id).querySelector(`option[value="${v}"]`);
    S.keepAi = n => { for (const id of AI_IDS) S.ai[n][id] = $('#' + id).value; };
    S.ai = { 4: {}, 3: {} }; S.keepAi(4); S.keepAi(3);
    // 前回の対局設定を戻す。分ける前の保存データ (1つだけ) は、四麻と三麻の両方に使う
    if (S_setup0) for (const n of [4, 3]) { const sv = S_setup0['ai' + n] || S_setup0; for (const id of AI_IDS) if (has(id, sv[id])) S.ai[n][id] = n === 3 && sv[id] === 'pxr' ? 'miai' : sv[id]; }
    if (S_setup0 && has('length', S_setup0.length)) $('#length').value = S_setup0.length;
    let shown = 0; // 今、欄に出している方
    const syncPlayers = () => {
      const three = $('#players').value === '3', n = three ? 3 : 4;
      if (shown) S.keepAi(shown);
      $('#opp3row').hidden = three; $('#sanma-note').hidden = !three;
      for (const id of AI_IDS) { const o = $('#' + id).querySelector('option[value="pxr"]'); if (o) o.disabled = three; $('#' + id).value = S.ai[n][id]; }
      shown = n;
    };
    $('#players').value = String(S.players || 4);
    $('#reveal').checked = !!S.reveal;
    // 読み込むデータ量の説明を、選んだ AI に合わせて出す
    const syncNote = () => {
      const three = $('#players').value === '3', opps = ['opp1', 'opp2'].concat(three ? [] : ['opp3']).map(id => $('#' + id).value), as = $('#assist').value;
      const miai = opps.some(isMiai) || isMiai(as) || (as === 'pxr' && three), pxr = !three && (opps.includes('pxr') || as === 'pxr');
      const eps = opps.includes('epsilon') || as === 'epsilon';
      const parts = [miai && 'Miai 約55MB', pxr && 'pxr 約60MB', eps && (three ? 'Epsilon 約19MB' : 'Epsilon 約14MB')].filter(Boolean);
      $('#dl-note').textContent = parts.length ? `最初に AI のデータを読み込みます（${parts.join('・')}）。一度読み込むと端末に保存されるので、2回目からはすぐ始まります（ブラウザのデータを消したときや、空き容量が少ないときは読み込み直しになります）。モバイル回線のときはご注意ください。` : 'この設定では、追加のデータ読み込みはありません。';
    };
    ['opp1', 'opp2', 'opp3', 'assist'].forEach(id => $('#' + id).addEventListener('change', syncNote));
    $('#players').onchange = () => { syncPlayers(); syncNote(); }; syncPlayers(); syncNote();
    Stats.fixOldSanma();
    $('#stats-btn').onclick = () => openStats(false); $('#setup-stats').onclick = () => openStats(true);
    $('#quit-btn').onclick = quitGame;
    // 簡易設定の窓: 変えるとすぐ反映。外側を押すか Esc でも閉じる
    const prefs = $('#prefs'), closePrefs = () => { prefs.hidden = true; };
    $('#prefs-btn').onclick = $('#setup-prefs').onclick = () => { prefs.hidden = false; };
    $('#prefs-close').onclick = closePrefs;
    prefs.onclick = e => { if (e.target === prefs) closePrefs(); };
    addEventListener('keydown', e => { if (e.key === 'Escape' && !prefs.hidden) closePrefs(); });
    $('#speed').oninput = e => { S.speedLv = +e.target.value; $('#speed-lab').textContent = speedName(S.speedLv); };
    $('#speed').onchange = e => { S.speedLv = +e.target.value; $('#speed-lab').textContent = speedName(S.speedLv); saveSettings(); };
    $('#hint').onchange = e => { S.hint = e.target.checked; saveSettings(); render(); };
    $('#freq2').value = S.freq;
    $('#assist2').onchange = e => switchAssist(e.target.value);
    $('#freq2').onchange = e => { S.freq = e.target.value; $('#freq').value = S.freq; saveSettings(); syncCoach(); if (S.analysis && S.pending) { sayAdvice(S.analysis); noteNow(); } if (S.G) render(); };
    syncCoach();
    $('#chat-form').addEventListener('submit', e => { e.preventDefault(); const q = $('#chat-in').value.trim(); if (q) { $('#chat-in').value = ''; coach('question', q); } });
    document.querySelectorAll('.chipq').forEach(b => b.onclick = () => coach('question', b.textContent));
    initClaude();
  });
})();


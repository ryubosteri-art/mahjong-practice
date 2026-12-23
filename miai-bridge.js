// 対局エンジン(MJ.Game) の進行を MJAI イベントに変換して Miai のセッションに流す
// backend: { session(seat, eastOnly, bot, near) -> Promise<sid>, feed(sid, events) -> Promise<result>, close(sid) }
(function (root) {
  'use strict';
  const HON = ['E', 'S', 'W', 'N', 'P', 'F', 'C'];
  function pai(MJ, id) {
    const k = id >> 2;
    if (k >= 27) return HON[k - 27];
    return (k % 9 + 1) + 'mps'[Math.floor(k / 9)] + (MJ.isRed(id) ? 'r' : '');
  }
  function paiKind(s) {
    const h = HON.indexOf(s); if (h >= 0) return { k: 27 + h, red: false };
    const m = /^([1-9])([mps])(r?)$/.exec(s || '');
    if (!m) return null;
    return { k: 'mps'.indexOf(m[2]) * 9 + (+m[1] - 1), red: !!m[3] };
  }
  // 手牌(id配列)から MJAI 表記の牌を探す。赤の有無も合わせる
  function findId(MJ, ids, s, prefer) {
    const p = paiKind(s); if (!p) return null;
    const same = ids.filter(id => (id >> 2) === p.k);
    if (prefer != null && same.includes(prefer) && MJ.isRed(prefer) === p.red) return prefer;
    return same.find(id => MJ.isRed(id) === p.red) ?? same[0] ?? null;
  }

  class MiaiTable {
    // opts.bots: 席ごとの打ち方 { 席: 'A' | 'B' | 'C' } (A: トップ狙い / B: バランス / C: ラス回避)
    constructor(MJ, backend, seats, opts = {}) {
      this.MJ = MJ; this.be = backend; this.seats = seats;
      this.seq = 0; this.sent = {}; this.broken = false; this.reachFed = {};
      this.bots = {};  // 今使う打ち方
      this.base = {};  // 対局開始時の打ち方 (切り替えに失敗したらここへ戻す)
      this.hist = {};  // この局でその席に見えたイベント
      this.sess = {};  // 席 → 打ち方 → { h: セッション, queued: hist のどこまで渡したか, chain, last }
      for (const s of seats) { this.bots[s] = this.base[s] = (opts.bots && opts.bots[s]) || opts.bot || 'B'; this.hist[s] = []; this.sess[s] = {}; }
      this.onError = opts.onError || (e => console.warn('Miai:', e));
      this.onSwitchError = opts.onSwitchError || (() => { });
    }
    async init(eastOnly) {
      this.eastOnly = eastOnly;
      for (const s of this.seats) this.sess[s][this.bots[s]] = { h: await this.be.session(s, eastOnly, this.bots[s]), fresh: true, queued: 0, chain: Promise.resolve(), last: null };
    }
    cur(seat) { return this.sess[seat][this.bots[seat]]; }
    // 全セッションに同じ公開イベントを流す。privFor: そのセッションにだけ見せる版
    // 対局は待たせず、席ごとの列に積んで裏で順番に処理する
    broadcast(events, privFor) {
      if (this.broken) return;
      const seq = ++this.seq;
      for (const s of this.seats) {
        const evs = privFor ? privFor(s) : events;
        if (!evs.length) continue;
        this.sent[s] = seq;
        this.hist[s].push(...evs);
        this.sync(s);
      }
    }
    // 今使う打ち方のセッションに、まだ渡していないイベントを渡す
    sync(s) {
      const bot = this.bots[s], x = this.sess[s][bot], seq = this.sent[s];
      const evs = this.hist[s].slice(x.queued);
      if (this.broken || !evs.length) return;
      x.queued = this.hist[s].length;
      if (x.fresh) { x.fresh = false; evs.unshift({ type: 'start_game' }); }
      x.chain = x.chain.then(async () => {
        if (this.broken || x.dead) return;
        try {
          if (x.h == null) x.h = await this.be.session(s, this.eastOnly, bot, this.sess[s][this.base[s]].h);
          const r = await this.be.feed(x.h, evs);
          if (r.acted) x.last = Object.assign(r, { seq });
        } catch (e) {
          if (this.broken) return;
          if (bot === this.base[s]) { this.broken = true; this.onError(e); return; }
          // 対局中に切り替えた打ち方だけが失敗: 開始時の打ち方に戻して対局は続ける
          x.dead = true; delete this.sess[s][bot];
          if (this.bots[s] === bot) { this.bots[s] = this.base[s]; this.sync(s); this.onSwitchError(s, bot, e); }
        }
      });
    }
    // 対局中に打ち方を変える。初めて選んだ打ち方には、この局の流れを最初から読ませる。
    // 一度使ったセッションは残しておき、次に選んだときは足りない分だけ渡す (すぐ切り替わる)
    setBot(seat, bot) {
      this.bots[seat] = bot;
      if (!this.sess[seat][bot]) this.sess[seat][bot] = { h: null, fresh: true, queued: 0, chain: Promise.resolve(), last: null };
      const n = this.hist[seat].length - this.sess[seat][bot].queued;
      this.sync(seat);
      return n; // これから読ませるイベントの数
    }
    // その席に積んだイベントの処理が終わるのを待つ
    async ready(seat) { const x = this.cur(seat); if (x) await x.chain; }
    doraEvents(G) {
      const out = [];
      while (this.knownDora < G.h.doraCount) out.push({ type: 'dora', dora_marker: pai(this.MJ, G.h.doraInds[this.knownDora++]) });
      return out;
    }
    // MJ.Game の emit から呼ぶ
    async onEvent(G, type, d) {
      const MJ = this.MJ, h = G.h;
      if (type === 'handStart') {
        this.broken = false; this.reachFed = {}; this.knownDora = 1;
        for (const s of this.seats) { this.hist[s] = []; for (const b in this.sess[s]) { this.sess[s][b].queued = 0; this.sess[s][b].last = null; } }
        const base = {
          type: 'start_kyoku', bakaze: HON[Math.min(3, Math.floor(G.round / G.n))], kyoku: G.round % G.n + 1,
          honba: G.honba, kyotaku: G.kyotaku, oya: G.dealer, dora_marker: pai(MJ, h.doraInds[0]),
          scores: G.players.map(p => p.score)
        };
        this.broadcast(null, s => {
          const ev = Object.assign({}, base, { tehais: G.seats().map(t => t === s ? h.P[t].hand.map(id => pai(MJ, id)) : Array(13).fill('?')) });
          return [ev];
        });
        return;
      }
      if (type === 'draw') {
        const P = h.P[d.seat];
        if (P.drawn == null) return; // 鳴いた直後はツモなし
        const dora = this.doraEvents(G);
        this.broadcast(null, s => dora.concat([{ type: 'tsumo', actor: d.seat, pai: s === d.seat ? pai(MJ, P.drawn) : '?' }]));
        return;
      }
      if (type === 'discard') {
        const P = h.P[d.seat], r = P.river[P.river.length - 1];
        const dahai = { type: 'dahai', actor: d.seat, pai: pai(MJ, d.tile), tsumogiri: !!r.tsumogiri };
        const dora = this.doraEvents(G);
        this.broadcast(null, s => (d.riichi && !(s === d.seat && this.reachFed[s]) ? [{ type: 'reach', actor: d.seat }] : []).concat([dahai], dora));
        return;
      }
      if (type === 'riichi') { this.broadcast([{ type: 'reach_accepted', actor: d.seat }]); return; }
      if (type === 'kita') { this.broadcast([{ type: 'kita', actor: d.seat, pai: 'N' }]); return; }
      if (type === 'call') {
        const m = h.P[d.seat].melds[h.P[d.seat].melds.length - 1];
        const consumed = m.tiles.filter(id => id !== m.called).map(id => pai(MJ, id));
        this.broadcast([{ type: d.type === 'minkan' ? 'daiminkan' : d.type, actor: d.seat, target: d.from, pai: pai(MJ, d.tile), consumed }]);
        return;
      }
      if (type === 'kan') {
        const m = h.P[d.seat].melds.find(m => (m.tiles[0] >> 2) === d.kind && (m.type === d.type));
        let ev;
        if (d.type === 'ankan') ev = { type: 'ankan', actor: d.seat, consumed: m.tiles.map(id => pai(MJ, id)) };
        else ev = { type: 'kakan', actor: d.seat, pai: pai(MJ, m.added), consumed: m.tiles.filter(id => id !== m.added).map(id => pai(MJ, id)) };
        this.broadcast([ev]);
        return;
      }
    }
    // そのセッションの最新の判断 (推奨手リスト付き)
advice(seat) { const x = this.cur(seat), r = x && x.last; return !this.broken && r && r.seq === this.sent[seat] ? r : null; }
    // Miai席の判断を MJ.Game の応答形式に変換。使えないときは null
    async decide(G, seat, req) {
      await this.ready(seat);
      const MJ = this.MJ, r = this.advice(seat);
      if (!r || !r.reply) return null;
      const P = G.h.P[seat], rep = r.reply, o = req.opts;
      if (req.type === 'turn') {
        if (rep.type === 'hora' && o.tsumo) return { type: 'tsumo' };
        if (rep.type === 'ryukyoku' && o.kyuushu) return { type: 'kyuushu' };
        if (rep.type === 'kita' && o.kita) return { type: 'kita' };
        if (rep.type === 'ankan') { const p = paiKind(rep.consumed && rep.consumed[0]); if (p) return { type: 'ankan', kind: p.k }; }
        if (rep.type === 'kakan') { const p = paiKind(rep.pai); if (p) return { type: 'kakan', kind: p.k }; }
        if (rep.type === 'reach') {
          try {
            const x = this.cur(seat), ev = { type: 'reach', actor: seat };
            this.hist[seat].push(ev); x.queued = this.hist[seat].length;
            const p = x.chain.then(() => this.be.feed(x.h, [ev]));
            x.chain = p.then(() => { }, () => { });
            const r2 = await p;
            this.reachFed[seat] = true;
            const t = r2.reply && r2.reply.type === 'dahai' ? findId(MJ, P.hand, r2.reply.pai, r2.reply.tsumogiri ? P.drawn : null) : null;
            if (t != null) return { type: 'discard', tile: t, riichi: true };
          } catch (e) { this.broken = true; this.onError(e); }
          return null;
        }
        if (rep.type === 'dahai') {
          const t = findId(MJ, P.hand, rep.pai, rep.tsumogiri ? P.drawn : null);
          if (t != null) return { type: 'discard', tile: t };
        }
        return null;
      }
      // 鳴き判断: 直前の打牌に対する返事だけを使う
      if (rep.type === 'hora' && o.ron) return { type: 'ron' };
      if (rep.type === 'pon' && o.pon) return { type: 'pon' };
      if (rep.type === 'daiminkan' && o.kan) return { type: 'kan' };
      if (rep.type === 'chi' && o.chi.length) {
        const want = (rep.consumed || []).map(paiKind).filter(Boolean);
        const combo = o.chi.find(cb => cb.every((id, i) => want.some(w => w.k === (id >> 2) && w.red === MJ.isRed(id)))) ||
          o.chi.find(cb => cb.map(id => id >> 2).sort().join() === want.map(w => w.k).sort().join());
        if (combo) return { type: 'chi', combo };
      }
      return { type: 'pass' };
    }
  }
  // 推奨手の表示用ラベル
  function label(MJ, c) {
    const m = c.mjai || {}, N = s => { const p = paiKind(s); return p ? (p.red ? '赤' : '') + MJ.NAMES[p.k] : s; };
    switch (m.type) {
      case 'dahai': return '打' + N(m.pai) + (m.tsumogiri ? '(ツモ切り)' : '');
      case 'reach': return '立直';
      case 'hora': return '和了';
      case 'pon': return 'ポン';
      case 'chi': return 'チー(' + (m.consumed || []).map(N).join('') + ')';
      case 'daiminkan': case 'ankan': case 'kakan': return 'カン';
      case 'ryukyoku': return '九種九牌';
      case 'kita': return '北抜き';
      case 'none': return 'スルー';
    }
    const r = /^reach\+dahai (\S+)/.exec(c.label || ''); if (r) return '打' + N(r[1]) + 'で立直';
    return c.label || '?';
  }
  // 推奨手候補 → { kind, riichi } (打牌でなければ null)
  function discardOf(c) {
    const m = c.mjai || {};
    if (m.type === 'dahai') { const p = paiKind(m.pai); return p ? { kind: p.k, riichi: false, red: p.red, tsumogiri: !!m.tsumogiri } : null; }
    const r = /^reach\+dahai (\S+)/.exec(c.label || '');
    if (r) { const p = paiKind(r[1]); return p ? { kind: p.k, riichi: true, red: p.red } : null; }
    return null;
  }
  root.MiaiBridge = { MiaiTable, pai, paiKind, findId, label, discardOf };
  if (typeof module !== 'undefined') module.exports = root.MiaiBridge;
})(typeof self !== 'undefined' ? self : globalThis);

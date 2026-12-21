// 対局エンジン (MJ.Game) の進行を、Epsilon-Prism の入力 (EpsilonJAX の engine-neutral state v1) に直す。
// 四人麻雀 (state v1) と三人麻雀 (state v2)。判断そのものは epsilon-worker.js で行う。
// SPDX-License-Identifier: GPL-3.0-only
(function (root) {
  'use strict';
  const kindOf = id => id >> 2;

  class EpsilonTable {
    // client: { decide(state) -> Promise<選んだ合法手の位置> }
    constructor(MJ, client, seats, opts = {}) {
      this.MJ = MJ; this.client = client; this.seats = seats; this.onError = opts.onError || (() => { });
      this.broken = false; this.log = []; this.knownDora = 1; this.rinshanDraw = false; this.pendingRinshan = false;
    }
    red(id) { return this.MJ.isRed(id) ? 1 : 0; }
    syncDora(G) {
      const h = G.h;
      while (this.knownDora < h.doraCount) { const id = h.doraInds[this.knownDora++]; this.log.push([6, -1, kindOf(id), this.red(id), 0, 0, -1, -1, -1, -1]); }
    }
    // 副露の赤の出どころ: 1=鳴いた牌 2=手から 3=加槓の牌
    akaOf(m) {
      if (m.type === 'ankan') return m.tiles.some(id => this.MJ.isRed(id)) ? 2 : 0;
      const called = m.called;
      let a = called != null && this.MJ.isRed(called) ? 1 : m.tiles.some(id => id !== called && id !== m.added && this.MJ.isRed(id)) ? 2 : 0;
      if (m.type === 'kakan' && m.added != null && this.MJ.isRed(m.added)) a = 3;
      return a;
    }
    async onEvent(G, type, d) {
      const h = G.h;
      if (type === 'handStart') { this.log = []; this.knownDora = 1; this.rinshanDraw = false; this.pendingRinshan = false; return; }
      if (!h) return;
      if (type === 'draw') { this.rinshanDraw = this.pendingRinshan; this.pendingRinshan = false; this.syncDora(G); return; }
      if (type === 'discard') {
        this.log.push([0, d.seat, kindOf(d.tile), this.red(d.tile), d.tile === d.drawn ? 1 : 0, d.riichi ? 1 : 0, -1, -1, -1, -1]);
        this.syncDora(G); return;
      }
      if (type === 'kita') { this.log.push([7, d.seat, 30, 0, 0, 0, -1, -1, -1, -1]); this.pendingRinshan = true; return; }
      if (type === 'call') {
        for (let i = this.log.length - 1; i >= 0; i--) if (this.log[i][0] === 0) { this.log[i][6] = d.seat; break; }
        const m = h.P[d.seat].melds[h.P[d.seat].melds.length - 1];
        const k = { chi: 1, pon: 2, minkan: 3 }[d.type];
        this.log.push([k, d.seat, Math.min(...m.tiles.map(kindOf)), 0, 0, 0, -1, kindOf(d.tile), d.from, this.akaOf(m)]);
        if (d.type === 'minkan') this.pendingRinshan = true;
        return;
      }
      if (type === 'kan') {
        const P = h.P[d.seat], m = P.melds.find(x => (x.type === 'ankan' || x.type === 'kakan') && kindOf(x.tiles[0]) === d.kind);
        if (d.type === 'ankan') this.log.push([4, d.seat, d.kind, 0, 0, 0, -1, -1, -1, m ? this.akaOf(m) : 0]);
        else this.log.push([5, d.seat, d.kind, 0, 0, 0, -1, m && m.called != null ? kindOf(m.called) : d.kind, m ? m.from : -1, m ? this.akaOf(m) : 0]);
        this.pendingRinshan = true;
      }
    }
    // 判断する席 (obs) から見た状態をつくる
    state(G, obs, req) {
      const h = G.h, MJ = this.MJ, N = G.n, rel = s => s < 0 ? -1 : (s - obs + N) % N, me = h.P[obs], o = req.opts;
      const round = new Array(15).fill(0);
      const turn = req.type === 'turn', post = turn && o.drawn == null;
      round[0] = turn ? (post ? 3 : 0) : (o.kita ? 4 : o.chankan ? 2 : 1);
      round[1] = obs; round[2] = rel(G.dealer); round[3] = G.round; round[4] = G.honba; round[5] = G.kyotaku; round[6] = h.wall.length;
      round[7] = me.furitenTemp || me.riichiFuriten ? 1 : 0;
      round[13] = -1;
      if (turn && !post) { round[8] = 1; round[9] = 0; round[10] = kindOf(o.drawn); round[11] = this.red(o.drawn); round[12] = this.rinshanDraw ? 1 : 0; }
      else if (post) { round[8] = 0; round[9] = -1; round[10] = -1; round[11] = 0; }
      else if (o.kita) { round[8] = 4; round[9] = rel(o.from); round[10] = 30; round[11] = 0; }
      else if (o.chankan) { round[8] = 3; round[9] = rel(o.from); round[10] = kindOf(o.tile); round[11] = this.red(o.tile); round[13] = o.ankan ? 0 : 1; }
      else { round[8] = 2; round[9] = rel(o.from); round[10] = kindOf(o.tile); round[11] = this.red(o.tile); }
      round[14] = h.pendingDora || 0;
      const seatsRel = Array.from({ length: N }, (_, i) => (obs + i) % N);
      const hand = new Array(34).fill(0), handRed = [false, false, false];
      for (const id of me.hand) { hand[kindOf(id)]++; if (MJ.isRed(id)) handRed[Math.floor(kindOf(id) / 9)] = true; }
      const scores = seatsRel.map(s => G.players[s].score), riichi = seatsRel.map(s => h.P[s].riichi || 0), ippatsu = seatsRel.map(s => !!h.P[s].ippatsu);
      const ind = h.doraInds[0];
      const events = Array.from({ length: 128 }, () => new Array(10).fill(-1));
      this.log.slice(0, 128).forEach((e, i) => {
        const x = e.slice();
        x[1] = rel(x[1]); if (x[0] === 0) x[6] = rel(x[6]); else if (x[0] !== 6) x[8] = rel(x[8]);
        events[i] = x;
      });
      const melds = seatsRel.map(s => {
        const out = Array.from({ length: 4 }, () => [-1, -1, -1, -1, -1]);
        h.P[s].melds.slice(0, 4).forEach((m, i) => {
          const k = { chi: 0, pon: 1, minkan: 2, ankan: 3, kakan: 4 }[m.type];
          out[i] = [k, Math.min(...m.tiles.map(kindOf)), k === 3 ? -1 : kindOf(m.called != null ? m.called : m.tiles[0]), k === 3 ? -1 : (m.from - s + N) % N, this.akaOf(m)];
        });
        return out;
      });
      const { legal, resp } = this.legalFor(G, obs, req);
      const L = Array.from({ length: 32 }, () => [-1, -1, -1, -1, -1]);
      legal.slice(0, 32).forEach((a, i) => { L[i] = [a[0], a[1], a[2], a[3], i]; });
      const state = { round, scores, hand, hand_red: handRed, riichi, ippatsu, initial_indicator: [kindOf(ind), this.red(ind)], events, event_head: 0, event_count: Math.min(this.log.length, 128), melds, legal: L, legal_count: Math.min(legal.length, 32) };
      if (N === 3) {
        // 三人麻雀 (state v2): 一巡目か・鳴きがあったか (北抜きは鳴きに入れない) をエンジンの見方で渡す
        const callMade = h.P.some(P => P.melds.length > 0);
        state.schema_version = 2; state.flags = [h.draws <= N && !callMade, callMade];
      }
      return { state, resp };
    }
    // 合法手 [kind, main_tile, selection, chi_base] と、対応する MJ.Game への応答
    // selection: 0=なし 1=赤でない 2=赤 3=ツモ切り 4=ツモ切り(赤)
    legalFor(G, seat, req) {
      const MJ = this.MJ, P = G.h.P[seat], o = req.opts, legal = [], resp = [];
      const add = (a, r) => { legal.push(a); resp.push(r); };
      if (req.type === 'turn') {
        if (o.tsumo) add([7, -1, 0, -1], { type: 'tsumo' });
        for (const k of o.ankan) add([4, k, 0, -1], { type: 'ankan', kind: k });
        for (const k of o.kakan) add([5, k, 0, -1], { type: 'kakan', kind: k });
        if (o.kita) add([11, -1, 0, -1], { type: 'kita' });
        // 同じ種類・同じ赤なら 1 つにまとめる (ツモ切りは別)
        const pick = (ids, riichi) => {
          const seen = new Map();
          for (const id of ids) {
            const tg = id === o.drawn, red = MJ.isRed(id);
            const sel = tg ? (red ? 4 : 3) : (red ? 2 : 1), key = kindOf(id) * 10 + sel;
            if (!seen.has(key)) seen.set(key, id);
          }
          const list = [...seen.entries()].sort((a, b) => {
            const ta = a[0] % 10 >= 3, tb = b[0] % 10 >= 3; if (ta !== tb) return ta ? 1 : -1;
            return Math.floor(a[0] / 10) - Math.floor(b[0] / 10) || (b[0] % 10) - (a[0] % 10);
          });
          for (const [key, id] of list) add([riichi ? 6 : 0, kindOf(id), key % 10, -1], { type: 'discard', tile: id, riichi });
        };
        if (o.riichi.length) pick(o.riichi, true);
        pick(o.discards, false);
        if (o.kyuushu) add([10, -1, 0, -1], { type: 'kyuushu' });
        return { legal, resp };
      }
      const k = kindOf(o.tile);
      if (o.ron) add([8, -1, 0, -1], { type: 'ron' });
      if (o.pon) {
        const same = P.hand.filter(id => kindOf(id) === k).sort((a, b) => (MJ.isRed(b) ? 1 : 0) - (MJ.isRed(a) ? 1 : 0));
        add([2, k, same.slice(0, 2).some(id => MJ.isRed(id)) ? 2 : 1, -1], { type: 'pon' });
      }
      if (o.kan) add([3, k, 0, -1], { type: 'kan' });
      for (const cb of o.chi) {
        const base = Math.min(k, ...cb.map(kindOf));
        add([1, k, cb.some(id => MJ.isRed(id)) ? 2 : 1, base], { type: 'chi', combo: cb });
      }
      add([9, -1, 0, -1], { type: 'pass' });
      return { legal, resp };
    }
    async decide(G, seat, req) {
      if (this.broken) return null;
      try {
        const { state, resp } = this.state(G, seat, req);
        if (state.legal_count <= 1) return resp[0] || null;
        const k = await this.client.decide(state);
        return resp[k] || null;
      } catch (e) { this.broken = true; this.onError(e); return null; }
    }
  }

  // 推奨手 (アシスタント): 合法手ごとの評価点を、画面用の名前つきで返す (同じ見た目の手はまとめる)
  EpsilonTable.prototype.advise = async function (G, seat, req) {
    if (this.broken || !this.client.advise) return null;
    try {
      const { state, resp } = this.state(G, seat, req);
      const r = await this.client.advise(state);
      const MJ = this.MJ, seen = new Map();
      for (let i = 0; i < state.legal_count; i++) {
        const v = this.view(MJ, resp[i], req), key = v.label;
        if (!seen.has(key) || seen.get(key).score < r.scores[i]) seen.set(key, Object.assign({ score: r.scores[i] }, v));
      }
      const list = [...seen.values()].sort((a, b) => b.score - a.score);
      return { list, k: r.k };
    } catch (e) { this.broken = true; this.onError(e); return null; }
  };
  EpsilonTable.prototype.view = function (MJ, r, req) {
    const N = id => (MJ.isRed(id) ? '赤' : '') + MJ.NAMES[kindOf(id)];
    switch (r.type) {
      case 'discard': return { label: '打' + N(r.tile) + (r.riichi ? 'で立直' : ''), d: { kind: kindOf(r.tile), riichi: !!r.riichi, red: MJ.isRed(r.tile), id: r.tile }, type: r.riichi ? 'reach' : 'dahai' };
      case 'tsumo': return { label: 'ツモ和了', type: 'hora' };
      case 'ron': return { label: 'ロン和了', type: 'hora' };
      case 'pass': return { label: 'スルー', type: 'none' };
      case 'pon': return { label: 'ポン', type: 'pon' };
      case 'kan': return { label: 'カン', type: 'daiminkan' };
      case 'chi': return { label: 'チー(' + r.combo.map(N).join('') + ')', type: 'chi' };
      case 'ankan': return { label: '暗槓(' + MJ.NAMES[r.kind] + ')', type: 'ankan' };
      case 'kakan': return { label: '加槓(' + MJ.NAMES[r.kind] + ')', type: 'kakan' };
      case 'kita': return { label: '北抜き', type: 'nukidora' };
      case 'kyuushu': return { label: '九種九牌', type: 'ryukyoku' };
    }
    return { label: r.type, type: r.type };
  };

  const api = { EpsilonTable };
  if (typeof module !== 'undefined') module.exports = api; else root.EpsilonBridge = api;
})(typeof self !== 'undefined' ? self : this);

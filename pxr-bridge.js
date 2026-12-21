// 対局エンジン(MJ.Game) の進行を MJAI の行にして pxr に渡す。MJAI への変換は Miai と同じ (MiaiTable を使い回す)
// client: { decide(game, seat, lines, legal, drawn) -> Promise<合法手の位置> }
(function (root) {
  'use strict';
  const MB = root.MiaiBridge || (typeof require !== 'undefined' ? require('./miai-bridge.js') : null);
  let gameNo = 0;

  class PxrTable extends MB.MiaiTable {
    constructor(MJ, client, seats, opts = {}) {
      super(MJ, null, seats, opts);
      this.client = client; this.game = ++gameNo; this.pending = {};
      for (const s of seats) this.pending[s] = [];
    }
    async init() { }
    // 明槓・加槓の新ドラは、riichienv (pxr の学習環境) と同じく嶺上ツモの直後に見せる
    async onEvent(G, type, d) {
      await super.onEvent(G, type, d);
      const h = G.h;
      if (type === 'draw' && h && h.pendingDora && h.P[d.seat].drawn != null) {
        const out = [];
        while (this.knownDora < h.doraCount + h.pendingDora) out.push({ type: 'dora', dora_marker: MB.pai(this.MJ, h.doraInds[this.knownDora++]) });
        if (out.length) this.broadcast(out);
      }
    }
    // 公開イベントを席ごとの「まだ渡していない行」に積む (推論は判断のときだけ)
    broadcast(events, privFor) {
      for (const s of this.seats) {
        const evs = privFor ? privFor(s) : events;
        for (const e of evs) this.pending[s].push(JSON.stringify(e));
      }
    }
    async ready() { }
    advice() { return null; }
    async ask(seat, legal, drawn, extra) {
      const lines = this.pending[seat].concat(extra || []);
      this.pending[seat] = [];
      return this.client.decide(this.game, seat, lines, legal, drawn);
    }
    // riichienv の合法手の形 [種類, 牌, 使う牌] と、それぞれに対応する MJ.Game の応答
    legalFor(G, seat, req) {
      const MJ = this.MJ, P = G.h.P[seat], o = req.opts;
      const legal = [], resp = [];
      const add = (a, r) => { legal.push(a); resp.push(r); };
      if (req.type === 'turn') {
        if (o.tsumo) add([6, o.drawn, []], { type: 'tsumo' });
        for (const id of o.discards) add([0, id, []], { type: 'discard', tile: id });
        if (o.riichi.length) add([5, -1, []], { type: 'riichi' });
        for (const k of o.ankan) { const ids = P.hand.filter(id => (id >> 2) === k).sort((a, b) => a - b); add([8, ids[0], ids], { type: 'ankan', kind: k }); }
        for (const k of o.kakan) {
          const addId = P.hand.find(id => (id >> 2) === k), m = P.melds.find(m => m.type === 'pon' && (m.tiles[0] >> 2) === k);
          add([9, addId, m.tiles.slice().sort((a, b) => a - b)], { type: 'kakan', kind: k });
        }
        if (o.kyuushu) add([10, -1, []], { type: 'kyuushu' });
        return { legal, resp };
      }
      const k = o.tile >> 2;
      if (o.ron) add([4, o.tile, []], { type: 'ron' });
      if (o.pon || o.kan) {
        const same = P.hand.filter(id => (id >> 2) === k).sort((a, b) => (MJ.isRed(b) ? 1 : 0) - (MJ.isRed(a) ? 1 : 0));
        if (o.pon) add([2, o.tile, same.slice(0, 2)], { type: 'pon' });
        if (o.kan) add([3, o.tile, same.slice(0, 3)], { type: 'kan' });
      }
      for (const cb of o.chi) add([1, o.tile, cb.slice()], { type: 'chi', combo: cb });
      add([7, -1, []], { type: 'pass' });
      return { legal, resp };
    }
    // pxr 席の判断
    async decide(G, seat, req) {
      if (this.broken) return null;
      const o = req.opts;
      try {
        const { legal, resp } = this.legalFor(G, seat, req);
        if (req.type === 'turn') {
          const r = resp[await this.ask(seat, legal, o.drawn)];
          if (r.type !== 'riichi') return r;
          // 立直: 宣言を見せてから、立直で切れる牌の中から選ばせる
          this.reachFed[seat] = true;
          const ids = o.discards.filter(id => o.riichi.includes(id));
          const k = await this.ask(seat, ids.map(id => [0, id, []]), o.drawn, [JSON.stringify({ type: 'reach', actor: seat })]);
          return { type: 'discard', tile: ids[k], riichi: true };
        }
        return resp[await this.ask(seat, legal, null)];
      } catch (e) {
        this.broken = true; this.onError(e);
        return null;
      }
    }
    // 推奨手 (アシスタント用)。人間の席の判断を pxr に聞いて、上位の手と確率を返す。使えないときは null
    // pxr の行動番号: 0..36 打牌 (34..36 は赤5) / 37..73 立直+打牌 / 74..107 カン / 108 ツモ / 109 九種九牌 / 110 スルー / 111 ロン / 112 大明槓 / 113..118 チー / 119..120 ポン
    async advise(G, seat, req) {
      if (this.broken) return null;
      const MJ = this.MJ, o = req.opts;
      let out;
      try {
        const { legal, resp } = this.legalFor(G, seat, req);
        const lines = this.pending[seat]; this.pending[seat] = [];
        out = await this.client.advise(this.game, seat, lines, legal, req.type === 'turn' ? o.drawn : null);
        if (!out.logits) return { list: [Object.assign({ prob: 1 }, this.view(resp[out.k], o))] };
      } catch (e) { this.broken = true; this.onError(e); return null; }
      const L = out.logits, idx = [];
      for (let i = 0; i < L.length; i++) if (L[i] > -5000) idx.push(i);
      const mx = Math.max(...idx.map(i => L[i])), ex = idx.map(i => Math.exp(L[i] - mx)), sum = ex.reduce((a, b) => a + b, 0);
      const list = idx.map((i, j) => Object.assign({ prob: ex[j] / sum }, this.actView(i, o))).sort((a, b) => b.prob - a.prob);
      return { list };
    }
    actView(i, o) {
      const MJ = this.MJ, kindOf = s => s < 34 ? s : [4, 13, 22][s - 34], nm = s => (s >= 34 ? '赤' : '') + MJ.NAMES[kindOf(s)];
      if (i < 37) return { label: '打' + nm(i), d: { kind: kindOf(i), riichi: false, red: i >= 34 }, type: 'dahai' };
      if (i < 74) return { label: '打' + nm(i - 37) + 'で立直', d: { kind: kindOf(i - 37), riichi: true, red: i - 37 >= 34 }, type: 'reach' };
      if (i < 108) return { label: 'カン(' + MJ.NAMES[i - 74] + ')', type: 'ankan' };
      if (i === 108) return { label: 'ツモ和了', type: 'hora' };
      if (i === 109) return { label: '九種九牌', type: 'ryukyoku' };
      if (i === 110) return { label: 'スルー', type: 'none' };
      if (i === 111) return { label: 'ロン和了', type: 'hora' };
      if (i === 112) return { label: 'カン', type: 'daiminkan' };
      if (i >= 119) return { label: 'ポン', type: 'pon' };
      // チー: 鳴く牌より小さい牌をいくつ使うか (0/1/2) と赤を使うか
      const k = o.tile >> 2, below = (i - 113) >> 1, red = (i - 113) & 1;
      const cb = (o.chi || []).find(c => c.filter(id => (id >> 2) < k).length === below && (c.some(id => MJ.isRed(id)) ? 1 : 0) === red);
      return { label: 'チー' + (cb ? '(' + cb.map(id => MJ.NAMES[id >> 2]).join('') + ')' : ''), type: 'chi' };
    }
    view(r, o) {
      const MJ = this.MJ;
      switch (r.type) {
        case 'discard': return { label: '打' + MJ.NAMES[r.tile >> 2], d: { kind: r.tile >> 2, riichi: false }, type: 'dahai' };
        case 'tsumo': return { label: 'ツモ和了', type: 'hora' };
        case 'ron': return { label: 'ロン和了', type: 'hora' };
        case 'pass': return { label: 'スルー', type: 'none' };
        case 'pon': return { label: 'ポン', type: 'pon' };
        case 'chi': return { label: 'チー', type: 'chi' };
        default: return { label: 'カン', type: 'ankan' };
      }
    }
  }
  root.PxrBridge = { PxrTable };
  if (typeof module !== 'undefined') module.exports = root.PxrBridge;
})(typeof self !== 'undefined' ? self : globalThis);

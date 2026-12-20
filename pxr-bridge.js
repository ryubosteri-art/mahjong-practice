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
    // pxr 席の判断。riichienv の合法手の形 [種類, 牌, 使う牌] に直して聞く
    async decide(G, seat, req) {
      if (this.broken) return null;
      const MJ = this.MJ, P = G.h.P[seat], o = req.opts;
      const legal = [], resp = [];
      const add = (a, r) => { legal.push(a); resp.push(r); };
      try {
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
          const r = resp[await this.ask(seat, legal, o.drawn)];
          if (r.type !== 'riichi') return r;
          // 立直: 宣言を見せてから、立直で切れる牌の中から選ばせる
          this.reachFed[seat] = true;
          const ids = o.discards.filter(id => o.riichi.includes(id));
          const k = await this.ask(seat, ids.map(id => [0, id, []]), o.drawn, [JSON.stringify({ type: 'reach', actor: seat })]);
          return { type: 'discard', tile: ids[k], riichi: true };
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
        return resp[await this.ask(seat, legal, null)];
      } catch (e) {
        this.broken = true; this.onError(e);
        return null;
      }
    }
  }
  root.PxrBridge = { PxrTable };
  if (typeof module !== 'undefined') module.exports = root.PxrBridge;
})(typeof self !== 'undefined' ? self : globalThis);

// 牌譜を天鳳形式 (tenhou.net/6 の JSON) で記録する。
// この形式は Miai Riichi Viewer・mjai.ekyu.moe (Mortal)・tenhou.net/6 などの牌譜検討サイトで読める。
// 使い方: const rec = new Paifu.Recorder(MJ, { names, length }); 対局のイベントを rec.onEvent(G, type, d) に流し、rec.json() で取り出す。
(function (root) {
  'use strict';
  const WIN = '和了', TSUMOGIRI = 60, KAN_SLOT = 0;
  const ABORT = { '九種九牌': '九種九牌', '四風連打': '四風連打', '四家立直': '四家立直', '三家和了': '三家和了', '四槓流れ': '四槓散了' };

  // 牌 ID → 天鳳の牌コード (11〜19 萬子, 21〜29 筒子, 31〜39 索子, 41〜47 字牌, 赤5は 51/52/53)
  function codeOf(MJ, id) {
    const k = id >> 2;
    if (MJ.isRed(id)) return 51 + Math.floor(k / 9);
    if (k < 27) return 10 * (Math.floor(k / 9) + 1) + (k % 9) + 1;
    return 41 + (k - 27);
  }
  // 面子の中の並び順 (赤5は普通の5のすぐ後)
  const order = c => c >= 51 && c <= 53 ? 10 * (c - 50) + 5.5 : c;
  const own = codes => codes.slice().sort((a, b) => order(a) - order(b)).map(String);
  // 鳴いた牌の文字 (c/p/m) を置く位置。相手が自分から見て何席後か (天鳳は三麻でも 4 席で数える): 3=上家, 2=対面, 1=下家
  const PLACE = { c: { 3: 0 }, p: { 3: 0, 2: 1, 1: 2 }, m: { 3: 0, 2: 1, 1: 3 } };

  class Recorder {
    constructor(MJ, opt) {
      this.MJ = MJ; this.names = opt.names; this.length = opt.length || 1; this.title = opt.title || '';
      this.log = []; this.hand = null; this.n = opt.names.length;
    }
    code(id) { return codeOf(this.MJ, id); }
    onEvent(G, type, d) {
      try { this.handle(G, type, d); } catch (e) { this.broken = true; if (typeof console !== 'undefined') console.warn('paifu', e); }
    }
    handle(G, type, d) {
      const h = G.h;
      if (type === 'handStart') {
        const wind = Math.floor(G.round / G.n), kyoku = G.round % G.n;
        const scores = G.players.map(p => p.score); while (scores.length < 4) scores.push(0);
        this.hand = {
          head: [[wind * 4 + kyoku, G.honba, G.kyotaku], scores],
          deal: h.P.map(P => P.hand.map(id => this.code(id))),
          takes: h.P.map(() => []), moves: h.P.map(() => []), pons: h.P.map(() => ({}))
        };
        return;
      }
      const H = this.hand; if (!H) return;
      if (type === 'draw') { const id = h.P[d.seat].drawn; if (id != null) H.takes[d.seat].push(this.code(id)); return; }
      if (type === 'discard') {
        let m = d.drawn != null && d.tile === d.drawn ? TSUMOGIRI : this.code(d.tile);
        if (d.riichi) m = 'r' + m;
        H.moves[d.seat].push(m); return;
      }
      if (type === 'call') {
        const P = h.P[d.seat], meld = P.melds[P.melds.length - 1], letter = { chi: 'c', pon: 'p', minkan: 'm' }[d.type];
        const parts = own(meld.tiles.filter(id => id !== meld.called).map(id => this.code(id)));
        const rel = (((d.from - d.seat) % 4) + 4) % 4;
        const at = PLACE[letter][rel];
        if (at == null) throw new Error('call direction');
        parts.splice(at, 0, letter + this.code(meld.called));
        H.takes[d.seat].push(parts.join(''));
        if (letter === 'p') H.pons[d.seat][d.tile >> 2] = { at, parts };
        if (letter === 'm') H.moves[d.seat].push(KAN_SLOT);
        return;
      }
      if (type === 'kan') {
        const P = h.P[d.seat];
        if (d.type === 'ankan') {
          const m = P.melds[P.melds.length - 1], digits = own(m.tiles.map(id => this.code(id)));
          const last = digits.pop(); H.moves[d.seat].push(digits.join('') + 'a' + last);
        } else {
          const m = P.melds.find(x => x.type === 'kakan' && (x.tiles[0] >> 2) === d.kind), pon = H.pons[d.seat][d.kind];
          const parts = pon.parts.slice(); parts[pon.at] = 'k' + this.code(m.added) + parts[pon.at].slice(1);
          H.moves[d.seat].push(parts.join(''));
        }
        return;
      }
      if (type === 'kita') { H.moves[d.seat].push('f44'); return; }
      if (type === 'result') {
        const pad = a => { const x = a.slice(0, G.n); while (x.length < 4) x.push(0); return x; };
        let res;
        if (d.kind === 'tsumo' || d.kind === 'ron') {
          res = [WIN];
          for (const w of d.winners) res.push(pad(w.delta || d.deltas), [w.seat, d.kind === 'tsumo' ? w.seat : d.from, w.pao ? w.pao.seat : w.seat, this.pointText(G, w, d.kind === 'tsumo'), ...this.yakuTexts(w.result)]);
        } else if (d.kind === 'draw') {
          const head = d.nagashi && d.nagashi.length ? '流し満貫' : d.tenpai.length === G.n ? '全員聴牌' : d.tenpai.length === 0 ? '全員不聴' : '流局';
          res = [head, pad(d.deltas)];
        } else res = [ABORT[d.reason] || d.reason];
        const dora = G.doraInds().map(id => this.code(id));
        const ura = (d.ura || []).map(id => this.code(id));
        const seats = [];
        for (let s = 0; s < 4; s++) seats.push(s < G.n ? H.deal[s] : [], s < G.n ? H.takes[s] : [], s < G.n ? H.moves[s] : []);
        this.log.push([H.head[0], H.head[1], dora, ura, ...seats, res]);
        this.hand = null;
      }
    }
    // 点数の行 (天鳳の書き方): 30符1飜1000点 / 30符1飜300-500点 / 満貫4000点∀ / 役満32000点 など (積み棒は含めない)
    pointText(G, w, tsumo) {
      const MJ = this.MJ, r = w.result, isD = w.seat === G.dealer;
      let pay;
      if (!tsumo) pay = MJ.payOf(r.base, isD, false).ron + '点';
      else if (isD) pay = MJ.payOf(r.base, true, true).all + '点∀';
      else { const p = MJ.payOf(r.base, false, true); pay = p.child + '-' + p.dealer + '点'; }
      if (r.limit) return (r.limit === '2倍役満' ? 'ダブル役満' : r.limit === '3倍役満' ? 'トリプル役満' : r.limit) + pay;
      return `${r.fu}符${r.han}飜${pay}`;
    }
    yakuTexts(r) {
      if (r.yakuman.length) return r.yakuman.map(y => `${y.name}(役満)`);
      const t = r.yaku.map(y => `${y.name}(${y.han}飜)`);
      if (r.dora) t.push(`ドラ(${r.dora}飜)`);
      if (r.aka) t.push(`赤ドラ(${r.aka}飜)`);
      if (r.ura) t.push(`裏ドラ(${r.ura}飜)`);
      if (r.kita) t.push(`抜きドラ(${r.kita}飜)`);
      return t;
    }
    // 天鳳形式の牌譜 (オブジェクト)
    json() {
      const names = this.names.slice(); while (names.length < 4) names.push('');
      return { title: [this.title, ''], name: names, rule: { disp: (this.n === 3 ? '三' : '') + (this.length === 2 ? '南' : '東') + '喰赤', aka: 1 }, log: this.log };
    }
  }
  root.Paifu = { Recorder, codeOf };
  if (typeof module !== 'undefined') module.exports = root.Paifu;
})(typeof self !== 'undefined' ? self : this);

// ===== 麻雀エンジン (雀魂ルール準拠の簡易実装) =====
const MJ = (function () {
  const NAMES = [];
  for (const s of 'mps') for (let n = 1; n <= 9; n++) NAMES.push(n + s);
  NAMES.push('東', '南', '西', '北', '白', '發', '中');
  const kindOf = id => id >> 2;
  const isRed = id => id === 16 || id === 52 || id === 88;
  const isTerm = k => k < 27 && (k % 9 === 0 || k % 9 === 8);
  const isYao = k => k >= 27 || k % 9 === 0 || k % 9 === 8;
  const nextDora = k => k < 27 ? (k % 9 === 8 ? k - 8 : k + 1) : k < 31 ? (k === 30 ? 27 : k + 1) : (k === 33 ? 31 : k + 1);
  // 三人麻雀: 萬子は 1 と 9 だけなので 1m の次は 9m、9m の次は 1m
  const nextDora3 = k => k === 0 ? 8 : k === 8 ? 0 : nextDora(k);
  const tileName = id => (isRed(id) ? '赤' : '') + NAMES[id >> 2];
  const kindName = k => NAMES[k];
  function parseKind(s) {
    s = String(s || '').trim().replace(/^赤/, '');
    const map = { E: 27, S: 28, W: 29, N: 30, P: 31, F: 32, C: 33, '東': 27, '南': 28, '西': 29, '北': 30, '白': 31, '發': 32, '発': 32, '中': 33 };
    if (s in map) return map[s];
    const m = s.match(/^([0-9])\s*([mps])/i);
    if (m) { let n = +m[1]; if (n === 0) n = 5; return 'mps'.indexOf(m[2].toLowerCase()) * 9 + n - 1; }
    return -1;
  }
  function counts(ids) { const c = new Array(34).fill(0); for (const id of ids) c[id >> 2]++; return c; }
  function sortIds(ids) { return ids.slice().sort((a, b) => (a >> 2) - (b >> 2) || a - b); }
  // 手牌から牌を抜く処理。
  // 対局のループの中で filter(id => id !== tile) のように書くと、iPhone の Safari で「切った牌が手牌から抜けず、
  // 手牌が増え続ける」という報告があったため、ループの変数をつかまない単純な関数に分けている
  function takeOut(hand, id) { const out = []; for (let i = 0; i < hand.length; i++) if (hand[i] !== id) out.push(hand[i]); return out; }
  function takeOutKind(hand, k) { const out = []; for (let i = 0; i < hand.length; i++) if ((hand[i] >> 2) !== k) out.push(hand[i]); return out; }
  function tilesOf(hand, k) { const out = []; for (let i = 0; i < hand.length; i++) if ((hand[i] >> 2) === k) out.push(hand[i]); return out; }
  function redFirst(ids) { const out = []; for (let i = 0; i < ids.length; i++) if (isRed(ids[i])) out.push(ids[i]); for (let i = 0; i < ids.length; i++) if (!isRed(ids[i])) out.push(ids[i]); return out; }
  function ponOf(melds, k) { for (let i = 0; i < melds.length; i++) if (melds[i].type === 'pon' && (melds[i].tiles[0] >> 2) === k) return melds[i]; return null; }
  function allFirstDiscard(Ps, k) { for (let i = 0; i < Ps.length; i++) if (Ps[i].river.length !== 1 || (Ps[i].river[0].id >> 2) !== k) return false; return true; }
  // 念のための確認: もう自分の河・副露・抜きドラにある牌が手牌に残っていたら、その牌だけを手牌から抜く。
  // 枚数では判断しない (正しい手牌は絶対に変わらない)。抜いた枚数を返す
  function dropGone(P) {
    const gone = new Uint8Array(136), out = [];
    for (let i = 0; i < P.river.length; i++) gone[P.river[i].id] = 1;
    for (let i = 0; i < P.melds.length; i++) { const t = P.melds[i].tiles; for (let j = 0; j < t.length; j++) gone[t[j]] = 1; }
    for (let i = 0; i < P.kita.length; i++) gone[P.kita[i]] = 1;
    for (let i = 0; i < P.hand.length; i++) if (!gone[P.hand[i]]) out.push(P.hand[i]);
    const n = P.hand.length - out.length;
    if (n) P.hand = out;
    return n;
  }
  const r100 = x => Math.ceil(x / 100) * 100;

  // ---------- 向聴数 ----------
  function shantenNormal(c, fixed) {
    let best = 8;
    const dfs = (i, m, t, p) => {
      while (i < 34 && !c[i]) i++;
      if (i >= 34) { const tt = Math.min(t, 4 - m); const s = 8 - 2 * m - tt - p; if (s < best) best = s; return; }
      if (c[i] >= 3) { c[i] -= 3; dfs(i, m + 1, t, p); c[i] += 3; }
      if (i < 27 && i % 9 < 7 && c[i + 1] && c[i + 2]) { c[i]--; c[i + 1]--; c[i + 2]--; dfs(i, m + 1, t, p); c[i]++; c[i + 1]++; c[i + 2]++; }
      if (!p && c[i] >= 2) { c[i] -= 2; dfs(i, m, t, 1); c[i] += 2; }
      if (c[i] >= 2) { c[i] -= 2; dfs(i, m, t + 1, p); c[i] += 2; }
      if (i < 27 && i % 9 < 8 && c[i + 1]) { c[i]--; c[i + 1]--; dfs(i, m, t + 1, p); c[i]++; c[i + 1]++; }
      if (i < 27 && i % 9 < 7 && c[i + 2]) { c[i]--; c[i + 2]--; dfs(i, m, t + 1, p); c[i]++; c[i + 2]++; }
      const sv = c[i]; c[i] = 0; dfs(i + 1, m, t, p); c[i] = sv;
    };
    dfs(0, fixed, 0, 0);
    return best;
  }
  function shantenChiitoi(c) { let p = 0, k = 0; for (let i = 0; i < 34; i++) { if (c[i]) k++; if (c[i] >= 2) p++; } return 6 - p + Math.max(0, 7 - k); }
  const YAO = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
  function shantenKokushi(c) { let k = 0, p = 0; for (const i of YAO) if (c[i]) { k++; if (c[i] >= 2) p = 1; } return 13 - k - p; }
  const shCache = new Map();
  function shanten(c, fixed) {
    const key = c.join('') + fixed;
    let v = shCache.get(key);
    if (v !== undefined) return v;
    v = shantenNormal(c, fixed);
    if (fixed === 0) v = Math.min(v, shantenChiitoi(c), shantenKokushi(c));
    if (shCache.size > 300000) shCache.clear();
    shCache.set(key, v);
    return v;
  }
  function waitsOf(hand, f) {
    const c = counts(hand), w = [];
    for (let k = 0; k < 34; k++) { if (c[k] >= 4) continue; c[k]++; if (shanten(c, f) === -1) w.push(k); c[k]--; }
    return w;
  }

  // 聴牌か。手の内で 4 枚使っている牌 (5 枚目) だけを待つ形は、聴牌と認めない
  function isTenpai(hand, f) { return shanten(counts(hand), f) === 0 && waitsOf(hand, f).length > 0; }

  // ---------- 和了形分解と点数 ----------
  function decompose(c) {
    const res = [];
    const rec = (i, sets, p) => {
      while (i < 34 && !c[i]) i++;
      if (i >= 34) { res.push({ pair: p, sets: sets.slice() }); return; }
      if (c[i] >= 3) { c[i] -= 3; sets.push({ t: 'k', k: i }); rec(i, sets, p); sets.pop(); c[i] += 3; }
      if (i < 27 && i % 9 < 7 && c[i + 1] && c[i + 2]) { c[i]--; c[i + 1]--; c[i + 2]--; sets.push({ t: 's', k: i }); rec(i, sets, p); sets.pop(); c[i]++; c[i + 1]++; c[i + 2]++; }
    };
    for (let p = 0; p < 34; p++) { if (c[p] < 2) continue; c[p] -= 2; rec(0, [], p); c[p] += 2; }
    return res;
  }
  function isChiitoi(c) { let p = 0; for (let i = 0; i < 34; i++) { if (c[i] === 2) p++; else if (c[i]) return false; } return p === 7; }
  function situational(o, yaku, yakuman) {
    if (o.tenhou) yakuman.push({ name: '天和', mult: 1 });
    if (o.chiihou) yakuman.push({ name: '地和', mult: 1 });
    if (o.riichi === 2) yaku.push({ name: 'ダブル立直', han: 2 });
    else if (o.riichi) yaku.push({ name: '立直', han: 1 });
    if (o.riichi && o.ippatsu) yaku.push({ name: '一発', han: 1 });
    if (o.menzen && o.tsumo) yaku.push({ name: '門前清自摸和', han: 1 });
    if (o.haitei && o.tsumo) yaku.push({ name: '海底摸月', han: 1 });
    if (o.houtei && !o.tsumo) yaku.push({ name: '河底撈魚', han: 1 });
    if (o.rinshan) yaku.push({ name: '嶺上開花', han: 1 });
    if (o.chankan) yaku.push({ name: '槍槓', han: 1 });
  }
  function suitInfo(allK) {
    const suits = new Set(allK.filter(k => k < 27).map(k => Math.floor(k / 9)));
    return { suits, honor: allK.some(k => k >= 27) };
  }
  function evalNormal(o, d, sc) {
    const groups = d.sets.map((s, i) => ({ t: s.t, k: s.k, open: false, kan: false, ronOpen: !o.tsumo && sc.wait === 'shanpon' && sc.idx === i }));
    for (const m of o.melds) {
      const k = Math.min(...m.tiles.map(kindOf));
      groups.push({ t: m.type === 'chi' ? 's' : 'k', k, open: m.type !== 'ankan', kan: /kan/.test(m.type), ronOpen: false });
    }
    const pair = d.pair, allK = o.allK;
    const seqs = groups.filter(g => g.t === 's'), kous = groups.filter(g => g.t === 'k');
    const concealed = kous.filter(g => !g.open && !g.ronOpen).length;
    const kans = kous.filter(g => g.kan).length;
    const yh = k => k >= 31 || k === o.seatWind || k === o.roundWind;
    const yaku = [], yakuman = [];
    situational(o, yaku, yakuman);
    if (concealed === 4) yakuman.push(sc.wait === 'tanki' ? { name: '四暗刻単騎', mult: 2 } : { name: '四暗刻', mult: 1 });
    const dk = kous.filter(g => g.k >= 31).length;
    if (dk === 3) yakuman.push({ name: '大三元', mult: 1 });
    const wk = kous.filter(g => g.k >= 27 && g.k <= 30).length;
    if (wk === 4) yakuman.push({ name: '大四喜', mult: 2 });
    else if (wk === 3 && pair >= 27 && pair <= 30) yakuman.push({ name: '小四喜', mult: 1 });
    if (allK.every(k => k >= 27)) yakuman.push({ name: '字一色', mult: 1 });
    if (allK.every(isTerm)) yakuman.push({ name: '清老頭', mult: 1 });
    if (allK.every(k => [19, 20, 21, 23, 25, 32].includes(k))) yakuman.push({ name: '緑一色', mult: 1 });
    if (kans === 4) yakuman.push({ name: '四槓子', mult: 1 });
    if (o.melds.length === 0 && allK.every(k => k < 27)) {
      const si = suitInfo(allK);
      if (si.suits.size === 1) {
        const s = [...si.suits][0] * 9, c = o.c;
        let ok = c[s] >= 3 && c[s + 8] >= 3;
        for (let i = 1; i < 8; i++) if (c[s + i] < 1) ok = false;
        if (ok) {
          const c2 = c.slice(); c2[o.winK]--;
          let jun = c2[s] === 3 && c2[s + 8] === 3;
          for (let i = 1; i < 8; i++) if (c2[s + i] !== 1) jun = false;
          yakuman.push(jun ? { name: '純正九蓮宝燈', mult: 2 } : { name: '九蓮宝燈', mult: 1 });
        }
      }
    }
    if (yakuman.length) return { yaku: [], yakuman, fu: 0 };
    const menzen = o.menzen;
    const pinfu = menzen && seqs.length === 4 && !yh(pair) && sc.wait === 'ryanmen';
    if (pinfu) yaku.push({ name: '平和', han: 1 });
    if (allK.every(k => !isYao(k))) yaku.push({ name: '断幺九', han: 1 });
    if (menzen) {
      const sk = {}; seqs.forEach(g => sk[g.k] = (sk[g.k] || 0) + 1);
      let pc = 0; for (const v of Object.values(sk)) pc += Math.floor(v / 2);
      if (pc === 2) yaku.push({ name: '二盃口', han: 3 });
      else if (pc === 1) yaku.push({ name: '一盃口', han: 1 });
    }
    for (const g of kous) {
      if (g.k === 31) yaku.push({ name: '役牌 白', han: 1 });
      if (g.k === 32) yaku.push({ name: '役牌 發', han: 1 });
      if (g.k === 33) yaku.push({ name: '役牌 中', han: 1 });
      if (g.k === o.seatWind) yaku.push({ name: '自風 ' + NAMES[g.k], han: 1 });
      if (g.k === o.roundWind) yaku.push({ name: '場風 ' + NAMES[g.k], han: 1 });
    }
    const hasSeq = k => seqs.some(g => g.k === k), hasKou = k => kous.some(g => g.k === k);
    for (let n = 0; n < 7; n++) if (hasSeq(n) && hasSeq(n + 9) && hasSeq(n + 18)) { yaku.push({ name: '三色同順', han: menzen ? 2 : 1 }); break; }
    for (const s of [0, 9, 18]) if (hasSeq(s) && hasSeq(s + 3) && hasSeq(s + 6)) { yaku.push({ name: '一気通貫', han: menzen ? 2 : 1 }); break; }
    if (kous.length === 4) yaku.push({ name: '対々和', han: 2 });
    if (concealed === 3) yaku.push({ name: '三暗刻', han: 2 });
    for (let n = 0; n < 9; n++) if (hasKou(n) && hasKou(n + 9) && hasKou(n + 18)) { yaku.push({ name: '三色同刻', han: 2 }); break; }
    if (kans === 3) yaku.push({ name: '三槓子', han: 2 });
    if (dk === 2 && pair >= 31) yaku.push({ name: '小三元', han: 2 });
    if (allK.every(isYao) && seqs.length === 0) yaku.push({ name: '混老頭', han: 2 });
    if (seqs.length > 0 && isYao(pair) && groups.every(g => g.t === 'k' ? isYao(g.k) : (g.k % 9 === 0 || g.k % 9 === 6))) {
      if (allK.some(k => k >= 27)) yaku.push({ name: '混全帯幺九', han: menzen ? 2 : 1 });
      else yaku.push({ name: '純全帯幺九', han: menzen ? 3 : 2 });
    }
    const si = suitInfo(allK);
    if (si.suits.size === 1) {
      if (si.honor) yaku.push({ name: '混一色', han: menzen ? 3 : 2 });
      else yaku.push({ name: '清一色', han: menzen ? 6 : 5 });
    }
    // 符
    let fu;
    if (pinfu) fu = o.tsumo ? 20 : 30;
    else {
      fu = 20;
      if (menzen && !o.tsumo) fu += 10;
      if (o.tsumo) fu += 2;
      for (const g of kous) { let b = isYao(g.k) ? 4 : 2; if (!g.open && !g.ronOpen) b *= 2; if (g.kan) b *= 4; fu += b; }
      if (pair >= 31) fu += 2;
      if (pair === o.seatWind) fu += 2;
      if (pair === o.roundWind) fu += 2;
      if (['tanki', 'kanchan', 'penchan'].includes(sc.wait)) fu += 2;
      if (!menzen && fu === 20) fu = 30;
      fu = Math.ceil(fu / 10) * 10;
    }
    return { yaku, yakuman: [], fu };
  }
  function evalChiitoi(o) {
    const yaku = [], yakuman = [];
    situational(o, yaku, yakuman);
    if (o.allK.every(k => k >= 27)) yakuman.push({ name: '字一色', mult: 1 });
    if (yakuman.length) return { yaku: [], yakuman, fu: 0 };
    yaku.push({ name: '七対子', han: 2 });
    if (o.allK.every(k => !isYao(k))) yaku.push({ name: '断幺九', han: 1 });
    if (o.allK.every(isYao)) yaku.push({ name: '混老頭', han: 2 });
    const si = suitInfo(o.allK);
    if (si.suits.size === 1) yaku.push(si.honor ? { name: '混一色', han: 3 } : { name: '清一色', han: 6 });
    return { yaku, yakuman: [], fu: 25 };
  }
  function waitScenarios(d, winK) {
    const out = [];
    if (d.pair === winK) out.push({ wait: 'tanki', idx: -1 });
    d.sets.forEach((s, i) => {
      if (s.t === 'k' && s.k === winK) out.push({ wait: 'shanpon', idx: i });
      if (s.t === 's' && winK >= s.k && winK <= s.k + 2) {
        let w;
        if (winK === s.k + 1) w = 'kanchan';
        else if ((winK === s.k && s.k % 9 === 6) || (winK === s.k + 2 && s.k % 9 === 0)) w = 'penchan';
        else w = 'ryanmen';
        out.push({ wait: w, idx: i });
      }
    });
    return out;
  }
  function limitOf(han, fu, yakumanMult) {
    if (yakumanMult) return { base: 8000 * yakumanMult, limit: yakumanMult > 1 ? yakumanMult + '倍役満' : '役満' };
    if (han >= 13) return { base: 8000, limit: '数え役満' };
    if (han >= 11) return { base: 6000, limit: '三倍満' };
    if (han >= 8) return { base: 4000, limit: '倍満' };
    if (han >= 6) return { base: 3000, limit: '跳満' };
    const b = fu * Math.pow(2, han + 2);
    if (han >= 5 || b >= 2000) return { base: 2000, limit: '満貫' };
    return { base: b, limit: '' };
  }
  // o: {closed, melds, winTile, tsumo, seatWind, roundWind, riichi, ippatsu, haitei, houtei, rinshan, chankan, tenhou, chiihou, doraInd:[kinds], uraInd:[kinds]}
  function scoreHand(o) {
    const melds = o.melds || [];
    const c = counts(o.closed);
    if (shanten(c, melds.length) !== -1) return null;
    const menzen = melds.every(m => m.type === 'ankan');
    const allIds = o.closed.concat(...melds.map(m => m.tiles));
    const tc = counts(allIds);
    const allK = []; for (let k = 0; k < 34; k++) if (tc[k]) allK.push(k);
    let dora = 0, ura = 0;
    const nd = o.sanma ? nextDora3 : nextDora;
    for (const ind of o.doraInd || []) dora += tc[nd(ind)];
    if (o.riichi) for (const ind of o.uraInd || []) ura += tc[nd(ind)];
    const kita = o.kita || 0; // 抜きドラ (三麻の北)
    // 表示牌が西 (= 北がドラ) のときは、抜いた北もドラに数える (抜きドラと合わせて 1 枚 2 翻)
    if (kita) {
      for (const ind of o.doraInd || []) if (nd(ind) === 30) dora += kita;
      if (o.riichi) for (const ind of o.uraInd || []) if (nd(ind) === 30) ura += kita;
    }
    const aka = allIds.filter(isRed).length;
    const ctx = Object.assign({}, o, { c, menzen, melds, allK, winK: o.winTile >> 2 });
    const cands = [];
    if (melds.length === 0) {
      if (shantenKokushi(c) === -1) {
        const ym = []; situational(ctx, [], ym);
        ym.push(c[ctx.winK] === 2 ? { name: '国士無双十三面', mult: 2 } : { name: '国士無双', mult: 1 });
        cands.push({ yaku: [], yakuman: ym, fu: 0 });
      }
      if (isChiitoi(c)) cands.push(evalChiitoi(ctx));
    }
    for (const d of decompose(c)) for (const sc of waitScenarios(d, ctx.winK)) { const r = evalNormal(ctx, d, sc); r.wait = sc.wait; cands.push(r); }
    let best = null;
    // 天鳳: ダブル役満なし (四暗刻単騎・国士十三面・純正九蓮・大四喜も1倍。役満同士の複合はあり)
    if (o.noDouble) for (const r of cands) r.yakuman = r.yakuman.map(y => y.mult > 1 ? Object.assign({}, y, { mult: 1 }) : y);
    for (const r of cands) {
      const ymult = r.yakuman.reduce((a, y) => a + y.mult, 0);
      const yhan = r.yaku.reduce((a, y) => a + y.han, 0);
      if (!ymult && !yhan) continue;
      const han = ymult ? 0 : yhan + dora + aka + ura + kita;
      const L = limitOf(han, r.fu, ymult);
      const res = { yaku: r.yaku, yakuman: r.yakuman, fu: r.fu, han, yakuHan: yhan, dora: ymult ? 0 : dora, aka: ymult ? 0 : aka, ura: ymult ? 0 : ura, kita: ymult ? 0 : kita, base: L.base, limit: L.limit, wait: r.wait };
      if (!best || res.base > best.base || (res.base === best.base && res.han > best.han)) best = res;
    }
    return best;
  }
  function payOf(base, dealer, tsumo) {
    if (!tsumo) return { ron: r100(base * (dealer ? 6 : 4)) };
    if (dealer) return { all: r100(base * 2) };
    return { dealer: r100(base * 2), child: r100(base) };
  }

  // ---------- 対局 ----------
  function shuffle(a, rng) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

  class Game {
    constructor(o) {
      this.agent = o.agent;
      this.emit = o.emit || (async () => { });
      this.rng = o.rng || Math.random;
      this.n = o.players.length === 3 ? 3 : 4; // 4 = 四人麻雀, 3 = 三人麻雀
      this.target = this.n === 3 ? 40000 : 30000; // 延長・和了止めの基準点
      this.players = o.players.map(p => ({ name: p.name, type: p.type, score: this.n === 3 ? 35000 : 25000 }));
      this.round = 0; this.honba = 0; this.kyotaku = 0; this.over = false; this.handNo = 0;
      this.length = o.length || 1; // 1=東風戦, 2=東南戦
      this.rule = o.rule === 'tenhou' ? 'tenhou' : 'majsoul'; // ルール: 雀魂 / 天鳳
      this.lastRound = this.length * this.n - 1; // オーラスの局番号
    }
    get dealer() { return this.round % this.n; }
    seatWind(s) { return 27 + ((s - this.dealer + this.n) % this.n); }
    roundWind() { return 27 + Math.min(3, Math.floor(this.round / this.n)); }
    roundName() { return '東南西北'[Math.floor(this.round / this.n)] + (this.round % this.n + 1) + '局'; }
    seats() { return this.n === 3 ? [0, 1, 2] : [0, 1, 2, 3]; }
    doraInds() { return this.h.doraInds.slice(0, this.h.doraCount); }
    ranking() { return this.seats().sort((a, b) => this.players[b].score - this.players[a].score || a - b); }
    async run() {
      while (!this.over) { const r = await this.playHand(); this.advance(r); }
      const rk = this.ranking();
      if (this.kyotaku) { this.players[rk[0]].score += this.kyotaku * 1000; this.kyotaku = 0; }
      await this.emit('gameover', { ranking: this.ranking() });
    }
    advance(r) {
      const prev = this.round; let renchan = false;
      if (r.type === 'win') { if (r.dealerWon) { renchan = true; this.honba++; } else { this.round++; this.honba = 0; } }
      else if (r.type === 'draw') { this.honba++; if (r.dealerTenpai) renchan = true; else this.round++; }
      else { this.honba++; renchan = true; }
      const sc = this.players.map(p => p.score);
      if (sc.some(v => v < 0)) { this.over = true; return; }
      // 途中流局はすべて連荘で続行 (オーラスの自動終了=和了止め・聴牌止めは、和了と聴牌のときだけ)
      if (r.type === 'abort') return;
      if (prev >= this.lastRound) {
        if (renchan) { const d = this.dealer; if (sc[d] >= this.target && this.ranking()[0] === d) this.over = true; }
        else if (Math.max(...sc) >= this.target || this.round > this.lastRound + this.n) this.over = true;
      }
    }
    visible(seat) {
      const h = this.h, v = new Array(34).fill(0);
      for (const id of h.P[seat].hand) v[id >> 2]++;
      for (const P of h.P) {
        for (const r of P.river) if (!r.called) v[r.id >> 2]++;
        for (const m of P.melds) for (const id of m.tiles) v[id >> 2]++;
        for (const id of P.kita || []) v[id >> 2]++;
      }
      for (const id of this.doraInds()) v[id >> 2]++;
      if (this.n === 3) for (let k = 1; k <= 7; k++) v[k] = 4; // 三麻に 2m〜8m は無い
      return v;
    }
    waits(s) { const P = this.h.P[s]; return waitsOf(P.hand, P.melds.length); }
    isFuriten(s, waits) { const P = this.h.P[s]; return P.riichiFuriten || P.furitenTemp || waits.some(k => P.discKinds.has(k)); }
    winCtx(s) {
      const P = this.h.P[s];
      return { noDouble: this.rule === 'tenhou', melds: P.melds, seatWind: this.seatWind(s), roundWind: this.roundWind(), riichi: P.riichi, ippatsu: P.ippatsu, doraInd: this.doraInds().map(kindOf), uraInd: this.h.uraInds.slice(0, this.h.doraCount).map(kindOf), sanma: this.n === 3, kita: (P.kita || []).length };
    }
    async playHand() {
      const N = this.n;
      // 三麻は 2m〜8m を抜いた 108 枚。王牌は四麻も三麻も 14 枚残し (嶺上 4 + ドラ表示 10)。
      // 嶺上牌を引いたら山の最後の 1 枚を王牌に足すので、三麻の北抜きで 5 枚目以降も引ける
      const all = [...Array(136).keys()].filter(id => N === 4 || !((id >> 2) >= 1 && (id >> 2) <= 7));
      const ids = shuffle(all, this.rng), T = ids.length, R = 4;
      const h = this.h = {
        wall: ids.slice(0, T - R - 10), rinshan: ids.slice(T - R - 10, T - 10), doraInds: ids.slice(T - 10, T - 5), uraInds: ids.slice(T - 5),
        doraCount: 1, pendingDora: 0, kanCount: 0, kanSeats: [], draws: 0, calls: false, turn: this.dealer, last: null,
        safeAfter: this.seats().map(() => new Set()),
        P: this.seats().map(() => ({ hand: [], melds: [], river: [], kita: [], riichi: 0, ippatsu: false, furitenTemp: false, riichiFuriten: false, discKinds: new Set(), kuikae: [], drawn: null, riichiTurn: -1 }))
      };
      this.handNo++;
      for (let i = 0; i < 13; i++) for (let j = 0; j < N; j++) h.P[(this.dealer + j) % N].hand.push(h.wall.shift());
      h.P.forEach(P => P.hand = sortIds(P.hand));
      await this.emit('handStart', {});
      let cur = this.dealer, needDraw = true, rinshanNext = false;
      while (true) {
        const P = h.P[cur]; let drawn = null, isRinshan = false;
        if (needDraw) {
          if (rinshanNext) { drawn = h.rinshan.pop(); h.rinshan.unshift(h.wall.pop()); isRinshan = true; }
          else { if (!h.wall.length) return await this.exhaustive(); drawn = h.wall.shift(); }
          this.checkHand(cur);
          P.hand.push(drawn); h.draws++;
        }
        P.drawn = drawn; P.furitenTemp = false; h.turn = cur;
        await this.emit('draw', { seat: cur });
        const opts = this.turnOptions(cur, drawn, isRinshan);
        let resp = await this.agent(cur, { type: 'turn', opts });
        resp = this.validateTurn(opts, resp);
        if (resp.type === 'tsumo') return await this.win([{ seat: cur, tile: drawn, result: opts.tsumo }], true, cur);
        if (resp.type === 'kyuushu') return await this.abortive('九種九牌', cur);
        if (resp.type === 'kita') {
          // 北抜き: 北を横に置いて抜きドラにし、嶺上牌を引く。鳴きと同じく一発・ダブル立直・地和・九種九牌は消える
          const id = tilesOf(P.hand, 30)[0];
          P.hand = sortIds(takeOut(P.hand, id)); P.kita.push(id); P.drawn = null;
          this.checkHand(cur);
          h.calls = true;
          // 天鳳: 4 枚目の槓ドラがめくれたあとの北抜きは、ロンがなければその場で四槓流れ (2 人以上のカンのとき)
          const kanAbort = this.rule === 'tenhou' && h.kanCount === 4 && !h.pendingDora && new Set(h.kanSeats).size > 1;
          if (this.rule === 'majsoul') this.flipKanDora();
          await this.emit('kita', { seat: cur, tile: id });
          const res = await this.askCalls(cur, id, { kita: true, houtei: false });
          if (res.rons.length) return await this.win(res.rons, false, cur);
          h.P.forEach(q => q.ippatsu = false); // 一発が消えるのは、抜いた北へのロンがなかったあと
          if (kanAbort) return await this.abortive('四槓流れ');
          this.flipKanDora();
          needDraw = true; rinshanNext = true;
          continue;
        }
        if (resp.type === 'ankan' || resp.type === 'kakan') {
          const k = resp.kind;
          let addId = null;
          if (resp.type === 'ankan') {
            const tiles = tilesOf(P.hand, k);
            P.hand = takeOutKind(P.hand, k);
            P.melds.push({ type: 'ankan', tiles, from: cur });
          } else {
            addId = tilesOf(P.hand, k)[0];
            P.hand = takeOut(P.hand, addId);
            const m = ponOf(P.melds, k);
            m.type = 'kakan'; m.tiles.push(addId); m.added = addId;
          }
          P.hand = sortIds(P.hand); P.drawn = null;
          this.checkHand(cur);
          h.kanCount++; h.kanSeats.push(cur); h.calls = true;
          if (this.rule === 'majsoul' || resp.type === 'ankan') this.flipKanDora();
          await this.emit('kan', { seat: cur, type: resp.type, kind: k });
          if (addId != null) {
            const res = await this.askCalls(cur, addId, { chankan: true, houtei: false });
            if (res.rons.length) return await this.win(res.rons, false, cur);
          } else if (this.rule === 'majsoul') {
            // 雀魂: 国士無双の聴牌なら、他家の暗槓にもロンできる (天鳳はできない)
            const res = await this.askCalls(cur, P.melds[P.melds.length - 1].tiles[0], { chankan: true, ankan: true, houtei: false });
            if (res.rons.length) return await this.win(res.rons, false, cur);
          }
          h.P.forEach(q => q.ippatsu = false); // 一発が消えるのはカンが成立したあと (槍槓と一発は複合する)
          this.flipKanDora();
          if (resp.type === 'ankan') h.doraCount++; else h.pendingDora++;
          needDraw = true; rinshanNext = true;
          continue;
        }
        const tile = resp.tile, k = tile >> 2;
        P.hand = sortIds(takeOut(P.hand, tile));
        if (P.riichi) P.ippatsu = false;
        const declaring = !!resp.riichi;
        if (declaring) { P.riichi = (h.draws <= this.n && !h.calls && P.river.length === 0) ? 2 : 1; P.ippatsu = true; P.riichiTurn = P.river.length; }
        P.river.push({ id: tile, tsumogiri: tile === drawn, riichi: declaring, called: false });
        this.checkHand(cur);
        P.discKinds.add(k); P.kuikae = []; P.drawn = null;
        for (let t = 0; t < this.n; t++) if (t !== cur && h.P[t].riichi) h.safeAfter[t].add(k);
        this.flipKanDora();
        h.last = { seat: cur, id: tile };
        await this.emit('discard', { seat: cur, tile, riichi: declaring, drawn });
        // この打牌にロンがなければ途中流局になるとき (四風連打・四槓流れ・四家立直) は、ポンやチーは聞かない
        const k1 = tile >> 2, seats4 = this.n === 4;
        const fourWinds = seats4 && h.draws === 4 && !h.calls && k1 >= 27 && k1 <= 30 && allFirstDiscard(h.P, k1);
        const fourKans = h.kanCount === 4 && new Set(h.kanSeats).size > 1;
        const ronOnly = fourWinds || fourKans || (declaring && seats4 && h.P.every(q => q.riichi));
        const res = await this.askCalls(cur, tile, { houtei: h.wall.length === 0, ronOnly });
        if (res.rons.length) {
          if (res.rons.length === 3 && this.rule === 'tenhou' && this.n === 4) return await this.abortive('三家和了');
          return await this.win(res.rons, false, cur);
        }
        if (declaring) {
          this.players[cur].score -= 1000; this.kyotaku++;
          await this.emit('riichi', { seat: cur });
          if (this.n === 4 && h.P.every(q => q.riichi)) return await this.abortive('四家立直');
        }
        if (fourWinds) return await this.abortive('四風連打');
        if (fourKans) return await this.abortive('四槓流れ');
        if (res.call) {
          const cl = res.call, Q = h.P[cl.seat];
          P.river[P.river.length - 1].called = true;
          h.calls = true; h.P.forEach(q => q.ippatsu = false);
          let used;
          if (cl.type === 'chi') used = cl.combo.slice();
          else used = redFirst(tilesOf(Q.hand, k)).slice(0, cl.type === 'kan' ? 3 : 2);
          let rest = Q.hand;
          for (let i = 0; i < used.length; i++) rest = takeOut(rest, used[i]);
          Q.hand = sortIds(rest);
          const type = cl.type === 'kan' ? 'minkan' : cl.type;
          Q.melds.push({ type, tiles: sortIds(used.concat(tile)), called: tile, from: cur });
          this.checkHand(cl.seat);
          Q.kuikae = cl.type === 'kan' ? [] : this.kuikaeOf(cl.type, k, used);
          const feeder = cur; // 鳴かせた人
          cur = cl.seat;
          // 包(責任払い): 大三元の3つ目・大四喜の4つ目をポン/大明槓させた人
          if (type === 'pon' || type === 'minkan') {
            const sets = x => Q.melds.filter(m => m.type !== 'chi' && x(m.tiles[0] >> 2)).length;
            if (k >= 31 && sets(kk => kk >= 31) === 3) Q.pao = { name: '大三元', seat: feeder };
            if (k >= 27 && k <= 30 && sets(kk => kk >= 27 && kk <= 30) === 4) Q.pao = { name: '大四喜', seat: feeder };
          }
          await this.emit('call', { seat: cl.seat, type, tile, from: res.call.from });
          if (cl.type === 'kan') { h.kanCount++; h.kanSeats.push(cur); h.pendingDora++; needDraw = true; rinshanNext = true; }
          else { needDraw = false; rinshanNext = false; }
          continue;
        }
        cur = (cur + 1) % this.n; needDraw = true; rinshanNext = false;
      }
    }
    // 抜いたはずの牌が手牌に残っていたら直す (ふだんは何も起きない)
    checkHand(s) {
      const n = dropGone(this.h.P[s]);
      if (n) { this.repairs = (this.repairs || 0) + n; if (this.onRepair) this.onRepair(s, n); }
    }
    // 明槓・加槓の新ドラは後めくり: 次の打牌か、続けてカン (北抜き) したときにめくる。
    // 続く加槓・北抜きへのロンとの順番は、天鳳はロンの確認が先、雀魂はめくるのが先
    flipKanDora() { const h = this.h; h.doraCount += h.pendingDora; h.pendingDora = 0; }
    kuikaeOf(type, k, used) {
      const f = [k];
      if (type === 'chi') {
        const ks = used.map(kindOf).sort((a, b) => a - b), n = k % 9;
        if (ks[0] === k + 1 && n <= 5) f.push(k + 3);
        if (ks[1] === k - 1 && n >= 3) f.push(k - 3);
      }
      return f;
    }
    turnOptions(cur, drawn, isRinshan) {
      const h = this.h, P = h.P[cur], c = counts(P.hand), f = P.melds.length;
      const o = { seat: cur, drawn, discards: [], riichi: [], ankan: [], kakan: [], kyuushu: false, kita: false, tsumo: null };
      if (drawn != null && shanten(c, f) === -1) {
        o.tsumo = scoreHand(Object.assign(this.winCtx(cur), {
          closed: P.hand, winTile: drawn, tsumo: true, menzen: undefined,
          haitei: h.wall.length === 0 && !isRinshan, rinshan: isRinshan,
          tenhou: cur === this.dealer && h.draws === 1 && !h.calls,
          chiihou: cur !== this.dealer && h.draws <= this.n && !h.calls && P.river.length === 0
        }));
      }
      if (P.riichi && drawn != null) o.discards = [drawn];
      else {
        o.discards = P.hand.filter(id => !P.kuikae.includes(id >> 2));
        if (!o.discards.length) o.discards = P.hand.slice();
      }
      const menzen = P.melds.every(m => m.type === 'ankan');
      if (!P.riichi && menzen && drawn != null && this.players[cur].score >= 1000 && h.wall.length >= this.n) {
        for (const id of P.hand) if (isTenpai(takeOut(P.hand, id), f)) o.riichi.push(id);
      }
      if (h.kanCount < 4 && h.wall.length > 0 && drawn != null) {
        for (let k = 0; k < 34; k++) if (c[k] === 4) {
          if (P.riichi) {
            if (k !== (drawn >> 2)) continue;
            const before = waitsOf(takeOut(P.hand, drawn), f).join();
            const after = waitsOf(takeOutKind(P.hand, k), f + 1).join();
            if (before !== after || !before) continue;
          }
          o.ankan.push(k);
        }
        if (!P.riichi) for (const m of P.melds) if (m.type === 'pon' && c[m.tiles[0] >> 2] >= 1) o.kakan.push(m.tiles[0] >> 2);
      }
      if (drawn != null && h.draws <= this.n && !h.calls && P.river.length === 0) {
        if (YAO.filter(k => c[k]).length >= 9) o.kyuushu = true;
      }
      // 北抜き (三麻): ツモの後だけ (ポンの直後は不可)。立直中はツモった北だけ
      if (this.n === 3 && drawn != null && c[30] > 0 && h.wall.length > 0 && h.rinshan.length > 0 && (!P.riichi || (drawn >> 2) === 30)) o.kita = true;
      return o;
    }
    validateTurn(o, r) {
      r = r || {};
      if (r.type === 'tsumo' && o.tsumo) return r;
      if (r.type === 'kyuushu' && o.kyuushu) return r;
      if (r.type === 'kita' && o.kita) return r;
      if (r.type === 'ankan' && o.ankan.includes(r.kind)) return r;
      if (r.type === 'kakan' && o.kakan.includes(r.kind)) return r;
      if (r.type === 'discard' && o.discards.includes(r.tile)) {
        return { type: 'discard', tile: r.tile, riichi: !!r.riichi && o.riichi.includes(r.tile) };
      }
      return { type: 'discard', tile: o.drawn != null && o.discards.includes(o.drawn) ? o.drawn : o.discards[o.discards.length - 1], riichi: false };
    }
    chiCombos(P, k) {
      if (k >= 27) return [];
      const n = k % 9, out = [];
      const pick = kk => P.hand.filter(id => (id >> 2) === kk).sort((a, b) => (isRed(b) ? 1 : 0) - (isRed(a) ? 1 : 0))[0];
      const pairs = [];
      if (n >= 2) pairs.push([k - 2, k - 1]);
      if (n >= 1 && n <= 7) pairs.push([k - 1, k + 1]);
      if (n <= 6) pairs.push([k + 1, k + 2]);
      for (const [a, b] of pairs) {
        const ia = pick(a), ib = pick(b);
        if (ia == null || ib == null) continue;
        const rest = P.hand.filter(id => id !== ia && id !== ib);
        const forb = this.kuikaeOf('chi', k, [ia, ib]);
        if (!rest.some(id => !forb.includes(id >> 2))) continue;
        out.push([ia, ib]);
      }
      return out;
    }
    async askCalls(from, tile, ctx) {
      const h = this.h, k = tile >> 2, list = [];
      for (let i = 1; i < this.n; i++) {
        const s = (from + i) % this.n, P = h.P[s];
        const o = { seat: s, tile, from, ron: null, pon: false, kan: false, chi: [], inWait: false, chankan: !!ctx.chankan, ankan: !!ctx.ankan, kita: !!ctx.kita };
        const w = this.waits(s);
        if (w.includes(k)) {
          o.inWait = true;
          if (!this.isFuriten(s, w)) o.ron = scoreHand(Object.assign(this.winCtx(s), { closed: P.hand.concat(tile), winTile: tile, tsumo: false, houtei: ctx.houtei, chankan: ctx.chankan }));
          // 暗槓へのロンは国士無双だけ
          if (ctx.ankan && !(o.ron && o.ron.yakuman.some(y => y.name.startsWith('国士無双')))) { o.ron = null; o.inWait = false; }
        }
        if (!ctx.chankan && !ctx.kita && !ctx.ronOnly && h.wall.length > 0 && !P.riichi) {
          const c = counts(P.hand);
          if (c[k] >= 2) {
            const rest = takeOutKind(P.hand, k);
            if (rest.length || c[k] > 2) o.pon = true;
          }
          if (c[k] === 3 && h.kanCount < 4) o.kan = true;
          if (i === 1 && this.n === 4) o.chi = this.chiCombos(P, k);
        }
        if (o.ron || o.pon || o.kan || o.chi.length) list.push(o);
        else if (o.inWait) { if (P.riichi) P.riichiFuriten = true; else P.furitenTemp = true; }
      }
      const resp = [];
      for (const o of list.filter(o => o.ron)) resp.push({ o, r: this.validateCall(o, await this.agent(o.seat, { type: 'call', opts: o })) });
      const rons = resp.filter(x => x.r.type === 'ron');
      if (!rons.length) for (const o of list.filter(o => !o.ron)) resp.push({ o, r: this.validateCall(o, await this.agent(o.seat, { type: 'call', opts: o })) });
      for (const x of resp) if (x.o.inWait && x.r.type !== 'ron') { const P = h.P[x.o.seat]; if (P.riichi) P.riichiFuriten = true; else P.furitenTemp = true; }
      if (rons.length) return { rons: rons.map(x => ({ seat: x.o.seat, tile, result: x.o.ron })) };
      const pk = resp.find(x => x.r.type === 'pon' || x.r.type === 'kan');
      if (pk) return { rons: [], call: { seat: pk.o.seat, type: pk.r.type, from } };
      const ch = resp.find(x => x.r.type === 'chi');
      if (ch) return { rons: [], call: { seat: ch.o.seat, type: 'chi', combo: ch.r.combo, from } };
      return { rons: [] };
    }
    validateCall(o, r) {
      r = r || {};
      if (r.type === 'ron' && o.ron) return r;
      if (r.type === 'pon' && o.pon) return r;
      if (r.type === 'kan' && o.kan) return r;
      if (r.type === 'chi' && o.chi.length) {
        const m = o.chi.find(cb => r.combo && cb[0] === r.combo[0] && cb[1] === r.combo[1]);
        return { type: 'chi', combo: m || o.chi[0] };
      }
      return { type: 'pass' };
    }
    async win(list, tsumo, from) {
      const h = this.h, deltas = this.seats().map(() => 0), d = this.dealer, winners = [], N = this.n;
      const honbaUnit = 100 * (N - 1); // ロンの積み棒 1 本: 四麻 300・三麻 200 (雀魂の三麻は 300 とする資料もあるが、確かな根拠がないので天鳳・RiichiEnv と同じにした)
      list.forEach((w, i) => {
        const r = w.result, isD = w.seat === d, delta = [0, 0, 0, 0], P0 = h.P[w.seat];
        const give = (s, v) => { delta[s] -= v; delta[w.seat] += v; };
        const mul = isD ? 6 : 4;
        // 包(責任払い)が掛かるか
        const pao = P0.pao && P0.pao.seat !== w.seat && r.yakuman.some(y => y.name === P0.pao.name) ? P0.pao : null;
        // ツモのとき 1 人ずつの支払いと、その合計 (三麻はツモ損なので、ロンの点数より少ない)
        const share = (base, s) => isD || s === d ? r100(base * 2) : r100(base);
        const tsumoSum = base => { let t = 0; for (let s = 0; s < N; s++) if (s !== w.seat) t += share(base, s); return t; };
        const honbaRon = i === 0 ? honbaUnit * this.honba : 0; // ダブロン・トリロンの積み棒は頭ハネ
        if (pao && this.rule === 'tenhou') {
          // 天鳳: 複合役満を含む全額が対象。ツモは包者が全額、ロンは放銃者と折半。積み棒は包者
          const total = r100(r.base * mul);
          if (tsumo) give(pao.seat, tsumoSum(r.base) + 100 * (N - 1) * this.honba);
          else if (from === pao.seat) give(from, total + honbaRon);
          else { give(from, total / 2); give(pao.seat, total / 2 + honbaRon); }
        } else if (pao) {
          // 雀魂: 包の役満の分だけが対象 (ツモは包者が全額、ロンは折半)。残りは通常どおり、積み棒は包者
          const ym = r.yakuman.find(y => y.name === pao.name), paoAmt = 8000 * ym.mult * mul, rest = r.base - 8000 * ym.mult;
          if (tsumo) {
            give(pao.seat, tsumoSum(8000 * ym.mult) + 100 * (N - 1) * this.honba);
            if (rest) for (let s = 0; s < N; s++) if (s !== w.seat) give(s, share(rest, s));
          } else if (from === pao.seat) give(from, r100(r.base * mul) + honbaRon);
          else { give(from, paoAmt / 2 + (rest ? r100(rest * mul) : 0)); give(pao.seat, paoAmt / 2 + honbaRon); }
        } else if (tsumo) {
          for (let s = 0; s < N; s++) if (s !== w.seat) give(s, share(r.base, s) + 100 * this.honba);
        } else give(from, r100(r.base * mul) + honbaRon);
        if (i === 0) delta[w.seat] += this.kyotaku * 1000;
        w.pao = pao;
        for (let s = 0; s < N; s++) deltas[s] += delta[s];
        const P = h.P[w.seat];
        winners.push({ seat: w.seat, tile: w.tile, result: r, pao: w.pao, hand: P.hand.slice(), melds: P.melds.map(m => Object.assign({}, m, { tiles: m.tiles.slice() })), riichi: P.riichi, gain: delta[w.seat], delta: delta.slice(0, N) });
      });
      const before = this.players.map(p => p.score);
      this.kyotaku = 0;
      deltas.forEach((v, s) => this.players[s].score += v);
      await this.emit('result', { kind: tsumo ? 'tsumo' : 'ron', from, winners, deltas, before, dora: this.doraInds(), ura: winners.some(w => w.riichi) ? h.uraInds.slice(0, h.doraCount) : [] });
      return { type: 'win', dealerWon: list.some(w => w.seat === d) };
    }
    async exhaustive() {
      const h = this.h, N = this.n, ten = this.seats().filter(s => isTenpai(h.P[s].hand, h.P[s].melds.length));
      const deltas = this.seats().map(() => 0), pool = N === 3 ? 2000 : 3000; // ノーテン罰符の合計
      // 流し満貫: 河が全部么九牌で、1枚も鳴かれていない (自分が鳴いていてもよい)。聴牌料の代わりに満貫ツモ分を受け取る
      const nagashi = this.seats().filter(s => h.P[s].river.length && h.P[s].river.every(r => isYao(r.id >> 2) && !r.called));
      if (nagashi.length) {
        for (const n of nagashi) for (let s = 0; s < N; s++) if (s !== n) {
          const v = n === this.dealer || s === this.dealer ? 4000 : 2000; deltas[s] -= v; deltas[n] += v;
        }
      } else if (ten.length && ten.length < N) for (let s = 0; s < N; s++) deltas[s] = ten.includes(s) ? pool / ten.length : -pool / (N - ten.length);
      const before = this.players.map(p => p.score);
      deltas.forEach((v, s) => this.players[s].score += v);
      await this.emit('result', { kind: 'draw', tenpai: ten, nagashi, deltas, before, hands: h.P.map(P => P.hand.slice()) });
      return { type: 'draw', dealerTenpai: ten.includes(this.dealer) };
    }
    async abortive(reason, seat = null) {
      const before = this.players.map(p => p.score);
      await this.emit('result', { kind: 'abort', reason, seat, deltas: this.seats().map(() => 0), before });
      return { type: 'abort' };
    }
  }

  // ---------- 解析・CPU ----------
  function analyze(hand, f, vis) {
    const c = counts(hand), res = [], seen = new Set();
    for (const id of hand) {
      const k = id >> 2; if (seen.has(k)) continue; seen.add(k);
      c[k]--;
      const sh = shanten(c, f); let uk = 0; const ukKinds = [];
      for (let t = 0; t < 34; t++) { const rem = 4 - vis[t]; if (rem <= 0) continue; c[t]++; if (shanten(c, f) < sh) { uk += rem; ukKinds.push(t); } c[t]--; }
      c[k]++;
      res.push({ k, sh, uk, ukKinds });
    }
    res.sort((a, b) => a.sh - b.sh || b.uk - a.uk);
    return res;
  }
  function danger(G, viewer, k, target) {
    const T = G.h.P[target];
    if (T.discKinds.has(k) || G.h.safeAfter[target].has(k)) return 0;
    const vis = G.visible(viewer);
    if (k >= 27) {
      const rem = 4 - vis[k];
      if (rem <= 0) return 0.5; if (rem === 1) return 1; // 4 枚見えでも国士無双には当たる (0 = 現物だけ)
      const yh = k >= 31 || k === G.seatWind(target) || k === G.roundWind();
      return rem === 2 ? (yh ? 3 : 2) : (yh ? 5 : 3.5);
    }
    const sd = sidesOf(G, viewer, k, target), n = k % 9;
    const cov = sd.reduce((x, d) => x + (d.st === 'suji' || d.st === 'nc' ? 1 : d.st === 'oc' ? 0.5 : 0), 0);
    if (n === 0 || n === 8) return 4 - 2.5 * cov;
    if (n === 1 || n === 7) return 6 - 3 * cov;
    if (n === 2 || n === 6) return 8 - 4.5 * cov;
    return cov >= 2 ? 3.5 : 11 - 4 * cov;
  }
  // 相手が k 待ちの国士無双でありうるか: 鳴き・カンがなく、ほかの么九牌がどれも 4 枚見えにはなっていない
  function kokushiLive(G, viewer, k, target) {
    if (G.h.P[target].melds.length) return false;
    const vis = G.visible(viewer);
    for (let t = 0; t < 34; t++) if (t !== k && isYao(t) && vis[t] >= 4) return false;
    return true;
  }
  // 数牌 k への両面待ちの「側」ごとの状態: suji=スジ / nc=ノーチャンス(壁) / oc=ワンチャンス / open=無スジ
  function sidesOf(G, viewer, k, target) {
    const T = G.h.P[target], vis = G.visible(viewer), n = k % 9, b = k - n, out = [];
    const side = (s, t1, t2) => {
      if (s < 0 || s > 8) return;
      const w = vis[b + t1] >= vis[b + t2] ? b + t1 : b + t2;
      out.push({ suji: b + s, wall: w, st: T.discKinds.has(b + s) ? 'suji' : vis[w] >= 4 ? 'nc' : vis[w] === 3 ? 'oc' : 'open' });
    };
    if (n >= 3) side(n - 3, n - 2, n - 1);
    if (n <= 5) side(n + 3, n + 1, n + 2);
    return out;
  }
  // danger() と同じ判定で、理由を文章にする
  function dangerReason(G, viewer, k, target) {
    const T = G.h.P[target], N = x => NAMES[x];
    if (T.discKinds.has(k)) return '現物（河にある）';
    if (G.h.safeAfter[target].has(k)) return '立直後に他家が切って通っている';
    if (k >= 27) {
      const rem = 4 - G.visible(viewer)[k];
      const yh = k >= 31 || k === G.seatWind(target) || k === G.roundWind();
      if (rem <= 0) return kokushiLive(G, viewer, k, target) ? '4枚とも見えている。国士無双にだけ当たる' : '4枚とも見えていて当たらない';
      if (rem === 1) return '残り1枚。単騎待ちでしか当たらない';
      return `まだ${rem}枚見えていない${yh ? '役牌' : '字牌'}。単騎・シャンポン待ちに当たる`;
    }
    if (G.n === 3 && k < 9) return '三麻の萬子は順子にならない。単騎・シャンポン待ちにだけ当たる';
    const sd = sidesOf(G, viewer, k, target), n = k % 9;
    const NM = { suji: 'スジ', nc: 'ノーチャンス', oc: 'ワンチャンス', open: '無スジ' };
    const why = d => d.st === 'suji' ? `${N(d.suji)}が切られている` : d.st === 'nc' ? `${N(d.wall)}が4枚見えていて壁になっている` : d.st === 'oc' ? `${N(d.wall)}が3枚見えている` : `${N(d.suji)}が切られていない`;
    let head;
    if (sd.length === 1) head = NM[sd[0].st] + (sd[0].st === 'open' && (n === 0 || n === 8) ? 'の端牌' : '');
    else {
      const [x, y] = sd.map(d => d.st);
      if (x === y) head = { suji: '両スジ', nc: 'ノーチャンス', oc: 'ワンチャンス', open: '無スジの真ん中の牌' }[x];
      else if ((x === 'suji' && y === 'open') || (y === 'suji' && x === 'open')) head = '片スジ';
      else if (x === 'open' || y === 'open') head = '片' + { suji: 'スジ', nc: '側ノーチャンス', oc: '側ワンチャンス' }[x === 'open' ? y : x];
      else head = `${NM[x]}＋${NM[y]}`;
    }
    const tail = sd.every(d => d.st === 'open') && sd.length === 2 ? `${N(sd[0].suji)}・${N(sd[1].suji)}がどちらも切られていない` : sd.map(why).join('、');
    return `${head}（${tail}）`;
  }
  function threatsOf(G, seat) { return G.seats().filter(s => s !== seat && G.h.P[s].riichi); }
  function maxDanger(G, seat, k, threats) { let m = 0; for (const t of threats) m = Math.max(m, danger(G, seat, k, t)); return m; }
  function dangerLabel(d) { return d === 0 ? '現物' : d <= 2 ? '安全' : d <= 4 ? 'やや安全' : d <= 7 ? '危険' : '超危険'; }
  function bestAfterDiscard(c, f) { let b = 9; for (let k = 0; k < 34; k++) if (c[k]) { c[k]--; b = Math.min(b, shanten(c, f)); c[k]++; } return b; }
  function isYakuhai(G, seat, k) { return k >= 31 || k === G.seatWind(seat) || k === G.roundWind(); }
  function pickId(hand, k, drawn) {
    if (drawn != null && (drawn >> 2) === k) return drawn;
    const ids = hand.filter(id => (id >> 2) === k);
    return ids.find(id => !isRed(id)) ?? ids[0];
  }
  function cpuDiscard(G, seat, strong, o) {
    const P = G.h.P[seat];
    if (P.riichi && o.drawn != null) return { type: 'discard', tile: o.drawn };
    const vis = G.visible(seat), allowed = new Set(o.discards.map(kindOf));
    const an = analyze(P.hand, P.melds.length, vis).filter(a => allowed.has(a.k));
    const c = counts(P.hand), doraK = G.doraInds().map(id => (G.n === 3 ? nextDora3 : nextDora)(id >> 2));
    const keep = k => {
      let v = 0;
      if (doraK.includes(k)) v += 2.5;
      if (k >= 27) { const yh = isYakuhai(G, seat, k); if (yh && c[k] >= 2) v += 4; else if (yh) v += 0.6; else v -= 0.6; if (c[k] === 1 && vis[k] >= 3) v -= 1; }
      else { const n = k % 9; if (n === 0 || n === 8) v -= 0.3; else if (n >= 2 && n <= 6) v += 0.3; if (P.hand.some(id => (id >> 2) === k && isRed(id))) v += 1.5; }
      return v;
    };
    const minSh = an[0].sh, threats = threatsOf(G, seat);
    let fold = false;
    if (threats.length) fold = strong ? (minSh >= 2 || (minSh === 1 && an[0].uk < 16) || (minSh === 0 && an.find(a => a.sh === 0).uk <= 2 && G.h.wall.length < 20)) : minSh >= 2;
    let k;
    if (fold) {
      const sc = an.map(a => ({ a, d: maxDanger(G, seat, a.k, threats) }));
      sc.sort((x, y) => x.d - y.d || x.a.sh - y.a.sh || y.a.uk - x.a.uk);
      k = sc[0].a.k;
    } else {
      let best = -1e9;
      for (const a of an) {
        if (a.sh > minSh) continue;
        let s = a.uk - keep(a.k) * (strong ? 3 : 2);
        if (threats.length) s -= maxDanger(G, seat, a.k, threats) * (strong ? 2.5 : 1);
        if (s > best) { best = s; k = a.k; }
      }
    }
    const tile = pickId(o.discards, k, o.drawn);
    let riichi = o.riichi.includes(tile);
    if (riichi && strong) {
      const w = waitsOf(P.hand.filter(id => id !== tile), P.melds.length);
      const rem = w.reduce((a, x) => a + Math.max(0, 4 - vis[x]), 0);
      if (rem === 0) riichi = false;
    }
    return { type: 'discard', tile, riichi };
  }
  function cpuTurn(G, seat, o, strong) {
    if (o.tsumo) return { type: 'tsumo' };
    const P = G.h.P[seat];
    if (o.kyuushu && shantenKokushi(counts(P.hand)) > 3) return { type: 'kyuushu' };
    if (o.kita) {
      // 北が対子以上で役に立つときや、国士を狙うときは抜かない。それ以外は抜く
      const c0 = counts(P.hand);
      if (!(c0[30] >= 2 && !P.riichi) && shantenKokushi(c0) > 2) return { type: 'kita' };
    }
    const threats = threatsOf(G, seat), c = counts(P.hand), f = P.melds.length;
    const cur = bestAfterDiscard(c.slice(), f);
    for (const k of o.ankan) {
      const c2 = c.slice(); c2[k] = 0;
      if (P.riichi || shanten(c2, f + 1) <= cur) return { type: 'ankan', kind: k };
    }
    if (!threats.length) for (const k of o.kakan) {
      const c2 = c.slice(); c2[k]--;
      if (shanten(c2, f) <= cur) return { type: 'kakan', kind: k };
    }
    return cpuDiscard(G, seat, strong, o);
  }
  // 鳴いた後の役の見込みを、ルール通りに判定して理由つきで返す
  function callEval(G, seat, o) {
    const P = G.h.P[seat], k = o.tile >> 2, c = counts(P.hand), f = P.melds.length;
    const cur = shanten(c, f);
    const out = { cur, pon: null, chi: [] };
    const N = t => NAMES[t];
    const judge = (c2, newMeld, isPon) => {
      const notes = []; let yaku = null;
      const meldK = P.melds.flatMap(m => m.tiles.map(kindOf));
      // 役牌
      if (isPon && isYakuhai(G, seat, newMeld[0])) { yaku = 'yakuhai'; notes.push(`役牌確定: ${N(newMeld[0])}のポン`); }
      const oldY = P.melds.find(m => m.type !== 'chi' && isYakuhai(G, seat, m.tiles[0] >> 2));
      if (!yaku && oldY) { yaku = 'yakuhai'; notes.push(`役牌確定: ${N(oldY.tiles[0] >> 2)}を既に副露済み`); }
      const yp = []; for (let t = 27; t < 34; t++) if (c2[t] >= 2 && isYakuhai(G, seat, t)) yp.push(t);
      if (!yaku && yp.length) { yaku = 'yakuhai-pair'; notes.push(`役牌対子あり(${yp.map(N).join('・')}): 重なれば役になるが未確定`); }
      // 断幺九 (喰いタンあり)
      const yaoMeld = [...new Set(newMeld.concat(meldK).filter(isYao))];
      let yaoHand = 0; for (let t = 0; t < 34; t++) if (isYao(t)) yaoHand += c2[t];
      if (yaoMeld.length) notes.push(`タンヤオ不可: 副露に么九牌(${yaoMeld.map(N).join('・')})を含む`);
      else if (yaoHand > 1) notes.push(`タンヤオは手牌の么九牌${yaoHand}枚を全部切れば可能(遠い)`);
      else { notes.push('タンヤオ可能'); if (!yaku) yaku = 'tanyao'; }
      // 混一色 / 清一色
      const tot = c2.slice(); meldK.forEach(t => tot[t]++); newMeld.forEach(t => tot[t]++);
      for (const s of [0, 9, 18]) {
        let other = 0; for (let t = 0; t < 27; t++) if (t < s || t >= s + 9) other += tot[t];
        const otherMeld = meldK.concat(newMeld).some(t => t < 27 && (t < s || t >= s + 9));
        if (!otherMeld && other <= 2) { notes.push(`${'萬筒索'[s / 9]}子の混一色/清一色の可能性(他色${other}枚)`); if (!yaku && other <= 1) yaku = 'honitsu'; }
      }
      if (!yaku) notes.push('役が確定しない: 鳴くと立直できないので、このままだと和了れない可能性が高い');
      return { yaku, notes };
    };
    if (o.pon) { const c2 = c.slice(); c2[k] -= 2; out.pon = Object.assign({ sh: bestAfterDiscard(c2, f + 1) }, judge(c2, [k, k, k], true)); }
    for (const cb of o.chi) {
      const c2 = c.slice(); cb.forEach(id => c2[id >> 2]--);
      const meld = [k].concat(cb.map(kindOf)).sort((a, b) => a - b);
      out.chi.push(Object.assign({ combo: cb, meld, sh: bestAfterDiscard(c2, f + 1) }, judge(c2, meld, false)));
    }
    return out;
  }
  function cpuCall(G, seat, o, strong) {
    if (o.ron) return { type: 'ron' };
    const threats = threatsOf(G, seat);
    const e = callEval(G, seat, o);
    if (threats.length && (!strong || e.cur >= 1)) return { type: 'pass' };
    if (e.pon && e.pon.yaku === 'yakuhai' && e.pon.sh <= e.cur) return { type: 'pon' };
    if (strong) {
      if (e.pon && e.pon.yaku && e.pon.sh < e.cur) return { type: 'pon' };
      for (const ch of e.chi) if (ch.yaku && ch.sh < e.cur) return { type: 'chi', combo: ch.combo };
    } else {
      for (const ch of e.chi) if (ch.yaku === 'yakuhai' && ch.sh < e.cur) return { type: 'chi', combo: ch.combo };
    }
    return { type: 'pass' };
  }
  function cpuDecide(G, seat, req, strong) {
    return req.type === 'turn' ? cpuTurn(G, seat, req.opts, strong) : cpuCall(G, seat, req.opts, strong);
  }
  // 聴牌時の待ちと打点見込み
  function waitValues(G, seat, hand13, riichiFlag) {
    const P = G.h.P[seat], f = P.melds.length, vis = G.visible(seat);
    const w = waitsOf(hand13, f), out = [];
    for (const k of w) {
      const win = k * 4 + 3;
      const base = Object.assign(G.winCtx(seat), { closed: hand13.concat(win), winTile: win, riichi: riichiFlag ? 1 : 0, ippatsu: false, uraInd: [] });
      const ron = scoreHand(Object.assign({}, base, { tsumo: false }));
      const tsu = scoreHand(Object.assign({}, base, { tsumo: true }));
      const isD = seat === G.dealer;
      out.push({ k, rem: Math.max(0, 4 - vis[k]), ron: ron ? payOf(ron.base, isD, false).ron : 0, ronInfo: ron, tsumo: tsu ? (isD ? payOf(tsu.base, true, true).all * 3 : (() => { const p = payOf(tsu.base, false, true); return p.dealer + p.child * 2; })()) : 0 });
    }
    return out;
  }

  return { NAMES, kindOf, isRed, isYao, isTerm, nextDora, nextDora3, tileName, kindName, parseKind, counts, sortIds, shanten, waitsOf, scoreHand, payOf, Game, analyze, danger, maxDanger, threatsOf, dangerLabel, dangerReason, cpuDecide, callEval, waitValues, pickId, isYakuhai };
})();
if (typeof module !== 'undefined') module.exports = MJ;


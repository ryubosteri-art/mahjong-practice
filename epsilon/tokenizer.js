// Epsilon-Prism の入力づくり (盤面の状態 → ニューラルネットに渡す数字の列) を JavaScript に移したもの。
// 元: EpsilonJAX epsilonjax/{state,shape,scoring,features,actions,relations,tokenizer}.py (nanomena, GPL-3.0-only)。
// さらに元は KoutaChan/Epsilon (GPL-3.0)。手の形の表 hand-shape-v4.bin は ShantenNumber (LGPL-3.0) と Nyanten (MIT) 由来。
// 今は四人麻雀 (v760) のみ。
// SPDX-License-Identifier: GPL-3.0-only
(function (root) {
  'use strict';
  // ROUND の列
  const KIND = 0, OBSERVER = 1, DEALER = 2, KYOKU = 3, HONBA = 4, KYOTAKU = 5, WALL = 6, TEMPORARY = 7,
    LAST = 8, LAST_SEAT = 9, LAST_TILE = 10, LAST_RED = 11, RINSHAN = 12, KAN_KIND = 13, DEFERRED = 14;
  const ACTION_ROLES = [0, 2, 2, 2, 3, 3, 1, 4, 5, 7, 6];
  const FIVES = [4, 13, 22];
  const ORPHANS = Array.from({ length: 34 }, (_, t) => t >= 27 || t % 9 === 0 || t % 9 === 8);
  const POW5 = [1, 5, 25, 125, 625, 3125, 15625, 78125, 390625];
  const fdiv = (a, b) => Math.floor(a / b);
  const mod = (a, b) => ((a % b) + b) % b;

  // bfloat16 に丸めてから float32 に戻す (最近接偶数)
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  function bf16(x) { f32[0] = x; const u = u32[0]; u32[0] = ((u + 0x7fff + ((u >>> 16) & 1)) & 0xffff0000) >>> 0; return f32[0]; }

  // ---- 手の形の表 (hand-shape-v4.bin、ビッグエンディアン) ----
  let TABLES = null;
  function loadTables(buf) {
    const dv = new DataView(buf instanceof ArrayBuffer ? buf : buf.buffer, buf.byteOffset || 0, buf.byteLength);
    if (dv.getInt32(0) !== 0x4D4A4C54 || dv.getInt32(4) !== 4 || dv.getInt32(8) !== 16) throw new Error('hand-shape table');
    const out = []; let off = 12;
    const W = [4, 1, 1, 1, 1, 1, 2, 2, 4, 4, 4, 4, 8, 8, 8, 8];
    for (let sec = 1; sec <= 16; sec++) {
      const tag = dv.getInt32(off), width = dv.getInt32(off + 4), n = dv.getInt32(off + 8); off += 12;
      if (tag !== sec || width !== W[sec - 1]) throw new Error('hand-shape section ' + sec);
      let a;
      if (width === 1) a = new Uint8Array(dv.buffer.slice(dv.byteOffset + off, dv.byteOffset + off + n));
      else if (width === 2) { a = new Uint16Array(n); for (let i = 0; i < n; i++) a[i] = dv.getUint16(off + 2 * i); }
      else if (width === 4) { a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = dv.getUint32(off + 4 * i); }
      else { a = new Float64Array(n); for (let i = 0; i < n; i++) a[i] = dv.getUint32(off + 8 * i) * 4294967296 + dv.getUint32(off + 8 * i + 4); }
      out.push(a); off += width * n;
    }
    // 和了形のパターン: 19 個の数字に分けておく
    const fld = (v, s, m) => Math.floor(v / 2 ** s) % (m + 1);
    const pats = [[out[10], out[12], out[14]], [out[11], out[13], out[15]]].map(([p, w, f]) => {
      const n = p.length, r = new Int32Array(n * 19);
      for (let i = 0; i < n; i++) {
        const o = i * 19;
        r[o] = ((p[i] >>> 20) & 15) - 1;
        [[0, 127], [7, 511], [16, 7], [19, 7], [22, 7], [25, 3], [27, 1], [28, 1], [29, 63]].forEach(([s, m], k) => { r[o + 1 + k] = fld(f[i], s, m); });
        for (let k = 0; k < 9; k++) r[o + 10 + k] = fld(w[i], 5 * k, 31);
      }
      return r;
    });
    TABLES = { dims: out[0], sk: out[1], hk: out[2], m2: out[3], m3: out[4], dist: out[5], s6: out[6], s7: out[7], r8: out[8], r9: out[9], ps: pats[0], ph: pats[1] };
    return TABLES;
  }

  // [最小, 通常, 七対子, 国士] の向聴
  function distance(c, mc) {
    const T = TABLES, d0 = T.dims[0], d1 = T.dims[1];
    const key = s => { let v = 0; for (let i = 0; i < 9; i++) v += c[s * 9 + i] * POW5[i]; return T.sk[Math.min(v, T.sk.length - 1)]; };
    let hv = 0; for (let i = 0; i < 7; i++) hv += c[27 + i] * POW5[i];
    const h = T.hk[Math.min(hv, T.hk.length - 1)];
    const two = T.m2[key(0) * d0 + key(1)], three = T.m3[two * d0 + key(2)];
    const standard = T.dist[(three * d1 + h) * 5 + 4 - mc] - 1;
    let p2 = 0, p1 = 0, ok = 0, op = false;
    for (let t = 0; t < 34; t++) { if (c[t] >= 2) p2++; if (c[t] > 0) p1++; if (ORPHANS[t]) { if (c[t] > 0) ok++; if (c[t] >= 2) op = true; } }
    const pairs = 6 - p2 + Math.max(0, 7 - p1), kokushi = 13 - ok - (op ? 1 : 0);
    const minimum = mc === 0 ? Math.min(standard, pairs, kokushi) : standard;
    return [minimum, standard, pairs, kokushi];
  }
  function hitChances(k, n) {
    const num = [k, k * (2 * n - k - 1), k * (3 * n * n - 3 * n * k + k * k - 6 * n + 3 * k + 2)];
    const den = [n, n * (n - 1), n * (n - 1) * (n - 2)];
    return num.map((x, i) => n > 0 ? Math.fround((i + 1) > n ? (k > 0 ? 1 : 0) : x / Math.max(den[i], 1)) : 0);
  }
  function analyze(c, mc, fixed, unseen) {
    const d = distance(c, mc), sum = c.reduce((a, b) => a + b, 0);
    const improving = new Array(34).fill(false), waits = new Array(34).fill(false);
    const a = c.slice();
    for (let t = 0; t < 34; t++) {
      if (c[t] < 4) { a[t]++; const nm = distance(a, mc)[0]; a[t]--; improving[t] = nm < d[0] && c[t] + fixed[t] < 4 && sum + mc * 3 !== 14; }
      waits[t] = improving[t] && d[0] === 0 && sum + mc * 3 === 13;
    }
    let live = 0, total = 0; for (let t = 0; t < 34; t++) { if (improving[t]) live += unseen[t]; total += unseen[t]; }
    return { d, improving, waits, live, hits: hitChances(live, total) };
  }

  // ---- 副露の牌の数 ----
  // m: [kind, base, called, source, aka] (kind chi=0 pon=1 daiminkan=2 ankan=3 kakan=4、なし=-1)
  function meldCount(m) {
    const r = new Array(34).fill(0); const k = m[0], b = m[1];
    if (k < 0) return r;
    if (k === 0) { for (let t = b; t <= b + 2; t++) if (t >= 0 && t < 34) r[t] = 1; }
    else if (b >= 0 && b < 34) r[b] = k >= 2 ? 4 : 3;
    return r;
  }
  function meldsCount(ms) { const r = new Array(34).fill(0); for (const m of ms) meldCount(m).forEach((v, t) => { r[t] += v; }); return r; }

  function normalBase(han, fu) {
    return han >= 13 ? 8000 : han >= 11 ? 6000 : han >= 8 ? 4000 : han >= 6 ? 3000 : han >= 5 ? 2000 : Math.min(2000, fu * 2 ** (han + 2));
  }

  // 和了形の点数: 戻り値 S[stance][method][red] = [base, han, fu, yakuman]
  // stance: 0=ダマ 1=立直(riichi の値) / method: 0=ロン 1=ツモ / red: 赤の和了牌なら 1 翻足す
  function scoreCompleted(c, melds, tile, dora, ownedRed, seatWind, roundWind, riichi, o = {}) {
    const T = o.T || TABLES, ippatsu = !!o.ippatsu, source = o.source || 0, firstDraw = !!o.firstDraw, nuki = o.nuki || 0;
    const codes = [0, 1, 2].map(s => { let v = 0; for (let i = 0; i < 9; i++) v += c[s * 9 + i] * POW5[i]; return v; });
    let honor = 0; for (let i = 0; i < 7; i++) honor += c[27 + i] * POW5[i];
    const states = [T.s6[codes[0]], T.s6[codes[1]], T.s6[codes[2]], T.s7[honor]];
    const ranges = [T.r8[states[0]], T.r8[states[1]], T.r8[states[2]], T.r9[states[3]]];
    const numbers = ranges.map(r => r & 31), starts = ranges.map(r => (r & 0x7fffffff) >>> 5);
    const pairFlags = ranges.reduce((a, r) => a + (r >>> 31), 0);
    const fixed = melds.map(meldCount), full = c.slice(); for (const f of fixed) f.forEach((v, t) => { full[t] += v; });
    const mk = melds.map(m => m[0]), mb = melds.map(m => m[1]), active = mk.map(k => k >= 0);
    const closed = mk.every(k => k < 0 || k === 3), anyActive = active.some(Boolean);
    let kans = 0, fixedFu = 0, fixedSeq = 0, fixedChi = 0, fixedAnkan = 0, outsideFixed = true, terminalFixed = true;
    const fixedTrips = new Array(34).fill(false);
    for (let i = 0; i < melds.length; i++) {
      const k = mk[i], b = mb[i];
      if (k >= 2 && active[i]) kans++;
      if (active[i]) fixedFu += (k === 1 ? 2 : k === 3 ? 16 : k >= 2 ? 8 : 0) * (ORPHANS[Math.max(b, 0)] ? 2 : 1);
      if (k === 0) { fixedSeq += 2 ** (fdiv(b, 9) * 7 + mod(b, 9)); fixedChi++; }
      if (k > 0 && active[i] && b >= 0) fixedTrips[b] = true;
      if (k === 3) fixedAnkan++;
      if (active[i]) {
        const chiEnd = mod(b, 9) === 0 || mod(b, 9) === 6;
        if (!(k === 0 ? chiEnd : ORPHANS[Math.max(b, 0)])) outsideFixed = false;
        if (!(k === 0 ? chiEnd : (b < 27 && (mod(b, 9) === 0 || mod(b, 9) === 8)))) terminalFixed = false;
      }
    }
    const csum = c.reduce((a, b) => a + b, 0);
    let ge2 = 0; for (let t = 0; t < 34; t++) if (c[t] >= 2) ge2++;
    const seven = ge2 === 7 && !anyActive && csum === 14;
    const orphans = c.every((v, t) => (v > 0) === ORPHANS[t]) && csum === 14 && !anyActive;
    // 候補 (64 通りの分解 + 特殊形 1)
    const cands = [];
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) for (let d = 0; d < 4; d++) {
      const combo = [a, b, d, 0];
      const valid = combo.every((x, s) => x < numbers[s]) && pairFlags === 1;
      const parts = [0, 1, 2].map(s => { const i = Math.min(starts[s] + combo[s], T.ps.length / 19 - 1); return T.ps.subarray(i * 19, i * 19 + 19); });
      { const i = Math.min(starts[3], T.ph.length / 19 - 1); parts.push(T.ph.subarray(i * 19, i * 19 + 19)); }
      let pair = -1; parts.forEach((p, s) => { if (p[0] >= 0) pair = Math.max(pair, p[0] + [0, 9, 18, 27][s]); });
      let seq = parts[0][1] | (parts[1][1] << 7) | (parts[2][1] << 14);
      const trips = new Array(34); for (let t = 0; t < 34; t++) trips[t] = ((parts[Math.min(fdiv(t, 9), 3)][2] >> (t % 9)) & 1) !== 0 || fixedTrips[t];
      let seqCount = 0, anko = 0, peikou = 0, ankoFu = 0, outside = true, terminal = true;
      for (const p of parts) { seqCount += p[4]; anko += p[5]; peikou += p[6]; ankoFu += p[9]; if (!p[7]) outside = false; if (!p[8]) terminal = false; }
      const waits = parts[Math.min(fdiv(tile, 9), 3)][10 + tile % 9];
      seq = seq | fixedSeq; // fixedSeq は 2^k の和 (Python と同じく和をとる)
      cands.push({ valid, pair, seq, trips, seqCount: seqCount + fixedChi, anko: anko + fixedAnkan, peikou, ankoFu,
        outside: outside && outsideFixed, terminal: terminal && terminalFixed, waits, special: false });
    }
    cands.push({ valid: seven || orphans, pair: -1, seq: 0, trips: new Array(34).fill(false), seqCount: 0, anko: 0, peikou: 0, ankoFu: 0, outside: false, terminal: false, waits: 1, special: true });
    let suitsN = 0; for (let s = 0; s < 3; s++) { let any = false; for (let i = 0; i < 9; i++) if (full[s * 9 + i] > 0) any = true; if (any) suitsN++; }
    let honors = false; for (let t = 27; t < 34; t++) if (full[t] > 0) honors = true;
    const tanyao = full.every((v, t) => v === 0 || !ORPHANS[t]), honroutou = full.every((v, t) => v === 0 || ORPHANS[t]);
    const GREEN = new Set([19, 20, 21, 23, 25, 32]), CH = [3, 1, 1, 1, 1, 1, 1, 1, 3];
    const fsum = full.reduce((a, b) => a + b, 0);
    const chuuren = closed && suitsN === 1 && !honors && [0, 1, 2].some(s => CH.every((v, i) => full[s * 9 + i] >= v)) && fsum === 14;
    let winds = 0; for (let t = 27; t < 31; t++) if (full[t] >= 3) winds++;
    const structural = (orphans ? 1 : 0) + (chuuren ? 1 : 0) + (full.slice(31).every(v => v >= 3) ? 1 : 0) + (suitsN === 0 ? 1 : 0) +
      (full.every((v, t) => v === 0 || GREEN.has(t)) ? 1 : 0) + (honroutou && !honors ? 1 : 0) + (winds === 4 ? 1 : 0) +
      (winds === 3 && full.slice(27, 31).some(v => v === 2) ? 1 : 0) + (kans === 4 ? 1 : 0);
    const handHan = (tanyao ? 1 : 0) + 2 * (honroutou ? 1 : 0) + (suitsN === 1 ? (honors ? (closed ? 3 : 2) : (closed ? 6 : 5)) : 0) + 2 * (kans === 3 ? 1 : 0);
    let visibleDora = nuki * (1 + dora[30]); for (let t = 0; t < 34; t++) visibleDora += full[t] * dora[t]; for (const r of ownedRed) visibleDora += r ? 1 : 0;
    // 最良の候補を (stance, method, red) ごとに選ぶ
    const best = [[[null, null], [null, null]], [[null, null], [null, null]]];
    for (let ci = 0; ci < cands.length; ci++) {
      const C = cands[ci];
      const pairFu = 2 * ((C.pair === seatWind ? 1 : 0) + (C.pair === roundWind ? 1 : 0) + (C.pair >= 31 ? 1 : 0));
      const pairTerminal = C.pair >= 0 && C.pair < 27 && (C.pair % 9 === 0 || C.pair % 9 === 8), pairOutside = pairTerminal || C.pair >= 27;
      let yakuhai = 0; for (let t = 31; t < 34; t++) yakuhai += C.trips[t] ? 1 : 0;
      const dragonTrips = yakuhai;
      yakuhai += (C.trips[seatWind] ? 1 : 0) + (C.trips[roundWind] ? 1 : 0);
      const sanshoku = (C.seq & (C.seq >> 7) & (C.seq >> 14) & 127) !== 0;
      let doukou = false; for (let i = 0; i < 9; i++) if (C.trips[i] && C.trips[9 + i] && C.trips[18 + i]) doukou = true;
      const ittsu = [0, 1, 2].some(s => { const bits = 0b1001001 << (s * 7); return (C.seq & bits) === bits; });
      const chanta = C.seqCount > 0 && C.outside && pairOutside, junchan = chanta && C.terminal && pairTerminal;
      let patternHan = yakuhai + (closed ? (C.peikou >= 2 ? 3 : C.peikou === 1 ? 1 : 0) : 0) + (sanshoku ? (closed ? 2 : 1) : 0) + 2 * (doukou ? 1 : 0) + (ittsu ? (closed ? 2 : 1) : 0);
      patternHan += 2 * (C.seqCount === 0 ? 1 : 0) + 2 * (C.pair >= 31 && dragonTrips === 2 ? 1 : 0);
      patternHan += junchan ? (closed ? 3 : 2) : chanta ? (closed ? 2 : 1) : 0;
      if (C.special) patternHan = 2 * (seven ? 1 : 0);
      for (let p = 0; p < 5; p++) {
        const legal = C.valid && ((C.waits >> p) & 1) !== 0;
        for (let st = 0; st < 2; st++) for (let m = 0; m < 2; m++) {
          const tsumo = m === 1, declared = st === 0 ? 0 : riichi;
          const opens = !tsumo && p === 1;
          const pinfu = closed && C.anko === 0 && pairFu === 0 && p === 2 && !C.special;
          const ctxYakuman = tsumo && firstDraw && source !== 1;
          const suuankou = closed && C.seqCount === 0 && C.anko === 4 && !opens && !C.special;
          const yakuman = structural + (ctxYakuman ? 1 : 0) + (suuankou ? 1 : 0);
          let contextHan = closed ? ((declared === 2 ? 2 : declared === 1 ? 1 : 0) + (declared !== 0 && ippatsu ? 1 : 0) + (tsumo ? 1 : 0)) : 0;
          contextHan += (tsumo && source === 1 ? 1 : 0) + (!tsumo && source === 2 ? 1 : 0) + (source === 3 ? 1 : 0);
          const sanankou = (C.anko - (opens ? 1 : 0)) >= 3 && !C.special;
          const yakuHan = handHan + contextHan + patternHan + (pinfu ? 1 : 0) + 2 * (sanankou ? 1 : 0);
          let rawFu = 20 + pairFu + C.ankoFu + fixedFu + ((p === 0 || p >= 3) ? 2 : 0);
          rawFu += tsumo ? 2 : closed ? 10 : 0;
          rawFu -= opens ? (ORPHANS[tile] ? 4 : 2) : 0;
          let fu = Math.max(30, fdiv(rawFu + 9, 10) * 10);
          if (pinfu) fu = tsumo ? 20 : 30;
          if (C.special) fu = 25;
          const available = legal && (yakuHan > 0 || yakuman > 0);
          for (let red = 0; red < 2; red++) {
            let han = yakuHan + visibleDora + red, f = fu;
            if (yakuman > 0) { han = 0; f = 0; }
            const base = yakuman > 0 ? 8000 * yakuman : normalBase(han, f);
            const key = available ? (yakuman > 0 ? 1e8 : 0) + base * 1024 + han * 128 + f : -1;
            const cur = best[st][m][red];
            if (!cur || key > cur.key) best[st][m][red] = { key, v: [available ? base : 0, han, f, yakuman] };
          }
        }
      }
    }
    return best.map(a => a.map(b => b.map(x => x.key >= 0 ? x.v : [0, 0, 0, 0])));
  }

  function doraFrom(t) { return t < 27 ? fdiv(t, 9) * 9 + mod(t + 1, 9) : t < 31 ? 27 + mod(t - 26, 4) : 31 + mod(t - 30, 3); }

  // ---- 公開情報の履歴 ----
  function history(s) {
    const E = s.events.length, ev = [];
    for (let p = 0; p < E; p++) ev.push(s.events[(s.event_head + p) % E]);
    const n = E, valid = ev.map((_, p) => p < s.event_count);
    const col = k => ev.map(e => e[k]);
    const kind = col(0), author = col(1), tile = col(2), red = col(3), riichi = col(5), called = col(6), calledTile = col(7), source = col(8), aka = col(9);
    const discard = valid.map((v, p) => v && kind[p] === 0), meld = valid.map((v, p) => v && kind[p] >= 1 && kind[p] <= 5), indicator = valid.map((v, p) => v && kind[p] === 6);
    const discards = [0, 0, 0, 0], lastDiscard = [-1, -1, -1, -1], declaration = [-1, -1, -1, -1];
    for (let p = 0; p < n; p++) if (discard[p]) { const a = author[p]; discards[a]++; lastDiscard[a] = p; if (riichi[p] !== 0 && declaration[a] < 0) declaration[a] = p; }
    const discardIndex = new Array(n); const seen = {};
    for (let p = 0; p < n; p++) { let c = 0; for (let q = 0; q <= p; q++) if (author[q] === author[p] && discard[q]) c++; discardIndex[p] = c - 1; }
    const river = [0, 1, 2, 3].map(() => new Array(34).fill(false)), afterR = river.map(r => r.slice()), cycle = river.map(r => r.slice());
    for (let p = 0; p < n; p++) if (discard[p]) for (let s2 = 0; s2 < 4; s2++) {
      if (author[p] === s2) river[s2][tile[p]] = true;
      else { if (declaration[s2] >= 0 && p > declaration[s2]) afterR[s2][tile[p]] = true; if (p > lastDiscard[s2]) cycle[s2][tile[p]] = true; }
    }
    const safety = river.map((r, s2) => r.map((v, t) => v ? 1 : afterR[s2][t] ? 2 : cycle[s2][t] ? 3 : 0));
    const kanPos = []; for (let p = 0; p < n && kanPos.length < 4; p++) if (meld[p] && kind[p] >= 3) kanPos.push(p); while (kanPos.length < 4) kanPos.push(0);
    const link = new Array(n).fill(-1); let indCount = 0;
    for (let p = 0; p < n; p++) {
      if (indicator[p]) indCount++;
      let prevPon = -1, prevEv = -1;
      for (let q = 0; q < p; q++) { if (valid[q] && kind[q] === 2 && author[q] === author[p] && tile[q] === tile[p]) prevPon = q; if (valid[q] && kind[q] !== 6) prevEv = q; }
      link[p] = kind[p] === 5 ? prevPon : (kind[p] >= 1 && kind[p] <= 3 ? prevEv : -1);
      if (indicator[p]) link[p] = kanPos[Math.min(Math.max(indCount - 1, 0), 3)];
    }
    const visible = new Array(34).fill(0), dora = new Array(34).fill(0);
    for (let p = 0; p < n; p++) {
      if (discard[p] && called[p] < 0) visible[tile[p]]++;
      if (indicator[p]) { visible[tile[p]]++; dora[doraFrom(tile[p])]++; }
      if (meld[p]) { if (kind[p] === 5) visible[tile[p]]++; else meldCount([kind[p] - 1, tile[p]]).forEach((v, t) => { visible[t] += v; }); }
    }
    const initial = s.initial_indicator[0];
    visible[initial]++; dora[doraFrom(initial)]++;
    const unseen = visible.map((v, t) => 4 - v - s.hand[t]);
    const seenRed = [0, 1, 2].map(i => {
      let r = !!s.hand_red[i];
      for (let p = 0; p < n; p++) {
        if ((discard[p] || indicator[p]) && red[p] !== 0 && tile[p] === FIVES[i]) r = true;
        if (meld[p] && aka[p] !== 0 && fdiv(tile[p], 9) === i) r = true;
      }
      if (initial === FIVES[i] && s.initial_indicator[1] !== 0) r = true;
      return r;
    });
    const unseenRed = new Array(34).fill(false); FIVES.forEach((f, i) => { unseenRed[f] = !seenRed[i]; });
    // 色の入れ替え (萬筒索を並べ直して正規化)
    const firstMeld = [999, 999, 999], firstEvent = [999, 999, 999];
    for (let p = 0; p < n; p++) { const su = fdiv(tile[p], 9); if (su >= 0 && su < 3) { if (meld[p] && p < firstMeld[su]) firstMeld[su] = p; if ((discard[p] || meld[p]) && p < firstEvent[su]) firstEvent[su] = p; } }
    const inds = [[s.initial_indicator[0], s.initial_indicator[1], true]].concat(ev.map((e, p) => [tile[p], red[p], indicator[p]]));
    const indKey = [0, 0, 0], indRed = [false, false, false]; let pos = -1;
    for (const [t, r, v] of inds) {
      if (v) pos++;
      const su = fdiv(t, 9);
      if (v && su >= 0 && su < 3) { indKey[su] += (16 + mod(t, 9)) * 2 ** (5 * (4 - pos) + 1); if (r !== 0) indRed[su] = true; }
    }
    const key = [0, 1, 2].map(su => {
      const h = s.hand.slice(su * 9, su * 9 + 9);
      return [-h.reduce((a, b) => a + b, 0), ...h.map(x => -x), -(s.hand_red[su] ? 1 : 0), firstMeld[su], -(indKey[su] + (indRed[su] ? 1 : 0)), firstEvent[su], su];
    });
    const order = [0, 1, 2].sort((a, b) => { for (let i = 0; i < key[a].length; i++) if (key[a][i] !== key[b][i]) return key[a][i] - key[b][i]; return 0; });
    const canonical = [0, 0, 0]; order.forEach((su, r) => { canonical[su] = r; });
    const tileMap = []; for (let t = 0; t < 34; t++) tileMap.push(t < 27 ? canonical[fdiv(t, 9)] * 9 + t % 9 : t);
    const physical = new Array(34); tileMap.forEach((v, t) => { physical[v] = t; });
    return { events: ev, valid, discard, meld, indicator, discards, lastDiscard, declaration, discardIndex, river, safety, link, visible, dora, unseen, unseenRed,
      canonical, tileMap, physical, kans: meld.filter((m, p) => m && kind[p] >= 3).length, firstCycle: discards.some(d => d === 0), callMade: meld.some(Boolean) };
  }
  const canonTile = (h, t) => t < 0 ? t : h.tileMap[Math.max(t, 0)];

  // ---- 順位・精算 ----
  function ranks(scores, observer) {
    const abs = [0, 1, 2, 3].map(i => (observer + i) % 4);
    return [0, 1, 2, 3].map(i => { let r = 0; for (let j = 0; j < 4; j++) if (scores[j] > scores[i] || (scores[j] === scores[i] && abs[j] < abs[i])) r++; return r; });
  }
  function finished(scores, r) {
    const rank = ranks(scores, r[OBSERVER]), dealer = r[DEALER];
    const endLate = dealer !== 0 ? Math.max(...scores) >= 30000 : (scores[dealer] >= 30000 && rank[dealer] === 0);
    return scores.some(x => x < 0) || r[KYOKU] >= 11 || (r[KYOKU] >= 7 && endLate);
  }
  const ceil100 = x => fdiv(x + 99, 100) * 100;
  function settle(base, winner, from, dealer, honba, kyotaku = 0) {
    const dw = winner === dealer;
    const paidRon = ceil100(base * (dw ? 6 : 4)) + honba * 300;
    if (from === winner) {
      const pay = [0, 1, 2, 3].map(s => s === winner ? 0 : ceil100(base * (dw ? 2 : s === dealer ? 2 : 1)) + honba * 100);
      const tot = pay.reduce((a, b) => a + b, 0);
      return pay.map((p, s) => s === winner ? tot + kyotaku * 1000 : -p);
    }
    return [0, 1, 2, 3].map(s => s === winner ? paidRon + kyotaku * 1000 : s === from ? -paidRon : 0);
  }
  function ladder(s) {
    const r = s.round, sc = s.scores, abs = [0, 1, 2, 3].map(i => (r[OBSERVER] + i) % 4);
    const bases = [240, 320, 480, 640, 960, 1280, 1920, 2000, 3000, 4000, 6000, 8000];
    const out = [[0, 0, 0, 0, 0]];
    for (let seat = 1; seat < 4; seat++) {
      const row = [];
      for (let cs = 0; cs < 5; cs++) {
        const w = cs < 3 ? 0 : seat, l = cs < 3 ? seat : 0, dw = w === r[DEALER], ts = cs === 2 || cs === 4;
        const above = (a, b) => a > b || (a === b && abs[w] < abs[l]);
        let grade = 14;
        for (let i = 0; i < 12; i++) {
          const b = bases[i];
          const ron = ceil100(b * (dw ? 6 : 4)) + r[HONBA] * 300;
          const tg = (dw ? 3 * ceil100(2 * b) : ceil100(2 * b) + 2 * ceil100(b)) + r[HONBA] * 300;
          const tl = ceil100(b * (dw || l === r[DEALER] ? 2 : 1)) + r[HONBA] * 100;
          const win = (ts ? tg : ron) + r[KYOTAKU] * 1000, lose = cs === 1 ? 0 : ts ? tl : ron;
          if (above(sc[w] + win, sc[l] - lose)) { grade = i + 2; break; }
        }
        if (above(sc[w], sc[l])) grade = 1;
        row.push(grade);
      }
      out.push(row);
    }
    return out;
  }

  function seatFacts(s, h) {
    const rows = [];
    const rk = ranks(s.scores, s.round[OBSERVER]);
    for (let seat = 0; seat < 4; seat++) {
      const ms = s.melds[seat], active = ms.filter(m => m[0] >= 0), count = active.length;
      const closed = ms.every(m => m[0] < 0 || m[0] === 3);
      const sw = 27 + mod(seat - s.round[DEALER], 4), rw = 27 + fdiv(s.round[KYOKU], 4);
      let yakuhai = 0; for (const m of ms) if (m[0] > 0) yakuhai += m[1] >= 31 ? 1 : (m[1] === sw ? 1 : 0) + (m[1] === rw ? 1 : 0);
      const suits = [0, 1, 2].map(su => ms.some(m => m[0] >= 0 && fdiv(m[1], 9) === su));
      const ns = suits.filter(Boolean).length;
      let openSuit = 0;
      if (count > 0) openSuit = ns > 1 ? 0 : ns === 0 ? 4 : suits.reduce((a, v, su) => a + (v ? h.canonical[su] + 1 : 0), 0);
      const fixed = meldsCount(ms);
      const tanyao = count > 0 && !fixed.some((v, t) => v > 0 && ORPHANS[t]);
      const triplets = count > 0 && !ms.some(m => m[0] === 0);
      let dora = 0; for (let t = 0; t < 34; t++) dora += fixed[t] * h.dora[t]; for (const m of ms) if (m[4] > 0 && m[0] >= 0) dora++;
      let bad = false; for (let p = 0; p < h.events.length; p++) { const e = h.events[p]; if (h.discard[p] && e[1] === seat && (e[6] >= 0 || !ORPHANS[Math.max(e[2], 0)])) bad = true; }
      rows.push([seat + 1, mod(seat - s.round[DEALER], 4) + 1, rk[seat] + 1, s.riichi[seat] + 1, s.ippatsu[seat] ? 1 : 0, closed ? 1 : 0, h.discards[seat] === 0 ? 1 : 0,
        count, ms.filter(m => m[0] >= 2).length, h.discards[seat], yakuhai, openSuit, tanyao ? 1 : 0, triplets ? 1 : 0, dora, bad ? 0 : 1]);
    }
    const lad = ladder(s);
    return rows.map((r, i) => r.concat(lad[i]));
  }

  // 待ちの点数を、和了したときの結果に直す (DISCARD_EXACT 8 個)
  function projectWaits(s, h, scores, waits, declares, ronBlocked, stance) {
    const r = s.round, D = declares ? 1 : 0;
    const res = [];
    for (let method = 0; method < 2; method++) {
      let tw = 0, endsW = 0, utilW = 0, ptsW = 0;
      for (let t = 0; t < 34; t++) {
        if (!waits[t]) continue;
        const copies = [h.unseen[t] - (h.unseenRed[t] ? 1 : 0), h.unseenRed[t] ? 1 : 0];
        for (let red = 0; red < 2; red++) {
          const base = scores[t][stance][method][red][0];
          if (!(base > 0)) continue;
          const froms = method === 0 ? [1, 2, 3] : [0];
          for (const from of froms) {
            const w = copies[red]; if (!w) continue;
            const delta = settle(base, 0, from, r[DEALER], r[HONBA]);
            const before = s.scores.map((x, i) => x + delta[i] - (i === 0 ? 1000 * D : 0));
            const ends = finished(before, r);
            const after = before.map((x, i) => x + (i === 0 ? 1000 * (r[KYOTAKU] + D) : 0));
            const rank = ranks(after, r[OBSERVER])[0];
            tw += w; endsW += w * (ends ? 1 : 0); utilW += w * ([2, 1, 0, -3][rank] * (ends ? 1 : 0)); ptsW += w * (after[0] - s.scores[0]);
          }
        }
      }
      const den = tw === 0 ? 1 : tw;
      let v = tw ? [endsW / den, Math.fround(utilW) / den / 3, Math.fround(ptsW) / den] : [0, 0, 0];
      if (method === 0 && ronBlocked) v = [0, 0, 0];
      res.push(...v);
    }
    let live = 0; for (let t = 0; t < 34; t++) if (waits[t]) live += h.unseen[t];
    return [1, live, ...res];
  }

  function winFacts(s, h, kind) {
    const r = s.round, tsumo = kind === 7, tile = r[LAST_TILE];
    const counts = s.hand.map((v, t) => v + (t === tile && !tsumo ? 1 : 0));
    const m = s.melds[0], fixed = meldsCount(m);
    const red = [0, 1, 2].map(i => !!s.hand_red[i] || m.some(x => x[4] > 0 && fdiv(x[1], 9) === i && x[0] >= 0) || (FIVES[i] === tile && r[LAST_RED] !== 0 && !tsumo));
    const source = (r[LAST] === 3 && r[KAN_KIND] === 1) ? 2 : r[RINSHAN] !== 0 ? 1 : r[WALL] === 0 ? 3 : 0;
    const sc = scoreCompleted(counts, m, tile, h.dora, red, 27 + mod(-r[DEALER], 4), 27 + fdiv(r[KYOKU], 4), s.riichi[0],
      { ippatsu: s.ippatsu[0], source, firstDraw: h.discards[0] === 0 && !h.callMade })[1][tsumo ? 1 : 0][0];
    const [base, han, fu, yakuman] = sc;
    const full = counts.map((v, t) => v + fixed[t]);
    const liable = (rel, req) => {
      let cnt = 0, idx = 0, total = 0;
      for (let i = 0; i < m.length; i++) if (rel(m[i]) && m[i][0] >= 0) total++;
      for (let i = 0; i < m.length; i++) { if (rel(m[i]) && m[i][0] >= 0) cnt++; if (cnt === req) { idx = i; break; } }
      return total >= req && m[idx][0] !== 3 ? m[idx][3] : -1;
    };
    const dragon = liable(x => x[1] >= 31, 3), wind = liable(x => x[1] >= 27 && x[1] < 31, 4);
    let pao = full.slice(31).every(v => v >= 3) && dragon >= 0 ? dragon : full.slice(27, 31).every(v => v >= 3) ? wind : -1;
    if (!(yakuman > 0)) pao = -1;
    const from = tsumo ? 0 : r[LAST_SEAT];
    let pay = settle(base, 0, from, r[DEALER], r[HONBA]);
    const gain = pay[0], ronBase = ceil100(base * (r[DEALER] === 0 ? 6 : 4));
    if (pao >= 0) {
      if (tsumo || pao === from) pay = [0, 1, 2, 3].map(i => i === 0 ? gain : i === pao ? -gain : 0);
      else pay = [0, 1, 2, 3].map(i => i === 0 ? gain : i === pao ? -fdiv(ronBase, 2) - r[HONBA] * 300 : i === from ? -fdiv(ronBase, 2) : 0);
    }
    const after = s.scores.map((x, i) => x + pay[i]);
    const ends = finished(after, r);
    after[0] += r[KYOTAKU] * 1000;
    const rank = ranks(after, r[OBSERVER])[0];
    const exact = [ends ? 1 : 0, ends ? Math.fround([2, 1, 0, -3][rank] / 3) : 0, ...[0, 1, 2, 3].map(i => i === rank ? 1 : 0),
      Math.fround((after[0] - s.scores[0]) / 10000), r[DEALER] === 0 && !ends ? 1 : 0, pao >= 0 ? 1 : 0, s.riichi[0] !== 0 ? 1 : 0];
    const fuCode = fu > 110 ? 11 : fu === 20 ? 1 : fu === 25 ? 2 : fdiv(fu, 10);
    return { exact, category: [Math.min(han, 13), fuCode, yakuman, s.riichi[0] !== 0 ? 1 + h.indicator.filter(Boolean).length : 0] };
  }

  // ---- 行動を手牌に当てはめる ----
  function applyAction(s, a) {
    const [kind, tile, sel, base] = a;
    let c = s.hand.slice(), red = s.hand_red.map(Boolean);
    const m = s.melds[0].map(x => x.slice());
    const uses = sel === 2 || sel === 4, call = kind >= 1 && kind <= 3, chi = kind === 1, pon = kind === 2, kan = kind >= 3 && kind <= 5, discard = kind === 0 || kind === 6;
    const consume = new Array(34).fill(0);
    for (let t = 0; t < 34; t++) {
      if (chi) consume[t] = t >= base && t <= base + 2 && t !== s.round[LAST_TILE] ? 1 : 0;
      else consume[t] = t === tile ? (pon ? 2 : kind === 3 ? 3 : kind === 4 ? 4 : (kind === 5 || discard) ? 1 : 0) : 0;
    }
    const consumedRed = FIVES.map((f, i) => red[i] && consume[f] > 0 && (uses || consume[f] > c[f] - (red[i] ? 1 : 0) || kan));
    if (kind === 11) for (let t = 0; t < 34; t++) consume[t] = t === 30 ? 1 : 0; // 北抜き (三人麻雀)
    c = c.map((v, t) => v - consume[t]);
    red = red.map((v, i) => v && !consumedRed[i]);
    const calledRed = call && s.round[LAST_RED] !== 0;
    const aka = calledRed ? 1 : consumedRed.some(Boolean) ? 2 : 0;
    let slot = Math.min(m.filter(x => x[0] >= 0).length, 3);
    if (kind === 5) { slot = 0; for (let i = 0; i < m.length; i++) if (m[i][0] === 1 && m[i][1] === tile) { slot = i; break; } }
    if (call || kan) {
      if (kind === 5) { m[slot][0] = 4; if (consumedRed.some(Boolean)) m[slot][4] = 3; }
      else m[slot] = [kind - 1, chi ? base : tile, kind === 4 ? -1 : s.round[LAST_TILE], kind === 4 ? -1 : s.round[LAST_SEAT], aka];
    }
    return { c, red, m };
  }
  function callDiscards(s, a) {
    const { c, red } = applyAction(s, a);
    const [kind, , , base] = a, called = s.round[LAST_TILE];
    const suji = called === base ? base + 3 : called === base + 2 ? base - 1 : -1;
    const out = [];
    for (let t = 0; t < 34 && out.length < 11; t++) {
      const forbidden = t === called || (kind === 1 && suji >= 0 && fdiv(suji, 9) === fdiv(base, 9) && t === suji);
      if (forbidden) continue;
      const hasRed = FIVES.indexOf(t) >= 0 && red[FIVES.indexOf(t)];
      if (hasRed) out.push([t, 2]);
      if (out.length < 11 && c[t] > (hasRed ? 1 : 0)) out.push([t, 1]);
    }
    const count = out.length; while (out.length < 11) out.push([0, 2]);
    // 合計数 (11 を超えうる) は別に数える
    let total = 0;
    for (let t = 0; t < 34; t++) {
      const forbidden = t === called || (kind === 1 && suji >= 0 && fdiv(suji, 9) === fdiv(base, 9) && t === suji);
      if (forbidden) continue; const hasRed = FIVES.indexOf(t) >= 0 && red[FIVES.indexOf(t)];
      total += (hasRed ? 1 : 0) + (c[t] > (hasRed ? 1 : 0) ? 1 : 0);
    }
    return { list: out, count: total };
  }
  function layout(s, V) {
    const three = V && V.seats === 3;
    const L = s.legal, n = L.length, lc = s.legal_count;
    const valid = L.map((_, i) => i < lc);
    const red = L.map(a => a[2] === 2 || a[2] === 4), disc = L.map(a => a[0] === 0 || a[0] === 6);
    const rep = L.map((a, i) => { for (let j = 0; j < n; j++) if (valid[j] && (j === i || (disc[i] && L[j][0] === a[0] && L[j][1] === a[1] && red[j] === red[i]))) return j; return n - 1; });
    const calls = L.map(a => callDiscards(s, a));
    const counts = L.map((a, i) => ((a[0] === 1 || a[0] === 2) ? calls[i].count : 1) * (valid[i] ? 1 : 0) * (rep[i] === i ? 1 : 0));
    const cum = []; counts.reduce((acc, v, i) => (cum[i] = acc + v), 0);
    const first = counts.map((v, i) => cum[i] - v), total = cum[n - 1];
    const response = s.round[KIND] === 1 || s.round[KIND] === 2 || (three && s.round[KIND] === 4);
    const ROLES = three ? [0, 2, 2, 2, 3, 3, 1, 4, 5, 8, 6, 7] : ACTION_ROLES;
    let passA = 0; for (let i = 0; i < n; i++) if (L[i][0] === 9 && valid[i]) { passA = i; break; }
    const columns = L.map((a, i) => {
      if (!valid[i]) return [0, 0, 0, 0, 0, 0];
      let base = response && a[0] !== 9 ? passA : -1;
      if (a[0] === 6) { base = 0; for (let j = 0; j < n; j++) if (L[j][0] === 0 && L[j][1] === a[1] && L[j][2] === a[2] && valid[j]) { base = j; break; } }
      return [0, first[rep[i]], counts[i], ROLES[Math.max(a[0], 0)], base, rep[i]];
    });
    const trans = [];
    for (let t = 0; t < total; t++) {
      let ai = 0; while (ai < n - 1 && t >= cum[ai]) ai++;
      const sub = t - first[ai];
      trans.push({ action: ai, callDiscard: calls[ai].list[Math.min(Math.max(sub, 0), 10)] });
    }
    return { columns, trans, count: total, actionMask: valid };
  }
  function prior(s, columns, shanten, ukeire) {
    const n = s.legal.length, lc = s.legal_count;
    const kind = s.legal.map(a => a[0]), valid = kind.map((_, i) => i < lc);
    const discard = kind.map((k, i) => (k === 0 || k === 6) && valid[i]), call = kind.map((k, i) => (k === 1 || k === 2) && valid[i]);
    const shL = i => Math.fround(Math.fround(9 * Math.fround((i + 1) / 9)) - 1);
    const ukL = i => Math.fround(136 * Math.fround(i / 136));
    const q = columns.map((c, i) => { const f = columns[c[5]][1]; return -4 * shL(Math.max(shanten[f] ?? 0, 0)) + 0.05 * ukL(ukeire[f] ?? 0); });
    const nd = discard.filter(Boolean).length, nc = call.filter(Boolean).length;
    let mx = -1e30; for (let i = 0; i < n; i++) if (discard[i] && q[i] > mx) mx = q[i];
    let se = 0; for (let i = 0; i < n; i++) if (discard[i]) se += Math.exp(q[i] - mx);
    const normalizer = mx + Math.log(se + 1e-300) - Math.log(Math.max(nd, 1));
    const z = q.map((v, i) => discard[i] && nd >= 2 ? v - normalizer : 0);
    const single = nd === lc || nc === lc;
    for (let i = 0; i < n; i++) if (!single) z[i] -= discard[i] ? Math.log(Math.max(nd, 1)) : call[i] ? Math.log(Math.max(nc, 1)) : 0;
    let zm = -1e30; for (let i = 0; i < n; i++) if (valid[i] && z[i] > zm) zm = z[i];
    const w = z.map((v, i) => valid[i] ? Math.exp(v - zm) : 0), ws = w.reduce((a, b) => a + b, 0);
    return w.map((v, i) => valid[i] ? Math.max(Math.fround(v / ws), 1.1754943508222875e-38) : 0);
  }

  // ---- 関係の符号 ----
  function tileRelations() {
    const R = [];
    for (let q = 0; q < 34; q++) { const row = []; for (let k = 0; k < 34; k++) {
      const d = k - q;
      row.push(q === k ? 0 : (q < 27 && k < 27) ? (fdiv(q, 9) === fdiv(k, 9) ? (d < 0 ? d + 9 : d + 8) : (q % 9 === k % 9 ? 17 : 18)) :
        (q < 27 || k < 27) ? 22 : (q < 31 && k < 31) ? 19 : (q >= 31 && k >= 31) ? 20 : 21);
    } R.push(row); }
    return R;
  }
  const TREL = tileRelations();
  function relationCodes(attr, V, trel = TREL) {
    const N = attr.length, out = new Int32Array(N * N * 2);
    const type = i => i < 1 ? 0 : i < V.context ? 1 : i < V.fixed ? 2 : 3;
    const age0 = attr[0][2];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const tq = type(i), tk = type(j), A = attr[i], B = attr[j];
      const tqv = A[0], tkv = B[0], rel = trel[Math.max(tqv - 1, 0)][Math.max(tkv - 1, 0)], both = tqv > 0 && tkv > 0;
      const first = both && rel < 15 ? rel + 1 : 0, second = both && rel >= 15 ? rel - 14 : 0;
      const oq = A[1], ok = B[1];
      const seat = (oq > 0 && ok > 0 ? 1 + mod(ok - oq, V.seats) : 0) + (oq === 0 && ok > 0 ? V.seats + ok : 0) + (oq > 0 && ok === 0 ? 2 * V.seats + oq : 0);
      const eq = A[2], ek = B[2], rk = B[3], dq = A[4];
      const phase = num => rk > 0 ? 1 + (num >= rk ? 1 : 0) + (num > rk ? 1 : 0) : 0;
      let riichiCode = (tk === 3 ? 1 + phase(ek) + 4 * (dq > 0 && ek > dq ? 1 : 0) : 0) + (tq === 3 && tk === 1 ? 9 + phase(eq) : 0);
      const bothEv = tq === 3 && tk === 3, delta = ek - eq, mag = Math.abs(delta);
      const step = [1, 2, 4, 8].reduce((a, b) => a + (mag >= b ? 1 : 0), 0);
      const age = age0 - ek, ageStep = 10 + [5, 9, 17].reduce((a, b) => a + (age >= b ? 1 : 0), 0);
      let time = bothEv ? 5 + Math.sign(delta) * step : 0; time += tq !== 3 && tk === 3 ? ageStep : 0;
      const fwd = A[5] > 0 && A[5] === ek, bwd = B[5] > 0 && B[5] === eq && !fwd;
      let safety = (bothEv && fwd ? 1 : 0) + 2 * (bothEv && bwd ? 1 : 0);
      for (let o = 0; o < V.seats - 1; o++) {
        if (tq === 1 && tk === 2 && oq === o + 2) safety += 3 + B[6 + o];
        if (tq === 2 && tk === 1 && ok === o + 2) safety += 7 + A[6 + o];
      }
      const low = 4 * tq + tk + (first << 4) + (second << 8) + (seat << 12), high = riichiCode + (time << 4) + (safety << 8);
      out[(i * N + j) * 2] = (low << 16) >> 16; out[(i * N + j) * 2 + 1] = (high << 16) >> 16;
    }
    return out;
  }

  // ---- 1 つの遷移 (行動 → その後の手) ----
  function transition(s, h, chosen, callDiscard) {
    const kind = chosen[0], isCall = kind === 1 || kind === 2, isDiscard = kind === 0 || kind === 6, terminal = kind === 7 || kind === 8 || kind === 10;
    let { c, red, m } = applyAction(s, chosen);
    const discarded = isDiscard ? chosen[1] : isCall ? callDiscard[0] : -1;
    const discardRed = isDiscard ? (chosen[2] === 2 || chosen[2] === 4) : callDiscard[1] === 2;
    const index = Math.max(callDiscard[0], 0);
    const removeRed = isCall && FIVES.some((f, i) => red[i] && f === index) && (discardRed || c[index] === 1);
    red = red.map((v, i) => v && !(FIVES[i] === index && removeRed));
    if (isCall) c[index]--;
    const fixed = meldsCount(m);
    const ownedRed = [0, 1, 2].map(i => red[i] || m.some(x => x[0] >= 0 && x[4] > 0 && fdiv(x[1], 9) === i));
    const menzen = m.every(x => x[0] < 0 || x[0] === 3);
    let dora = 0; for (let t = 0; t < 34; t++) dora += (c[t] + fixed[t]) * h.dora[t]; dora += ownedRed.filter(Boolean).length;
    const meldN = m.filter(x => x[0] >= 0).length;
    const an = analyze(c, meldN, fixed, h.unseen);
    const d = an.d, ukeire = an.improving.map(v => v && !terminal), waits = an.waits.map(v => v && !terminal);
    const river = h.river[0].map((v, t) => v || t === discarded);
    const riichi = s.riichi[0] !== 0, temp = s.round[TEMPORARY] !== 0;
    const passed = temp || (s.legal.some((a, i) => a[0] === 8 && i < s.legal_count) && kind !== 8);
    const furiten = waits.some((w, t) => w && river[t]) ? 1 : discarded >= 0 ? (riichi && temp ? 3 : 0) : (passed ? (riichi ? 3 : 2) : 0);
    const declares = kind === 6;
    const trRiichi = declares ? (h.discards[0] === 0 && !h.callMade ? 2 : 1) : s.riichi[0];
    const stance = trRiichi !== 0 ? 1 : 0;
    const seatWind = 27 + mod(-s.round[DEALER], 4), roundWind = 27 + fdiv(s.round[KYOKU], 4);
    const zero = [[[[0, 0, 0, 0], [0, 0, 0, 0]], [[0, 0, 0, 0], [0, 0, 0, 0]]], [[[0, 0, 0, 0], [0, 0, 0, 0]], [[0, 0, 0, 0], [0, 0, 0, 0]]]];
    const scores = [];
    for (let t = 0; t < 34; t++) {
      if (!waits[t]) { scores.push(zero); continue; }
      const cc = c.slice(); cc[t]++;
      scores.push(scoreCompleted(cc, m, t, h.dora, ownedRed, seatWind, roundWind, trRiichi));
    }
    const block = furiten === 1 || furiten === 3;
    let exact = new Array(8).fill(0), delta = new Array(6).fill(0);
    if (waits.some(Boolean)) {
      const ex = projectWaits(s, h, scores, waits, declares, block, stance);
      const dm = projectWaits(s, h, scores, waits, false, block, 0);
      const div = [1, 16, 1, 1, 10000, 1, 1, 10000], dv = [1, 1, 10000, 1, 1, 10000];
      exact = ex.map((v, i) => Math.fround(v / div[i]));
      delta = dv.map((x, i) => declares ? Math.fround((ex[2 + i] - dm[2 + i]) / x) : 0);
    }
    const liveYaku = [0, 0];
    for (let t = 0; t < 34; t++) if (waits[t]) for (let st = 0; st < 2; st++) if (scores[t][0][st][0][0] > 0) liveYaku[st] += h.unseen[t];
    let win = { exact: new Array(10).fill(0), category: [0, 0, 0, 0] };
    if (kind === 7 || kind === 8) win = winFacts(s, h, kind);
    const canon = t => canonTile(h, t);
    const category = [kind + 1, canon(chosen[1]) + 1, chosen[2] + 1, isCall ? canon(discarded) + 1 : 0, isCall && discardRed ? 1 : 0, menzen ? 1 : 0,
      terminal ? 0 : d[0] + 1, terminal ? 0 : d[1] + 1, terminal || meldN > 0 ? 0 : d[2] + 1, terminal || meldN > 0 ? 0 : d[3] + 1,
      ukeire.filter(Boolean).length, waits.filter(Boolean).length, terminal ? 0 : furiten, dora, ...win.category];
    let scalar = [an.live / 34, ...an.hits, liveYaku[0] / 16, liveYaku[1] / 16].map(bf16);
    if (terminal) scalar = scalar.map(() => 0);
    const tileCodes = [];
    for (let t = 0; t < 34; t++) {
      const rb = scores[t][stance][0][0][0], rh = scores[t][stance][0][0][1];
      const wc = rb > 0 ? (rh === 0 || rh >= 6 ? 4 : rh >= 3 ? 3 : 2) : (scores[t][stance][1][0][0] > 0 ? 1 : 0);
      tileCodes.push(9 + (((c[t] * 2 + (ukeire[t] ? 1 : 0)) * 5 + (waits[t] ? wc : 0)) * 2 + (t === discarded ? 1 : 0)));
    }
    const src = ((kind >= 1 && kind <= 3) || kind === 8) ? s.round[LAST_SEAT] : -1;
    const codes = [0, ...[0, 1, 2, 3].map(i => 1 + 2 * i + (i === src ? 1 : 0)), ...h.physical.map(p => tileCodes[p])];
    return { category, scalar, codes, exact, delta, win: win.exact, shanten: d[0], live: an.live };
  }

  // ---- 全体: 状態 → ネットワークの入力 (平らな配列) ----
  // V: EpsilonModel.V760
  function tokenize(s, V) {
    const r = s.round, h = history(s), p = h.physical, NE = s.events.length;
    const fixed0 = meldsCount(s.melds[0]), meldN0 = s.melds[0].filter(m => m[0] >= 0).length;
    const cur = analyze(s.hand, meldN0, fixed0, h.unseen);
    const thirteen = s.hand.reduce((a, b) => a + b, 0) + 3 * meldN0 === 13;
    const curU = cur.improving.map(v => v && thirteen), curW = cur.waits.map(v => v && thirteen);
    const riichi = s.riichi[0] !== 0, response = r[KIND] === 1 || r[KIND] === 2;
    const ahead = response ? mod(-r[LAST_SEAT], 4) : 4, wall = r[WALL] - (r[KIND] === 2 ? 1 : 0);
    const draws = wall < ahead ? 0 : fdiv(wall - ahead, 4) + 1;
    const west = r[KYOKU] >= 7 && r[KYOKU] < 11 && Math.max(...s.scores) < 30000;
    const B = (x) => x ? 1 : 0;
    const roundCat = [r[KIND] + 1, fdiv(r[KYOKU], 4) + 1, r[KYOKU] + 1, Math.min(r[HONBA], 16), Math.min(r[KYOTAKU], 16), draws, h.kans, B(r[WALL] === 0),
      B(h.firstCycle), B(h.callMade), B(west), B(curW.some((w, t) => w && h.river[0][t])), B(r[TEMPORARY] !== 0 && !riichi), B(r[TEMPORARY] !== 0 && riichi),
      r[LAST], r[LAST_SEAT] + 1, canonTile(h, r[LAST_TILE]) + 1, r[LAST_RED], r[RINSHAN], r[KAN_KIND] + 1, r[DEFERRED]];
    const handRed = new Array(34).fill(0); FIVES.forEach((f, i) => { handRed[f] = s.hand_red[i] ? 1 : 0; });
    const drawn = r[LAST] === 1 && r[LAST_SEAT] === 0 ? r[LAST_TILE] : -1;
    const seatWind = [0, 1, 2, 3].map(i => 27 + mod(i - r[DEALER], 4));
    const tileCat = [];
    for (let i = 0; i < 34; i++) {
      const t = p[i];
      const yakuhai = t >= 31 ? [1, 1, 1, 1] : seatWind.map(w => B(t === w) + B(t === 27 + fdiv(r[KYOKU], 4)));
      tileCat.push([i + 1, s.hand[t], handRed[t], B(t === drawn), h.visible[t], h.unseen[t], h.dora[t], B(h.unseenRed[t]), B(h.river[0][t]),
        h.safety[1][t], h.safety[2][t], h.safety[3][t], ...yakuhai, B(curW[t]), B(curU[t])]);
    }
    const eventCat = [], eventRel = [];
    for (let q = 0; q < NE; q++) {
      const e = h.events[q], [kind, author, tile, red, tsumogiri, rdecl, called, calledTile, source, aka] = e;
      const v = h.valid[q], isD = h.discard[q], isI = h.indicator[q], isM = h.meld[q];
      const decl = h.declaration[Math.max(author, 0)];
      if (!v) { eventCat.push(new Array(12).fill(0)); eventRel.push(new Array(9).fill(0)); continue; }
      eventCat.push([kind + 1, isI ? 0 : author + 1, canonTile(h, tile) + 1, isD ? red : 0, isD ? tsumogiri : 0, isD ? rdecl : 0, isD ? called + 1 : 0,
        isM ? canonTile(h, calledTile) + 1 : 0, isM ? source + 1 : 0, isM ? aka + 1 : 0, isD ? h.discardIndex[q] + 1 : 0, B(!isI && decl >= 0 && decl < q)]);
      eventRel.push([canonTile(h, tile) + 1, isI ? 0 : author + 1, q + 1, isI ? 0 : decl + 1, isI ? 0 : h.lastDiscard[Math.max(author, 0)] + 1, h.link[q] + 1, 0, 0, 0]);
    }
    const rel = [];
    rel.push([0, 0, s.event_count + 1, 0, 0, 0, 0, 0, 0]);
    for (let i = 0; i < 4; i++) rel.push([0, i + 1, 0, h.declaration[i] + 1, h.lastDiscard[i] + 1, 0, 0, 0, 0]);
    for (let i = 0; i < 34; i++) rel.push([i + 1, 0, 0, 0, 0, 0, h.safety[1][p[i]], h.safety[2][p[i]], h.safety[3][p[i]]]);
    rel.push(...eventRel);
    const lay = layout(s, V);
    const T = lay.count, A = s.legal.length;
    const TC = new Float64Array(T * 18), TS = new Float64Array(T * 6), TCode = new Int32Array(T * 39), DE = new Float64Array(T * 8);
    const shanten = new Array(T).fill(0), live = new Array(T).fill(0), delta = [], win = [];
    for (let t = 0; t < T; t++) {
      const tr = transition(s, h, s.legal[lay.trans[t].action], lay.trans[t].callDiscard);
      TC.set(tr.category, t * 18); TS.set(tr.scalar, t * 6); TCode.set(tr.codes, t * 39); DE.set(tr.exact, t * 8);
      shanten[t] = tr.shanten; live[t] = tr.live; delta.push(tr.delta); win.push(tr.win);
    }
    const AE = new Float64Array(A * 10);
    for (let a = 0; a < A; a++) {
      if (!lay.actionMask[a]) continue;
      const f = lay.columns[a][1]; if (f >= T) continue;
      const v = s.legal[a][0] === 6 ? [...delta[f], 0, 0, 0, 0] : win[f];
      AE.set(v, a * 10);
    }
    const f64 = a => Float64Array.from(a.flat());
    return {
      ROUND_CATEGORY: f64(roundCat), ROUND_SCALAR: f64([bf16(r[WALL] / 70)]),
      SEAT_CATEGORY: f64(seatFacts(s, h)),
      SEAT_SCALAR: f64(s.scores.map(x => [bf16(x / 100000), bf16((x - s.scores[0]) / 10000)])),
      TILE_CATEGORY: f64(tileCat), EVENT_CATEGORY: f64(eventCat),
      EVENT_SCALAR: f64(Array.from({ length: NE }, (_, q) => [h.valid[q] ? bf16((s.event_count - 1 - q) / 128) : 0])),
      RELATION_CODES: relationCodes(rel, V),
      TOKEN_MASK: Uint8Array.from({ length: V.fixed + NE }, (_, i) => i < V.fixed + s.event_count ? 1 : 0),
      TRANSITION_CATEGORY: TC, TRANSITION_SCALAR: TS, TRANSITION_CODE: TCode, DISCARD_EXACT: DE,
      TRANSITION_MASK: Uint8Array.from({ length: T }, () => 1),
      ACTION_COLUMN: Int32Array.from(lay.columns.flat()), ACTION_EXACT: AE, ACTION_MASK: Uint8Array.from(lay.actionMask.map(B)),
      ROW_COLUMN: Int32Array.from([0, s.event_count, 0, s.legal_count, 0, T, r[KIND]]),
      PRIOR: Float64Array.from(prior(s, lay.columns, shanten, live)),
      _debug: { h, lay },
    };
  }

  const api = { loadTables, tokenize, distance, analyze, scoreCompleted, history, layout, bf16, hitChances, meldCount, meldsCount, applyAction, prior, relationCodes, normalBase, settle, ORPHANS, FIVES, R: { KIND, OBSERVER, DEALER, KYOKU, HONBA, KYOTAKU, WALL, TEMPORARY, LAST, LAST_SEAT, LAST_TILE, LAST_RED, RINSHAN, KAN_KIND, DEFERRED } };
  if (typeof module !== 'undefined') module.exports = api; else root.EpsilonTokenizer = api;
})(typeof self !== 'undefined' ? self : this);

// Epsilon-Prism 三人麻雀 (u3-v413) の入力づくり。四人麻雀版 (tokenizer.js) の共通部分を使い、三麻で違うところだけ書く。
// 元: EpsilonJAX epsilonjax/{state3p,shape3p,features3p,tokenizer3p}.py (nanomena, GPL-3.0-only)。さらに元は KoutaChan/Epsilon (GPL-3.0)。
// 手の形の表 hand-shape-3p.bin (gzip) は ShantenNumber (LGPL-3.0) と Nyanten (MIT) 由来。
// SPDX-License-Identifier: GPL-3.0-only
(function (root) {
  'use strict';
  const K4 = root.EpsilonTokenizer || (typeof require !== 'undefined' ? require('./tokenizer.js') : null);
  const { KIND, OBSERVER, DEALER, KYOKU, HONBA, KYOTAKU, WALL, TEMPORARY, LAST, LAST_SEAT, LAST_TILE, LAST_RED, RINSHAN, KAN_KIND, DEFERRED } = K4.R;
  const { ORPHANS, FIVES, bf16, meldCount, meldsCount, applyAction, prior, relationCodes, scoreCompleted, layout, hitChances } = K4;
  const PHYSICAL = [0, ...Array.from({ length: 26 }, (_, i) => 8 + i)];
  const PRESENT = Array.from({ length: 34 }, (_, t) => PHYSICAL.includes(t));
  const POW5 = [1, 5, 25, 125, 625, 3125, 15625, 78125, 390625];
  const fdiv = (a, b) => Math.floor(a / b), mod = (a, b) => ((a % b) + b) % b;
  const B = x => x ? 1 : 0;

  // ---- 表 (gzip を解いたもの、ビッグエンディアン、11 区画) ----
  let T3 = null;
  function loadTables(raw) {
    const dv = new DataView(raw.buffer || raw, raw.byteOffset || 0, raw.byteLength);
    const out = []; let off = 0;
    for (const w of [1, 1, 1, 1, 1, 1, 2, 2, 4, 1, 1]) {
      const n = dv.getInt32(off); off += 4;
      let a;
      if (w === 1) a = new Uint8Array(dv.buffer.slice(dv.byteOffset + off, dv.byteOffset + off + n));
      else if (w === 2) { a = new Uint16Array(n); for (let i = 0; i < n; i++) a[i] = dv.getUint16(off + 2 * i); }
      else { a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = dv.getUint32(off + 4 * i); }
      out.push(a); off += w * n;
    }
    const [sk, hk, mk, two, three, dist, ss, hs, first, pair, meld] = out;
    let ns = 0; for (const v of sk) ns = Math.max(ns, v); for (const v of mk) ns = Math.max(ns, v); ns++;
    let nh = 0; for (const v of hk) nh = Math.max(nh, v); nh++;
    // 和了形の分解を、四麻と同じ 19 個の数字の形に直す
    const n = pair.length, ps = new Int32Array(n * 19), ph = new Int32Array(n * 19);
    for (let i = 0; i < n; i++) {
      const o = i * 19, p = (pair[i] << 24) >> 24, m = [0, 1, 2, 3].map(j => (meld[i * 4 + j] << 24) >> 24);
      const runs = m.filter(x => x >= 9).map(x => x - 9), trips = m.filter(x => x >= 0 && x < 9);
      const uniq = [...new Set(runs)];
      ps[o] = p;
      ps[o + 1] = uniq.reduce((a, x) => a + (1 << x), 0);
      ps[o + 2] = trips.reduce((a, x) => a + (1 << x), 0);
      ps[o + 4] = runs.length; ps[o + 5] = trips.length;
      ps[o + 6] = uniq.reduce((a, x) => a + fdiv(runs.filter(y => y === x).length, 2), 0);
      const outside = runs.every(x => x === 0 || x === 6) && trips.every(x => x === 0 || x === 8);
      ps[o + 7] = B(outside); ps[o + 8] = B(outside);
      ps[o + 9] = trips.reduce((a, x) => a + (x === 0 || x === 8 ? 8 : 4), 0);
      if (p >= 0) ps[o + 10 + p] |= 1;
      for (const x of trips) ps[o + 10 + x] |= 2;
      for (const x of runs) { ps[o + 10 + x] |= 1 << (x === 6 ? 4 : 2); ps[o + 11 + x] |= 1 << 3; ps[o + 12 + x] |= 1 << (x === 0 ? 4 : 2); }
      for (let k = 0; k < 19; k++) ph[o + k] = ps[o + k];
      ph[o + 7] = 1; ph[o + 8] = B(ps[o + 5] === 0); ph[o + 9] = ps[o + 5] * 8;
    }
    const nr = first.length - 1, ranges = new Uint32Array(nr);
    for (let i = 0; i < nr; i++) {
      const cnt = first[i + 1] - first[i], hasPair = cnt > 0 && ((pair[first[i]] << 24) >> 24) >= 0;
      ranges[i] = ((first[i] << 5) | cnt | (hasPair ? 0x80000000 : 0)) >>> 0;
    }
    T3 = { sk, hk, mk, two, three, dist, ns, nh, score: { s6: ss, s7: hs, r8: ranges, r9: ranges, ps, ph } };
    return T3;
  }

  function distance(c, mc) {
    const T = T3;
    const code = s => { let v = 0; for (let i = 0; i < 9; i++) v += c[s * 9 + i] * POW5[i]; return v; };
    const k0 = T.mk[c[0] + 5 * c[8]], k1 = T.sk[Math.min(code(1), T.sk.length - 1)], k2 = T.sk[Math.min(code(2), T.sk.length - 1)];
    let hv = 0; for (let i = 0; i < 7; i++) hv += c[27 + i] * POW5[i];
    const h = T.hk[hv];
    let merged = T.two[k0 * T.ns + k1]; merged = T.three[merged * T.ns + k2];
    const standard = T.dist[(merged * T.nh + h) * 5 + 4 - mc] - 1;
    let p2 = 0, p1 = 0, ok = 0, op = false;
    for (let t = 0; t < 34; t++) { if (c[t] >= 2) p2++; if (c[t] > 0) p1++; if (ORPHANS[t]) { if (c[t] > 0) ok++; if (c[t] >= 2) op = true; } }
    const pairs = 6 - p2 + Math.max(0, 7 - p1), kokushi = 13 - ok - (op ? 1 : 0);
    return [mc === 0 ? Math.min(standard, pairs, kokushi) : standard, standard, pairs, kokushi];
  }
  function analyze(c, mc, fixed, unseen, nuki = 0) {
    const d = distance(c, mc), sum = c.reduce((a, b) => a + b, 0);
    const improving = new Array(34).fill(false), waits = new Array(34).fill(false), a = c.slice();
    for (let t = 0; t < 34; t++) {
      if (PRESENT[t] && c[t] < 4) {
        a[t]++; const nm = distance(a, mc)[0]; a[t]--;
        const owned = c[t] + fixed[t] + (t === 30 ? nuki : 0);
        improving[t] = nm < d[0] && owned < 4 && sum + 3 * mc !== 14;
      }
      waits[t] = improving[t] && d[0] === 0 && sum + 3 * mc === 13;
    }
    let live = 0, total = 0; for (let t = 0; t < 34; t++) { if (improving[t]) live += unseen[t]; total += unseen[t]; }
    return { d, improving, waits, live, hits: hitChances(live, total) };
  }

  const doraFrom4 = t => t < 27 ? fdiv(t, 9) * 9 + mod(t + 1, 9) : t < 31 ? 27 + mod(t - 26, 4) : 31 + mod(t - 30, 3);
  const doraFrom = t => t === 0 ? 8 : t === 8 ? 0 : doraFrom4(t);

  function history(s) {
    const E = s.events.length, ev = [];
    for (let p = 0; p < E; p++) ev.push(s.events[(s.event_head + p) % E]);
    const n = E, valid = ev.map((_, p) => p < s.event_count), col = k => ev.map(e => e[k]);
    const kind = col(0), author = col(1), tile = col(2), red = col(3), riichi = col(5), called = col(6), aka = col(9);
    const discard = valid.map((v, p) => v && kind[p] === 0), meld = valid.map((v, p) => v && kind[p] >= 1 && kind[p] <= 5);
    const indicator = valid.map((v, p) => v && kind[p] === 6), nukiE = valid.map((v, p) => v && kind[p] === 7);
    const discards = [0, 0, 0], lastDiscard = [-1, -1, -1], declaration = [-1, -1, -1], nuki = [0, 0, 0];
    for (let p = 0; p < n; p++) {
      if (discard[p]) { const a = author[p]; discards[a]++; lastDiscard[a] = p; if (riichi[p] !== 0 && declaration[a] < 0) declaration[a] = p; }
      if (nukiE[p] && author[p] >= 0 && author[p] < 3) nuki[author[p]]++;
    }
    const discardIndex = new Array(n);
    for (let p = 0; p < n; p++) { let c = 0; for (let q = 0; q <= p; q++) if (author[q] === author[p] && discard[q]) c++; discardIndex[p] = c - 1; }
    const river = [0, 1, 2].map(() => new Array(34).fill(false)), afterR = river.map(r => r.slice()), cycle = river.map(r => r.slice());
    for (let p = 0; p < n; p++) if (discard[p]) for (let s2 = 0; s2 < 3; s2++) {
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
      if ((discard[p] && called[p] < 0) || indicator[p] || nukiE[p]) visible[tile[p]]++;
      if (indicator[p]) dora[doraFrom(tile[p])]++;
      if (meld[p]) { if (kind[p] === 5) visible[tile[p]]++; else meldCount([kind[p] - 1, tile[p]]).forEach((v, t) => { visible[t] += v; }); }
    }
    const initial = s.initial_indicator[0];
    visible[initial]++; dora[doraFrom(initial)]++;
    const unseen = visible.map((v, t) => (PRESENT[t] ? 4 : 0) - v - s.hand[t]);
    const seenRed = [0, 1, 2].map(i => {
      let r = !!s.hand_red[i];
      for (let p = 0; p < n; p++) {
        if ((discard[p] || indicator[p]) && red[p] !== 0 && tile[p] === FIVES[i]) r = true;
        if (meld[p] && aka[p] !== 0 && fdiv(tile[p], 9) === i) r = true;
      }
      if (initial === FIVES[i] && s.initial_indicator[1] !== 0) r = true;
      return r;
    });
    const unseenRed = new Array(34).fill(false); FIVES.forEach((f, i) => { unseenRed[f] = i > 0 && !seenRed[i]; });
    // 筒子・索子だけ並べ直す (萬子は 1m・9m だけなので固定)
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
    const order = [1, 2].sort((a, b) => { for (let i = 0; i < key[a].length; i++) if (key[a][i] !== key[b][i]) return key[a][i] - key[b][i]; return 0; });
    const canonical = [0, 0, 0]; order.forEach((su, r) => { canonical[su] = r + 1; });
    const physMap = []; for (let t = 0; t < 34; t++) physMap.push(t < 27 ? canonical[fdiv(t, 9)] * 9 + t % 9 : t);
    const compact = new Array(34).fill(-1); PHYSICAL.forEach((t, i) => { compact[t] = i; });
    const tileMap = physMap.map(v => compact[v]);
    const inv = new Array(34); physMap.forEach((v, t) => { inv[v] = t; });
    const physical = PHYSICAL.map(t => inv[t]);
    return { events: ev, valid, discard, meld, indicator, nuki, discards, lastDiscard, declaration, discardIndex, river, safety, link, visible, dora, unseen, unseenRed,
      canonical, tileMap, physical, kans: meld.filter((m, p) => m && kind[p] >= 3).length, firstCycle: !!s.flags[0], callMade: !!s.flags[1] };
  }
  const canonTile = (h, t) => t < 0 ? t : h.tileMap[Math.max(t, 0)];

  function ranks(scores, observer) {
    const abs = [0, 1, 2].map(i => (observer + i) % 3);
    return [0, 1, 2].map(i => { let r = 0; for (let j = 0; j < 3; j++) if (scores[j] > scores[i] || (scores[j] === scores[i] && abs[j] < abs[i])) r++; return r; });
  }
  function finished(scores, r) {
    const rank = ranks(scores, r[OBSERVER]), dealer = r[DEALER];
    const continues = r[DEALER] === 0, top = Math.max(...scores) >= 40000;
    const late = continues ? (scores[dealer] >= 40000 && rank[dealer] === 0) : (top || r[KYOKU] === 8);
    return scores.some(x => x < 0) || (r[KYOKU] >= 5 && late);
  }
  const ceil100 = x => fdiv(x + 99, 100) * 100;
  function settle(base, winner, from, dealer, honba, kyotaku = 0) {
    const dw = winner === dealer, paidRon = ceil100(base * (dw ? 6 : 4)) + honba * 200;
    if (from === winner) {
      const pay = [0, 1, 2].map(s => s === winner ? 0 : ceil100(base * (dw ? 2 : s === dealer ? 2 : 1)) + honba * 100);
      const tot = pay.reduce((a, b) => a + b, 0);
      return pay.map((p, s) => s === winner ? tot + kyotaku * 1000 : -p);
    }
    return [0, 1, 2].map(s => s === winner ? paidRon + kyotaku * 1000 : s === from ? -paidRon : 0);
  }
  function ladder(s) {
    const r = s.round, sc = s.scores, abs = [0, 1, 2].map(i => (r[OBSERVER] + i) % 3);
    const bases = [240, 320, 480, 640, 960, 1280, 1920, 2000, 3000, 4000, 6000, 8000];
    const out = [[0, 0, 0, 0, 0]];
    for (let seat = 1; seat < 3; seat++) {
      const row = [];
      for (let cs = 0; cs < 5; cs++) {
        const w = cs < 3 ? 0 : seat, l = cs < 3 ? seat : 0, dw = w === r[DEALER], ts = cs === 2 || cs === 4;
        const above = (a, b) => a > b || (a === b && abs[w] < abs[l]);
        let grade = 14;
        for (let i = 0; i < 12; i++) {
          const b = bases[i];
          const ron = ceil100(b * (dw ? 6 : 4)) + r[HONBA] * 200;
          const tg = (dw ? 2 * ceil100(2 * b) : ceil100(2 * b) + ceil100(b)) + r[HONBA] * 200;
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
    const rows = [], rk = ranks(s.scores, s.round[OBSERVER]);
    for (let seat = 0; seat < 3; seat++) {
      const ms = s.melds[seat], count = ms.filter(m => m[0] >= 0).length;
      const closed = ms.every(m => m[0] < 0 || m[0] === 3);
      const sw = 27 + mod(seat - s.round[DEALER], 3), rw = 27 + fdiv(s.round[KYOKU], 3);
      let yakuhai = 0; for (const m of ms) if (m[0] > 0) yakuhai += m[1] >= 31 ? 1 : B(m[1] === sw) + B(m[1] === rw);
      const suits = [0, 1, 2].map(su => ms.some(m => m[0] >= 0 && fdiv(m[1], 9) === su)), nsu = suits.filter(Boolean).length;
      let openSuit = 0;
      if (count > 0) openSuit = nsu > 1 ? 0 : nsu === 0 ? 4 : suits.reduce((a, v, su) => a + (v ? [3, 1, 2][h.canonical[su]] : 0), 0);
      const fixed = meldsCount(ms);
      const tanyao = count > 0 && !fixed.some((v, t) => v > 0 && ORPHANS[t]);
      let dora = 0; for (let t = 0; t < 34; t++) dora += fixed[t] * h.dora[t]; for (const m of ms) if (m[4] > 0 && m[0] >= 0) dora++;
      let bad = false; for (let p = 0; p < h.events.length; p++) { const e = h.events[p]; if (h.discard[p] && e[1] === seat && (e[6] >= 0 || !ORPHANS[Math.max(e[2], 0)])) bad = true; }
      rows.push([seat + 1, mod(seat - s.round[DEALER], 3) + 1, rk[seat] + 1, s.riichi[seat] + 1, B(s.ippatsu[seat]), B(closed), B(h.discards[seat] === 0),
        count, ms.filter(m => m[0] >= 2).length, h.nuki[seat], h.discards[seat], yakuhai, openSuit, B(tanyao), dora, B(!bad)]);
    }
    const lad = ladder(s);
    return rows.map((r, i) => r.concat(lad[i]));
  }
  function projectWaits(s, h, scores, waits, declares, ronBlocked, stance) {
    const r = s.round, D = declares ? 1 : 0, res = [];
    for (let method = 0; method < 2; method++) {
      let tw = 0, endsW = 0, utilW = 0, ptsW = 0;
      for (let t = 0; t < 34; t++) {
        if (!waits[t]) continue;
        const copies = [h.unseen[t] - B(h.unseenRed[t]), B(h.unseenRed[t])];
        for (let red = 0; red < 2; red++) {
          const base = scores[t][stance][method][red][0];
          if (!(base > 0)) continue;
          for (const from of method === 0 ? [1, 2] : [0]) {
            const w = copies[red]; if (!w) continue;
            const delta = settle(base, 0, from, r[DEALER], r[HONBA]);
            const after = s.scores.map((x, i) => x + delta[i] - (i === 0 ? 1000 * D : 0) + (i === 0 ? 1000 * (r[KYOTAKU] + D) : 0));
            const ends = finished(after, r), rank = ranks(after, r[OBSERVER])[0];
            tw += w; endsW += w * B(ends); utilW += w * [1, 0, -1][rank] * B(ends); ptsW += w * (after[0] - s.scores[0]);
          }
        }
      }
      const den = tw === 0 ? 1 : tw;
      let v = tw ? [endsW / den, Math.fround(utilW) / den, Math.fround(ptsW) / den] : [0, 0, 0];
      if (method === 0 && ronBlocked) v = [0, 0, 0];
      res.push(...v);
    }
    let live = 0; for (let t = 0; t < 34; t++) if (waits[t]) live += h.unseen[t];
    return [1, live, ...res];
  }
  function winFacts(s, h, kind) {
    const r = s.round, tsumo = kind === 7, tile = r[LAST_TILE];
    const counts = s.hand.map((v, t) => v + B(t === tile && !tsumo)), m = s.melds[0], fixed = meldsCount(m);
    const red = [0, 1, 2].map(i => !!s.hand_red[i] || m.some(x => x[4] > 0 && fdiv(x[1], 9) === i && x[0] >= 0) || (FIVES[i] === tile && r[LAST_RED] !== 0 && !tsumo));
    const source = (r[LAST] === 3 && r[KAN_KIND] === 1) ? 2 : r[RINSHAN] !== 0 ? 1 : r[WALL] === 0 ? 3 : 0;
    const [base, han, fu, yakuman] = scoreCompleted(counts, m, tile, h.dora, red, 27 + mod(-r[DEALER], 3), 27 + fdiv(r[KYOKU], 3), s.riichi[0],
      { ippatsu: s.ippatsu[0], source, firstDraw: h.discards[0] === 0 && !h.callMade && !h.nuki.some(Boolean), T: T3.score, nuki: h.nuki[0] })[1][tsumo ? 1 : 0][0];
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
    if (!tsumo && pao === from) pao = -1;
    let pay = settle(base, 0, from, r[DEALER], r[HONBA]);
    const gain = pay[0], ronBase = ceil100(base * (r[DEALER] === 0 ? 6 : 4));
    if (pao >= 0) {
      if (tsumo || pao === from) pay = [0, 1, 2].map(i => i === 0 ? gain : i === pao ? -gain : 0);
      else pay = [0, 1, 2].map(i => i === 0 ? gain : i === pao ? -fdiv(ronBase, 2) - r[HONBA] * 200 : i === from ? -fdiv(ronBase, 2) : 0);
    }
    const after = s.scores.map((x, i) => x + pay[i]); after[0] += r[KYOTAKU] * 1000;
    const ends = finished(after, r), rank = ranks(after, r[OBSERVER])[0];
    const exact = [B(ends), ends ? [1, 0, -1][rank] : 0, ...[0, 1, 2].map(i => B(i === rank)),
      Math.fround((after[0] - s.scores[0]) / 10000), B(r[DEALER] === 0 && !ends), B(pao >= 0), B(s.riichi[0] !== 0)];
    const fuCode = fu > 110 ? 11 : fu === 20 ? 1 : fu === 25 ? 2 : fdiv(fu, 10);
    return { exact, category: [Math.min(han, 13), fuCode, yakuman, s.riichi[0] !== 0 ? 1 + h.indicator.filter(Boolean).length : 0] };
  }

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
    const nuki = h.nuki[0] + B(kind === 11);
    let dora = nuki * (1 + h.dora[30]); for (let t = 0; t < 34; t++) dora += (c[t] + fixed[t]) * h.dora[t]; dora += ownedRed.filter(Boolean).length;
    const meldN = m.filter(x => x[0] >= 0).length;
    const an = analyze(c, meldN, fixed, h.unseen, nuki);
    const d = an.d, ukeire = an.improving.map(v => v && !terminal), waits = an.waits.map(v => v && !terminal);
    const river = h.river[0].map((v, t) => v || t === discarded);
    const riichi = s.riichi[0] !== 0, temp = s.round[TEMPORARY] !== 0;
    const response = s.round[KIND] === 1 || s.round[KIND] === 2 || s.round[KIND] === 4;
    const offered = response && h.currentWaits[Math.max(s.round[LAST_TILE], 0)];
    const tsumoLegal = s.legal.some((a, i) => a[0] === 7 && i < s.legal_count);
    const passed = temp || offered || (riichi && tsumoLegal && kind === 11);
    const furiten = waits.some((w, t) => w && river[t]) ? 1 : discarded >= 0 ? (riichi && temp ? 3 : 0) : (passed ? (riichi ? 3 : 2) : 0);
    const declares = kind === 6;
    const trRiichi = declares ? (h.discards[0] === 0 && !h.callMade && !h.nuki.some(Boolean) ? 2 : 1) : s.riichi[0];
    const stance = B(trRiichi !== 0);
    const seatWind = 27 + mod(-s.round[DEALER], 3), roundWind = 27 + fdiv(s.round[KYOKU], 3);
    const Z = [0, 0, 0, 0], zero = [[[Z, Z], [Z, Z]], [[Z, Z], [Z, Z]]];
    const scores = [];
    for (let t = 0; t < 34; t++) {
      if (!waits[t]) { scores.push(zero); continue; }
      const cc = c.slice(); cc[t]++;
      scores.push(scoreCompleted(cc, m, t, h.dora, ownedRed, seatWind, roundWind, trRiichi, { T: T3.score, nuki }));
    }
    const block = furiten === 1 || furiten === 3;
    let exact = new Array(8).fill(0), delta = new Array(6).fill(0);
    if (waits.some(Boolean)) {
      const ex = projectWaits(s, h, scores, waits, declares, block, stance), dm = projectWaits(s, h, scores, waits, false, block, 0);
      const div = [1, 16, 1, 1, 10000, 1, 1, 10000], dv = [1, 1, 10000, 1, 1, 10000];
      exact = ex.map((v, i) => Math.fround(v / div[i]));
      delta = dv.map((x, i) => declares ? Math.fround((ex[2 + i] - dm[2 + i]) / x) : 0);
    }
    const liveYaku = [0, 0];
    for (let t = 0; t < 34; t++) if (waits[t]) for (let mt = 0; mt < 2; mt++) if (scores[t][0][mt][0][0] > 0) liveYaku[mt] += h.unseen[t];
    let win = { exact: new Array(9).fill(0), category: [0, 0, 0, 0] };
    if (kind === 7 || kind === 8) win = winFacts(s, h, kind);
    const canon = t => canonTile(h, t);
    const category = [kind > 1 ? kind : kind + 1, canon(kind === 11 ? 30 : chosen[1]) + 1, chosen[2] + 1, isCall ? canon(discarded) + 1 : 0, B(isCall && discardRed), B(menzen),
      terminal ? 0 : d[0] + 1, terminal ? 0 : d[1] + 1, terminal || meldN > 0 ? 0 : d[2] + 1, terminal || meldN > 0 ? 0 : d[3] + 1,
      ukeire.filter(Boolean).length, waits.filter(Boolean).length, terminal ? 0 : furiten, dora, ...win.category];
    let scalar = [an.live / 27, ...an.hits, liveYaku[0] / 16, liveYaku[1] / 16].map(bf16);
    if (terminal) scalar = scalar.map(() => 0);
    const tileCodes = [];
    for (let t = 0; t < 34; t++) {
      const rb = scores[t][stance][0][0][0], rh = scores[t][stance][0][0][1];
      const wc = rb > 0 ? (rh === 0 || rh >= 6 ? 4 : rh >= 3 ? 3 : 2) : (scores[t][stance][1][0][0] > 0 ? 1 : 0);
      tileCodes.push(7 + (((c[t] * 2 + B(ukeire[t])) * 5 + (waits[t] ? wc : 0)) * 2 + B(t === discarded)));
    }
    const src = ((kind >= 1 && kind <= 3) || kind === 8) ? s.round[LAST_SEAT] : -1;
    const codes = [0, ...[0, 1, 2].map(i => 1 + 2 * i + B(i === src)), ...h.physical.map(p => tileCodes[p])];
    return { category, scalar, codes, exact, delta, win: win.exact, shanten: d[0], live: an.live };
  }

  // 三麻の関係表 (圧縮した 27 種類の牌どうし)
  const TREL3 = PHYSICAL.map(q => PHYSICAL.map(k => {
    const d = k - q;
    return q === k ? 0 : (q < 27 && k < 27) ? (fdiv(q, 9) === fdiv(k, 9) ? (d < 0 ? d + 9 : d + 8) : (q % 9 === k % 9 ? 17 : 18)) :
      (q < 27 || k < 27) ? 22 : (q < 31 && k < 31) ? 19 : (q >= 31 && k >= 31) ? 20 : 21;
  }));

  function tokenize(s, V) {
    const r = s.round, h = history(s), p = h.physical, NE = s.events.length;
    const fixed0 = meldsCount(s.melds[0]), meldN0 = s.melds[0].filter(m => m[0] >= 0).length;
    const cur = analyze(s.hand, meldN0, fixed0, h.unseen, h.nuki[0]);
    const thirteen = s.hand.reduce((a, b) => a + b, 0) + 3 * meldN0 === 13;
    const curU = cur.improving.map(v => v && thirteen), curW = cur.waits.map(v => v && thirteen);
    h.currentWaits = curW;
    const riichi = s.riichi[0] !== 0, response = r[KIND] === 1 || r[KIND] === 2 || r[KIND] === 4;
    const ahead = response ? mod(-r[LAST_SEAT], 3) : 3, wall = r[WALL] - B(r[KIND] === 2 || r[KIND] === 4);
    const draws = wall < ahead ? 0 : fdiv(wall - ahead, 3) + 1;
    const west = r[KYOKU] >= 5 && r[KYOKU] < 8 && Math.max(...s.scores) < 40000;
    const roundCat = [r[KIND] + 1, fdiv(r[KYOKU], 3) + 1, r[KYOKU] + 1, Math.min(r[HONBA], 16), Math.min(r[KYOTAKU], 16), draws, h.kans, B(r[WALL] === 0),
      B(h.firstCycle), B(h.callMade), B(west), B(curW.some((w, t) => w && h.river[0][t])), B(r[TEMPORARY] !== 0 && !riichi), B(r[TEMPORARY] !== 0 && riichi),
      r[LAST], r[LAST_SEAT] + 1, canonTile(h, r[LAST_TILE]) + 1, r[LAST_RED], r[RINSHAN], r[KAN_KIND] + 1, r[DEFERRED]];
    const handRed = new Array(34).fill(0); FIVES.forEach((f, i) => { handRed[f] = B(s.hand_red[i]); });
    const drawn = r[LAST] === 1 && r[LAST_SEAT] === 0 ? r[LAST_TILE] : -1;
    const seatWind = [0, 1, 2].map(i => 27 + mod(i - r[DEALER], 3));
    const tileCat = [];
    for (let i = 0; i < 27; i++) {
      const t = p[i];
      const yakuhai = t >= 31 ? [1, 1, 1] : seatWind.map(w => B(t === w) + B(t === 27 + fdiv(r[KYOKU], 3)));
      tileCat.push([i + 1, s.hand[t], handRed[t], B(t === drawn), h.visible[t], h.unseen[t], h.dora[t] + B(t === 30), B(h.unseenRed[t]), B(h.river[0][t]),
        h.safety[1][t], h.safety[2][t], ...yakuhai, B(curW[t]), B(curU[t])]);
    }
    const eventCat = [], eventRel = [];
    for (let q = 0; q < NE; q++) {
      const [kind, author, tile, red, tsumogiri, rdecl, called, calledTile, source, aka] = h.events[q];
      if (!h.valid[q]) { eventCat.push(new Array(12).fill(0)); eventRel.push(new Array(8).fill(0)); continue; }
      const isD = h.discard[q], isI = h.indicator[q], isM = h.meld[q], decl = h.declaration[Math.max(author, 0)];
      eventCat.push([kind === 7 ? 6 : kind === 6 ? 7 : kind > 1 ? kind : kind + 1, isI ? 0 : author + 1, canonTile(h, tile) + 1, isD ? red : 0, isD ? tsumogiri : 0, isD ? rdecl : 0,
        isD ? called + 1 : 0, isM ? canonTile(h, calledTile) + 1 : 0, isM ? source + 1 : 0, isM ? aka + 1 : 0, isD ? h.discardIndex[q] + 1 : 0, B(!isI && decl >= 0 && decl < q)]);
      eventRel.push([canonTile(h, tile) + 1, isI ? 0 : author + 1, q + 1, isI ? 0 : decl + 1, isI ? 0 : h.lastDiscard[Math.max(author, 0)] + 1, h.link[q] + 1, 0, 0]);
    }
    const rel = [[0, 0, s.event_count + 1, 0, 0, 0, 0, 0]];
    for (let i = 0; i < 3; i++) rel.push([0, i + 1, 0, h.declaration[i] + 1, h.lastDiscard[i] + 1, 0, 0, 0]);
    for (let i = 0; i < 27; i++) rel.push([i + 1, 0, 0, 0, 0, 0, h.safety[1][p[i]], h.safety[2][p[i]]]);
    rel.push(...eventRel);
    const lay = layout(s, V), T = lay.count, A = s.legal.length;
    const TC = new Float64Array(T * 18), TS = new Float64Array(T * 6), TCode = new Int32Array(T * 31), DE = new Float64Array(T * 8);
    const shanten = new Array(T).fill(0), live = new Array(T).fill(0), delta = [], win = [];
    for (let t = 0; t < T; t++) {
      const tr = transition(s, h, s.legal[lay.trans[t].action], lay.trans[t].callDiscard);
      TC.set(tr.category, t * 18); TS.set(tr.scalar, t * 6); TCode.set(tr.codes, t * 31); DE.set(tr.exact, t * 8);
      shanten[t] = tr.shanten; live[t] = tr.live; delta.push(tr.delta); win.push(tr.win);
    }
    const AE = new Float64Array(A * 9);
    for (let a = 0; a < A; a++) {
      if (!lay.actionMask[a]) continue;
      const f = lay.columns[a][1]; if (f >= T) continue;
      AE.set(s.legal[a][0] === 6 ? [...delta[f], 0, 0, 0] : win[f], a * 9);
    }
    const f64 = a => Float64Array.from(a.flat());
    return {
      ROUND_CATEGORY: f64(roundCat), ROUND_SCALAR: f64([bf16(r[WALL] / 55)]),
      SEAT_CATEGORY: f64(seatFacts(s, h)),
      SEAT_SCALAR: f64(s.scores.map(x => [bf16(x / 100000), bf16((x - s.scores[0]) / 10000)])),
      TILE_CATEGORY: f64(tileCat), EVENT_CATEGORY: f64(eventCat),
      EVENT_SCALAR: f64(Array.from({ length: NE }, (_, q) => [h.valid[q] ? bf16((s.event_count - 1 - q) / 96) : 0])),
      RELATION: Int32Array.from(rel.flat()),
      RELATION_CODES: relationCodes(rel, V, TREL3),
      TOKEN_MASK: Uint8Array.from({ length: V.fixed + NE }, (_, i) => B(i < V.fixed + s.event_count)),
      TRANSITION_CATEGORY: TC, TRANSITION_SCALAR: TS, TRANSITION_CODE: TCode, DISCARD_EXACT: DE,
      TRANSITION_MASK: Uint8Array.from({ length: T }, () => 1),
      ACTION_COLUMN: Int32Array.from(lay.columns.flat()), ACTION_EXACT: AE, ACTION_MASK: Uint8Array.from(lay.actionMask.map(B)),
      ROW_COLUMN: Int32Array.from([0, s.event_count, 0, s.legal_count, 0, T, r[KIND]]),
      PRIOR: Float64Array.from(prior(s, lay.columns, shanten, live)),
    };
  }
  // 選んだ打牌に「ツモ切り」の同じ牌があれば、そちらを打つ (本家の TwinDiscard と同じ)
  function playedIndex(s, chosen) {
    const L = s.legal, a = L[chosen], isRed = x => x[2] === 2 || x[2] === 4;
    if (!(a[0] === 0 || a[0] === 6)) return chosen;
    for (let i = 0; i < s.legal_count; i++) { const b = L[i]; if (b[0] === a[0] && b[1] === a[1] && isRed(b) === isRed(a) && (b[2] === 3 || b[2] === 4)) return i; }
    return chosen;
  }

  const api = { loadTables, tokenize, history, distance, analyze, playedIndex, PHYSICAL };
  if (typeof module !== 'undefined') module.exports = api; else root.EpsilonTokenizer3P = api;
})(typeof self !== 'undefined' ? self : this);

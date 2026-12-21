// Epsilon-Prism のニューラルネット (推論のみ) を JavaScript に移したもの。
// 元: EpsilonJAX epsilonjax/model.py (nanomena, GPL-3.0-only)。さらに元は KoutaChan/Epsilon (GPL-3.0) の
// TokenEmbedding / FieldPack / EncoderLayer / CandidateLayer / DiscardValue / ValueGraphHead / Greedy。
// 重み (MIT, KoutaChan) は w4p.bin (float32 を並べたもの) + w4p.json (名前 → [形, 位置])。
// SPDX-License-Identifier: GPL-3.0-only
(function (root) {
  'use strict';

  const SCHEMA = {
    EVENT: { embedded: [0, 1, 2, 6, 7, 8, 9, 10], flags: [3, 4, 5, 11], offsets: [0, 8, 13, 54, 59, 94, 99, 104] },
    ROUND: { embedded: [0, 1, 2, 3, 4, 5, 6, 14, 15, 16, 19], flags: [7, 8, 9, 10, 11, 12, 13, 17, 18, 20], offsets: [0, 5, 10, 23, 40, 57, 76, 95, 99, 104, 143] },
    SEAT: { embedded: [0, 1, 2, 3, 7, 8, 9, 10, 11, 14, 16, 17, 18, 19, 20], flags: [4, 5, 6, 12, 13, 15], offsets: [0, 5, 10, 15, 25, 30, 35, 122, 128, 137, 163, 178, 193, 208, 223] },
    TILE: { embedded: [0, 1, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15], flags: [2, 3, 7, 8, 16, 17], offsets: [0, 35, 44, 49, 54, 63, 67, 71, 75, 78, 81, 84] },
    TRANSITION: { embedded: [0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17], flags: [4, 5], offsets: [0, 12, 47, 53, 92, 100, 110, 118, 133, 168, 182, 186, 210, 224, 236, 249] },
  };
  // 三人麻雀 (u3-v413) の分類の幅。埋め込みにする列と、0/1 のまま使う列 (flags) に分ける
  function pack3(vocab, flags) {
    const offsets = []; let o = 0; for (const w of vocab) { offsets.push(o); o += w; }
    const embedded = vocab.map((_, i) => i).filter(i => !flags.includes(i));
    return { embedded, flags, offsets: embedded.map(i => offsets[i]) };
  }
  const SCHEMA_3P = {
    ROUND: pack3([6, 4, 10, 17, 17, 20, 5, 2, 2, 2, 2, 2, 2, 2, 5, 4, 28, 2, 2, 4, 2], [7, 8, 9, 10, 11, 12, 13, 17, 18, 20]),
    SEAT: pack3([4, 4, 4, 4, 2, 2, 2, 5, 5, 5, 68, 6, 5, 2, 27, 2, 15, 15, 15, 15, 15], [4, 5, 6, 13, 15]),
    TILE: pack3([28, 5, 2, 2, 5, 5, 6, 2, 2, 4, 4, 3, 3, 3, 2, 2], [2, 3, 7, 8, 14, 15]),
    EVENT: pack3([8, 4, 28, 2, 2, 2, 4, 28, 4, 5, 68, 2], [3, 4, 5, 11]),
    TRANSITION: pack3([12, 28, 6, 28, 2, 2, 8, 10, 8, 15, 28, 14, 4, 27, 14, 12, 13, 6], [4, 5]),
  };
  const V760 = { name: 'v760', schema: SCHEMA, seats: 4, tiles: 34, depth: 2, roles: 8, turnRoles: [3, 4, 6], typed: false, tileW: 18, exactW: 10, candidateCodes: 109 };
  const PRISM_3P = { name: '3p-v413', schema: SCHEMA_3P, seats: 3, tiles: 27, depth: 3, roles: 9, turnRoles: [3, 4, 6, 7], typed: true, tileW: 16, exactW: 9, candidateCodes: 107,
    physical: [0, ...Array.from({ length: 26 }, (_, i) => 8 + i)] };
  for (const V of [V760, PRISM_3P]) { V.context = 1 + V.seats; V.fixed = V.context + V.tiles; }

  // ---- 重み ----
  // index: { 'block.name': [shape, offset] }、data: Float32Array
  function params(index, data) {
    const P = {};
    for (const k in index) { const [shape, off] = index[k]; const n = shape.reduce((a, b) => a * b, 1); P[k] = { shape, a: data.subarray(off, off + n) }; }
    return P;
  }

  // ---- 基本の計算 (行列は行優先の Float64Array / Float32Array) ----
  // x[n,i] · W[o,i]^T + b[o] → [n,o]
  function linear(x, n, I, W, b) {
    const O = W.shape[0], w = W.a, out = new Float64Array(n * O), bb = b ? b.a : null;
    for (let r = 0; r < n; r++) {
      const xo = r * I, oo = r * O;
      for (let o = 0; o < O; o++) {
        let s = 0; const wo = o * I;
        for (let i = 0; i < I; i++) s += x[xo + i] * w[wo + i];
        out[oo + o] = bb ? s + bb[o] : s;
      }
    }
    return out;
  }
  function norm(x, n, D, g) {
    const out = new Float64Array(n * D), ga = g.a;
    for (let r = 0; r < n; r++) {
      let ss = 0; for (let i = 0; i < D; i++) { const v = x[r * D + i]; ss += v * v; }
      const k = 1 / Math.sqrt(ss / D + 1e-5);
      for (let i = 0; i < D; i++) out[r * D + i] = x[r * D + i] * k * ga[i];
    }
    return out;
  }
  const silu = v => v / (1 + Math.exp(-v));
  function ffn(x, n, p, pre) {
    const D = 256;
    const nm = pre ? p[pre + 'Norm'] : p.ffnNorm, up = pre ? pre + 'Up' : 'up', down = pre ? pre + 'Down' : 'down';
    const h = linear(norm(x, n, D, nm), n, D, p[up], p[up + 'Bias']);
    for (let i = 0; i < h.length; i++) h[i] = silu(h[i]);
    const H = p[up].shape[0], d = linear(h, n, H, p[down], p[down + 'Bias']);
    const out = new Float64Array(n * D); for (let i = 0; i < out.length; i++) out[i] = x[i] + d[i];
    return out;
  }
  // 分類の数字を埋め込み表で引いて、フラグ・スカラーとつなげる
  function pack(cat, n, W, table, kind, scalars, V) {
    const L = V.schema[kind], D = table.shape[1], t = table.a;
    const width = L.embedded.length * D + L.flags.length + scalars.reduce((a, s) => a + s.w, 0);
    const out = new Float64Array(n * width);
    for (let r = 0; r < n; r++) {
      let o = r * width;
      for (let j = 0; j < L.embedded.length; j++) { const id = cat[r * W + L.embedded[j]] + L.offsets[j]; for (let d = 0; d < D; d++) out[o++] = t[id * D + d]; }
      for (const f of L.flags) out[o++] = cat[r * W + f];
      for (const s of scalars) for (let k = 0; k < s.w; k++) out[o++] = s.a[r * s.w + k];
    }
    return { x: out, width };
  }

  // ---- 自己注意 (関係の符号つき) ----
  // codes[N*N*2] (int16 の 2 語)、table[112,8]
  function encoder(tok, N, mask, codes, p, Q, typedContext) {
    const D = 256, H = 8, HD = 16;
    const nrm = norm(tok, N, D, p.attentionNorm);
    const qkv = p.qkv.a, qb = p.qkvBias.a;
    const Wq = { shape: [128, D], a: qkv.subarray(0, 128 * D) }, Bq = { a: qb.subarray(0, 128) };
    const Wm = { shape: [256, D], a: qkv.subarray(128 * D) }, Bm = { a: qb.subarray(128) };
    const q = linear(nrm, Q, D, Wq, Bq), mem = linear(nrm, N, D, Wm, Bm);
    const rel = p.relation.a, att = new Float64Array(Q * 128), lg = new Float64Array(N);
    for (let i = 0; i < Q; i++) {
      // この行の関係バイアス (7 区分の 4 ビット) を先に全頭ぶん引く
      const bias = new Float64Array(N * H);
      for (let j = 0; j < N; j++) {
        const c = (i * N + j) * 2, w0 = codes[c] & 0xffff, w1 = codes[c + 1] & 0xffff;
        for (let seg = 0; seg < 7; seg++) {
          const word = seg < 4 ? w0 : w1, idx = 16 * seg + ((word >> (4 * (seg % 4))) & 15);
          for (let h = 0; h < H; h++) bias[j * H + h] += rel[idx * H + h];
        }
      }
      for (let h = 0; h < H; h++) {
        let mx = -Infinity;
        for (let j = 0; j < N; j++) {
          if (!mask[j]) { lg[j] = -Infinity; continue; }
          let s = 0; for (let d = 0; d < HD; d++) s += q[i * 128 + h * HD + d] * mem[j * 256 + h * HD + d];
          lg[j] = s * 0.25 + bias[j * H + h]; if (lg[j] > mx) mx = lg[j];
        }
        let z = 0; for (let j = 0; j < N; j++) { lg[j] = mask[j] ? Math.exp(lg[j] - mx) : 0; z += lg[j]; }
        for (let j = 0; j < N; j++) {
          if (!lg[j]) continue; const pj = lg[j] / z;
          for (let d = 0; d < HD; d++) att[i * 128 + h * HD + d] += pj * mem[j * 256 + 128 + h * HD + d];
        }
      }
    }
    const o = linear(att, Q, 128, p.output, p.outputBias), res = new Float64Array(Q * D);
    for (let i = 0; i < Q * D; i++) res[i] = tok[i] + o[i];
    if (!typedContext) return ffn(res, Q, p, '');
    // 三人麻雀: 場と席のトークン (context) と牌のトークン (tile) で別の FFN
    const C = typedContext, out = new Float64Array(Q * D);
    out.set(ffn(res.subarray(0, C * D), C, p, 'context'), 0);
    out.set(ffn(res.subarray(C * D), Q - C, p, 'tile'), C * D);
    return out;
  }

  // ---- 候補 (打牌などの行動ごとの遷移) ----
  function candidate(states, B, p, T, V) {
    const D = 256, H = 8, HD = 16, F = V.fixed, TW = 18;
    const cat = B.TRANSITION_CATEGORY;
    const pk = pack(cat, T, TW, p.table, 'TRANSITION', [{ a: B.TRANSITION_SCALAR, w: 6 }, { a: B.DISCARD_EXACT, w: 8 }], V);
    const tileStates = new Float64Array(T * D);
    for (let t = 0; t < T; t++) {
      const tile = cat[t * TW + 3] > 0 ? cat[t * TW + 3] : cat[t * TW + 1];
      if (tile > 0) for (let d = 0; d < D; d++) tileStates[t * D + d] = states[(V.seats + tile) * D + d];
    }
    const start = linear(pk.x, T, pk.width, p.project, p.projectBias), te = linear(tileStates, T, D, p.tileEntry, null);
    for (let i = 0; i < start.length; i++) start[i] += te[i];
    const q = linear(norm(start, T, D, p.queryNorm), T, D, p.query, p.queryBias);
    const mem = linear(states, F, D, p.keyValue, p.keyValueBias);
    const ck = p.codeKey.a, cv = p.codeValue.a, codes = B.TRANSITION_CODE;
    const att = new Float64Array(T * 128), lg = new Float64Array(F);
    for (let t = 0; t < T; t++) for (let h = 0; h < H; h++) {
      let mx = -Infinity;
      for (let j = 0; j < F; j++) {
        const c = codes[t * F + j]; let s = 0;
        for (let d = 0; d < HD; d++) { const qq = q[t * 128 + h * HD + d]; s += qq * (mem[j * 256 + h * HD + d] + ck[c * 128 + h * HD + d]); }
        lg[j] = s * 0.25; if (lg[j] > mx) mx = lg[j];
      }
      let z = 0; for (let j = 0; j < F; j++) { lg[j] = Math.exp(lg[j] - mx); z += lg[j]; }
      for (let j = 0; j < F; j++) {
        const pj = lg[j] / z, c = codes[t * F + j];
        for (let d = 0; d < HD; d++) att[t * 128 + h * HD + d] += pj * (mem[j * 256 + 128 + h * HD + d] + cv[c * 128 + h * HD + d]);
      }
    }
    const o = linear(att, T, 128, p.output, p.outputBias);
    for (let i = 0; i < start.length; i++) start[i] += o[i];
    return ffn(start, T, p, '');
  }

  // 三人麻雀: 候補から、場の状態と 1 層目の出来事をもう一度読む (注意だけの層)
  const TRELS = {};
  function tileRelations(V) {
    if (TRELS[V.name]) return TRELS[V.name];
    const t = V.physical, R = [];
    for (const q of t) R.push(t.map(k => {
      const d = k - q;
      return q === k ? 0 : (q < 27 && k < 27) ? (Math.floor(q / 9) === Math.floor(k / 9) ? (d < 0 ? d + 9 : d + 8) : (q % 9 === k % 9 ? 17 : 18)) :
        (q < 27 || k < 27) ? 22 : (q < 31 && k < 31) ? 19 : (q >= 31 && k >= 31) ? 20 : 21;
    }));
    return (TRELS[V.name] = R);
  }
  function reread(start, states, events, B, p, T, NE, V) {
    const D = 256, H = 8, HD = 16, F = V.fixed, K = F + NE;
    const q = linear(norm(start, T, D, p.queryNorm), T, D, p.query, p.queryBias);
    const keys = new Float64Array(K * D); keys.set(states, 0); keys.set(norm(events, NE, D, p.eventNorm), F * D);
    const mem = linear(keys, K, D, p.keyValue, p.keyValueBias);
    const cat = B.TRANSITION_CATEGORY, TW = 18, rel = tileRelations(V), RW = 8;
    const ck = p.codeKey.a, cv = p.codeValue.a, rows = p.codeKey.shape[0]; // rows (=131) 番目は 0 の行
    const evTile = j => B.RELATION[(F + j) * RW];
    const att = new Float64Array(T * 128), lg = new Float64Array(K), code = new Int32Array(K);
    for (let t = 0; t < T; t++) {
      const disc = cat[t * TW + 3] > 0 ? cat[t * TW + 3] : cat[t * TW + 1];
      for (let j = 0; j < F; j++) code[j] = B.TRANSITION_CODE[t * F + j];
      for (let j = 0; j < NE; j++) {
        if (!B.TOKEN_MASK[F + j]) { code[F + j] = rows; continue; }
        const et = evTile(j);
        code[F + j] = disc > 0 && et > 0 ? V.candidateCodes + 1 + rel[Math.max(disc - 1, 0)][Math.max(et - 1, 0)] : V.candidateCodes;
      }
      for (let h = 0; h < H; h++) {
        let mx = -Infinity;
        for (let j = 0; j < K; j++) {
          if (!B.TOKEN_MASK[j]) { lg[j] = -Infinity; continue; }
          const c = code[j]; let s = 0;
          for (let d = 0; d < HD; d++) { const kk = mem[j * 256 + h * HD + d] + (c < rows ? ck[c * 128 + h * HD + d] : 0); s += q[t * 128 + h * HD + d] * kk; }
          lg[j] = s * 0.25; if (lg[j] > mx) mx = lg[j];
        }
        let z = 0; for (let j = 0; j < K; j++) { lg[j] = B.TOKEN_MASK[j] ? Math.exp(lg[j] - mx) : 0; z += lg[j]; }
        for (let j = 0; j < K; j++) {
          if (!lg[j]) continue; const pj = lg[j] / z, c = code[j];
          for (let d = 0; d < HD; d++) att[t * 128 + h * HD + d] += pj * (mem[j * 256 + 128 + h * HD + d] + (c < rows ? cv[c * 128 + h * HD + d] : 0));
        }
      }
    }
    const o = linear(att, T, 128, p.output, p.outputBias), out = new Float64Array(T * D);
    for (let i = 0; i < out.length; i++) out[i] = start[i] + o[i];
    return out;
  }

  // 重み付き平均 (softmax(B/0.01))。対象がなければ 0
  function aggregate(z, values, mask, T, D) {
    const out = new Float64Array(D); let mx = -Infinity, any = false;
    for (let t = 0; t < T; t++) if (mask[t]) { any = true; if (values[t] / 0.01 > mx) mx = values[t] / 0.01; }
    if (!any) return out;
    let s = 0; const w = new Float64Array(T);
    for (let t = 0; t < T; t++) if (mask[t]) { w[t] = Math.exp(values[t] / 0.01 - mx); s += w[t]; }
    for (let t = 0; t < T; t++) if (w[t]) { const k = w[t] / s; for (let d = 0; d < D; d++) out[d] += k * z[t * D + d]; }
    return out;
  }

  function valueHead(P, B, z, states, T, V) {
    const D = 256, A = B.ACTION_MASK.length;
    const p = k => P['discardValue.' + k];
    const u = linear(norm(z, T, D, p('norm')), T, D, p('hidden'), p('hiddenBias')), DH = p('hidden').shape[0], EW = V.exactW;
    const outW = p('output').a, ex = p('exact').a, values = new Float64Array(T);
    for (let t = 0; t < T; t++) {
      let s = 0; for (let d = 0; d < DH; d++) s += silu(u[t * DH + d]) * outW[d];
      for (let e = 0; e < 8; e++) s += B.DISCARD_EXACT[t * 8 + e] * ex[e];
      values[t] = s;
    }
    const col = B.ACTION_COLUMN, am = B.ACTION_MASK, tm = B.TRANSITION_MASK;
    const C = (a, k) => col[a * 6 + k];
    const role = [], first = [], count = [];
    for (let a = 0; a < A; a++) { role[a] = C(a, 3); const rep = C(a, 5); first[a] = C(rep, 1); count[a] = C(rep, 2); }
    const isTurn = r => V.turnRoles.includes(r);
    const discardMask = new Uint8Array(T);
    for (let a = 0; a < A; a++) if (role[a] === 0 && C(a, 5) === a && am[a] && first[a] < T) discardMask[first[a]] = 1;
    const bar = aggregate(z, values, discardMask, T, D);
    const g = k => P['gates.' + k];
    const gn = g('norm'), states0 = states.subarray(0, D);
    const kindOff = g('kindOffset').a, exP = g('exactProjection').a, gOut = g('output').a, gOutB = g('outputBias').a, exOut = g('exactOutput').a;
    const scores = new Float64Array(A), delta = new Float64Array(A), baseFirst = [];
    const gin = new Float64Array(A * 768);
    for (let a = 0; a < A; a++) {
      const mem = new Uint8Array(T);
      if (am[a]) for (let t = first[a]; t < first[a] + count[a] && t < T; t++) if (tm[t]) mem[t] = 1;
      const chosen = aggregate(z, values, mem, T, D);
      const ba = Math.max(C(a, 4), 0); baseFirst[a] = first[ba];
      let base = new Float64Array(D);
      if (isTurn(role[a])) base = bar; else if (baseFirst[a] < T) base = z.slice(baseFirst[a] * D, baseFirst[a] * D + D);
      gin.set(norm(chosen, 1, D, gn), a * 768); gin.set(norm(base, 1, D, gn), a * 768 + D); gin.set(states0, a * 768 + 2 * D);
    }
    const units = linear(gin, A, 768, g('hidden'), g('hiddenBias')), G = g('hidden').shape[0];
    for (let a = 0; a < A; a++) {
      const kind = Math.min(Math.max(role[a] - 1, 0), V.roles - 3), exA = B.ACTION_EXACT.subarray(a * EW, a * EW + EW);
      let s = 0;
      for (let d = 0; d < G; d++) {
        let v = units[a * G + d] + kindOff[kind * G + d];
        for (let e = 0; e < EW; e++) v += exP[(kind * G + d) * EW + e] * exA[e];
        s += silu(v) * gOut[kind * G + d];
      }
      s += gOutB[kind]; for (let e = 0; e < EW; e++) s += exA[e] * exOut[kind * EW + e];
      delta[a] = s;
    }
    let peak = -1e30, anyPivot = false;
    for (let a = 0; a < A; a++) {
      let s = 0;
      if (role[a] === 0) s += values[first[a]] || 0;
      if (role[a] === 1) s += (values[baseFirst[a]] || 0) + delta[a];
      if (role[a] === 2 || role[a] === 5) s += delta[a];
      scores[a] = s;
      if ((role[a] === 0 || role[a] === 1) && am[a]) { anyPivot = true; if (s > peak) peak = s; }
    }
    if (!anyPivot) peak = 0;
    for (let a = 0; a < A; a++) { if (isTurn(role[a])) scores[a] += peak + delta[a]; if (!am[a]) scores[a] = 0; }
    return scores;
  }

  function greedy(scores, prior, mask) {
    let best = 0;
    for (let c = 1; c < scores.length; c++) {
      const ss = scores[c] === scores[best], sp = prior[c] === prior[best];
      const higher = ss ? (prior[c] > prior[best] || (sp && c < best)) : scores[c] > scores[best];
      if (mask[c] && higher) best = c;
    }
    return best;
  }

  // B: tokenizer の出力 (平らな配列)。transitions は実際に使う数 (ROW_COLUMN[5]) だけ計算する
  function forward(P, B, V = V760) {
    const D = 256, F = V.fixed, NE = B.EVENT_CATEGORY.length / 12, N = F + NE;
    const tok = new Float64Array(N * D);
    let row = 0;
    const emb = (kind, sfx, cat, n, W, scal) => {
      const pk = pack(cat, n, W, P['stateEmbedding.table' + sfx], kind, scal, V);
      const e = linear(pk.x, n, pk.width, P['stateEmbedding.project' + sfx], P['stateEmbedding.project' + sfx + 'Bias']);
      if (kind === 'EVENT') for (let r = 0; r < n; r++) if (!B.TOKEN_MASK[F + r]) e.fill(0, r * D, r * D + D);
      tok.set(e, row * D); row += n;
    };
    emb('ROUND', 'G', B.ROUND_CATEGORY, 1, 21, [{ a: B.ROUND_SCALAR, w: 1 }]);
    emb('SEAT', 'P', B.SEAT_CATEGORY, V.seats, 21, [{ a: B.SEAT_SCALAR, w: 2 }]);
    emb('TILE', 'T', B.TILE_CATEGORY, V.tiles, V.tileW, []);
    emb('EVENT', 'E', B.EVENT_CATEGORY, NE, 12, [{ a: B.EVENT_SCALAR, w: 1 }]);
    const blk = name => { const o = {}; const pre = name + '.'; for (const k in P) if (k.startsWith(pre)) o[k.slice(pre.length)] = P[k]; return o; };
    // 全トークンで 1 層目、2 層目は固定トークンだけを問い合わせる
    let t = encoder(tok, N, B.TOKEN_MASK, B.RELATION_CODES, blk('encoder0'), N);
    const events = t.slice(F * D);
    for (let layer = 1; layer < V.depth; layer++) {
      const cur = new Float64Array(N * D); cur.set(t.subarray(0, F * D)); cur.set(events, F * D);
      t = encoder(cur, N, B.TOKEN_MASK, B.RELATION_CODES.subarray(0, F * N * 2), blk('encoder' + layer), F, V.typed ? V.context : 0);
    }
    let states;
    if (V.typed) {
      states = new Float64Array(F * D);
      states.set(norm(t.subarray(0, V.context * D), V.context, D, P['finalNorm.contextGain']), 0);
      states.set(norm(t.subarray(V.context * D, F * D), V.tiles, D, P['finalNorm.tileGain']), V.context * D);
    } else states = norm(t, F, D, P['finalNorm.gain']);
    const T = B.ROW_COLUMN[5];
    let z = candidate(states, B, blk('candidate'), T, V);
    if (V.typed) z = reread(z, states, events, B, blk('reread'), T, NE, V);
    const scores = valueHead(P, B, z, states, T, V);
    return { scores, chosen: greedy(scores, B.PRIOR, B.ACTION_MASK) };
  }

  const api = { forward, params, V760, PRISM_3P, SCHEMA, SCHEMA_3P };
  if (typeof module !== 'undefined') module.exports = api; else root.EpsilonModel = api;
})(typeof self !== 'undefined' ? self : this);

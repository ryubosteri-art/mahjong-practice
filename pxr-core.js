// pxr-mahjong (Shintaro Minami, MIT / 重み CC BY-NC 4.0) をブラウザで動かす中身。
// 特徴量作成は Rust の pxr_rs を wasm にしたもの (pxrw.wasm)、ニューラルネットは ONNX Runtime Web。
// 使い方: const core = await PxrCore.create(ort, files); const k = await core.decide(game, seat, lines, legal, drawn);
(function (root) {
  'use strict';
  const TYPED = { f4: Float32Array, i1: Int8Array, u1: Uint8Array, i2: Int16Array, i4: Int32Array };
  const ORT_T = { float: 'float32', int8: 'int8', uint8: 'uint8', int16: 'int16', int32: 'int32', int64: 'int64' };
  const ROOM = [8, 8, 256, 256]; // 判断・局・イベント・鳴き後の行 (Python の room_for(8, 8) と同じ)
  const SLOTS = 8;
  const NEG = -1e4;

  class PxrCore {
    // files: { wasm: ArrayBuffer, manifest: object, init: ArrayBuffer, start/event/main/calls: ArrayBuffer(onnx) }
    static async create(ort, files, opts = {}) {
      const c = new PxrCore();
      c.ort = ort; c.man = files.manifest;
      const { instance } = await WebAssembly.instantiate(files.wasm, {});
      c.w = instance.exports;
      if (c.w.pxr_init(...ROOM, SLOTS) !== 0) throw new Error('pxr init');
      c.table = JSON.parse(c.str(c.w.pxr_table()));
      const so = Object.assign({ executionProviders: ['wasm'], graphOptimizationLevel: 'all' }, opts.session || {});
      c.s = {};
      for (const k of ['start', 'event', 'main', 'calls']) c.s[k] = await ort.InferenceSession.create(files[k], so);
      const ib = files.init, I = c.man.init;
      c.init = {};
      for (const k of ['P', 'R', 'K', 'V']) {
        const [off, shape] = I[k], n = shape.reduce((a, b) => a * b, 1);
        c.init[k] = new Float32Array(ib.slice(off, off + n * 4));
      }
      c.state = new Map(); // slot -> {P,R,K,V}
      c.stats = { main: 0, event: 0, ms: 0 };
      return c;
    }
    mem() { return new Uint8Array(this.w.memory.buffer); }
    str(n) { if (n < 0) return ''; return new TextDecoder().decode(this.mem().slice(this.w.pxr_out(), this.w.pxr_out() + n)); }
    put(bytes) {
      const p = this.w.pxr_alloc(bytes.length);
      this.mem().set(bytes, p);
      return p;
    }
    // 判断を 1 つ。lines: その席の前回の判断以降の mjai 行 (文字列の配列)、legal: [[type, tile|-1, [consumed]]]
    // 返り値: legal の中で選んだ位置
    // advise=true: 推奨手を見るだけ (人間の席)。合法手ごとのロジットも返し、立直の「次はこの牌を切る」予約は残さない
    async decide(game, seat, lines, legal, drawn, advise = false) {
      const w = this.w, enc = new TextEncoder();
      const ev = enc.encode(lines.join('\n')), lg = enc.encode(JSON.stringify(legal));
      const pe = this.put(ev), pl = this.put(lg);
      const r = Number(w.pxr_add(game, seat, pe, ev.length, pl, lg.length, drawn == null ? -1 : drawn));
      w.pxr_free(pe, ev.length); w.pxr_free(pl, lg.length);
      if (r === -2) throw new Error('pxr add: ' + this.errText());
      let pick = r, logits = null;
      for (;;) {
        const c = w.pxr_collect();
        if (c === -2) throw new Error('pxr collect: ' + this.errText());
        if (c === 0) break;
        const acts = await this.batch();
        if (advise) {
          logits = this.lastLogits[0] ? Array.from(this.lastLogits[0]) : null;
          for (let i = 0; i < acts.length; i++) if (acts[i] >= 37 && acts[i] < 74) acts[i] -= 37; // 立直→同じ牌の打牌として返す
        }
        const pa = this.put(new Uint8Array(new Int32Array(acts).buffer));
        const n = w.pxr_apply(pa, acts.length);
        w.pxr_free(pa, acts.length * 4);
        if (n < 0) throw new Error('pxr apply: ' + this.errText());
        for (const [, place] of JSON.parse(this.str(n))) pick = place;
      }
      if (pick < 0) throw new Error('pxr: no action');
      return advise ? { k: pick, logits } : pick;
    }
    errText() { return this.str(this.w.pxr_out_len()); }
    // バッチの配列を名前で (行数で切った view)
    arrays() {
      const cnt = new Int32Array(this.w.memory.buffer, this.w.pxr_counts(), 6);
      const n = [cnt[0], cnt[1], cnt[2], cnt[3]], fresh = cnt[4];
      const base = this.w.pxr_buf(), buf = this.w.memory.buffer, x = {};
      for (const [name, ty, off, shape, axis] of this.table.arrays) {
        const T = TYPED[ty], rows = name === 'c_fresh' ? fresh : n[axis];
        const inner = shape.slice(1).reduce((a, b) => a * b, 1);
        x[name] = { a: new T(buf, base + off, rows * inner), shape: [rows, ...shape.slice(1)], inner, T };
      }
      return { x, n, fresh };
    }
    rowOf(v, i) { return v.a.slice(i * v.inner, (i + 1) * v.inner); }
    tensor(name, dtype, data, shape) {
      const t = ORT_T[dtype];
      if (t === 'int64') data = BigInt64Array.from(Array.from(data, BigInt));
      else if (t === 'float32' && !(data instanceof Float32Array)) data = Float32Array.from(data);
      else if (t === 'int32' && !(data instanceof Int32Array)) data = Int32Array.from(data);
      return new this.ort.Tensor(t, data, shape);
    }
    feeds(model, get) {
      const out = {};
      for (const [name, dtype, shape] of this.man[model].in) {
        const v = get(name, shape);
        out[name] = this.tensor(name, dtype, v.data, v.shape || shape);
      }
      return out;
    }
    slotState(slot) {
      let st = this.state.get(slot);
      if (!st) { st = { P: this.init.P.slice(), R: this.init.R.slice(), K: this.init.K.slice(), V: this.init.V.slice() }; this.state.set(slot, st); }
      return st;
    }
    async batch() {
      const { x, n, fresh } = this.arrays();
      const t0 = Date.now();
      const slotOf = u => x.c_slots.a[u];
      // 新しい局: 状態を作り直す
      for (let i = 0; i < fresh; i++) {
        const g = x.c_fresh.a[i], st = this.slotState(slotOf(g));
        const r = await this.s.start.run(this.feeds('start', () => ({ data: this.rowOf(x.ctx, g) })));
        st.P = r.p0.data.slice(); st.R = this.init.R.slice(); st.K = this.init.K.slice(); st.V = this.init.V.slice();
      }
      // 新しいイベントで状態を更新 (1 つずつ)
      const GAME_EV = new Set(['ctx', 'n_ci', 'n_kc', 'n_take_step']);
      for (let e = 0; e < n[2]; e++) {
        const u = x.e_row.a[e], st = this.slotState(slotOf(u));
        const r = await this.s.event.run(this.feeds('event', name => {
          if (name in st) return { data: st[name] };
          return { data: this.rowOf(x[name], GAME_EV.has(name) ? u : e) };
        }));
        st.P = r.P2.data.slice(); st.R = r.R2.data.slice(); st.K = r.K2.data.slice(); st.V = r.V2.data.slice();
        this.stats.event++;
      }
      // 判断ごとの本体
      const M = n[0], GAME = new Set(['ctx', 'n_n', 'n_ci', 'n_kc', 'n_taker', 'n_take_step', 'n_dora', 'n_meld_k', 'n_meld_t', 'n_meld_f', 'n_riichi']);
      const o0 = [], tile = [], g = [], ew = [];
      for (let i = 0; i < M; i++) {
        const b = x.rb.a[i], st = this.slotState(slotOf(b));
        const r = await this.s.main.run(this.feeds('main', name => {
          if (name === 'P' || name === 'R') return { data: st[name] };
          return { data: this.rowOf(x[name], GAME.has(name) ? b : i) };
        }));
        o0.push(r.o0.data); tile.push(r.tile.data); g.push(r.g.data); ew.push(r.ew.data);
        this.stats.main++;
      }
      let calls = null;
      const T = n[3];
      if (T) {
        const cat = (arrs) => { const out = new Float32Array(arrs.reduce((a, b) => a + b.length, 0)); let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; } return out; };
        const r = await this.s.calls.run(this.feeds('calls', (name, shape) => {
          if (name === 'tile') return { data: cat(tile), shape: [M, 34, tile[0].length / 34] };
          if (name === 'g') return { data: cat(g), shape: [M, g[0].length] };
          if (name === 'ew') return { data: cat(ew), shape: [M, 34] };
          if (name === 'dp_rows') return { data: x.dp_rows.a.slice(0, M * x.dp_rows.inner), shape: [M, 37, 56] };
          const v = x[name];
          return { data: v.a.slice(0, T * v.inner), shape: [T, ...shape.slice(1)] };
        }));
        calls = r.c.data;
      }
      // 合法手の中でロジット最大
      const acts = [];
      this.lastLogits = [];
      for (let i = 0; i < M; i++) {
        const legal = this.rowOf(x.legal, i), lg = new Float32Array(121);
        for (let j = 0; j < 113; j++) lg[j] = o0[i][j];
        for (let j = 0; j < 8; j++) lg[113 + j] = calls ? calls[i * 8 + j] : 0;
        let best = -1, bv = -Infinity;
        for (let j = 0; j < 121; j++) { if (!legal[j]) lg[j] = NEG; if (lg[j] > bv) { bv = lg[j]; best = j; } }
        acts.push(best); this.lastLogits.push(lg);
      }
      this.stats.ms += Date.now() - t0;
      return acts;
    }
    end(game) { this.w.pxr_end(game); }
  }
  root.PxrCore = PxrCore;
  if (typeof module !== 'undefined') module.exports = PxrCore;
})(typeof self !== 'undefined' ? self : globalThis);

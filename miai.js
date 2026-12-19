// Miai (Mikiri) をブラウザ/Node で動かす最小ラッパー
// mikiri.wasm は wasi-sdk でビルドした Mikiri (MIT, © nanomena)。
// 重みは Miai Model License 1.0 (© nanomena)。
(function (root) {
  'use strict';
  const enc = new TextEncoder(), dec = new TextDecoder();

  function wasiShim(getMem) {
    const ENOSYS = 52, EBADF = 8;
    return {
      environ_sizes_get(cnt, size) { const v = new DataView(getMem().buffer); v.setUint32(cnt, 0, true); v.setUint32(size, 0, true); return 0; },
      environ_get() { return 0; },
      fd_prestat_get() { return EBADF; },
      fd_prestat_dir_name() { return EBADF; },
      fd_close() { return 0; },
      fd_seek() { return ENOSYS; },
      fd_write(fd, iovs, n, written) {
        const v = new DataView(getMem().buffer); let total = 0, s = '';
        for (let i = 0; i < n; i++) {
          const p = v.getUint32(iovs + i * 8, true), l = v.getUint32(iovs + i * 8 + 4, true);
          s += dec.decode(new Uint8Array(getMem().buffer, p, l)); total += l;
        }
        if (s.trim()) (fd === 2 ? console.warn : console.log)('[mikiri]', s.trimEnd());
        v.setUint32(written, total, true); return 0;
      },
      poll_oneoff() { return ENOSYS; },
      proc_exit(code) { throw new Error('mikiri exited: ' + code); }
    };
  }

  class Miai {
    static async load(wasmBytes, modelBytes) {
      let inst;
      const { instance } = await WebAssembly.instantiate(wasmBytes, { wasi_snapshot_preview1: wasiShim(() => inst.exports.memory) });
      inst = instance;
      const m = new Miai(inst.exports);
      m.ex._initialize();
      const p = m.ex.malloc(modelBytes.byteLength);
      new Uint8Array(m.ex.memory.buffer, p, modelBytes.byteLength).set(new Uint8Array(modelBytes));
      m.model = m.ex.mikiri_model_load_bytes(p, modelBytes.byteLength);
      if (!m.model) throw new Error('Miai: モデルを読み込めません: ' + m.err());
      // 重みはモデル側にコピーされる
      m.ex.free(p);
      return m;
    }
    constructor(ex) { this.ex = ex; }
    str(ptr) { if (!ptr) return ''; const u = new Uint8Array(this.ex.memory.buffer); let e = ptr; while (u[e]) e++; return dec.decode(u.subarray(ptr, e)); }
    cstr(s) { const b = enc.encode(s), p = this.ex.malloc(b.length + 1), u = new Uint8Array(this.ex.memory.buffer, p, b.length + 1); u.set(b); u[b.length] = 0; return p; }
    err() { return this.str(this.ex.mikiri_last_error()); }
    // seat: 0-3, eastOnly: 東風戦なら true, bot: 'A'|'B'|'C'|'H', topK: 推奨手の候補数
    session(seat, eastOnly, bot = 'B', topK = 5) {
      const b = this.cstr(bot);
      const s = this.ex.mikiri_session_create_v2(this.model, seat, eastOnly ? 1 : 0, b, topK);
      this.ex.free(b);
      if (!s) throw new Error('Miai: セッションを作れません: ' + this.err());
      const self = this;
      return {
        feed(events) {
          const p = self.cstr(JSON.stringify(events));
          const r = self.ex.mikiri_session_feed_json(s, p, 0);
          self.ex.free(p);
          if (!r) throw new Error('Miai: ' + self.err());
          return JSON.parse(self.str(r));
        },
        close() { self.ex.mikiri_session_destroy(s); }
      };
    }
  }
  root.Miai = Miai;
  if (typeof module !== 'undefined') module.exports = Miai;
})(typeof self !== 'undefined' ? self : globalThis);

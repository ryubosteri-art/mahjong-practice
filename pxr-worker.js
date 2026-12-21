// pxr を画面とは別スレッドで動かす Web Worker
const V = location.search;
importScripts('ort/ort.wasm.min.js', 'pxr-core.js' + V, 'aidata.js' + V);
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('ort/', location.href).href;
let core = null;

// AI のデータは aidata.js で取る (端末に保存済みならそれ、なければ Cloudflare、ダメなら GitHub Pages)
const aiFetch = url => self.AIData ? AIData.fetch(url) : fetch(url);
async function fetchAll(files, onProgress) {
  // まとめて読み込み、全体の進み具合を返す
  const got = {}, done = {}, total = {};
  const tick = () => { const t = Object.values(total).reduce((a, b) => a + b, 0) || 1; onProgress(Object.values(done).reduce((a, b) => a + b, 0) / t); };
  await Promise.all(Object.entries(files).map(async ([k, url]) => {
    done[k] = 0; total[k] = 1e6;
    got[k] = await AIData.bytes(url, (f, t) => { if (t) total[k] = t; done[k] = f * total[k]; tick(); });
    done[k] = total[k]; tick();
  }));
  return got;
}

// 判断は 1 つずつ順番に (pxr_rs の状態を途中で混ぜないため)
let queue = Promise.resolve();
self.onmessage = e => { queue = queue.then(() => handle(e)); };
async function handle({ data: m }) {
  const reply = body => self.postMessage(Object.assign({ id: m.id }, body));
  try {
    if (m.op === 'load') {
      if (!core) {
        const base = new URL('pxr/', location.href).href;
        const f = await fetchAll({
          wasm: base + 'pxrw.wasm', manifest: base + 'manifest.json', init: base + 'init.bin',
          start: base + 'start.onnx', event: base + 'event.onnx', main: base + 'main.onnx', calls: base + 'calls.onnx',
          ortwasm: ort.env.wasm.wasmPaths + 'ort-wasm-simd-threaded.wasm'
        }, p => self.postMessage({ progress: p }));
        ort.env.wasm.wasmBinary = f.ortwasm;
        core = await PxrCore.create(ort, {
          wasm: f.wasm, manifest: JSON.parse(new TextDecoder().decode(f.manifest)), init: f.init.buffer,
          start: f.start, event: f.event, main: f.main, calls: f.calls
        });
      }
      return reply({ ok: true });
    }
    if (m.op === 'decide') {
      const t = performance.now();
      const k = await core.decide(m.game, m.seat, m.lines, m.legal, m.drawn);
      return reply({ ok: true, k, ms: performance.now() - t });
    }
    if (m.op === 'advise') {
      const r = await core.decide(m.game, m.seat, m.lines, m.legal, m.drawn, true);
      return reply({ ok: true, k: r.k, logits: r.logits });
    }
    if (m.op === 'end') { core && core.end(m.game); return reply({ ok: true }); }
  } catch (e) {
    reply({ ok: false, error: String(e && e.message || e) });
  }
}

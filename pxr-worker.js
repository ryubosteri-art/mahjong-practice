// pxr を画面とは別スレッドで動かす Web Worker
const V = location.search;
importScripts('ort/ort.wasm.min.js', 'pxr-core.js' + V);
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = new URL('ort/', location.href).href;
let core = null;

// AI のデータは端末の Cache Storage に保存して、2回目からはそこから読む (名前は ui.js の AI_CACHE と同じ)
const AI_CACHE = 'mj-ai-v1';
async function aiFetch(url) {
  const key = url.split('?')[0];
  try {
    if (self.caches) {
      const c = await caches.open(AI_CACHE), hit = await c.match(key);
      if (hit) return hit;
      const res = await fetch(url);
      if (res.ok) c.put(key, res.clone()).catch(() => { });
      return res;
    }
  } catch (e) { }
  return fetch(url);
}
async function fetchAll(files, onProgress) {
  // まとめて読み込み、全体の進み具合を返す
  const got = {}, done = {}, total = {};
  const tick = () => { const t = Object.values(total).reduce((a, b) => a + b, 0) || 1; onProgress(Object.values(done).reduce((a, b) => a + b, 0) / t); };
  await Promise.all(Object.entries(files).map(async ([k, url]) => {
    const res = await aiFetch(url);
    if (!res.ok) throw new Error(url + ' を読み込めません (' + res.status + ')');
    total[k] = +res.headers.get('content-length') || 1e6; done[k] = 0;
    if (!res.body) { got[k] = new Uint8Array(await res.arrayBuffer()); done[k] = total[k]; tick(); return; }
    const chunks = [], reader = res.body.getReader(); let n = 0;
    for (;;) { const { done: d, value } = await reader.read(); if (d) break; chunks.push(value); n += value.length; done[k] = Math.min(n, total[k]); tick(); }
    const out = new Uint8Array(n); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
    got[k] = out;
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

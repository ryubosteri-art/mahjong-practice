// Miai を画面とは別スレッドで動かす Web Worker
importScripts('miai.js' + location.search);
let miai = null;
const sessions = [];

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(url + ' を読み込めません (' + res.status + ')');
  const total = +res.headers.get('content-length') || 0;
  if (!res.body || !total) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader(), buf = new Uint8Array(total);
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > buf.length) { // content-length が圧縮後の値だった場合
      const nb = new Uint8Array(Math.max(buf.length * 2, got + value.length)); nb.set(buf.subarray(0, got)); return finishGrow(reader, nb, got, value, onProgress, total);
    }
    buf.set(value, got); got += value.length;
    onProgress(got / total);
  }
  return buf.subarray(0, got);
}
async function finishGrow(reader, buf, got, value, onProgress, total) {
  for (;;) {
    if (value) {
      if (got + value.length > buf.length) { const nb = new Uint8Array((got + value.length) * 2); nb.set(buf.subarray(0, got)); buf = nb; }
      buf.set(value, got); got += value.length; onProgress(Math.min(0.99, got / total));
    }
    const r = await reader.read(); if (r.done) break; value = r.value;
  }
  return buf.subarray(0, got);
}

self.onmessage = async ({ data: m }) => {
  const reply = (body) => self.postMessage(Object.assign({ id: m.id }, body));
  try {
    if (m.op === 'load') {
      if (!miai) {
        // 画面側で読み込んだデータを受け取る(なければ自分で取りに行く)
        const wasm = m.wasm || await fetchWithProgress(m.wasmUrl, () => { });
        const model = m.model || await fetchWithProgress(m.modelUrl, p => self.postMessage({ progress: p }));
        miai = await Miai.load(wasm, model);
      }
      return reply({ ok: true });
    }
    if (m.op === 'session') {
      sessions.push(miai.session(m.seat, m.eastOnly, m.bot || 'B', m.topK || 6));
      return reply({ ok: true, sid: sessions.length - 1 });
    }
    if (m.op === 'feed') return reply({ ok: true, result: sessions[m.sid].feed(m.events) });
    if (m.op === 'reset') { sessions.forEach(s => s && s.close()); sessions.length = 0; return reply({ ok: true }); }
  } catch (e) {
    reply({ ok: false, error: String(e && e.message || e) });
  }
};

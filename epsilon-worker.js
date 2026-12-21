// Epsilon-Prism を画面とは別スレッドで動かす Web Worker (四人麻雀)
// SPDX-License-Identifier: GPL-3.0-only
const V = location.search;
importScripts('aidata.js' + V, 'epsilon/model.js' + V, 'epsilon/tokenizer.js' + V);
let P = null;
let queue = Promise.resolve();
self.onmessage = e => { queue = queue.then(() => handle(e)); };
async function handle({ data: m }) {
  const reply = body => self.postMessage(Object.assign({ id: m.id }, body));
  try {
    if (m.op === 'load') {
      if (!P) {
        const base = new URL('epsilon/data/', location.href).href, files = ['w4p.json', 'w4p.bin', 'hand-shape-v4.bin'], got = {};
        const w = { 'w4p.json': 0.01, 'w4p.bin': 0.52, 'hand-shape-v4.bin': 0.47 }, prog = {};
        const tick = () => self.postMessage({ progress: Object.keys(w).reduce((a, k) => a + (prog[k] || 0) * w[k], 0) });
        await Promise.all(files.map(async f => { got[f] = await AIData.bytes(base + f, x => { prog[f] = x; tick(); }); prog[f] = 1; tick(); }));
        EpsilonTokenizer.loadTables(got['hand-shape-v4.bin']);
        const b = got['w4p.bin'];
        P = EpsilonModel.params(JSON.parse(new TextDecoder().decode(got['w4p.json'])), new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4));
      }
      return reply({ ok: true });
    }
    if (m.op === 'decide') {
      const B = EpsilonTokenizer.tokenize(m.state, EpsilonModel.V760);
      const r = EpsilonModel.forward(P, B);
      return reply({ ok: true, k: r.chosen });
    }
    reply({ ok: false, error: 'unknown op' });
  } catch (e) { reply({ ok: false, error: String(e && e.stack || e) }); }
}

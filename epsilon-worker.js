// Epsilon-Prism を画面とは別スレッドで動かす Web Worker (四人麻雀 v760 / 三人麻雀 u3-v413)
// SPDX-License-Identifier: GPL-3.0-only
const V = location.search;
importScripts('aidata.js' + V, 'epsilon/model.js' + V, 'epsilon/tokenizer.js' + V, 'epsilon/tokenizer3p.js' + V);
const P = {};
let queue = Promise.resolve();
self.onmessage = e => { queue = queue.then(() => handle(e)); };
const FILES = {
  '4p': { w: 'w4p.json', b: 'w4p.bin', t: 'hand-shape-v4.bin', weight: [0.01, 0.52, 0.47] },
  '3p': { w: 'w3p.json', b: 'w3p.bin', t: 'hand-shape-3p.bin', weight: [0.01, 0.97, 0.02] },
};
async function gunzip(bytes) {
  const s = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function handle({ data: m }) {
  const reply = body => self.postMessage(Object.assign({ id: m.id }, body));
  try {
    const mode = m.mode === '3p' ? '3p' : '4p';
    if (m.op === 'load') {
      if (!P[mode]) {
        const f = FILES[mode], base = new URL('epsilon/data/', location.href).href, prog = [0, 0, 0];
        const tick = () => self.postMessage({ progress: prog.reduce((a, x, i) => a + x * f.weight[i], 0) });
        const get = (name, i) => AIData.bytes(base + name, x => { prog[i] = x; tick(); }).then(b => { prog[i] = 1; tick(); return b; });
        const [wj, wb, tb] = await Promise.all([get(f.w, 0), get(f.b, 1), get(f.t, 2)]);
        if (mode === '3p') EpsilonTokenizer3P.loadTables(await gunzip(tb)); else EpsilonTokenizer.loadTables(tb);
        P[mode] = EpsilonModel.params(JSON.parse(new TextDecoder().decode(wj)), new Float32Array(wb.buffer, wb.byteOffset, wb.byteLength / 4));
      }
      return reply({ ok: true });
    }
    if (m.op === 'decide' || m.op === 'advise') {
      let k, scores;
      if (mode === '3p') {
        const B = EpsilonTokenizer3P.tokenize(m.state, EpsilonModel.PRISM_3P);
        const r = EpsilonModel.forward(P[mode], B, EpsilonModel.PRISM_3P);
        k = EpsilonTokenizer3P.playedIndex(m.state, r.chosen); scores = r.scores;
      } else {
        const r = EpsilonModel.forward(P[mode], EpsilonTokenizer.tokenize(m.state, EpsilonModel.V760));
        k = r.chosen; scores = r.scores;
      }
      return reply(m.op === 'advise' ? { ok: true, k, scores: Array.from(scores.slice(0, m.state.legal_count)) } : { ok: true, k });
    }
    reply({ ok: false, error: 'unknown op' });
  } catch (e) { reply({ ok: false, error: String(e && e.stack || e) }); }
}

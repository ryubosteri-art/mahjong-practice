// AI のデータ (Miai / pxr のモデルなど) の取ってき方。画面とワーカーの両方で使う。
// 1. 端末に保存済み (Cache Storage) ならそれを使う
// 2. なければ、通信量の上限が無い置き場所 (Cloudflare) から、分割したファイルをつなげて取る
// 3. そこがダメなら、このサイト (GitHub Pages) から取る
(function (root) {
  'use strict';
  const CACHE = 'mj-ai-v1';            // 中身を差し替えるときは数字を上げる (古いものは画面側で消す)
  const CDN = 'https://old-sky-e403.ryubosteri.workers.dev/'; // Cloudflare (Workers の静的ファイル置き場)。空なら使わない
  let index = null, cdnBroken = false;
  const from = {}; // どこから読んだか (確認用): cache / cdn / site
  const base = new URL('./', root.location.href).href;
  async function list() {
    if (!index) index = fetch(CDN + 'files.json', { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error('files.json ' + r.status); return r.json(); });
    return index;
  }
  // 分割したファイルを順番につなげて 1 つの Response にする (読みながら進み具合が分かるように)
  async function fromCdn(rel) {
    const ent = (await list()).files[rel];
    if (!ent) return null;
    const first = await fetch(CDN + ent.parts[0]);
    if (!first.ok) throw new Error(ent.parts[0] + ' ' + first.status);
    let got = 0;
    const body = new ReadableStream({
      async start(ctrl) {
        try {
          for (let i = 0; i < ent.parts.length; i++) {
            const r = i ? await fetch(CDN + ent.parts[i]) : first;
            if (!r.ok) throw new Error(ent.parts[i] + ' ' + r.status);
            const rd = r.body.getReader();
            for (;;) { const { done, value } = await rd.read(); if (done) break; got += value.length; ctrl.enqueue(value); }
          }
          if (got !== ent.size) throw new Error(rel + ': size ' + got + ' != ' + ent.size);
          ctrl.close();
        } catch (e) { cdnBroken = true; ctrl.error(e); }
      }
    });
    return new Response(body, { status: 200, headers: { 'content-length': String(ent.size), 'content-type': 'application/octet-stream' } });
  }
  async function aiFetch(url) {
    const key = url.split('?')[0], rel = key.startsWith(base) ? key.slice(base.length) : null;
    let c = null;
    try { if (root.caches) { c = await caches.open(CACHE); const hit = await c.match(key); if (hit) { from[key] = 'cache'; return hit; } } } catch (e) { c = null; }
    let res = null;
    if (CDN && rel && !cdnBroken) { try { res = await fromCdn(rel); } catch (e) { cdnBroken = true; res = null; } }
    if (res) from[key] = 'cdn'; else { res = await fetch(url); from[key] = 'site'; }
    if (res.ok && c) c.put(key, res.clone()).catch(() => { });
    return res;
  }
  root.AIData = { fetch: aiFetch, CACHE, from, get cdn() { return CDN && !cdnBroken ? CDN : ''; } };
})(typeof self !== 'undefined' ? self : this);

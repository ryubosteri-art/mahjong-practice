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
    const all = (ent.sha256 && root.crypto && crypto.subtle) ? new Uint8Array(ent.size) : null; // 中身の確認用 (届いたものをそのまま写す)
    const body = new ReadableStream({
      async start(ctrl) {
        try {
          for (let i = 0; i < ent.parts.length; i++) {
            const r = i ? await fetch(CDN + ent.parts[i]) : first;
            if (!r.ok) throw new Error(ent.parts[i] + ' ' + r.status);
            const rd = r.body.getReader();
            for (;;) { const { done, value } = await rd.read(); if (done) break; if (all && got + value.length <= ent.size) all.set(value, got); got += value.length; ctrl.enqueue(value); }
          }
          if (got !== ent.size) throw new Error(rel + ': size ' + got + ' != ' + ent.size);
          // 元のファイルと 1 バイトも違わないか、SHA-256 で確かめる (違えば使わずに読み込み失敗にする)
          if (all) { const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', all))].map(b => b.toString(16).padStart(2, '0')).join(''); if (h !== ent.sha256) throw new Error(rel + ': sha256 mismatch'); }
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
  // 中身を全部読んで Uint8Array で返す。Cloudflare 側で途中失敗や中身違いがあれば、このサイトから読み直す
  async function bytes(url, onProgress) {
    const key = url.split('?')[0];
    for (let tries = 0; ; tries++) {
      const res = await aiFetch(url);
      if (!res.ok) throw new Error(url + ' を読み込めません (' + res.status + ')');
      try {
        const total = +res.headers.get('content-length') || 0;
        if (!res.body || !total) return new Uint8Array(await res.arrayBuffer());
        const chunks = [], rd = res.body.getReader(); let got = 0;
        for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); got += value.length; onProgress && onProgress(Math.min(1, got / total), total); }
        const out = new Uint8Array(got); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; } return out;
      } catch (e) {
        if (from[key] !== 'cdn' || tries) throw e;
        cdnBroken = true; onProgress && onProgress(0);
      }
    }
  }
  root.AIData = { fetch: aiFetch, bytes, CACHE, from, get cdn() { return CDN && !cdnBroken ? CDN : ''; } };
})(typeof self !== 'undefined' ? self : this);

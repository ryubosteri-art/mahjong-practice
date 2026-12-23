// AI のデータ (Miai / pxr のモデルなど) の取ってき方。画面とワーカーの両方で使う。
// 1. 端末に保存済み (Cache Storage) ならそれを使う
// 2. なければ、通信量の上限が無い置き場所 (Cloudflare) から、分割したファイルをつなげて取る
// 3. そこがダメなら、このサイト (GitHub Pages) から取る
(function (root) {
  'use strict';
  const CACHE = 'mj-ai-v1';            // 中身を差し替えるときは数字を上げる (古いものは画面側で消す)
  const CDN = 'https://old-sky-e403.ryubosteri.workers.dev/'; // Cloudflare (Workers の静的ファイル置き場)。空なら使わない
  // データの大きさと SHA-256 (stamp.py が自動で書き込む)。届いた中身や保存済みの中身が壊れていないかを確かめる
  const SUMS = /*SUMS*/{"epsilon/data/hand-shape-3p.bin":[254262,"05932e2f66903a9395dd1b5ca7d65d60d058b9f5d1a8bcf0a7bb79c7776236b4"],"epsilon/data/hand-shape-v4.bin":[6751626,"a59b5d4a5e87d60da8f8ed113f28eba4bb04430446d5abb0226235b88aa5d84c"],"epsilon/data/w3p.bin":[18852536,"e793013af09a6220526f2dd10d7784281ed926ddc907d87bbed5e2b282af8fa5"],"epsilon/data/w3p.json":[4104,"32f3ee7b27fcbde1ae1b0652bc9776e6287aa045cff4c50727dda921a1c1e76a"],"epsilon/data/w4p.bin":[7066440,"cbdeca1ffd3ccf06c94dc45aeb03eeb79410d02e322a3a81b5551a356d6607e4"],"epsilon/data/w4p.json":[2724,"40a0e9d92d111326646802a8cfc440aa498a2cfe7f75fa1bf44557914f0ecabe"],"mikiri.wasm":[3614181,"798b0217da260a4a98208f7f202913c365ed4c4e72915139adc01947d881f342"],"models/riichi-3p-2612.safetensors":[50796808,"a5e36dd77e476705a3f0f54f508a3d48d8472cf13945b261e148e90afb12ac24"],"models/riichi-3p-2613.safetensors":[50796808,"9498ad58195c9462e030deff8ad5e37585a6f86a04d7cbb14a5610918aeef4fa"],"models/riichi-4p-2612.safetensors":[51487700,"00c647edef44bccef45b5df36ee5f2181fc6070bd26253968461dcb3892bae04"],"models/riichi-4p-2613.safetensors":[51487700,"18fcb4e40aab77cb4d652614c27719f87ad446c97b5a6a218fa3cb1c30ef6a69"],"ort/ort-wasm-simd-threaded.wasm":[13961845,"ec8580a9d7b9476ceee52e10a7f94124e4dc71a019d666ed6d4726697c109a4d"],"pxr/calls.onnx":[1687013,"442b8d1366f6e2c27ac31bfe27be0d26faa5f0b92908368e9b9f42e95d217af0"],"pxr/event.onnx":[1611179,"a510fc40355cb03ed1498dddf6f95ca7ca1f8f233c79fb3f2fb55d52133d3a7f"],"pxr/init.bin":[453120,"587fa5070c038c9231fb8f3bdf1ec4d456983ff73c13245fbebda46c27b3ba78"],"pxr/main.onnx":[39668587,"8a4a63ac312365d98ca12596ad9fc80ff4318cc07f5a92f389b1f4d8bc6e541e"],"pxr/manifest.json":[2144,"c4b864b71b79b3e2e62b4e30611a6c0ddda55a24b5bbbe51abf3e734c72e530b"],"pxr/pxrw.wasm":[1196763,"3cb58bf5e3de6acb87c9e69dfe2365afcf8156002146568db09c2176704e79c4"],"pxr/start.onnx":[95052,"3cc4d4c8a5b24c9c5ce5af80c18271509a96db087b05ddf03936a0b357c8531b"]}/*END*/;
  let index = null, cdnBroken = false;
  const saving = {}; // 端末への保存が終わるのを待つための Promise
  const from = {}; // どこから読んだか (確認用): cache / cdn / site
  const base = new URL('./', root.location.href).href;
  async function list() {
    if (!index) index = fetch(CDN + 'files.json', { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error('files.json ' + r.status); return r.json(); });
    return index;
  }
  async function sha256(bytes) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join(''); }
  // 中身が正しいか。保存済みのものは、開くたびに時間がかからないように大きさだけ見る (保存する前に SHA-256 まで確かめている)
  async function intact(key, out) {
    const want = key.startsWith(base) ? SUMS[key.slice(base.length)] : null;
    if (!want) return true;
    if (out.length !== want[0]) return false;
    return from[key] === 'cache' || !(root.crypto && crypto.subtle) || await sha256(out) === want[1];
  }
  // 壊れたものを端末に残さない (残すと、開き直しても同じ失敗をくり返す)
  async function forget(key) {
    try { await saving[key]; if (root.caches) await (await caches.open(CACHE)).delete(key); } catch (e) { }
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
          if (all && await sha256(all) !== ent.sha256) throw new Error(rel + ': sha256 mismatch');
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
    if (res.ok && c) saving[key] = c.put(key, res.clone()).catch(() => { });
    return res;
  }
  // 中身を全部読んで Uint8Array で返す。Cloudflare 側で途中失敗や中身違いがあれば、このサイトから読み直す。
  // 保存済みの中身が壊れていたら、捨てて取り直す
  async function bytes(url, onProgress) {
    const key = url.split('?')[0];
    for (let tries = 0; ; tries++) {
      const res = await aiFetch(url);
      if (!res.ok) throw new Error(url + ' を読み込めません (' + res.status + ')');
      try {
        const total = +res.headers.get('content-length') || 0;
        let out;
        if (!res.body || !total) out = new Uint8Array(await res.arrayBuffer());
        else {
          const chunks = [], rd = res.body.getReader(); let got = 0;
          for (;;) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); got += value.length; onProgress && onProgress(Math.min(1, got / total), total); }
          out = new Uint8Array(got); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
        }
        if (!await intact(key, out)) { await forget(key); throw new Error('データが壊れて届きました (' + key.split('/').pop() + ')'); }
        return out;
      } catch (e) {
        // 読み直すのは、保存済みのもの (→ 取り直す) と Cloudflare (→ このサイトから) のときだけ
        if (from[key] === 'site' || tries >= 2) throw e;
        if (from[key] === 'cache') await forget(key); else cdnBroken = true;
        onProgress && onProgress(0);
      }
    }
  }
  root.AIData = { fetch: aiFetch, bytes, CACHE, from, get cdn() { return CDN && !cdnBroken ? CDN : ''; } };
})(typeof self !== 'undefined' ? self : this);

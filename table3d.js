// 立体表示の卓 (three.js)。ui.js から Table3D.mount(要素) → Table3D.update(卓の状態) で使う。
// 牌は「白い胴 + 背の色」の 2 層の角丸の箱。表の絵柄は tiles/*.svg をキャンバスに描いて貼る。
import * as THREE from './vendor/three/three.module.min.js';
import { RoundedBoxGeometry } from './vendor/three/RoundedBoxGeometry.js';

const W = 1, L = 1.36, TW = 0.5, TB = 0.26, T = TW + TB; // 牌の幅・長さ・白の厚み・背の厚み
const GAP = 0.04;
const TR = s => (window.I18N ? window.I18N.t(s) : s); // 言語の切り替え (i18n.js)
const C = 7.4;                // 中央の箱の一辺
const BACK = 0xd08a3a;        // 牌の背の色
const FELT = 0x2a6a46;        // 卓の色

const HONOR = ['Ton', 'Nan', 'Shaa', 'Pei', 'Haku', 'Hatsu', 'Chun'];
const fileOf = (k, red) => k >= 27 ? HONOR[k - 27] : ['Man', 'Pin', 'Sou'][Math.floor(k / 9)] + (k % 9 + 1) + (red ? '-Dora' : '');
const isRed = id => id === 16 || id === 52 || id === 88;

let renderer, scene, camera, host, root, ready = false, pending = null;
const faceTex = new Map(), faceMat = new Map();
let geoBody, geoBack, matIvory, matBack, matGone, panelTex, panelMesh;

function roundRect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

// 3D に貼る絵 (キャンバス)。描き方も覚えておき、3D の描画が一度止まって復帰したときに描き直せるようにする。
// タブレットなどで別のアプリに行って戻ると、3D が一度止まり、キャンバスの中身も消えることがある (そのままだと卓や牌が真っ黒になる)
const canvasTexs = [];
function canvasTex(w, h, paint) {
  const fresh = () => { const cv = document.createElement('canvas'); cv.width = w; cv.height = h; return cv; };
  const tex = new THREE.CanvasTexture(fresh()); tex.colorSpace = THREE.SRGBColorSpace;
  canvasTexs.push(() => { tex.image = fresh(); paint(tex.image.getContext('2d')); tex.needsUpdate = true; });
  paint(tex.image.getContext('2d'));
  return tex;
}
function repaintAll() { canvasTexs.forEach(f => f()); renderer.shadowMap.needsUpdate = true; draw(); }

// 牌の表の絵柄 (種類ごとに 1 枚)
function loadFace(name) {
  if (faceTex.has(name)) return faceTex.get(name);
  let face = null; // 読み込めた絵柄
  const paintFace = g => {
    g.fillStyle = '#fbf8ef'; g.fillRect(0, 0, 256, 348);
    if (face) g.drawImage(face, 256 * 0.07, 348 * 0.06, 256 * 0.86, 348 * 0.88);
  };
  const tex = canvasTex(256, 348, paintFace); tex.anisotropy = 4;
  const paint = img => { face = img; paintFace(tex.image.getContext('2d')); tex.needsUpdate = true; draw(); };
  // 絵柄の読み込みに失敗したら (通信が一瞬切れた・端末が重いなど)、少し待って読み直す。
  // 読み直さないと、その種類の牌はずっと白いままになる
  let tries = 0;
  const load = () => {
    const img = new Image();
    img.onload = () => { faceFail.delete(name); paint(img); };
    img.onerror = () => { faceFail.set(name, load); if (++tries <= 6) setTimeout(load, 500 * 2 ** Math.min(tries, 5)); };
    img.src = 'tiles/' + name + '.svg' + (tries ? '?r=' + tries : '');
  };
  load();
  faceTex.set(name, tex);
  return tex;
}
// まだ読めていない絵柄は、画面に戻ってきたときや通信が戻ったときにも読み直す
const faceFail = new Map();
const retryFaces = () => { for (const f of [...faceFail.values()]) f(); };
addEventListener('online', retryFaces);
document.addEventListener('visibilitychange', () => { if (!document.hidden) retryFaces(); });
// ---- ドラのキラキラ ----
let doraSet = new Set(), sparkles = [], anim = 0, rimMat = null, winId = null, winGeo = null, winMat = null;
const doraMat = new Map();
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
let starTex = null;
function star() {
  if (!starTex) {
    starTex = canvasTex(64, 64, g => {
      const grd = g.createRadialGradient(32, 32, 0, 32, 32, 30); grd.addColorStop(0, 'rgba(255,255,240,1)'); grd.addColorStop(0.25, 'rgba(255,230,150,.9)'); grd.addColorStop(1, 'rgba(255,200,60,0)');
      g.fillStyle = grd; g.beginPath();
      for (let i = 0; i < 8; i++) { const r = i % 2 ? 6 : 31, a = i * Math.PI / 4; g.lineTo(32 + r * Math.cos(a), 32 + r * Math.sin(a)); }
      g.closePath(); g.fill();
    });
  }
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  return s;
}
function doraFace(id) {
  const k = id >> 2, name = fileOf(k, isRed(id));
  if (!doraMat.has(name)) doraMat.set(name, new THREE.MeshStandardMaterial({ map: loadFace(name), roughness: 0.3, emissive: new THREE.Color(0xffc640), emissiveIntensity: 0.3 }));
  return doraMat.get(name);
}
function tick() {
  anim = 0;
  if (!host || (!sparkles.length && !doraMat.size)) return;
  const t = performance.now() / 1000;
  const glow = 0.18 + 0.27 * (0.5 + 0.5 * Math.sin(t * 2.2));
  doraMat.forEach(m => { m.emissiveIntensity = glow; });
  for (const s of sparkles) {
    const v = Math.max(0, Math.sin(t * s.userData.sp + s.userData.ph)); const e = v * v * v;
    s.material.opacity = e; s.scale.setScalar(0.3 + 0.8 * e);
  }
  draw();
  if (sparkles.length) anim = setTimeout(() => requestAnimationFrame(tick), 33);
}
function startAnim() { if (!anim && !reduceMotion) anim = requestAnimationFrame(tick); }

function faceMaterial(id) {
  const k = id >> 2, name = fileOf(k, isRed(id));
  if (!faceMat.has(name)) faceMat.set(name, new THREE.MeshStandardMaterial({ map: loadFace(name), roughness: 0.45 }));
  return faceMat.get(name);
}

// 選んだ牌と同じ種類の牌を青くする。卓を作り直さずに、表の面の色だけ差し替える
let sameList = [], sameK = -1;
function paintSame() {
  for (const t of sameList) {
    const on = t.k === sameK;
    if (on === !!t.old) continue;
    if (on) { t.old = t.body.material; const m = t.old.slice(); m[2] = m[2].clone(); m[2].color = new THREE.Color(0x6fb4ff); m[2].emissive = new THREE.Color(0x2f7fe0); m[2].emissiveIntensity = 0.28; t.body.material = m; }
    else { t.body.material[2].dispose(); t.body.material = t.old; t.old = null; }
  }
}

// 牌 1 枚。y=0 の面に置いた状態 (表が上、上辺が -z)。id<0 なら伏せた牌
function tile(id, opt = {}) {
  const g = new THREE.Group();
  const face = id >= 0 && !opt.down;
  const isDora = face && !opt.noDora && (isRed(id) || doraSet.has(id >> 2));
  const mats = [matIvory, matIvory, face ? (isDora ? doraFace(id) : faceMaterial(id)) : matIvory, matIvory, matIvory, matIvory];
  const body = new THREE.Mesh(geoBody, opt.gone ? mats.map(m => m === matIvory ? matGone : m) : mats);
  const back = new THREE.Mesh(geoBack, matBack);
  if (face) { body.position.y = TB + TW / 2; back.position.y = TB / 2; }
  else { back.position.y = TW + TB / 2; body.position.y = TW / 2; } // 伏せた牌は背が上
  body.castShadow = back.castShadow = true;
  g.add(body, back);
  if (face && !opt.gone && !opt.noDora) sameList.push({ k: id >> 2, body }); // 河と鳴きの牌 (同じ牌を青くするため)
  if (opt.gone) g.children.forEach(m => { m.material = Array.isArray(m.material) ? m.material.map(x => x.clone()) : m.material.clone(); (Array.isArray(m.material) ? m.material : [m.material]).forEach(x => { x.transparent = true; x.opacity = 0.45; }); });
  if (opt.dim) body.material = body.material.map(m => { const c = m.clone(); c.color = new THREE.Color(0xe4dfd2); return c; });
  if (isDora && !opt.gone) {
    // 金色のふち
    const rim = new THREE.Mesh(new THREE.PlaneGeometry(W + 0.16, L + 0.16), rimMat || (rimMat = new THREE.MeshBasicMaterial({ color: 0xf2c033 })));
    rim.rotation.x = -Math.PI / 2; rim.position.y = 0.012; g.add(rim);
    // 表面の上に小さな星を 2 つ (ずらしたタイミングで瞬く)
    for (let i = 0; i < 2; i++) {
      const s = star(); s.position.set((Math.random() - 0.5) * W * 0.8, T + 0.15, (Math.random() - 0.5) * L * 0.8);
      s.userData = { ph: Math.random() * 6.28, sp: 2 + Math.random() * 1.5 }; s.material.opacity = 0; s.scale.setScalar(0.01);
      g.add(s); sparkles.push(s);
    }
  }
  if (id >= 0 && id === winId) {
    // 和了牌 (「卓を見る」のとき): 牌の表の上に赤い枠
    if (!winGeo) {
      const box = (P, w, l) => { P.moveTo(-w, -l); P.lineTo(w, -l); P.lineTo(w, l); P.lineTo(-w, l); P.closePath(); return P; };
      const sh = box(new THREE.Shape(), W / 2 + 0.1, L / 2 + 0.1); sh.holes.push(box(new THREE.Path(), W / 2 - 0.06, L / 2 - 0.06));
      winGeo = new THREE.ShapeGeometry(sh); winMat = new THREE.MeshBasicMaterial({ color: 0xd6281c });
    }
    const f = new THREE.Mesh(winGeo, winMat); f.rotation.x = -Math.PI / 2; f.position.y = T + 0.02; g.add(f);
  } else if (opt.mark) {
    const ring = new THREE.Mesh(new THREE.PlaneGeometry(W + 0.24, L + 0.24), new THREE.MeshBasicMaterial({ color: 0xf2c14e }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.01; g.add(ring);
  }
  return g;
}
// 立てた牌 (相手の手牌)。表は持ち主 (+z) 側を向く
// 公開するとき (他家の手牌を公開) は、鳴いた牌と同じように表を上にして倒す (向きも鳴いた牌・河と同じ)
function standing(id, show) {
  const o = new THREE.Group();
  if (show) { const t = tile(id); t.position.z = -0.1; o.add(t); return o; }
  const t = tile(-1);
  t.rotation.x = -Math.PI / 2; t.position.y = L / 2; t.position.z = T / 2; o.add(t);
  return o;
}

function centerPanel() {
  panelTex = canvasTex(512, 512, g => { if (panelSt) drawPanel(g, panelSt); }); panelTex.anisotropy = 4;
  const mats = [new THREE.MeshStandardMaterial({ color: 0x1e2622 }), new THREE.MeshStandardMaterial({ color: 0x1e2622 }),
    new THREE.MeshStandardMaterial({ map: panelTex, roughness: 0.6 }), new THREE.MeshStandardMaterial({ color: 0x1e2622 }),
    new THREE.MeshStandardMaterial({ color: 0x1e2622 }), new THREE.MeshStandardMaterial({ color: 0x1e2622 })];
  panelMesh = new THREE.Mesh(new RoundedBoxGeometry(C, 0.5, C, 3, 0.25), mats);
  panelMesh.position.y = 0.25; panelMesh.receiveShadow = true;
  return panelMesh;
}
let panelSt = null; // 最後に描いた中央の箱の中身
function paintPanel(st) { panelSt = st; drawPanel(panelTex.image.getContext('2d'), st); panelTex.needsUpdate = true; }
function drawPanel(g, st) {
  const S = 512;
  g.clearRect(0, 0, S, S);
  const grd = g.createLinearGradient(0, 0, 0, S); grd.addColorStop(0, '#2b3530'); grd.addColorStop(1, '#171d1a');
  g.fillStyle = grd; roundRect(g, 0, 0, S, S, 28); g.fill();
  g.strokeStyle = 'rgba(255,255,255,.12)'; g.lineWidth = 3; roundRect(g, 10, 10, S - 20, S - 20, 22); g.stroke();
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#eef3ff'; g.font = '800 64px "Noto Serif JP", serif'; g.fillText(TR(st.round), S / 2, S / 2 - 100);
  g.fillStyle = '#a9b7d0'; g.font = '600 26px sans-serif'; g.fillText(TR(`${st.honba}本場 ・ 供託${st.kyotaku}`), S / 2, S / 2 - 52);
  g.fillStyle = 'rgba(0,0,0,.28)'; roundRect(g, S / 2 - 150, S / 2 - 34, 300, 128, 14); g.fill();
  g.fillStyle = '#d7e2f5'; g.font = '700 30px sans-serif'; g.fillText(TR(`残り ${st.wall}`), S / 2, S / 2 + 128);
  // 各家の風と点数 (それぞれの家の方を向けて書く)
  st.seats.forEach(s => {
    g.save(); g.translate(S / 2, S / 2); g.rotate(-s.r * Math.PI / 2);
    const y = S / 2 - 52;
    if (s.turn) { g.fillStyle = '#f2c14e'; roundRect(g, -150, y - 26, 300, 52, 12); g.fill(); }
    g.fillStyle = s.turn ? '#2b2410' : (s.wind === '東' ? '#ff8c7a' : '#cfd9ea');
    g.font = '800 34px "Noto Serif JP", serif'; g.fillText(TR(s.wind), -105, y + 2);
    g.fillStyle = s.turn ? '#2b2410' : '#ffffff'; g.font = '700 34px sans-serif'; g.fillText(s.score.toLocaleString(), 30, y + 2);
    g.restore();
  });
}

function init() {
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.addEventListener('webglcontextrestored', repaintAll);
  scene = new THREE.Scene(); scene.background = new THREE.Color(0x15382a);
  camera = new THREE.PerspectiveCamera(44, 1, 1, 200);
  scene.add(new THREE.HemisphereLight(0xe8f0ff, 0x203050, 1.25));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-6, 20, 10); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16 });
  sun.shadow.radius = 4; sun.shadow.bias = -0.0005;
  scene.add(sun);
  // 卓のフェルト (中心が少し明るい)
  const ft = canvasTex(512, 512, g => {
    const grd = g.createRadialGradient(256, 256, 40, 256, 256, 360);
    grd.addColorStop(0, '#3d8a5c'); grd.addColorStop(1, '#1f5338'); g.fillStyle = grd; g.fillRect(0, 0, 512, 512);
    g.strokeStyle = 'rgba(255,255,255,.07)'; g.lineWidth = 3; g.strokeRect(70, 70, 372, 372);
  });
  const felt = new THREE.Mesh(new THREE.PlaneGeometry(36, 36), new THREE.MeshStandardMaterial({ map: ft, roughness: 0.95 }));
  felt.rotation.x = -Math.PI / 2; felt.receiveShadow = true; scene.add(felt);
  // 卓の縁
  const rimM = new THREE.MeshStandardMaterial({ color: 0x3a2a1e, roughness: 0.6 });
  for (let i = 0; i < 4; i++) {
    const rim = new THREE.Mesh(new THREE.BoxGeometry(36, 1.2, 1.4), rimM);
    rim.position.set(0, 0.6, -17.3); const p = new THREE.Group(); p.rotation.y = i * Math.PI / 2; p.add(rim); scene.add(p);
  }
  geoBody = new RoundedBoxGeometry(W, TW, L, 3, 0.09);
  geoBack = new RoundedBoxGeometry(W, TB, L, 3, 0.09);
  matIvory = new THREE.MeshStandardMaterial({ color: 0xf6f1e4, roughness: 0.4 });
  matGone = new THREE.MeshStandardMaterial({ color: 0xf6f1e4, roughness: 0.4 });
  matBack = new THREE.MeshStandardMaterial({ color: BACK, roughness: 0.35 });
  scene.add(centerPanel());
  root = new THREE.Group(); scene.add(root);
  ready = true;
}

// 1 人分 (自分が +z 側に座っている向きで組み、あとで回す)
function seatGroup(s, st) {
  const grp = new THREE.Group();
  // 河: 中央の箱の手前から 6 枚ずつ
  let x0 = -C / 2 + 0.2, z = C / 2 + 0.35 + L / 2, x = x0;
  s.river.forEach((r, i) => {
    if (i > 0 && i % 6 === 0 && i < 18) { z += L + GAP; x = x0; }
    const t = tile(r.id, { gone: r.called, dim: r.tg, mark: r.last });
    const wid = r.riichi ? L : W;
    if (r.riichi) t.rotation.y = Math.PI / 2;
    t.position.set(x + wid / 2, 0, z + (r.riichi ? (L - W) / 2 : 0));
    x += wid + GAP;
    grp.add(t);
  });
  // 立直棒
  if (s.riichi) {
    const stick = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.08, 0.2), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 }));
    stick.position.set(0, 0.54, C / 2 - 0.2); grp.add(stick);
    const dot = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.09, 16), new THREE.MeshStandardMaterial({ color: 0xc0392b }));
    dot.position.set(0, 0.555, C / 2 - 0.2); grp.add(dot);
  }
  // 手牌と鳴いた牌を 1 列にまとめて中央に寄せる (端に置くと画面から見切れるため)
  //   左から: 手牌 (立てる) → 少し空けて → 鳴いた牌 (寝かせる、最初に鳴いたものが一番右)
  const edgeZ = 10.1, n = s.r !== 0 ? s.hand.length : 0;
  const meldW = s.melds.reduce((a, m) => a + m.tiles.reduce((b, t) => b + (t.side ? L : W) + GAP, 0) + 0.35, 0);
  const handW = n ? n * (W + GAP) + (s.drawn ? 0.4 : 0) : 0;
  const total = handW + (n && meldW ? 0.6 : 0) + meldW;
  const row = new THREE.Group(); // 手牌と鳴いた牌だけのまとまり (長すぎるときに縮めるため)
  row.position.z = edgeZ; grp.add(row);
  const put = t => { t.position.z -= edgeZ; row.add(t); };
  let hx = -total / 2;
  for (let i = 0; i < n; i++) {
    if (s.drawn && i === n - 1) hx += 0.4;
    const t = standing(s.hand[i], s.show); t.position.set(hx + W / 2, 0, edgeZ);
    if (i === s.pull) { t.position.y += 0.7; t.position.z -= 1.0; } // これから切る牌: 持ち上げて手前 (卓の中央側) に出す
    put(t); hx += W + GAP;
  }
  let mx = total / 2;
  const mz = edgeZ - 0.1;
  s.melds.forEach(m => {
    for (let i = m.tiles.length - 1; i >= 0; i--) {
      const mt = m.tiles[i];
      const t = tile(mt.down ? -1 : mt.id);
      if (mt.side) {
        t.rotation.y = Math.PI / 2; mx -= L;
        t.position.set(mx + L / 2, 0, mz + (L - W) / 2);
        if (mt.stack != null) { const t2 = tile(mt.stack); t2.rotation.y = Math.PI / 2; t2.position.set(mx + L / 2, 0, mz + (L - W) / 2 - W - GAP); put(t2); }
      } else { mx -= W; t.position.set(mx + W / 2, 0, mz); }
      mx -= GAP; put(t);
    }
    mx -= 0.35;
  });
  grp.rotation.y = s.r * Math.PI / 2;
  grp.userData.half = Math.max(total / 2, 3); grp.userData.row = row;
  return grp;
}

// 鳴き・カン・北抜きで手牌の列が長くなっても、画面からはみ出さないようにする (鳴いていない人は何もしない)。
// 左右の人: ①手前の端は、鳴く前 (13枚) の位置のまま、奥へだけ伸ばす ②奥がいっぱいになったら、手前へ NEAR まで伸ばす ③それでも入らなければ縮める
const NEAR = 7.6, SIDE = 8.9; // 列の中央からの距離。SIDE は対面の列が左右の人の列に重ならない幅
function fitRows(groups) {
  const far = groups.length === 3 ? 11 : 9.6; // 三麻は対面がいないので、奥まで使える
  const near0 = 13 * (W + GAP) / 2;
  groups.forEach(([s, g]) => {
    const u = g.userData; u.k = 1; u.dx = 0;
    if (s.r === 0 || !s.melds.length) return;
    // ツモった牌の有る無しで大きさが変わらないように、大きさはツモ牌を除いた長さで決める
    const len = u.half * 2 - (s.drawn ? W + GAP + 0.4 : 0);
    if (s.r === 2) u.k = Math.min(1, SIDE * 2 / len);
    else {
      u.k = Math.min(1, (NEAR + far) / len);
      const near = Math.max(near0, Math.min(NEAR, len * u.k - far));
      u.dx = (Math.sin(g.rotation.y) > 0 ? 1 : -1) * (u.half * u.k - near); // 奥の側へ
    }
    u.row.scale.setScalar(u.k); u.row.position.x = u.dx;
  });
}

// 相手の名前札 (HTML)。手牌の列の端 (画面で見て奥側) に置く
function nameTags(groups) {
  lastGroups = groups;
  let box = host.querySelector(':scope > .ntags');
  if (!box) { box = document.createElement('div'); box.className = 'ntags'; host.appendChild(box); }
  const w = host.clientWidth, h = host.clientHeight || w, v = new THREE.Vector3();
  const html = [];
  groups.forEach(([s, g]) => {
    if (s.r === 0) return;
    g.updateMatrixWorld(true);
    const at = (x, z) => { v.set(x, 1.4, z).applyMatrix4(g.matrixWorld).project(camera); return { x: (v.x + 1) / 2 * w, y: (1 - v.y) / 2 * h }; };
    const half = g.userData.half * g.userData.k + 0.4, dx = g.userData.dx;
    let p;
    if (s.r === 2) p = at(0, 10.1 + 1.6); // 対面: 手牌の奥
    else { const a = at(dx - half, 10.1), b = at(dx + half, 10.1); p = a.y > b.y ? a : b; p.y += 26; } // 上家・下家: 手牌の列の手前の端 (奥だと対面の手牌に重なるため)
    html.push(`<div class="ntag r${s.r} t-${s.type || ''}${s.turn ? ' turn' : ''}" style="left:${p.x.toFixed(0)}px;top:${p.y.toFixed(0)}px"><span class="ni">${s.icon || ''}</span>${esc3(s.name)}</div>`);
  });
  box.innerHTML = html.join('');
  // 画面の端からはみ出さないように寄せる
  box.querySelectorAll('.ntag').forEach(el => {
    const hw = el.offsetWidth / 2 + 4, x = parseFloat(el.style.left);
    el.style.left = Math.min(w - hw, Math.max(hw, x)) + 'px';
    // 下にもはみ出さない (自分の手牌に重ならないように)
    const hh = el.offsetHeight / 2 + 3;
    el.style.top = Math.min(h - hh, parseFloat(el.style.top)) + 'px';
  });
}
const esc3 = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
let lastGroups = null;

function draw() { if (ready && host) renderer.render(scene, camera); }
function fit() {
  if (!host) return;
  const w = host.clientWidth, h = host.clientHeight || w;
  renderer.setSize(w, h, false); renderer.shadowMap.needsUpdate = true;
  camera.aspect = w / h;
  camera.position.set(0, 27, 15.5); camera.lookAt(0, 0, -0.9);
  camera.updateProjectionMatrix();
  if (lastGroups) nameTags(lastGroups);
  draw();
}

function clear(g) {
  for (const c of [...g.children]) {
    g.remove(c);
    c.traverse(o => { if (o.isMesh && o.geometry !== geoBody && o.geometry !== geoBack) o.geometry.dispose(); });
  }
}

export const Table3D = {
  ok: true,
  mount(el) {
    if (!ready) {
      try { init(); } catch (e) { console.warn('3D 表示を使えません', e); this.ok = false; dispatchEvent(new Event('table3d-failed')); return; }
    }
    host = el;
    if (renderer.domElement.parentNode !== el) el.prepend(renderer.domElement);
    renderer.domElement.className = 'cv3d';
    fit();
    if (pending) { this.update(pending); pending = null; }
  },
  unmount() { if (renderer && renderer.domElement.parentNode) renderer.domElement.remove(); if (host) { const b = host.querySelector(':scope > .ntags'); if (b) b.remove(); } host = null; },
  update(st) {
    if (!ready || !host) { pending = st; return; }
    clear(root); sameList = [];
    doraSet = new Set(st.doraKinds || []); sparkles = []; winId = st.win == null ? null : st.win;
    const groups = st.seats.map(s => { const g = seatGroup(s, st); root.add(g); return [s, g]; });
    // ドラ表示牌 (中央の箱の上、大きめに)
    const n = st.dora.length, sc = 0.85, step = W * sc + 0.08;
    st.dora.forEach((id, i) => { const t = tile(id, { noDora: true }); t.scale.setScalar(sc); t.position.set((i - (n - 1) / 2) * step, 0.5, 0.55); root.add(t); });
    paintPanel(st);
    paintSame();
    fitRows(groups);
    renderer.shadowMap.needsUpdate = true;
    draw();
    nameTags(groups);
    if (sparkles.length) startAnim();
  },
  // k: 牌の種類 (0〜33)。-1 なら元に戻す
  setSame(k) { if (k === sameK) return; sameK = k; if (ready && host) { paintSame(); draw(); } },
  fit
};
window.Table3D = Table3D;
addEventListener('resize', fit);
dispatchEvent(new Event('table3d-ready'));

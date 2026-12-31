// 整座太空站的艙內（數位孿生的殼）。12 個艙照 data/modules.json 擺在同一個座標系：跟艙外模型 iss.glb 同一個原點，
// +X 左舷（希望號那一邊）、+Y 離開地球、+Z 前進方向，單位公尺。鏡頭可以從一艙飄到另一艙，碰到東西會停。
// 每一塊有名字的零件都點得到（名字是 NASA 模型自己的網格名，分類在 parts.js）；希望號的模型只有一塊網格，它的 24 個機櫃位置照 bays.js。
// 模型很大（12 艙約 42 MB，貼圖全部放進顯示卡約 600 MB）：只載鏡頭所在的艙和相鄰的艙，貼圖縮到 1024（手機 512），離開的艙放掉。
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HATCHES, HOME, hatchTo } from './bays.js';
import { kindOf } from './parts.js';
import { createHand } from './hand.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const R = .2, CELL = .5; // 鏡頭當成半徑 20 公分的球；碰撞用 50 公分的格子
const LAMP = /Lights|LIGHTS|Emissive|Illum|InsideLight/;
const cellKey = (i, j, k) => ((i + 1024) * 2048 + (j + 1024)) * 2048 + (k + 1024);

/** 三角形放進格子：每個三角形登記在它外框碰到的每一格 */
function gridOf(tri) {
  const g = new Map(), n = tri.length / 9;
  for (let t = 0; t < n; t++) {
    const o = t * 9, lo = [0, 1, 2].map(a => Math.floor(Math.min(tri[o + a], tri[o + 3 + a], tri[o + 6 + a]) / CELL)), hi = [0, 1, 2].map(a => Math.floor(Math.max(tri[o + a], tri[o + 3 + a], tri[o + 6 + a]) / CELL));
    for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) { const key = cellKey(i, j, k); let a = g.get(key); if (!a) g.set(key, a = []); a.push(t); }
  }
  return g;
}
/** 一個艙的所有三角形（全站座標），9 個數一個 */
function trisOf(root) {
  root.updateMatrixWorld(true); const out = [], v = new T.Vector3();
  root.traverse(o => { if (!o.isMesh || o.userData.noHit) return; const g = o.geometry, p = g.attributes.position, idx = g.index, n = idx ? idx.count : p.count;
    for (let i = 0; i + 2 < n; i += 3) for (let k = 0; k < 3; k++) { v.fromBufferAttribute(p, idx ? idx.getX(i + k) : i + k).applyMatrix4(o.matrixWorld); out.push(v.x, v.y, v.z); } });
  return Float32Array.from(out);
}
const longAxis = s => (s.x >= s.y && s.x >= s.z ? 'x' : s.z >= s.y ? 'z' : 'y');

export async function createInside({ base = '', renderer, film = null, modules, racks = [], start = 'kibo', cap = 1024, anisotropy = 8, onLoad = () => {}, onDrop = () => {}, onEnter = () => {} } = {}) {
  const scene = new T.Scene(), loader = new GLTFLoader(), defs = new Map(modules.modules.map(m => [m.id, m])), mats = new Set();
  const near = new Map([...defs.keys()].map(k => [k, new Set()]));
  for (const c of modules.connections) if (c.state === 'open' && near.has(c.a.module) && near.has(c.b.module)) { near.get(c.a.module).add(c.b.module); near.get(c.b.module).add(c.a.module); }
  const boxes = new Map([...defs].map(([id, m]) => [id, new T.Box3(new T.Vector3().fromArray(m.modelBox.min), new T.Vector3().fromArray(m.modelBox.max))
    .applyMatrix4(new T.Matrix4().compose(new T.Vector3().fromArray(m.position), new T.Quaternion().fromArray(m.quaternion), new T.Vector3(1, 1, 1)))]));
  const live = new Map(), pending = new Map(); // live：載好的艙 id → { root, pick, tri, grid, reach }
  const SHUTTER = /^Cupola_WC_/; let shutters = [], openSky = false; // 穹頂艙的窗外蓋：七片，模型裡是關著的
  const pickables = [], extra = [];
  // 每一格機架位一張看不見的靶面（places.js 給的位置與寬高）：模型裡的機架是一整片牆或一整塊網格，沒有靶面就點不到「這一格是哪一格」。
  // 靶面只給射線打（noHit：不進碰撞，也不畫出來），而且在 hitAt() 裡排在設備後面：點到冰箱、抽屜、艙口還是那一件，點到平的機架面才算這一格。
  const bayFaces = new Map(); for (const r of racks) { if (!bayFaces.has(r.module)) bayFaces.set(r.module, []); bayFaces.get(r.module).push(r); }
  const invisible = new T.MeshBasicMaterial({ visible: false });
  function plates(id, root) {
    const out = [];
    for (const r of bayFaces.get(id) ?? []) {
      const m = new T.Mesh(new T.PlaneGeometry(r.width, r.height), invisible), c = new T.Vector3().fromArray(r.point);
      m.position.copy(c); m.lookAt(c.clone().add(new T.Vector3().fromArray(r.normal)));
      m.userData = { module: id, part: r.code, kind: 'rack', rack: r.code, placeId: r.id, slot: r, noHit: true, plate: true };
      root.attach(m); out.push(m);
    }
    return out;
  }

  // ── 燈：天光加一組跟著鏡頭換艙的點光源（每艙都放燈會讓著色器太重）；燈條本身會發光 ──
  scene.add(new T.HemisphereLight(0xfff8ef, 0x9aa1a8, .6));
  const lamps = Array.from({ length: 8 }, () => { const l = new T.PointLight(0xfff4e6, 1.5, 4, 1.6); scene.add(l); return l; });
  function lightUp(id) {
    const b = boxes.get(id), c = b.getCenter(new T.Vector3()), s = b.getSize(new T.Vector3()), ax = longAxis(s), side = ax === 'y' ? 'x' : 'y';
    lamps.forEach((l, i) => { const row = i % 2 ? 1 : -1, k = Math.floor(i / 2); l.position.copy(c); l.position[ax] += ((k + .5) / 4 - .5) * s[ax] * .8; l.position[side] += row * .55; if (side !== 'y') l.position.y += .3; });
  }
  let envAt = null, envRT = null;
  function reflect(id) { // 艙裡的反光：在艙的中間拍一張全景當環境光。換艙才重拍
    if (!renderer || envAt === id) return; envAt = id;
    const rt = new T.WebGLCubeRenderTarget(128, { type: T.HalfFloatType }), cube = new T.CubeCamera(.05, 40, rt); cube.position.copy(boxes.get(id).getCenter(new T.Vector3())); scene.add(cube); cube.update(renderer, scene); scene.remove(cube);
    const pm = new T.PMREMGenerator(renderer), old = envRT; // 丟整個算圖目標，不是只丟上面那張貼圖：只丟貼圖的話，它的 framebuffer 與深度緩衝每換一次艙就多留一份
    envRT = pm.fromCubemap(rt.texture); scene.environment = envRT.texture; scene.environmentIntensity = .7; pm.dispose(); rt.dispose(); old?.dispose();
  }

  // ── 載入與放掉 ──
  async function shrink(textures) { // 貼圖縮到 cap：12 艙的原圖全部放進顯示卡約 600 MB，手機會當掉
    await Promise.all([...textures].map(async t => { const im = t.image; if (!im || !(im.width > cap) || typeof createImageBitmap !== 'function') return;
      try { const small = await createImageBitmap(im, { resizeWidth: cap, resizeHeight: Math.round(cap * im.height / im.width), resizeQuality: 'high' }); t.image = small; t.needsUpdate = true; im.close?.(); } catch { /* 縮不了就用原圖 */ } }));
  }
  function load(id) {
    if (live.has(id)) return Promise.resolve(live.get(id)); if (pending.has(id)) return pending.get(id);
    const d = defs.get(id); if (!d) return Promise.reject(new Error(`inside：沒有「${id}」這個艙`));
    const p = (async () => {
      const root = (await loader.loadAsync(base + d.file)).scene, textures = new Set(), own = new Set(), pick = [];
      root.position.fromArray(d.position); root.quaternion.fromArray(d.quaternion);
      root.traverse(o => { if (!o.isMesh) return; const part = o.name || o.parent?.name || '';
        o.material = [].concat(o.material).map(m => { for (const k of ['map', 'emissiveMap']) if (m[k]) textures.add(m[k]);
          for (const k of Object.keys(m)) if (m[k]?.isTexture) own.add(m[k]); // 這一艙帶進來的每一張圖（法線、粗糙度、遮蔽…），放掉這一艙時要一起丟：換過去的材質只留顏色那一張，其他張沒人丟就會一直留著
          if (m.map) { m.map.anisotropy = anisotropy; m.map.colorSpace = T.SRGBColorSpace; }
          const lamp = LAMP.test(part) || /Light/.test(m.name), glass = /Glass/i.test(m.name) || /Glass/i.test(part);
          const s = new T.MeshStandardMaterial({ name: m.name, map: m.map ?? null, color: glass ? 0x000000 : m.map ? 0xffffff : m.color, roughness: glass ? .05 : .82, metalness: 0, side: T.DoubleSide,
            transparent: glass || m.transparent, opacity: glass ? .12 : m.opacity, depthWrite: !glass, emissive: lamp ? 0xfff6ea : 0x000000, emissiveMap: lamp ? m.map ?? null : null, emissiveIntensity: lamp ? 2.2 : 0 }); // 玻璃改成黑底 .12：原本是白底，艙裡的燈照上去整片泛白，窗外的地球被蓋成灰的。黑底只留燈的反光（亮點照樣看得到），地球留住八成八的亮度
          m.dispose(); mats.add(s); film?.expose(s); return s; });
        if (o.material.length === 1) o.material = o.material[0];
        o.userData = { module: id, part, kind: kindOf(part, [].concat(o.material)[0]?.name) }; pick.push(o);
        if (SHUTTER.test(part)) { shutters.push(o); o.visible = !openSky; } }); // 穹頂艙的七片窗外蓋：窗外接上天空（stage.js）才打開
      await shrink(textures);
      pick.unshift(...plates(id, root)); // 這一艙每一格機架位的靶面
      if (id === 'kibo') { // 希望號通往艙外的氣閘：模型裡沒有這塊，用看不見的面讓射線打
        const off = new T.Vector3().fromArray(d.position);
        for (const h of HATCHES.filter(x => x.id === 'airlock')) { const m = new T.Mesh(new T.PlaneGeometry(2 * h.half, 2 * h.half), invisible); const c = new T.Vector3().fromArray(h.at).add(off);
          m.position.copy(c); m.lookAt(c.clone().add(new T.Vector3().fromArray(h.n))); m.userData = { module: id, part: 'JEM_Airlock', kind: 'hatch', to: 'outside', noHit: true }; root.attach(m); pick.unshift(m); }
      }
      scene.add(root); const tri = trisOf(root), L = { root, pick, tri, own, grid: gridOf(tri), reach: boxes.get(id).clone().expandByScalar(R + CELL) };
      live.set(id, L); pickables.push(...pick); onLoad(id); if (!wanted.has(id)) drop(id); return L; // 載到一半鏡頭已經走了：直接放掉，不要留到下一次換艙
    })();
    pending.set(id, p); p.finally(() => pending.delete(id)).catch(() => {}); return p;
  }
  function drop(id) {
    shutters = shutters.filter(o => o.userData.module !== id);
    const L = live.get(id); if (!L) return; live.delete(id); scene.remove(L.root); onDrop(id);
    for (const o of L.pick) { const i = pickables.indexOf(o); if (i >= 0) pickables.splice(i, 1); }
    L.root.traverse(o => { if (!o.isMesh) return; o.geometry.dispose();
      for (const m of [].concat(o.material)) { if (m === invisible) continue; mats.delete(m); // 靶面那張看不見的材質是全站共用的，不能丟
        for (const k of Object.keys(m)) { const v = m[k]; if (v?.isTexture) { v.dispose(); v.image?.close?.(); } } // 一個材質可能掛好幾張圖（顏色、法線、粗糙度…），只丟 map 的話其他張會留在顯示卡裡
        m.dispose(); } });
    for (const t of L.own) { t.dispose(); t.image?.close?.(); } // 原始模型帶進來、換材質時沒接過去的那幾張
  }
  let wanted = new Set();
  // ── 自己接艙上去、再拆掉（這座站可以一直長下去）──
  // 位置與朝向是算出來的，不是寫死的：讓新艙自己的第一個艙口正對 host 那個空口、貼在同一個點上。
  // 所以任何一個艙的模型都接得上任何一面，接上去的艙自己剩下的口還能再接，像積木一樣。
  const compose = (p, q) => new T.Matrix4().compose(p, q, new T.Vector3(1, 1, 1));
  const boxOf = def => new T.Box3(new T.Vector3().fromArray(def.modelBox.min), new T.Vector3().fromArray(def.modelBox.max))
    .applyMatrix4(compose(new T.Vector3().fromArray(def.position), new T.Quaternion().fromArray(def.quaternion)));
  const localOf = (src, p, qInv) => (p.atLocal ? new T.Vector3().fromArray(p.atLocal)
    : new T.Vector3().fromArray(p.at).sub(new T.Vector3().fromArray(src.position)).applyQuaternion(qInv));
  let added = 0;

  /** 哪些艙口還空著：可以接東西上去的地方 */
  function freePorts() {
    const out = [];
    for (const [id, d] of defs) for (const p of d.ports ?? []) if (!p.to) out.push({ module: id, face: p.face, at: p.at, normal: p.normal });
    return out;
  }

  /**
   * 在 host 艙的 face 這一面接一個艙上去，用 proto 這一艙的模型。
   * @returns {object|null} 新艙的定義；接不上回 null（沒有這個口、口已經接了東西、模型沒有艙口）
   */
  function addModule({ host, face, proto }) {
    const h = defs.get(host), port = (h?.ports ?? []).find(x => x.face === face), src = defs.get(proto);
    if (!h || !port || port.to || !src?.ports?.length || !src.modelBox) return null;
    const id = `${proto}+${++added}`;
    if (defs.has(id)) return null;
    const qInv = new T.Quaternion().fromArray(src.quaternion).invert();
    const mine = src.ports[0]; // 拿它的第一個口來對接
    const nLocal = new T.Vector3().fromArray(mine.normal).applyQuaternion(qInv).normalize();
    const pLocal = localOf(src, mine, qInv);
    const dir = new T.Vector3().fromArray(port.normal).normalize(); // host 這個口朝外的方向
    const q = new T.Quaternion().setFromUnitVectors(nLocal, dir.clone().negate()); // 新艙的口要朝回 host
    const at = new T.Vector3().fromArray(port.at);
    const pos = at.clone().sub(pLocal.clone().applyQuaternion(q));
    const ports = src.ports.map((x, i) => ({
      face: x.face, to: i === 0 ? host : null, state: i === 0 ? 'open' : 'closed',
      at: localOf(src, x, qInv).applyQuaternion(q).add(pos).toArray(),
      normal: new T.Vector3().fromArray(x.normal).applyQuaternion(qInv).applyQuaternion(q).toArray(),
    }));
    const def = { ...src, id, position: pos.toArray(), quaternion: q.toArray(), ports, addedFrom: proto, parent: host,
      name: { zh: `${src.name?.zh ?? proto}（自己接的）`, en: `${src.name?.en ?? proto} (added)` } };
    defs.set(id, def); boxes.set(id, boxOf(def));
    near.set(id, new Set([host])); near.get(host).add(id);
    port.to = id; port.state = 'open'; // 本來關著的口打開，通到新艙
    if (here) around(here);
    return def;
  }

  /** 拆掉自己接上去的艙（接在它後面的一起拆）。原本就有的 12 個艙拆不掉 */
  function removeModule(id) {
    const def = defs.get(id);
    if (!def?.addedFrom) return false;
    for (const x of def.ports ?? []) if (x.to && x.to !== def.parent) removeModule(x.to);
    if (here === id) { // 人還在裡面：先回到接它的那一艙的中心，不然會被留在真空裡
      const back = boxes.get(def.parent);
      if (back) { pos.copy(back.getCenter(new T.Vector3())); here = def.parent; }
    }
    drop(id);
    for (const [, d] of defs) for (const x of d.ports ?? []) if (x.to === id) { x.to = null; x.state = 'closed'; }
    defs.delete(id); boxes.delete(id); near.delete(id);
    for (const set of near.values()) set.delete(id);
    return true;
  }

  function around(id) { // 鏡頭在 id 這一艙：它和相鄰的艙要在，其餘放掉
    wanted = new Set([id, ...near.get(id)]); for (const w of wanted) load(w).catch(err => console.warn('inside：載不到', w, err));
    for (const k of [...live.keys()]) if (!wanted.has(k)) drop(k);
  }

  // ── 碰撞：鏡頭的球不能碰到任何三角形，也不能跑到已經載好的艙外面 ──
  const tA = new T.Triangle(), cp = new T.Vector3();
  function bumps(p) {
    for (const L of live.values()) { if (!L.reach.containsPoint(p)) continue; const q = L.tri;
      for (let i = Math.floor((p.x - R) / CELL); i <= Math.floor((p.x + R) / CELL); i++) for (let j = Math.floor((p.y - R) / CELL); j <= Math.floor((p.y + R) / CELL); j++) for (let k = Math.floor((p.z - R) / CELL); k <= Math.floor((p.z + R) / CELL); k++) {
        const a = L.grid.get(cellKey(i, j, k)); if (!a) continue;
        for (const t of a) { const o = t * 9; tA.a.set(q[o], q[o + 1], q[o + 2]); tA.b.set(q[o + 3], q[o + 4], q[o + 5]); tA.c.set(q[o + 6], q[o + 7], q[o + 8]); tA.closestPointToPoint(p, cp); if (cp.distanceToSquared(p) < R * R) return true; } } }
    return false;
  }
  // 兩艙的外框之間有約 0.2–0.3 公尺的空隙（接艙段沒有外框），不放寬的話走到艙口就被擋住、過不去。
  // 放寬只是放鬆這條粗略的韁繩，真正擋人的還是下面的三角形碰撞，所以不會穿牆。
  const roam = new T.Box3();
  const within = p => { for (const id of live.keys()) { roam.copy(boxes.get(id)).expandByScalar(.4); if (roam.containsPoint(p)) return true; } return false; };
  const free = p => within(p) && !bumps(p);
  function slide(from, d) { // 往 d 走；整步會撞就一個軸一個軸試，能走的軸照走（貼著牆滑過去）。一次最多走 8 公分，快的時候分幾段，才不會穿牆
    const n = Math.max(1, Math.ceil(d.length() / .08)), s = d.clone().divideScalar(n), p = from.clone(), t = new T.Vector3();
    for (let i = 0; i < n; i++) { t.copy(p).add(s); if (free(t)) { p.copy(t); continue; } let moved = false;
      for (const ax of ['x', 'y', 'z']) { if (!s[ax]) continue; t.copy(p); t[ax] += s[ax]; if (free(t)) { p.copy(t); moved = true; } } if (!moved) break; }
    return p;
  }
  function whereIs(p) { let best = null, v = Infinity; for (const [id, b] of boxes) if (b.containsPoint(p)) { const s = b.getSize(cp), w = s.x * s.y * s.z; if (w < v) { v = w; best = id; } } return best; }

  // ── 鏡頭：拖曳轉頭、W A S D 或方向鍵、空白鍵與 Shift 上下、滾輪前後。失重：放開按鍵還會滑一小段 ──
  const kibo = defs.get('kibo'), home0 = new T.Vector3().fromArray(HOME.at).add(new T.Vector3().fromArray(kibo?.position ?? [0, 0, 0]));
  const camera = new T.PerspectiveCamera(70, 1, .03, 60), pos = home0.clone(), vel = new T.Vector3();
  const hand = createHand(camera, { scene }); // 第一人稱的手：掛在鏡頭底下，所以鏡頭本身也要進場景
  let yaw = HOME.yaw, pitch = HOME.pitch, flight = null, here = null;
  const keys = new Set(), fwd = new T.Vector3(), side = new T.Vector3(), upv = new T.Vector3(0, 1, 0), e = new T.Euler(0, 0, 0, 'YXZ');
  const aim = () => { e.set(pitch, yaw - Math.PI / 2, 0); camera.quaternion.setFromEuler(e); camera.position.copy(pos); }; // yaw 0 ＝ 看向 +X（左舷，希望號裡面就是往氣閘）
  aim();
  function look(to, from = pos) { const d = to.clone().sub(from); return { yaw: Math.atan2(-d.z, d.x), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) }; }
  // 朝向要用飛到之後的位置算（look 的第二個參數），用現在的位置算會朝錯邊
  function flyTo(to, face) { const a = look(face ?? to.clone().add(fwd), to), dy = Math.atan2(Math.sin(a.yaw - yaw), Math.cos(a.yaw - yaw));
    flight = { from: pos.clone(), to, at: (face ?? to.clone().add(fwd)).clone(), yaw0: yaw, yaw1: yaw + dy, pitch0: pitch, pitch1: clamp(a.pitch, -1.3, 1.3), t: 0, T: clamp(pos.distanceTo(to) / 2.2, .5, 1.6) }; }
  /** 飛到某一點前面約 0.9 公尺、面向它（同一艙裡；別的艙用 jump） */
  function visit(point, normal = null) { const p = new T.Vector3().fromArray(point), n = normal ? new T.Vector3().fromArray(normal) : pos.clone().sub(p).normalize();
    let to = p.clone().addScaledVector(n, .9); if (!free(to)) to = slide(pos, to.clone().sub(pos)); flyTo(to, p); }
  // 站在某一點，哪一邊最空：六個方向各往前試到 3 公尺，回走得最遠的那個。
  // 先看四個水平方向；水平走不到 1.2 公尺（保管室這種直立的小艙）才改看上下，不然抬頭低頭看反而不知道身在哪
  const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]], UPDN = [[0, 1, 0], [0, -1, 0]];
  function openest(at) {
    const p = new T.Vector3(), d = new T.Vector3();
    const reach = v => { d.fromArray(v); let r = .25; for (; r <= 3; r += .25) if (!free(p.copy(at).addScaledVector(d, r))) break; return r - .25; };
    const pick = list => list.reduce((b, v) => (reach(v) > reach(b) ? v : b), list[0]);
    const flat = pick(DIRS); return reach(flat) >= 1.2 ? flat : pick([...DIRS, ...UPDN]);
  }
  /** 直接換到某一艙（畫面那邊先蓋一層再掀開）：鏡頭放在艙的中間，看著最空的那個方向 */
  async function jump(id) {
    around(id); await load(id); // around 先把「要哪幾艙」換過去，不然剛載好的那一艙會被當成沒人要、馬上放掉
    const b = boxes.get(id), c = b.getCenter(new T.Vector3());
    const at = id === 'kibo' ? home0.clone() : c; if (!free(at)) for (const dy of [.3, -.3, .6, -.6]) { const t = at.clone(); t.y += dy; if (free(t)) { at.copy(t); break; } }
    pos.copy(at); vel.set(0, 0, 0); flight = null;
    // 不用外框最長的那個軸：保管室與 Bishop 氣閘是直立的，外框最長的方向反而是一公尺外就有機架的那一邊
    const v = id === 'cupola' ? [0, -1, 0] : openest(at), tgt = at.clone().addScaledVector(new T.Vector3().fromArray(v), 2), a = look(tgt); // 穹頂艙例外：一進去就看向七個窗口（朝地球那一面），那是這一艙唯一要看的東西
    yaw = a.yaw; pitch = v[1] ? clamp(a.pitch, -1.3, 1.3) : 0; aim(); step(0);
  }
  function home() { jump('kibo'); yaw = HOME.yaw; pitch = HOME.pitch; aim(); }

  function step(dt) {
    if (flight) { flight.t += dt; const k = Math.min(1, flight.t / flight.T), s = k * k * (3 - 2 * k); pos.lerpVectors(flight.from, flight.to, s);
      const a = look(flight.at, pos), dy = Math.atan2(Math.sin(a.yaw - flight.yaw0), Math.cos(a.yaw - flight.yaw0)); // 邊走邊看著它：每一格都照現在的位置重算要轉多少。只在起點與終點的角度之間內插的話，從旁邊走過去時目標會先甩出畫面再回來
      yaw = flight.yaw0 + dy * s; pitch = flight.pitch0 + (clamp(a.pitch, -1.3, 1.3) - flight.pitch0) * s; vel.set(0, 0, 0); if (k >= 1) flight = null; }
    else if (dt > 0) {
      camera.getWorldDirection(fwd); side.crossVectors(fwd, upv).normalize(); const a = new T.Vector3(), push = 2.4;
      if (keys.has('KeyW') || keys.has('ArrowUp')) a.add(fwd); if (keys.has('KeyS') || keys.has('ArrowDown')) a.sub(fwd);
      if (keys.has('KeyD') || keys.has('ArrowRight')) a.add(side); if (keys.has('KeyA') || keys.has('ArrowLeft')) a.sub(side);
      if (keys.has('Space')) a.add(upv); if (keys.has('ShiftLeft') || keys.has('ShiftRight')) a.sub(upv);
      if (a.lengthSq()) vel.addScaledVector(a.normalize(), push * dt);
      vel.multiplyScalar(Math.exp(-dt / .45));
      if (vel.lengthSq() > 1e-8) { const to = slide(pos, vel.clone().multiplyScalar(dt)), want = pos.clone().addScaledVector(vel, dt); if (to.distanceToSquared(want) > 1e-10) vel.multiplyScalar(.3); pos.copy(to); }
    }
    aim(); hand.update(dt, vel.length()); const w = whereIs(pos); if (w && w !== here) { here = w; around(w); lightUp(w); if (live.has(w)) reflect(w); onEnter(w); }
  }

  // ── 點與滑過 ──
  const ray = new T.Raycaster(), ndc = new T.Vector2();
  function hitAt(cx, cy, el) {
    const b = el.getBoundingClientRect(); ndc.set((cx - b.left) / b.width * 2 - 1, 1 - (cy - b.top) / b.height * 2); ray.setFromCamera(ndc, camera);
    const all = ray.intersectObjects([...marks.values(), ...extra, ...pickables], false);
    // 機架位的靶面貼在機架前緣：擋在它前面的如果是真的東西（冰箱、抽屜、艙口、燈、實驗的圓點）就算那一件，
    // 是平的機架面或艙壁才算這一格。只比「是哪一類」，不比差幾公分，模型裡機架面與靶面本來就在同一個深度
    const real = all.find(x => !x.object.userData.plate) ?? null, plate = all.find(x => x.object.userData.plate) ?? null;
    const front = real?.object.userData;
    // 擋在靶面前面的如果是模型裡有名字的設備（冰箱、抽屜、艙口、燈），就算那一件；是平的機架面、艙壁，或是整艙一塊網格、那一塊沒有名字，才算這一格。
    // 另加一條：靶面比擋著的東西遠超過 30 公分，就是隔著牆打到別的艙，不算
    const flat = !real || ((!front.part || front.kind === 'rack' || front.kind === 'wall') && plate?.distance <= real.distance + .3);
    const h = plate && flat ? plate : real; if (!h) return null;
    const u = h.object.userData, n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : ray.ray.direction.clone().negate(); if (n.dot(ray.ray.direction) > 0) n.negate();
    // 點到艙口：最近的那個接口通往哪一艙、開著還是關著（modules.json 的 ports）
    const port = u.kind === 'hatch' && !u.to ? (defs.get(u.module)?.ports ?? []).map(q => [q, h.point.distanceToSquared(cp.fromArray(q.at))]).sort((a, b) => a[1] - b[1])[0]?.[0] : null;
    const via = port && hatchTo(port, u.module, here);
    return { ...u, ...(port && { to: via, state: port.state, face: port.face }), distance: h.distance, point: h.point.toArray(), normal: n.toArray(), object: h.object };
  }
  // 滑過的東西：機櫃、設備、艙口一個框（半透明的面加邊）；牆和燈不框，太大
  const boxMat = new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .07, depthWrite: false, toneMapped: false }), edgeMat = new T.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: .9, toneMapped: false });
  const glow = new T.Group(), glowBox = new T.Mesh(new T.BoxGeometry(1, 1, 1), boxMat), glowEdge = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(1, 1, 1)), edgeMat);
  glow.add(glowBox, glowEdge); glow.visible = false; glow.renderOrder = 3; scene.add(glow);
  const boundsOf = o => (o.userData.bounds ??= new T.Box3().setFromObject(o));
  function frame(h, colour = 0xffffff) {
    if (!h || h.kind === 'wall' || h.kind === 'light') { glow.visible = false; return; }
    const b = boundsOf(h.object), s = b.getSize(new T.Vector3()); if (s.length() > 4.5 && !h.slot) { glow.visible = false; return; }
    if (h.slot) { h.object.getWorldPosition(glow.position).addScaledVector(new T.Vector3().fromArray(h.slot.normal), .01); h.object.getWorldQuaternion(glow.quaternion); glow.scale.set(h.slot.width - .02, h.slot.height - .04, .02); } // 機架面掛在艙底下：要全站座標，不是艙內座標。normal 朝艙內，往那邊挪 1 公分才不會跟機架面疊在一起閃爍
    else { b.getCenter(glow.position); glow.quaternion.identity(); glow.scale.copy(s).addScalar(.02); }
    edgeMat.color.set(colour); boxMat.color.set(colour); glow.visible = true;
  }

  // 有實驗在跑的地方：一顆發光的小圓點，顏色是那個實驗的結果。同一點多個實驗疊在一起
  const dot = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.beginPath(); g.arc(32, 32, 26, 0, 7); g.fill(); g.lineWidth = 6; g.strokeStyle = '#0008'; g.stroke(); const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; return t; })();
  const marks = new Map(), markMats = new Map();
  function mark(key, point, colour, normal = null) {
    let s = marks.get(key); if (colour == null) { if (s) { scene.remove(s); marks.delete(key); } return; }
    let m = markMats.get(colour); if (!m) markMats.set(colour, m = new T.SpriteMaterial({ map: dot, color: colour, depthTest: true, toneMapped: false }));
    if (!s) { s = new T.Sprite(m); s.scale.setScalar(.07); s.renderOrder = 4; s.userData = { kind: 'mark', key }; scene.add(s); marks.set(key, s); } s.material = m;
    s.position.fromArray(point); if (normal) s.position.addScaledVector(new T.Vector3().fromArray(normal), .04);
  }

  let off = null;
  function attach(el, { onPick = () => {}, onHover = () => {} } = {}) {
    detach(); const ptr = new Map(); let drag = 0, pinch = 0, hoverAt = 0, hovered = null;
    const span = () => { const [a, b] = [...ptr.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    const down = ev => { try { el.setPointerCapture(ev.pointerId); } catch { /* 抓不住就算了 */ } ptr.set(ev.pointerId, { x: ev.clientX, y: ev.clientY }); drag = 0; pinch = ptr.size === 2 ? span() : 0; el.focus({ preventScroll: true }); };
    const move = ev => { const p = ptr.get(ev.pointerId);
      if (!p) { const now = performance.now(); if (now - hoverAt < 60) return; hoverAt = now; const h = hitAt(ev.clientX, ev.clientY, el); // 滑過最多每 60 毫秒找一次：射線要打幾萬個三角形
        if ((h?.object ?? null) !== (hovered?.object ?? null)) { hovered = h; frame(h); } el.style.cursor = h ? 'pointer' : 'grab'; onHover(h, ev.clientX, ev.clientY); return; }
      const dx = ev.clientX - p.x, dy = ev.clientY - p.y; p.x = ev.clientX; p.y = ev.clientY; drag += Math.abs(dx) + Math.abs(dy);
      if (ptr.size === 2) { const s = span(); if (pinch) { camera.getWorldDirection(fwd); pos.copy(slide(pos, fwd.multiplyScalar((s - pinch) * .006))); } pinch = s; return; }
      if (drag > 4) { flight = null; yaw -= dx * .0042; pitch = clamp(pitch - dy * .0036, -1.45, 1.45); el.style.cursor = 'grabbing'; } };
    const up = ev => { if (!ptr.delete(ev.pointerId)) return; if (ptr.size === 0 && drag <= 4 && ev.type === 'pointerup') { const h = hitAt(ev.clientX, ev.clientY, el); if (h) onPick(h); } pinch = ptr.size === 2 ? span() : 0; el.style.cursor = 'grab'; };
    const wheel = ev => { ev.preventDefault(); flight = null; camera.getWorldDirection(fwd); pos.copy(slide(pos, fwd.multiplyScalar(clamp(-ev.deltaY, -120, 120) * .004))); };
    const kd = ev => { if (ev.target !== el) return; if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight'].includes(ev.code)) { keys.add(ev.code); flight = null; ev.preventDefault(); } };
    const ku = ev => keys.delete(ev.code), blur = () => keys.clear(), leave = () => { hovered = null; frame(null); onHover(null); };
    el.style.touchAction = 'none'; el.style.cursor = 'grab'; if (!el.hasAttribute('tabindex')) el.tabIndex = 0;
    const on = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['pointerleave', leave], ['wheel', wheel, { passive: false }], ['keydown', kd], ['keyup', ku], ['blur', blur]];
    for (const [k, f, o] of on) el.addEventListener(k, f, o); off = () => { for (const [k, f, o] of on) el.removeEventListener(k, f, o); keys.clear(); frame(null); };
  }
  function detach() { off?.(); off = null; }

  // 開場：希望號和它旁邊的艙
  wanted = new Set([start, ...near.get(start)]); await load(start); here = null; step(0); await Promise.allSettled([...near.get(start)].map(load)); reflect(start);

  return {
    scene, camera, boxes, hand, update: step, attach, detach, visit, jump, home, mark, frame, load,
    addModule, removeModule, freePorts, get defs() { return defs; },
    /** 畫面正中央瞄到什麼（第一人稱的準心打到的東西） */ aimAt(el) { const b = el.getBoundingClientRect(); return hitAt(b.left + b.width / 2, b.top + b.height / 2, el); },
    get here() { return here; }, get at() { return pos.toArray(); }, get loaded() { return [...live.keys()]; }, // at：鏡頭現在的位置，測試用 neighbours: id => [...(near.get(id) ?? [])],
    /** 加進射線的其他東西（例如樣品座的瓶子）：打到的話回它的 userData */ set extra(list) { extra.splice(0, extra.length, ...list); },
    get pose() { return { at: pos.toArray(), yaw, pitch }; }, set pose(p) { pos.fromArray(p.at); yaw = p.yaw; pitch = p.pitch; aim(); },
    /** 某一點在畫面上的位置（CSS 像素）；在鏡頭後面回 null */ screenOf(point, w, h) { const v = new T.Vector3().fromArray(point).project(camera); if (v.z > 1 || v.z < -1) return null; return { x: (v.x + 1) / 2 * w, y: (1 - v.y) / 2 * h }; },
    /** 穹頂艙的窗外蓋：窗外有東西可以看的時候才打開 */ openShutters(open = true) { openSky = open; for (const o of shutters) o.visible = !open; },
    setAspect(a) { camera.aspect = a; camera.updateProjectionMatrix(); }, materials: mats,
  };
}

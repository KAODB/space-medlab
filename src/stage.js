// 實驗室的畫面。艙內：NASA 的太空站艙內模型（12 個艙），鏡頭可以飛到任何地方，每一樣東西都點得到（inside.js）。
// 艙外：NASA 的太空站模型與衛星實拍的地球，樣品座放在希望號的艙外平台；拖曳是鏡頭繞著樣品座轉。
import * as T from 'three';
import { createFilm } from './film.js';
import { createInside } from './inside.js';
import { frameOf } from './exterior.js';
import { createExterior, SPOT, VIEW } from './exterior.js';
import { createSamples } from './samples.js';
import { utcMs } from './env.js';

const R = Math.PI / 180, clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export async function createStage(canvas, { base = '', env, modules, racks = [], onPick = () => {}, onHover = () => {}, onState = () => {}, onInsidePick = () => {}, onInsideHover = () => {} } = {}) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.VSMShadowMap;
  const film = createFilm(renderer, { glare: .03 }), samples = createSamples(film), rack = samples.group, camera = new T.PerspectiveCamera(31, 1, .03, 400);
  const q1 = new T.Quaternion(), e1 = new T.Euler(), v1 = new T.Vector3(), v2 = new T.Vector3(), TILT = [14 * R, -9 * R, 5 * R];
  const coarse = matchMedia('(pointer: coarse)').matches, CALM = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ── 艙內：整座太空站，只載鏡頭所在的艙和隔壁的艙 ──
  const subject = new T.Group(), forget = () => film.forget(subject); // 艙載進來或放掉以後，film 依主角分組的快取要作廢，不然新的艙會在「主角」那一趟被整個再畫一次
  const inside = await createInside({ base, renderer, film, modules, racks, cap: coarse ? 512 : 1024, onLoad: forget, onDrop: forget }); inside.scene.add(subject); // film.js 要一個主角：給空的，整個艙都當背景曝光
  const hands = { onPick: onInsidePick, onHover: onInsideHover }, veil = canvas.parentElement?.querySelector('#veil');
  // 穹頂艙的窗外：飛到穹頂艙才載地球的影像（約 5 MB），載好之後把七片窗外蓋打開。天空畫在最遠的深度，只有窗戶那幾塊沒被艙壁擋住
  let sky = null, skyNear = null, skyAsked = false;
  function windows() {
    if (skyAsked) return; skyAsked = true;
    (async () => {
      const [{ createSky }, { createNear }] = await Promise.all([import('./sky.js'), import('./near.js')]);
      const tex = new T.TextureLoader(), img = f => tex.loadAsync(base + f);
      const [day, night] = await Promise.all([img('assets/earth-day-4k.jpg'), img('assets/earth-night-4k.jpg')]);
      const px = coarse ? 512 : 1024, tiles = (kind, n) => createNear({ url: (r, c) => `${base}assets/near/${kind}-${r}-${c}.webp`, deg: 22.5, px: n, rows: 6, top: 67.5, size: n });
      skyNear = { day: tiles('day', px), top: tiles('top', px / 2), night: tiles('night', px) };
      sky = createSky({ quality: coarse ? .5 : .7, day, night, near: skyNear });
      inside.scene.add(sky.mesh); film.forget(subject); inside.openShutters(); // forget：場景多了一樣東西，film 要重新分「主角」與「背景」，不然天空會被當成主角畫進另一層
    })().catch(err => { console.warn('stage：穹頂艙的窗外載不起來', err); skyAsked = false; });
  }
  /** 到某一艙的某一點前面：換艙時畫面先暗下來再亮，同一艙裡用飛的 */
  let goTok = 0;
  async function goto(id, point = null, normal = null) {
    const my = ++goTok, far = id && id !== inside.here;
    if (far) {
      veil?.classList.add('on'); await new Promise(r => setTimeout(r, CALM ? 0 : 260));
      if (my !== goTok) return false; // 這段期間又點了別的地方：那一次接手，遮罩留給它
      try { await inside.jump(id); } catch (err) { console.warn('stage：到不了', id, err); } finally { if (my === goTok) veil?.classList.remove('on'); }
      onInsideHover(null); // 上一艙的提示框要收掉，不然會留在畫面上直到滑鼠再動一次
      if (my !== goTok) return false; // 載入期間又點了別的：鏡頭讓給最後點的那個
    }
    if (point) inside.visit(point, normal);
    return true;
  }

  // ── 艙外（要用到才載入：太空站模型與地球影像共約 30 MB）──
  const at = new T.Vector3().fromArray(SPOT), outV = { ...VIEW, c: 0 }, aimAt = at.clone(), Q0 = new T.Quaternion(), AXIS = new T.Vector3(0, 1, 0); // 繞樣品座自己的垂直軸左右慢慢擺，各約 30 度：軸不歪，不會豎起來蓋到畫面上的字；不轉整圈，十個瓶子才不會排成一直線互相擋住
  let out = null, outer = null, loading = null, f = null, tNow = utcMs(env.fetchedAt) / 1000, litAt = -1e12, litWall = 0, litF = null, swing = 0, D1 = VIEW.d;
  const quality = !coarse && renderer.capabilities.maxTextureSize >= 8192 ? 1 : .5;
  const lookFrom = () => { const az = outV.az * R, el = outV.el * R; aimAt.set(outV.c, 0, 0).applyQuaternion(rack.quaternion).add(at); camera.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(outV.d).add(aimAt); camera.up.set(0, 1, 0); camera.lookAt(aimAt); }; // aimAt：鏡頭繞著座上的哪一點轉。放大時沿著座移到那一瓶旁邊，之後座慢慢擺、鏡頭繞著轉，那一瓶都還在畫面裡
  function load() {
    loading ??= createExterior({ renderer, base, quality }).then(x => { out = x; out.materials.forEach(m => film.expose(m)); outer = new T.Scene(); outer.add(out.group, rack);
      const keep = { ...outV }; Object.assign(outV, VIEW, { c: 0 }); lookFrom(); Q0.copy(camera.quaternion).multiply(q1.setFromEuler(e1.set(...TILT, 'YXZ'))); Object.assign(outV, keep); f = out.frame(env, tNow); });
    return loading;
  }
  function relight(force) { // 樣品四周的環境光：畫面時間過了 3 秒就重拍，每秒最多 20 次（手機 8 次）。拍得不夠勤，瓶子跟座會隔一陣子突然亮一下或暗一下。晨昏那幾分鐘四周的光差一萬倍，只要陽光或天色跟上次拍的時候不一樣，每一格都要拍，手機也是：慢 0.1 秒，還亮著的舊環境光乘上已經拉高的曝光，瓶子會白閃一下
    const same = f.beam === litF?.beam && f.dim === litF.dim; if (!force && (Math.abs(tNow - litAt) < 3 || same && performance.now() - litWall < (coarse ? 120 : 50))) return;
    rack.visible = false; const e = out.light(renderer, outer, film, f, at); rack.visible = true; outer.environment = e.texture; outer.environmentIntensity = e.intensity; litAt = tNow; litWall = performance.now(); litF = f;
  }

  // ── 切換、時間 ──
  const SNAP = 12; // 換地方或一次跳很遠的時候，頭幾幀的曝光直接到位。補光燈跟著曝光調，曝光一幀最多拉高幾倍，夜裡要好幾幀才拉得到幾萬倍
  let mode = 'inside', token = 0, snap = SNAP;
  async function show(where, finish = null) { // 'outside' 到艙外；其他（艙內、冷藏）都是艙內
    const my = ++token;
    if (where !== 'outside') { if (mode !== 'inside') { mode = 'inside'; inside.attach(canvas, hands); snap = SNAP; size(); } return; }
    if (mode === 'outside') { samples.finish(finish); return; }
    onState({ loading: !out }); await load(); if (my !== token) { onState({ loading: false }); return; } onState({ loading: false });
    inside.detach(); canvas.style.touchAction = 'pan-y'; // 手機上：上下滑照樣捲頁面，左右滑才轉鏡頭；兩指仍然可以拉近拉遠
    rack.position.copy(at); lookFrom(); out.update({ camera, f, at, turn: rack.quaternion }); relight(true);
    samples.finish(finish); mode = 'outside'; grip = null; snap = SNAP; film.forget(rack); size();
  }
  let warp = 0; // 這一幀場景時間走了幾秒。快轉時自動曝光照場景時間跟上，經過日出日落才不會閃白或全黑（真的相機也是照它看到的亮度變化反應，我們是把時間加快了）
  function setTime(tUnixS, { jump = false } = {}) { warp = Math.max(warp, Math.abs(tUnixS - tNow)); tNow = tUnixS; if (out) f = out.frame(env, tNow); if (jump) snap = SNAP; }

  // ── 尺寸、畫質 ──
  let ratio = Math.min(devicePixelRatio || 1, 2), fine = 1.5, W = 1, H = 1, slow = 0;
  let frame = null, shrink = 1, axis = 0; // axis：樣品座放在畫面上的哪個水平位置（像素），放大的時候從這裡算。 frame：疊在畫面上的面板留下來的那一塊（CSS 像素，相對於畫布）；null＝沒有面板要讓。shrink：艙外畫面縮小了幾倍
  function aim() { // 艙外的樣品座不能被疊在畫面上的面板蓋住：移鏡頭的畫面中心
    if (!W || !H) return; camera.aspect = W / H; camera.fov = Math.min(31, 2 * Math.atan(Math.tan(24 * R) / camera.aspect) / R); camera.clearViewOffset(); shrink = 1; axis = W / 2;
    const th = Math.tan(camera.fov * R / 2) * camera.aspect, cx = frame && (frame.x0 + frame.x1) / 2, cy = frame && (frame.y0 + frame.y1) / 2; // th：水平半視角的正切
    const needW = samples.size.L + .038, needH = .125 * (samples.size.L + .038) / .29; // 座會慢慢轉，連透視與留邊要這麼寬、這麼高（座有多長跟著候選配方的數量變）
    if (frame && !frame.lift && mode === 'outside') { // 那一塊放不下（地圖放大、視窗矮）就把整個畫面縮小，最多縮到 0.45
      const ppm = W / 2 / (D1 * th); shrink = clamp(Math.min((frame.x1 - frame.x0) / (needW * ppm), (frame.y1 - frame.y0) / (needH * ppm)), .45, 1); // ppm：預設距離下一公尺是幾個像素
      axis = cx; camera.setViewOffset(W, H, W / 2 - cx / shrink, H / 2 - cy / shrink, W / shrink, H / shrink);
    }
    camera.updateProjectionMatrix();
  }
  function size() { W = canvas.clientWidth; H = canvas.clientHeight; if (!W || !H) return; renderer.setPixelRatio(ratio); renderer.setSize(W, H, false); film.setSize(W * ratio, H * ratio, ratio, fine); aim(); inside.setAspect(W / H); }
  new ResizeObserver(size).observe(canvas); size();

  // ── 艙外的操作：拖曳、滾輪或兩指縮放、點一下瓶子（艙內的操作在 inside.js）──
  const ray = new T.Raycaster(), ptr = new Map(), ndc = new T.Vector2(); let drag = null, pinch = 0, held = false;
  const partAt = e => { const b = canvas.getBoundingClientRect(); ndc.set((e.clientX - b.left) / b.width * 2 - 1, 1 - (e.clientY - b.top) / b.height * 2); ray.setFromCamera(ndc, camera); return ray.intersectObjects(samples.proxies, false)[0]?.object.userData.cand ?? null; };
  const turn = (dx, dy) => { grip = null; outV.az -= dx * .35; outV.el = clamp(outV.el + dy * .3, -75, 80); };
  let grip = null; // 游標正在放大哪裡：{ px：游標在哪裡, at：什麼時候, u：那一點的位置（跟 c 同一把尺）, v：在座上的哪裡（離中間幾公尺，對焦用）}。游標沒動就一直是同一點
  const turnOf = x => (x - axis) / shrink / (W / 2) * Math.tan(camera.fov * R / 2) * camera.aspect; // 畫布上的水平位置 → 離畫面中心多斜（正切）
  const see = () => { camera.updateMatrixWorld(); return [v1.copy(rack.position).applyMatrix4(camera.matrixWorldInverse), v2.setFromMatrixColumn(rack.matrixWorld, 0).transformDirection(camera.matrixWorldInverse)]; }; // 從鏡頭看出去，座的中間在哪裡、座朝哪個方向
  // px：游標（或兩指中間）在畫布上的水平位置。游標指著哪一瓶，放大的時候那一瓶就留在原地；沒給（鍵盤）就對著中間。same：兩指縮放，手指移動也抓著同一點
  const zoom = (k, px, same = false) => {
    const o = outV, end = .126 / D1, was = o.d, now = performance.now(), [c, a] = see();
    const t = px !== undefined ? turnOf(px) : 0, w = a.x + t * a.z, q = w / Math.max(w * w, .15); // t：要對著放大的地方在畫面上多斜。q：沿著座移鏡頭，座斜著的時候要移得比較多；幾乎排成一直線時就不移
    if (px === undefined) grip = null; else { if (!grip || now - grip.at > 600 || (!same && Math.abs(px - grip.px) > 2)) grip = { px, u: o.c + t * was * q, v: clamp(-(c.x + t * c.z) * w / (w * w + .002), -.1, .1) }; grip.at = now; }
    const u = grip ? grip.u : o.c + t * was * q, h = .013; o.d = clamp(o.d * k, D1 * .55, D1 * 2.2);
    const far = o.d, side = Math.min(end, frame && !frame.lift ? turnOf(frame.x1 - 6) : end); // side：右邊最多到哪裡（右上角的面板會蓋到）
    const most = .126 * Math.max(0, 1 - o.d / D1); // 最多移到樣品座的一頭留在原來的位置；回到預設大小時剛好是 0
    if (grip) o.c = clamp(u - t * far * q, u + h - side * far, u - h + end * far); // 那一瓶（瓶蓋半徑約 11 毫米）要整個在畫面裡，也不能被面板蓋到
    o.c = clamp(o.c, -most, most); return was / o.d;
  };
  const span = () => { const [a, b] = [...ptr.values()]; return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); };
  canvas.addEventListener('pointerdown', e => { if (mode === 'inside') return; try { canvas.setPointerCapture(e.pointerId); } catch { /* 抓不住就算了（指標已經不在、或是程式派出來的事件）：這一行丟出例外的話，下面記點、拖曳、點選全部不會跑，連點一下換配方都會失效 */ } ptr.set(e.pointerId, e); held = true; drag = { far: ptr.size > 1 ? 99 : 0, sx: 0, sy: 0 }; pinch = ptr.size === 2 ? span() : 0; grip = null; onHover(null); });
  canvas.addEventListener('pointermove', e => { if (mode === 'inside') return;
    if (!ptr.has(e.pointerId)) { const p = partAt(e); canvas.style.cursor = p == null ? 'grab' : 'pointer'; onHover(p, e.clientX, e.clientY); return; }
    const last = ptr.get(e.pointerId), dx = e.clientX - last.clientX, dy = e.clientY - last.clientY, touch = e.pointerType === 'touch'; ptr.set(e.pointerId, e); // 每根手指只跟自己上一個位置比：兩指縮放完、先放開一根時，鏡頭才不會跳
    if (ptr.size > 2) return;
    if (ptr.size === 2) { const [a, b] = [...ptr.values()]; pinch *= zoom(pinch / Math.max(1, span()), (a.clientX + b.clientX) / 2 - canvas.getBoundingClientRect().left, true); return; } // pinch：現在這個大小對應的指距。撐過最大倍率的那一段不算，捏回原來的指距就回到原來的大小
    drag.far += Math.abs(dx) + Math.abs(dy); drag.sx += Math.abs(dx); drag.sy += Math.abs(dy);
    if (drag.far > 4 && (!touch || drag.sx > drag.sy)) turn(dx, touch ? 0 : dy); // 手指：只有左右滑才轉鏡頭。上下滑是在捲頁面，瀏覽器接手之前送來的那幾下不能拿來轉（不然每次滑過畫面，鏡頭都會被帶歪）
  });
  const lift = e => { if (mode === 'inside') return; if (!ptr.delete(e.pointerId)) return; if (ptr.size === 0) { held = false; if (e.type === 'pointerup' && drag.far <= 4) { const p = partAt(e); if (p != null) onPick(p); } } pinch = ptr.size === 2 ? span() : 0; };
  canvas.addEventListener('pointerup', lift); canvas.addEventListener('pointercancel', lift); canvas.addEventListener('pointerleave', () => { if (mode !== 'inside') onHover(null); });
  canvas.addEventListener('wheel', e => { if (mode === 'inside') return; e.preventDefault(); zoom(Math.exp(clamp(e.deltaY, -120, 120) * .0016), e.clientX - canvas.getBoundingClientRect().left); }, { passive: false });
  canvas.addEventListener('keydown', e => { if (mode === 'inside') return; const k = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[e.key]; if (k) { turn(...k); e.preventDefault(); } else if (e.key === '+' || e.key === '=') zoom(.9); else if (e.key === '-') zoom(1.1); });

  let sharpAt = 0; // 對焦在幾公尺外
  const focus = (real, now) => { // 自動對焦：游標放大的那一瓶。沒有的話挑畫面上最顯眼的：越靠近鏡頭、越靠近畫面中間，分量越重。照分量平均，不是挑一瓶，慢慢轉的時候焦點才不會跳。花約 0.2 秒對過去
    const [c, a] = see(); let u = grip?.v, all = 0, sum = 0;
    if (u === undefined) { for (const { visible, position: { x } } of Object.values(samples.vials)) if (visible) { const z = -(c.z + x * a.z), t = (c.x + x * a.x) / z, m = z ** -16 * Math.exp(-((t / .3) ** 2)); all += m; sum += m * x; } u = all ? sum / all : 0; }
    const z = -(c.z + u * a.z); sharpAt = now ? z : sharpAt + (z - sharpAt) * (1 - Math.exp(-real / .2)); return sharpAt;
  };

  // ── 每一幀 ──
  let cold = 0, tried = false, last = performance.now(), clock = 0, rate = 1, soft = 0, dusk = 0, dawn = 1; // soft：快轉停下來以後，還有幾秒要繼續疊（疊到跟現在的畫面一樣為止，亮度才不會跳）；dusk：晨昏那幾分鐘是 1，過後慢慢回到 0；dawn：照到樣品的陽光淡入到幾成；rate：畫面時間跑得比真的快幾倍（抹平過的）
  inside.attach(canvas, hands); // 一開場就在艙內
  const loop = now => {
    const real = Math.min(.1, (now - last) / 1000); last = now; clock += real; if (!W || !H) return;
    slow = slow * .95 + real * .05; if (slow > .04 && (fine > 1 || ratio > 1) && clock > 4) { if (fine > 1) fine = 1; else ratio = Math.max(1, ratio * .82); slow = .02; size(); } // 跟不上就先不把主角畫細，再降解析度
    const jumped = snap > 0, dt = jumped ? (snap--, 10) : Math.max(real, warp); soft = warp > real * 2 ? 3 : soft - real; rate += ((jumped ? 1 : warp / Math.max(real, .001)) - rate) * .2; warp = 0;
    if (mode === 'inside') {
      if (inside.here === 'cupola') windows();
      if (sky) { const g = frameOf(env, tNow);
        sky.update({ sunDir: g.sunDir, lvlhToEarth: g.toEarth }); // 艙內的座標就是左舷、天頂、前進，跟天空算的是同一組，不用再轉
        skyNear.day.update(g.latDeg, g.lonDeg, real); skyNear.top.update(g.latDeg, g.lonDeg, real); skyNear.night.update(g.latDeg, g.lonDeg, real, g.sunDir.y < .1); }
      inside.update(real); film.render(inside.scene, inside.camera, dt, { lo: .7, hi: 1.4, subject }); return;
    }
    if (!held) swing += real * .064; rack.position.copy(at); rack.quaternion.copy(Q0).multiply(q1.setFromAxisAngle(AXIS, .16 + .55 * Math.sin(swing))); lookFrom(); out.update({ camera, f, at, turn: rack.quaternion, real, rate }); relight(false); const look = out.exposure(f);
    camera.updateMatrixWorld(); if (v2.copy(f.sunDir).applyQuaternion(q1.copy(camera.quaternion).invert()).z < -.1) { v2.copy(f.sunDir).multiplyScalar(1e4).add(camera.position).project(camera); if (Math.max(Math.abs(v2.x), Math.abs(v2.y)) < 1.3) look.sun = { x: v2.x, y: v2.y, bare: 46200 * f.beam }; } // 太陽在鏡頭前面，而且在畫面裡或剛離開畫面。46200：日面的亮度（sky.js 的 DISC 乘上邊緣變暗的平均）
    samples.update(camera, aimAt);
    // 快轉時太陽一兩格就升起或落下，整個畫面會突然一亮或一暗。縮時攝影每一格曝光比較久，前後的光本來就疊在一起：最近約 0.1 秒（600 倍時 0.3 秒，不然往下看時雲一片一片掃過去，畫面會跟著閃）的背景照樣疊起來；日落後（與日出前）那幾分鐘只剩天邊一條光，疊到 0.5 秒也看不出拖影，從白天接到夜裡才平順。最後一秒慢慢收掉（1 - soft）：疊的時候地面在移動，會糊掉幾個像素，突然不疊的話整片會在一格之內變清楚
    const fast = soft > 0 && !jumped, ease = s => 1 - Math.exp(-real / s); dusk = fast && f.beam < 1 && f.dim < 1 ? 1 : Math.max(0, dusk - real / .6);
    // 快轉時太陽一格就全部露出來，樣品會突然全亮：讓陽光花約 0.2 秒照上來。從 .35 開始：日出前照著樣品的是天邊的光，曝光一降就沒了，陽光要馬上補到差不多亮
    dawn = fast ? dawn + (+(f.beam > 0) - dawn) * ease(.15) : 1; look.keep = fast ? Math.max(1 - soft, ease(Math.max(.1 + .4 * dusk, .3 * clamp(rate / 300 - .5, 0, 1)))) : 1; look.sunlight = (.35 + .65 * dawn) ** 2;
    const draw = () => film.render(outer, camera, dt, { ...look, subject: rack, focus: focus(real, jumped), blur: 3.6 * shrink / Math.min(outV.d, VIEW.d) * W * ratio / 1280 }); // 43 毫米鏡頭，半公尺外開 f/9，退遠就把光圈開大（1.1 公尺約 f/4），背景一直維持同樣的模糊：樣品離鏡頭只有半公尺，四百公里外的地球不可能同時對到焦。樣品對到焦，30 公尺外的太空站與地球都沒對到，邊緣跟貼圖一樣模糊，看起來才像拍的
    if (!tried) { tried = true; samples.frost(1); draw(); samples.frost(cold); } // 冰的樣子到艙外的第一格先偷畫一次（那時遮罩還蓋著）：留到真的結冰那一刻才第一次畫，顯示卡要編譯，快轉會頓 0.3 秒
    draw();
  };
  let running = true; renderer.setAnimationLoop(loop);
  return {
    /** 畫不畫：3D 那一頁藏起來時停掉（顯示卡與電池不用一直跑），回到那一頁再開。停的那段時間不算進鏡頭的擺動與曝光的過渡 */
    run(on) { on = !!on; if (on === running) return; running = on; if (on) last = performance.now(); renderer.setAnimationLoop(on ? loop : null); },
    get running() { return running; },
    /** 架上放哪幾瓶：一個候選配方一瓶。座的長短變了，鏡頭的遠近跟著改 */
    setSamples(list) { const was = samples.size.L; samples.setSamples(list); const L = samples.size.L; if (L === was) return; D1 = clamp(VIEW.d * L / .252, .24, .6); outV.d = D1; size(); },
    /** ('cabin'｜'cold'｜'outside', 外表材質)：艙外是艙外的畫面，艙內與冷藏都在艙內；艙外的樣品座與標籤照外表材質換樣子 */ show,
    /** 現在是什麼時刻（UTC 秒）；jump＝一次跳很遠，曝光直接到位 */ setTime,
    /** 結冰了幾成 */ setFrost: k => samples.frost(cold = k),
    /** 換一份環境資料（太空站的軌道更新了） */ setEnv: e => { env = e; if (out) f = out.frame(env, tNow); },
    /** 先在背景把艙外載好 */ preload: load,
    /** 艙外的樣品座讓開疊在畫面上的面板。b = { x0, x1, y0, y1：面板左邊剩下的那一塊；sideBottom：右上角面板的下緣；posRight：左上角面板的右緣 }，都是 CSS 像素、相對於畫布；手機上面板排在畫面下面，只給 { lift: true, y1：離底邊多遠 }；null＝沒有東西要讓 */ setFrame: b => { frame = b; aim(); },
    get mode() { return mode; }, canvas, renderer,
    /** 艙內：goto(艙, 點, 法線) 到那裡、mark(代號, 點, 顏色, 法線) 放一顆圓點（顏色 null＝拿掉）、here 鏡頭在哪一艙 */
    get memory() { return { ...renderer.info.memory }; }, get out() { return out; }, // out：艙外那一組（太空站、天空、燈），測試用 // 顯示卡上現在有幾張圖、幾個幾何：測記憶體有沒有漏用的
    inside: { goto, home: () => inside.home(), mark: (k, p, c, n) => inside.mark(k, p, c, n), get here() { return inside.here; }, get at() { return inside.at; }, get sky() { return sky; }, get scene() { return inside.scene; }, get camera() { return inside.camera; }, get hand() { return inside.hand; }, get pose() { return inside.pose; }, set pose(v) { inside.pose = v; }, aimAt: el => inside.aimAt(el),
      addModule: o => inside.addModule(o), removeModule: id => inside.removeModule(id), freePorts: () => inside.freePorts(), get defs() { return inside.defs; }, get boxes() { return inside.boxes; }, get loaded() { return inside.loaded; }, screenOf: p => inside.screenOf(p, W, H) }, // sky、scene：測試用
  };
}

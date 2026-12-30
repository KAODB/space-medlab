// 實驗室的畫面。艙內：NASA 在希望號拍的照片當底；艙外：NASA 的太空站模型與衛星實拍的地球。同一個樣品座在兩邊之間移動。
// 艙內的鏡頭不能動（背景是照片），所以拖曳是轉樣品座；艙外拖曳是鏡頭繞著樣品座轉。
import * as T from 'three';
import { createFilm } from './film.js';
import { createInterior } from './interior.js';
import { createExterior, SPOT, VIEW } from './exterior.js';
import { createSamples } from './samples.js';
import { utcMs } from './env.js';

const R = Math.PI / 180, clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export async function createStage(canvas, { base = '', env, onPick = () => {}, onHover = () => {}, onState = () => {} } = {}) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.VSMShadowMap;
  const film = createFilm(renderer, { glare: .03 }), samples = createSamples(film), rack = samples.group, camera = new T.PerspectiveCamera(31, 1, .03, 400);
  const q1 = new T.Quaternion(), e1 = new T.Euler(), v1 = new T.Vector3(), v2 = new T.Vector3(), TILT = [14 * R, -9 * R, 5 * R];

  // ── 艙內 ──
  const room = await createInterior({ base }); room.materials.forEach(m => film.expose(m));
  const cabin = new T.Scene(); cabin.add(room.group, rack);
  const eye = room.eye.position.clone(), eq = room.eye.quaternion.clone(), fwd = new T.Vector3(0, 0, -1).applyQuaternion(eq), up = new T.Vector3(0, 1, 0).applyQuaternion(eq), right = new T.Vector3().crossVectors(fwd, up);
  // 希望號的燈在走道上方左右兩排：兩盞有影子的燈補上方向感，其餘的光來自四周（照片本身）
  const lamps = [-1, 1].map(sgn => { const l = new T.DirectionalLight(0xfff6ea, 1.1); l.castShadow = true; l.shadow.mapSize.set(1024, 1024); l.userData.sgn = sgn;
    Object.assign(l.shadow.camera, { left: -.16, right: .16, top: .16, bottom: -.16, near: .2, far: 1.1 }); Object.assign(l.shadow, { radius: 5, blurSamples: 8, bias: -.0004, normalBias: .0006 }); cabin.add(l, l.target); return l; });
  const inV = { d: .42, c: 0, yaw: 0, pitch: 0 }, DOWN = 6 * R; let D0 = inV.d, D1 = VIEW.d; // D0／D1：鏡頭離樣品座多遠（艙內／艙外）。座越短鏡頭靠越近，畫面上的瓶子大小才不會跟著候選配方的數量忽大忽小
  let fit = null, cur = null, settle = 2; // fit：艙內的樣品座要讓開面板時 { s 縮小幾倍, tx, ty 它在畫面上的方向（跟鏡頭正前方夾角的正切，往右、往下為正）}；null＝照預設放在正前方偏下。cur：它現在實際在哪裡（同樣三個數）。settle：還有幾幀要直接到位（剛開啟、剛切回艙內）
  const CALM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const still = eq.clone().multiply(new T.Quaternion().setFromEuler(new T.Euler(-9 * R, 0, -7 * R))), level = new T.Quaternion(), pose = (yaw, pitch) => e1.set(TILT[0] + pitch, TILT[1] + yaw, TILT[2], 'YXZ'); // still：雲台與支桿的朝向，稍微斜一點，沒有人會架得剛好垂直
  function placeCabin(dt = 0) { // 樣品座架在雲台上，位置固定；拖曳時繞著雲台的球轉。dt：離上一幀幾秒。視窗或面板大小變了，樣品座是滑到新位置，不是用跳的
    const near = Math.min(1, inV.d / D0), g = fit ?? { s: 1, tx: 0, ty: (Math.tan(DOWN) + .031 / (Math.max(inV.d, D0) * Math.cos(DOWN))) * near ** 1.5 }, // 拉近的時候樣品座往畫面中央移，不然會掉到畫面底下
       k = !cur || settle > 0 || CALM ? 1 : 1 - Math.exp(-dt / .11); cur ??= { ...g };
    cur.s += (g.s - cur.s) * k; cur.tx += (g.tx - cur.tx) * k; cur.ty += (g.ty - cur.ty) * k;
    const d = inV.d / cur.s, z = d * Math.cos(DOWN), b = v1.copy(eye).addScaledVector(fwd, z).addScaledVector(right, z * cur.tx - inV.c).addScaledVector(up, -z * cur.ty);
    level.copy(eq).multiply(q1.setFromEuler(pose(0, 0))); b.add(new T.Vector3(0, -samples.PIVOT, 0).applyQuaternion(level)); // 沒轉的時候樣品座在版面算好的位置，球心在它下面
    samples.hold(b, level.copy(eq).multiply(q1.setFromEuler(pose(inV.yaw, inV.pitch))), still);
    { let low = 1, far = 1; for (const i of [-1, 1]) for (const j of [-1, 1]) { v2.set(i * samples.size.L / 2, 0, j * samples.size.D / 2).applyQuaternion(rack.quaternion).add(rack.position).sub(eye); const w = v2.dot(fwd), y = v2.dot(up) / w; if (y < low) { low = y; far = w; } }
      const floor = -Math.max(.88 * Math.tan(camera.fov * R / 2), cur.ty + .013 / z); if (low < floor) rack.position.addScaledVector(up, (floor - low) * far); } // 轉斜的時候，靠近鏡頭的那一頭會掉到畫面底下：把整個往上抬到剛好看得到
    for (const l of lamps) { l.position.copy(rack.position).addScaledVector(up, .5).addScaledVector(right, l.userData.sgn * .42).addScaledVector(fwd, l.userData.sgn * .1 - .12); l.target.position.copy(rack.position); }
    camera.position.copy(eye); camera.quaternion.copy(eq);
  }
  placeCabin(); rack.visible = false; cabin.environment = room.light(renderer, cabin, v1.copy(rack.position).addScaledVector(up, .03)); cabin.environmentIntensity = 1; rack.visible = true;

  // ── 艙外（要用到才載入：太空站模型與地球影像共約 30 MB）──
  const at = new T.Vector3().fromArray(SPOT), outV = { ...VIEW, c: 0 }, aimAt = at.clone(), Q0 = new T.Quaternion(), AXIS = new T.Vector3(0, 1, 0); // 繞樣品座自己的垂直軸左右慢慢擺，各約 30 度：軸不歪，不會豎起來蓋到畫面上的字；不轉整圈，十個瓶子才不會排成一直線互相擋住
  let out = null, outer = null, loading = null, f = null, tNow = utcMs(env.fetchedAt) / 1000, litAt = -1e12, litWall = 0, litF = null, swing = 0;
  const coarse = matchMedia('(pointer: coarse)').matches, quality = !coarse && renderer.capabilities.maxTextureSize >= 8192 ? 1 : .5;
  const lookFrom = () => { const az = outV.az * R, el = outV.el * R; aimAt.set(outV.c, 0, 0).applyQuaternion(rack.quaternion).add(at); camera.position.set(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(outV.d).add(aimAt); camera.up.set(0, 1, 0); camera.lookAt(aimAt); }; // aimAt：鏡頭繞著座上的哪一點轉。放大時沿著座移到那一瓶旁邊，之後座慢慢擺、鏡頭繞著轉，那一瓶都還在畫面裡
  function load() {
    loading ??= createExterior({ renderer, base, quality }).then(x => { out = x; out.materials.forEach(m => film.expose(m)); outer = new T.Scene(); outer.add(out.group);
      const keep = { ...outV }; Object.assign(outV, VIEW, { c: 0 }); lookFrom(); Q0.copy(camera.quaternion).multiply(q1.setFromEuler(e1.set(...TILT, 'YXZ'))); Object.assign(outV, keep); f = out.frame(env, tNow); });
    return loading;
  }
  function relight(force) { // 樣品四周的環境光：畫面時間過了 3 秒就重拍，每秒最多 20 次（手機 8 次）。拍得不夠勤，瓶子跟座會隔一陣子突然亮一下或暗一下。晨昏那幾分鐘四周的光差一萬倍，只要陽光或天色跟上次拍的時候不一樣，每一格都要拍，手機也是：慢 0.1 秒，還亮著的舊環境光乘上已經拉高的曝光，瓶子會白閃一下
    const same = f.beam === litF?.beam && f.dim === litF.dim; if (!force && (Math.abs(tNow - litAt) < 3 || same && performance.now() - litWall < (coarse ? 120 : 50))) return;
    rack.visible = false; const e = out.light(renderer, outer, film, f, at); rack.visible = true; outer.environment = e.texture; outer.environmentIntensity = e.intensity; litAt = tNow; litWall = performance.now(); litF = f;
  }

  // ── 切換、時間 ──
  const SNAP = 12; // 換地方或一次跳很遠的時候，頭幾幀的曝光直接到位。補光燈跟著曝光調，曝光一幀最多拉高幾倍，夜裡要好幾幀才拉得到幾萬倍
  let mode = 'cabin', token = 0, snap = SNAP;
  async function show(where, finish = null) {
    const want = where === 'outside' ? 'outside' : 'cabin', my = ++token, skin = () => samples.finish(want === 'outside' ? finish : null); if (want === mode) { skin(); return; }
    if (want === 'outside') { onState({ loading: !out }); await load(); if (my !== token) return; onState({ loading: false }); outer.add(rack); rack.position.copy(at); lookFrom(); out.update({ camera, f, at, turn: rack.quaternion }); relight(true); }
    else cabin.add(rack);
    skin(); mode = want; grip = null; snap = SNAP; settle = 2; film.forget(rack); size();
  }
  let warp = 0; // 這一幀場景時間走了幾秒。快轉時自動曝光照場景時間跟上，經過日出日落才不會閃白或全黑（真的相機也是照它看到的亮度變化反應，我們是把時間加快了）
  function setTime(tUnixS, { jump = false } = {}) { warp = Math.max(warp, Math.abs(tUnixS - tNow)); tNow = tUnixS; if (out) f = out.frame(env, tNow); if (jump) snap = SNAP; }

  // ── 尺寸、畫質 ──
  let ratio = Math.min(devicePixelRatio || 1, 2), fine = 1.5, W = 1, H = 1, slow = 0;
  let frame = null, shrink = 1, axis = 0; // axis：樣品座放在畫面上的哪個水平位置（像素），放大的時候從這裡算。 frame：疊在畫面上的面板留下來的那一塊（CSS 像素，相對於畫布）；null＝沒有面板要讓。shrink：艙外畫面縮小了幾倍
  function aim() { // 樣品座不能被疊在畫面上的面板蓋住。艙外移鏡頭的畫面中心；艙內的背景是照片、鏡頭不能動，改成移樣品座
    if (!W || !H) return; camera.aspect = W / H; camera.fov = Math.min(31, 2 * Math.atan(Math.tan(24 * R) / camera.aspect) / R); camera.clearViewOffset(); fit = null; shrink = 1; axis = W / 2;
    const th = Math.tan(camera.fov * R / 2) * camera.aspect, cx = frame && (frame.x0 + frame.x1) / 2, cy = frame && (frame.y0 + frame.y1) / 2; // th：水平半視角的正切
    const needW = samples.size.L + .038, needH = .125 * (samples.size.L + .038) / .29; // 座會慢慢轉，連透視與留邊要這麼寬、這麼高（座有多長跟著候選配方的數量變）
    if (frame && !frame.lift && mode === 'outside') { // 那一塊放不下（地圖放大、視窗矮）就把整個畫面縮小，最多縮到 0.45
      const ppm = W / 2 / (D1 * th); shrink = clamp(Math.min((frame.x1 - frame.x0) / (needW * ppm), (frame.y1 - frame.y0) / (needH * ppm)), .45, 1); // ppm：預設距離下一公尺是幾個像素
      axis = cx; camera.setViewOffset(W, H, W / 2 - cx / shrink, H / 2 - cy / shrink, W / shrink, H / shrink);
    } else if (frame && mode === 'cabin') { // 艙內：預設放在正前方偏下、占畫面寬的三分之二。視窗矮的時候瓶蓋會頂到右上角的面板、底座會貼到畫面底邊，這時才縮小移到左邊那一塊
      const ppm = W / 2 / (D0 * Math.cos(DOWN) * th), y = H / 2 + (D0 * Math.sin(DOWN) + .031) * ppm, top = y - .048 * ppm, bot = y + .012 * ppm, half = (samples.size.L / 2 + .009) * ppm; // y：底座在畫面上的高度；瓶蓋頂在它上方 48 毫米、底座下緣在它下方 12 毫米
      if (frame.lift) { if (bot > frame.y1 - 4) fit = { s: 1, tx: 0, ty: (frame.y1 - 4 - .012 * ppm - H / 2) / (W / 2) * th }; } // 手機：面板排在畫面下面，只要離底邊遠一點，往上挪到剛好不碰
      else if ((top < frame.sideBottom + 6 && W / 2 + half > frame.x1) || bot > frame.y1 - 4 || (top < frame.y0 + 6 && W / 2 - half < frame.posRight) || half > W / 2 - 4) { // 最後那一項：候選配方多到座比畫面還寬（視窗窄時約十四瓶起）。鏡頭在艙內不能動，只能把整組往裡放遠一點
        const s = clamp(Math.min((frame.x1 - frame.x0) / (needW * ppm), (frame.y1 - frame.y0) / (.08 * ppm)), .45, 1);
        fit = { s, tx: (cx - W / 2) / (W / 2) * th, ty: (cy + .018 * ppm * s - H / 2) / (W / 2) * th }; // 瓶子加底座那一塊的中心在底座上方 18 毫米：讓這個中心落在那一塊的中央
      }
    }
    camera.updateProjectionMatrix();
  }
  function size() { W = canvas.clientWidth; H = canvas.clientHeight; if (!W || !H) return; renderer.setPixelRatio(ratio); renderer.setSize(W, H, false); film.setSize(W * ratio, H * ratio, ratio, fine); aim(); }
  new ResizeObserver(size).observe(canvas); size();

  // ── 操作：拖曳、滾輪或兩指縮放、點一下瓶子 ──
  const ray = new T.Raycaster(), ptr = new Map(), ndc = new T.Vector2(); let drag = null, pinch = 0, held = false;
  const partAt = e => { const b = canvas.getBoundingClientRect(); ndc.set((e.clientX - b.left) / b.width * 2 - 1, 1 - (e.clientY - b.top) / b.height * 2); ray.setFromCamera(ndc, camera); return ray.intersectObjects(samples.proxies, false)[0]?.object.userData.cand ?? null; };
  const turn = (dx, dy) => { grip = null; if (mode === 'cabin') { inV.yaw = clamp(inV.yaw + dx * .008, -1.2, 1.2); inV.pitch = clamp(inV.pitch + dy * .006, -.6, .9); } else { outV.az -= dx * .35; outV.el = clamp(outV.el + dy * .3, -75, 80); } };
  let grip = null; // 游標正在放大哪裡：{ px：游標在哪裡, at：什麼時候, u：那一點的位置（跟 c 同一把尺）, v：在座上的哪裡（離中間幾公尺，對焦用）}。游標沒動就一直是同一點
  const turnOf = x => (x - axis) / shrink / (W / 2) * Math.tan(camera.fov * R / 2) * camera.aspect; // 畫布上的水平位置 → 離畫面中心多斜（正切）
  const see = () => { camera.updateMatrixWorld(); return [v1.copy(rack.position).applyMatrix4(camera.matrixWorldInverse), v2.setFromMatrixColumn(rack.matrixWorld, 0).transformDirection(camera.matrixWorldInverse)]; }; // 從鏡頭看出去，座的中間在哪裡、座朝哪個方向
  const kept = () => null; // 架上的瓶子就是這次要測的候選配方，座本身跟著長短：不用再把畫面框到「只留下的那幾瓶」
  // px：游標（或兩指中間）在畫布上的水平位置。游標指著哪一瓶，放大的時候那一瓶就留在原地。沒給（鍵盤）：只留幾瓶時對著那幾瓶放大，慢慢移到中間，放到最寬的兩瓶剛好還在畫面裡為止；十瓶都在就對著中間。same：兩指縮放，手指移動也抓著同一點
  const zoom = (k, px, same = false) => {
    const cab = mode === 'cabin', o = cab ? inV : outV, D = cab ? D0 : D1, deep = cab ? Math.cos(DOWN) / cur.s : 1, base = cab ? cur.tx : 0, end = .126 / (D * deep), was = o.d, now = performance.now(), set = px === undefined ? kept() : null, [c, a] = see();
    const t = px !== undefined ? turnOf(px) : set ? -(c.x + set.u * a.x) / (c.z + set.u * a.z) : base, w = a.x + t * a.z, q = cab ? 1 : w / Math.max(w * w, .15); // t：要對著放大的地方在畫面上多斜。q：艙外是沿著座移鏡頭，座斜著的時候要移得比較多；幾乎排成一直線時就不移。艙內座架在雲台上，整組左右移
    if (px === undefined) grip = null; else { if (!grip || now - grip.at > 600 || (!same && Math.abs(px - grip.px) > 2)) grip = { px, u: o.c + (t - base) * was * deep * q, v: clamp(-(c.x + t * c.z) * w / (w * w + .002), -.1, .1) }; grip.at = now; }
    const u = grip ? grip.u : o.c + (t - base) * was * deep * q, h = set ? set.h : .013; o.d = clamp(o.d * k, D * .55, D * (cab ? 1.8 : 2.2));
    const far = o.d * deep, hid = frame && !frame.lift && (!cab || cur.ty - .045 / far < ((frame.sideBottom + 6) / H * 2 - 1) * Math.tan(camera.fov * R / 2)), side = Math.min(end, hid ? turnOf(frame.x1 - 6) - base : end); // hid：右上角的面板會不會蓋到瓶子（艙內要放大到瓶蓋碰到面板才算）。side：右邊最多到哪裡
    if (set && k < 1 && 2 * h > (side + end) * far) { o.d = was; return 1; }
    const most = .126 * Math.max(0, 1 - o.d / D); // 最多移到樣品座的一頭留在原來的位置；回到預設大小時剛好是 0
    if (grip || set) o.c = clamp(u - (t - base) * (set ? o.d / was : 1) * far * q, u + h - side * far, u - h + end * far); // 那一瓶（瓶蓋半徑約 11 毫米）要整個在畫面裡，也不能被面板蓋到
    o.c = clamp(o.c, -most, most); return was / o.d;
  };
  canvas.style.touchAction = 'pan-y'; // 手機上：上下滑照樣捲頁面，左右滑才轉鏡頭；兩指仍然可以拉近拉遠
  const span = () => { const [a, b] = [...ptr.values()]; return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); };
  canvas.addEventListener('pointerdown', e => { try { canvas.setPointerCapture(e.pointerId); } catch { /* 抓不住就算了（指標已經不在、或是程式派出來的事件）：這一行丟出例外的話，下面記點、拖曳、點選全部不會跑，連點一下換配方都會失效 */ } ptr.set(e.pointerId, e); held = true; drag = { far: ptr.size > 1 ? 99 : 0, sx: 0, sy: 0 }; pinch = ptr.size === 2 ? span() : 0; grip = null; onHover(null); });
  canvas.addEventListener('pointermove', e => {
    if (!ptr.has(e.pointerId)) { const p = partAt(e); canvas.style.cursor = p == null ? 'grab' : 'pointer'; onHover(p, e.clientX, e.clientY); return; }
    const last = ptr.get(e.pointerId), dx = e.clientX - last.clientX, dy = e.clientY - last.clientY, touch = e.pointerType === 'touch'; ptr.set(e.pointerId, e); // 每根手指只跟自己上一個位置比：兩指縮放完、先放開一根時，鏡頭才不會跳
    if (ptr.size > 2) return;
    if (ptr.size === 2) { const [a, b] = [...ptr.values()]; pinch *= zoom(pinch / Math.max(1, span()), (a.clientX + b.clientX) / 2 - canvas.getBoundingClientRect().left, true); return; } // pinch：現在這個大小對應的指距。撐過最大倍率的那一段不算，捏回原來的指距就回到原來的大小
    drag.far += Math.abs(dx) + Math.abs(dy); drag.sx += Math.abs(dx); drag.sy += Math.abs(dy);
    if (drag.far > 4 && (!touch || drag.sx > drag.sy)) turn(dx, touch ? 0 : dy); // 手指：只有左右滑才轉鏡頭。上下滑是在捲頁面，瀏覽器接手之前送來的那幾下不能拿來轉（不然每次滑過畫面，鏡頭都會被帶歪）
  });
  const lift = e => { if (!ptr.delete(e.pointerId)) return; if (ptr.size === 0) { held = false; if (e.type === 'pointerup' && drag.far <= 4) { const p = partAt(e); if (p != null) onPick(p); } } pinch = ptr.size === 2 ? span() : 0; };
  canvas.addEventListener('pointerup', lift); canvas.addEventListener('pointercancel', lift); canvas.addEventListener('pointerleave', () => onHover(null));
  canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(clamp(e.deltaY, -120, 120) * .0016), e.clientX - canvas.getBoundingClientRect().left); }, { passive: false });
  canvas.addEventListener('keydown', e => { const k = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[e.key]; if (k) { turn(...k); e.preventDefault(); } else if (e.key === '+' || e.key === '=') zoom(.9); else if (e.key === '-') zoom(1.1); });

  let sharpAt = 0; // 對焦在幾公尺外
  const focus = (real, now) => { // 自動對焦：游標放大的那一瓶。沒有的話挑畫面上最顯眼的：越靠近鏡頭、越靠近畫面中間，分量越重。正面看十瓶一樣遠，等於對中間；轉到側面就對最前面那一瓶。照分量平均，不是挑一瓶，慢慢轉的時候焦點才不會跳。花約 0.2 秒對過去
    const [c, a] = see(), mid = mode === 'cabin' ? cur.tx : 0; let u = grip?.v, all = 0, sum = 0;
    if (u === undefined) { for (const { visible, position: { x } } of Object.values(samples.vials)) if (visible) { const z = -(c.z + x * a.z), t = (c.x + x * a.x) / z - mid, m = z ** -16 * Math.exp(-((t / .3) ** 2)); all += m; sum += m * x; } u = all ? sum / all : 0; }
    const z = -(c.z + u * a.z); sharpAt = now ? z : sharpAt + (z - sharpAt) * (1 - Math.exp(-real / .2)); return sharpAt;
  };

  // ── 每一幀 ──
  let cold = 0, tried = false, last = performance.now(), clock = 0, rate = 1, soft = 0, dusk = 0, dawn = 1; // soft：快轉停下來以後，還有幾秒要繼續疊（疊到跟現在的畫面一樣為止，亮度才不會跳）；dusk：晨昏那幾分鐘是 1，過後慢慢回到 0；dawn：照到樣品的陽光淡入到幾成；rate：畫面時間跑得比真的快幾倍（抹平過的）
  renderer.setAnimationLoop(now => {
    const real = Math.min(.1, (now - last) / 1000); last = now; clock += real; if (!W || !H) return;
    slow = slow * .95 + real * .05; if (slow > .04 && (fine > 1 || ratio > 1) && clock > 4) { if (fine > 1) fine = 1; else ratio = Math.max(1, ratio * .82); slow = .02; size(); } // 跟不上就先不把主角畫細，再降解析度
    const jumped = snap > 0, dt = jumped ? (snap--, 10) : Math.max(real, warp); soft = warp > real * 2 ? 3 : soft - real; rate += ((jumped ? 1 : warp / Math.max(real, .001)) - rate) * .2; warp = 0; let d, look;
    if (mode === 'cabin') { placeCabin(real); if (settle > 0) settle--; d = inV.d / cur.s; look = { lo: 1, hi: 1 }; }
    else { if (!held) swing += real * .064; rack.position.copy(at); rack.quaternion.copy(Q0).multiply(q1.setFromAxisAngle(AXIS, .16 + .55 * Math.sin(swing))); lookFrom(); d = outV.d; out.update({ camera, f, at, turn: rack.quaternion, real, rate }); relight(false); look = out.exposure(f);
      camera.updateMatrixWorld(); if (v2.copy(f.sunDir).applyQuaternion(q1.copy(camera.quaternion).invert()).z < -.1) { v2.copy(f.sunDir).multiplyScalar(1e4).add(camera.position).project(camera); if (Math.max(Math.abs(v2.x), Math.abs(v2.y)) < 1.3) look.sun = { x: v2.x, y: v2.y, bare: 46200 * f.beam }; } } // 太陽在鏡頭前面，而且在畫面裡或剛離開畫面。46200：日面的亮度（sky.js 的 DISC 乘上邊緣變暗的平均）
    samples.update(camera, mode === 'cabin' ? rack.position : aimAt);
    // 快轉時太陽一兩格就升起或落下，整個畫面會突然一亮或一暗。縮時攝影每一格曝光比較久，前後的光本來就疊在一起：最近約 0.1 秒（600 倍時 0.3 秒，不然往下看時雲一片一片掃過去，畫面會跟著閃）的背景照樣疊起來；日落後（與日出前）那幾分鐘只剩天邊一條光，疊到 0.5 秒也看不出拖影，從白天接到夜裡才平順。最後一秒慢慢收掉（1 - soft）：疊的時候地面在移動，會糊掉幾個像素，突然不疊的話整片會在一格之內變清楚
    const fast = mode === 'outside' && soft > 0 && !jumped, ease = s => 1 - Math.exp(-real / s); dusk = fast && f.beam < 1 && f.dim < 1 ? 1 : Math.max(0, dusk - real / .6);
    // 快轉時太陽一格就全部露出來，樣品會突然全亮：讓陽光花約 0.2 秒照上來。從 .35 開始：日出前照著樣品的是天邊的光，曝光一降就沒了，陽光要馬上補到差不多亮
    dawn = fast ? dawn + (+(f.beam > 0) - dawn) * ease(.15) : 1; if (mode === 'outside') { look.keep = fast ? Math.max(1 - soft, ease(Math.max(.1 + .4 * dusk, .3 * clamp(rate / 300 - .5, 0, 1)))) : 1; look.sunlight = (.35 + .65 * dawn) ** 2; }
    const draw = () => film.render(mode === 'cabin' ? cabin : outer, camera, dt, { ...look, subject: rack, focus: focus(real, jumped), blur: (mode === 'cabin' ? 2.7 / d : 3.6 * shrink / Math.min(d, VIEW.d)) * W * ratio / 1280 }); // 艙內：43 毫米鏡頭，36 公分外開到約 f/12，對焦的那幾瓶清楚、最近與最遠的慢慢變糊，跟後面的照片才接得起來。艙外：同一顆鏡頭，半公尺外開 f/9，退遠就把光圈開大（1.1 公尺約 f/4），背景一直維持同樣的模糊，往正下方看地球也一樣：樣品離鏡頭只有半公尺，四百公里外的地球不可能同時對到焦。試過讓地球幾乎清楚，衛星影像不夠細的地方就全露出來，看起來像兩張圖疊在一起。樣品對到焦，30 公尺外的太空站與地球都沒對到，邊緣跟貼圖一樣模糊，看起來才像拍的（背景清楚的話，邊緣很利、貼圖很糊，一看就是模型）
    if (mode === 'outside' && !tried) { tried = true; samples.frost(1); draw(); samples.frost(cold); } // 冰的樣子到艙外的第一格先偷畫一次（那時遮罩還蓋著）：留到真的結冰那一刻才第一次畫，顯示卡要編譯，快轉會頓 0.3 秒
    draw();
  });
  return {
    /** 架上放哪幾瓶：一個候選配方一瓶。座的長短變了，鏡頭的遠近跟著改 */
    setSamples(list) { const was = samples.size.L; samples.setSamples(list); const L = samples.size.L; if (L === was) return;
      D0 = clamp(L / .62, .26, .62); D1 = clamp(VIEW.d * L / .252, .24, .6); inV.d = D0; outV.d = D1; cur = null; fit = null; settle = 2; size(); },
    /** ('cabin'｜'cold'｜'outside', 外表材質)：樣品在哪裡，畫面就到哪裡（冷藏沒有另外畫，跟艙內同一個畫面）；艙外的樣品座與標籤照外表材質換樣子 */ show,
    /** 現在是什麼時刻（UTC 秒）；jump＝一次跳很遠，曝光直接到位 */ setTime,
    /** 結冰了幾成 */ setFrost: k => samples.frost(cold = k),
    /** 換一份環境資料（太空站的軌道更新了） */ setEnv: e => { env = e; if (out) f = out.frame(env, tNow); },
    /** 先在背景把艙外載好 */ preload: load,
    /** 樣品座讓開疊在畫面上的面板。b = { x0, x1, y0, y1：面板左邊剩下的那一塊；sideBottom：右上角面板的下緣；posRight：左上角面板的右緣 }，都是 CSS 像素、相對於畫布；手機上面板排在畫面下面，只給 { lift: true, y1：離底邊多遠 }；null＝沒有東西要讓 */ setFrame: b => { frame = b; aim(); },
    get mode() { return mode; }, canvas, renderer,
  };
}

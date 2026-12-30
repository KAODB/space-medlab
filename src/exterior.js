// 艙外：NASA 的太空站外觀模型、地球與天空（sky.js）、太陽。
// 座標是太空站模型自己的：+X 左舷（希望號那一邊）、+Y 離開地球、+Z 前進方向；希望號艙內模型（interior.js）的三個軸跟它同方向。
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createSky } from './sky.js';
import { createNear } from './near.js';
import { lighting, sunAt } from './env.js';

/** 樣品在艙外的位置：希望號左前上方，離太空站最近的地方（希望號的機械手臂）30 公尺（太空站模型座標，公尺）。VIEW：預設從哪個方向拍它（度；az 從 +Z 往 +X 轉），背景是希望號、桁架與地平線。
 * 不要站太近：模型的貼圖不夠細，靠近了就看得出來是畫的 */
export const SPOT = [30, 14, 44], VIEW = { az: 30, el: 16, d: .5 };
// NASA (D) IGOAL 模型的單位不是公尺、朝向也跟舊模型不同。這組數字是拿四個艙段外殼的中心（節點一、節點二、節點三、命運號）
// 對舊模型做最小平方擬合解出來的：比例 10.4746（一單位＝10.47 公尺）、旋轉是繞著 (-0.705, 0, 0.709) 轉 180 度、最大誤差 0.38 公尺。
const FIT = { s: 10.47464, q: [-0.704934, -0.008208, 0.709225, 0.001117], t: [-0.0202, -5.1884, 4.5885] };
// 架在樣品左上方的燈：太空站艙外的攝影機本來就附燈，規格是 60 呎外 3 呎燭光（NASA 20140009959），等於 10,800 燭光；直射陽光約 133,000 勒克斯，在這裡的單位是 3.2。照到樣品大約是陽光的三分之一
// 燈離樣品 40 公分、從鏡頭左邊斜著照：近的那一頭比較亮、瓶子有影子，看得出光從哪裡來。放在鏡頭旁邊正正地照，整條會一樣亮，像貼上去的
const LAMP = 3.2 * 3 * 60 ** 2 / 133000 * .62, LAMP_AT = [-.216, .176, .296]; // LAMP_AT：從樣品看出去，鏡頭的右、上、靠近鏡頭為正（公尺）；.62：從半公尺搬到 40 公分，亮度不變。進了地球影子要調多暗，由 film.js 照曝光自動算
const D = Math.PI / 180, lerp = (a, b, k) => a + (b - a) * k;
const sph = (v, lat, lon) => v.set(Math.cos(lat * D) * Math.cos(lon * D), Math.cos(lat * D) * Math.sin(lon * D), Math.sin(lat * D));

const up = new T.Vector3(), fwd = new T.Vector3(), port = new T.Vector3(), sE = new T.Vector3();
/** 這一刻的太空站座標：太陽在哪個方向、怎麼轉到地球固定座標、照到多少陽光。只用環境資料，不用太空站模型（穹頂艙的窗外也要用） */
export function frameOf(env, tUnixS) {
  const a = lighting(env, tUnixS), b = lighting(env, tUnixS + 2), s = sunAt(tUnixS), sunDir = new T.Vector3(), toEarth = new T.Matrix3();
  sph(up, a.latDeg, a.lonDeg); sph(fwd, b.latDeg, b.lonDeg).sub(up); fwd.addScaledVector(up, -fwd.dot(up)).normalize(); port.crossVectors(up, fwd);
  toEarth.set(port.x, up.x, fwd.x, port.y, up.y, fwd.y, port.z, up.z, fwd.z); // 一欄一個軸：太空站座標 → 地球固定座標
  sph(sE, s.decDeg, s.subLonDeg); sunDir.set(sE.dot(port), sE.dot(up), sE.dot(fwd));
  return { ...a, beam: a.sunlit ** 3, sunDir, toEarth, dim: Math.min(1, Math.max(0, (-.35 - sunDir.y) / .27)) }; // dim：天色暗了幾成。太陽剛落到地平線是 0，再往下約 18 度（四分多鐘）是 1；中間四周的光大約掉一萬倍。beam：照到樣品的陽光剩幾成。太陽貼著地平線時光要斜斜穿過整層大氣，露出一半時只剩一成多；ponytail: 用三次方近似，只給畫面用，溫度那邊仍用露出幾成
}
// 太空站自己的影子：從太陽那一邊拍一張整座太空站的深度圖，每個點拿自己離太陽多遠去比，比較遠的就是被擋住。樣品的影子另外算（sun.shadow 只蓋樣品那 40 公分，才夠細）
const SHADE = /* glsl */`uniform sampler2D stMap; uniform mat4 stMat; uniform vec2 stTexel; uniform float stBounce, stCloth; uniform sampler2D stFold; // stTexel：深度圖的一格是多少公尺、占整張圖的幾分之一
float shade(vec3 n, vec3 l) {
  if (dot(n, l) <= 0.) return 0.; vec3 p = (vec4(-vViewPosition - viewMatrix[3].xyz, 0.) * viewMatrix).xyz + (vec4(n, 0.) * viewMatrix).xyz * stTexel.x * 1.5, q = (stMat * vec4(p, 1.)).xyz; // 沿著表面往外推一格半再比，自己才不會擋到自己
  float a = fract(sin(dot(gl_FragCoord.xy, vec2(12.99, 78.23))) * 43758.5) * 6.2832, s = 0.; for (int i = 0; i < 8; i++) { float t = float(i) * 2.39996 + a; s += step(q.z, texture2D(stMap, q.xy + sqrt((float(i) + .5) / 8.) * 1.8 * stTexel.y * vec2(cos(t), sin(t))).r); } return s / 8.;
}
`;
const LIGHTS = T.ShaderChunk.lights_fragment_begin.replace('getDirectionalLightInfo( directionalLight, directLight );', '$& if ( UNROLLED_LOOP_INDEX == 0 ) directLight.color *= shade( geometryNormal, directLight.direction );') + '\n\tirradiance += stBounce;'; // 第 0 盞是太陽：有影子的燈排在前面
// ponytail: 太空站曬亮的地方會把光反射到暗面。不逐點算，一律當成：看出去四分之一是太空站、其中三分之一曬得到、反射一半，約陽光的 4%。要更準就得真的算光的多次反射
const BOUNCE = .25 * .35 * .5 * 3.2;
// 真的外殼包著有皺褶的白布（隔熱毯），曬久了泛黃。模型的貼圖太乾淨，曬到太陽時整片一樣白，像塑膠模型。NASA 的模型自己附了一張布料皺褶的貼圖，但只用在兩個小零件上；這裡把它鋪到桁架與艙體。皺褶與髒污在哪裡不是照實物
// 模型的貼圖座標大小不一，所以照公尺鋪：從三個方向各投一次，看表面朝哪裡決定用哪一張。皺褶 4.5 公尺一輪（再小會被鏡頭糊掉，等於沒有），深淺 23 公尺一輪
const CLOTH = /* glsl */`
  if (stCloth > 0.) { vec3 p = (vec4(-vViewPosition - viewMatrix[3].xyz, 0.) * viewMatrix).xyz, n = (vec4(normal, 0.) * viewMatrix).xyz, w = pow(abs(n), vec3(4.)); w /= w.x + w.y + w.z;
    vec2 a = texture2D(stFold, p.zy / 4.5).xy * 2. - 1., b = texture2D(stFold, p.xz / 4.5).xy * 2. - 1., c = texture2D(stFold, p.xy / 4.5).xy * 2. - 1.;
    normal = normalize((viewMatrix * vec4(n + stCloth * (w.x * vec3(0., a.y, a.x) + w.y * vec3(b.x, 0., b.y) + w.z * vec3(c, 0.)), 0.)).xyz);
    float old = dot(w, vec3(texture2D(stFold, p.zy / 23.).x, texture2D(stFold, p.xz / 23.).x, texture2D(stFold, p.xy / 23.).x)) - .5; diffuseColor.rgb *= 1. - .5 * smoothstep(-.12, .16, old) * vec3(.8, 1., 1.35); }
`;
// 太陽能板：真的一片帆是八十幾節 39 公分的薄板，像手風琴一樣摺著上去、再拉開，所以相鄰兩節會一正一反差一點角度，每一節自己也有一點彎。模型是一大片平的，反光會整片一起變白，像燈箱。
// 照位置分節，每一節的表面方向各偏一點，反光就變成一條亮一條暗；兩節之間有一條不反光的縫。薄膜是琥珀色的，反光帶金色；再強也有上限（.9，跟曬到太陽的白漆差不多亮），不然整片燒成白的，看不出金色
const CELLS = /* glsl */`
  { vec3 p = (vec4(-vViewPosition - viewMatrix[3].xyz, 0.) * viewMatrix).xyz, n = (vec4(normal, 0.) * viewMatrix).xyz, along = vec3(0., .866, -.5); float s = dot(p, along) / .39, row = floor(s), t = s - row, half1 = floor((abs(p.x) - 26.9) / 7.6) * sign(p.x); // along：帆伸出去的方向；half1：一片帆分左右兩半
    vec3 r = fract(sin(vec3(row * 12.99 + half1 * 78.2, row * 39.3 + half1 * 11.1, half1 * 53.7)) * 43758.5) - .5;
    normal = normalize((viewMatrix * vec4(n + along * ((mod(row, 2.) - .5) * .02 + r.x * .045 + r.z * .03 + (t - .5) * .03 + .01 * sin(p.x * 2.1 + r.y * 6.28)) + vec3(r.y * .03, 0., 0.), 0.)).xyz); roughnessFactor = mix(1., roughnessFactor, smoothstep(0., .08, min(t, 1. - t))); }
`;
// 太空站的材質：加上影子；把離鏡頭幾公尺寫進 alpha，相機（film.js）靠它決定背景每個點要散多開
// NASA 的模型把白色外殼設成一半是金屬，那是給有天空可以反射的場景用的；太空是黑的，照著算外殼會又灰又髒。真的外殼是白漆、白布與陽極處理的板子，改成不是金屬、亮度往白色塗層拉
const tune = (m, u) => { const cells = m.name === 'shiny_panel'; if (m.map) m.metalness = m.metalnessMap ? 1 : 0;
  m.transparent = false; m.depthWrite = true; // 模型有一半的材質標成半透明（其實都是不透明的板子與布）。相機（film.js）把距離寫在 alpha 裡決定景深，半透明會把那個值吃掉，整個畫面糊成一片白
 m.onBeforeCompile = s => { Object.assign(s.uniforms, u); s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n' + (m.map ? '  diffuseColor.rgb = 1. - pow(1. - min(diffuseColor.rgb, 1.), vec3(1.6));' : '')).replace('void main() {', SHADE + 'void main() {').replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>' + CLOTH + (cells ? CELLS : '')).replace('#include <lights_fragment_begin>', (cells ? '  material.specularColor *= vec3(1.3, 1., .6);\n' : '') + LIGHTS + (cells ? '\n  { vec3 g = reflectedLight.directSpecular; reflectedLight.directSpecular = g / (1. + max(g.r, max(g.g, g.b)) / .9); }' : '')).replace(/}\s*$/, '  gl_FragColor.a = 1. / gl_FragCoord.w;\n}'); }; m.customProgramCacheKey = () => 'station' + cells; };

// 兩片帆中間那根伸縮桁架：模型的四根長桿只有 1.4 公分粗，在這個距離比一個像素還細，會只剩一格一格的方框浮在空中。加粗成兩倍（多粗是為了看得到，不是照實物）
function thicken(g, s = 1) { // s：這塊網格的局部座標一單位是幾公尺
  const p = g.attributes.position, uv = g.attributes.uv, ix = g.index.array, at = i => new T.Vector3().fromBufferAttribute(p, i), rod = new Map();
  for (let i = 0; i < ix.length; i += 3) { const t = [ix[i], ix[i + 1], ix[i + 2]], v = t.map(at), e = v.map((q, k) => q.distanceTo(v[(k + 1) % 3])); if (Math.max(...e) > 30 / s && Math.min(...e) < .03 / s) t.forEach((k, j) => rod.set(k, v[j])); }
  for (const [k, v] of rod) { const c = new T.Box3().setFromPoints([...rod.values()].filter(q => q.distanceTo(v) < .05)).getCenter(new T.Vector3()); p.setXYZ(k, ...v.clone().sub(c).multiplyScalar(2).add(c)); uv.setXY(k, .5534, .5352); } // 同一端的四個角一起從中心往外推。uv：長桿原本取到貼圖上的深灰，粗了也看不見，改取方框上淺灰的金屬
  return rod.size;
}

export async function createExterior({ renderer, base = '', quality = 1 }) {
  const tex = new T.TextureLoader(), img = f => tex.loadAsync(base + f);
  const [gltf, day, night] = await Promise.all([new GLTFLoader().loadAsync(base + 'assets/iss.glb'), img(`assets/earth-day-${quality > .6 ? '8k' : '4k'}.jpg`), img('assets/earth-night-4k.jpg')]);
  const wide = quality > .6 ? 2048 : 1024, tiles = (kind, n) => createNear({ url: (r, c) => `${base}assets/near/${kind}-${r}-${c}.webp`, deg: 22.5, px: n, rows: 6, top: 67.5, size: n }), near = { day: tiles('day', wide), top: tiles('top', wide / 2), night: tiles('night', wide) };
  const group = new T.Group(), station = gltf.scene, materials = new Set(), sky = createSky({ quality, day, night, near });
  station.scale.setScalar(FIT.s); station.quaternion.fromArray(FIT.q); station.position.fromArray(FIT.t); station.updateMatrixWorld(true);
  station.traverse(o => { if (!o.isMesh) return;
    if (/_Array(_|$)/.test(o.name)) { // 2000 年代那八片帆：模型把帆面塗成灰色的隔熱布，換成帆的著色器（摺痕、金色、一節一節的反光）；中間的伸縮桁架加粗
      const mm = [].concat(o.material).map(m => (/MLI/.test(m.name) ? Object.assign(m.clone(), { name: 'shiny_panel' }) : m));
      o.material = mm.length === 1 ? mm[0] : mm; thicken(o.geometry, FIT.s); }
    for (const m of [].concat(o.material)) materials.add(m); });
  const ball = new T.Box3().setFromObject(station).getBoundingSphere(new T.Sphere()), N = quality > .6 ? 4096 : 2048, far = new T.OrthographicCamera(-ball.radius, ball.radius, ball.radius, -ball.radius, 0, ball.radius * 2), dark = new T.Scene(), seenFrom = new T.Vector3();
  const depth = new T.DepthTexture(N, N, T.UnsignedIntType); // 不要用顯示卡內建的深度比較（compareFunction）：iPhone 模擬器的 Safari 會一律回答「被擋住」，整座太空站變暗。自己在著色器裡比
  const map = new T.WebGLRenderTarget(N, N, { format: T.RedFormat, depthTexture: depth, generateMipmaps: false }), stMat = { value: new T.Matrix4() }, stBounce = { value: 0 };
  dark.children = [station]; dark.overrideMaterial = new T.MeshBasicMaterial({ side: T.DoubleSide, colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: 2 }); // 只借太空站來拍，它還是掛在 group 底下
  const fold = ([...materials].find(m => /MLI/.test(m.name) && m.normalMap) ?? [...materials].find(m => m.normalMap))?.normalMap; // 隔熱布的皺褶
  if (fold) { fold.wrapS = fold.wrapT = T.RepeatWrapping; fold.anisotropy = 8; }
  for (const m of materials) tune(m, { stFold: { value: fold }, stCloth: { value: fold && /MLI/.test(m.name) ? 1.1 : 0 }, stMap: { value: depth }, stMat, stBounce, stTexel: { value: new T.Vector2(ball.radius * 2 / N, 1 / N) } }); // _AO_：只有灰階貼圖的零件（桁架）；ISS_01、03、04：貼照片的艙體，本來就有細節，皺褶淺一點；02 是太陽能板與俄羅斯艙，不鋪
  function castShade(dir) { // 太陽的方向變了 0.1 度以上才重拍
    if (dir.angleTo(seenFrom) < .002) return; seenFrom.copy(dir); far.up.set(...(Math.abs(dir.y) > .9 ? [1, 0, 0] : [0, 1, 0])); far.position.copy(ball.center).addScaledVector(dir, ball.radius); far.lookAt(ball.center); far.updateMatrixWorld();
    const to = renderer.getRenderTarget(); renderer.setRenderTarget(map); renderer.render(dark, far); renderer.setRenderTarget(to);
    stMat.value.set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1).multiply(far.projectionMatrix).multiply(far.matrixWorldInverse);
  }
  materials.add(sky.mesh.material);
  // 亮度單位：1.0＝正對太陽的白色表面。太陽 3.2 就是這個單位下的直射陽光；樣品的影子只算樣品自己的（太空站擋不擋得到樣品沒有算，溫度那邊也沒有）
  // moon 是滿月的月光（太陽的四十萬分之一，放在太陽正對面）；它極暗，進了地球影子、曝光拉高幾萬倍才看得出來。lamp 是樣品左上方的燈（LAMP）：逆光的時候靠它，瓶子才不會只剩黑影
  const sun = new T.DirectionalLight(0xffffff, 3.2), moon = new T.DirectionalLight(0xe6ecff, 8e-6), lamp = new T.SpotLight(0xfff4e6, LAMP, 0, .6, .7, 2);
  // 樣品的影子：只框住樣品座（30×5.6 公分），長邊跟著座轉，一格不到 0.1 毫米。框大了格子就粗，瓶蓋底下那條細縫會變成一排黑色鋸齒；normalBias 也要比那條縫小。
  // bias 是照深度範圍（far − near＝0.32 公尺）的比例算的：-.00094＝0.3 毫米。小於這個，座的倒角會多一條細黑線；範圍改了要跟著換算
  sun.castShadow = true; sun.shadow.mapSize.set(768, 3072); Object.assign(sun.shadow.camera, { left: -.028, right: .028, top: .15, bottom: -.15, near: 1.84, far: 2.16 });
  Object.assign(sun.shadow, { radius: 1.6, blurSamples: 5, bias: -.00094, normalBias: .00012 });
  lamp.castShadow = true; lamp.shadow.mapSize.set(1024, 1024); Object.assign(lamp.shadow.camera, { near: .1, far: 1 }); Object.assign(lamp.shadow, { radius: 4, blurSamples: 10, bias: -.0004, normalBias: .0004 });
  group.add(station, sky.mesh, sun, sun.target, moon, moon.target, lamp, lamp.target);

  const look = new T.Vector3();
  /** 那一刻（UTC 秒）的太陽方向、地球怎麼轉、有沒有日照、太空站在哪裡 */
  const frame = frameOf;
  /** 曝光範圍：太陽下幾乎固定；進了地球影子可以拉到幾萬倍 */
  const exposure = f => { const glow = 10 ** (-3.76 - 2.6 * f.dim * (1 + f.dim)), hi = 1 / (1 / 6e4 + f.beam / 1.25 + 1.2 * glow); return { lo: .8, hi, peak: .85 - 1.6 * f.dim * (1 - f.dim), gain: hi / 1.25 }; }; // 曝光的上限跟陽光的量成反比：太陽只露出 1%，光已經是影子裡的 800 倍，上限要立刻跟著降，不然日出那半秒整片洗白。glow：太陽下山後，天邊的餘光照在白色表面上有多亮（量四周的光得到的，日落後 10～120 秒差不到一成）。測光只看背景，鏡頭轉到背景全黑的方向時曝光會拉到最高，沒有這一項，還被餘光照著的瓶子會整個爆白
  /** 每一幀：f＝frame() 的結果，at＝樣品在哪裡，turn＝樣品座的朝向，real＝真的過了幾秒，rate＝畫面時間跑得比真的快幾倍 */
  function update({ camera, f, at, turn, real = 0, rate = 1 }) {
    camera.getWorldDirection(look);
    near.day.update(f.latDeg, f.lonDeg, real, rate < 100);
    near.top.update(f.latDeg, f.lonDeg, real, rate < 100); near.night.update(f.latDeg, f.lonDeg, real, rate < 100 && f.sunDir.y < .1); // 太陽還高的時候看不到燈，不用載
    if (f.sunlit > 0) castShade(f.sunDir); stBounce.value = BOUNCE * f.beam;
    sun.target.position.set(.006, .02, 0).applyQuaternion(turn).add(at); sun.position.copy(sun.target.position).addScaledVector(f.sunDir, 2); sun.shadow.camera.up.set(1, 0, 0).applyQuaternion(turn); sun.shadow.autoUpdate = f.beam > 0; // 對準座的中心；沒有陽光就不用拍影子
    sun.intensity = 3.2 * f.beam; sun.color.setRGB(1, lerp(.55, 1, f.sunlit), lerp(.25, 1, f.sunlit));
    moon.target.position.copy(at); moon.position.copy(at).addScaledVector(f.sunDir, -2);
    lamp.target.position.copy(at); lamp.position.fromArray(LAMP_AT).applyQuaternion(camera.quaternion).add(at); lamp.intensity = LAMP * (1 - .9 * T.MathUtils.clamp((-look.y - .5) / .3, 0, 1)); // 往正下方看的時候只留一成：座的頂面本來就照得到太陽或月亮，再補光會比四周的雲亮一大截，像貼上去的
    sky.update({ sunDir: f.sunDir, lvlhToEarth: f.toEarth });
  }
  // 環境光：在樣品的位置往四周拍一圈（地球、太空站、全黑的太空；日面不拍，太陽另外是一盞燈）。呼叫前先把樣品藏起來
  let cube, pmrem, held = null;
  function light(renderer, scene, film, f, at) {
    cube ??= new T.WebGLCubeRenderTarget(256, { type: T.HalfFloatType }); pmrem ??= new T.PMREMGenerator(renderer);
    const cam = new T.CubeCamera(.5, 4000, cube), gain = exposure(f).gain, was = film.pre.value, env = scene.environment; cam.position.copy(at);
    film.pre.value = gain; scene.environment = null; sky.update({ sunDir: f.sunDir, lvlhToEarth: f.toEarth, disc: 0 }); cam.update(renderer, scene);
    sky.update({ sunDir: f.sunDir, lvlhToEarth: f.toEarth }); film.pre.value = was; scene.environment = env; held = pmrem.fromCubemap(cube.texture, held);
    return { texture: held.texture, intensity: 1 / gain }; // 拍的時候先乘了 gain（夜裡的光太暗，直接存會只剩幾階），用的時候除回來。日面拍完要馬上打開，不然太陽在畫面裡時，每拍一次就會少掉一格，星芒一閃一閃
  }
  return { group, station, sky, sun, materials: [...materials], frame, exposure, update, light };
}

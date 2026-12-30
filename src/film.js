// 相機：場景先畫成沒有上限的亮度，再照一台真的相機處理：對焦（背景變模糊）→ 測光 → 曝光 → 鏡頭光暈 → 色調 → 暗角 → 感光顆粒。
// 亮度單位：1.0＝正對太陽的白色表面。曝光＝畫面亮度要乘幾倍：太陽下約 1，艙內十幾倍，地球影子裡可以到幾萬倍，顆粒也跟著變粗。
import * as T from 'three';

const VS = /* glsl */`varying vec2 vUv; void main() { vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }`;
const mat = (fragmentShader, uniforms) => new T.ShaderMaterial({ vertexShader: VS, fragmentShader, uniforms, depthTest: false, depthWrite: false });

// 光暈：一路縮小再一路放大疊回來（雙重濾波），亮的地方會往外暈開
const DOWN = /* glsl */`uniform sampler2D map; uniform vec2 px; uniform float cap; varying vec2 vUv;
vec4 at(vec2 uv) { vec4 c = texture2D(map, uv); return vec4(clamp(c.rgb, 0., cap), c.a); }
void main() { vec4 c = at(vUv) * 4. + at(vUv + px) + at(vUv - px) + at(vUv + vec2(px.x, -px.y)) + at(vUv - vec2(px.x, -px.y)); gl_FragColor = c / 8.; }`;
const UP = /* glsl */`uniform sampler2D map, add; uniform vec2 px; uniform float w, gain; varying vec2 vUv;
void main() { vec3 c = texture2D(map, vUv + vec2(-2., 0.) * px).rgb + texture2D(map, vUv + vec2(2., 0.) * px).rgb + texture2D(map, vUv + vec2(0., -2.) * px).rgb + texture2D(map, vUv + vec2(0., 2.) * px).rgb
  + 2. * (texture2D(map, vUv + vec2(-px.x, px.y)).rgb + texture2D(map, vUv + px).rgb + texture2D(map, vUv - px).rgb + texture2D(map, vUv + vec2(px.x, -px.y)).rgb);
  gl_FragColor = vec4(c / 12. * gain + texture2D(add, vUv).rgb * w, 1.); }`;
// 沒對到焦的背景：每個點散成一個圓盤（光圈的形狀），r 是圓盤半徑（以來源圖的格子為單位）
// focus > 0 時，來源圖的 alpha 是「離鏡頭幾公尺」：散開的大小＝r ×｜1 − 對焦距離 ÷ 距離｜（薄透鏡的公式，r 是無限遠處的半徑）
const COC = /* glsl */`float coc(float z, float focus) { return focus > 0. ? min(abs(1. - focus / max(z, .02)), 1.6) : 1.; }`;
const DISC = /* glsl */`uniform sampler2D map; uniform vec2 px; uniform float r, focus; varying vec2 vUv;
${COC}
void main() { vec4 c0 = texture2D(map, vUv); float rr = r * coc(c0.a, focus); vec3 s = vec3(0.); for (int i = 0; i < 48; i++) { float a = float(i) * 2.39996, d = sqrt((float(i) + .5) / 48.) * rr; s += texture2D(map, vUv + vec2(cos(a), sin(a)) * d * px).rgb; } gl_FragColor = vec4(s / 48., c0.a); }`;
// 對到焦的主角疊在模糊的背景上
const OVER = /* glsl */`uniform sampler2D back, soft, front; uniform float k, r, focus; varying vec2 vUv;
${COC}
void main() { vec4 f = texture2D(front, vUv), b = texture2D(back, vUv); float m = focus > 0. ? clamp(r * coc(b.a, focus) - .6, 0., 1.) : k; gl_FragColor = vec4(f.rgb + (1. - f.a) * mix(b.rgb, texture2D(soft, vUv).rgb, m), 1.); }`;
// 主角畫得比畫面細（見 setSize 的 fine），先縮回畫面大小
const FLAT = /* glsl */`uniform sampler2D map; uniform vec2 px; varying vec2 vUv;
void main() { gl_FragColor = .25 * (texture2D(map, vUv + px) + texture2D(map, vUv - px) + texture2D(map, vUv + vec2(px.x, -px.y)) + texture2D(map, vUv + vec2(-px.x, px.y))); }`;
// 主角自己的景深：真的相機在半公尺外拍，只有對焦的那一段是清楚的；背景糊、主角從頭到尾一樣利的話，會像兩張圖疊在一起。
// SPREAD：每個像素散成多大的圓盤（像素；比對焦的地方近是負的、遠是正的）。邊緣的像素只有一部分是主角，深度可能記到後面的東西，要拿旁邊最近的。
// REACH：縮成四分之一，記住這附近最大的圓盤散得到哪裡；散不到的地方直接用原來的，不用算
// LENS：把圓盤蓋得到這裡的點平均起來，誰在前面就看誰散得多開：比這裡近的東西，照它自己的圓盤蓋過來（F）；一樣遠或更遠的，照這裡自己的圓盤透出來（B），所以糊掉的東西邊緣是半透明的，清楚的東西邊緣還是利的。近的一律用自己的顏色補的話，再糊的瓶子也會留一條利的輪廓
// 圓盤大的時候取樣點隔得開，改讀縮小過的 wide（越大縮越多），不然一個小亮點會散成幾十粒
const SPREAD = /* glsl */`uniform sampler2D front, depth; uniform vec2 px, nf; uniform float r, focus; varying vec2 vUv;
void main() { float a = texture2D(front, vUv).a, d = texture2D(depth, vUv).r; if (a == 0.) { gl_FragColor = vec4(0.); return; } if (a < .999) for (int i = 0; i < 25; i++) d = min(d, texture2D(depth, vUv + (vec2(float(i % 5), float(i / 5)) * .75 - 1.5) * px).r);
  gl_FragColor = vec4(clamp(r * (1. - focus * (nf.y - d * (nf.y - nf.x)) / (nf.x * nf.y)), -15., 15.), 0., 0., 1.); }`;
const REACH = /* glsl */`uniform sampler2D map; uniform vec2 px; varying vec2 vUv;
void main() { float m = 0.; for (int y = -5; y <= 5; y++) for (int x = -5; x <= 5; x++) { vec2 o = vec2(float(x), float(y)) * 3.; float c = abs(texture2D(map, vUv + o * px).r); m = max(m, c * step(length(o) - 5., c)); } gl_FragColor = vec4(m, 0., 0., 1.); }`;
const LENS = /* glsl */`uniform sampler2D front, wide, spread, reach; uniform vec2 px; varying vec2 vUv;
void main() { vec4 c0 = texture2D(front, vUv), F = vec4(0.), B = vec4(0.); float R = texture2D(reach, vUv).r; if (R < .5) { gl_FragColor = c0; return; } float k0 = texture2D(spread, vUv).r, m = smoothstep(1.5, 4., R), lod = max(0., log2(R * .2)), wf = 0., wb = 0.; int n = int(clamp(6. + 7. * R, 8., 48.));   // 圓盤越大取越多點
  for (int i = 0; i < n; i++) { float a = float(i) * 2.39996, d = sqrt((float(i) + .5) / float(n)) * R; vec2 uv = vUv + vec2(cos(a), sin(a)) * d * px; vec4 c = texture2D(front, uv); float k = texture2D(spread, uv).r; bool over = c.a > 0. && (c0.a == 0. || k < k0 - .5 - .08 * abs(k0)); if (m > 0.) c = mix(c, textureLod(wide, uv, lod), m); float w = clamp(abs(over ? k : k0) - d + .5, 0., 1.); if (over) { F += c * w; wf += w; } else { B += c * w; wb += w; } }
  gl_FragColor = F / float(n) + (1. - wf / float(n)) * mix(c0, B / max(wb, .001), smoothstep(.5, 3., wb) * smoothstep(.3, 1.2, abs(k0))); }`;
// 快轉時背景跟前面幾格疊在一起，像縮時攝影每一格曝光久一點。存的是曝光以後的亮度（1＝全白），換成接近眼睛感覺的刻度再疊，不然很亮的東西只占一成也馬上顯眼。只疊背景：主角離鏡頭近，每一格都在動，疊了會有疊影；背景是單獨畫好的一張，主角後面也有畫，不會留下主角形狀的洞。
// was：這一點在上一格的哪裡，鏡頭轉動時先對齊再疊。日面不疊進來（sunAt 附近、亮過 300 的），不然太陽移動時後面會留一串圓點；它的位置本來就被光暈蓋住
const TRAIL = /* glsl */`uniform sampler2D back, soft, old, meter; uniform mat4 was; uniform vec3 sunAt; uniform vec2 res; uniform float k, r, focus, keep, pre, tall; varying vec2 vUv;
${COC}
void main() { vec4 b = texture2D(back, vUv), p = was * vec4(vUv * 2. - 1., 1., 1.); float m = focus > 0. ? clamp(r * coc(b.a, focus) - .6, 0., 1.) : k; vec2 at = p.xy / p.w * .5 + .5;
  vec3 now = mix(b.rgb, texture2D(soft, vUv).rgb, m) * exp(texture2D(meter, vec2(.5)).r) / pre;
  vec2 q = (vUv - sunAt.xy) * vec2(res.x / res.y, 1.) * tall; float mine = sunAt.z > 0. && dot(q, q) < 4e-4 && now.r > 300. ? 0. : keep;
  gl_FragColor = vec4(mix(sqrt(now / (1. + now)), texture2D(old, at).rgb, (1. - mine) * (distance(at, vUv) < 1e-5 ? 1. : smoothstep(.5, .4, max(abs(at.x - .5), abs(at.y - .5))))), 1.); }`; // 鏡頭轉過去才露出來的邊緣沒有舊畫面，越靠邊疊得越少，才不會有一條明暗的交界
// 測光：整個畫面的平均（中間比較重）與中間最亮的一塊；存對數，暗到百萬分之一也不會失真
const METER = /* glsl */`uniform sampler2D map; uniform float pre; varying vec2 vUv;
void main() { float sum = 0., ws = 0., peak = 0.;
  for (int y = 0; y < 8; y++) for (int x = 0; x < 12; x++) { vec2 uv = (vec2(float(x), float(y)) + .5) / vec2(12., 8.); float d = distance(uv, vec2(.5)), l = min(8., dot(texture2D(map, uv).rgb, vec3(.2126, .7152, .0722)) / pre), w = 1. - .6 * smoothstep(.2, .7, d); sum += l * w; ws += w; if (d < .4) peak = max(peak, l); }
  gl_FragColor = vec4(log(max(vec2(sum / ws, peak), 1e-9)), 0., 1.); }`;
// 曝光：平均亮度拉到中間灰，但中間最亮的地方不能爆掉；結果限制在 lo–hi 之間，再慢慢跟上（像相機的自動曝光）。
// 跟上的途中最多超出範圍兩級：從地球影子出來時畫面只會白一下，不會白好幾秒
const ADAPT = /* glsl */`uniform sampler2D prev, cur; uniform float k, lo, hi, peak; varying vec2 vUv;
void main() { vec2 m = exp(texture2D(cur, vec2(.5)).rg); float e = mix(texture2D(prev, vec2(.5)).r, log(clamp(min(.16 / m.x, peak / m.y), lo, hi)), k); gl_FragColor = vec4(clamp(e, log(lo) - 1.4, log(hi) + 1.4), 0., 0., 1.); }`;
// 太陽在畫面裡：先量它沒被擋住的部分有多亮（1×1 的一張圖），OUT 再加上鏡頭散開的光。存的是曝光以後、開過根號的值：快轉時跟背景一樣要疊前面幾格（keep），不然太陽從大氣上緣露出來只花一格，光暈會整個跳出來。6.8e-5：太陽占的立體角；bare：太陽在畫面外的那部分看不到有沒有被擋住，就當成沒有，亮度用這個數
const SUN = /* glsl */`uniform sampler2D map, meter, old; uniform vec2 at, r; uniform float keep, pre, bare;
void main() { vec3 s = vec3(0.); for (int i = 0; i < 24; i++) { float a = float(i) * 2.39996; vec2 uv = at + vec2(cos(a), sin(a)) * sqrt((float(i) + .5) / 24.) * r; s += mix(vec3(min(6e4, bare * pre)), texture2D(map, uv).rgb, step(0., min(min(uv.x, uv.y), min(1. - uv.x, 1. - uv.y)))); } gl_FragColor = vec4(mix(texture2D(old, vec2(.5)).rgb, sqrt(s / 24. * 6.8e-5 * exp(texture2D(meter, vec2(.5)).r) / pre), keep), 1.); }`;
const OUT = /* glsl */`#define PI 3.14159265
uniform sampler2D hdr, bloom, meter, flare, front, trail, star; uniform vec2 res; uniform vec3 sunAt; uniform float seed, glare, grain, pre, tall; uniform bool blended; varying vec2 vUv;
float hash(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 at(vec2 uv, float E) { if (!blended) return texture2D(hdr, uv).rgb; vec4 f = texture2D(front, uv); vec3 t = texture2D(trail, uv).rgb; t *= t; return f.rgb + (1. - f.a) * t / max(vec3(5e-4), 1. - t) * pre / E; } // blended：背景換成疊過的那一張
vec3 aces(vec3 v) { v = mat3(.59719, .076, .0284, .35458, .90834, .13383, .04823, .01566, .83777) * v; v = (v * (v + .0245786) - .000090537) / (v * (.983729 * v + .432951) + .238081); return clamp(mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602) * v, 0., 1.); }
void main() {
  vec2 c = vUv - .5; c.x *= res.x / res.y; float r2 = dot(c, c); vec2 ca = (vUv - .5) * r2 * .0008; // 鏡頭邊緣紅藍稍微錯開
  float E = exp(texture2D(meter, vec2(.5)).r); vec3 col = vec3(at(vUv + ca, E).r, at(vUv, E).g, at(vUv - ca, E).b);
  col = mix(col, texture2D(bloom, vUv).rgb, glare);
  // 鏡頭裡的玻璃與灰塵把約百分之一的陽光散到整個畫面，離太陽越遠越淡（照距離平方）；光圈再拉出星芒（見 starTexture），一道最細也有太陽那麼寬（9.3e-3 弧度），波長越長拉得越遠，所以外段偏黃；鏡片之間來回反射，再留下幾顆很淡的圓斑，都在太陽與畫面中心的連線上。r：離太陽多遠（弧度）；sunAt.z：太陽剛離開畫面時光暈還在，越遠越淡
  if (sunAt.z > 0.) { vec2 wide = vec2(res.x / res.y, 1.) * tall, q = (vUv - sunAt.xy) * wide; float r = length(q), a = atan(q.y, q.x) / PI, w = 9.3e-3 / PI / max(r, 2e-3), lod = max(0., log2(w * 2048.) - 1.); vec2 ray = vec2(0.);
    for (int i = 0; i < 4; i++) ray += .25 * textureLod(star, vec2(a + w * (float(i) - 1.5) * .25, .5), lod).rg;
    vec3 f = texture2D(flare, vec2(.5)).rgb, light = vec3(2.6e-4 / (r * r + 6e-5) + 9e-7 / ((r * r + 2e-4) * (r * r + 2e-4))) + 1.7e-4 * ray.x * exp(-r * ray.y) / (r * r + 2e-4) * mix(vec3(1.), vec3(1.3, 1., .55), smoothstep(.03, .3, r));
    for (int i = 0; i < 3; i++) { vec3 g = i == 0 ? vec3(-.3, .034, 1.) : i == 1 ? vec3(.45, .015, .7) : vec3(-.8, .07, .5); float d = distance((vUv - .5) * wide, (sunAt.xy - .5) * wide * g.x) / g.y; // g：在連線上的哪裡、多大、多亮
      light += 5e-3 * g.z * smoothstep(1., .85, d) * (.35 + .65 * smoothstep(.5, .95, d)) * (i == 0 ? vec3(1., .5, .2) : i == 1 ? vec3(.3, .8, .6) : vec3(.7, .4, 1.)); }
    col += sunAt.z * f * f * pre / E * light; }
  col *= E / pre * (1. - .2 * smoothstep(.1, 1., r2 * 1.5)); // 暗角
  float iso = clamp(E, 1., 40.); vec3 q = vec3(floor(gl_FragCoord.xy / grain), seed); // 感光度越高、訊號越弱，顆粒越明顯。上限 40：暗的時候相機先開大光圈、放慢快門，剩下的才提高感光度
  vec3 n = vec3(hash(q), hash(q + 17.3), hash(q + 41.7)) + vec3(hash(q + 5.1), hash(q + 23.9), hash(q + 59.3)) - 1.; n = mix(vec3(dot(n, vec3(1. / 3.))), n, .55);
  col = aces(max(vec3(0.), col + n * sqrt(col * iso * 2e-4 + iso * iso * 5e-9)) / .6);
  gl_FragColor = vec4(mix(col * 12.92, 1.055 * pow(col, vec3(1. / 2.4)) - .055, step(.0031308, col)), 1.);
}`;

// 曲面在一個像素裡就轉了很多度的地方（瓶子的邊緣、瓶肩）：太陽的反光比一個像素還窄，而每個像素只算一次，算到就亮、沒算到就黑，逆光時瓶緣的亮線會變成一節一節的虛線。
// 所以把反光撐到跟一個像素一樣寬（Tokuyoshi 與 Kaplanyan 2019 的算法）。three.js 內建的 CURVE 那一行也是做這件事，但撐得不夠
const CURVE = 'material.roughness += geometryRoughness;', WIDEN = '{ vec3 nx = dFdx(nonPerturbedNormal), ny = dFdy(nonPerturbedNormal); material.roughness = max(material.roughness, sqrt(sqrt(pow4(max(roughnessFactor, .0525)) + min(.5 * (dot(nx, nx) + dot(ny, ny)), .18)))); }';

// 補光燈（場景裡的聚光燈）的亮度跟著曝光自動調，跟相機的自動補光一樣：曝光拉高幾倍，燈就暗幾倍。
// 也不會把曝光壓低、害地面的燈火拍不到。夜裡再收到不到三成：四周都暗，樣品還跟白天一樣亮的話，會像貼上去的。FULL：曝光在這以下，燈全開
const FULL = 1.25, LIT = '#include <lights_fragment_begin>', SPOT = 'getSpotLightInfo( spotLight, geometryPosition, directLight );', DIRECT = 'getDirectionalLightInfo( directionalLight, directLight );';

// 星芒：光圈是九片葉子圍成的，每片葉子的邊把光往相反的兩個方向拉，所以整個圖案轉半圈會跟自己重合。葉子的邊有一點弧度，光就散成窄窄的扇形，兩側比較亮；毛邊與鏡片上的刮痕再添很多很淡的細線。
// 橫軸是方向（半圈），紅＝這個方向多亮（平均是 1），綠＝往外多快變淡
function starTexture(n = 2048) {
  let s = 11; const rnd = () => (s = s * 16807 % 2147483647) / 2147483647, light = new Float32Array(n), fade = new Float32Array(n).fill(7), deg = n / 180;
  const line = (at, half, w) => { for (let i = Math.floor(-4 * half); i <= 4 * half; i++) light[((Math.round(at) + i) % n + n) % n] += w * Math.exp(-.5 * (i / half) ** 2) / half; };
  for (let k = 0; k < 9; k++) { const at = (k + .5 + .16 * (rnd() - .5)) / 9 * n, half = (.15 + 1.7 * rnd() ** 2) * deg, w = .35 + rnd(), far = 2.5 + 13 * rnd() ** 2;
    for (let i = 0; i < 9; i++) line(at + (i / 4 - 1) * half, half / 5 + .1 * deg, w / 14 * (.4 + 1.2 * rnd())); line(at - half, .12 * deg, w * .2 * rnd()); line(at + half, .12 * deg, w * .2 * rnd());
    for (let i = Math.floor(-8 * deg); i < 8 * deg; i++) fade[((Math.round(at) + i) % n + n) % n] = far; }
  for (let i = 0; i < 90; i++) line(rnd() * n, (.05 + .15 * rnd()) * deg, .03 * rnd() ** 2);
  const mean = light.reduce((a, b) => a + b) / n, data = new Uint16Array(n * 4), half = T.DataUtils.toHalfFloat; for (let i = 0; i < n; i++) { data[i * 4] = half(light[i] / mean); data[i * 4 + 1] = half(fade[i]); data[i * 4 + 3] = half(1); }
  const t = new T.DataTexture(data, n, 1, T.RGBAFormat, T.HalfFloatType); t.wrapS = T.RepeatWrapping; t.magFilter = T.LinearFilter; t.minFilter = T.LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true; return t;
}

export function createFilm(renderer, { levels = 6, glare = .035 } = {}) {
  // pre：畫的時候先乘上的倍數。影子裡的光只有太陽下的百萬分之一，直接存會只剩幾階；先乘大再存，最後除回來
  const pre = { value: 1 }, dawn = { value: 1 }, metered = { value: null }, seen = new WeakSet(), parts = new WeakMap();
  const target = (o = {}) => new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false, ...o }), shot = () => target({ depthBuffer: true, samples: 4 });
  const one = () => target({ minFilter: T.NearestFilter, magFilter: T.NearestFilter }), hdr = shot(), solo = target({ depthBuffer: true, samples: 4, depthTexture: new T.DepthTexture(1, 1) }), flat = target(), sharp = target(), spread = target({ format: T.RedFormat, minFilter: T.NearestFilter, magFilter: T.NearestFilter }), reach = target({ format: T.RedFormat }), wide = target({ generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter }), mixed = target(), soft = target(), small = Array.from({ length: levels }, () => target()), down = [], up = []; // flat：縮回畫面大小的主角；sharp：散開之後的主角
  for (let i = 0; i < levels; i++) { down.push(target()); if (i < levels - 1) up.push(target()); }
  const now = one(), flares = [one(), one()]; let was = one(), next = one(), first = true, lit = false, frame = 0; // flares：太陽的光暈有多亮，上一格與這一格；lit：上一格太陽在不在畫面裡
  const tri = new T.BufferGeometry(); tri.setAttribute('position', new T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const quad = new T.Mesh(tri), stage = new T.Scene(), eye = new T.Camera(); quad.frustumCulled = false; stage.add(quad);
  const u = () => ({ map: { value: null }, add: { value: null }, px: { value: new T.Vector2() }, w: { value: 1 }, gain: { value: 1 }, r: { value: 1 }, focus: { value: 0 }, cap: { value: 6e4 } });
  const mDown = mat(DOWN, u()), mUp = mat(UP, u()), mDisc = mat(DISC, u()), mOver = mat(OVER, { back: { value: null }, soft: { value: null }, front: { value: null }, k: { value: 1 }, r: { value: 1 }, focus: { value: 0 } });
  const px = { value: new T.Vector2() }, sub = { value: new T.Vector2() }, mFlat = mat(FLAT, { map: { value: solo.texture }, px: sub }), mSpread = mat(SPREAD, { front: { value: flat.texture }, depth: { value: solo.depthTexture }, px, nf: { value: new T.Vector2() }, r: { value: 1 }, focus: { value: 1 } }), mReach = mat(REACH, { map: { value: spread.texture }, px }), mLens = mat(LENS, { front: { value: flat.texture }, wide: { value: wide.texture }, spread: { value: spread.texture }, reach: { value: reach.texture }, px });
  const mMeter = mat(METER, { map: { value: null }, pre }), mAdapt = mat(ADAPT, { prev: { value: null }, cur: { value: null }, k: { value: 1 }, lo: { value: .55 }, hi: { value: 1.25 }, peak: { value: .85 } });
  const mOut = mat(OUT, { hdr: { value: null }, bloom: { value: null }, meter: { value: null }, res: { value: new T.Vector2(1, 1) }, seed: { value: 0 }, glare: { value: glare }, grain: { value: 1 }, front: { value: null }, trail: { value: null }, blended: { value: false }, flare: { value: null }, star: { value: starTexture() }, sunAt: { value: new T.Vector3() }, tall: { value: 1 }, pre }), mSun = mat(SUN, { map: { value: mixed.texture }, meter: { value: null }, old: { value: null }, at: { value: new T.Vector2() }, r: { value: new T.Vector2() }, keep: { value: 1 }, bare: { value: 0 }, pre });
  const mTrail = mat(TRAIL, { back: { value: hdr.texture }, soft: { value: soft.texture }, old: { value: null }, meter: { value: null }, was: { value: new T.Matrix4() }, k: { value: 1 }, r: { value: 1 }, focus: { value: 0 }, keep: { value: 1 }, sunAt: mOut.uniforms.sunAt, res: mOut.uniforms.res, tall: mOut.uniforms.tall, pre });
  let trails = null, kept = false; const wasProj = new T.Matrix4(), wasWorld = new T.Matrix4(), turn = new T.Matrix4(); // trails：疊好的背景，上一格與這一格，用到才開；wasProj、wasWorld：上一格的鏡頭
  const blend = keep => { // 把 hdr、soft 裡的背景疊進去；keep：這一格占幾成
    trails ??= [target(), target()]; const u = mTrail.uniforms, { k, r, focus } = mOver.uniforms; if (trails[0].width !== hdr.width || trails[0].height !== hdr.height) { for (const t of trails) t.setSize(hdr.width, hdr.height); keep = 1; }
    u.k.value = k.value; u.r.value = r.value; u.focus.value = focus.value; u.meter.value = was.texture; u.old.value = trails[0].texture; u.keep.value = keep; draw(mTrail, trails[1]); trails.reverse();
  };
  const draw = (m, to) => { quad.material = m; renderer.setRenderTarget(to); renderer.render(stage, eye); };
  const shrink = (from, to, cap = 6e4) => { mDown.uniforms.cap.value = cap; mDown.uniforms.map.value = from.texture; mDown.uniforms.px.value.set(.5 / to.width, .5 / to.height); draw(mDown, to); };
  // 測光只看背景，而且在畫主角之前：補光燈的亮度是照曝光算的，要先知道這一格的曝光，燈才對得上。反過來（先畫主角再測光）燈永遠慢一格，日出日落時主角會白一下或黑一下；測光量到自己的燈，兩個還會互相拉，好幾秒才停
  const measure = (dt, lo, hi, peak) => { mMeter.uniforms.map.value = small[levels - 1].texture; draw(mMeter, now);
    const a = mAdapt.uniforms; a.prev.value = was.texture; a.cur.value = now.texture; a.lo.value = lo; a.hi.value = hi; a.peak.value = peak; a.k.value = first ? 1 : 1 - Math.exp(-dt / .45); draw(mAdapt, next); [was, next] = [next, was]; first = false; metered.value = was.texture; };
  const W = [.36, .25, .17, .11, .07, .04]; // 每一層光暈占多少：近的多、遠的少
  const split = (scene, subject) => { // 主角用到的材質，以及場景裡其他的東西
    let p = parts.get(subject); if (p) return p; const mine = new Set(), rest = [];
    subject.traverse(o => { for (const m of [].concat(o.material || [])) mine.add(m); }); scene.traverse(o => { if (o.material && ![].concat(o.material).some(m => mine.has(m))) rest.push(o); });
    parts.set(subject, p = [[...mine], rest]); return p;
  };

  const backdrop = { value: soft.texture }, res = { value: new T.Vector2(1, 1) };
  return {
    /** 給透明材質用：散開的背景（已乘上 pre）、主角那一張的大小（像素）、pre 本身 */
    backdrop, res, pre,
    /** 主角換了內容（加了或拿掉東西）之後叫一次 */
    forget(subject) { parts.delete(subject); },
    /** w、h：畫面幾個像素；ratio：螢幕一點是幾個像素；fine：主角畫細幾倍再縮回來。瓶緣映出隔壁瓶的那條亮線比一個像素還細，照原尺寸畫會斷成一節一節的白點 */
    setSize(w, h, ratio = 1, fine = 1) {
      const fw = Math.round(w * fine), fh = Math.round(h * fine); res.value.set(fw, fh);
      for (const t of [hdr, solo]) { const samples = ratio >= 1.5 && (t === hdr || fine > 1) ? 2 : 4; if (t.samples !== samples) { t.samples = samples; t.dispose(); } } solo.setSize(fw, fh); for (const t of [hdr, flat, sharp, spread, mixed]) t.setSize(w, h); reach.setSize(Math.max(1, w >> 2), Math.max(1, h >> 2)); wide.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1)); px.value.set(1 / w, 1 / h); sub.value.copy(px.value).multiplyScalar(fine > 1 ? .25 : 0); soft.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
      for (let i = 0; i < levels; i++) { const x = Math.max(1, w >> (i + 1)), y = Math.max(1, h >> (i + 1)); down[i].setSize(x, y); up[i]?.setSize(x, y); small[i].setSize(x, y); } mOut.uniforms.res.value.set(w, h); mOut.uniforms.grain.value = Math.max(1, ratio);
    },
    /** 讓這個材質畫出來的亮度跟著 pre 放大（場景裡每個材質都要叫一次）。rim：主角的材質。太陽在後面時，光掠過邊緣的亮線比一個像素還細、又亮上千倍，取樣打到就全白、沒打到就全黑，會變成一節一節的虛線；所以邊緣最多亮到剛好全白，讓四個取樣平均得出來；表面的方向也不准背對鏡頭（瓶子是一片一片的小平面拼的，最邊上那片會有幾度背對鏡頭，被後面的太陽照亮），不然邊緣會冒出一顆一顆的亮點；最邊上那一個像素裡，方向從斜的一路轉到完全側面，反光差好幾倍，取中間的值，玻璃邊才不會是一條虛線。太陽幾乎在正後方時（離視線不到 0.5 弧度）那條亮線細到取樣取不準，就讓它淡掉 */
    expose(material, rim = false) {
      if (seen.has(material)) return; seen.add(material); rim &&= material.isMeshStandardMaterial; const old = material.onBeforeCompile, key = material.customProgramCacheKey(); // key 要在包起來之前記：包完每個材質的這段字都一樣，three.js 會讓不同的材質共用同一段著色程式
      material.onBeforeCompile = (s, r) => { old?.call(material, s, r); if (rim) s.fragmentShader = s.fragmentShader.replace('#include <normal_fragment_begin>', '$&\n  float filmEdge; { vec3 eye = normalize(vViewPosition); float nv = dot(normal, eye); filmEdge = abs(nv); normal = normalize(normal + eye * max(0., clamp(.6 * fwidth(nv), .01, .3) - nv)); }'); s.uniforms.filmPre = pre; s.uniforms.filmDawn = dawn; s.uniforms.filmMeter = metered; s.fragmentShader = 'uniform float filmPre, filmDawn; uniform sampler2D filmMeter;\n' + s.fragmentShader.replace('#include <lights_physical_fragment>', T.ShaderChunk.lights_physical_fragment.replace(CURVE, `$& ${WIDEN}`)).replace(LIT, rim ? T.ShaderChunk.lights_fragment_begin.replace(DIRECT, '$& directLight.color *= (UNROLLED_LOOP_INDEX == 0 ? filmDawn : 1.) * smoothstep(.1, .5, length(directLight.direction + geometryViewDir));') : T.ShaderChunk.lights_fragment_begin).replace(SPOT, `$& { float e = texture2D(filmMeter, vec2(.5)).r; directLight.color *= min(1., ${FULL} / exp(e)) * mix(1., .28, smoothstep(1.5, 5., e)); }`).replace(/}\s*$/, `${rim ? '  gl_FragColor.rgb = min(gl_FragColor.rgb, mix(1.3, 4e3, smoothstep(.12, .4, filmEdge)) / exp(texture2D(filmMeter, vec2(.5)).r));\n' : ''}  gl_FragColor.rgb = min(gl_FragColor.rgb * filmPre, 6e4);\n}`); }; material.customProgramCacheKey = () => key + rim; material.needsUpdate = true;
    },
    /** 畫一幀。lo–hi：曝光可以調的範圍；peak：畫面中間最亮處最多可以亮到多少（1＝剛好全白）；gain：先乘上的倍數；keep：背景裡這一格占幾成，其餘是前面幾格留下來的（1＝不疊）；sunlight：照到主角的陽光剩幾成（快轉時日出用）；sun：太陽在畫面上的位置 { x, y }（−1～1 是畫面裡，到 1.3 都要給）與它沒被擋住時多亮 { bare }，沒有太陽就不給；subject＋blur：對焦在哪個物體上、背景散成半徑幾個像素的圓盤；focus：對焦距離（公尺），背景與主角都照各自的距離散開（背景材質要把距離寫在 alpha） */
    render(scene, camera, dt = 1 / 60, { lo = .55, hi = 1.25, peak = .85, gain = 1, keep = 1, sunlight = 1, sun = null, subject, blur = 0, focus = 0 } = {}) {
      if (keep < 1 && !kept) blend(1); // 開始疊的第一格：hdr、soft 裡還是上一格的背景，先存起來，亮度才接得上
      pre.value = gain; dawn.value = sunlight;
      const [mine, rest] = split(scene, subject), shadows = renderer.shadowMap, auto = shadows.autoUpdate, alpha = renderer.getClearAlpha(), hid = [], dw = mine.map(m => m.depthWrite);
      for (const m of mine) m.colorWrite = m.depthWrite = false; renderer.setRenderTarget(hdr); renderer.render(scene, camera); mine.forEach((m, i) => { m.colorWrite = true; m.depthWrite = dw[i]; }); // 背景：主角不畫，但影子照樣會有
      shrink(hdr, small[0]); for (let i = 1; i < levels; i++) shrink(small[i - 1], small[i], i === 3 ? 8 * gain : 6e4); measure(dt, lo, hi, peak); // 8：測光不算太陽本身。測光只看 96 個點，太陽那麼小又那麼亮，落在點上曝光就被壓低，移開又彈回來，畫面會閃
      // 背景先散開：主角身上透明的東西（玻璃瓶裡的液體）要透過它看到這張散開的背景
      const bl = Math.max(blur, 1.2), lvl = bl <= 14 ? 0 : bl <= 28 ? 1 : 2, from = small[lvl];
      mDisc.uniforms.map.value = from.texture; mDisc.uniforms.px.value.set(1 / from.width, 1 / from.height); mDisc.uniforms.r.value = bl / (2 << lvl); mDisc.uniforms.focus.value = focus; draw(mDisc, soft);
      // 主角：只畫它自己；別的東西只留下深度，它被擋住的地方才不會露出來
      for (const o of rest) for (const m of [].concat(o.material)) if (m.depthWrite) m.colorWrite = false; else if (o.visible) { o.visible = false; hid.push(o); }
      shadows.autoUpdate = false; renderer.setClearAlpha(0); renderer.setRenderTarget(solo); renderer.render(scene, camera); shadows.autoUpdate = auto; renderer.setClearAlpha(alpha);
      for (const o of rest) for (const m of [].concat(o.material)) m.colorWrite = true; for (const o of hid) o.visible = true;
      const e = mSpread.uniforms; e.nf.value.set(camera.near, camera.far); e.r.value = blur; e.focus.value = focus; draw(mFlat, flat); draw(mSpread, spread); draw(mReach, reach); shrink(flat, wide); draw(mLens, sharp);
      const c = mOver.uniforms; c.back.value = hdr.texture; c.soft.value = soft.texture; c.front.value = sharp.texture; c.k.value = Math.max(0, Math.min(1, (blur - 1) / 2)); c.r.value = blur; c.focus.value = focus; draw(mOver, mixed);
      let s = mixed; for (const d of down) { shrink(s, d, s === mixed ? Math.min(6e4, 2e3 * gain) : 6e4); s = d; } // 2000：玻璃與金屬上的反光最多就這麼亮；再亮的只有太陽，它的光暈在 OUT 裡算
      for (let i = levels - 2; i >= 0; i--) { const from = i === levels - 2 ? down[levels - 1] : up[i + 1], x = mUp.uniforms; x.map.value = from.texture; x.add.value = down[i].texture; x.px.value.set(.5 / from.width, .5 / from.height); x.w.value = W[i]; x.gain.value = i === levels - 2 ? W[levels - 1] : 1; draw(mUp, up[i]); }
      const o = mOut.uniforms, m = camera.projectionMatrix.elements; o.sunAt.value.set(0, 0, 0); // m[5]：畫面半高是視線方向的幾分之一
      if (sun) { const off = Math.min(1, Math.max(0, Math.max(Math.abs(sun.x), Math.abs(sun.y)) - 1) / .3); o.sunAt.value.set(sun.x * .5 + .5, sun.y * .5 + .5, 1 - off * off * (3 - 2 * off)); o.tall.value = 2 / m[5];
        const u = mSun.uniforms; u.at.value.copy(o.sunAt.value); u.r.value.set(m[0], m[5]).multiplyScalar(4.65e-3 / 2); u.meter.value = was.texture; u.old.value = flares[0].texture; u.keep.value = lit ? keep : 1; u.bare.value = sun.bare; draw(mSun, flares[1]); flares.reverse(); o.flare.value = flares[0].texture; }
      lit = !!sun;
      o.hdr.value = mixed.texture; o.bloom.value = up[0].texture; o.meter.value = was.texture; o.seed.value = (frame = (frame + 1) % 997) * 1.618; o.blended.value = kept = keep < 1;
      if (kept) { // was：這一格畫面上的一點，在上一格的哪裡。只算鏡頭的轉動：背景都在 30 公尺以外，鏡頭移動幾公分看不出差別
        const b = mTrail.uniforms.was.value; if (wasProj.equals(camera.projectionMatrix) && wasWorld.equals(camera.matrixWorld)) b.identity(); else b.copy(wasProj).multiply(turn.extractRotation(wasWorld).transpose()).multiply(turn.extractRotation(camera.matrixWorld)).multiply(camera.projectionMatrixInverse);
        blend(keep); o.front.value = sharp.texture; o.trail.value = trails[0].texture;
      }
      wasProj.copy(camera.projectionMatrix); wasWorld.copy(camera.matrixWorld); draw(mOut, null);
    },
    /** 檢查用：現在的曝光倍數（會等顯示卡，別每幀叫） */
    exposure() { const b = new Uint16Array(4); renderer.readRenderTargetPixels(was, 0, 0, 1, 1, b); return Math.exp(T.DataUtils.fromHalfFloat(b[0])); },
  };
}

// 窗外：地球、大氣、太陽、星空。整個畫在一張蓋滿畫面的平面上，每個像素自己算看到什麼。
// 地表是 NASA 衛星的實拍：白天用 VIIRS 真實顏色影像（某一天的雲與海陸），夜裡用同一顆衛星量到的夜間燈光（單位是輻射量，所以城市有多亮不是估的）；由呼叫端載好傳進來。
// 大氣用單次散射（Rayleigh＋Mie），晨昏的橘紅色與地平線的藍邊是算出來的；星星是亂數畫的。
// 輸出的是真實的亮度比例（1.0＝正對太陽的白色表面），沒有壓過：日面約 46000、零等星約萬分之四、城市燈光約十萬分之三以下。
// 白天看不到星星、進了影子才看得到，是 film.js 的曝光決定的，不是這裡調的。
import * as THREE from 'three';
import { P } from './params.js';

const vertexShader = /* glsl */`
uniform mat4 unproject, camWorld; varying vec3 vDir;
void main() { vec4 p = unproject * vec4(position.xy, 1., 1.); vDir = (camWorld * vec4(p.xyz / p.w, 0.)).xyz; gl_Position = vec4(position.xy, 1., 1.); }`; // 深度放在最遠，被艙壁擋住的地方就不用算

const fragmentShader = /* glsl */`
precision highp sampler3D;
uniform sampler3D noise; uniform sampler2D day, night, nearDay, nearTop, nearNight; uniform vec4 boxDay, boxTop, boxNight; uniform vec3 sun; uniform mat3 toEarth; uniform float disc; uniform int steps; varying vec3 vDir;
const float R = ${(P.Re.v / 1e3).toFixed(3)}, A = ${((P.Re.v + P.alt.v) / 1e3).toFixed(3)}, TOP = R + 110., PI = 3.14159265, HR = 8., HM = 1.2, BM = .0042, SUN = 3.2;
const float DISC = 57750., SUN_R = 4.653e-3, CITY = 3.4e-5, STAR = 1.45e-13, MOON = 8e-6; // 日面中心的亮度與半徑（弧度）、城市燈光、最暗那批星（6.6 等）照過來的光、滿月的月光（太陽的四十萬分之一）。CITY：燈光圖的 1.0 是 200 奈瓦；滿月照在厚雲上（反射率 .8）約 39 奈瓦，等於這裡的 .8 × MOON ÷ π，所以 200 奈瓦是 1.04e-5。2026-12-28 是滿月後第四天，月光只有滿月的三成；畫面裡月亮固定當滿月，相機又會自動曝光，所以改成把燈調亮 3.3 倍，兩者的比例才對
const vec3 BR = vec3(.0070, .0142, .0334), OZONE = vec3(.0395, .0249, 0.); // 每公里散射掉多少、垂直穿過臭氧層（300 DU）少掉多少。拿整條可見光頻譜（5 奈米一格）算過，換成相機的紅綠藍，再找最接近的三個數（誤差 1%，dev/air-colour.py）：只用三個波長、不算臭氧的話，太陽低的時候天邊會偏青綠或偏紫
const mat3 TURN = mat3(.36, .48, -.8, -.8, .6, 0., .48, .64, .6);

float n3(vec3 p) { vec3 i = floor(p), f = p - i; f = f * f * (3. - 2. * f); return texture(noise, (i + f + .5) / 64.).r; }
// 多層雜訊；foot 是一個像素在地面上多大，比它還細的層就不畫，遠處才不會閃
float fbm(vec3 p, float f, float foot, int n) { float s = 0., a = .5, t = 0.; p *= f; for (int i = 0; i < n; i++) { s += a * mix(.5, n3(p), clamp(2. - foot * f * 3., 0., 1.)); t += a; a *= .56; f *= 2.05; p = TURN * p * 2.05 + 7.3; } return s / t; }
// 從高度 h 往太陽看，穿過多厚的空氣（Chapman 函數的近似，Schüler 2012）
float airmass(float X, float h, float c) { float q = sqrt(X + h); if (c >= 0.) return q / (q * c + 1.) * exp(-h); float x0 = sqrt(max(1e-6, 1. - c * c)) * (X + h); return 2. * sqrt(x0) * exp(min(60., X - x0)) - q / (1. - q * c) * exp(-h); } // 1e-6 不能改成 0：太陽在正下方時 1 - c² 會剛好算成 0，整項不見，等於陽光穿過地球照上來，夜裡的大氣會冒出一顆忽隱忽現的亮球
vec3 sunThrough(float h, float c) { return exp(-(BR * HR * airmass(R / HR, h / HR, c) + BM * 1.1 * HM * airmass(R / HM, h / HM, c) + OZONE * smoothstep(40., 10., h) / sqrt(1. - .9922 * (1. - c * c)))); } // .9922：臭氧集中在 25 公里高的一層，(R ÷ (R + 25))²

vec4 hash4(vec3 p) { vec4 q = fract(p.xyzx * vec4(.1031, .1030, .0973, .1099)); q += dot(q, q.wzxy + 33.33); return fract((q.xxyz + q.yzzw) * q.zywx); }
// 星星：把天球投到立方體的六個面、每面切成小格，每格最多一顆。亮度照真實星空的分布（越亮的越少），全天約一萬顆、最亮約 −1 等
vec3 stars(vec3 d, float px) {
  vec3 a = abs(d); float m = max(a.x, max(a.y, a.z)); vec3 e = d / m; int k = a.x == m ? 0 : a.y == m ? 1 : 2;
  vec2 uv = k == 0 ? e.yz : k == 1 ? e.zx : e.xy; float s = k == 0 ? e.x : k == 1 ? e.y : e.z; const float N = 56.;
  vec2 i = floor((uv * .5 + .5) * N); vec4 h = hash4(vec3(i, float(k) * 2. + step(0., s) + 3.)); vec2 c = (i + .12 + .76 * h.xy) / N * 2. - 1.;
  if (h.z > pow(1. + dot(c, c), -1.5)) return vec3(0.); // 面的邊角比較擠，少放一些，整個天球才會一樣密
  vec3 to = normalize(k == 0 ? vec3(s, c) : k == 1 ? vec3(c.y, s, c.x) : vec3(c, s)); float size = max(3.4e-4, px * 1.1), flux = STAR * pow(max(h.w, 1e-4), -.8);
  return mix(vec3(1., .84, .68), vec3(.74, .85, 1.), fract(h.w * 917.)) * flux / (.3 * PI * size * size) * smoothstep(size, 0., length(d - to));
}
// 貼圖存的是 √反射率（dev/mosaic.py 的 root()）：厚雲的深淺才夠細，壓縮之後不會變成一格一格
vec3 reflectance(vec3 v) { return v * v; }
// 近處的細圖（near.js）。at：這一點在細圖的哪裡；回傳：細圖占幾成，靠邊淡出，外面是 0
float inside(vec4 box, vec2 uv, out vec2 at) { at = vec2(fract(uv.x - box.x + .5) - .5, (uv.y - box.y) * .5) * box.z; float k = box.w * smoothstep(.5, .4, max(abs(at.x), abs(at.y))); at += .5; return k; }
// 往正下方看時，細圖的一格也會占十幾個像素，直接放大會看到一格一格的菱形。用 Catmull-Rom 內插（取樣五次）；一個像素比一格大的時候照一般的方法取
vec4 fine(sampler2D t, vec2 uv, float lod) {
  if (lod > .3) return textureLod(t, uv, lod); vec2 n = vec2(textureSize(t, 0)), p = uv * n, c = floor(p - .5) + .5, f = p - c, w0 = f * (-.5 + f * (1. - .5 * f)), w1 = 1. + f * f * (-2.5 + 1.5 * f), w2 = f * (.5 + f * (2. - 1.5 * f)), w3 = f * f * (-.5 + .5 * f), w = w1 + w2, m = (c + w2 / w) / n, a = (c - 1.) / n, b = (c + 2.) / n;
  vec4 s = textureLod(t, vec2(m.x, a.y), 0.) * w.x * w0.y + textureLod(t, vec2(a.x, m.y), 0.) * w0.x * w.y + textureLod(t, m, 0.) * w.x * w.y + textureLod(t, vec2(b.x, m.y), 0.) * w3.x * w.y + textureLod(t, vec2(m.x, b.y), 0.) * w.x * w3.y;
  return max(vec4(0.), s / (w.x * w0.y + w0.x * w.y + w.x * w.y + w3.x * w.y + w.x * w3.y));
}
// 城市的燈：暗的地方偏橘（鈉燈），越亮越白
vec3 lamps(float v) { return mix(vec3(1., .60, .27), vec3(1., .84, .62), smoothstep(.15, .9, v)) * v * v; }
// 雲的高低：衛星量的雲頂溫度換成的高度（0–1＝0–12 公里）。近處讀細圖 nearTop，遠處讀全球圖（night 的藍色，約 10 公里一格）。
// bumps 回傳：這一點有多高（公里）、照到的光是平地的幾倍（朝太陽的坡亮、背太陽的坡暗、被旁邊更高的雲擋住就在影子裡）。km：往太陽走一公里在貼圖上走多遠；s：一步走幾公里（約一格）
// 暗面最暗留三到六成：雲會透光，旁邊的雲和天空也會照過來。side：斜著看幾成。正下方看時只加三成：衛星就是從正上方拍的，照片裡本來就有當時的明暗與影子，再加一次會像雪山，每塊雲旁邊還多一塊黑；斜著看才看得到雲的側面
vec2 bumps(sampler2D t, vec4 ch, vec2 q, vec2 km, float lod, float s, float up, float ce, float cloud, float side) {
  float h = dot(textureLod(t, q, lod), ch) * 12., g = dot(textureLod(t, q + km * s, lod) - textureLod(t, q - km * s, lod), ch) * 6. / s * ce / max(.1, up), dark = 0.;
  for (float a = s; a < min(15. * s, 12. * ce / up); a *= 1.45) dark = max(dark, smoothstep(-.3, 2.2, dot(textureLod(t, q + km * a, max(lod, log2(a / s * .9))), ch) * 12. - h - a * up / ce)); // 往太陽的方向每隔一段看一次有沒有更高的雲，越遠看得越粗，影子才會連成一片、越遠越柔
  return vec2(h, max(mix(.6, .34, side), mix(1., clamp(1. - mix(.3, 1., side) * g / (1. + .8 * abs(g)), mix(.7, .4, side), mix(1.35, 1.9, side)), cloud) * (1. - mix(.4, .55, smoothstep(.1, .6, up)) * mix(.55, 1.27, side) * dark))); // 太陽低的時候，影子裡有比較多天空的光
}
vec2 relief(vec3 e, vec2 uv, float mu, float foot, float cloud, float side) {
  vec3 s = toEarth * sun * (mu < 0. ? -1. : 1.), E = normalize(vec3(-e.y, e.x, 0.)); vec2 w = vec2(dot(s, E), dot(s, cross(e, E))), q; float ce = max(.05, length(w)), up = abs(mu), k = inside(boxTop, uv, q); // 夜裡光從月亮來，在太陽的正對面
  vec2 km = w / ce * vec2(1. / max(.2, length(e.xy)), 1.) / (2. * PI * R), r = vec2(0.);
  if (k < 1.) r = bumps(night, vec4(0., 0., 1., 0.), uv, km * vec2(1., 2.), log2(max(1., foot * float(textureSize(night, 0).x) / 6.283)), 12., up, ce, cloud, side);
  if (k > 0.) r = mix(r, bumps(nearTop, vec4(1., 0., 0., 0.), q, km * boxTop.z, log2(max(1., foot * boxTop.z * float(textureSize(nearTop, 0).x) / 6.283)), 3., up, ce, cloud, side), k);
  return r;
}
vec3 ground(vec3 n, vec3 d, float dist, float px, vec3 through, float odR, out vec3 veil) {
  vec3 e = toEarth * n; float mu = dot(n, sun), cv = max(.03, dot(-d, n)), foot = dist * px / R / sqrt(cv);
  vec2 uv = vec2(atan(e.y, e.x) / (2. * PI) + .5, asin(clamp(e.z, -1., 1.)) / PI + .5);
  float sea = textureLod(night, uv, log2(max(1., foot * float(textureSize(night, 0).x) / 6.283))).g; vec2 q; vec4 t = vec4(0.); float k = inside(boxDay, uv, q);
  if (k > 0.) { t = fine(nearDay, q, log2(max(1., foot * boxDay.z * float(textureSize(nearDay, 0).x) / 6.283))); k *= t.a; t.rgb /= max(t.a, .01); } // 還沒載好的小塊是透明的。照片原樣，不銳利化、不加細節：樣品在半公尺，地面上一個點本來就會散成直徑約 4 公里的圓，比影像的一格（1.2 公里）粗
  vec3 a = reflectance(min(t.rgb, 1.));
  if (k < .99) { // 沒有細圖的地方：全球貼圖
    float tile = float(textureSize(day, 0).x), lod = log2(max(1., foot * tile / 6.283)), blur = clamp(2. - foot * tile * .42, 0., 1.); // blur：貼圖一格放大到超過一個像素（往下看）是 1，往地平線看是 0
    vec2 at = uv + (vec2(n3(e * 1500.), n3(e * 1500. + 9.)) - .5) * blur * vec2(1.3, 2.6) / tile; // 位置先抖半格：直接放大會看到一格一格的菱形
    vec3 g = reflectance(textureLod(day, at, lod).rgb), wide = reflectance(textureLod(day, at, lod + 1.5).rgb); g = max(g + dot(g - wide, vec3(.333)) * .7 * blur, g * .4); // 縮成一格 5 公里時雲的邊緣被抹開了，補回來一些（只補亮暗，不補顏色，不然壓縮留下的雜色會被放大）
    g *= 1. + (fbm(e, 320., foot, 4) - .5) * mix(.09, .38, smoothstep(.03, .30, min(g.r, min(g.g, g.b))) * (1. - blur)); a = mix(g, a, k);
  }
  float y = dot(a, vec3(.333)), thick = clamp((y - .04) / .9, 0., 1.); vec3 pale = thick + (1. - thick) * vec3(.02, .036, .066); // 海上的雲有多白就蓋住幾成的海，薄的地方透出海的藍
  a = mix(a, mix(vec3(y), pale * y / dot(pale, vec3(.333)), sea), smoothstep(.04, .21, min(a.r, min(a.g, a.b))) * mix(smoothstep(.66, .90, min(a.r, min(a.g, a.b)) / max(.001, max(a.r, max(a.g, a.b)))), 1., sea) * .85); // 雲是白的，貼圖裡的雲帶一點粉紅和黃色，是壓縮留下的。陸地要不偏色才算雲，沙漠才不會變灰
  float lo = min(a.r, min(a.g, a.b)), patchy = fbm(e, 13., foot, 4);
  float c = smoothstep(.10, .50, lo);                                                              // 雲、冰、雪：亮而且不偏色
  float water = sea * (1. - c);
  a = mix(a, 1. - (1. - a) * (1. + 2. * min(.7, abs(mu))) / 2.4, c); vec2 rise = relief(e, uv, mu, foot, c, smoothstep(.9, .5, cv)); float H = rise.x * c, over = exp(-H / HR); vec3 way = BR * (odR + HR * airmass(R / HR, 0., abs(mu))); // over：這個高度上面還有幾成空氣。雲越高，照到的陽光越白、回到相機的路上被濾掉的藍光越少、前面的藍霧越薄；低的雲就偏藍灰。way：陽光進來加上視線出去，總共被空氣濾掉多少。a 那一行：衛星拍的時候太陽在四十幾度高；太陽低時光斜斜走進雲裡，要穿過比較厚的雲，透過去的少、反射的多，薄雲會變白（厚雲的漸近公式，透過率正比於 1 + 2μ）
  vec3 beam = (SUN * max(0., mu) * sunThrough(0., mu) + MOON * max(0., -mu)) * rise.y, haze = vec3(.16, .26, .46) * smoothstep(-.12, .35, mu);
  float low = smoothstep(.5, .9, cv) * smoothstep(.5, .2, mu) * smoothstep(0., .2, mu); // 太陽低、又往正下方看時，雲是米黃色的：照 iss072e145206 調（雲的紅：綠：藍＝1.17：1：.81），雲上面的藍光少算一些。太陽只剩幾度時陽光本來就紅，再加會變成泥土色，所以越低加得越少
  vec3 high = (SUN * max(0., mu + .0177 * sqrt(H)) * sunThrough(H * (1. - .5 * low), mu) * mix(vec3(1.), vec3(1.08, 1., 1.02), low) + MOON * max(0., -mu)) * rise.y, lift = exp(-BR * odR * .5 * over) / max(through, vec3(1e-9)); // .0177√H：站得高看得遠，地面日落之後雲頂還照得到太陽。.5：被散射掉的光有一半還是往前走，算濾掉一半
  vec3 col = mix(a * (beam + haze * .35) / PI, a * (high + haze * mix(.8, .4, low) * over) / PI * lift, c);
  vec3 h = normalize(sun - d); float nh = max(.001, dot(n, h)), t2 = (1. - nh * nh) / (nh * nh), w2 = mix(.016, .040, patchy); // 海面反光，波浪越大越散
  float shine = (.02 + .98 * pow(1. - max(0., dot(h, -d)), 5.)) * exp(-t2 / w2) / (PI * w2 * nh * nh * nh * nh) / (4. * max(.12, cv)) * exp(-.05 * (1. / cv + 1. / max(.01, mu))); // 最後一項：陽光與視線越貼著海面走，沿路越容易被雲擋住
  col += water * SUN * sunThrough(0., mu) * step(0., mu) * shine / (1. + shine / 30.); // 平滑地趨近上限：硬切平的話，太陽低的時候反光會變成一顆邊緣銳利的亮塊
  if (mu < .03) { // 夜裡：城市的燈。有雲蓋住的地方，燈光從雲底透上來，散成約 10 公里的一片；雲反射掉幾成，透上來的就少幾成
    float lod = log2(max(1., foot * float(textureSize(night, 0).x) / 6.283)), lamp = textureLod(night, uv, lod).r, under = textureLod(night, uv, max(.5, lod)).r;
    k = inside(boxNight, uv, q); if (k > 0.) { lod = log2(max(1., foot * boxNight.z * float(textureSize(nearNight, 0).x) / 6.283)); lamp = mix(lamp, fine(nearNight, q, lod).r, k); under = mix(under, textureLod(nearNight, q, max(3., lod)).r, k); }
    col += mix(lamps(lamp), vec3(1., .70, .42) * under * under * (1. - lo), c) * CITY * smoothstep(.03, -.13, mu);
  }
  veil = mix(1., .72, smoothstep(.6, .95, cv)) * (1. - .3 * low * c) * mix(vec3(1.), (1. - exp(-way * over)) / (1. - exp(-way)), c) * mix(vec3(1.08, 1., .84), vec3(1.), max(sea, smoothstep(.6, .1, cv))); return col; // 前面的藍霧留多少：雲只算它上面的那些（平行大氣的精確解：藍光散射得快，太陽低時雲上面就占了快八成，紅光只有一半）；往正下方看也扣一些，陸地再扣掉一點藍。扣多少是照太空站拍撒哈拉的照片（iss074e0504295、iss061e067973、iss073e1196724）調的：沙漠的紅／綠約 1.1–1.2、藍／綠約 .9
}
void main() {
  vec3 d = normalize(vDir), o = vec3(0., A, 0.); float px = length(fwidth(d)) * .7, b = A * d.y, g = b * b - (A - R) * (A + R), q = b * b - (A - TOP) * (A + TOP), mu = dot(d, sun), odR = 0., odM = 0.;
  bool hit = b < 0. && g > 0.; vec3 col = vec3(0.), through = vec3(1.), glow = vec3(0.), veil = vec3(1.); float dist = hit ? -b - sqrt(g) : 0.;
  if (b < 0. && q > 0.) { // 視線穿過大氣
    float t0 = -b - sqrt(q), t1 = hit ? dist : -b + sqrt(q), was = t0, jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.99, 78.23))) * 43758.5) - .5; vec3 sR = vec3(0.), sM = vec3(0.), sN = vec3(0.);
    for (int i = 1; i <= steps; i++) {
      float u = float(i) / float(steps), t = hit ? t1 - (t1 - t0) * (1. - u) * (1. - u) : mix(t0, t1, u), ds = t - was, mid = was + ds * (.5 + jitter * .35); was = t;
      float r = sqrt(A * A + 2. * mid * b + mid * mid), h = max(0., r - R), c = (A * sun.y + mid * mu) / r, a = exp(-h / HR) * ds, m = exp(-h / HM) * ds;
      vec3 V = exp(-(BR * (odR + a * .5) + BM * 1.1 * (odM + m * .5))), T = V * sunThrough(h, c); odR += a; odM += m; sR += a * T; sM += m * T; sN += a * V * smoothstep(-.1, .15, -c);
    }
    through = exp(-(BR * odR + BM * 1.1 * odM)); float k = 1.52 - 1.4 * .72 * mu;
    glow = SUN * (sR * BR * 1.25 * 3. / (16. * PI) * (1. + mu * mu) + sM * BM * .4816 / (4. * PI * k * sqrt(k) * .62)) + MOON * sN * BR * 3. / (16. * PI) * (1. + mu * mu); // 月光也會被空氣散射：夜裡的地球才不會偏黃
    if (!hit) { float low = sqrt(max(0., A * A - b * b)) - R; glow += vec3(.5, 1., .45) * 1.5e-7 * (exp(-pow((low - 90.) / 6., 2.)) + .23 * exp(-max(0., low) / 40.)); } // 地平線上那條淡綠色的氣輝：一直都在，只有夜裡曝光拉高才拍得到
  }
  if (hit) { vec3 n = normalize(o + d * dist); col = ground(n, d, dist, px, through, odR, veil); }
  else {
    col = stars(toEarth * d, px); float ang = length(d - sun), edge = sqrt(max(0., 1. - ang * ang / (SUN_R * SUN_R)));
    col += disc * DISC * (.4 + .6 * edge) * smoothstep(SUN_R + px, SUN_R - px, ang); // 日面：邊緣比中間暗。周圍的光暈是鏡頭造成的，由 film.js 產生
    col += vec3(.122, .118, .108) * smoothstep(SUN_R + px, SUN_R - px, length(d + sun)); // 月亮：當成滿月，放在太陽的正對面，夜裡的雲和太空站靠它才看得到
  }
  gl_FragColor = vec4(max(vec3(0.), col * through + glow * veil), 1e4);
}`;

/** day、night：等距圓柱投影的全球貼圖（北在上、西經 180 度在左），不要設 colorSpace（著色器自己換算）；night 的紅色是燈有多亮（輻射量開根號，1.0＝200 奈瓦）、綠色是不是海、藍色是雲頂比地面高多少（0–12 公里）。near：太空站正下方那一帶的細圖 { day, top, night }（near.js） */
export function createSky({ quality = 1, day, night, near } = {}) {
  for (const t of [day, night]) Object.assign(t, { colorSpace: THREE.NoColorSpace, magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, wrapS: THREE.RepeatWrapping, needsUpdate: true });
  const data = new Uint8Array(64 ** 3); let seed = 7; for (let i = 0; i < data.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; data[i] = seed >>> 24; }
  const noise = new THREE.Data3DTexture(data, 64, 64, 64); Object.assign(noise, { format: THREE.RedFormat, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, wrapR: THREE.RepeatWrapping, unpackAlignment: 1, needsUpdate: true });
  const uniforms = { day: { value: day }, night: { value: night }, nearDay: near.day.map, boxDay: near.day.box, nearTop: near.top.map, boxTop: near.top.box, nearNight: near.night.map, boxNight: near.night.box, noise: { value: noise }, unproject: { value: new THREE.Matrix4() }, camWorld: { value: new THREE.Matrix4() }, sun: { value: new THREE.Vector3(0, 1, 0) }, toEarth: { value: new THREE.Matrix3() }, disc: { value: 1 }, steps: { value: 14 } };
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, depthWrite: false, depthTest: true }));
  mesh.frustumCulled = false; mesh.renderOrder = 1000; // 最後才畫，只畫沒被擋住的地方
  mesh.onBeforeRender = (r, sc, cam) => { uniforms.unproject.value.copy(cam.projectionMatrixInverse); uniforms.camWorld.value.copy(cam.matrixWorld); }; // 哪一台相機在拍就用哪一台的（拍環境光時是六個方向各一台）
  const setQuality = q => { uniforms.steps.value = q > .8 ? 14 : q > .5 ? 11 : 9; };
  setQuality(quality);
  // disc：畫不畫日面。拍環境光的時候關掉（太陽另外用一盞燈），不然那一個極亮的點會讓反光出現雜點
  return { mesh, setQuality, update({ sunDir, lvlhToEarth, disc = 1 }) { uniforms.sun.value.copy(sunDir); uniforms.toEarth.value.copy(lvlhToEarth); uniforms.disc.value = disc; } };
}

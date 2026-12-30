// 軌道：太空站繞著地球走、丟出去的筆自己飛，兩者相減就是「飄了多遠」。
// 座標（太空站）：X 前進、Y 離開地球、Z 右手邊。慣性座標取 t=0 那一刻的地球固定座標。
// ponytail: 地球當成正圓的質點、太空站永遠維持同一高度；要看好幾天的漂移再加地球扁率（J2）與太空站自己的阻力。
import { P } from './params.js';

export const A = P.Re.v + P.alt.v, N = Math.sqrt(P.mu.v / A ** 3), PERIOD = 2 * Math.PI / N;
// 起點：剛飛過台灣、往東南飛（下降段），台灣在後方約一千公里，當地上午十點左右
export const START = { lat: 17.0, lon: 127.0, subSunLon: 150, sunDec: -23.41 };

const D = Math.PI / 180, dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mix = (a, x, b, y) => [a[0] * x + b[0] * y, a[1] * x + b[1] * y, a[2] * x + b[2] * y];
const sph = (lat, lon) => [Math.cos(lat * D) * Math.cos(lon * D), Math.cos(lat * D) * Math.sin(lon * D), Math.sin(lat * D)];

const r0 = sph(START.lat, START.lon), north = [-Math.sin(START.lat * D) * Math.cos(START.lon * D), -Math.sin(START.lat * D) * Math.sin(START.lon * D), Math.cos(START.lat * D)];
const heading = Math.PI - Math.asin(Math.cos(P.inc.v * D) / Math.cos(START.lat * D)); // 從北方順時針；減 π 是取往南飛的那一段
const v0 = mix(north, Math.cos(heading), cross(north, r0), Math.sin(heading)); // north × r0 ＝ 東
const sunI = sph(START.sunDec, START.subSunLon);
const EARTH_ANGLE = Math.asin(P.Re.v / A), SUN_R = 0.267 * D;
export const VIEW = (1 - Math.cos(EARTH_ANGLE)) / 2; // 一直翻滾的東西，平均有多少面向著地球

/** 太空站在 t 秒時的三個軸（慣性座標） */
function axes(t) {
  const c = Math.cos(N * t), s = Math.sin(N * t), y = mix(r0, c, v0, s), x = mix(v0, c, r0, -s);
  return [x, y, cross(x, y)];
}

/** t 秒時的環境：太陽方向（太空站座標）、有沒有被地球擋住、正下方是白天還是晚上、轉到地球座標的矩陣（一欄一個軸） */
export function envAt(t) {
  const [x, y, z] = axes(t), sun = [dot(sunI, x), dot(sunI, y), dot(sunI, z)];
  const c = Math.cos(P.omega.v * t), s = Math.sin(P.omega.v * t), fix = a => [c * a[0] + s * a[1], c * a[1] - s * a[0], a[2]];
  const fromEarthCentre = Math.acos(Math.max(-1, Math.min(1, -sun[1])));
  return { sun, cosZenith: sun[1], sunlit: Math.max(0, Math.min(1, (fromEarthCentre - EARTH_ANGLE) / (2 * SUN_R) + .5)), toEarth: [...fix(x), ...fix(y), ...fix(z)] };
}

/** 在太空站座標 pos 以 vel 放手（vel 是太空站上的人看到的速度） */
export function release(t, pos, vel) {
  const [x, y, z] = axes(t), w = [vel[0] + N * pos[1], vel[1] - N * pos[0], vel[2]]; // 太空站自己也在轉，要加回來
  const put = p => [0, 1, 2].map(i => x[i] * p[0] + y[i] * p[1] + z[i] * p[2]);
  const a = put([pos[0], pos[1] + A, pos[2]]), b = put([w[0] + N * A, w[1], w[2]]);
  return { t, r: a, v: b };
}

const area = Math.PI * P.penR.v * (P.penL.v + P.penR.v) / 2; // 一直翻滾時的平均迎風面積＝表面積 ÷ 4
const dragK = .5 * P.Cd.v * area / P.penM.v;
function acc(r, v, drag) {
  const d = Math.hypot(...r), g = -P.mu.v / d ** 3, a = [g * r[0], g * r[1], g * r[2]];
  if (drag) { // 空氣跟著地球轉
    const u = [v[0] + P.omega.v * r[1], v[1] - P.omega.v * r[0], v[2]], k = -dragK * P.rho.v * Math.exp((A - d) / P.scaleH.v) * Math.hypot(...u);
    for (let i = 0; i < 3; i++) a[i] += k * u[i];
  }
  return a;
}
/** 往前算 seconds 秒（四階 Runge–Kutta，一步最多 10 秒） */
export function advance(s, seconds, drag = true) {
  const n = Math.max(1, Math.ceil(seconds / 10)), h = seconds / n;
  for (let i = 0; i < n; i++) {
    const { r, v } = s, a1 = acc(r, v, drag), v2 = mix(v, 1, a1, h / 2), a2 = acc(mix(r, 1, v, h / 2), v2, drag), v3 = mix(v, 1, a2, h / 2), a3 = acc(mix(r, 1, v2, h / 2), v3, drag), v4 = mix(v, 1, a3, h), a4 = acc(mix(r, 1, v3, h), v4, drag);
    s.r = r.map((q, k) => q + h / 6 * (v[k] + 2 * v2[k] + 2 * v3[k] + v4[k])); s.v = v.map((q, k) => q + h / 6 * (a1[k] + 2 * a2[k] + 2 * a3[k] + a4[k]));
  }
  s.t += seconds; return s;
}
/** 相對太空站：pos 是太空站座標；ahead 沿著軌道在前（＋）或在後（−）幾公尺、up 高幾公尺、side 偏右幾公尺、dist 直線距離 */
export function relative(s) {
  const [x, y, z] = axes(s.t), px = dot(s.r, x), py = dot(s.r, y), pz = dot(s.r, z);
  // 高度差用 (px²+(py−A)(py+A))/(…) 算，避免兩個大數相減掉精度
  const flat = Math.hypot(px, py), up = (px * px + (py - A) * (py + A)) / (flat + A);
  return { pos: [px, py - A, pz], ahead: A * Math.atan2(px, py), up, side: pz, dist: Math.hypot(px, py - A, pz) };
}

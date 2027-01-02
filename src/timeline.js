// 一份結果的時間軸。第 0 天不一定是進軌道那一刻：有上行時，第 0 天是交到發射場那一刻，在軌從
// uplink.orbitStartDays 開始；有回程時，最後一點是交到手上那一刻，比 plan.days 晚幾天。
// firstDay（每分鐘一筆的細資料）永遠是「在軌第一天」，從在軌那一刻算起，數值接著上行往下算。
// 粗格子 r.t 不等距（上行、回程那幾段比較密），所以一律用二分找格子、照兩點的實際距離內插。
// 純計算：吃 plan.js 算出來的 result，不碰畫面、不連網。main.js 的圖、讀數、取樣表都用這裡的換算。

export const DAY = 86400;

/** 在軌那一刻是整份的第幾天（沒有上行就是 0） */
export const orbitStart = r => r?.uplink?.orbitStartDays ?? 0;
/** 整份的最後一天（有上行或回程時比 plan.days 多） */
export const endDay = r => (r?.t?.length ? r.t[r.t.length - 1] : r.plan.days); // 最後一點是第幾天。只有 plan 沒有時間軸的結果（測試用的假結果、CLI 的摘要）就是 plan.days

/** xs[a] ≤ x < xs[a+1] 的那個 a（xs 遞增，可以不等距）；超出兩端取頭尾那一格 */
function seg(xs, x) {
  let a = 0, b = xs.length - 1; if (x <= xs[0]) return 0; if (x >= xs[b]) return b - 1;
  while (b - a > 1) { const m = (a + b) >> 1; if (xs[m] <= x) a = m; else b = m; }
  return a;
}

/** 直線內插，格子可以不等距。超出兩端取頭尾；兩端任一個是 null 就回 null */
export function at(xs, ys, x) {
  const n = xs.length - 1; if (x <= xs[0]) return ys[0]; if (x >= xs[n]) return ys[n];
  const a = seg(xs, x), p = ys[a], q = ys[a + 1];
  return p === null || q === null ? null : p + (q - p) * (x - xs[a]) / (xs[a + 1] - xs[a]);
}

/** 離 x 最近的那一格是第幾格 */
export function nearest(xs, x) {
  const n = xs.length - 1; if (x <= xs[0]) return 0; if (x >= xs[n]) return n;
  const a = seg(xs, x); return x - xs[a] <= xs[a + 1] - x ? a : a + 1;
}

const fineMemo = new WeakMap();
/**
 * 整段的序列：在軌第一天換成每分鐘一筆的細資料，其餘用粗格子。頭幾個小時就出事的設計，只用粗格子會把那一段畫成一條斜線。
 * 回傳 { t（天，從第 0 天算）, left（剩餘含量 %）, rad, heat（輻射、溫度兩軸用掉的允許量） }
 */
export function fineSeries(r) {
  let f = fineMemo.get(r); if (f) return f;
  const d = r.firstDay, o = orbitStart(r), eps = 1e-9;
  const i = r.t.findIndex(x => x >= o - eps), pre = i < 0 ? r.t.length : i; // 在軌之前（上行）那幾點
  const j = r.t.findIndex(x => x > o + 1 + eps), post = j < 0 ? r.t.length : j; // 在軌第一天之後那幾點
  const join = (fine, coarse) => [...coarse.slice(0, pre), ...fine, ...coarse.slice(post)];
  f = { t: join(d.tS.map(s => o + s / DAY), r.t), left: join(d.remainingPct, r.remainingPct), rad: join(d.used.radiation, r.axes.radiation.used), heat: join(d.used.temperature, r.axes.temperature.used) };
  fineMemo.set(r, f); return f;
}

/** 在軌第一天的第幾分鐘（s 是從第 0 天算的秒數）；不在在軌第一天就回 -1 */
function minuteOf(r, s) {
  const o = orbitStart(r) * DAY, d = r.firstDay;
  return s >= o && s - o <= DAY ? Math.min(d.tS.length - 1, Math.round((s - o) / 60)) : -1;
}

/** 第 s 秒的溫度（平均）：在軌第一天用每分鐘一筆，其餘照粗格子內插 */
export function tempAt(r, s) {
  const k = minuteOf(r, s);
  return k >= 0 ? r.firstDay.tempC[k] : at(r.t, r.tempC.mean, s / DAY);
}

/** 第 s 秒樣品結冰了幾成（畫面上的霜）：只有放在艙外會結冰。在軌第一天照每分鐘的細資料，其餘看那一格的平均與最低溫 */
export function frostAt(r, s, freezeC) {
  if (r.plan.where !== 'outside') return 0;
  const k = minuteOf(r, s);
  if (k >= 0) { const v = r.firstDay.frozen[k]; return v > 0 ? Math.max(.4, v) : 0; }
  const i = Math.min(r.t.length - 1, seg(r.t, s / DAY) + 1);
  return r.tempC.mean[i] < freezeC ? 1 : r.tempC.min[i] < freezeC ? .5 : 0;
}

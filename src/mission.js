// 這一趟切成看得懂的段：地面等待、臨射前裝載、發射到對接、搬進艙內、在太空站上、回程飛行、落地到交付。
// 每一段算掉了多少含量，掉最多的那一段就是這一趟的瓶頸——要給商業團隊看的就是這一句。
// 純計算：吃 plan.js 算出來的 result，不碰畫面、不連網。

const bi = (zh, en) => ({ zh, en });

// 上行四段與回程兩段：[這一段的代號, 結束在 result 裡的欄位, 名字]
const UP = [
  ['ground', 'lateLoadDays', bi('交到發射場後的地面等待', 'Waiting at the launch site')],
  ['pad', 'launchDays', bi('臨射前裝載到發射', 'Late load to launch')],
  ['ascent', 'dockDays', bi('發射到對接', 'Launch to docking')],
  ['stow', 'stowDays', bi('對接後搬進艙內', 'Docking to stowed in the cabin')],
];
const BACK = [
  ['flight', 'landingDays', bi('脫離到落海', 'Undocking to splashdown')],
  ['ground', 'deliveryDays', bi('落海到交付', 'Splashdown to hand-over')],
];
const ORBIT = Object.freeze(bi('在太空站上', 'On the station'));
/** 每一段的名字（畫面的任務表在結果算出來之前就要列出每一段）：{ up: { ground, pad, ascent, stow }, orbit, back: { flight, ground } } */
export const LEG_NAMES = Object.freeze({ up: Object.freeze(Object.fromEntries(UP.map(([k, , n]) => [k, n]))), orbit: ORBIT, back: Object.freeze(Object.fromEntries(BACK.map(([k, , n]) => [k, n]))) });

/** 第 d 天的剩餘含量（兩點之間當直線）。超出兩端就取頭尾那一點 */
export function remainingAt(result, d) {
  const t = result.t, y = result.remainingPct;
  if (!Array.isArray(t) || !t.length) return null;
  if (d <= t[0]) return y[0];
  if (d >= t.at(-1)) return y.at(-1);
  let lo = 0, hi = t.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] <= d) lo = mid; else hi = mid; } // 幾萬點：二分找，不要一個個走
  const a = t[lo], b = t[hi];
  return b > a ? y[lo] + (y[hi] - y[lo]) * (d - a) / (b - a) : y[lo];
}

/**
 * 一趟的分段：[{ id, kind, name, fromDays, toDays, days, tempC, lostPct }]。
 * 沒有上行也沒有回程時只有「在太空站上」一段。長度 0 的段（時數填 0）會被拿掉。
 */
export function missionLegs(result) {
  const U = result.uplink, R = result.returnTrip, out = [];
  let from = 0;
  if (U) for (const [leg, mark, name] of UP) { const to = U[mark]; out.push({ id: `up-${leg}`, kind: 'up', name, fromDays: from, toDays: to, tempC: U[leg]?.value ?? null }); from = to; }
  const orbitEnd = R ? R.startDays : result.t.at(-1);
  out.push({ id: 'orbit', kind: 'orbit', name: ORBIT, fromDays: from, toDays: orbitEnd, tempC: result.environment?.tempC?.value ?? null });
  if (R) { let f = R.startDays; for (const [leg, mark, name] of BACK) { const to = R[mark]; out.push({ id: `back-${leg}`, kind: 'back', name, fromDays: f, toDays: to, tempC: R[leg]?.value ?? null }); f = to; } }
  return out
    .map(s => ({ ...s, days: s.toDays - s.fromDays, lostPct: (remainingAt(result, s.fromDays) ?? 0) - (remainingAt(result, s.toDays) ?? 0) }))
    .filter(s => s.days > 1e-9);
}

/** 掉最多的那一段。只有一段（沒有上行也沒有回程）時回 null：沒有什麼好比的 */
export function worstLeg(result) {
  const legs = missionLegs(result);
  if (legs.length < 2) return null;
  const worst = legs.reduce((a, b) => (b.lostPct > a.lostPct ? b : a));
  const total = legs.reduce((s, x) => s + x.lostPct, 0);
  return { ...worst, sharePct: total > 0 ? worst.lostPct / total * 100 : null };
}

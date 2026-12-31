// 把自己量到的溫度紀錄帶進來：一張溫度紀錄表（CSV）→ plan.tempProfile 吃得下的升降溫程序。
// 地面測試、運送途中的溫度紀錄器通常是幾千筆，程序最多 64 點：用道格拉斯—普克簡化，
// 留住形狀（峰、谷、轉折），丟掉直線上多餘的點，並且把簡化後跟原始紀錄差最多幾度報出來。
// 純解析與純計算：不碰畫面、不連網。

import { splitCsvLine } from './intake.js';
import { utcMs } from './env.js'; // 不自己叫 Date.parse：「2026-12-01 08:00」Chrome 看得懂、Safari 看不懂，整頁會開不起來

const MAX_POINTS = 64; // plan.js 的 PROFILE_MAX：改那邊要一起改
const C_RANGE = [-200, 100]; // plan.js 的 PROFILE_C
const MIN_GAP_DAYS = 1 / 1440; // 兩點至少隔一分鐘
const MAX_DAYS = 1095;

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const norm = s => String(s ?? '').replace(/\u3000/g, ' ').trim().toLowerCase();
const fail = issues => { const e = new Error(issues.map(x => x.zh).join('；')); e.issues = issues; throw e; };

const TIME_COLS = { // 標頭 → 這一欄的時間是什麼單位
  iso: ['時間', '日期', '日期時間', 'time', 'timestamp', 'datetime', 'date', '量測時間'],
  days: ['天', '第幾天', 'day', 'days', 'd', 'elapsed days'],
  hours: ['小時', '時', 'hour', 'hours', 'h', 'elapsed hours'],
  minutes: ['分', '分鐘', 'min', 'mins', 'minute', 'minutes'],
  seconds: ['秒', 'sec', 'secs', 'second', 'seconds', 's'],
};
const TEMP_COLS = ['溫度', '攝氏', 'temp', 'temperature', 'c', '°c', 'degc', 'deg c', 'celsius'];
const TEMP_F_COLS = ['華氏', 'f', '°f', 'degf', 'deg f', 'fahrenheit'];
const PER_DAY = { days: 1, hours: 24, minutes: 1440, seconds: 86400 };

const findCol = (cells, words) => cells.findIndex(c => words.some(w => norm(w) === norm(c).replace(/[()（）\[\]]/g, '').trim()));

/** 一個時間格 → 毫秒。收 YYYY-MM-DD，後面可以接 T 或空白加時刻，可以有時區；看不懂的回 null */
const timeMs = cell => { const t = utcMs(String(cell ?? '').trim()); return Number.isFinite(t) ? t : null; };

/** 點到線段的垂直距離（天與度混在一起：先各自照全幅正規化，才不會被單位大小左右） */
function perp(p, a, b, sx, sy) {
  const x = p.day / sx, y = p.c / sy, x1 = a.day / sx, y1 = a.c / sy, x2 = b.day / sx, y2 = b.c / sy;
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(x - x1, y - y1);
  return Math.abs(dy * x - dx * y + x2 * y1 - y2 * x1) / len;
}

/** 道格拉斯—普克：留下形狀，丟掉直線上的點 */
function rdp(pts, eps, sx, sy) {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts.at(-1);
  let far = 0, worst = -1;
  for (let i = 1; i < pts.length - 1; i++) { const d = perp(pts[i], a, b, sx, sy); if (d > worst) { worst = d; far = i; } }
  if (worst <= eps) return [a, b];
  return [...rdp(pts.slice(0, far + 1), eps, sx, sy).slice(0, -1), ...rdp(pts.slice(far), eps, sx, sy)];
}

/** 簡化到 MAX_POINTS 以內：二分找剛好夠用的容差，點數越多越像原來那條線 */
function simplify(pts, max = MAX_POINTS) {
  if (pts.length <= max) return pts;
  const sx = Math.max(1e-9, pts.at(-1).day - pts[0].day);
  const sy = Math.max(1e-9, Math.max(...pts.map(p => p.c)) - Math.min(...pts.map(p => p.c)));
  let lo = 0, hi = 1, best = null;
  for (let i = 0; i < 40; i++) { // 40 次二分：容差從 0 到整幅，夠細了
    const mid = (lo + hi) / 2, out = rdp(pts, mid, sx, sy);
    if (out.length <= max) { best = out; hi = mid; } else lo = mid;
  }
  return best ?? [pts[0], pts.at(-1)];
}

/** 簡化後的線跟原始紀錄最多差幾度（在原始的每一個時間點上比） */
export function profileError(raw, prof) {
  let worst = 0;
  for (const p of raw) {
    let k = 0; while (k < prof.length - 1 && prof[k + 1].day <= p.day) k++;
    const a = prof[k], b = prof[k + 1];
    const c = b && b.day > a.day ? a.c + (b.c - a.c) * (p.day - a.day) / (b.day - a.day) : a.c;
    worst = Math.max(worst, Math.abs(c - p.c));
  }
  return worst;
}

/**
 * 一張溫度紀錄表 → { points, raw, n, days, minC, maxC, maxErrorC, unit }。
 * points 就是 plan.tempProfile：第一點 day 0、最多 64 點。
 * 時間欄認 ISO 時間或「天／小時／分／秒」，溫度欄認攝氏或華氏。
 */
export function parseTempLog(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.trim()).filter(l => l !== '' && !l.startsWith('#'));
  if (!lines.length) fail([bi('檔案是空的', 'the file is empty')]);
  const head = splitCsvLine(lines[0]);
  let unit = null, ti = -1;
  for (const [k, words] of Object.entries(TIME_COLS)) { const i = findCol(head, words); if (i >= 0) { unit = k; ti = i; break; } }
  let ci = findCol(head, TEMP_COLS), degF = false;
  if (ci < 0) { ci = findCol(head, TEMP_F_COLS); degF = ci >= 0; }
  if (ti < 0 || ci < 0) {
    fail([bi(`第一行要是欄位標頭，要有一個時間欄（時間、天、小時、分、秒）與一個溫度欄，收到：${head.join('、') || '（空的）'}`,
      `the first row must be a header with a time column (time, days, hours, minutes, seconds) and a temperature column, received: ${head.join(', ') || '(empty)'}`)]);
  }
  const raw = [], bad = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const tc = cells[ti], cc = cells[ci];
    if (!String(tc ?? '').trim() && !String(cc ?? '').trim()) continue;
    const t = unit === 'iso' ? timeMs(tc) : Number(String(tc ?? '').replace(/,/g, ''));
    const c0 = Number(String(cc ?? '').replace(/,/g, ''));
    if (!isNum(t) || !isNum(c0)) { bad.push(line.slice(0, 40)); continue; }
    raw.push({ t, c: degF ? (c0 - 32) * 5 / 9 : c0 });
  }
  if (raw.length < 2) fail([bi(`至少要兩筆讀得懂的紀錄，只讀到 ${raw.length} 筆${bad.length ? `（跳過 ${bad.length} 列）` : ''}`,
    `at least two readable rows are needed, only ${raw.length} found${bad.length ? ` (${bad.length} rows skipped)` : ''}`)]);
  raw.sort((a, b) => a.t - b.t);
  const t0 = raw[0].t, div = unit === 'iso' ? 86400000 : PER_DAY[unit];
  const pts = [];
  for (const r of raw) {
    const day = (r.t - t0) / div;
    if (!(day >= 0 && day <= MAX_DAYS)) continue;
    if (pts.length && day - pts.at(-1).day < MIN_GAP_DAYS - 1e-9) continue; // 一分鐘內的重複讀值只留第一筆（容差 1e-9 天：剛好每分鐘取樣的紀錄器不要被浮點誤差丟掉一半）
    pts.push({ day, c: r.c });
  }
  if (pts.length < 2) fail([bi(`紀錄的時間跨度要大於一分鐘、小於 ${MAX_DAYS} 天`, `the log must span more than one minute and less than ${MAX_DAYS} days`)]);
  const outside = pts.filter(p => p.c < C_RANGE[0] || p.c > C_RANGE[1]);
  if (outside.length) fail([bi(`溫度要在 ${C_RANGE[0]} 到 ${C_RANGE[1]} °C 之間，有 ${outside.length} 筆不在（第一筆是 ${outside[0].c}）`,
    `temperatures must be between ${C_RANGE[0]} and ${C_RANGE[1]} °C; ${outside.length} rows are not (first is ${outside[0].c})`)]);
  const points = simplify(pts).map(p => ({ day: p.day, c: p.c }));
  points[0] = { day: 0, c: points[0].c }; // 第一點一定從 0 開始
  for (let i = 1; i < points.length; i++) { // 下游（plan.js）要求兩點至少隔一分鐘：差一點點就把後面那一點往後推，推的量頂多一分鐘
    const least = points[i - 1].day + MIN_GAP_DAYS;
    if (points[i].day < least) points[i] = { day: least, c: points[i].c };
  }
  return {
    points, raw: pts, unit, degF,
    n: pts.length, skipped: bad.length,
    days: pts.at(-1).day,
    minC: Math.min(...pts.map(p => p.c)), maxC: Math.max(...pts.map(p => p.c)),
    maxErrorC: profileError(pts, points),
  };
}

/** 紀錄裡有多少時間落在保存範圍外（仿單寫的上下限），以及最遠偏離幾度。兩點之間當直線，跨過界線的那一刻用內插找 */
export function outsideRange(pts, { lowC = null, highC = null } = {}) {
  const frac = (ca, cb, lim, above) => { // 這一段有多少比例在界線外
    const oa = above ? ca > lim : ca < lim, ob = above ? cb > lim : cb < lim;
    if (oa && ob) return 1;
    if (!oa && !ob) return 0;
    const out = oa ? ca : cb; // 在界線外的那一端
    return Math.abs(out - lim) / (Math.abs(ca - cb) || 1);
  };
  const over = c => Math.max(0, isNum(highC) ? c - highC : 0, isNum(lowC) ? lowC - c : 0);
  let hours = 0, worst = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], dt = (b.day - a.day) * 24;
    let f = 0;
    if (isNum(highC)) f += frac(a.c, b.c, highC, true);
    if (isNum(lowC)) f += frac(a.c, b.c, lowC, false);
    hours += dt * Math.min(1, f);
    worst = Math.max(worst, over(a.c), over(b.c));
  }
  const span = (pts.at(-1).day - pts[0].day) * 24;
  return { hours, worstC: worst, pct: span > 0 ? hours / span * 100 : 0 };
}

export const TLOG_LIMITS = Object.freeze({ maxPoints: MAX_POINTS, cRange: Object.freeze([...C_RANGE]), maxDays: MAX_DAYS });

/** 空白範本：照這個填自己的溫度紀錄 */
export const TLOG_TEMPLATE = ['時間,溫度', '2026-12-01 08:00,5.2', '2026-12-01 09:00,5.4', '2026-12-01 10:00,7.1'].join('\n');

// 測試計畫模組：一份設計（放哪裡、外表材質、隔熱、放多久，艙內與冷藏可以給升降溫程序，最後可以接一段回程）→ 每一軸隨時間用掉多少。純計算，不碰畫面；資料由呼叫端傳進來。
// 做法：第一天（最長十天）照實一步一步算溫度。之後每隔幾天取一天（日照變得快的那幾天、最高最低點、整圈日照開始與結束的那一刻再多取），算出「那一圈的日照一直照下去」會穩定在幾度；
// 兩個取樣日之間內插，再補上「溫度慢半拍」（一階延遲，慢多久是拿同一個熱模型量的，結冰與融化另外量）。跟整段都照實算的對照：見 test/plan.test.mjs 與 介面約定.md。
import { kAt, startRun } from './assay.js';
import { orbitAt, sample, sunAt, lighting, utcMs, checkCited } from './env.js';
import { createVialThermal, createPenThermal, absorbedFlux, VIAL, SIGMA, K0, PHASE } from './thermal.js';
import { P } from './params.js';

const DAY = 86400, N = 240, AXES = ['radiation', 'temperature', 'freezing', 'vacuum', 'microgravity', 'light']; // N：分幾段，點數是 N＋1
const FINE_S = 20, STEP_S = 60, FINE_DAYS = 10; // 第一天一步 20 秒，之後 60 秒；最多照實算 10 天
/** 隔熱不到 THIN_MM 毫米：藥水碰到冰點時改成照實一圈一圈走（walk）。冰量跟上日照之後才跳圈：一次最多跳 SKIP_LAPS 圈，而且「跳的圈數 × 每圈淨流進來的熱」不超過 SKIP_J 焦耳（全部結冰熱 667 焦耳的 0.45%）。
 *  量過：3 焦耳、12 圈時整段最低溫差 0.2 度以內、單獨一格 4 度以內；放寬到 10 焦耳、16 圈只快一成，單獨一格差到 4 度以上。
 *  ponytail: 5 毫米以上碰到冰點仍用整塊的簡化算法（單獨一格最多差 8 度，整段 0.5 度以內）。把 THIN_MM 調大可以更準，三年的計算會從 4 秒變 10 秒 */
const THIN_MM = 5, SKIP_LAPS = 12, SKIP_J = 3;
const NODE_TOL = 1, SHADE_K = 200, EDGE = [1 / 16, 1 / 8, 1 / 4, 1 / 2], PEAK = .2; // 補取樣日的門檻，見 simulate() 裡「取樣日」那一段。NODE_TOL（K）：超過 400 天用兩倍；SHADE_K：地球影子佔一圈的比例乘上它再跟 NODE_TOL 比；EDGE：整圈日照開始、結束那一刻的前後再補的取樣點（天）；PEAK：最高最低點彎得比這個急（K）就再找是哪一刻
/** 升降溫程序（plan.tempProfile）：最多 PROFILE_MAX 點，溫度在 PROFILE_C 之間（最冷到液態氮附近、最熱到水沸騰），兩點最少隔一分鐘；斜坡一步最多變 RAMP_C 度（反應速率用梯形加總：照胰島素的活化能，25 °C 時差約萬分之一、−20 °C 時約萬分之二）。
 *  回程（plan.returnTrip）：LEGS 兩段（飛行、落地到交付），各分 LEG_N 格記一點；HOURS＝每一段最多幾小時（飛行 10 天、落地到交付 30 天） */
const PROFILE_MAX = 64, PROFILE_C = [-200, 100], RAMP_C = .25, LEGS = ['flight', 'ground'], LEG_N = 24, HOURS = { flightHours: 240, deliveryHours: 720 }, LEG_HOURS = { flight: 'flightHours', ground: 'deliveryHours' };
/** 上行（plan.uplink、data/ride.json）：UP_LEGS 四段——ground＝交到發射場之後的地面等待、pad＝late load 到發射、ascent＝發射到對接、stow＝對接後搬進艙內；
 *  各分 LEG_N 格記一點。UP_HOURS＝每一段最多幾小時（地面兩段 30 天、發射到對接 10 天、搬進艙內 30 天）；UP_AIR＝這一段算不算輻射（在太空船或太空站裡面） */
const UP_LEGS = ['ground', 'pad', 'ascent', 'stow'], UP_HOURS = { groundHours: 720, padHours: 720, ascentHours: 240, stowHours: 720 }, UP_LEG_HOURS = { ground: 'groundHours', pad: 'padHours', ascent: 'ascentHours', stow: 'stowHours' }, UP_AIR = ['ascent', 'stow'];
const GAPS = ['unmeasured', 'notFound']; // 查不到的那幾項是哪一種空：unmeasured＝公開資料確定沒有人量過（要附出處）；notFound＝沒查到，沒把握一律用這個
const EXTRA = ['tempProfile', 'returnTrip', 'uplink']; // 不放進 DEFAULT_PLAN：沒填（或填 null）的時候，plan 與結果跟加這幾格以前一模一樣
const iceOf = C => Math.max(0, Math.min(1, (PHASE.liquid - K0 - C) / (PHASE.liquid - PHASE.solid))); // 固定或照程序變的溫度：結冰多少直接看溫度落在冰點範圍的哪裡
/** 升降溫程序第 d 天的溫度與斜率（°C／天）：分段直線，最後一點之後維持最後一點的溫度 */
const onProfile = (prof, d) => { let k = 0; while (k < prof.length - 1 && prof[k + 1].day <= d) k++; const a = prof[k], b = prof[k + 1], slope = b ? (b.c - a.c) / (b.day - a.day) : 0; return { c: a.c + slope * (d - a.day), slope }; };
const fail = msg => { throw new Error(`plan：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const bi = (zh, en) => ({ zh, en });
const isText = x => typeof x === 'string' && x.trim() !== '';
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };

/** startUnixS 不填就是環境快照的抓取時間 */
export const DEFAULT_PLAN = freeze({ parts: ['solution'], where: 'outside', container: 'vial', finish: 'white', insulationMm: 0, days: 180, startUnixS: null, sealed: true });

const loaded = new WeakSet();
export function loadFinishes(json) {
  need(json && typeof json === 'object', 'finishes 不是物件');
  const f = structuredClone(json), ids = new Set();
  need(Array.isArray(f.sources) && f.sources.length > 0, 'finishes.sources 是空的');
  for (const s of f.sources) { need(isText(s.id) && !ids.has(s.id), `finishes.sources 的代號空白或重複：${s.id}`); ids.add(s.id); need(isText(s.org) && isText(s.title) && /^https?:\/\//.test(s.url) && isText(s.license) && isText(s.quote) && isText(s.quoteLocation), `finishes.sources 的 ${s.id} 缺機構、標題、網址、授權、原文或位置`); }
  const num = (v, path, max) => {
    need(Number.isFinite(v?.value) && v.value > 0 && v.value <= max, `${path} 要是大於 0、不超過 ${max} 的數字，收到 ${v?.value}`);
    need(typeof v.unit === 'string' && ['measured', 'derived', 'assumed'].includes(v.kind) && isText(v.note?.zh) && isText(v.note?.en), `${path} 缺單位、種類或說明`);
    need(Array.isArray(v.sourceIds) && v.sourceIds.length > 0 && v.sourceIds.every(i => ids.has(i)), `${path} 沒有出處或對不到 sources`);
  };
  const named = (x, path) => need(isText(x?.name?.zh) && isText(x.name.en), `${path} 缺中文或英文名稱`);
  need(f.finishes && Object.keys(f.finishes).length > 0, 'finishes.finishes 是空的');
  for (const [id, x] of Object.entries(f.finishes)) { named(x, id); num(x.alpha, `${id}.alpha`, 1); num(x.eps, `${id}.eps`, 1); }
  named(f.insulation, 'insulation'); num(f.insulation.k, 'insulation.k', 500); num(f.insulation.rho, 'insulation.rho', 25000); num(f.insulation.cp, 'insulation.cp', 5000);
  loaded.add(freeze(f));
  return f;
}

/** 回程（data/trip.json）：每一種回程每一段的溫度（value 是算的那個、range 是出處寫的範圍）、飛行與落地到交付的預設時數。格式照 env.js 的 loadEnv（checkCited） */
const trips = new WeakSet();
export function loadTrip(json) {
  need(json && typeof json === 'object', 'trip 不是物件');
  const r = structuredClone(json), ok = (x, msg) => need(x, `trip 的 ${msg}`), hours = (v, path, max) => ok(v?.unit === 'h' && Number.isFinite(v.value) && v.value >= 1 && v.value <= max, `${path} 要是 1 到 ${max} 小時，收到 ${v?.value}`);
  checkCited(r, ok);
  for (const [k, max] of Object.entries(HOURS)) hours(r[k], k, max);
  for (const [k, v] of Object.entries(r.deliveryExamples ?? {})) hours(v, `deliveryExamples.${k}`, HOURS.deliveryHours);
  ok(r.modes && typeof r.modes === 'object' && Object.keys(r.modes).length > 0, 'modes 是空的');
  for (const [id, m] of Object.entries(r.modes)) {
    ok(isText(m?.name?.zh) && isText(m.name.en), `modes.${id} 缺中文或英文名稱`);
    for (const leg of LEGS) { const v = m[leg], [lo, hi] = Array.isArray(v?.range) && v.range.length === 2 ? v.range : []; ok(v?.unit === '°C' && [lo, v.value, hi].every(Number.isFinite) && PROFILE_C[0] <= lo && lo <= v.value && v.value <= hi && hi <= PROFILE_C[1], `modes.${id}.${leg} 要是 ${PROFILE_C[0]} 到 ${PROFILE_C[1]} °C、落在 range 裡的溫度`); }
  }
  trips.add(freeze(r));
  return r;
}

/** 上行（data/ride.json）：每一種運法每一段的溫度（value 是算的那個、range 是出處寫的範圍）、四段的預設時數，加上沒查到的那幾項（gaps）。格式照 loadTrip（checkCited） */
const rides = new WeakSet();
export function loadRide(json) {
  need(json && typeof json === 'object', 'ride 不是物件');
  const r = structuredClone(json), ok = (x, msg) => need(x, `ride 的 ${msg}`);
  const span = v => { const [lo, hi] = Array.isArray(v?.range) && v.range.length === 2 ? v.range : []; return v?.range === undefined ? true : [lo, hi].every(Number.isFinite) && lo <= v.value && v.value <= hi; }; // 有寫 range 的話，算的那個數字要落在裡面
  const hours = (v, path, max) => ok(v?.unit === 'h' && Number.isFinite(v.value) && v.value >= 1 && v.value <= max && span(v), `${path} 要是 1 到 ${max} 小時、落在 range 裡，收到 ${v?.value}`);
  checkCited(r, ok);
  const ids = new Set(r.sources.map(s => s.id));
  for (const [k, max] of Object.entries(UP_HOURS)) hours(r[k], k, max);
  for (const [k, v] of Object.entries(r.ascentExamples ?? {})) hours(v, `ascentExamples.${k}`, UP_HOURS.ascentHours);
  ok(r.modes && typeof r.modes === 'object' && Object.keys(r.modes).length > 0, 'modes 是空的');
  for (const [id, m] of Object.entries(r.modes)) {
    ok(isText(m?.name?.zh) && isText(m.name.en), `modes.${id} 缺中文或英文名稱`);
    for (const leg of UP_LEGS) { const v = m[leg], [lo, hi] = Array.isArray(v?.range) && v.range.length === 2 ? v.range : []; ok(v?.unit === '°C' && [lo, v.value, hi].every(Number.isFinite) && PROFILE_C[0] <= lo && lo <= v.value && v.value <= hi && hi <= PROFILE_C[1], `modes.${id}.${leg} 要是 ${PROFILE_C[0]} 到 ${PROFILE_C[1]} °C、落在 range 裡的溫度`); }
  }
  // 沒查到的那幾項不准只留空：每一項要寫是哪一格（field）、哪一種空（gapKind）與中英文理由；標 unmeasured（確認沒人量過）要附證據的出處
  ok(Array.isArray(r.gaps) && r.gaps.length > 0, 'gaps 是空的');
  for (const g of r.gaps) {
    ok(isText(g?.field) && GAPS.includes(g.gapKind) && isText(g.why?.zh) && isText(g.why.en), `gaps 的 ${g?.field} 要寫 field、gapKind（${GAPS.join(' 或 ')}）與中英文 why，收到 gapKind ${g?.gapKind}`);
    ok(Array.isArray(g.sourceIds) && g.sourceIds.every(i => ids.has(i)), `gaps 的 ${g.field} 的 sourceIds 對不到 sources`);
    ok(g.gapKind !== 'unmeasured' || g.sourceIds.length > 0, `gaps 的 ${g.field} 標 unmeasured（確認沒人量過）要附證據的出處`);
  }
  rides.add(freeze(r));
  return r;
}

function profileOf(list, where) {
  need(where !== 'outside', 'tempProfile 只用在艙內或冷藏：艙外的溫度由熱模型算');
  need(Array.isArray(list) && list.length >= 1 && list.length <= PROFILE_MAX, `tempProfile 要是 1 到 ${PROFILE_MAX} 個 { day, c } 的點，收到 ${Array.isArray(list) ? `${list.length} 個` : list}`);
  list.forEach((x, i) => need(x && typeof x === 'object' && Object.keys(x).every(k => k === 'day' || k === 'c') && Number.isFinite(x.day) && Number.isFinite(x.c) && x.c >= PROFILE_C[0] && x.c <= PROFILE_C[1] && (i === 0 ? x.day === 0 : x.day >= list[i - 1].day + 1 / 1440 && x.day <= 1095),
    `tempProfile 第 ${i + 1} 點不對：要是 { day, c }，第一點 day 是 0，之後每一點至少晚一分鐘、最多到第 1095 天，c 在 ${PROFILE_C[0]} 到 ${PROFILE_C[1]} °C；收到 day ${x?.day}、c ${x?.c}`));
  return list.map(({ day, c }) => ({ day, c }));
}
function tripOf(r, trip) {
  need(trips.has(trip), 'trip 要是 loadTrip() 的回傳值（有 returnTrip 才要）');
  need(r && typeof r === 'object' && !Array.isArray(r), 'returnTrip 要是 { mode, flightHours, deliveryHours }');
  for (const k of Object.keys(r)) need(k === 'mode' || Object.hasOwn(HOURS, k), `returnTrip 沒有 ${k} 這一格`);
  need(Object.hasOwn(trip.modes, r.mode), `returnTrip.mode 要是 ${Object.keys(trip.modes).join('、')}，收到 ${r.mode}`);
  const hours = k => { const v = r[k] ?? trip[k].value; need(Number.isFinite(v) && v >= 1 && v <= HOURS[k], `returnTrip.${k} 要是 1 到 ${HOURS[k]} 小時，收到 ${v}`); return v; }; // 沒填就用 trip.json 的預設
  return { mode: r.mode, flightHours: hours('flightHours'), deliveryHours: hours('deliveryHours') };
}
function uplinkOf(r, ride) {
  need(rides.has(ride), 'uplink 要是 loadRide() 的回傳值（有 uplink 才要）');
  need(r && typeof r === 'object' && !Array.isArray(r), `uplink 要是 { mode, ${Object.keys(UP_HOURS).join(', ')} }`);
  for (const k of Object.keys(r)) need(k === 'mode' || Object.hasOwn(UP_HOURS, k), `uplink 沒有 ${k} 這一格`);
  need(Object.hasOwn(ride.modes, r.mode), `uplink.mode 要是 ${Object.keys(ride.modes).join('、')}，收到 ${r.mode}`);
  const hours = k => { const v = r[k] ?? ride[k].value; need(Number.isFinite(v) && v >= 1 && v <= UP_HOURS[k], `uplink.${k} 要是 1 到 ${UP_HOURS[k]} 小時，收到 ${v}`); return v; }; // 沒填就用 ride.json 的預設
  return { mode: r.mode, ...Object.fromEntries(Object.keys(UP_HOURS).map(k => [k, hours(k)])) };
}

export function normalizePlan(plan, { product, env, finishes, trip, ride } = {}) {
  need(plan && typeof plan === 'object' && !Array.isArray(plan), 'plan 要是物件');
  need(loaded.has(finishes), 'finishes 要是 loadFinishes() 的回傳值');
  for (const k of Object.keys(plan)) need(Object.hasOwn(DEFAULT_PLAN, k) || EXTRA.includes(k), `plan 沒有 ${k} 這一格`);
  const p = { ...DEFAULT_PLAN, ...Object.fromEntries(Object.entries(plan).filter(([k, v]) => v !== undefined && !(v === null && EXTRA.includes(k)))) };
  need(Array.isArray(product?.parts), 'product 要是 loadProduct() 的回傳值'); need(isText(env?.fetchedAt) && env.outside?.solarWm2?.value > 0, 'env 要是 loadEnv() 的回傳值，而且要有 outside.solarWm2');
  p.startUnixS ??= Math.floor(utcMs(env.fetchedAt) / 1000);
  need(Array.isArray(p.parts) && p.parts.length > 0 && p.parts.every(id => product.parts.some(q => q.id === id)), `parts 要是一個以上認得的成分代號，收到 ${JSON.stringify(p.parts)}`);
  const pick = (k, list) => need(list.includes(p[k]), `${k} 要是 ${list.join('、')}，收到 ${p[k]}`);
  pick('where', ['cabin', 'cold', 'outside']); pick('container', ['vial', 'pen']); pick('finish', Object.keys(finishes.finishes)); pick('sealed', [true, false]);
  const range = (k, lo, hi) => need(Number.isFinite(p[k]) && p[k] >= lo && p[k] <= hi, `${k} 要是 ${lo} 到 ${hi} 之間的數字，收到 ${p[k]}`);
  range('insulationMm', 0, 20); range('days', 1, 1095);
  const epoch = utcMs(env.orbit.epoch.value) / 1000; range('startUnixS', Math.floor(epoch - 1096 * DAY), Math.ceil(epoch + 1096 * DAY)); // 離軌道根數太遠，日照的季節就對不上了
  p.parts = [...new Set(p.parts)];
  if (p.tempProfile !== undefined) p.tempProfile = profileOf(p.tempProfile, p.where);
  if (p.returnTrip !== undefined) p.returnTrip = tripOf(p.returnTrip, trip);
  if (p.uplink !== undefined) p.uplink = uplinkOf(p.uplink, ride);
  return freeze(p);
}

// ── 溫度 ──
/** 一段時間裡的溫度統計。mkt：把反應速率 k 平均，再換回溫度 */
function meter(product) {
  const m = product.model, tref = m.refTempC.value + K0, slope = m.gasConstant.value / m.activationEnergy.value;
  let min = Infinity, max = -Infinity, s = 0, k = 0, dt = 0;
  return {
    add(seconds, lo, hi, mean, rate) { min = Math.min(min, lo); max = Math.max(max, hi); s += mean * seconds; k += rate * seconds; dt += seconds; },
    read: () => ({ min, max, mean: s / dt, k: k / dt, mkt: 1 / (1 / tref - slope * Math.log(k / dt / m.kRefPerMonth.value)) - K0 }),
  };
}
const setup = (plan, env, finishes) => {
  const x = finishes.finishes[plan.finish], i = finishes.insulation, eps = x.eps.value, alpha = x.alpha.value, insulated = plan.container === 'vial' && plan.insulationMm > 0;
  const insulation = { k: i.k.value, rho: i.rho.value, cp: i.cp.value };
  // 陽光用量到的太陽輻照度，照日地距離換算；地球反光與紅外線用 params.js 的值
  const flux = (light, t) => absorbedFlux(light, { alpha, eps, solar: env.outside.solarWm2.value / sunAt(t).distAu ** 2 });
  const create = coarse => plan.container === 'pen' ? createPenThermal({ strict: true, ...(coarse ? { nDrug: 2, dz: .004 } : { nDrug: 3, dz: .003 }) }) : createVialThermal({ strict: true, insulationMm: plan.insulationMm, insulation, ...(insulated ? { nR: 2, dz: .004 } : coarse ? { nR: 3, dz: .003 } : {}) }); // 取樣日用粗一點的網格（每圈都結冰融化時最低溫差 0.1 度以內）；有隔熱時裡面的溫度差很小，兩邊都用粗的。ponytail: 注射筆的取樣日用 4 毫米（8 毫米的話黑色最低溫差 1.8 度），黑色放三年要算 7 到 8 秒；介面要放注射筆的時候再加速
  return { eps, flux, create, insulated, walks: insulated && plan.insulationMm < THIN_MM };
};

/** 從某一刻起的一圈：每一步的日照 */
function pieces(env, a, A, b, B) {
  const mix = (X, Y, sunlit) => ({ sunlit, cosZenith: (X.cosZenith + Y.cosZenith) / 2 });
  if (A.sunlit === B.sunlit) return [[b, mix(A, B, A.sunlit)]];
  const half = (A.sunlit + B.sunlit) / 2, up = B.sunlit > A.sunlit; let lo = a, hi = b;
  for (let k = 0; k < 6; k++) { const m = (lo + hi) / 2; if ((lighting(env, m).sunlit > half) === up) hi = m; else lo = m; }
  const c = (lo + hi) / 2, C = lighting(env, c);
  return [[c, mix(A, C, A.sunlit)], [b, mix(C, B, B.sunlit)]];
}
/** 從 t0 起的一圈：每一段多長、日照多少 */
function orbitLight(env, t0, step = STEP_S) {
  const period = DAY / env.orbit.meanMotion.value, n = Math.ceil(period / step), steps = []; let a = t0, A = lighting(env, t0), lit = 0;
  for (let i = 1; i <= n; i++) { const b = t0 + period * i / n, B = lighting(env, b); for (const [to, light] of pieces(env, a, A, b, B)) { steps.push({ t: (a + to) / 2, dt: to - a, ...light }); lit += light.sunlit * (to - a); a = to; } A = B; }
  return { period, steps, shade: 1 - lit / period };
}
/** 照 light 的日照走一圈，回傳這一圈的統計 */
function lap(product, model, light) {
  const fe = model.fe, m = meter(product); let q = 0, ice = 0, least = 1;
  for (const x of light.steps) { q += fe.step(x.dt, { flux: x.flux ??= model.flux(x, x.t), eps: model.eps }); const T = fe.drug() - K0, f = fe.ice(); ice = Math.max(ice, f); least = Math.min(least, f); m.add(x.dt, fe.drugMin() - K0, fe.drugMax() - K0, T, kAt(product, T)); }
  return { ...m.read(), q, frozen: ice > 0, solid: least >= 1 }; // frozen：這一圈有結冰；solid：整圈都是冰
}
/** 同一圈的日照一直重複下去，最後每一圈都一樣時的溫度 */
function steadyOrbit(product, model, light) {
  const fresh = !model.fe, fe = model.fe ??= model.create(true), mean = light.steps.reduce((s, x) => s + (x.flux ??= model.flux(x, x.t)) * x.dt, 0) / light.period;
  if (fresh) fe.T.fill((mean / (model.eps * SIGMA)) ** .25); // 第一次從平均熱量的平衡溫度開始，之後接著上一個取樣日的狀態，通常兩三圈就穩定
  const move = by => { for (let j = 0; j < fe.nz; j++) for (let i = 0; i < fe.nr; i++) fe.T[j * fe.nr + i] += by * (1 - Math.min(1, Math.max(0, fe.r[i] - VIAL.R, -fe.z[j], fe.z[j] - VIAL.H) / (fe.r[fe.nr - 1] - VIAL.R))); }; // 玻璃以內整個移，隔熱層裡往外遞減到 0
  for (let turn = 0, before = Infinity, crossed = 0; ; turn++) {
    const r = lap(product, model, light);
    if (!model.insulated) { const settled = Math.abs(r.mean - before) < .05 && Math.abs(r.q) < .005 * mean * fe.area * light.period; if (settled || turn >= 14) return { ...r, settled }; before = r.mean; continue; }
    // 有隔熱層：裡面要很多圈才追得上外面，所以用推算的。離穩定還差幾度 ＝ 這一圈多進來的熱 × 熱阻 ÷ 一圈的時間（熱阻是 simulate() 拿同一個模型量的），把裡面移過去再算兩圈（換了日照或剛移過的那一圈，外層還在調整，不拿來推算）。
    // 冰點附近不能照這樣移（結冰吃掉的熱不照溫度走）：整圈都是水、或整圈都是冰才移，而且最多移到貼著冰點。貼著了熱還往冰點那邊流：一圈裡溫度差不到 1 度（隔熱厚）就直接跨到另一邊，兩邊都被推回來就是停在半結冰；溫度差很多（隔熱薄，每圈有一小段碰到冰點）就照實多走幾圈
    const r2 = lap(product, model, light), left = r2.q * model.resist(r2.mean) / light.period, settled = Math.abs(left) < .05 && Math.abs(r2.mean - r.mean) < .05;
    const water = !r2.frozen, single = water || r2.solid, top = PHASE.liquid - K0 + .05 - r2.min, bottom = PHASE.solid - K0 - .05 - r2.max; // top、bottom：移這麼多，最冷的地方剛好不結冰、最熱的地方剛好不融化
    if (model.snap && !single) return null; // 隔熱薄、換成快算之後：半結冰就不推算，交給 walk() 照實走。要放在「穩定了」的判斷前面：隔熱薄的熱阻小，半結冰時每圈淨熱還有十幾焦耳也會被當成穩定
    if (settled || turn >= 11) return { ...r2, settled };
    if (model.snap && (water ? left < top : left > bottom)) return null; // 要移過冰點才追得上：也交給 walk()
    const by = !single ? 0 : water ? Math.max(left, top) : Math.min(left, bottom);
    if (Math.abs(by) > .02) { move(by); continue; }
    if (r2.max - r2.min >= 1) continue;
    if (crossed++ < 2) { move((single ? water : left < 0) ? bottom : top); continue; }
    move((PHASE.solid + PHASE.liquid) / 2 - K0 - r2.mean); return { ...lap(product, model, light), settled: true };
  }
}
/** 隔熱薄而且碰到冰點：從上一個取樣日的狀態照實一圈一圈走到第 n 圈，每一圈用它自己的日照；每兩圈記一筆，最後一筆就是這個取樣日。
 *  為什麼不用「這一圈的日照一直照下去會到幾度」：半結冰的時候溫度被冰點釘住，冰的多寡是一圈一圈累積出來的（一圈最多變 2% 左右），推算出來的最低溫會差 5 到 10 度。 */
function walk(product, model, n) {
  const trail = [];
  for (let at = model.lapAt; at <= n || !trail.length;) {
    const r = lap(product, model, model.lightAt(at)), r2 = lap(product, model, model.lightAt(at + 1)), frozen = r.frozen || r2.frozen, solid = r.solid && r2.solid; at += 2;
    trail.push([at - 1, { ...r2, min: Math.min(r.min, r2.min), max: Math.max(r.max, r2.max), frozen, solid, settled: true, slow: true }]);
    // 半結冰而且冰量已經跟上日照（每圈淨流進來的熱很小）：接下來幾圈跟這兩圈幾乎一樣，跳過不走；不跨過這個取樣日。偏掉的話三圈左右就會拉回來（量過），所以不用另外補熱
    if (frozen && !solid) at += Math.max(0, Math.min(SKIP_LAPS, n - at, Math.floor(2 * SKIP_J / Math.abs(r.q + r2.q))));
  }
  const [last, stats] = trail.pop(); model.lapAt = last + 1;
  return { ...stats, trail };
}

/** 溫度比日照的變化慢幾秒：整個東西比平衡溫度高 1 度，把藥水還高出來的度數對時間加起來（一路加到剩不到 0.5%） */
function lagSeconds(model, T) {
  const fe = model.create(true), flux = model.eps * SIGMA * T ** 4; fe.T.fill(T + 1); let sum = 0;
  for (let t = 0; t < 10 * DAY;) { const dt = t < 10800 ? STEP_S : 300, before = fe.drug() - T; fe.step(dt, { flux, eps: model.eps }); t += dt; const left = fe.drug() - T; sum += (before + left) / 2 * dt; if (left < .005) break; }
  return sum;
}
/** 結冰要幾秒：從冰點上面 3 度放進比冰點低 10 度的環境，藥水的平均溫度從開始結冰走到全部結成冰的時間 */
function freezeSeconds(model) {
  const fe = model.create(true), T = PHASE.liquid - 10, flux = model.eps * SIGMA * T ** 4; fe.T.fill(PHASE.liquid + 3); let from = null;
  for (let t = 0; t < 60 * DAY; t += 300) { fe.step(300, { flux, eps: model.eps }); const now = fe.drug(); if (from === null && now <= PHASE.liquid) from = t + 300; if (now <= PHASE.solid) return t + 300 - from; }
  return 60 * DAY;
}

// ── 主要計算 ──
/** 第二個參數只給測試用：fineDays＝前面幾天照實一步一步算 */
export function simulate({ product, env, finishes, plan, trip, ride } = {}, { fineDays = null } = {}) {
  plan = normalizePlan(plan ?? {}, { product, env, finishes, trip, ride });
  const { where, days, startUnixS, sealed } = plan, out = where === 'outside', run = startRun(product, { parts: plan.parts }), end = days * DAY, grid = Array.from({ length: N + 1 }, (_, i) => end * i / N);
  // 上行（plan.uplink）：先排好四段各在第幾秒結束（upMarks＝late load、發射、對接、搬進艙內那一刻）與每一格的時間（upTs，第一點是第 0 天＝交到發射場那一刻）。
  // 在軌那一段整個往後推 OFF 秒（上行的總秒數再加 1 秒的換段，跟回程換段的做法一樣）；沒有上行時 OFF 是 0，結果跟加這一格以前一模一樣
  const U = plan.uplink, umode = U && ride.modes[U.mode], upStep = {}, upMarks = [], upTs = [];
  if (U) { upTs.push(0); let s = 0; for (const leg of UP_LEGS) { const step = upStep[leg] = U[UP_LEG_HOURS[leg]] * 3600 / LEG_N; for (let j = 1; j <= LEG_N; j++) upTs.push((s + step * j) / DAY); s += step * LEG_N; upMarks.push(s); } }
  const OFF = U ? upMarks.at(-1) + 1 : 0;
  const place = out ? env.outside : env.cabin, dose = out ? derivedDose(env.outside) : env.cabin.dosePerDay, ambient = where === 'cold' ? env.cold.tempC : place.tempC, rate = dose.value / 1000 / DAY;
  const prof = plan.tempProfile, Tat = d => (prof ? onProfile(prof, d).c : ambient.value); // 艙內與冷藏第 d 天的溫度：有升降溫程序就照程序，沒有就是固定的環境溫度
  const model = out ? setup(plan, env, finishes) : null, fe = model?.create(false), total = meter(product);
  const res = { t: [...upTs, ...grid.map(x => (x + OFF) / DAY)], tempC: { min: [], mean: [], max: [], mkt: [] }, remainingPct: [], axes: Object.fromEntries(AXES.map(a => [a, { used: [] }])) }, firstDay = { tS: [], tempC: [], frozen: [], sunlit: [], inSAA: [], remainingPct: [], used: { radiation: [], temperature: [] } }; // firstDay 的 tS 是「在軌第一天」的秒數，從在軌那一刻算起（0 到 86400），不含上行：有上行時要加 uplink.orbitStartDays 才是整份的第幾天
  const record = T => { const s = run.snapshot(); for (const k of ['min', 'mean', 'max', 'mkt']) res.tempC[k].push(T[k]); res.remainingPct.push(s.remainingPct); for (const a of AXES) res.axes[a].used.push(s.axes[a].used); };

  // 取樣日的日照與溫度：用到才算
  const every = days <= 400 ? 5 : 10, tol = days <= 400 ? NODE_TOL : 2 * NODE_TOL, lights = new Map(), steadies = new Map(), memo = (map, x, make) => { if (!map.has(x)) map.set(x, make()); return map.get(x); };
  const period = DAY / env.orbit.meanMotion.value, lapOf = x => Math.max(0, Math.round(x * DAY / period) - 1), lightLap = n => memo(lights, n, () => orbitLight(env, startUnixS + n * period, model.insulated || plan.container === 'pen' ? 2 * STEP_S : STEP_S)), lightOf = x => lightLap(lapOf(x)); // 第 x 天結束前的最後一圈。從開始算起的整數圈：每個取樣日都從軌道上同一個位置起算，接著上一個取樣日的狀態算才接得上。有隔熱的小瓶與注射筆一步 120 秒（它們的溫度變得慢，跟 60 秒差不到 0.2 度，時間省一半）
  const steadyOf = x => memo(steadies, lapOf(x), () => {
    const n = lapOf(x); let r = model.walking ? null : steadyOrbit(product, model, lightOf(x));
    if (r === null) { // 隔熱薄而且碰到冰點：回到上一個取樣日的狀態，照實走過來；中間記的每一筆也當成取樣日
      model.fe.T.set(model.snap); const { trail, ...went } = walk(product, model, n); r = went; model.walking = r.frozen && !r.solid; model.snap = Float64Array.from(model.fe.T);
      for (const [m, stats] of trail) { steadies.set(m, stats); nodes.push((m + 1) * period / DAY); } nodes.sort((a, b) => a - b);
      if (!model.walking) { // 走出冰點了：這個取樣日記「這一圈的日照一直照下去」的狀態，實際走到的狀態另外帶著（arrive），之後照慢半拍去追。推算出來還是碰到冰點的話就繼續走
        const still = steadyOrbit(product, model, lightOf(x)); if (still === null) { model.fe.T.set(model.snap); model.walking = true; } else r = { ...still, arrive: went };
      }
    } else { model.lapAt = n + 1; if (model.snap) model.snap = Float64Array.from(model.fe.T); }
    return r;
  });
  // 取樣日：先每隔幾天取一天（從第 1 天起）；兩個取樣日之間，日照照直線內插會差太多的那一天也補進來。整圈都曬得到太陽的那幾天前後，日照一兩天就變很多，只每 5 天取一天會把最高溫少算到 4 度。
  // 看的是「那一天的日照一直照下去會到幾度」（平均熱量、最大熱量各算一個平衡溫度），加上地球影子佔一圈的比例（每圈的最低溫跟影子多長最有關）：只要算日照、不用解熱模型，所以每一天都看得起
  const hints = new Map(), hint = x => memo(hints, lapOf(x), () => { const L = lightOf(x), f = L.steps.map(s => s.flux ??= model.flux(s, s.t)), eq = q => (q / (model.eps * SIGMA)) ** .25; return [eq(L.steps.reduce((a, s, i) => a + f[i] * s.dt, 0) / L.period), eq(Math.max(...f)), L.shade * SHADE_K]; });
  const nodes = []; for (let d = Math.min(1, days); ; d = Math.min(days, d + every)) { nodes.push(d); if (d >= days) break; }
  if (out) {
    const split = (a, b) => { const A = hint(a), B = hint(b); let worst = tol, at = 0; for (let d = Math.floor(a) + 1; d < b; d++) { const w = (d - a) / (b - a), e = Math.max(...hint(d).map((v, k) => Math.abs(v - A[k] - (B[k] - A[k]) * w))); if (e > worst) { worst = e; at = d; } } if (at) { nodes.push(at); split(a, at); split(at, b); } };
    for (let i = nodes.length - 1; i > 0; i--) split(nodes[i - 1], nodes[i]);
    // 整圈都曬得到太陽的開始與結束：那一刻補一個取樣日；計畫短（一格不到幾小時）的時候前後再補幾個，那幾個小時溫度還在追
    { const full = x => lightOf(x).shade < 1e-9; for (let d = nodes[0]; d < days; d++) if (full(d) !== full(d + 1)) { let lo = d, hi = d + 1; for (let k = 0; k < 8; k++) { const m = (lo + hi) / 2; if (full(m) === full(d)) lo = m; else hi = m; } const edge = full(d) ? lo : hi; nodes.push(edge); for (const x of EDGE) if (x >= days / N / 2) { const y = full(d) ? edge + x : edge - x; if (y > nodes[0] && y < days) nodes.push(y); } } }
    // 日照的最高點與最低點也要有取樣日（不然兩邊的取樣日連成直線，會把頂削掉）。往前往後各看 w 天：一邊升一邊降、兩邊都差 0.1 度以上才算（更小的是每天日照的零頭），而且是這幾天裡最高（低）的那一天；彎得急的再往那一天前後找是哪一刻
    { const H = x => hint(x)[0], g = (Math.sqrt(5) - 1) / 2, w = Math.ceil(every / 2);
      for (let d = nodes[0] + w; d + w <= days; d++) {
        const h = H(d), up = h - H(d - w), down = H(d + w) - h; if (up * down >= 0 || Math.min(Math.abs(up), Math.abs(down)) < .1) continue;
        let top = true; for (let k = 1; k <= w && top; k++) top = up > 0 ? h >= H(d - k) && h > H(d + k) : h <= H(d - k) && h < H(d + k);
        if (!top) continue; nodes.push(d);
        if (Math.abs(2 * h - H(d - 1) - H(d + 1)) > PEAK) { let lo = d - 1, hi = d + 1, x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo), f1 = H(x1), f2 = H(x2); for (let k = 0; k < 8; k++) { if ((f1 < f2) === (up > 0)) { lo = x1; x1 = x2; f1 = f2; x2 = lo + g * (hi - lo); f2 = H(x2); } else { hi = x2; x2 = x1; f2 = f1; x1 = hi - g * (hi - lo); f1 = H(x1); } } nodes.push((lo + hi) / 2); }
      } }
    nodes.splice(0, nodes.length, ...[...new Set(nodes)].sort((x, y) => x - y));
  }
  if (prof) { // 升降溫程序：每個轉折點、往下穿過冰點的那一刻（再晚 1 秒，結冰才記得到是哪一刻）都要走到；斜坡另外在下面「之後每一格」那裡切小步
    const f = PHASE.liquid - K0;
    prof.forEach((b, k) => { const a = prof[k - 1], x = a && a.c >= f && b.c < f ? a.day + (b.day - a.day) * (a.c - f) / (a.c - b.c) + 1 / DAY : null; for (const d of [b.day, x]) if (d !== null && d > 0 && d < days) nodes.push(d); });
    nodes.splice(0, nodes.length, ...[...new Set(nodes)].sort((x, y) => x - y));
  }
  // 溫度慢半拍：整個東西當成一塊，隔著一個熱阻追「那一圈的日照一直照下去」的溫度。熱阻是拿同一個熱模型量的（加熱 1 度看多久散掉），量兩個溫度、中間照 a ＋ b ÷ T³ 內插；熱容量分水、冰、結冰中三種（結冰中要把結冰放的熱也算進去，所以慢很多）
  let tauAt = () => 60;
  if (out && days > FINE_DAYS) {
    const probe = model.create(true), heat = T => { probe.T.fill(T); return probe.energy(); }, cap = [heat(PHASE.solid - 10) - heat(PHASE.solid - 11), (heat(PHASE.liquid) - heat(PHASE.solid)) / (PHASE.liquid - PHASE.solid), heat(PHASE.liquid + 11) - heat(PHASE.liquid + 10)];
    const phase = T => (T > PHASE.liquid ? 2 : T < PHASE.solid ? 0 : 1), clear = T => (T > PHASE.liquid - 2 && T < PHASE.liquid + .5 ? PHASE.liquid + .5 : T), Ts = nodes.map(x => hint(x)[0]), T1 = clear(Math.min(...Ts)), T2 = clear(Math.max(...Ts));
    const R1 = lagSeconds(model, T1) / cap[phase(T1)], R2 = T2 - T1 > 5 ? lagSeconds(model, T2) / cap[phase(T2)] : R1, b = R2 === R1 ? 0 : (R1 - R2) / (T1 ** -3 - T2 ** -3), a = R1 - b * T1 ** -3, width = PHASE.liquid - PHASE.solid;
    const icing = Math.min(...Ts) < PHASE.liquid + 20 ? freezeSeconds(model) / Math.log(10 / (10 - width)) : null; // 結冰中的「慢多久」：照同樣的一階公式，從量到的結冰時間反推
    model.resist = C => a + b * (C + K0) ** -3;
    tauAt = C => Math.max(60, phase(C + K0) === 1 && icing !== null ? icing : (a + b * (C + K0) ** -3) * cap[phase(C + K0)]);
  }
  const between = d => { let k = 0; while (k < nodes.length - 2 && nodes[k + 1] <= d) k++; const a = nodes[k], b = nodes[Math.min(k + 1, nodes.length - 1)]; return [a, b, b > a ? Math.min(1, Math.max(0, (d - a) / (b - a))) : 0]; };
  const steadyAt = d => { const [a, b, w] = between(d), A = steadyOf(a), there = w > 1e-9 ? steadyOf(b) : A, B = w > 1e-9 ? there.arrive ?? there : A, mix = k => A[k] + (B[k] - A[k]) * w; return { min: mix('min'), max: mix('max'), mean: mix('mean'), mkt: mix('mkt'), k: kAt(product, mix('mkt')), frozen: A.frozen || B.frozen, slow: !!(A.slow || B.slow), arrive: w > 1e-9 ? undefined : A.arrive }; }; // 走到的取樣日（arrive）：往它走的那一段用實際走到的狀態，從它出發的那一段用它記的穩定狀態

  // 一、照實一步一步算
  const T0 = out ? P.cabinT.v : Tat(0);
  // 艙內與冷藏是固定溫度：設定在冰點以下（例如 −80 °C 的冷凍櫃），整段都是冰。有升降溫程序的話每一步照當時的溫度看（iceOf）。艙外的結冰由熱模型算
  const ICE0 = out ? 0 : iceOf(T0);
  let t = 0, i = 1, freezeS = null; // freezeS 是整份計畫的第幾秒（含上行）：有上行時第 0 秒是交到發射場那一刻，在軌那一刻是第 OFF 秒
  const push = (T, frozen, s) => run.push({ t: t + OFF, tempC: T, doseRateGyPerS: s?.doseRateGyPerS.value ?? rate, frozen, sealed, uvWm2: s?.uvWm2.value ?? 0, g: place.g.value });
  const here = () => { const tUnixS = startUnixS + t, light = lighting(env, tUnixS); return { light, s: sample(env, { where, tUnixS, sunlit: light.sunlit > .5 }) }; };
  const show = (T, frozen, light) => { const p = run.peek(); firstDay.tS.push(t); firstDay.tempC.push(T); firstDay.frozen.push(frozen); firstDay.sunlit.push(light.sunlit); firstDay.inSAA.push(light.inSAA); firstDay.remainingPct.push(p.remainingPct); firstDay.used.radiation.push(p.radiation); firstDay.used.temperature.push(p.temperature); };

  // 零、上行（plan.uplink）：接在在軌之前的四段——地面等待、late load 到發射、發射到對接、對接後搬進艙內。每一段溫度固定（data/ride.json 的 modes），
  // 換段的那一刻多 1 秒換過去（跟回程一樣），每段分 LEG_N 格記一點。結冰照溫度看（iceOf）。劑量：地面兩段不算，發射到對接與搬進艙內照艙內的每日劑量。
  // 容器怎麼慢慢跟上新的溫度、發射的加速度與震動，都沒有算
  if (U) {
    const go = (at, T, air) => { run.push({ t: at, tempC: T, doseRateGyPerS: air ? env.cabin.dosePerDay.value / 1000 / DAY : 0, frozen: iceOf(T), sealed, uvWm2: 0, g: air ? env.cabin.g.value : 1 }); if (iceOf(T) > 0) freezeS ??= at; };
    const T0u = umode.ground.value;
    go(0, T0u, false); record({ min: T0u, mean: T0u, max: T0u, mkt: T0u });
    let m = meter(product);
    UP_LEGS.forEach((leg, n) => {
      const T = umode[leg].value, k = kAt(product, T), air = UP_AIR.includes(leg), from = n === 0 ? 0 : upMarks[n - 1], step = upStep[leg];
      if (n > 0) go(from + 1, T, air);
      for (let j = 1; j <= LEG_N; j++) { for (const x of [m, total]) x.add(step, T, T, T, k); go(from + step * j, T, air); record(m.read()); m = meter(product); }
    });
  }
  { const { light, s } = here(); push(T0, ICE0, s); if (ICE0 > 0) freezeS ??= OFF; record({ min: T0, mean: T0, max: T0, mkt: T0 }); show(T0, ICE0, light); }
  let seg = meter(product), k0 = kAt(product, T0), Tm = T0, fineEnd = null, behind = 0;
  const recent = []; // 最近一圈的平均溫度，用來看是不是已經穩定
  let lit = out ? lighting(env, startUnixS) : null; // 這一步開頭那一刻的日照
  while (i <= N) {
    const step = t < DAY ? (out ? FINE_S : STEP_S) : STEP_S, next = Math.min((Math.floor(t / step + 1e-9) + 1) * step, grid[i]), end = out ? lighting(env, startUnixS + next) : null;
    for (const [to, light] of out ? pieces(env, startUnixS + t, lit, startUnixS + next, end) : [[startUnixS + next]]) {
    const stop = to === startUnixS + next ? next : to - startUnixS, dt = stop - t; let lo = T0, hi = T0, T = T0, ice = ICE0;
    if (out) { fe.step(dt, { flux: model.flux(light, startUnixS + t + dt / 2), eps: model.eps }); T = fe.drug() - K0; lo = fe.drugMin() - K0; hi = fe.drugMax() - K0; ice = fe.ice(); }
    else if (prof) { T = lo = hi = Tat(stop / DAY); ice = iceOf(T); }
    t = stop; if (ice > 0) freezeS ??= t + OFF;
    const k = kAt(product, T); for (const m of [seg, total]) m.add(dt, Math.min(lo, Tm), Math.max(hi, Tm), (T + Tm) / 2, (k + k0) / 2); k0 = k; Tm = T;
    if (t <= DAY) { const { light, s } = here(); push(T, ice, s); if (t % 60 === 0) show(T, ice, light); } else push(T, ice);
    recent.push([t, T, ice, lo, hi]); while (recent[0][0] < t - DAY / env.orbit.meanMotion.value) recent.shift();
    }
    lit = end;
    if (t === grid[i]) { record(seg.read()); seg = meter(product); i++; }
    if (i > N || t < DAY || t % DAY !== 0 || t < (fineDays ?? 0) * DAY || (out && days <= FINE_DAYS)) continue;
    // 每天看一次：跟「每一圈都一樣」的溫度差不到半度，就換成粗的算法
    const now = recent.reduce((s, x) => s + x[1], 0) / recent.length, goal = out && steadyAt(t / DAY);
    if (!out || t >= FINE_DAYS * DAY || (Math.abs(now - goal.mean) < .5 && goal.frozen === recent.some(x => x[2] > 0))) {
      fineEnd = t; behind = out ? now - goal.mean : 0;
      if (model?.walks) { // 隔熱薄：之後的取樣日從照實算的狀態接下去（兩邊網格一樣）。先走到下一圈開頭，之後每一圈的日照才對得上；這一刻之後已經算過的取樣日重算
        const frozen = recent.some(x => x[2] > 0), solid = recent.every(x => x[2] >= 1), first = Math.ceil(t / period - 1e-9), day = t / DAY; let s = t;
        model.fe ??= model.create(true); model.fe.T.set(fe.T); model.lightAt = n => orbitLight(env, startUnixS + n * period, 2 * STEP_S); // 照實走的每一圈只用一次，不存起來（三年有幾千圈）
        for (const x of orbitLight(env, startUnixS + t, 2 * STEP_S).steps) { if (s + x.dt > first * period + 1) break; model.fe.step(x.dt, { flux: model.flux(x, x.t), eps: model.eps }); s += x.dt; }
        model.lapAt = first; model.snap = Float64Array.from(model.fe.T); model.walking = frozen && !solid;
        for (const d of nodes) if (d > day) steadies.delete(lapOf(d));
        if (model.walking) { // 這一刻正在半結冰：這一天的取樣日就用剛走完的這一圈
          const m = meter(product); for (let j = 1; j < recent.length; j++) m.add(recent[j][0] - recent[j - 1][0], recent[j][3], recent[j][4], recent[j][1], kAt(product, recent[j][1]));
          steadies.set(lapOf(day), { ...m.read(), q: 0, frozen, solid, settled: true, slow: true }); if (!nodes.includes(day)) { nodes.push(day); nodes.sort((a, b) => a - b); } behind = 0;
        } else behind = now - steadyAt(day).mean;
      }
      break;
    }
  }
  // 二、之後每一格：取樣日之間內插，再補上「溫度慢半拍」。D＝實際的溫度減「那一圈的日照一直照下去」的溫度；日照照直線變的時候，D(s) = −rτ + (D₀ + rτ)·e^(−s/τ)
  if (fineEnd !== null) {
    const at = d => { if (out) return steadyAt(d); const T = Tat(d); return { min: T, max: T, mean: T, mkt: T, k: kAt(product, T), frozen: false }; };
    const icy = C => (out || !!prof) && C < PHASE.liquid - K0, edges = [PHASE.solid - K0, PHASE.liquid - K0];
    let a = at(t / DAY), from = t, D = behind; t += Math.min(1, (grid[i] - t) / 2); push(a.mkt + D, icy(a.min + D) ? 1 : 0); if (icy(a.min + D)) freezeS ??= t + OFF;
    for (; i <= N; i++) {
      // 兩格之間夾著取樣日的話，那一天也要走到：不然它的最高最低溫會被跳過。升降溫程序的斜坡：一步最多變 RAMP_C 度（在轉折點上看的是後面那一段的斜率）
      const target = () => { const d = nodes.find(d => d * DAY > from + 1e-6 && d * DAY < grid[i] - 1e-6), s = d === undefined ? grid[i] : d * DAY; return prof ? Math.min(s, from + RAMP_C / Math.abs(onProfile(prof, from / DAY + 1e-9).slope) * DAY) : s; };
      for (let stuck = 0; from < grid[i] - 1e-6;) {
        let stop = target(), b = at(stop / DAY); if (target() < stop) { stop = target(); b = at(stop / DAY); } // 算那個取樣日的時候可能照實走了一段、中間多出取樣日：先走到最近的那一個
        let e = b.arrive ?? b, lo = Math.min(a.min, e.min), hi = Math.max(a.max, e.max), next = 0, whole = true; // e：這一段走到的狀態。照實走到的取樣日用實際走到的，其他就是 b
        if (out) {
          const M = a.mean + D, slow = a.slow || e.slow, tau = slow ? 60 : tauAt(M), r = (e.mean - a.mean) / (stop - from), base = D + r * tau, curve = s => a.mean + r * s - r * tau + base * Math.exp(-s / tau);
          if (Math.abs(base) > .05 && stop - from > tau) { stop = from + tau; whole = false; } // 還在追的時候一次只走「慢多久」那麼長，追上去的那一段才不會被拉成直線
          const edge = slow ? undefined : edges.find(x => (M - x) * (curve(stop - from) - x) < 0);
          if (edge !== undefined && stuck < 8) { // 這一段裡碰到冰點：走到剛好碰到的那一刻，下一段換成另一邊的熱容量
            let s0 = 0, s1 = stop - from; for (let k = 0; k < 40; k++) { const m = (s0 + s1) / 2; if ((curve(m) - edge) * (M - edge) > 0) s0 = m; else s1 = m; }
            const over = edge + (curve(stop - from) > M ? 1e-7 : -1e-7);
            if (s1 < 1) { D = over - a.mean; stuck++; continue; } // 一開始就碰到：不走時間，直接換邊再算一次
            stop = from + s1; e = b = at(stop / DAY); next = over - b.mean; whole = false;
          } else { if (!whole) e = b = at(stop / DAY); next = curve(stop - from) - e.mean; }
          const h = stop - from, E = Math.exp(-h / tau); lo = Math.min(a.min + D, e.min + next); hi = Math.max(a.max + D, e.max + next);
          for (const key of ['min', 'max']) { const slope = (e[key] - a[key]) / h, q = slope * tau / base; if (q > E && q < 1) { const v = a[key] - slope * tau * Math.log(q) - r * tau + base * q; lo = Math.min(lo, v); hi = Math.max(hi, v); } } // 中間有沒有轉折（先升後降或先降後升）
        }
        if (whole) stuck = 0;
        const dt = stop - from, ka = kAt(product, a.mkt + D), kb = kAt(product, e.mkt + next); from = t = stop;
        for (const x of [seg, total]) x.add(dt, lo, hi, (a.mean + D + e.mean + next) / 2, (ka + kb) / 2);
        if (icy(e.min + next)) freezeS ??= t + OFF; push(e.mkt + next, icy(e.min + next) ? 1 : 0); a = b; D = e.mean + next - b.mean;
      }
      record(seg.read()); seg = meter(product);
    }
  }

  // 三、回程（plan.returnTrip）：接在在軌的最後一刻後面，飛行、落地到交付兩段。每一段溫度固定（data/trip.json 的 modes），換段時多 1 秒換過去（跟上面換成粗算法時一樣），每段分 LEG_N 格記一點。
  // 結冰照溫度看（iceOf）。劑量：飛行中照艙內的每日劑量，落地之後不算。容器怎麼慢慢跟上新的溫度，沒有算
  const R = plan.returnTrip, mode = R && trip.modes[R.mode], marks = [end + OFF]; // marks：開始回程、落地、交付那一刻（秒，從整份計畫的第 0 天算起）
  for (const leg of R ? LEGS : []) {
    const T = mode[leg].value, k = kAt(product, T), ice = iceOf(T), air = leg === 'flight', from = marks.at(-1), step = R[LEG_HOURS[leg]] * 3600 / LEG_N;
    const go = s => { t = s; run.push({ t, tempC: T, doseRateGyPerS: air ? env.cabin.dosePerDay.value / 1000 / DAY : 0, frozen: ice, sealed, uvWm2: 0, g: air ? env.cabin.g.value : 1 }); if (ice > 0) freezeS ??= t; };
    go(from + 1);
    for (let j = 1; j <= LEG_N; j++) { for (const m of [seg, total]) m.add(step, T, T, T, k); go(from + step * j); record(seg.read()); seg = meter(product); res.t.push(t / DAY); }
    marks.push(t);
  }

  // 四、整理
  const final = run.snapshot(), all = total.read(), used = a => res.axes[a].used, back = Math.max(1, Math.ceil(DAY / grid[1] - 1e-9)), limit = firstLimit(final, freezeS === null ? null : freezeS / DAY);
  if (out) for (let d = 0; ; d = Math.min(days, d === 0 ? 1 : d + every)) { lightOf(d); if (d === days) break; }
  const shades = out ? [...lights.values()].map(l => l.shade) : null, walked = [...steadies.values()].some(s => s.slow);
  const L = res.t.length - 1, past = L > N ? Math.min(L - 1, res.t.findLastIndex(x => res.t[L] - x >= 1 - 1e-9)) : N - back; // slopes 看最後一天（至少一整天）。有回程時後面的格子不等距，往回找
  const events = [...final.events.map(e => ({ tDays: e.type === 'limit' && limit ? limit.day : e.t / DAY, type: e.type, text: e.text })), ...(U ? upMarks.map((s, j) => ({ tDays: s / DAY, ...UP_EVENTS[j] })) : []), ...(R ? marks.map((s, j) => ({ tDays: s / DAY, ...TRIP_EVENTS[j] })) : [])];
  if (U || R) events.sort((a, b) => a.tDays - b.tDays); // 上行的四件事、回程的三件事都插在發生的那一刻
  return freeze({
    plan, ...res,
    slopes: Object.fromEntries(AXES.map(a => { const y = used(a).at(-1), x = used(a)[past]; return [a, { perDay: y === null || x === null ? null : (y - x) / (res.t[L] - res.t[past]) }]; })),
    final, daysToLimit: limit?.day ?? null, limitingAxis: limit?.axis ?? final.limitingAxis, events,
    environment: { doseRatePerDay: dose, tempC: prof ? PROFILE_TEMP : ambient, pressurePa: place.pressurePa, g: place.g, uvWm2: place.uvWm2 },
    thermal: { model: out ? plan.container : 'ambient', minC: all.min, maxC: all.max, meanC: all.mean, mktC: all.mkt, minutesToFreeze: freezeS === null ? null : freezeS / 60, eclipseFraction: { min: shades && Math.min(...shades), max: shades && Math.max(...shades) }, note: thermalNote(plan, fineEnd, walked) },
    ...(U && { uplink: { ...U, name: umode.name, lateLoadDays: upMarks[0] / DAY, launchDays: upMarks[1] / DAY, dockDays: upMarks[2] / DAY, stowDays: upMarks[3] / DAY, orbitStartDays: OFF / DAY, ...Object.fromEntries(UP_LEGS.map(l => [l, umode[l]])), gaps: ride.gaps } }), // 沒有上行就沒有這一格。orbitStartDays＝在軌那一刻是整份計畫的第幾天（firstDay 要加這個數）；gaps＝上行沒查到的那幾項
    ...(R && { returnTrip: { ...R, name: mode.name, startDays: marks[0] / DAY, landingDays: marks[1] / DAY, deliveryDays: marks[2] / DAY, flight: mode.flight, ground: mode.ground } }), // 沒有回程就沒有這一格
    firstDay, assumptions: [...uplinkNotes(U, umode, ride, env), ...assumptions({ plan, env, all, freezeS, walked, unsettled: [...steadies.values()].some(s => !s.settled) }), ...tripNotes(R, mode, trip, env)],
  });
}

function derivedDose(o) {
  const parts = [o.doseGcrPerDay, o.doseSaaPerDay, o.doseOrbPerDay];
  return { value: parts.reduce((s, p) => s + p.value, 0), unit: parts[0].unit, kind: 'derived', sourceIds: [...new Set(parts.flatMap(p => p.sourceIds))], note: bi('艙外三種來源的每日劑量加總：宇宙射線、南大西洋異常區、外輻射帶電子。0.3 g/cm² 屏蔽後面、矽的吸收劑量。', 'Sum of the three daily doses outside: cosmic rays, South Atlantic Anomaly and outer belt electrons. Behind 0.3 g/cm², absorbed dose in silicon.') };
}

/** 哪一軸最先用完、第幾天。時間是引擎每走一步就檢查的（assay.js 的 crossings），所以跟「放幾天」無關；結冰用第一次結冰那一刻 */
function firstLimit(final, freezeDay) {
  const hits = [], c = final.crossings, a = final.axes; if (freezeDay !== null && a.freezing.used === 1) hits.push({ day: freezeDay, axis: 'freezing' });
  for (const axis of ['radiation', 'temperature']) if (c[axis] !== null) hits.push({ day: c[axis] / DAY, axis });
  if (c.total !== null) hits.push({ day: c.total / DAY, axis: a.radiation.used > a.temperature.used ? 'radiation' : 'temperature' }); // 兩種流失加起來到下限：算在用掉比較多的那一軸
  return hits.sort((x, y) => x.day - y.day)[0] ?? null;
}

function thermalNote({ where, container, tempProfile }, fineEnd, walked) {
  if (where !== 'outside') return tempProfile ? bi('溫度照升降溫程序走（分段直線），每一刻就等於程序的溫度；沒有算樣品跟上設定溫度要多久，也沒有算開關門或搬動。', 'The temperature follows the programmed profile (piecewise linear) and equals it at every moment; how long the sample takes to follow the set temperature, opening the door and moving the sample are not modelled.')
    : bi('溫度等於環境溫度，當成固定不變；沒有算開關冰箱或搬動。', 'The temperature equals the surroundings and is held constant; opening the refrigerator or moving the sample is not modelled.');
  const d = fineEnd === null ? null : +(fineEnd / DAY).toFixed(1), what = container === 'pen' ? bi('注射筆', 'injection pen') : bi('小瓶', 'vial');
  return d === null ? bi(`有限元素熱模型（${what.zh}），整段照實一步一步算。`, `Finite element thermal model (${what.en}), stepped through the whole run.`)
    : bi(`有限元素熱模型（${what.zh}）。前 ${d} 天照實一步一步算；之後每隔幾天取一天，算那一圈的日照一直照下去會到幾度，中間內插，再補上溫度跟不上日照的延遲。${walked ? '藥水碰到冰點的那幾天改成照實一圈一圈算。' : ''}`, `Finite element thermal model (${what.en}). The first ${d === 1 ? 'day is' : `${d} days are`} stepped through; after that one day every few days is solved until each orbit repeats, interpolated in between and corrected for the delay with which the temperature follows the sunlight.${walked ? ' The days on which the solution touches its freezing point are stepped orbit by orbit.' : ''}`);
}

// 快算有多準：數字來自 test/plan.test.mjs 與 介面約定.md 記的對照（整段都照實算的同一個計畫）
const TEXT_FAST = bi('過了前幾天，溫度是取樣日之間的內插，再補上溫度跟不上日照的延遲：400 天以內每 5 天、更長每 10 天取一天，日照變得快的那幾天再多取。跟每一步都照實算的同一個計畫比，整段的最高、最低溫差在 0.5 度以內；剛進出整圈日照的那幾天，單獨一格最多差到 5 度左右。', 'After the first days the temperature is interpolated between sampled days and corrected for the delay with which it follows the sunlight: one day every 5 days up to 400 days, otherwise every 10, with extra days wherever the sunlight changes quickly. Against the same plan stepped through in full, the lowest and highest temperature of the whole run agree within 0.5 °C; on the days around a period of continuous sunlight a single interval can differ by up to about 5 °C.');
const TEXT_SLOW = bi('有隔熱時，溫度要慢幾個小時才跟上日照，結冰和融化要一天以上才完成。過了前幾天這一段是簡化的算法（整個樣品當成一塊）：結冰或融化的那幾天，單獨一格最多差到 8 度左右；整段的最高、最低溫仍在 0.5 度以內。', 'With insulation the temperature follows the sunlight hours late, and freezing or melting takes a day or more. After the first days this is a simplified model (the whole sample as one lump): on the days of freezing or melting a single interval can differ by up to about 8 °C, while the lowest and highest temperature of the whole run still agree within 0.5 °C.');

const TEXT_WALK = bi(`隔熱不到 ${THIN_MM} 毫米時，藥水碰到冰點的那幾天不用內插，改成照實一圈一圈算；冰量跟上日照之後才隔幾圈算一次。跟每一步都照實算的同一個計畫比，整段的最高、最低溫差在 0.5 度以內，單獨一格最多差到 4 度左右。`, `With less than ${THIN_MM} mm of insulation, the days on which the solution touches its freezing point are not interpolated: they are stepped orbit by orbit, and orbits are skipped only once the amount of ice has caught up with the sunlight. Against the same plan stepped through in full, the lowest and highest temperature of the whole run agree within 0.5 °C and a single interval can differ by up to about 4 °C.`);

function assumptions({ plan, env, all, freezeS, walked, unsettled }) {
  const list = [], add = (zh, en) => list.push(bi(zh, en)), out = plan.where === 'outside', far = Math.max(...[plan.startUnixS, plan.startUnixS + plan.days * DAY].map(t => Math.abs(orbitAt(env, t).elementsAgeDays)));
  add('每日劑量整段時間都用同一個值，沒有算太陽活動的變化與太陽質子事件。', 'The daily dose is held constant for the whole run; changes in solar activity and solar proton events are not included.');
  add('第一天的劑量照經過南大西洋異常區的時間分配，之後平均分到整天。', 'On the first day the dose follows the passes through the South Atlantic Anomaly; after that it is spread evenly.');
  if (!out) {
    if (plan.tempProfile) add('艙內與冷藏的溫度照升降溫程序（分段直線）走，藥水的溫度就等於程序的溫度，碰到冰點就算結冰、沒有算過冷；容器、外表材質、隔熱只影響艙外，這裡沒有用到。', 'Cabin and refrigerator temperatures follow the programmed profile (piecewise linear) and the solution is taken to be at that temperature, freezing as soon as it reaches the freezing point, without supercooling; container, finish and insulation only matter outside and are not used here.');
    else add('艙內與冷藏的溫度固定不變；容器、外表材質、隔熱只影響艙外，這裡沒有用到。', 'Cabin and refrigerator temperatures are constant; container, finish and insulation only matter outside and are not used here.');
    return list;
  }
  add('每一瓶各自受熱：沒有算樣品座的熱容量，也沒有算瓶子之間互相遮蔽。', 'Each container is heated on its own; the heat capacity of the holder and shading between containers are not included.');
  add('一直翻滾，每一面平均受熱。固定一面朝太陽的話，冷熱差會更大。', 'It tumbles continuously, so every side is heated equally. With one side fixed toward the Sun the differences would be larger.');
  add('外表材質用新品的數值；在太空久了，紫外線與原子氧會讓白色表面變黃、吸熱變多，沒有算。', 'Finish values are for new material; in space, ultraviolet light and atomic oxygen darken white surfaces over time, which is not included.');
  add('陽光用量到的太陽輻照度照日地距離換算；地球反光 30%、地球紅外線 249 W/m² 固定不變。', 'Sunlight uses the measured solar irradiance scaled by distance; reflected sunlight of 30% and Earth infrared of 249 W/m² are held constant.');
  if (plan.days > FINE_DAYS) add(TEXT_FAST.zh, TEXT_FAST.en);
  if (far > 14) add(`離軌道根數最遠 ${Math.round(far)} 天。超過 14 天就假設太空站維持同一高度，只用來看日照的季節變化，日期會有幾天的誤差。`, `The run reaches ${Math.round(far)} days from the orbital elements. Beyond 14 days the station is assumed to hold its altitude; only the seasonal pattern of sunlight is meaningful, with dates uncertain by several days.`);
  if (plan.container === 'pen') { add('注射筆的外表材質假設包住整支筆。', 'The finish is assumed to cover the whole pen.'); if (plan.insulationMm > 0) add('注射筆沒有隔熱層的模型，填的隔熱厚度沒有用到。', 'There is no insulated model of the pen; the insulation thickness entered was ignored.'); }
  else {
    add('小瓶的膠塞與鋁蓋沒有算，瓶口當成 1 毫米玻璃。', 'The stopper and cap of the vial are not included and the top is treated as 1 mm of glass.');
    add('溫度照「藥水全部待在瓶底那一端」算。失重時液體會貼著玻璃，空氣縮成圓泡，畫面照這個樣子畫（氣泡停在哪裡是排的，不是算的）；碰到玻璃的面積比較大，所以變冷、變熱與結冰的快慢會跟這裡算的不一樣，這一點沒有算。', 'Temperatures are calculated as if the liquid sat at the bottom end. In weightlessness liquid clings to the glass and the air gathers into round bubbles, and it is drawn that way (where the bubbles sit is arranged, not calculated). The liquid then touches more of the glass, so it would warm, cool and freeze at a different rate than calculated here. This is not included.');
  }
  if (plan.container === 'vial' && plan.insulationMm > 0) add('隔熱層的導熱係數是在 78 K 到 293 K 之間量的平均值，室溫附近會高一些；比熱借用另一種氣凝膠毯的量測。', 'The insulation conductivity is an average measured between 78 K and 293 K and is somewhat higher near room temperature; its heat capacity is borrowed from another aerogel blanket.');
  if (plan.container === 'vial' && plan.insulationMm >= THIN_MM && plan.days > FINE_DAYS) add(TEXT_SLOW.zh, TEXT_SLOW.en);
  if (walked) add(TEXT_WALK.zh, TEXT_WALK.en);
  add('幾分鐘結冰、第一天的曲線，都跟出艙那一刻在日照還是影子裡有關；換一個開始時間會差好幾倍。', 'Minutes to freezing and the first-day curve depend on whether the sample goes out in sunlight or shadow; another start time can change them several-fold.');
  if (freezeS !== null) add('到了冰點就當成開始結冰；實際的藥水可能過冷幾度才結冰，會再晚一點。', 'Freezing is assumed to start at the freezing point; a real solution may supercool by several degrees and freeze later.');
  if (all.max > 100) add('最高溫超過 100 °C：密封瓶裡的壓力、沸騰、膠塞失效都沒有算，熱流失是遠超出數據範圍的外推。', 'The peak exceeds 100 °C: pressure in the sealed vial, boiling and stopper failure are not modelled, and the heat loss is extrapolated far beyond the data.');
  if (!plan.sealed) add('沒有密封時，水在真空裡會蒸發並帶走熱，沒有算。', 'If unsealed, water would evaporate in vacuum and carry heat away; this is not included.');
  if (unsettled) add('有些取樣日的藥水每一圈都在結冰與融化之間，算了十幾圈還沒完全穩定。', 'On some sampled days the solution keeps freezing and melting and had not fully settled after more than ten orbits.');
  return list;
}

const PROFILE_TEMP = { value: null, unit: '°C', kind: 'assumed', sourceIds: [], note: bi('溫度照設定的升降溫程序隨時間變，沒有單一的值。', 'The temperature follows the programmed profile over time and has no single value.') }; // 有升降溫程序時的 environment.tempC
const TRIP_EVENTS = [{ type: 'return', text: bi('離開太空站，開始回程', 'Leaves the station; the return trip begins') }, { type: 'landing', text: bi('落地（落海）', 'Lands (splashdown)') }, { type: 'delivery', text: bi('交到研究者手上', 'Handed over to the researchers') }];
const UP_EVENTS = [{ type: 'lateLoad', text: bi('交出去裝進太空船（late load）', 'Handed over for loading into the spacecraft (late load)') }, { type: 'launch', text: bi('發射', 'Launch') }, { type: 'dock', text: bi('對接到太空站', 'Docks with the station') }, { type: 'stow', text: bi('搬進艙內，開始在軌', 'Stowed in the cabin; the time in orbit begins') }];

/** 上行的說明：怎麼算的兩句，加上這一種運法每一段溫度的出處說明（ride.json 的 note）；時數用的是預設值的話，也附上那一格的說明 */
function uplinkNotes(U, umode, ride, env) {
  if (!U) return [];
  const d = env.cabin.dosePerDay, list = [
    bi(`上行：在軌之前接四段——交到發射場之後等 ${U.groundHours} 小時、交出去裝進太空船到發射 ${U.padHours} 小時、發射到對接 ${U.ascentHours} 小時、對接後搬進艙內 ${U.stowHours} 小時（${umode.name.zh}）。每一段的溫度整段不變，換段的那一刻直接跳過去，沒有算容器慢慢變熱或變冷；結冰照溫度看，沒有算過冷。`,
      `Uplink: four legs run before the time in orbit — ${U.groundHours} h waiting after hand-over at the launch site, ${U.padHours} h from hand-over for loading to launch, ${U.ascentHours} h from launch to docking and ${U.stowHours} h from docking to being stowed in the cabin (${umode.name.en}). Each leg is held at one temperature, which jumps at the change of leg without the container warming or cooling gradually; freezing follows the temperature, without supercooling.`),
    bi('上行最後一刻到在軌第一刻也是直接跳過去：在軌那一段從艙內溫度開始算（放艙外的話，等於剛從艙內拿出去），沒有算樣品從上行的溫度回到艙內溫度要多久。',
      'The step from the last moment of the uplink to the first moment in orbit is also a jump: the time in orbit starts at the cabin temperature (for a sample placed outside, as if it had just been taken out of the cabin), and how long the sample takes to return from the uplink temperature to the cabin temperature is not modelled.'),
    bi(`上行地面那兩段不算輻射；發射到對接與搬進艙內照艙內的每日劑量（${d.value} ${d.unit}）算，太空船的屏蔽跟太空站不同，沒有算，發射的加速度與震動也沒有算。`,
      `No radiation is counted on the two ground legs of the uplink; from launch to docking and while being stowed the dose follows the cabin daily dose (${d.value} ${d.unit}). The spacecraft's shielding differs from the station's and is not included, and neither are the acceleration and vibration of launch.`),
    ...UP_LEGS.map(leg => umode[leg].note)];
  for (const k of Object.keys(UP_HOURS)) if (U[k] === ride[k].value) list.push(ride[k].note);
  return list; // 沒查到的那幾項不在這裡：原樣放在結果的 uplink.gaps（每一項有 field、gapKind 與中英文 why），畫面照 gapKind 標
}

/** 回程的說明：怎麼算的兩句，加上這一種回程每一段溫度的出處說明（trip.json 的 note）；時數用的是預設值的話，也附上那一格的說明 */
function tripNotes(R, mode, trip, env) {
  if (!R) return [];
  const d = env.cabin.dosePerDay, list = [
    bi(`回程：在軌之後接 ${R.flightHours} 小時的飛行、${R.deliveryHours} 小時從落地到交付（${mode.name.zh}）。每一段的溫度整段不變，換段的那一刻直接跳過去，沒有算容器慢慢變熱或變冷；結冰照溫度看，沒有算過冷。`, `Return trip: after the time in orbit, ${R.flightHours} h of flight and ${R.deliveryHours} h from landing to hand-over (${mode.name.en}). Each leg is held at one temperature, which jumps at the change of leg without the container warming or cooling gradually; freezing follows the temperature, without supercooling.`),
    bi(`回程飛行中的劑量照艙內的每日劑量（${d.value} ${d.unit}）算，太空船的屏蔽跟太空站不同，沒有算；落地之後不算輻射。`, `In flight the dose follows the cabin daily dose (${d.value} ${d.unit}); the spacecraft's shielding differs from the station's and is not included. After landing no radiation is counted.`),
    mode.flight.note, mode.ground.note];
  for (const k of Object.keys(HOURS)) if (R[k] === trip[k].value) list.push(trip[k].note);
  return list;
}

/** 兩份 simulate 的結果：b 減 a。沒有數字的是 null */
export function compare(a, b) {
  need(a?.final?.axes && b?.final?.axes, 'compare 要傳兩份 simulate() 的結果');
  const pair = (x, y) => ({ a: x, b: y, diff: x === null || y === null ? null : y - x });
  return { axes: Object.fromEntries(AXES.map(k => [k, pair(a.final.axes[k].used, b.final.axes[k].used)])), remainingPct: pair(a.final.remainingPct, b.final.remainingPct), daysToLimit: pair(a.daysToLimit, b.daysToLimit) };
}

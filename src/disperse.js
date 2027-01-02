// 懸液與乳劑（prior.json 的 phys-disperse）：物理不穩定跟化學降解並排算，誰先碰到規格就是誰。
// 純計算：不 import 畫面、不連網、不讀檔，資料由呼叫端傳進來（data/kin-disperse.json）；回傳照 src/kinetics.js 的標準形狀。
//
// 為什麼這一類要分開算：壞掉的多半不是分子，是分散狀態。藥還在，但油滴長大到不能靜脈注射、或乳劑分層到劑量不均。
// 拿化學那一條代表整瓶的壽命，方向性錯誤是高估（理由寫在 data/prior.json 的 firstOrderNote）。
//
// 三條路各自的模型：
//   1. 化學降解 → kinetics.firstOrder（一級反應＋阿瑞尼士），終點 assay。
//   2. 歐士華熟成（小油滴溶掉、大油滴長大）→ LSW：r³(t) = r0³ + ω·t，ω = 8·γ·D·c∞·Vm / (9·R·T)。終點 dropletNm（直徑＝2r）。
//      這一條不靠重力，在軌道上照常進行。
//   3. 乳析／沉降 → Stokes：v = 2·Δρ·g·r² / (9·η)。終點 creamMm（位移）。
//      **這一條跟 g 成正比**：地面 1 g、艙內約 1e-6 g，所以在軌道上幾乎停住，地面等待與落地之後那幾段才會動。
//      這是整支模型跟「太空」扣得最緊的地方：同一瓶藥在地面與在軌道上，這個終點差六個數量級。
//   4. 聚結（兩顆併成一顆）→ 油滴數目的一級衰減 kc。總油量不變，所以 r³ ∝ 1/數目，d(r³)/dt = kc·r³，跟熟成併成同一條 ODE。
//      params.coalescencePerDay 是 null 就不算，assumptions 會寫明沒算。
//
// 沒算的（寫在 assumptions 與 data/kin-disperse.json 的 gaps）：凝聚（flocculation）、懸液結塊搖不搖得散、
// 粒徑分布的尾巴（USP〈729〉的第二項 PFAT5 要整條分布，這個模型只有平均值）、發射震動與加速度造成的機械破壞。
import { result, integrate, firstOrder, paramsFromPrior, R_GAS } from './kinetics.js';

export const KIND = 'disperse';

/** 標準重力加速度（公尺／秒²）。國際度量衡大會 1901 年訂的定值，不是量出來的，所以沒有出處編號 */
export const G_EARTH = 9.80665;
const SEC_PER_DAY = 86400;
const K0 = 273.15;
const MM_PER_M = 1000;
const NM_PER_M = 1e9;

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`disperse：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => String(Number(x.toPrecision(n)));

// ── 參數表 ──
// 都是「這個配方自己的物性」，多半要使用者填。data/kin-disperse.json 查不到可以代表整類的預設值（全部 null，
// 理由寫在該檔的 gaps），所以不填就不算，不替使用者猜。
export const SPEC = freeze({
  kind: KIND,
  params: [
    { name: 'r0Nm', unit: '奈米', positive: true },                      // 起始油滴「半徑」（終點 dropletNm 是直徑＝2r）
    { name: 'deltaRhoKgM3', unit: '公斤／立方公尺', positive: true },     // 分散相與連續相的密度差
    { name: 'viscosityPaS', unit: '帕·秒', positive: true },             // 連續相黏度
    { name: 'gammaNPerM', unit: '牛頓／公尺', positive: true },           // 油水界面張力
    { name: 'diffusionM2PerS', unit: '平方公尺／秒', positive: true },     // 油分子在連續相裡的擴散係數
    { name: 'solubilityVolFrac', unit: '體積分率', positive: true },      // 油在連續相裡的溶解度，用體積分率（無因次）
    { name: 'molarVolumeM3PerMol', unit: '立方公尺／莫耳', positive: true }, // 油的莫耳體積
    { name: 'coalescencePerDay', unit: '每天', positive: true },          // 聚結：油滴數目的一級速率常數
  ],
});

const LSW_KEYS = ['gammaNPerM', 'diffusionM2PerS', 'solubilityVolFrac', 'molarVolumeM3PerMol'];
const CREAM_KEYS = ['deltaRhoKgM3', 'viscosityPaS'];

// ── 公式的出處 ──
// LSW 這條式子的形狀與單位是從這一篇的全文對出來的（式 42 與式 59 相代）：
//   式 (42) 毛細長度 α = 2·γ·Vm / (R·T)
//   式 (59) V_OR = d(Rc³)/dt = 4·α·D·C(∞) / 9
//   兩式相代 → ω = 8·γ·D·C(∞)·Vm / (9·R·T)
// 單位：[N/m]·[m²/s]·[無因次]·[m³/mol] ÷ [J/(mol·K)·K] = m³/s。所以 c∞ 一定要用「體積分率」這種無因次的寫法；
// 原文寫的是 planar O/W 界面下的溶解度 C(∞)，同一式裡 Vm 只出現一次，代表那個 C(∞) 是無因次的（用 mol/m³ 的版本 Vm 要平方）。
// 線索給的 Taylor 1998（Adv Colloid Interface Sci 1998;75:107-63，doi 10.1016/S0001-8686(98)00035-9）書目跟 Crossref 對得上，
// 但全文在付費牆後面、我沒有讀到內文，所以不拿它當出處，只在 docs/模型-分散系.md 提一句。
export const LSW_SOURCE = freeze({
  formula: 'ω = d(r³)/dt = 8·γ·D·c∞·Vm / (9·R·T)',
  text: 'Int J Mol Sci 2009;10:761-804，doi 10.3390/ijms10030761（PMID 19399220，PMC2672001，全文）',
  url: 'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC2672001/',
  where: bi('全文 3.4 節的式 (42)（毛細長度 α＝2γVm/RT）與 4.5 節的式 (59)（V_OR＝d(Rc³)/dt＝4αD·C(∞)/9），兩式相代就是上面那一條。',
    'Full text, equation (42) in section 3.4 (capillary length alpha = 2 gamma Vm / RT) and equation (59) in section 4.5 (V_OR = d(Rc^3)/dt = 4 alpha D C(infinity) / 9); substituting one into the other gives the expression above.'),
});

// 油滴直徑的規格上限。USP〈729〉的第一項：強度加權平均油滴直徑要小於 500 奈米。
// 這裡引的是逐字寫出這兩個數字的那篇（PMID 對過帳，讀到摘要）；藥典本文在付費牆後面，沒有讀到。
// **只適用於靜脈脂肪乳劑**：口服懸液、外用乳劑沒有這一條，呼叫端要傳 ctx.dropletLimitNm: null 關掉。
export const DROPLET_LIMIT = freeze({
  nm: 500,
  text: 'Int J Pharm 2009;368:193-8，doi 10.1016/j.ijpharm.2008.09.059（PMID 18996455，摘要）',
  url: 'https://pubmed.ncbi.nlm.nih.gov/18996455/',
  reported: 'The first of these measures, as the intensity-weighted MDD expressed in nanometers, must be less than 500 nm.',
  scope: bi('美國藥典〈729〉對靜脈脂肪乳劑的平均油滴直徑上限，2007-12-01 生效。口服懸液與外用乳劑不適用這一條。',
    'The United States Pharmacopeia chapter 729 limit on the mean droplet diameter of lipid injectable emulsions, in force since 1 December 2007. It does not apply to oral suspensions or topical emulsions.'),
});

// ── 兩條物理定律 ──

/**
 * Stokes 沉降／上浮速度，換成毫米／天。v = 2·Δρ·g·r² / (9·η)
 * gMultiple 是「地球重力的倍數」（地面 1、艙內約 1e-6），這裡會乘 G_EARTH 換成 m/s²。
 * 回的是速率大小（不分上浮或下沉）：油比水輕就往上（乳析），藥粉比水重就往下（沉降），兩邊的位移一樣大。
 */
export function stokesMmPerDay(rM, deltaRhoKgM3, viscosityPaS, gMultiple) {
  need(isNum(rM) && rM >= 0, `stokesMmPerDay：半徑要是 0 以上的數字（公尺），收到 ${rM}`);
  need(isNum(deltaRhoKgM3), `stokesMmPerDay：密度差要是數字，收到 ${deltaRhoKgM3}`);
  need(isNum(viscosityPaS) && viscosityPaS > 0, `stokesMmPerDay：黏度要大於 0，收到 ${viscosityPaS}`);
  need(isNum(gMultiple) && gMultiple >= 0, `stokesMmPerDay：重力倍數要是 0 以上的數字，收到 ${gMultiple}`);
  return 2 * Math.abs(deltaRhoKgM3) * (gMultiple * G_EARTH) * rM * rM / (9 * viscosityPaS) * SEC_PER_DAY * MM_PER_M;
}

/**
 * 歐士華熟成的速率 ω（立方公尺／秒）：ω = 8·γ·D·c∞·Vm / (9·R·T)。出處見 LSW_SOURCE。
 * 四個參數任何一個不是數字就回 null（不用 0 頂替：0 代表「確定不熟成」，null 代表「不知道」）。
 */
export function ripeningRateM3PerS(params = {}, tempC) {
  need(isObj(params), 'ripeningRateM3PerS：params 要是物件');
  need(isNum(tempC), `ripeningRateM3PerS：溫度要是數字（°C），收到 ${tempC}`);
  const { gammaNPerM: g, diffusionM2PerS: d, solubilityVolFrac: c, molarVolumeM3PerMol: vm } = params;
  if (![g, d, c, vm].every(isNum)) return null;
  need(g > 0 && d > 0 && c >= 0 && vm > 0, `ripeningRateM3PerS：界面張力、擴散係數、莫耳體積要大於 0，溶解度要 0 以上，收到 ${sig(g)}、${sig(d)}、${sig(c)}、${sig(vm)}`);
  const tK = tempC + K0;
  need(tK > 0, `ripeningRateM3PerS：絕對溫度要大於 0，收到 ${tempC} °C`);
  return 8 * g * d * c * vm / (9 * R_GAS * tK);
}

/**
 * 從 plan.js 的 simulate() 結果排出一條重力歷程，給 ctx.g 用（選用的小工具，呼叫端也可以自己傳陣列或一個數字）。
 * 約定跟 history.tempC 一樣：g[i] 是「結束在第 i 點的那一格」的重力，所以第 i 格（t[i]→t[i+1]）用的是 g[i+1]；
 * g[0] 是第 0 天那一刻的值，積分用不到。每一格取中點落在哪一段來判斷。
 *
 * 每一段的數值一律由呼叫端給，本檔不內建任何一個（orbitG 要從 data/env.json 的 cabin.g／outside.g 拿，那裡有 NASA 的出處）：
 *   groundG   地面段（交到發射場之前、發射台上等發射、落地之後到交付）＝ 1
 *   orbitG    在軌段
 *   ascentG   發射到對接、以及回程飛行那兩段。null 就跟在軌段同值，並在 notes 說明：
 *             那兩段大部分時間是自由落體（微重力），只有動力飛行那幾分鐘有幾個 g，公開資料沒查到加速度曲線，所以不另外給數字。
 */
export function gravityProfile(sim, history, { groundG = 1, orbitG, ascentG = null } = {}) {
  need(isObj(sim), 'gravityProfile：第一個參數要是 plan.js 的 simulate() 回傳值');
  need(isObj(history) && Array.isArray(history.tDays), 'gravityProfile：history 要是 historyOf() 的回傳值');
  need(isNum(groundG) && groundG >= 0, `gravityProfile：groundG 要是 0 以上的數字，收到 ${groundG}`);
  need(isNum(orbitG) && orbitG >= 0, `gravityProfile：orbitG 要是 0 以上的數字（地球重力的倍數），收到 ${orbitG}`);
  need(ascentG === null || (isNum(ascentG) && ascentG >= 0), `gravityProfile：ascentG 要是 0 以上的數字或 null，收到 ${ascentG}`);
  const flight = ascentG === null ? orbitG : ascentG;
  const u = isObj(sim.uplink) ? sim.uplink : null, r = isObj(sim.returnTrip) ? sim.returnTrip : null;
  const at = day => {
    if (u && day < u.launchDays) return { g: groundG, leg: 'ground' };          // 交到發射場之後的地面等待＋發射台上
    if (u && day < u.orbitStartDays) return { g: flight, leg: 'ascent' };       // 發射到對接、對接後搬進艙內
    if (r && day >= r.landingDays) return { g: groundG, leg: 'landed' };        // 落地之後到交付
    if (r && day >= r.startDays) return { g: flight, leg: 'descent' };          // 回程飛行
    return { g: orbitG, leg: 'orbit' };
  };
  const { tDays } = history;
  const g = tDays.map((t, i) => (i === 0 ? at(t).g : at((tDays[i - 1] + t) / 2).g));
  const legs = [...new Set(tDays.map((t, i) => (i === 0 ? at(t).leg : at((tDays[i - 1] + t) / 2).leg)))];
  const notes = [];
  if ((u || r) && ascentG === null) notes.push(bi(
    '發射到對接、以及回程飛行那兩段，重力當成跟在軌段一樣：那兩段大部分時間是自由落體，只有動力飛行那幾分鐘有幾個 g，公開資料沒查到貨艙的加速度曲線，所以沒有另外給數字。那幾分鐘的乳析位移因此沒有算進去。',
    'From launch to docking, and on the return flight, gravity is taken to be the same as in orbit: those legs are mostly free fall, with a few g only during the minutes of powered flight, and no acceleration trace for the cargo bay was found in public sources, so no separate figure is used. The creaming displacement of those minutes is therefore left out.'));
  if (!u && !r) notes.push(bi('這一趟沒有上行也沒有回程，整段都用在軌的重力。', 'This run has neither an uplink nor a return trip, so the orbital value is used throughout.'));
  return freeze({ g, legs, notes });
}

// ── 沿著歷程積分 ──
// 一格一格走，每一格的溫度用「結束在那一點的平均動力學溫度」（跟 kinetics.integrate 同一條約定），重力用同一格的 g。
// 兩個狀態一起走：y[0]＝油滴體積 r³（立方公尺）、y[1]＝乳析位移（毫米）。分段呼叫 integrate 是為了讓 g 在換段那一刻
// 乾淨地切換——把 g 做成 t 的查表函式塞進一次 integrate，RK4 取中點與右端點時會在邊界上取到下一段的 g。
function march(history, { omegaAt, kcPerDay, gAt, dRho, eta, y0 }) {
  const { tDays, tempC, minC, maxC } = history;
  const out = [[...y0]];
  let y = [...y0];
  for (let i = 0; i + 1 < tDays.length; i++) {
    const seg = { tDays: [tDays[i], tDays[i + 1]], tempC: [tempC[i], tempC[i + 1]], minC: [minC[i], minC[i + 1]], maxC: [maxC[i], maxC[i + 1]] };
    const g = gAt(i + 1);
    const rhs = (z, T) => [
      omegaAt(T) + kcPerDay * z[0],
      eta === null ? 0 : stokesMmPerDay(Math.cbrt(Math.max(z[0], 0)), dRho, eta, g),
    ];
    y = [...integrate(rhs, y, seg).at(-1)];
    out.push([...y]);
  }
  return out;
}

/** ctx.g 是一個數字或跟 tDays 等長的陣列。沒給就回 null（乳析那一條算不出來，不替使用者假設重力） */
function gravityOf(ctx, n) {
  const g = ctx.g ?? null;
  if (g === null) return null;
  if (isNum(g)) { need(g >= 0, `run：ctx.g 要是 0 以上的數字，收到 ${g}`); return () => g; }
  need(Array.isArray(g) && g.length === n, `run：ctx.g 要是一個數字或跟歷程等長（${n} 點）的陣列，收到 ${Array.isArray(g) ? `${g.length} 點` : typeof g}`);
  g.forEach((v, i) => need(isNum(v) && v >= 0, `run：ctx.g 第 ${i + 1} 點要是 0 以上的數字，收到 ${v}`));
  return i => g[i];
}

/** 化學降解那一條：直接用 kinetics.firstOrder 算，再把它的終點拆回 result() 收的形狀（final 與 daysToLimit 由 result 重算） */
function chemistry(history, ctx) {
  const prior = isObj(ctx.prior) && isObj(ctx.prior.refRate) ? ctx.prior : null;
  const blank = {
    t: [...history.tDays], y: history.tDays.map(() => null), grade: '空', gapKind: 'notFound',
    limit: null, limitSource: null, sources: [],
    why: bi('化學降解那一條算不出來：呼叫端沒有把這一類的先驗（速率常數與活化能）傳進來。',
      'The chemical degradation route cannot be computed: the caller did not pass in the class prior with its rate constant and activation energy.'),
  };
  if (!prior) return { endpoint: blank, missing: ['prior'] };
  const sources = Array.isArray(prior.sources) ? prior.sources.map(s => (typeof s === 'string' ? s : s?.text)).filter(x => typeof x === 'string' && x.trim() !== '') : [];
  const out = firstOrder(paramsFromPrior(prior), history, {
    grade: ctx.assayGrade ?? '理', sources,
    limit: ctx.assayLimit ?? null, limitSource: ctx.assayLimitSource ?? null,
  });
  const e = out.endpoints.assay;
  const lead = bi('化學降解那一條（油滴長大與乳析不走這一條，見下面兩個終點）：', 'The chemical degradation route (droplet growth and creaming do not follow this route; see the two endpoints below): ');
  return {
    endpoint: {
      t: [...e.t], y: [...e.y], grade: e.grade, ...(e.grade === '空' ? { gapKind: e.gapKind } : {}),
      limit: e.limit, limitSource: e.limitSource, sources: [...e.sources],
      why: bi(lead.zh + e.why.zh, lead.en + e.why.en),
    },
    missing: out.missing.map(m => `prior.${m}`),
  };
}

/**
 * 算這一瓶懸液／乳劑的三個終點：assay（化學降解）、dropletNm（油滴直徑）、creamMm（乳析位移）。
 *
 * params：SPEC.params 那八個，值是數字或 null。任何一個必要參數是 null，對應的終點就回 grade:'空' 並在 missing 列出，不 throw。
 * history：kinetics.historyOf() 或 constantHistory() 的回傳值。
 * ctx：
 *   g                 重力歷程，一個數字或跟 tDays 等長的陣列，單位是地球重力的倍數（地面 1、艙內約 1e-6）。
 *                     沒給就算不出乳析——不替使用者假設重力。gravityProfile() 可以從 simulate() 的結果排一條出來。
 *   containerHeightMm 容器內容物的高度（毫米）。有給的話乳析位移算到這裡就封頂（油滴已經浮到頂了）。
 *   prior             prior.js 的 priorFor() 回傳值，化學那一條要用（project() 會自動帶進來）。
 *   grade             油滴直徑與乳析位移那兩格的等級：'算'（使用者自己量的物性）或 '理'（類別文獻值），預設 '理'。
 *   assayGrade        化學那一條的等級，預設 '理'——那一條的速率常數來自類別先驗，不會因為使用者填了物性就變成「算」。
 *   dropletLimitNm    油滴直徑的規格上限，預設 DROPLET_LIMIT.nm（USP〈729〉的靜脈脂肪乳劑）；口服或外用要傳 null 關掉。
 *   assayLimit／assayLimitSource  含量的規格下限與出處，預設都是 null。
 *
 * 另外回一格 extra（標準形狀以外的附加資訊，給畫面用）：
 *   { frozenAtDay, gRange, containerHeightMm, omegaM3PerDayAtRef, omegaRefTempC }。
 */
export function run(params = {}, history, ctx = {}) {
  need(isObj(params), 'run：params 要是物件（值是數字或 null）');
  need(isObj(history) && Array.isArray(history.tDays) && history.tDays.length >= 2, 'run：history 要是 historyOf() 或 constantHistory() 的回傳值');
  need(isObj(ctx), 'run：ctx 要是物件');
  const { tDays, tempC, minC } = history;
  const grade = ctx.grade ?? '理';
  const missing = new Set();

  // 結凍：有任何一格掉到 0 °C 以下，從那一點起油滴大小與乳析位移都不算
  // （結凍與解凍會直接破壞乳劑；之後的油滴大小與分層不能用這兩條式子推）。
  const frozenIdx = minC.findIndex(c => c < 0);
  const frozenAtDay = frozenIdx < 0 ? null : tDays[frozenIdx];
  const frozenWhy = frozenAtDay === null ? null : bi(
    `第 ${sig(frozenAtDay, 4)} 天掉到 0 °C 以下（最低 ${sig(Math.min(...minC), 3)} °C）：結凍與解凍會破壞乳劑，之後的油滴大小不能用這個模型推。`,
    `Below 0 °C from day ${sig(frozenAtDay, 4)} onwards (down to ${sig(Math.min(...minC), 3)} °C): freezing and thawing destroy an emulsion, so the droplet size beyond that point cannot be projected with this model.`);

  // ── 化學那一條 ──
  const chem = chemistry(history, ctx);
  chem.missing.forEach(m => missing.add(m));

  // ── 油滴體積與乳析位移：一起積 ──
  const has = k => isNum(params[k]);
  need(!has('r0Nm') || params.r0Nm > 0, `run：r0Nm 要大於 0（奈米），收到 ${params.r0Nm}`);
  const r0M = has('r0Nm') ? params.r0Nm * 1e-9 : null;
  if (r0M === null) missing.add('r0Nm');
  const lswReady = LSW_KEYS.every(k => has(k));
  LSW_KEYS.filter(k => !has(k)).forEach(k => missing.add(k));
  const kcPerDay = has('coalescencePerDay') ? params.coalescencePerDay : null;
  // 黏度是 0 或負數、界面張力是 0 這種是「填錯了」不是「沒填」：交給兩條物理定律自己 throw，訊息說得出是哪一格
  const creamKeysMissing = CREAM_KEYS.filter(k => !has(k));
  const gAt = gravityOf(ctx, tDays.length);
  const canCream = r0M !== null && creamKeysMissing.length === 0 && gAt !== null;
  creamKeysMissing.forEach(k => missing.add(k));
  if (gAt === null) missing.add('ctx.g');

  const omegaRefC = isNum(ctx.refTempC) ? ctx.refTempC : 25;
  const omegaAt = !lswReady ? () => 0 : T => ripeningRateM3PerS(params, T) * SEC_PER_DAY;
  const walk = r0M === null ? null : march(history, {
    omegaAt, kcPerDay: kcPerDay ?? 0, gAt: gAt ?? (() => 0),
    dRho: params.deltaRhoKgM3 ?? null, eta: canCream ? params.viscosityPaS : null,
    y0: [r0M ** 3, 0],
  });

  const cut = (arr, fallback = null) => arr.map((v, i) => (frozenIdx >= 0 && i >= frozenIdx ? fallback : v));
  const allNull = a => a.every(v => v === null);
  const endpoints = { assay: chem.endpoint };

  // ── 油滴直徑 ──
  const dropletMissing = [...(r0M === null ? ['r0Nm'] : []), ...LSW_KEYS.filter(k => !has(k))];
  if (dropletMissing.length) {
    endpoints.dropletNm = {
      t: [...tDays], y: tDays.map(() => null), grade: '空', gapKind: 'notFound', limit: null, limitSource: null, sources: [LSW_SOURCE.text],
      why: bi(`油滴直徑算不出來：${dropletMissing.join('、')}沒有數字。這幾個都是這個配方自己的物性（起始油滴半徑、界面張力、油分子在水裡的擴散係數與溶解度、油的莫耳體積），要使用者填；資料檔裡沒有可以代表整類的數字（理由寫在 data/kin-disperse.json 的 gaps）。`,
        `The droplet diameter cannot be computed: ${dropletMissing.join(', ')} ${dropletMissing.length > 1 ? 'have' : 'has'} no value. These are properties of this particular formulation (initial droplet radius, interfacial tension, the diffusion coefficient and solubility of the oil in water, and the molar volume of the oil) and have to come from the user; the data file holds no class-wide figure, for the reasons recorded under gaps in data/kin-disperse.json.`),
    };
  } else {
    const dy = cut(walk.map(y => 2 * Math.cbrt(y[0]) * NM_PER_M));
    const limit = ctx.dropletLimitNm === undefined ? DROPLET_LIMIT.nm : ctx.dropletLimitNm;
    const omegaDay = omegaAt(tempC.at(-1));
    const why = bi(
      `歐士華熟成（小油滴溶掉、大油滴長大）照 LSW 算：${LSW_SOURCE.formula}，${sig(tempC.at(-1), 4)} °C 時 ω＝${sig(omegaDay)} 立方公尺／天，油滴體積隨時間線性成長（零級，不是一級）。`
      + (kcPerDay === null ? '聚結沒有算（coalescencePerDay 沒有數字）。' : `聚結照油滴數目每天 ${sig(kcPerDay, 3)} 的一級衰減算（總油量不變，所以半徑三次方同速成長）。`)
      + (frozenAtDay === null ? `${sig(tDays.at(-1), 4)} 天後是 ${allNull(dy) ? '算不出來' : `${sig(dy.at(-1), 4)} 奈米`}。` : frozenWhy.zh),
      `Ostwald ripening (small droplets dissolve, large ones grow) follows LSW theory: ${LSW_SOURCE.formula.replace('ω', 'omega').replace('γ', 'gamma').replace('∞', 'inf')}, giving omega = ${sig(omegaDay)} cubic metres per day at ${sig(tempC.at(-1), 4)} °C; the droplet volume grows linearly with time, which is zero-order rather than first-order. `
      + (kcPerDay === null ? 'Coalescence is not included (coalescencePerDay has no value). ' : `Coalescence is included as a first-order decay of the droplet count at ${sig(kcPerDay, 3)} per day, which conserves the total oil volume and so grows the cube of the radius at the same rate. `)
      + (frozenAtDay === null ? `After ${sig(tDays.at(-1), 4)} days the diameter is ${allNull(dy) ? 'not computable' : `${sig(dy.at(-1), 4)} nm`}.` : frozenWhy.en));
    endpoints.dropletNm = {
      t: [...tDays], y: dy, grade: allNull(dy) ? '—' : grade,
      limit: allNull(dy) ? null : (isNum(limit) ? limit : null),
      limitSource: allNull(dy) || !isNum(limit) ? null : DROPLET_LIMIT.text,
      sources: [LSW_SOURCE.text, ...(isNum(limit) ? [DROPLET_LIMIT.text] : [])],
      why: allNull(dy) ? bi(`${frozenWhy.zh}整趟從第一格就在 0 °C 以下，所以這個終點從頭到尾都算不出來。`, `${frozenWhy.en} The run is below 0 °C from its very first interval, so this endpoint cannot be computed at any point.`) : why,
    };
  }

  // ── 乳析位移 ──
  const creamMissing = [...(r0M === null ? ['r0Nm'] : []), ...creamKeysMissing, ...(gAt === null ? ['ctx.g'] : [])];
  if (creamMissing.length) {
    endpoints.creamMm = {
      t: [...tDays], y: tDays.map(() => null), grade: '空', gapKind: 'notFound', limit: null, limitSource: null, sources: [],
      why: bi(`乳析位移算不出來：${creamMissing.join('、')}沒有數字。${creamMissing.includes('ctx.g') ? '重力歷程要由呼叫端傳進來（地面 1、艙內約 1e-6）——不替使用者假設這一瓶放在哪裡。' : ''}`,
        `The creaming displacement cannot be computed: ${creamMissing.join(', ')} ${creamMissing.length > 1 ? 'have' : 'has'} no value. ${creamMissing.includes('ctx.g') ? 'The gravity history has to be supplied by the caller (1 on the ground, about 1e-6 in the cabin); this model does not assume where the vial is.' : ''}`),
    };
  } else {
    const cap = isNum(ctx.containerHeightMm) && ctx.containerHeightMm > 0 ? ctx.containerHeightMm : null;
    const raw = walk.map(y => (cap === null ? y[1] : Math.min(y[1], cap)));
    const cy = cut(raw);
    const gs = tDays.map((_, i) => gAt(i));
    const gLo = Math.min(...gs), gHi = Math.max(...gs);
    const fixedR = !lswReady || (omegaAt(tempC.at(-1)) === 0 && kcPerDay === null);
    const why = bi(
      `乳析（油滴上浮）照 Stokes 算：v＝2·Δρ·g·r²/(9·η)，跟重力成正比。這一趟走過 ${sig(gLo, 3)} 到 ${sig(gHi, 3)} 倍地球重力`
      + (gHi / Math.max(gLo, Number.MIN_VALUE) > 100 ? '（地面段跟在軌段差好幾個數量級：在軌道上這一條幾乎停住，動的是地面等待與落地之後那幾段）' : '')
      + `。${fixedR ? '油滴半徑當成不變（熟成算不出來或為 0），' : '半徑跟著歐士華熟成那一條一起長，'}`
      + (cap === null ? '沒有給容器高度，位移沒有封頂。' : `容器高度 ${sig(cap, 4)} 毫米，位移算到這裡就封頂（油滴已經浮到頂）。`)
      + (frozenAtDay === null ? `${sig(tDays.at(-1), 4)} 天後累計 ${allNull(cy) ? '算不出來' : `${sig(cy.at(-1), 4)} 毫米`}。` : frozenWhy.zh),
      `Creaming (droplets rising) follows Stokes' law: v = 2 x delta-rho x g x r^2 / (9 x eta), in direct proportion to gravity. This run spans ${sig(gLo, 3)} to ${sig(gHi, 3)} times Earth gravity`
      + (gHi / Math.max(gLo, Number.MIN_VALUE) > 100 ? ' (orders of magnitude between the ground legs and the orbital leg: in orbit this route all but stops, and what moves it is the ground wait and the time after landing)' : '')
      + `. ${fixedR ? 'The droplet radius is held constant, because ripening is either not computable or zero, ' : 'The radius grows along with the Ostwald ripening route, '}`
      + (cap === null ? 'and no container height was given, so the displacement is not capped. ' : `and with a container height of ${sig(cap, 4)} mm the displacement is capped there, the droplets having reached the top. `)
      + (frozenAtDay === null ? `After ${sig(tDays.at(-1), 4)} days it totals ${allNull(cy) ? 'an uncomputable amount' : `${sig(cy.at(-1), 4)} mm`}.` : frozenWhy.en));
    endpoints.creamMm = {
      t: [...tDays], y: cy, grade: allNull(cy) ? '—' : grade, limit: null, limitSource: null, sources: [],
      why: allNull(cy) ? bi(`${frozenWhy.zh}整趟從第一格就在 0 °C 以下，所以這個終點從頭到尾都算不出來。`, `${frozenWhy.en} The run is below 0 °C from its very first interval, so this endpoint cannot be computed at any point.`) : why,
    };
  }

  // ── 說明 ──
  const assumptions = [
    bi('化學降解與物理不穩定各算各的：這裡回三個終點，誰先碰到規格由 kinetics.firstToFail 挑，不是拿化學那一條代表整瓶。',
      'Chemical degradation and physical instability are computed separately: three endpoints are returned and kinetics.firstToFail picks whichever reaches its limit first, rather than letting the chemical route stand for the whole vial.'),
    bi('乳析跟重力成正比（Stokes），在軌道上約百萬分之一 g，所以幾乎停住；歐士華熟成不靠重力，在軌道上照常進行。',
      'Creaming is proportional to gravity (Stokes), and at about one millionth of g in orbit it all but stops; Ostwald ripening does not depend on gravity and proceeds as it would on the ground.'),
    bi('LSW 的三個前提：油相全是球形油滴、油滴之間的距離遠大於直徑（稀薄）、長大只靠油分子擴散。濃的乳劑實際會比算出來的快。',
      'LSW assumes three things: the oil phase consists solely of spherical droplets, the distance between neighbouring droplets is much larger than their diameter (a dilute dispersion), and growth is governed solely by diffusion of oil molecules. A concentrated emulsion ripens faster than this.'),
    bi('界面張力、擴散係數、溶解度、連續相黏度都當成不隨溫度變，只有 LSW 公式裡的絕對溫度 T 跟著歷程走。水的黏度在 4 °C 約是 25 °C 的 1.6 倍，所以冷藏那幾段的乳析實際上比算出來的慢。',
      'Interfacial tension, the diffusion coefficient, solubility and the viscosity of the continuous phase are all held constant with temperature; only the absolute temperature T inside the LSW expression follows the run. Water is about 1.6 times as viscous at 4 °C as at 25 °C, so creaming on the refrigerated legs is in reality slower than computed here.'),
    bi('沒有算的失效模式：凝聚（油滴聚成團但還沒合併）、懸液結塊搖不搖得散、粒徑分布的尾巴（美國藥典〈729〉的第二項要整條分布，這裡只有平均值）、發射的震動與加速度造成的機械破壞。',
      'Failure modes left out: flocculation (droplets clustering without merging), whether a caked suspension will redisperse, the tail of the size distribution (the second criterion of United States Pharmacopeia chapter 729 needs the whole distribution, and only the mean is computed here), and mechanical damage from launch vibration and acceleration.'),
  ];
  if (kcPerDay === null) assumptions.push(bi('聚結（兩顆油滴併成一顆）沒有算：coalescencePerDay 沒有數字。真實的乳劑同時在熟成與聚結，所以這裡的油滴直徑偏小。',
    'Coalescence (two droplets merging into one) is not included: coalescencePerDay has no value. A real emulsion ripens and coalesces at the same time, so the droplet diameter here is an underestimate.'));

  const out = result(KIND, endpoints, { assumptions, missing: [...missing] });
  return Object.freeze({
    ...out,
    extra: freeze({
      frozenAtDay,
      gRange: gAt === null ? null : [Math.min(...tDays.map((_, i) => gAt(i))), Math.max(...tDays.map((_, i) => gAt(i)))],
      containerHeightMm: isNum(ctx.containerHeightMm) ? ctx.containerHeightMm : null,
      omegaM3PerDayAtRef: lswReady ? ripeningRateM3PerS(params, omegaRefC) * SEC_PER_DAY : null,
      omegaRefTempC: lswReady ? omegaRefC : null,
    }),
  });
}

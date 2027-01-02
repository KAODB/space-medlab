// 蛋白質聚集與纖維化（data/prior.json 的 bio-aggregation）的非一級模型。
// 介面照 docs/非一級模型介面.md：匯出 KIND、SPEC、run(params, history, ctx)，回傳用 kinetics.js 的 result() 組。
// 純計算：只 import ./kinetics.js，不碰畫面、不連網、不讀檔；參數由呼叫端從 data/kin-nucleation.json 傳進來。
//
// 這一類有兩種相反的形狀，差別在是不是加速條件，本檔兩種都算得出來：
//   1. 「先平後爆」（lag）——誘導期裡幾乎量不到，晶核一出現就自我接力。這是攪動、酸性、高溫、加晶種量到的纖維化形狀，
//      也是 prior.json 的 mechanism 與 firstOrderNote 寫的那一種。兩步自催化（Finke–Watzky）。
//   2. 「先快後慢」（burst）——前幾個月比較快，之後慢下來。這是**靜置在 2–8 °C 的市售配方實際量到的形狀**，
//      跟第 1 種相反。恩博 5 °C 前幾個月 0.4%／年、12 個月以後 0.1%／年（Sci Rep 2021;11:20534）；
//      工業規模 IgG4 的 5 °C 第 0 到 1 個月速率是其後的 10 到 15 倍（mAbs 2026;18:2766671，全文）。
//
// 為什麼要分清楚：兩種形狀讓「拿前幾個月的斜率配一條一級反應再外推」往**相反方向**錯。
//   先平後爆 → 一級外推把平的那一段當成整段的速率 → 高估剩餘含量（firstOrderGapPct 為正）。
//   先快後慢 → 一級外推把爆發相當成整段的速率 → 高估聚集、低估剩餘含量（firstOrderGapPct 為負）。
// prior.json 的 firstOrderNote 只寫了前者（寫的時候還沒查到後者的文獻）。市售產品放 2–8 °C 實際是後者：
// mAbs 2026 那一篇把 24 個月的聚集高估超過 65%，11 個保留點有 10 個預測值比實測高。兩句話都會進 assumptions。
//
// 第三條路 steady：文獻只報「聚集體每月長幾個百分點」、沒有分相時的單速率特例（k2 ＝ 0）。
//
// 不准做的事：不設聚集體的規格上限（D2 的事）、不算次可見微粒（D4 的事）、不改 kinetics.js／prior.js／prior.json、
// 不借 prior.json 的 bio-aggregation 活化能中位數來換溫度（那五個是高溫聚集的表觀值，而且這一類的表觀活化能
// 是「各條平行路徑的溫度加權平均」、不是常數，見 mAbs 2026 的 Theoretical framework）。

import { result, integrate, DAYS_PER_MONTH, R_GAS } from './kinetics.js';

export const KIND = 'nucleation';

/** 算不算「同一個溫度」的容許帶（°C）。ICH Q1A(R2) §2.1.7.1 長期儲存條件是 25 °C ± 2；
 *  同一張表的冷藏是 5 °C ± 3，這裡一律取比較嚴的 ± 2。
 *  這是儲存條件的容許帶，不是「可以往外推幾度」的許可——後者 ICH 沒有給數字（見 src/extrap.js 的 temperatureReach）。 */
export const TEMP_BAND_C = 2;

const K0 = 273.15;

export const SPEC = {
  kind: KIND,
  params: [
    { name: 'lagDays', unit: '天', positive: true },                    // 誘導期
    { name: 'growthPerDay', unit: '每天', positive: true },             // 表觀成長速率 k_app
    { name: 'hmwPctPerMonth', unit: '百分點／月', positive: true },     // 單速率：聚集體每月長幾個百分點
    { name: 'hmwFastPctPerMonth', unit: '百分點／月', positive: true }, // 先快後慢的快相
    { name: 'hmwSlowPctPerMonth', unit: '百分點／月', positive: true }, // 先快後慢的慢相
    { name: 'fastPhaseMonths', unit: '月', positive: true },            // 快相持續幾個月（速率在第幾個月掉下來）
    { name: 'eaLagKJ', unit: 'kJ/mol', positive: false },               // 誘導期的活化能；這一類可以是負的，所以 positive 是 false
    { name: 'eaGrowthKJ', unit: 'kJ/mol', positive: false },            // 成長的表觀活化能；同上
  ],
};

// 三條路各自要哪些參數；排在前面的優先（兩組參數都有時用 lag，照分工方案第 2、3 步）
const ROUTES = [
  { path: 'lag', need: ['lagDays', 'growthPerDay'], needEa: ['eaLagKJ', 'eaGrowthKJ'] },
  { path: 'burst', need: ['hmwFastPctPerMonth', 'hmwSlowPctPerMonth', 'fastPhaseMonths'], needEa: ['eaGrowthKJ'] },
  { path: 'steady', need: ['hmwPctPerMonth'], needEa: ['eaGrowthKJ'] },
];
const ROUTE_NAME = {
  lag: { zh: '誘導期＋成長速率', en: 'an induction period plus a growth rate' },
  burst: { zh: '快相＋慢相＋快相長度', en: 'a fast rate, a slow rate and the length of the fast phase' },
  steady: { zh: '單一每月成長速率', en: 'a single monthly growth rate' },
};

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`nucleation：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => String(Number(x.toPrecision(n)));

/** 把速率常數從 fromC 換到 toC。kinetics.js 的 arrhenius() 擋住負的活化能，這一類的表觀活化能可以是負的，所以自己算一份。
 *  活化能為正時跟 arrhenius() 同值（test/nucleation.test.mjs 有對）。 */
export function rateAt(k, eaKJ, fromC, toC) {
  need(isNum(k) && k > 0, `rateAt：k 要是大於 0 的數字，收到 ${k}`);
  need(isNum(eaKJ), `rateAt：eaKJ 要是數字，收到 ${eaKJ}`);
  need(isNum(fromC) && isNum(toC), `rateAt：溫度要是數字，收到 ${fromC} 與 ${toC}`);
  return k * Math.exp(-eaKJ * 1000 / R_GAS * (1 / (toC + K0) - 1 / (fromC + K0)));
}

/** 誘導期與表觀成長速率 → 兩步自催化的 k1（成核）與 k2（自我接力），兩個都是每天。t50 是聚集到一半的天數 */
export function toRates({ lagDays, growthPerDay } = {}) {
  need(isNum(lagDays) && lagDays > 0, `toRates：lagDays 要是大於 0 的數字，收到 ${lagDays}`);
  need(isNum(growthPerDay) && growthPerDay > 0, `toRates：growthPerDay 要是大於 0 的數字，收到 ${growthPerDay}`);
  const kApp = growthPerDay, t50Days = lagDays + 2 / kApp, x = kApp * t50Days;
  // k1 = kApp / (1 + e^x)。x 很大時 e^x 會溢位，改用 e^(-x) 寫同一個式子
  const k1 = x > 700 ? kApp * Math.exp(-x) : kApp / (1 + Math.exp(x));
  return freeze({ k1, k2: kApp - k1, kApp, t50Days });
}

/** 反過來：k1、k2 → 誘導期與表觀成長速率 */
export function toLag({ k1, k2 } = {}) {
  need(isNum(k1) && k1 > 0, `toLag：k1 要是大於 0 的數字，收到 ${k1}`);
  need(isNum(k2) && k2 > 0, `toLag：k2 要是大於 0 的數字，收到 ${k2}`);
  const kApp = k1 + k2, t50Days = Math.log(kApp / k1 - 1) / kApp;
  return freeze({ lagDays: t50Days - 2 / kApp, growthPerDay: kApp, kApp, t50Days });
}

/**
 * 兩步自催化的解析解，B(0) ＝ 0：B(t) ＝ 1 − (1 + e^x) / (e^x + e^u)，u ＝ kApp·t、x ＝ kApp·t50。
 * 分子分母同除 e^max(x,u) 再算，u 或 x 很大時才不會溢位成 NaN。
 */
export function fwFraction(tDays, { kApp, t50Days }) {
  const x = kApp * t50Days, u = kApp * tDays, m = Math.max(x, u);
  return 1 - (Math.exp(-m) + Math.exp(x - m)) / (Math.exp(x - m) + Math.exp(u - m));
}

/** 每月幾個百分點 → 每天的一級速率常數（B 是 0 到 1 的比例，所以要除以 100） */
const kFromPct = pctPerMonth => pctPerMonth / 100 / DAYS_PER_MONTH;

/** 歷程的每一點都在 refTempC ± TEMP_BAND_C 以內？ */
const inBand = (history, refTempC) => history.tempC.every(T => Math.abs(T - refTempC) <= TEMP_BAND_C);

/**
 * 拿前 min(anchorDays, 歷程的一半) 天的曲線配一條一級反應（把 −ln(剩餘比例) 對 t 作過原點的最小平方），
 * 外推到最後一天，回「一級外推的剩餘含量減掉模型的剩餘含量」，單位是百分點。
 * 正＝一級外推高估剩餘含量（先平後爆會這樣）；負＝低估（先快後慢會這樣）。視窗裡沒有點就回 null。
 */
export function firstOrderGap(tDays, bFrac, b0, anchorDays) {
  const last = tDays.at(-1), w = Math.min(Number.isFinite(anchorDays) ? anchorDays : Infinity, last / 2);
  let st = 0, stt = 0;
  for (let i = 0; i < tDays.length; i++) {
    const t = tDays[i];
    if (t <= 0 || t > w) continue;
    const rem = (1 - bFrac[i]) / (1 - b0);
    if (!(rem > 0)) return null; // 視窗內就已經全部聚集，配不出一級速率
    st += t * -Math.log(rem);
    stt += t * t;
  }
  if (stt === 0) return null;
  const kFo = st / stt, bFo = 1 - (1 - b0) * Math.exp(-kFo * last);
  return 100 * (bFrac.at(-1) - bFo);
}

// ── 三條路各自怎麼算 ──

function runLag(p, history, b0, conv) {
  const r0 = toRates({ lagDays: p.lagDays, growthPerDay: p.growthPerDay });
  if (!conv && b0 === 0) return { b: history.tDays.map(t => fwFraction(t, r0)), lagDays: p.lagDays, t50Days: r0.t50Days, anchorDays: p.lagDays };
  // 有晶種或要換溫度：解 dB/dt ＝ (k1(T) + k2(T)·B)(1 − B)
  const at = T => {
    if (!conv) return r0;
    // 誘導期是時間、不是速率，所以換溫度時換的是 1/lagDays
    const lagT = 1 / rateAt(1 / p.lagDays, p.eaLagKJ, conv.fromC, T);
    return toRates({ lagDays: lagT, growthPerDay: rateAt(p.growthPerDay, p.eaGrowthKJ, conv.fromC, T) });
  };
  const b = integrate((y, T) => { const { k1, k2 } = at(T); return [(k1 + k2 * y[0]) * (1 - y[0])]; }, [b0], history).map(v => v[0]);
  return { b, lagDays: p.lagDays, t50Days: r0.t50Days, anchorDays: p.lagDays };
}

function runLinear(p, history, b0, conv, path) {
  const fastDays = path === 'burst' ? p.fastPhaseMonths * DAYS_PER_MONTH : Infinity;
  const kFast = kFromPct(path === 'burst' ? p.hmwFastPctPerMonth : p.hmwPctPerMonth);
  const kSlow = path === 'burst' ? kFromPct(p.hmwSlowPctPerMonth) : kFast;
  const kAtDay = t => (t < fastDays ? kFast : kSlow);
  let b;
  if (conv) {
    b = integrate((y, T, t) => [rateAt(kAtDay(t), p.eaGrowthKJ, conv.fromC, T) * (1 - y[0])], [b0], history).map(v => v[0]);
  } else {
    // 恆溫（或整趟都在容許帶裡）：∫k dt 算得出來，直接用指數解
    b = history.tDays.map(t => {
      const phi = kFast * Math.min(t, fastDays) + kSlow * Math.max(0, t - fastDays);
      return 1 - (1 - b0) * Math.exp(-phi);
    });
  }
  return { b, lagDays: null, t50Days: null, anchorDays: fastDays };
}

/** 標準回傳的三個終點欄位：聚集體與「還沒聚集的比例」 */
function endpointsFor(history, b, grade, why, sources) {
  const t = [...history.tDays];
  return {
    aggregate: { t, y: b.map(v => 100 * v), grade, limit: null, limitSource: null, why: why.aggregate, sources },
    assay: { t, y: b.map(v => 100 * (1 - v)), grade, limit: null, limitSource: null, why: why.assay, sources },
  };
}

function blankResult(history, why, missing, assumptions, gapKind = 'notFound') {
  const t = [...history.tDays], y = t.map(() => null);
  return freeze({
    ...result(KIND, {
      aggregate: { t, y, grade: '空', gapKind, limit: null, limitSource: null, why: why.aggregate, sources: [] },
      assay: { t, y: [...y], grade: '空', gapKind, limit: null, limitSource: null, why: why.assay, sources: [] },
    }, { assumptions, missing }),
    extra: freeze({ path: null, lagDays: null, t50Days: null, fastPhaseDays: null, firstOrderGapPct: null }),
  });
}

// ── 會跟著每一份結果走的幾句話 ──

const NOTE_DIRECTION = bi(
  '這一類有兩種相反的形狀：攪動、酸性、高溫或加晶種量到的是「先平後爆」（誘導期裡幾乎量不到，之後加速），'
  + '靜置在 2–8 °C 的市售配方量到的是「先快後慢」（前幾個月比較快，之後慢下來）。'
  + 'data/prior.json 的 firstOrderNote 只寫了前一種。真正放在 2–8 °C 的產品拿前幾個月的斜率配一條一級反應再外推，'
  + '是高估聚集、低估剩餘含量：工業規模 IgG4 的單一阿瑞尼士擬合把 24 個月的聚集高估超過 65%，'
  + '11 個保留的實測點有 10 個預測值比實測高（mAbs 2026;18:2766671，PMID 43076423，全文）。',
  'This class shows two opposite shapes. Under agitation, acidic pH, high temperature or seeding the shape is flat-then-burst: '
  + 'almost nothing is measurable during the induction period and the rate then accelerates. For a marketed formulation held undisturbed '
  + 'at 2-8 degC the shape is fast-then-slow: faster over the first few months and slower afterwards. The firstOrderNote in '
  + 'data/prior.json describes only the first of the two. For a product actually held at 2-8 degC, fitting a first-order reaction to the '
  + 'slope of the first few months and extrapolating over-predicts aggregation and under-estimates the remaining content: for an '
  + 'industrial-scale IgG4 a single Arrhenius fit over-predicted 24-month aggregation by more than 65%, and 10 of 11 held-out '
  + 'predictions were higher than the measured value (mAbs 2026;18:2766671, PMID 43076423, full text).');

const NOTE_BAND = refTempC => bi(
  `參數是 ${refTempC} °C 量到的。這一趟的溫度每一點都在 ${refTempC} ± ${TEMP_BAND_C} °C 以內，當成同一個溫度算，沒有往別的溫度外推。`
  + `容許帶取 ICH Q1A(R2) §2.1.7.1 長期儲存條件的 ± 2 °C（同一張表的冷藏是 ± 3，這裡取比較嚴的）。`,
  `The parameters were measured at ${refTempC} °C. Every point on this run lies within ${refTempC} +/- ${TEMP_BAND_C} °C, so it is treated as the `
  + `same temperature and nothing is extrapolated to another temperature. The band is the +/- 2 °C of the long-term storage condition in `
  + `ICH Q1A(R2) section 2.1.7.1; the refrigerated row of the same table allows +/- 3, and the stricter figure is used here.`);

const NOTE_EXTRAPOLATED = (refTempC, lo, hi) => bi(
  `參數是 ${refTempC} °C 量到的，這一趟走過 ${sig(lo, 4)} 到 ${sig(hi, 4)} °C，超出 ± ${TEMP_BAND_C} °C 的那幾格是拿活化能換算出來的，不是量到的。`
  + `這一類的表觀活化能是幾條平行路徑的溫度加權平均、不是常數（mAbs 2026;18:2766671，PMID 43076423，全文），換得越遠越不可靠。`,
  `The parameters were measured at ${refTempC} °C and this run spans ${sig(lo, 4)} to ${sig(hi, 4)} °C; every interval outside +/- ${TEMP_BAND_C} °C is `
  + `converted with an activation energy rather than measured. The apparent activation energy of this class is a temperature-weighted `
  + `average of several parallel pathways rather than a constant (mAbs 2026;18:2766671, PMID 43076423, full text), so the further the `
  + `conversion reaches the less it can be relied on.`);

const NOTE_NO_EA = bi(
  '沒有可用的聚集活化能可以換溫度。公開文獻裡找得到的有兩批：Sci Rep 2025;15:22355（PMID 40594607）那八筆是靜置玻璃瓶、'
  + '5 與 25 °C、放 36 個月，條件寫得最齊，唯一缺的是配方 pH——論文明寫配方是廠商的智慧財產、不能揭露；'
  + 'mAbs 2026;18:2766671（PMID 43076423）的低溫段每個配方都有值，但配方 pH 是 5.1 到 5.5，'
  + '而且那個值是跨過爆發相擬合出來的、論文自己標示它的大小比表面上看起來更不確定。兩批都沒有拿來換算。',
  'No usable aggregation activation energy is available for converting between temperatures. Two sets exist in the public literature. '
  + 'The eight entries in Sci Rep 2025;15:22355 (PMID 40594607) were measured in undisturbed glass vials at 5 and 25 degC over 36 months and '
  + 'are the most fully documented, the one missing condition being the formulation pH, which the paper states is the manufacturer\u2019s '
  + 'intellectual property and cannot be disclosed. mAbs 2026;18:2766671 (PMID 43076423) gives a low-temperature value for every formulation, '
  + 'but those formulations sit at pH 5.1 to 5.5 and the value is fitted across the early burst, its magnitude being flagged by the authors '
  + 'themselves as more uncertain than it looks. Neither set was used for any conversion.');

const NOTE_FREEZE = bi(
  '這一趟有降到 0 °C 以下的時候。結冰與解凍本身會直接誘發聚集，這個模型沒有算那一段，算出來的是偏低的。',
  'This run goes below 0 °C at some point. Freezing and thawing induce aggregation directly; that contribution is not included here, so the figures are low.');

const NOTE_SEED = f => bi(
  `起始就有 ${sig(f * 100, 3)}% 的聚集體當晶種，從那個點開始算。加晶種會讓誘導期縮短甚至整個消失（prior.json 的 mechanism）。`,
  `A seed of ${sig(f * 100, 3)}% aggregate is present at the start and the curve begins from there. Seeding shortens the induction period and can remove it altogether (see mechanism in prior.json).`);

const NOTE_FAST_FIXED = bi(
  '快相與慢相的分界固定在資料檔寫的月數，沒有隨溫度移動。實際上那個分界在冷的時候最晚、溫度升高會往前壓'
  + '（mAbs 2026;18:2766671：5 °C 落在第 1 個月、40 °C 不到 1 個月），所以比參考溫度高的那幾格，快相會被算得太長。',
  'The boundary between the fast and the slow phase is held at the number of months given in the data file and does not move with temperature. '
  + 'In reality that boundary is latest in the cold and compresses as the temperature rises (mAbs 2026;18:2766671 places it at month 1 at 5 degC '
  + 'and below one month at 40 degC), so for intervals above the reference temperature the fast phase is held for too long.');

/**
 * 算這一類的聚集。params 由 paramsFor(kin, 'bio-aggregation').values 給，任何必要參數是 null 就回 grade:'空'。
 * ctx：{ refTempC, prior, kin, meta, seedFraction }。seedFraction 是起始就有的晶種比例（0 到 1，預設 0）。
 * 回傳是標準結果再多一格 extra: { path, lagDays, t50Days, fastPhaseDays, firstOrderGapPct }。
 */
export function run(params, history, ctx = {}) {
  need(isObj(params), `run：params 要是參數物件，收到 ${JSON.stringify(params)}`);
  need(isObj(ctx), 'run：ctx 要是物件');
  // 歷程壞掉是呼叫端的錯，不是「查不到數字」，所以這裡擋下來並說是哪一個陣列——
  // 不擋的話錯誤會從 integrate 或 result 裡面冒出來，看不出是誰給錯的
  need(isObj(history), 'run：history 要是 historyOf() 或 constantHistory() 的回傳值');
  for (const name of ['tDays', 'tempC', 'minC', 'maxC']) {
    need(Array.isArray(history[name]) && history[name].length >= 2 && history[name].every(isNum),
      `run：history.${name} 要是至少 2 點的數字陣列，收到 ${JSON.stringify(history[name])?.slice(0, 60)}`);
    need(history[name].length === history.tDays.length, `run：history.${name} 有 ${history[name].length} 點，tDays 有 ${history.tDays.length} 點，四個陣列要等長`);
  }
  const seed = ctx.seedFraction ?? 0;
  need(isNum(seed) && seed >= 0 && seed < 1, `run：ctx.seedFraction 要是 0 以上、小於 1 的數字，收到 ${ctx.seedFraction}`);
  const p = Object.fromEntries(SPEC.params.map(s => [s.name, isNum(params[s.name]) ? params[s.name] : null]));
  const refTempC = isNum(ctx.refTempC) ? ctx.refTempC : null;
  const sources = (Array.isArray(ctx.prior?.sources) ? ctx.prior.sources : []).map(s => (typeof s === 'string' ? s : s?.text)).filter(x => typeof x === 'string' && x.trim() !== '');
  const assumptions = [NOTE_DIRECTION];
  if (history?.minC?.some?.(v => v < 0)) assumptions.push(NOTE_FREEZE);
  if (seed > 0) assumptions.push(NOTE_SEED(seed));

  // 哪一條路走得通。都走不通就回「空」，missing 列出最接近走得通的那一條還缺什麼
  const ready = ROUTES.filter(r => r.need.every(k => p[k] !== null));
  if (ready.length === 0) {
    const short = ROUTES.map(r => ({ ...r, gap: r.need.filter(k => p[k] === null) })).sort((a, b) => a.gap.length - b.gap.length)[0];
    const lines = ROUTES.map(r => {
      const gap = r.need.filter(k => p[k] === null);
      return { zh: `${ROUTE_NAME[r.path].zh}（缺 ${gap.join('、')}）`, en: `${ROUTE_NAME[r.path].en} (missing ${gap.join(', ')})` };
    });
    const why = bi(
      `聚集算不出來：三條路的參數都不齊——${lines.map(l => l.zh).join('；')}。任何一條的參數齊了就算得出來。`,
      `Aggregation cannot be computed: none of the three routes has its parameters. ${lines.map(l => l.en).join('; ')}. Any one complete route is enough.`);
    return blankResult(history, { aggregate: why, assay: why }, short.gap, assumptions);
  }
  const route = ready[0], path = route.path;

  if (refTempC === null) {
    const why = bi(
      '聚集算不出來：資料檔沒有寫這一類的參數是在哪一個溫度量的，不知道這一趟算不算同一個溫度。',
      'Aggregation cannot be computed: the data file does not say at which temperature this class\u2019s parameters were measured, so it is not known whether this run is at the same temperature.');
    return blankResult(history, { aggregate: why, assay: why }, ['refTempC'], assumptions);
  }

  // 溫度：在容許帶裡就用解析解，超出去就要有活化能才換得過去
  const band = inBand(history, refTempC);
  const lo = Math.min(...history.tempC), hi = Math.max(...history.tempC);
  let conv = null;
  if (!band) {
    const noEa = route.needEa.filter(k => p[k] === null);
    if (noEa.length) {
      const why = bi(
        `沒有這個溫度的參數：參數是 ${refTempC} °C 量到的，這一趟走過 ${sig(lo, 4)} 到 ${sig(hi, 4)} °C，超出 ± ${TEMP_BAND_C} °C。`
        + `這一類不能拿阿瑞尼士硬換——同一個蛋白在最穩溫度兩側會沿著同一個機轉往兩邊走，表觀活化能在兩側不同、甚至是負的，`
        + `而且它是幾條平行路徑的溫度加權平均、不是常數。缺 ${noEa.join('、')}。`,
        `There is no parameter for this temperature: the parameters were measured at ${refTempC} °C and this run spans ${sig(lo, 4)} to ${sig(hi, 4)} °C, `
        + `outside +/- ${TEMP_BAND_C} °C. Arrhenius must not be forced on this class: the same protein aggregates by the same mechanism on both sides of its `
        + `temperature of maximum stability, so the apparent activation energy differs on the two sides and can even be negative, and it is a `
        + `temperature-weighted average of several parallel pathways rather than a constant. Missing ${noEa.join(', ')}.`);
      return blankResult(history, { aggregate: why, assay: why }, noEa, [...assumptions, NOTE_NO_EA]);
    }
    conv = { fromC: refTempC };
    assumptions.push(NOTE_EXTRAPOLATED(refTempC, lo, hi));
  } else {
    assumptions.push(NOTE_BAND(refTempC));
  }
  if (path === 'burst') assumptions.push(NOTE_FAST_FIXED);

  const out = path === 'lag' ? runLag(p, history, seed, conv) : runLinear(p, history, seed, conv, path);
  const b = out.b.map(v => Math.min(1, Math.max(0, v)));
  const lastPct = 100 * b.at(-1);
  const gapPct = firstOrderGap(history.tDays, b, seed, out.anchorDays);
  const days = sig(history.tDays.at(-1), 4);

  // 每一條路只組自己那一句：三句都組的話，沒走到的那兩句會去讀 null 的參數
  const how = path === 'lag'
    ? bi(`誘導期 ${sig(p.lagDays, 4)} 天、表觀成長速率每天 ${sig(p.growthPerDay, 3)}，用兩步自催化（成核＋自我接力）算`,
      `an induction period of ${sig(p.lagDays, 4)} days and an apparent growth rate of ${sig(p.growthPerDay, 3)} per day, computed with a two-step autocatalytic model (nucleation plus self-propagation)`)
    : path === 'burst'
      ? bi(`前 ${sig(p.fastPhaseMonths, 3)} 個月每月長 ${sig(p.hmwFastPctPerMonth, 3)} 個百分點、之後每月 ${sig(p.hmwSlowPctPerMonth, 3)} 個百分點，先快後慢兩段算`,
        `${sig(p.hmwFastPctPerMonth, 3)} percentage points per month for the first ${sig(p.fastPhaseMonths, 3)} months and ${sig(p.hmwSlowPctPerMonth, 3)} per month afterwards, computed as a fast phase followed by a slow one`)
      : bi(`每月長 ${sig(p.hmwPctPerMonth, 3)} 個百分點的單一速率算（沒有分相的特例）`,
        `a single rate of ${sig(p.hmwPctPerMonth, 3)} percentage points per month, the special case with no separate phases`);
  const gapLine = gapPct === null ? { zh: '', en: '' } : gapPct >= 0
    ? { zh: `拿前段曲線配一條一級反應再外推到第 ${days} 天，會把剩餘含量高估 ${sig(gapPct, 3)} 個百分點。`,
      en: ` Fitting a first-order reaction to the early part of this curve and extrapolating to day ${days} would over-estimate the remaining content by ${sig(gapPct, 3)} percentage points.` }
    : { zh: `拿前段曲線配一條一級反應再外推到第 ${days} 天，會把剩餘含量低估 ${sig(-gapPct, 3)} 個百分點（高估聚集）。`,
      en: ` Fitting a first-order reaction to the early part of this curve and extrapolating to day ${days} would under-estimate the remaining content by ${sig(-gapPct, 3)} percentage points, i.e. over-predict aggregation.` };

  const why = {
    aggregate: bi(`照${how.zh}，第 ${days} 天聚集體 ${sig(lastPct, 3)}%。${gapLine.zh}`,
      `Computed from ${how.en}, giving ${sig(lastPct, 3)}% aggregate at day ${days}.${gapLine.en}`),
    assay: bi(`這一列是「還沒聚集的比例」，不是化學上的剩餘含量：分子本身沒有變，只是黏成了聚集體。`
      + `照${how.zh}，第 ${days} 天還沒聚集的是 ${sig(100 - lastPct, 4)}%。`,
      `This row is the fraction not yet aggregated rather than a chemical assay: the molecules themselves are unchanged and have only stuck together. `
      + `Computed from ${how.en}, leaving ${sig(100 - lastPct, 4)}% not yet aggregated at day ${days}.`),
  };

  return freeze({
    ...result(KIND, endpointsFor(history, b, '理', why, sources), { assumptions, missing: [] }),
    extra: freeze({
      path,
      lagDays: out.lagDays,
      t50Days: out.t50Days,
      fastPhaseDays: Number.isFinite(out.anchorDays) && path === 'burst' ? out.anchorDays : null,
      firstOrderGapPct: gapPct,
    }),
  });
}

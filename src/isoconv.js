// 等轉化率法（isoconversional／model-free kinetics）：不預設反應機制，對每一個轉化程度 α 各求一個活化能。
// 吃的是使用者自己的安定性試驗表（跟 src/fit.js 同一份 points），但算法完全不同：
// fit.js 先假設「一級反應」再擬合兩個參數；這一支一個 f(α) 都不假設，只用「同一個 α 在不同溫度各花多久」。
// 純計算：不 import 畫面、不連網、不讀檔，資料由呼叫端傳進來；回傳的物件一律凍結。
//
// ── 為什麼要有這一支 ──
// Ea 隨 α 變這件事本身就是資訊：常數 ⇒ 看不出機制在換；變動 ⇒ 機制在換（不只一個步驟在跑）。
// 引擎原本只會一級，這一輪卻已經撞到三種形狀（先平後爆、先快後慢、時間平方根），所以需要一個
// 「不先押一個形狀」的讀法，用來判斷那張表到底配不配得上一級反應，以及配不上的話是哪一段在變。
//
// ── 哪幾個方法適用於等溫資料，哪幾個不適用（這一節是整支的前提，改之前先讀 docs/等轉化率法.md）──
// 我們的資料是**等溫**的（藥放在固定溫度、隔一陣子抽一次），不是熱分析的等速升溫。所以：
//   ✅ 等溫積分式（本檔的主力）：同一個 α 下 ln t 對 1/T 是直線，斜率＝Ea/R。
//      Materials 2020;13:4507 的式 (5)(6)：F(x_a) ＝ k_i(T_i)·t_i，取對數得 ln t_i ＝ Ea/(R·T) ＋ B。
//      J Phys Chem B 2026;130:1716-1723 的式 (1) 寫成 E_R ＝ k_B·[∂ ln t_R / ∂T⁻¹]_R，同一條。
//      等溫時溫度積分 ∫exp(−Ea/RT)dt 就是 exp(−Ea/RT)·t，**沒有任何近似**——這是它比下面兩支乾淨的地方。
//   ✅ Friedman 微分式：ln(dα/dt)_α ＝ ln[A_α·f(α)] − Ea_α/(R·T_α)（Molecules 2021;26:3077 式 (3)）。
//      對任何溫度歷程都成立，等溫也算得下去。但它要 dα/dt，在只有五到七個時間點的安定性表上
//      等於拿相鄰兩點相減，分析本身的誤差會被放大，所以本檔只拿它當**旁證**，不拿它當主要答案。
//   ✅ Vyazovkin 進階積分法：Φ(E_α) ＝ ΣᵢΣⱼ≠ᵢ J[E_α,Tᵢ(t_α)]／J[E_α,Tⱼ(t_α)]，
//      J[E_α,Tᵢ(t_α)] ＝ ∫_{t_α−Δα}^{t_α} exp[−E_α/(R·Tᵢ(t))]dt（Materials 2020;13:4507 式 (21)(22)）。
//      Tᵢ(t) 是任意的時間函數——**變動溫度歷程就是靠這一條接得起來**，本檔的預測走的正是它。
//   ❌ Kissinger–Akahira–Sunose（KAS）：ln(β/T²) ＝ −Ea/(R·T) ＋ const（同上式 (19)）。
//   ❌ Ozawa–Flynn–Wall（OFW／FWO）：ln β ＝ ln[A·Ea/(R·g(α))] − 5.331 − 1.052·Ea/(R·T)（同上式 (17)，Doyle 近似）。
//      這兩支的 β ＝ dT/dt 是等速升溫的升溫速率。等溫時 β ＝ 0，ln(β/T²) 與 ln β 都沒有定義：
//      **不是誤差大，是根本代不進去**。那兩條式子整條的存在理由就是去近似「線性升溫的溫度積分」，
//      等溫時那個積分有閉式解，近似式無事可做。所以本檔不實作、也不提供它們，不是少做。
//
// ── 本檔為什麼不照 docs/非一級模型介面.md 的 run(params, history, ctx) 簽名 ──
// 那個簽名的 params 是「一組純數字」（由 paramsFor 從 data/kin-<模型>.json 取出來）。本檔的輸入是
// 一整張多溫度多時間點的量測表，壓不成幾個純數字；而且它不在 CLASS_MODEL 裡，project() 永遠不會派到它。
// 它的位置跟 src/fit.js 一樣：吃使用者自己的表、回一份診斷。所以入口照 fit.js 的寫法（isoconversionalEa(points, opts)），
// 輸出照 F0 的標準形狀（projectIsoconversional 回 result() 組出來的那一份）。硬湊一個收不到資料的 run 比較糟。
//
// ── 沒有 data/kin-isoconv.json ──
// 這一支沒有引進任何「某個藥、某一類」的文獻數字：Ea(α) 整條都是使用者那張表自己算出來的。
// 檔裡只有判讀門檻（10%／20%、α 取點、幾個溫度才夠），那是**判讀規矩**不是量到的物理量，
// 套不進 loadKin 的形狀（per-class 參數＋幾何平均對帳）。門檻的出處寫在 ISOCONV_LIMITS 與 ISOCONV_SOURCES。
import { R_GAS, result, arrhenius } from './kinetics.js';
import { tQuantile } from './fit.js';

const KELVIN = 273.15;
const MAX_PCT = 110;            // 跟 fit.js、stabin.js 同一個上限：量測值容許超過 100 一點（分析本身的誤差）

export const KIND = 'isoconversional';

// ── 出處 ──
// 每一筆的 PMID 都用 esummary 對過標題、期刊、年、卷、頁；沒有 PMID 的用 Crossref 對過 DOI 的標題、期刊、年、卷、頁。
// 對不起來的一律不收（這個專案出過填錯 PMID 的事故）。
export const ISOCONV_SOURCES = Object.freeze({
  // 讀到全文、本檔的式子是從這三篇抄的
  lifetime: 'Materials (Basel) 2020;13:4507，doi 10.3390/ma13204507（PMID 33053659，全文式 (5)(6)(15)(17)(19)(20)(21)(22)）',
  preexp: 'Molecules 2021;26:3077，doi 10.3390/molecules26113077（PMID 34063956，全文式 (1)(2)(3)）',
  aging: 'J Phys Chem B 2026;130:1716-1723，doi 10.1021/acs.jpcb.5c07109（PMID 41582450，全文式 (1) 與方法段的 α 取點）',
  flaws: 'J Therm Anal Calorim 2022;147:10083-10088，doi 10.1007/s10973-022-11436-y（PMID 35813001，全文）',
  // 原始方法論文：只對過 Crossref 的書目，沒有讀到全文（出版社的 robots.txt 全擋，沒有繞）
  friedman: 'J Polym Sci Part C 1964;6:183-195，doi 10.1002/polc.5070060121',
  ozawa: 'Bull Chem Soc Jpn 1965;38:1881-1886，doi 10.1246/bcsj.38.1881',
  flynnWall: 'J Polym Sci B Polym Lett 1966;4:323-328，doi 10.1002/pol.1966.110040504',
  advanced: 'J Comput Chem 2001;22:178-183，doi 10.1002/1096-987X(20010130)22:2<178::AID-JCC5>3.0.CO;2-#',
  ictac2011: 'Thermochim Acta 2011;520:1-19，doi 10.1016/j.tca.2011.03.034',
  ictac2020: 'Thermochim Acta 2020;689:178597，doi 10.1016/j.tca.2020.178597',
  predictions: 'Thermochim Acta 2021;697:178855，doi 10.1016/j.tca.2020.178855',
});

// ── 判讀門檻 ──
// spreadSingle／spreadMulti：Molecules 2021;26:3077 逐字寫「Variation in E_α can be ruled as insignificant if within
//   the range α = 0.1–0.9 the difference between the maximum and minimum value of E_α is less than 10–20% of the
//   average E_α value」，該文把這一條歸給 ICTAC 2020 的建議（Thermochim Acta 2020;689:178597）。
//   那一份原文沒有讀到（Elsevier 的 robots.txt 是 Disallow: /，沒有爬），所以這裡記的是「在 Molecules 那一篇讀到的」。
// criterionAlphaLo／Hi：同一句話裡的 α 範圍。**我們的資料通常到不了 0.1**，見 ISOCONV_LIMITS.note 與 docs。
// gridN：J Phys Chem B 2026;130:1716-1723 的方法段用「spaced at intervals of ≈0.05」；
//   Materials 2020;13:4507 式 (22) 下方寫「α varies from Δα to (1 − Δα) with a step Δα = m⁻¹」。
//   本檔不用固定 0.05（理由見 alphaWindow 那一段的註解），改成在實際蓋得到的 α 區間裡切 gridN 段。
// minTempsForSlope／minTempsForCi／minTempsAdvised：J Therm Anal Calorim 2022;147:10083-10088 逐字寫
//   「the least number of independent measurements should be three. … in the case of isoconversional methods with
//   two adjustable parameters, the minimum number of heating rates should be five」。
// sigFigs：同一篇逐字寫「the standard error of the activation energy is between 5 and 10% which corresponds to
//   two or three significant figures」。
export const ISOCONV_LIMITS = Object.freeze({
  spreadSingle: 0.10,
  spreadMulti: 0.20,
  criterionAlphaLo: 0.1,
  criterionAlphaHi: 0.9,
  gridN: 9,
  minAlphaSpan: 0.01,      // 蓋得到的 α 區間窄到這個以下就不算了（1% 的降解量在分析誤差裡分不出來）
  minTempsForSlope: 2,     // 兩個溫度才有斜率
  minTempsForCi: 3,        // 三個溫度才有自由度，才給得出信賴區間
  minTempsAdvised: 5,
  sigFigs: 3,
  maxPct: MAX_PCT,
  gasConstant: R_GAS,
});

// ── 方法登記表：哪幾支適用、哪幾支不適用，以及為什麼 ──
export const METHODS = Object.freeze([
  {
    id: 'isothermalIntegral', applies: true, role: 'primary', source: ISOCONV_SOURCES.lifetime,
    name: { zh: '等溫積分式（同一個 α 下 ln t 對 1/T）', en: 'Isothermal integral form (ln t against 1/T at fixed alpha)' },
    why: {
      zh: '等溫下 F(α) ＝ k(T)·t，取對數就是 ln t ＝ Ea/(R·T) ＋ B，同一個 α 下斜率就是 Ea/R。溫度積分在等溫時有閉式解，所以這一條完全沒有近似。本檔的主力。',
      en: 'Under isothermal conditions F(alpha) = k(T) t, whose logarithm is ln t = Ea/(R T) + B, so at a fixed alpha the slope is Ea/R. The temperature integral has a closed form at constant temperature, so this relation carries no approximation at all. It is the primary estimator here.',
    },
  },
  {
    id: 'advancedIntegral', applies: true, role: 'prediction', source: ISOCONV_SOURCES.advanced,
    name: { zh: 'Vyazovkin 進階積分法（逐段積分）', en: 'Vyazovkin advanced integral method (segment by segment)' },
    why: {
      zh: 'J[Ea,T(t)] ＝ ∫exp[−Ea/(R·T(t))]dt 裡的 T(t) 是任意的時間函數，所以變動溫度歷程也接得起來——引擎吃的就是變動溫度，預測走的是這一條。積分逐段做（每一段用自己那一段的 Ea），避開「Ea 會變時整段積分不成立」那個問題。',
      en: 'In J[Ea,T(t)] = integral of exp[-Ea/(R T(t))] dt the temperature is an arbitrary function of time, so an arbitrary thermal history fits straight in. The engine feeds exactly such a history, and the projection here follows this route. The integration is done segment by segment, each with its own activation energy, which avoids the failure of integrating across a range over which the activation energy changes.',
    },
  },
  {
    id: 'friedman', applies: true, role: 'crossCheck', source: ISOCONV_SOURCES.friedman,
    name: { zh: 'Friedman 微分式', en: 'Friedman differential method' },
    why: {
      zh: 'ln(dα/dt)_α ＝ ln[A_α·f(α)] − Ea_α/(R·T_α)，對任何溫度歷程都成立，等溫也算得下去、也沒有近似。但它要 dα/dt；安定性表只有五到七個時間點，拿相鄰兩點相減會把分析誤差放大好幾倍，所以這裡只當旁證，不當答案。',
      en: 'ln(d alpha/dt) at fixed alpha equals ln[A f(alpha)] minus Ea/(R T), which holds for any thermal history, isothermal included, and carries no approximation either. It does however need the rate itself, and a stability table has only five to seven time points, so differencing neighbours magnifies the analytical error several times over. It is kept here as corroboration rather than as the answer.',
    },
  },
  {
    id: 'kas', applies: false, role: null, source: ISOCONV_SOURCES.lifetime,
    name: { zh: 'Kissinger–Akahira–Sunose（KAS）', en: 'Kissinger-Akahira-Sunose (KAS)' },
    why: {
      zh: 'ln(β/T²) ＝ −Ea/(R·T) ＋ const 裡的 β ＝ dT/dt 是等速升溫的升溫速率。等溫時 β ＝ 0，ln(β/T²) 沒有定義，代不進去。這不是誤差大小的問題，是這條式子要的那個量我們的試驗裡不存在。',
      en: 'In ln(beta/T squared) = -Ea/(R T) + const the beta is the constant heating rate dT/dt. Under isothermal conditions beta is zero, ln(beta/T squared) is undefined, and nothing can be substituted in. This is not a question of how large the error is: the quantity the relation needs does not exist in this kind of trial.',
    },
  },
  {
    id: 'ozawaFlynnWall', applies: false, role: null, source: ISOCONV_SOURCES.flynnWall,
    name: { zh: 'Ozawa–Flynn–Wall（OFW／FWO）', en: 'Ozawa-Flynn-Wall (OFW/FWO)' },
    why: {
      zh: 'ln β ＝ ln[A·Ea/(R·g(α))] − 5.331 − 1.052·Ea/(R·T) 同樣要升溫速率 β，等溫時代不進去。那兩個常數來自 Doyle 對「線性升溫的溫度積分」的近似；等溫時那個積分本來就有閉式解，近似式無事可做。',
      en: 'ln beta = ln[A Ea/(R g(alpha))] - 5.331 - 1.052 Ea/(R T) needs the same heating rate, which an isothermal trial does not have. Those two constants come from Doyle approximating the temperature integral of a linear ramp; at constant temperature that integral already has a closed form and the approximation has nothing to do.',
    },
  },
]);

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = msg => { throw new Error(`isoconv：${msg}`); };
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sum = a => a.reduce((x, y) => x + y, 0);
const mean = a => sum(a) / a.length;
const sig = (x, n = 3) => (isNum(x) ? String(Number(x.toPrecision(n))) : '—');
const key9 = x => Number(x.toFixed(9)); // 分組用的鍵：浮點誤差不該讓同一個溫度變成兩組（同 fit.js）

// ── 最小平方：y ＝ intercept ＋ slope·x ──
// 自己寫而不借 fit.js 的 lm()：那一支是非線性的 Levenberg–Marquardt，這裡要的是一條直線的斜率、截距與
// 預測點的標準誤，閉式解算得出來，而且要得到 Sxx 才給得出「在 1/T* 這一點上」的預測區間。
function ols(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  const mx = mean(xs), my = mean(ys);
  const sxx = sum(xs.map(x => (x - mx) ** 2));
  if (!(sxx > 0)) return null; // 每一點都是同一個溫度：斜率不存在
  const slope = sum(xs.map((x, i) => (x - mx) * (ys[i] - my))) / sxx;
  const intercept = my - slope * mx;
  const rss = sum(ys.map((y, i) => (y - (intercept + slope * xs[i])) ** 2));
  const df = n - 2;
  const s2 = df > 0 ? rss / df : null;
  return { n, df, slope, intercept, mx, sxx, rss, s2, sResid: s2 === null ? null : Math.sqrt(s2), seSlope: s2 === null ? null : Math.sqrt(s2 / sxx) };
}

/** 一條直線在 x 這一點上的 95% 區間（平均反應的區間：s·√(1/n ＋ (x−x̄)²/Sxx)）。自由度 0 就回 null，不給假的區間 */
function predict95(f, x) {
  const at = f.intercept + f.slope * x;
  if (f.s2 === null || f.df <= 0) return { at, lo: null, hi: null, se: null };
  const se = f.sResid * Math.sqrt(1 / f.n + (x - f.mx) ** 2 / f.sxx);
  const t = tQuantile(0.975, f.df);
  return { at, lo: at - t * se, hi: at + t * se, se };
}

/**
 * 某個溫度下，第一次到達 α 是第幾天（線性內插）。
 * 只內插、不外推：α 比這個溫度量到的最大值還大，就回 null——那一段根本沒有量到，不准補。
 * 用「第一次到達」而不是最後一次：問的是「花多久才到這個程度」，量測有雜訊、曲線上上下下時，
 * 第一次穿過才是那個問題的答案。
 */
function timeToAlpha(rows, level) {
  for (let i = 0; i < rows.length; i++) {
    const { days, alpha } = rows[i];
    if (alpha < level) continue;
    if (i === 0) return days === 0 && level <= 0 ? 0 : (alpha === level ? days : null); // 第一點就已經超過：中間那一段沒有量到
    const a = rows[i - 1], b = rows[i];
    if (a.alpha === b.alpha) return b.days;
    return a.days + (b.days - a.days) * (level - a.alpha) / (b.alpha - a.alpha);
  }
  return null;
}

/** 某個溫度下，α 這一點上的 dα/dt（用跨過這一點那兩個量測點的割線）。Friedman 要的就是這個 */
function rateAtAlpha(rows, level) {
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    if (b.alpha < level) continue;
    if (a.alpha > level) return null;
    const dt = b.days - a.days;
    return dt > 0 ? (b.alpha - a.alpha) / dt : null;
  }
  return null;
}

/**
 * 一張安定性試驗表 → 每一個 α 的活化能 Ea(α)，附 95% 信賴區間，與「機制有沒有在換」的判讀。
 *
 * points 跟 src/fit.js 的 fitStability 同一份：[{ tempC, days, remainingPct, batch }]。
 * 轉化程度 α ＝ 1 − 剩餘含量/100（降解掉的比例）。
 *
 * 回傳 { levels, verdict, alphaWindow, temps, issues, why, … }；算不出來時 levels 是空陣列、
 * verdict.kind 是 'cannot'，不 throw（throw 會讓整份報告掉一塊）。
 */
export function isoconversionalEa(points, {
  gasConstant = R_GAS,
  gridN = ISOCONV_LIMITS.gridN,
  minAlphaSpan = ISOCONV_LIMITS.minAlphaSpan,
  refTempC = null,
} = {}) {
  if (!Array.isArray(points)) fail(`points 要是一個陣列，收到 ${isObj(points) ? '一個物件' : points}`);
  if (!(isNum(gasConstant) && gasConstant > 0)) fail(`gasConstant 要大於 0，收到 ${gasConstant}`);
  if (!(Number.isInteger(gridN) && gridN >= 2)) fail(`gridN 要是 2 以上的整數，收到 ${gridN}`);
  if (!(isNum(minAlphaSpan) && minAlphaSpan > 0)) fail(`minAlphaSpan 要大於 0，收到 ${minAlphaSpan}`);
  if (refTempC !== null && !isNum(refTempC)) fail(`refTempC 要是數字或 null，收到 ${refTempC}`);
  if (points.length < 2) fail(`至少要兩個量測點，收到 ${points.length} 個`);

  const pts = points.map((p, i) => {
    const where = `第 ${i + 1} 個點`;
    if (!isObj(p)) fail(`${where}要是一個物件，收到 ${Array.isArray(p) ? '一個陣列' : p}`);
    if (!isNum(p.tempC) || p.tempC <= -KELVIN) fail(`${where}的 tempC 要高於絕對零度（−273.15 °C），收到 ${p.tempC}`);
    if (!isNum(p.days) || p.days < 0) fail(`${where}的 days 要是 0 或正數，收到 ${p.days}`);
    if (!isNum(p.remainingPct) || p.remainingPct <= 0 || p.remainingPct > MAX_PCT) fail(`${where}的 remainingPct 要大於 0、不超過 ${MAX_PCT}，收到 ${p.remainingPct}`);
    return { tempC: p.tempC, days: p.days, remainingPct: p.remainingPct, tempK: p.tempC + KELVIN, alpha: 1 - p.remainingPct / 100 };
  });

  const issues = [], note = (zh, en) => { issues.push(bi(zh, en)); };

  // ── 照溫度分組 ──
  const tempKeys = [...new Set(pts.map(q => key9(q.tempC)))].sort((a, b) => a - b);
  const groups = tempKeys.map(T => {
    const rows = pts.filter(q => key9(q.tempC) === T).sort((a, b) => a.days - b.days);
    const alphas = rows.map(r => r.alpha);
    return { tempC: T, tempK: T + KELVIN, rows, n: rows.length, alphaLo: Math.min(...alphas), alphaHi: Math.max(...alphas) };
  });
  const refC = refTempC === null ? tempKeys[0] : refTempC;

  // 量測值上上下下（含量比前一次還高）的溫度：內插「第一次到達」還是算得出來，但要講一聲
  const wobbly = groups.filter(g => g.rows.some((r, i) => i > 0 && r.alpha < g.rows[i - 1].alpha - 1e-12));
  if (wobbly.length) {
    note(`有 ${wobbly.length} 個溫度（${wobbly.map(g => sig(g.tempC)).join('、')} °C）的含量不是一路往下掉，中間有比前一次高的點。取「第一次到達那個程度」的時間照樣算得出來，但那幾格的 Ea 會比別格抖。`,
      `At ${wobbly.length} temperature(s) (${wobbly.map(g => sig(g.tempC)).join(', ')} °C) the content does not fall monotonically and a later reading comes out above an earlier one. Taking the first crossing of each level still yields a time, but the activation energy at those levels is noisier than elsewhere.`);
  }

  const blank = (kind, whyBi) => freeze({
    version: KIND, gasConstant, refTempC: refC, gridN,
    temps: tempKeys, nTemps: tempKeys.length, nPoints: pts.length,
    alphaWindow: null, levels: [], spread: null,
    verdict: { kind, spread: null, basis: null, reachesCriterion: false, why: whyBi },
    minTempC: tempKeys[0], maxTempC: tempKeys[tempKeys.length - 1],
    issues, why: whyBi,
  });

  if (tempKeys.length < ISOCONV_LIMITS.minTempsForSlope) {
    return blank('cannot', bi(
      `只量了一個溫度（${sig(tempKeys[0])} °C）。等轉化率法是拿「同一個 α 在不同溫度各花多久」比出活化能，一個溫度比不出任何東西——這不是數字不夠精確，是這個方法的前提不成立。`,
      `Only one temperature was measured (${sig(tempKeys[0])} °C). An isoconversional method compares how long the same alpha takes at different temperatures, and one temperature supports no comparison at all: this is not a matter of precision but of the method's premise not holding.`));
  }
  if (tempKeys.length < ISOCONV_LIMITS.minTempsAdvised) {
    note(`只有 ${tempKeys.length} 個溫度。每一個 α 都要配一條兩個參數的直線，參考做法建議至少 ${ISOCONV_LIMITS.minTempsAdvised} 個獨立的溫度（${ISOCONV_SOURCES.flaws}）；${tempKeys.length} 個算得出來，但區間會寬。`,
      `Only ${tempKeys.length} temperatures are present. Every alpha is fitted with a two-parameter straight line, and the reference guidance asks for at least ${ISOCONV_LIMITS.minTempsAdvised} independent temperatures (Journal of Thermal Analysis and Calorimetry 2022;147:10083-10088). ${tempKeys.length} still yields numbers, but the intervals come out wide.`);
  }

  // ── α 的共同區間 ──
  // 等轉化率法要「同一個 α」在每一個溫度都量到，所以能用的是各溫度 α 範圍的**交集**，
  // 上界由最慢（最冷）那個溫度決定。安定性表常常是 40 °C 掉到 α ＝ 0.12、25 °C 只掉到 0.02，
  // 交集就只有 0 到 0.02——所以這裡不用文獻的固定 Δα ＝ 0.05（那樣一格都切不出來），
  // 改成在交集裡切 gridN 段。這一條是本檔自己訂的，理由寫在 docs/等轉化率法.md。
  const lo = Math.max(0, ...groups.map(g => g.alphaLo));
  const hi = Math.min(...groups.map(g => g.alphaHi));
  const span = hi - lo;
  if (!(span > 0) || span < minAlphaSpan) {
    const slowest = groups.reduce((a, b) => (a.alphaHi <= b.alphaHi ? a : b));
    return blank('cannot', bi(
      `每一個溫度都量到的 α 區間只有 ${sig(Math.max(0, span), 2)}（${sig(lo, 2)} 到 ${sig(hi, 2)}），不到 ${minAlphaSpan}。卡住的是 ${sig(slowest.tempC)} °C 那一臂：它整段只降解了 ${sig(slowest.alphaHi * 100, 2)}%，比分析本身的誤差大不了多少。等轉化率法要同一個 α 在每個溫度都量到才比得出活化能，所以這張表給不出 Ea(α)。把最高溫那一臂的時間點加密、或再加一個更高的溫度，都解不開這一題——共同區間的上界是最慢那一臂定的，要嘛讓 ${sig(slowest.tempC)} °C 放得更久、要嘛把最低的那個溫度拉高，讓它真的掉下去。`,
      `The alpha range covered at every temperature spans only ${sig(Math.max(0, span), 2)} (${sig(lo, 2)} to ${sig(hi, 2)}), less than ${minAlphaSpan}. The binding arm is ${sig(slowest.tempC)} °C, which degrades by only ${sig(slowest.alphaHi * 100, 2)} per cent over the whole trial, barely above the analytical error itself. An isoconversional method needs the same alpha to have been reached at every temperature before it can compare anything, so this table yields no activation energy against conversion. Adding time points to the hottest arm, or adding a hotter arm still, does not resolve this: the ceiling of the common range is set by the slowest arm, so either ${sig(slowest.tempC)} °C has to run longer or the lowest temperature has to be raised until it really decays.`));
  }

  // 區間裡切 gridN 段，取第 1 到第 gridN 個端點（α ＝ lo 那一點不取：lo ＝ 0 時 t ＝ 0、ln t 是 −∞）
  const step = span / gridN;
  const grid = Array.from({ length: gridN }, (_, j) => lo + step * (j + 1));

  // ── 每一個 α 一條直線 ──
  const levels = [];
  let prevTimes = new Map(groups.map(g => [g.tempC, timeToAlpha(g.rows, lo)]));
  for (const level of grid) {
    const perTemp = [];
    for (const g of groups) {
      const t = timeToAlpha(g.rows, level);
      const tPrev = prevTimes.get(g.tempC);
      const dt = isNum(t) && isNum(tPrev) ? t - tPrev : null;
      perTemp.push({ tempC: g.tempC, tempK: g.tempK, t, dt: isNum(dt) && dt > 0 ? dt : null, rate: rateAtAlpha(g.rows, level) });
    }
    prevTimes = new Map(perTemp.map(u => [u.tempC, u.t]));

    // 累積式（ln t 對 1/T）：兩篇讀到的文獻對等溫資料都是這樣做的，雜訊最小
    const cum = perTemp.filter(u => isNum(u.t) && u.t > 0);
    // 逐段式（ln Δt 對 1/T）：Vyazovkin 進階積分法的等溫化簡（推導見 docs），Ea 會變時這一支才是「當地的」Ea
    const seg = perTemp.filter(u => isNum(u.dt) && u.dt > 0);
    // Friedman（ln(dα/dt) 對 1/T）：斜率是 −Ea/R，所以下面要變號
    const fri = perTemp.filter(u => isNum(u.rate) && u.rate > 0);

    const fitCum = cum.length >= ISOCONV_LIMITS.minTempsForSlope ? ols(cum.map(u => 1 / u.tempK), cum.map(u => Math.log(u.t))) : null;
    const fitSeg = seg.length >= ISOCONV_LIMITS.minTempsForSlope ? ols(seg.map(u => 1 / u.tempK), seg.map(u => Math.log(u.dt))) : null;
    const fitFri = fri.length >= ISOCONV_LIMITS.minTempsForSlope ? ols(fri.map(u => 1 / u.tempK), fri.map(u => Math.log(u.rate))) : null;

    const eaOf = (f, signFlip) => {
      if (f === null) return { eaKJ: null, ci95: null, nTemps: 0, df: null, gapKind: 'notFound' };
      const s = signFlip ? -f.slope : f.slope;
      const eaKJ = gasConstant * s / 1000;
      const ci = f.seSlope === null ? null
        : (() => { const d = tQuantile(0.975, f.df) * gasConstant * f.seSlope / 1000; return [eaKJ - d, eaKJ + d]; })();
      return { eaKJ, ci95: ci, nTemps: f.n, df: f.df, gapKind: null };
    };

    levels.push({
      alpha: level,
      cumulative: { ...eaOf(fitCum, false), fit: fitCum, perTemp: cum.map(u => ({ tempC: u.tempC, days: u.t })) },
      segment: { ...eaOf(fitSeg, false), fit: fitSeg, perTemp: seg.map(u => ({ tempC: u.tempC, days: u.dt })) },
      friedman: { ...eaOf(fitFri, true), fit: fitFri },
    });
  }

  // ── 判讀：常數還是變動 ──
  // 主力取逐段式（當地的 Ea）；逐段式算不出來（時間點太疏、Δt 湊不出來）就退到累積式，並在 why 說清楚。
  const usable = levels.filter(l => isNum(l.segment.eaKJ));
  const basis = usable.length >= 2 ? 'segment' : 'cumulative';
  const pick = l => (basis === 'segment' ? l.segment : l.cumulative);
  const scored = levels.filter(l => isNum(pick(l).eaKJ));
  const inCriterion = scored.filter(l => l.alpha >= ISOCONV_LIMITS.criterionAlphaLo && l.alpha <= ISOCONV_LIMITS.criterionAlphaHi);
  const judged = inCriterion.length >= 2 ? inCriterion : scored;
  const reachesCriterion = inCriterion.length >= 2;

  let verdict;
  if (judged.length < 2) {
    verdict = { kind: 'cannot', spread: null, basis, reachesCriterion, why: bi(
      `切得出 ${grid.length} 個 α，但只有 ${judged.length} 個算得出活化能，比不出「有沒有在變」。`,
      `${grid.length} alpha levels were formed but only ${judged.length} yielded an activation energy, which is too few to tell whether it varies.`) };
  } else {
    const eas = judged.map(l => pick(l).eaKJ);
    const mn = Math.min(...eas), mx = Math.max(...eas), av = mean(eas);
    const spread = av === 0 ? null : Math.abs((mx - mn) / av);
    const kind = spread === null ? 'cannot'
      : spread < ISOCONV_LIMITS.spreadSingle ? 'singleStep'
        : spread > ISOCONV_LIMITS.spreadMulti ? 'multiStep' : 'borderline';
    const range = `${sig(mn, ISOCONV_LIMITS.sigFigs)} 到 ${sig(mx, ISOCONV_LIMITS.sigFigs)} kJ/mol（平均 ${sig(av, ISOCONV_LIMITS.sigFigs)}）`;
    const rangeEn = `${sig(mn, ISOCONV_LIMITS.sigFigs)} to ${sig(mx, ISOCONV_LIMITS.sigFigs)} kJ/mol (mean ${sig(av, ISOCONV_LIMITS.sigFigs)})`;
    const head = {
      singleStep: bi(`活化能在 α ＝ ${sig(judged[0].alpha, 2)} 到 ${sig(judged.at(-1).alpha, 2)} 之間是 ${range}，最大最小差 ${sig(spread * 100, 2)}%，不到 ${ISOCONV_LIMITS.spreadSingle * 100}%：看不出機制在換。`,
        `Across alpha ${sig(judged[0].alpha, 2)} to ${sig(judged.at(-1).alpha, 2)} the activation energy runs ${rangeEn}; the gap between the largest and smallest is ${sig(spread * 100, 2)} per cent, under ${ISOCONV_LIMITS.spreadSingle * 100} per cent, so no change of mechanism shows.`),
      multiStep: bi(`活化能在 α ＝ ${sig(judged[0].alpha, 2)} 到 ${sig(judged.at(-1).alpha, 2)} 之間是 ${range}，最大最小差 ${sig(spread * 100, 2)}%，超過 ${ISOCONV_LIMITS.spreadMulti * 100}%：機制在換，不只一個步驟在跑。一級反應（以及任何單一的 f(α)）配不上這張表。`,
        `Across alpha ${sig(judged[0].alpha, 2)} to ${sig(judged.at(-1).alpha, 2)} the activation energy runs ${rangeEn}; the gap between the largest and smallest is ${sig(spread * 100, 2)} per cent, above ${ISOCONV_LIMITS.spreadMulti * 100} per cent, so the mechanism changes and more than one step is running. A first-order reaction, and any single reaction model, does not fit this table.`),
      borderline: bi(`活化能在 α ＝ ${sig(judged[0].alpha, 2)} 到 ${sig(judged.at(-1).alpha, 2)} 之間是 ${range}，最大最小差 ${sig(spread * 100, 2)}%，落在 ${ISOCONV_LIMITS.spreadSingle * 100}% 到 ${ISOCONV_LIMITS.spreadMulti * 100}% 之間：判不出來，這個範圍參考做法自己就寫成「10–20%」，沒有給一條線。`,
        `Across alpha ${sig(judged[0].alpha, 2)} to ${sig(judged.at(-1).alpha, 2)} the activation energy runs ${rangeEn}; the gap between the largest and smallest is ${sig(spread * 100, 2)} per cent, between ${ISOCONV_LIMITS.spreadSingle * 100} and ${ISOCONV_LIMITS.spreadMulti * 100} per cent. This is undecided: the reference guidance itself states the band as 10 to 20 per cent and draws no single line.`),
      cannot: bi('活化能的平均是 0，比不出相對差距。', 'The mean activation energy is zero, so no relative spread can be formed.'),
    }[kind];
    verdict = { kind, spread, basis, reachesCriterion, eaMinKJ: mn, eaMaxKJ: mx, eaMeanKJ: av, nLevels: judged.length, why: head };
  }

  // 判讀門檻的 α 範圍是 0.1–0.9，我們的表多半到不了——這一句一定要說，不然等於偷偷把門檻用在它沒說過的地方
  if (!reachesCriterion) {
    note(`判讀門檻（最大最小差 ${ISOCONV_LIMITS.spreadSingle * 100}–${ISOCONV_LIMITS.spreadMulti * 100}% 算沒在變）原文講的是 α ＝ ${ISOCONV_LIMITS.criterionAlphaLo} 到 ${ISOCONV_LIMITS.criterionAlphaHi} 這個範圍（${ISOCONV_SOURCES.preexp}，該文歸給 ICTAC 的建議）。這張表蓋得到的是 α ＝ ${sig(lo, 2)} 到 ${sig(hi, 2)}，整段都在 ${ISOCONV_LIMITS.criterionAlphaLo} 以下：門檻照樣套上去了，但那是套在它原文沒有講到的範圍上。藥品的安定性表多半是這樣——六個月掉百分之幾，離 10% 還很遠。`,
      `The criterion used here, that a spread of ${ISOCONV_LIMITS.spreadSingle * 100} to ${ISOCONV_LIMITS.spreadMulti * 100} per cent counts as no variation, is stated in the source for alpha between ${ISOCONV_LIMITS.criterionAlphaLo} and ${ISOCONV_LIMITS.criterionAlphaHi} (Molecules 2021;26:3077, which attributes it to the ICTAC recommendations). This table covers alpha ${sig(lo, 2)} to ${sig(hi, 2)}, entirely below ${ISOCONV_LIMITS.criterionAlphaLo}. The criterion has still been applied, but outside the range its source speaks for. Pharmaceutical stability tables are usually like this: a few per cent lost over six months, nowhere near 10 per cent.`);
  }
  if (basis === 'cumulative') {
    note('逐段式（ln Δt 對 1/T）湊不出足夠的格子，判讀退回累積式（ln t 對 1/T）。累積式報的是「從 0 到這個 α 的平均」，活化能真的在變時它會被抹平：變化的幅度看起來比實際小、轉折的位置也會往後挪。',
      'The segment form (ln of the segment duration against 1/T) could not be formed at enough levels, so the verdict falls back on the cumulative form (ln of the elapsed time against 1/T). The cumulative form reports an average from zero up to each alpha, and where the activation energy genuinely varies it smears that variation: the change looks smaller than it is and the turn appears later than it is.');
  }
  if (tempKeys.length < ISOCONV_LIMITS.minTempsForCi) {
    note(`只有 ${tempKeys.length} 個溫度：每一格都是兩點決定一條直線，自由度是 0，沒有多的資訊可以估誤差，所以每一格都沒有信賴區間。要有區間至少要 ${ISOCONV_LIMITS.minTempsForCi} 個溫度。`,
      `With only ${tempKeys.length} temperatures every level is a line through two points, leaving zero degrees of freedom and no spare information from which to estimate the error, so no level carries a confidence interval. At least ${ISOCONV_LIMITS.minTempsForCi} temperatures are needed for one.`);
  }
  // 活化能是負的＝含量在高溫反而掉得慢，那不是動力學，是資料的問題。照樣回數字，但要講明不要拿去用。
  const negative = levels.filter(l => isNum(pick(l).eaKJ) && pick(l).eaKJ <= 0);
  if (negative.length) {
    note(`有 ${negative.length} 格（α ＝ ${negative.map(l => sig(l.alpha, 2)).join('、')}）算出來的活化能不是正的：那代表溫度越高反而越慢，不是動力學該有的樣子，多半是那幾格的時間點內插到了雜訊上。數字照樣列出來，但不要拿去推任何東西。`,
      `At ${negative.length} level(s) (alpha ${negative.map(l => sig(l.alpha, 2)).join(', ')}) the activation energy does not come out positive, which would mean the process runs more slowly the hotter it gets. That is not what kinetics looks like and usually means the interpolation at those levels landed on noise. The numbers are still listed, but nothing should be inferred from them.`);
  }

  const why = bi(
    `${pts.length} 個量測點、${tempKeys.length} 個溫度（${tempKeys.map(x => sig(x)).join('、')} °C）。轉化程度 α ＝ 1 − 剩餘含量/100，每個溫度都量到的是 α ＝ ${sig(lo, 2)} 到 ${sig(hi, 2)}，在裡面切 ${gridN} 格。每一格各配一條 ln t 對 1/T 的直線，斜率就是 Ea/R——整支沒有假設 f(α) 是什麼形狀。${verdict.why.zh}`,
    `${pts.length} measured points at ${tempKeys.length} temperatures (${tempKeys.map(x => sig(x)).join(', ')} °C). Conversion is taken as 1 minus the remaining content over 100; alpha from ${sig(lo, 2)} to ${sig(hi, 2)} is covered at every temperature and is divided into ${gridN} levels. Each level gets its own straight line of ln t against 1/T whose slope is Ea/R, with no assumption anywhere about the shape of the reaction model. ${verdict.why.en}`);

  return freeze({
    version: KIND, gasConstant, refTempC: refC, gridN,
    temps: tempKeys, nTemps: tempKeys.length, nPoints: pts.length,
    minTempC: tempKeys[0], maxTempC: tempKeys[tempKeys.length - 1],
    alphaWindow: { lo, hi, span, step },
    levels, verdict, spread: verdict.spread ?? null,
    issues, why,
  });
}

/**
 * 拿 Ea(α) 往一條溫度歷程上預測，回 F0 的標準結果（assay 終點）。
 *
 * 走的是 Vyazovkin 進階積分法的形狀：α 從一格走到下一格，那一格用**它自己那一格的 Ea**，
 * 在歷程上累積等效時間 ∫exp[−Ea_j/(R·T(t))]dt，累到跟參考溫度下那一格該花的時間相等，就算走完這一格。
 * 逐段做是關鍵：整段用同一個 Ea 去積分，在 Ea 會變的時候本身就不成立（見檔頭與 docs）。
 *
 * ea = isoconversionalEa() 的回傳值；history = kinetics.js 的 historyOf() 或 constantHistory()。
 * ctx（選填）= { limit, limitSource, grade, assumptions }。
 */
export function projectIsoconversional(ea, history, ctx = {}) {
  if (!isObj(ea) || ea.version !== KIND) fail('projectIsoconversional 的第一個參數要是 isoconversionalEa() 的回傳值');
  if (!isObj(ctx)) fail('projectIsoconversional：ctx 要是物件');
  const { tDays, tempC } = history ?? {};
  if (!Array.isArray(tDays) || !Array.isArray(tempC) || tDays.length < 2 || tempC.length !== tDays.length) {
    fail('projectIsoconversional：history 要是 kinetics.js 的 historyOf() 或 constantHistory() 回傳值');
  }
  if (!tDays.every(isNum) || !tempC.every(isNum)) fail('projectIsoconversional：history 裡有不是數字的點');

  const limit = ctx.limit ?? null, limitSource = ctx.limitSource ?? null;
  const sources = [ISOCONV_SOURCES.advanced, ISOCONV_SOURCES.lifetime];
  const assumptions = [...(ctx.assumptions ?? [])];
  const blankOut = (whyBi, missing) => freeze(result(KIND, {
    assay: { t: [...tDays], y: tDays.map(() => null), grade: '空', gapKind: 'notFound', limit: null, limitSource: null, why: whyBi, sources: [] },
  }, { assumptions, missing }));

  if (!ea.levels.length) return blankOut(ea.verdict.why, ['eaAlpha']);
  // 共同區間不是從 0 起跳（有溫度的第一次抽驗就已經掉了一些，而且沒有更低的格子墊底）：
  // 第 0 天到 α ＝ lo 那一段沒有配過直線，接不出「在目標溫度下那一段要花多久」。
  // 硬接的話曲線會從 100% 直接跳到 100(1−lo)%，看起來像一瞬間就掉了那麼多——那是假的，所以不接。
  if (ea.alphaWindow.lo > 0) {
    return blankOut(bi(
      `這張表每個溫度都量到的 α 從 ${sig(ea.alphaWindow.lo, 2)} 起跳，不是從 0 起跳：有溫度的第一次抽驗就已經掉了一些，而第 0 天到 α ＝ ${sig(ea.alphaWindow.lo, 2)} 那一段沒有任何一格配得到直線，所以在目標溫度下那一段要花多久算不出來，整條曲線沒有起點可以錨。要接得起來，每個溫度都要有第 0 天（或夠早）的那一筆。`,
      `The alpha range covered at every temperature in this table starts at ${sig(ea.alphaWindow.lo, 2)} rather than at zero: at some temperature the very first sampling already shows a loss, and no level fits a line to the stretch from day zero to alpha ${sig(ea.alphaWindow.lo, 2)}. How long that stretch takes at the target temperature therefore cannot be obtained, and the curve has no starting point to anchor to. Carrying it onto a history needs a day-zero reading, or an early enough one, at every temperature.`), ['alphaFromZero']);
  }

  const refC = ea.refTempC, refK = refC + KELVIN;
  // 每一格：自己的 Ea，與「在參考溫度下這一格該花幾天」。
  // 逐段式有數字就用逐段式（當地的 Ea、當地的段長）；沒有就退回累積式，用相鄰兩格的累積時間相減。
  const segs = [];
  let prevCumDays = null;
  for (const l of ea.levels) {
    const useSeg = isNum(l.segment.eaKJ) && l.segment.fit !== null;
    const src = useSeg ? l.segment : l.cumulative;
    if (!isNum(src.eaKJ) || src.fit === null) { prevCumDays = null; continue; }
    const p = predict95(src.fit, 1 / refK);
    const daysAtRef = Math.exp(p.at);
    if (!(isNum(daysAtRef) && daysAtRef > 0)) { prevCumDays = null; continue; }
    const dRef = useSeg ? daysAtRef : (prevCumDays === null ? daysAtRef : daysAtRef - prevCumDays);
    if (!useSeg) prevCumDays = daysAtRef;
    if (!(isNum(dRef) && dRef > 0)) continue; // 累積時間倒退：這一格跳過，不造一個負的段長
    segs.push({
      alpha: l.alpha, alphaFrom: segs.length ? segs.at(-1).alpha : ea.alphaWindow.lo,
      eaKJ: src.eaKJ, daysAtRef: dRef, basis: useSeg ? 'segment' : 'cumulative',
      lo95: p.lo === null ? null : Math.exp(p.lo), hi95: p.hi === null ? null : Math.exp(p.hi),
    });
  }
  if (!segs.length) {
    return blankOut(bi(
      '每一格的活化能都算出來了，但在參考溫度下湊不出一段段的時間長度，所以接不到歷程上。',
      'An activation energy was obtained at each level, but no segment durations at the reference temperature could be formed from them, so nothing could be carried onto the thermal history.'), ['segmentDays']);
  }

  // ── 沿著歷程走 ──
  // 第 i 格（t[i] 到 t[i+1]）用的溫度是 tempC[i+1]，照 kinetics.js 檔頭的約定。
  // 等效時間的累積速率：r_j(T) ＝ exp[−Ea_j/R·(1/T − 1/T_ref)]，就是 arrhenius(1, Ea_j, refC, T)。
  const alphaAt = [0]; // 上面已經擋掉 lo > 0，所以這裡一定是從 α ＝ 0、剩餘含量 100% 起算
  const reached = [];   // 每一格是第幾天走完
  let j = 0, filled = 0; // 第 j 格、這一格已經累積的等效天數
  for (let i = 0; i + 1 < tDays.length; i++) {
    let remain = tDays[i + 1] - tDays[i];
    const T = tempC[i + 1];
    let here = tDays[i];
    while (j < segs.length && remain > 0) {
      const s = segs[j];
      const r = s.eaKJ > 0 ? arrhenius(1, s.eaKJ, refC, T) : 1; // Ea ≤ 0（含量沒在掉）時不做溫度換算
      const need = s.daysAtRef - filled;
      const takes = r > 0 ? need / r : Infinity;
      if (takes > remain) { filled += r * remain; here += remain; remain = 0; break; }
      here += takes; remain -= takes;
      reached.push({ alpha: s.alpha, day: here });
      filled = 0; j++;
    }
    // 這一點的 α：在目前這一格裡照等效時間線性補（兩端是 alphaFrom 與 alpha）
    if (j >= segs.length) alphaAt.push(null);               // 走完最後一格：超出量到的 α，不外推
    else {
      const s = segs[j];
      alphaAt.push(s.alphaFrom + (s.alpha - s.alphaFrom) * (s.daysAtRef > 0 ? filled / s.daysAtRef : 0));
    }
  }

  const y = alphaAt.map(a => (a === null ? null : 100 * (1 - a)));
  const lastAlpha = segs.at(-1).alpha;

  // ── 外推到量測溫度範圍以外？──
  const lo = Math.min(...tempC), hi = Math.max(...tempC);
  const outside = lo < ea.minTempC - 1e-9 || hi > ea.maxTempC + 1e-9;
  if (outside) {
    assumptions.push(bi(
      `這一趟走過 ${sig(lo, 4)} 到 ${sig(hi, 4)} °C，表只量到 ${sig(ea.minTempC, 4)} 到 ${sig(ea.maxTempC, 4)} °C，超出去的那幾格是把每一格的直線往外延長算的，不是量到的。延長的前提是「同一個 α 的活化能在這段溫度裡沒變」——那正是這個方法查不了的事，因為查它要更多溫度。`,
      `This run spans ${sig(lo, 4)} to ${sig(hi, 4)} °C while the table covers only ${sig(ea.minTempC, 4)} to ${sig(ea.maxTempC, 4)} °C. Intervals beyond that range come from extending each straight line outwards rather than from measurement. Extending it assumes that the activation energy at a given alpha does not change across that stretch of temperature, which is the one thing this method cannot check, because checking it would take more temperatures.`));
  }
  assumptions.push(bi(
    '同一格之內，α 照等效時間線性走。一格的兩端是量出來的，中間那一段的形狀這個方法沒有講——不假設形狀正是它的賣點，代價就是格子裡面只能直線連。格切得越細這一條影響越小。',
    'Within a single segment alpha advances linearly in equivalent time. Both ends of a segment are measured; the shape in between is something this method does not speak to. Assuming no shape is the point of the method, and the price is that the inside of a segment can only be joined with a straight line. The finer the levels, the less this matters.'));
  if (segs.some(s => s.basis === 'cumulative')) {
    assumptions.push(bi(
      '有幾格的段長是拿相鄰兩格的累積時間相減得到的，不是直接配出來的。相減會把兩條直線各自的誤差疊起來，那幾格比別格不準。',
      'At some levels the segment duration comes from differencing the fitted cumulative times of neighbouring levels rather than from a fit of its own. Differencing stacks the error of two lines on top of each other, and those levels are less certain than the rest.'));
  }

  const band = segs.map(s => (s.lo95 === null || s.hi95 === null ? null : s.hi95 / s.lo95)).filter(isNum);
  const bandWord = band.length
    ? `每一格在參考溫度下的時間，95% 區間最寬的一格是上下差 ${sig(Math.max(...band), 2)} 倍`
    : '只有兩個溫度，每一格都是兩點決定一條直線，沒有多的資訊估誤差，所以沒有信賴區間';
  const bandWordEn = band.length
    ? `the widest 95 per cent interval on a segment duration at the reference temperature spans a factor of ${sig(Math.max(...band), 2)}`
    : 'with only two temperatures each level is a line through two points, leaving no spare information from which to estimate the error, so there is no confidence interval';

  const out = result(KIND, {
    assay: {
      t: [...tDays], y, grade: ctx.grade ?? '算', limit, limitSource, sources,
      why: bi(
        `照等轉化率法算，沒有假設任何反應機制：從這張表算出每一個 α 的活化能，再一格一格往歷程上走，每一格用自己那一格的活化能累積等效時間（Vyazovkin 進階積分法）。參考溫度 ${sig(refC, 4)} °C，用得上的有 ${segs.length} 格、α 走到 ${sig(lastAlpha, 2)}（${sig(100 * (1 - lastAlpha), 4)}%）為止，再往下沒有量到、不外推。${ea.verdict.why.zh}${bandWord}。`,
        `Computed by the isoconversional route with no reaction mechanism assumed: an activation energy is obtained from this table at each alpha, and the history is then walked one segment at a time, each segment accumulating equivalent time with its own activation energy, following the Vyazovkin advanced integral method. The reference temperature is ${sig(refC, 4)} °C; ${segs.length} segments could be used, carrying alpha as far as ${sig(lastAlpha, 2)} (${sig(100 * (1 - lastAlpha), 4)} per cent), below which nothing was measured and nothing is extrapolated. ${ea.verdict.why.en} And ${bandWordEn}.`),
    },
  }, { assumptions, missing: [] });

  return freeze({
    ...out,
    extra: freeze({
      eaAlpha: ea.levels.map(l => ({ alpha: l.alpha, eaKJ: l.segment.eaKJ ?? l.cumulative.eaKJ, ci95: l.segment.ci95 ?? l.cumulative.ci95 })),
      verdict: ea.verdict, segments: segs, reachedAt: reached,
      alphaFloor: lastAlpha, assayFloorPct: 100 * (1 - lastAlpha),
      extrapolatedTemp: outside, refTempC: refC,
    }),
  });
}

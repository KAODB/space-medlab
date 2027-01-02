// 預測區間：把「模型本身會錯多少」加到區間裡。
//
// 為什麼要有這一支：`src/fit.js` 的 `ci95` 回的是**參數**的信賴區間——雅可比矩陣配 t 分布，
// 算的是「在模型對的前提下，速率常數抓得多準」。模型不對的時候它一句話都不會說。
// `src/jasp.js` 的蒙地卡羅同樣只把輸入的散佈往下傳。兩支都沒有回答「這條外推線整條歪掉多少」。
// 這一支加的就是那一層：拿 E1 地面回頭驗證逐筆量到的誤差當模型誤差，跟參數那一層疊起來。
//
// 模型誤差從哪裡來：呼叫端把 E1 的誤差表（`calib`）傳進來。本模組**不讀檔、不連網、不碰畫面**，
// 也不把誤差表接回引擎去調參數——誤差表只用來加寬區間，不回頭改點估計。
//
// 三件事這份區間一定要講清楚，寫在 `why` 與 `assumptions` 裡，不准省：
//   1. 預測窗很短的時候引擎會**輸給「假設完全不會變」**（前 2 個月推第 12 個月：逐筆 0 勝 6 敗、
//      符號檢定 p = 0.031）。那一格的誤差散佈本來就寬，所以區間會跟著寬；另外只要那一格的逐筆配對
//      顯示對照不比引擎差，上緣就拉到「完全不會變」那個值，不讓區間把它排除掉。
//   2. 模型誤差那個數字**小於量測自己的雜訊**（同一批藥幾年後再驗一次差 5.6 到 19.9 個百分點）。
//      所以它撐得起的只有「看不出引擎有系統性偏差」，撐不起「引擎準到幾個百分點」。
//      說明文字不准把它講成精密度。
//   3. 驗證用的藥**全部是 B 級、A 級 0 個**，而且其中 36 組的儲存溫度沒查到（假設 25 °C）。
//
// 沒有算進去的那一層：**模型形狀選錯**。文獻上同一個「含量隨時間」的問題至少量到三種形狀——
// 先平後爆（誘導期）、先快後慢（一級），以及時間平方根。第三種見
// MAbs 2025;17(1):2471465（PMID 40021360、PMC11875475）：高濃度 IgG1 的聚集體在 5 °C 放 12 個月
// 照 t^(1/2) 走（5 °C 實測 0.066 %/√天、外推值 0.059 %/√天），原文把這個形狀歸因於
// 「多個受質各有各的速率疊加起來」（引 Pikal），不是單一一級反應。
// 我們這份誤差表裡一筆這種形狀都沒有——能進表的前提就是一級擬合收斂得起來。
// 所以這一層的大小是 `null`、`gapKind: 'notFound'`，區間是**在「一級是對的形狀」這個前提下**才成立。
// 不編一個倍數去頂替它：編出來的數字會讓區間看起來有涵蓋到，實際上沒有。

import { tQuantile } from './fit.js';

export const INTERVAL_VERSION = 'interval/1';

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`interval：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 3) => (isNum(x) ? String(Number(x.toPrecision(n))) : '—');

/** 不到這麼多個藥，模型誤差那一層就是 null（分工方案訂的門檻，單位是藥不是列） */
export const MIN_SERIES = 5;
/** 這麼多個藥以上改用經驗分位數：不必假設誤差是常態 */
export const EMPIRICAL_MIN_SERIES = 20;
/** 參數那一層用常態分位數。t 分布自由度推到很大就是常態，所以照樣用 fit.js 匯出的那一支，不另寫一份 */
export const NORMAL_DF = 1e6;
/** 量測自己的雜訊下限（個百分點）。誤差表裡有同一個數字，這裡只當預設值用 */
const NOISE_FLOOR_LOW = 5.6;

const METHODS = { own: 'engine', prior: 'prior' };
const SCOPES = ['all', 'solution', 'nonsolution'];
const ROUTES = ['auto', 'empirical', 't'];

const inScope = (form, scope) => (scope === 'all' ? true : scope === 'solution' ? form === 'solution' : form !== 'solution');
const clamp01 = x => Math.min(100, Math.max(0, x));
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const median = a => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** 樣本標準差（分母 n−1）。只有一個值就回 null——一個點估不出散佈 */
const sampleSd = a => {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
};

/** 經驗分位數，線性內插（跟 R 的 quantile 預設 type 7 同一套） */
const quantile = (a, p) => {
  const s = [...a].sort((x, y) => x - y);
  const i = p * (s.length - 1), lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
};

/**
 * 把一格裡的逐筆誤差收成「一個藥一個數字」。
 * 同一格裡同一個藥出現兩次（理論上不會，但不賭）就取平均——不然 n 會把同一個藥數兩遍，
 * 區間就會假裝比實際多驗了幾個藥。
 */
function perSeries(rows) {
  const byId = new Map();
  for (const r of rows) {
    const id = r.seriesId ?? r.nameEn ?? '?';
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(r);
  }
  return [...byId.entries()].map(([id, rs]) => ({
    seriesId: id,
    errorPp: mean(rs.map(r => r.errorPp)),
    observedPct: mean(rs.map(r => r.observedPct)),
    predictedPct: mean(rs.map(r => r.predictedPct)),
    tier: rs[0].tier ?? null,
    form: rs[0].form ?? null,
  })).sort((a, b) => (a.seriesId < b.seriesId ? -1 : a.seriesId > b.seriesId ? 1 : 0));
}

/**
 * 挑「同一種方法、最接近的預測距離」那一格。
 *
 * 距離在對數尺度上量，兩項相加：預測到第幾天差幾倍、擬合窗長度差幾倍。
 * 窗長度（呼叫端用 range.js 的 dataWindowDays 算）不知道時只比前者，
 * 並在同一個預測距離的幾格裡取**最寬**的那一格——不知道使用者手上有多少資料，就不假裝他有很多。
 */
function pickCell(calib, { want, horizonDays, windowDays, scope, basis }) {
  const rows = (calib.rows ?? []).filter(r =>
    r.basis === basis && r.method === want && isNum(r.errorPp) && inScope(r.form, scope));
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.windowDays}|${r.horizon}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const cells = [...groups.values()].filter(rs => isNum(rs[0].tDays) && rs[0].tDays > 0).map(rs => {
    const members = perSeries(rs);
    return {
      windowDays: rs[0].windowDays,
      horizon: rs[0].horizon,
      tDays: median(rs.map(r => r.tDays)),
      members,
      sd: sampleSd(members.map(m => m.errorPp)),
    };
  });
  if (!cells.length) return null;
  // 天數對齊：只挑預測距離不短於使用者要的那幾格。誤差隨預測距離變大，拿 91 天量到的誤差套 180 天的預測
  // 會把區間算窄（2027-01-02 驗收）。全部都比使用者要的短——要預測得比驗證過的最遠還遠——才退到最遠的那幾格，
  // 並標 beyond，呼叫端要講明區間偏窄。
  const reach = cells.filter(c => c.tDays >= horizonDays * (1 - 1e-9));
  const farthest = Math.max(...cells.map(c => c.tDays));
  const beyond = reach.length === 0;
  const pool = beyond ? cells.filter(c => c.tDays === farthest) : reach;
  const score = c => Math.abs(Math.log(c.tDays / horizonDays))
    + (windowDays === null ? 0 : Math.abs(Math.log(c.windowDays / windowDays)));
  let best = null;
  for (const c of pool) {
    const d = score(c);
    if (best === null) { best = { c, d }; continue; }
    if (d < best.d - 1e-12) { best = { c, d }; continue; }
    if (d > best.d + 1e-12) continue;
    // 同分：窗長度沒給時取最寬的那一格（保守），再不然取窗比較短的（資料比較少的那一格）
    const wider = (c.sd ?? 0) > (best.c.sd ?? 0) + 1e-12;
    const narrower = (c.sd ?? 0) < (best.c.sd ?? 0) - 1e-12;
    if (windowDays === null && wider) best = { c, d };
    else if (windowDays === null && narrower) continue;
    else if (c.windowDays < best.c.windowDays) best = { c, d };
  }
  return { ...best.c, distance: best.d, candidates: cells.length, beyond };
}

/**
 * 同一格裡，逐筆配對比「引擎」跟「完全不會變」哪一邊的絕對誤差小。
 * 這是 E1 報告裡最站得住的那個方向（配對把同一個量測值的誤差消掉了），
 * 所以用它、不用平均絕對誤差的大小來決定要不要把上緣拉到「完全不會變」。
 */
function headToHead(calib, cell, { scope, basis }) {
  const pick = m => (calib.rows ?? []).filter(r =>
    r.basis === basis && r.method === m && r.windowDays === cell.windowDays
    && r.horizon === cell.horizon && isNum(r.errorPp) && inScope(r.form, scope));
  const eng = new Map(pick('engine').map(r => [r.seriesId, Math.abs(r.errorPp)]));
  const flat = new Map(pick('flat').map(r => [r.seriesId, Math.abs(r.errorPp)]));
  let engineBetter = 0, flatBetter = 0, ties = 0;
  for (const [id, e] of eng) {
    if (!flat.has(id)) continue;
    const f = flat.get(id);
    if (Math.abs(e - f) <= 1e-9) ties++; else if (e < f) engineBetter++; else flatBetter++;
  }
  const hit = (calib.headToHead ?? []).find(h => h.basis === basis && h.scope === scope
    && h.windowDays === cell.windowDays && h.horizon === cell.horizon);
  return { engineBetter, flatBetter, ties, signTestP: isNum(hit?.signTestP) ? hit.signTestP : null };
}

/** 模型形狀那一層：沒有數字，而且講明白為什麼不給一個頂替的數字 */
const formGap = () => ({
  what: bi('模型形狀選錯那一層：沒有數字。文獻上至少量到三種形狀——先平後爆（誘導期）、先快後慢（一級）、'
    + '以及時間平方根（MAbs 2025;17(1):2471465，PMID 40021360、PMC11875475：高濃度 IgG1 的聚集體在 5 °C 放 12 個月'
    + '實測 0.066 %/√天，原文歸因於多個受質各自的速率疊加，不是單一一級反應）。'
    + '我們這份誤差表裡一筆這種形狀都沒有——能進表的前提就是一級擬合收斂得起來，'
    + '所以這一層量不到，下面的區間是在「一級是對的形狀」這個前提下才成立。',
    'The layer for picking the wrong model shape has no value. At least three shapes have been measured for this same question: '
    + 'flat then steep (a lag phase), fast then slow (first order), and the square root of time '
    + '(MAbs 2025;17(1):2471465, PMID 40021360, PMC11875475: aggregate in high-concentration IgG1 held at 5 degrees Celsius for 12 months '
    + 'measured 0.066 percent per square-root-day, which that paper attributes to several substrates with different rates adding up rather than to one first-order reaction). '
    + 'This error table contains none of that shape, because getting into the table requires a first-order fit to converge, '
    + 'so the layer cannot be measured and the interval below holds only on the premise that first order is the right shape.'),
  gapKind: 'notFound',
});

// 驗證表涵蓋不到的兩層：每一組都在它自己的儲存溫度往後推、全是小分子。這兩件事是誤差表本身的性質，
// 不隨使用者的輸入改變，所以每一個區間（給得出、給不出）都附上。n＝誤差表裡引擎那一類的藥數
const scopeGap = n => ({
  what: bi(`驗證表涵蓋不到的兩層：① 換溫度——驗證的每一組都是在它自己的儲存溫度往後推，沒有一組是從別的溫度換算過去的；`
    + `要在跟數據不同的溫度下預測（例如數據在 25 °C、放在艙內 22 °C 或冷藏 5 °C）時，用阿瑞尼士公式換溫度的誤差沒有算進區間。`
    + `② 藥的種類——驗證用的 ${n} 個藥都是小分子（錠劑、膠囊、注射劑、口服液、眼藥水、乳膏、軟膏、栓劑），沒有蛋白質、胜肽或疫苗；這幾類用這個區間是借小分子的誤差。`,
    `Two layers the validation table does not reach. (1) Changing temperature: every validation series was projected forward at its own storage temperature and none was converted from another temperature, `
    + `so when the prediction runs at a temperature different from the data (data at 25 °C, held in the cabin at 22 °C or refrigerated at 5 °C), the error of the Arrhenius conversion is not in the interval. `
    + `(2) The kind of drug: all ${n} validation drugs are small molecules (tablets, capsules, injections, oral solutions, eye drops, creams, ointments, suppositories), with no protein, peptide or vaccine, so for those the interval borrows the small-molecule error.`),
  gapKind: 'notFound',
});
const drugsIn = calib => new Set((calib.rows ?? []).filter(r => r.method === 'engine').map(r => r.nameEn ?? r.seriesId)).size;

/**
 * 預測區間：參數那一層 ⊕ 模型誤差那一層。
 *
 * @param {object} o
 * @param {number} o.pointPct        點估計（剩餘含量 %）
 * @param {number} o.horizonDays     預測到第幾天
 * @param {'own'|'prior'} [o.method] 速率常數從哪裡來：使用者自己的數據，或類別先驗
 * @param {number|null} [o.paramSdPct] 參數不確定度，換算成百分點的標準差；不知道就留 null
 * @param {object} o.calib           E1 的誤差表（呼叫端讀進來傳給我們）
 * @param {number} [o.level]         信心水準，預設 0.95
 * @param {number|null} [o.windowDays] 使用者的數據涵蓋到第幾天（`fit.longestDaysAtRef`）
 * @param {number|null} [o.startPct] 外推起點的含量；給了才判斷要不要把上緣拉到「完全不會變」
 * @param {'all'|'solution'|'nonsolution'} [o.scope] 拿哪一批藥的誤差
 * @param {string} [o.basis]         誤差表的基準，預設 initial
 * @param {'auto'|'empirical'|'t'} [o.route] 強制走哪一路；預設照個數自動選
 */
export function predictionInterval(o) {
  need(isObj(o), `predictionInterval 要傳一個物件，收到 ${JSON.stringify(o)}`);
  const { pointPct, horizonDays, method = 'own', paramSdPct = null, calib,
    level = 0.95, windowDays = null, startPct = null, scope = 'all', basis = 'initial', route = 'auto' } = o;
  need(isNum(pointPct) && pointPct >= 0 && pointPct <= 110, `pointPct 要在 0 到 110 之間，收到 ${pointPct}`);
  need(isNum(horizonDays) && horizonDays > 0, `horizonDays 要大於 0，收到 ${horizonDays}`);
  need(method in METHODS, `method 只收 own 或 prior，收到 ${JSON.stringify(method)}`);
  need(paramSdPct === null || (isNum(paramSdPct) && paramSdPct >= 0), `paramSdPct 要是 0 以上的數字或 null，收到 ${paramSdPct}`);
  need(isObj(calib) && Array.isArray(calib.rows), `calib 要是誤差表物件（要有 rows），收到 ${JSON.stringify(calib)?.slice(0, 60)}`);
  need(isNum(level) && level > 0 && level < 1, `level 要在 0 和 1 之間，收到 ${level}`);
  need(windowDays === null || (isNum(windowDays) && windowDays > 0), `windowDays 要大於 0 或 null，收到 ${windowDays}`);
  need(startPct === null || (isNum(startPct) && startPct >= 0 && startPct <= 110), `startPct 要在 0 到 110 之間或 null，收到 ${startPct}`);
  need(SCOPES.includes(scope), `scope 只收 ${SCOPES.join('、')}，收到 ${JSON.stringify(scope)}`);
  need(typeof basis === 'string' && basis, `basis 要是字串，收到 ${JSON.stringify(basis)}`);
  need(ROUTES.includes(route), `route 只收 ${ROUTES.join('、')}，收到 ${JSON.stringify(route)}`);

  const noiseLow = isNum(calib.noiseFloorPp?.low) ? calib.noiseFloorPp.low : NOISE_FLOOR_LOW;
  const noiseHigh = isNum(calib.noiseFloorPp?.high) ? calib.noiseFloorPp.high : null;
  const a = (1 - level) / 2;
  const zStar = tQuantile(1 - a, NORMAL_DF);
  const paramHalf = paramSdPct === null ? 0 : zStar * paramSdPct;
  const pct = Math.round(level * 1000) / 10;

  const cell = pickCell(calib, { want: METHODS[method], horizonDays, windowDays, scope, basis });
  const errs = cell ? cell.members.map(m => m.errorPp) : [];
  const n = errs.length;
  const tiers = cell ? [...new Set(cell.members.map(m => m.tier).filter(Boolean))].sort() : [];
  const tier = tiers.length ? tiers[tiers.length - 1] : null; // 最差的那一級
  const cellOut = cell ? {
    windowDays: cell.windowDays, horizon: cell.horizon, tDays: cell.tDays,
    method: METHODS[method], scope, basis,
    leadDays: cell.tDays - cell.windowDays, leadRatio: cell.tDays / cell.windowDays,
    askedHorizonDays: horizonDays, askedWindowDays: windowDays, candidates: cell.candidates, beyond: cell.beyond,
  } : null;

  // ── 藥不到 5 個：模型誤差那一層沒有數字，整個區間就不給 ──
  if (n < MIN_SERIES) {
    const where = cell
      ? `最接近的那一格是「窗 ${cell.windowDays} 天 → 第 ${sig(cell.tDays)} 天」，裡面只有 ${n} 個藥`
      : `誤差表裡這個方法（${METHODS[method]}）在這個範圍（${scope}）一個藥都沒有`;
    const whereEn = cell
      ? `the closest cell is "window ${cell.windowDays} days to day ${sig(cell.tDays)}" and holds only ${n} drugs`
      : `the error table holds no drug at all for this method (${METHODS[method]}) in this scope (${scope})`;
    return freeze({
      version: INTERVAL_VERSION, lo: null, hi: null, level, point: pointPct,
      parts: { parameterSd: paramSdPct, modelSd: null, bias: null, modelFormSd: null },
      n, tier, route: null, cell: cellOut, raw: { lo: null, hi: null },
      noChange: { startPct, engineBetter: null, flatBetter: null, ties: null, signTestP: null, widened: false, covered: null },
      gaps: [formGap(), scopeGap(drugsIn(calib)), {
        what: bi(`模型誤差那一層：沒有數字（${where}，門檻是 ${MIN_SERIES} 個）。`,
          `The model-error layer has no value (${whereEn}; the threshold is ${MIN_SERIES} drugs).`),
        gapKind: 'notFound',
      }],
      assumptions: [],
      why: bi(`驗證的藥不到 ${MIN_SERIES} 個，給不出含模型誤差的區間；下面只有參數那一層`
        + (paramSdPct === null ? '，而這一份沒有擬合誤差可用，參數那一層也給不出數字。' : `（標準差 ${sig(paramSdPct)} 個百分點）。`)
        + `${where}。參數那一層只回答「在一級是對的前提下速率抓得多準」，不回答整條外推線歪掉多少，`
        + `所以不准把它當成 ${pct}% 預測區間。`,
        `Fewer than ${MIN_SERIES} drugs were validated, so no interval that includes model error can be given; below there is only the parameter layer`
        + (paramSdPct === null ? ', and this run has no fitting error available, so that layer has no number either.' : ` (standard deviation ${sig(paramSdPct)} percentage points).`)
        + ` Here ${whereEn}. The parameter layer answers only how well the rate is pinned down given that first order is right, not how far the whole extrapolation is off, `
        + `so it must not be presented as a ${pct}% prediction interval.`),
    });
  }

  // ── 模型誤差那一層 ──
  const bias = mean(errs);
  const modelSd = sampleSd(errs);
  const useEmpirical = route === 'empirical' || (route === 'auto' && n >= EMPIRICAL_MIN_SERIES);
  let halfLoModel, halfHiModel, routeOut, tStar = null;
  if (useEmpirical) {
    const eLo = quantile(errs, a), eHi = quantile(errs, 1 - a);
    halfLoModel = Math.max(0, bias - eLo);
    halfHiModel = Math.max(0, eHi - bias);
    routeOut = 'empirical';
  } else {
    tStar = tQuantile(1 - a, n - 1);
    halfLoModel = halfHiModel = tStar * modelSd * Math.sqrt(1 + 1 / n);
    routeOut = 't';
  }
  // 參數那一層與模型誤差那一層當成獨立，變異相加；左右各自加，經驗分位數那一路的不對稱才留得住
  const halfLo = Math.hypot(halfLoModel, paramHalf), halfHi = Math.hypot(halfHiModel, paramHalf);
  // 偏差不為零時中心跟著偏：誤差＝預測 − 實測，所以實測的中心在點估計減掉偏差的地方
  const centre = pointPct - bias;
  const rawLo = centre - halfLo, rawHi = centre + halfHi; // 還沒夾到 0–100 的樣子，留給呼叫端分辨「是被夾掉的」
  let lo = clamp01(rawLo), hi = clamp01(rawHi);

  // ── 上緣要不要拉到「完全不會變」 ──
  const h2h = method === 'own' ? headToHead(calib, cell, { scope, basis }) : { engineBetter: null, flatBetter: null, ties: null, signTestP: null };
  const flatAtLeastAsGood = isNum(h2h.flatBetter) && isNum(h2h.engineBetter) && h2h.flatBetter >= h2h.engineBetter;
  const noChangePct = startPct === null ? null : clamp01(startPct);
  let widened = false;
  if (flatAtLeastAsGood && noChangePct !== null && hi < noChangePct) { hi = noChangePct; widened = true; }
  const covered = noChangePct === null ? null : (noChangePct >= lo && noChangePct <= hi);

  const assumptions = [
    bi('參數那一層跟模型誤差那一層當成互相獨立、變異相加。這是假設，沒有驗過：'
      + '擬合得不好的藥很可能兩邊一起大，真的區間會比這裡寬。',
      'The parameter layer and the model-error layer are taken to be independent and their variances are added. '
      + 'That is an assumption and has not been checked: on a drug that fits badly both are likely to be large together, so the true interval would be wider than this one.'),
    bi(`模型誤差那一格的誤差裡本來就混了量測自己的雜訊，拆不開。`
      + `同一批藥幾年後再驗一次就差 ${sig(noiseLow)}${noiseHigh === null ? '' : ` 到 ${sig(noiseHigh)}`} 個百分點，`
      + `比這一格的模型誤差（標準差 ${sig(modelSd)} 個百分點）還大，所以這一格撐得起的是`
      + `「看不出引擎有系統性偏差」，不是「引擎準到 ${sig(modelSd)} 個百分點」。`,
      'The errors in this cell already have the noise of the assay itself mixed into them and the two cannot be separated. '
      + `Re-assaying the same lot years later moves the figure by ${sig(noiseLow)}${noiseHigh === null ? '' : ` to ${sig(noiseHigh)}`} percentage points, `
      + `which is larger than the model error of this cell (standard deviation ${sig(modelSd)} percentage points), so what this cell supports is `
      + `"no systematic bias of the engine is detectable", not "the engine is accurate to ${sig(modelSd)} percentage points".`),
    bi(`驗證用的 ${n} 個藥${tier === null ? '' : `全部是 ${tier} 級`}，A 級 0 個。`
      + '誤差表自己列的假設原樣接在後面，不在這裡重述——重述會跟它漂開。',
      `The ${n} drugs used for validation are ${tier === null ? 'all at the same evidence tier' : `all tier ${tier}`}, with none at tier A. `
      + 'The assumptions the error table lists for itself follow below as they stand and are not restated here, because a restatement would drift away from it.'),
    bi('誤差是絕對百分點，直接加在點估計上，不隨點估計的大小縮放。'
      + '驗證集裡的藥大多沒有掉很多，所以對「預測會掉一大半」的藥，這個寬度很可能不夠。',
      'The errors are absolute percentage points and are added straight onto the point estimate without scaling with its size. '
      + 'Most drugs in the validation set did not fall far, so for a drug predicted to lose a large fraction this width is quite likely too small.'),
  ];
  for (const a0 of calib.assumptions ?? []) {
    if (isObj(a0) && typeof a0.zh === 'string' && typeof a0.en === 'string') assumptions.push(bi(a0.zh, a0.en));
  }
  if (useEmpirical) {
    assumptions.push(bi(`${n} 個藥，用經驗分位數（${sig(a * 100, 2)}% 與 ${sig((1 - a) * 100, 4)}%），沒有假設誤差是常態；`
      + '代價是兩端靠最外面那幾個藥撐著。',
      `With ${n} drugs the empirical quantiles are used (${sig(a * 100, 2)}% and ${sig((1 - a) * 100, 4)}%) and no normality is assumed; `
      + 'the cost is that both ends rest on the few most extreme drugs.'));
  } else {
    assumptions.push(bi(`${n} 個藥，用樣本標準差 × t 分位數（自由度 ${n - 1}、t = ${sig(tStar)}）× √(1 + 1/${n})。`
      + '用的是誤差對自己平均的樣本標準差，不是對 0 的均方根：偏差已經拿去平移中心，'
      + '再用對 0 的均方根就會把偏差算兩次。這一路假設誤差是常態，沒有驗過。',
      `With ${n} drugs the width is the sample standard deviation times the t quantile (${n - 1} degrees of freedom, t = ${sig(tStar)}) times the square root of (1 + 1/${n}). `
      + 'The sample standard deviation is taken about the mean of the errors rather than about zero: the bias has already been used to shift the centre, '
      + 'so a root mean square about zero would count the bias twice. This route assumes the errors are normal, which has not been checked.'));
  }

  const whyZh = [`${pct}% 區間 ${sig(lo)} 到 ${sig(hi)}%，兩層疊起來：`
    + `參數那一層${paramSdPct === null ? '沒有另外加（這一份沒有擬合誤差可用，不是 0：驗證時擬合不準的典型大小已經混在模型誤差那一層裡，但你的數據點比驗證用的藥少、更吵、或要跨溫度外推的話，真的區間會更寬）' : `標準差 ${sig(paramSdPct)} 個百分點`}，`
    + `模型誤差那一層是 ${n} 個藥在「窗 ${cell.windowDays} 天 → 第 ${sig(cell.tDays)} 天`
    + `（往前推 ${sig(cellOut.leadRatio, 2)} 倍）」那一格實際量到的，標準差 ${sig(modelSd)} 個百分點、`
    + `平均偏 ${bias >= 0 ? '+' : ''}${sig(bias)} 個百分點（正的是高估剩餘含量），中心已經照這個偏差移過。`];
  const whyEn = [`The ${pct}% interval runs from ${sig(lo)} to ${sig(hi)}% and stacks two layers: `
    + `the parameter layer ${paramSdPct === null ? 'is not added separately (no fitting error is available for this run, which is not the same as zero: the typical fitting error of the validation drugs is already mixed into the model-error layer, but if your data have fewer points, more noise, or must be carried across temperatures, the true interval is wider)' : `has a standard deviation of ${sig(paramSdPct)} percentage points`}, `
    + `and the model-error layer is what ${n} drugs actually measured in the cell "window ${cell.windowDays} days to day ${sig(cell.tDays)} `
    + `(${sig(cellOut.leadRatio, 2)} times beyond the data)", a standard deviation of ${sig(modelSd)} percentage points `
    + `with a mean offset of ${bias >= 0 ? '+' : ''}${sig(bias)} percentage points (positive means the remaining content is overestimated); the centre has already been shifted by that offset.`];
  if (cell.beyond) {
    whyZh.push(`你要預測到第 ${sig(horizonDays)} 天，比驗證過的最遠距離（第 ${sig(cell.tDays)} 天）還遠：這裡用的是最遠那一格的誤差，真的誤差只會更大，區間偏窄。`);
    whyEn.push(`You asked for day ${sig(horizonDays)}, farther than the farthest distance validated (day ${sig(cell.tDays)}): the error of that farthest cell is used, the true error can only be larger, and the interval is too narrow.`);
  } else if (cell.tDays > horizonDays * (1 + 1e-9)) {
    whyZh.push(`誤差表沒有剛好第 ${sig(horizonDays)} 天的那一格，用的是比它遠的第 ${sig(cell.tDays)} 天那一格（不拿比較近的去套比較遠的預測），所以這個區間偏寬、偏保守。`);
    whyEn.push(`The error table has no cell at exactly day ${sig(horizonDays)}, so the cell at day ${sig(cell.tDays)}, farther out, is used (a nearer cell is never stretched over a farther prediction); the interval therefore errs wide.`);
  }
  // 窗差太多也要講：驗證那一格的數據比使用者的短＝偏寬；比較長＝真的可能更寬（差不到 1.25 倍不講）
  if (windowDays !== null && Math.abs(Math.log(cell.windowDays / windowDays)) > Math.log(1.25)) {
    const shorter = cell.windowDays < windowDays;
    whyZh.push(shorter
      ? `驗證那一格的藥只有 ${sig(cell.windowDays)} 天的數據，比這一份的 ${sig(windowDays)} 天短（誤差表沒有更接近的窗）：數據越短外推越不準，所以區間偏寬。`
      : `驗證那一格的藥有 ${sig(cell.windowDays)} 天的數據，比這一份的 ${sig(windowDays)} 天長：這一份的數據比較短，真的區間可能更寬。`);
    whyEn.push(shorter
      ? `The validation drugs in that cell had only ${sig(cell.windowDays)} days of data, shorter than the ${sig(windowDays)} days here (the table has no closer window): shorter data extrapolates worse, so the interval errs wide.`
      : `The validation drugs in that cell had ${sig(cell.windowDays)} days of data, longer than the ${sig(windowDays)} days here: with shorter data the true interval may be wider.`);
  }
  whyZh.push(`那 ${sig(modelSd)} 個百分點比量測自己的雜訊（${sig(noiseLow)}${noiseHigh === null ? '' : ` 到 ${sig(noiseHigh)}`} 個百分點）`
    + '還小，所以它是「看不出系統性偏差」，不是精密度。');
  whyEn.push(`Those ${sig(modelSd)} percentage points are smaller than the noise of the assay itself (${sig(noiseLow)}${noiseHigh === null ? '' : ` to ${sig(noiseHigh)}`} percentage points), `
    + 'so the figure means "no systematic bias is detectable" and is not a statement of precision.');
  if (isNum(h2h.flatBetter)) {
    whyZh.push(`這一格逐筆配對是引擎 ${h2h.engineBetter} 勝 ${h2h.flatBetter} 敗`
      + `${h2h.ties ? `（平手 ${h2h.ties}）` : ''}${h2h.signTestP === null ? '' : `、符號檢定 p = ${sig(h2h.signTestP, 2)}`}。`
      + (flatAtLeastAsGood
        ? `「假設完全不會變」在這個預測距離沒有比引擎差，所以${widened ? `上緣拉到 ${sig(noChangePct)}%（起點）` : '上緣本來就涵蓋得到起點'}`
          + '——資料短的時候引擎會把分析雜訊當成速率放大，區間不可以把「其實沒掉」排除掉。'
        : '引擎在這個預測距離贏過那個對照，所以沒有另外把上緣拉高。'));
    whyEn.push(`Paired drug by drug this cell is ${h2h.engineBetter} wins to ${h2h.flatBetter} losses for the engine`
      + `${h2h.ties ? ` (${h2h.ties} tied)` : ''}${h2h.signTestP === null ? '' : `, sign test p = ${sig(h2h.signTestP, 2)}`}. `
      + (flatAtLeastAsGood
        ? `Assuming no change is no worse than the engine at this prediction distance, so ${widened ? `the upper end is raised to ${sig(noChangePct)}% (the starting value)` : 'the upper end already reaches the starting value'}`
          + ': on short data the engine amplifies assay noise into a rate, and the interval must not rule out that nothing fell at all.'
        : 'The engine beats that control at this prediction distance, so the upper end was not raised any further.'));
  }
  whyZh.push('模型形狀選錯那一層沒有算進去（見 gaps），所以這個區間是在「一級是對的形狀」這個前提下才成立。');
  whyEn.push('The layer for picking the wrong model shape is not included (see gaps), so this interval holds only on the premise that first order is the right shape.');

  return freeze({
    version: INTERVAL_VERSION, lo, hi, level, point: pointPct,
    parts: { parameterSd: paramSdPct, modelSd, bias, modelFormSd: null },
    n, tier, route: routeOut, cell: cellOut,
    raw: { lo: rawLo, hi: rawHi },
    halfWidth: { lo: halfLo, hi: halfHi, model: { lo: halfLoModel, hi: halfHiModel }, parameter: paramHalf, tStar, zStar },
    noChange: { startPct: noChangePct, ...h2h, widened, covered },
    gaps: [formGap(), scopeGap(drugsIn(calib))],
    assumptions,
    why: bi(whyZh.join(''), whyEn.join(' ')),
  });
}

/**
 * 校準（SPEC 的 G7）：留一法。每次拿掉一個藥、用剩下的藥建區間、看那個藥的實測有沒有落在裡面。
 * 點估計準不準是第二位的，不確定度誠不誠實是第一位的——所以這個比例差很多就照實報，不准調到好看。
 *
 * 拿掉一個之後剩下的藥不到 `MIN_SERIES` 個，那一個就算「評不了」（skipped），不算蓋到也不算沒蓋到。
 */
export function coverage(calib, level = 0.95, opts = {}) {
  need(isObj(calib) && Array.isArray(calib.rows), 'coverage 的 calib 要是誤差表物件（要有 rows）');
  need(isNum(level) && level > 0 && level < 1, `coverage 的 level 要在 0 和 1 之間，收到 ${level}`);
  need(isObj(opts), 'coverage 的第三個參數要是物件');
  const { method = 'own', scope = 'all', basis = 'initial', startPct = null, route = 'auto' } = opts;
  need(method in METHODS, `coverage 的 method 只收 own 或 prior，收到 ${JSON.stringify(method)}`);
  need(SCOPES.includes(scope), `coverage 的 scope 只收 ${SCOPES.join('、')}，收到 ${JSON.stringify(scope)}`);

  const want = METHODS[method];
  const groups = new Map();
  for (const r of calib.rows) {
    if (r.basis !== basis || r.method !== want || !isNum(r.errorPp) || !inScope(r.form, scope)) continue;
    const k = `${r.windowDays}|${r.horizon}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }

  const cells = [];
  let evaluated = 0, covered = 0, skipped = 0, clampMiss = 0;
  for (const rs of groups.values()) {
    const members = perSeries(rs);
    const tDays = median(rs.map(r => r.tDays));
    const windowDays = rs[0].windowDays;
    let cEval = 0, cCov = 0, cSkip = 0, cClamp = 0;
    for (let i = 0; i < members.length; i++) {
      const held = members[i], rest = members.filter((_, j) => j !== i);
      if (rest.length < MIN_SERIES) { cSkip++; continue; }
      // 只留剩下那幾個藥，其餘條件跟正式用的時候一樣
      const keep = new Set(rest.map(m => m.seriesId));
      const sub = { ...calib, rows: calib.rows.filter(r => r.method !== want || keep.has(r.seriesId)) };
      const out = predictionInterval({
        pointPct: Math.min(110, Math.max(0, held.predictedPct)), horizonDays: tDays, windowDays,
        method, paramSdPct: 0, calib: sub, level, scope, basis, route, startPct,
      });
      if (out.lo === null) { cSkip++; continue; }
      cEval++;
      if (held.observedPct >= out.lo && held.observedPct <= out.hi) cCov++;
      // 沒蓋到，但沒夾到 0–100 之前是蓋得到的：那是「區間夾在 0 到 100 之間」這條規矩造成的，不是寬度不夠
      else if (held.observedPct >= Math.min(out.raw.lo, out.lo) && held.observedPct <= Math.max(out.raw.hi, out.hi)) cClamp++;
    }
    cells.push(freeze({
      windowDays, horizon: rs[0].horizon, tDays, n: members.length,
      evaluated: cEval, covered: cCov, skipped: cSkip,
      fraction: cEval ? cCov / cEval : null, missedOnlyByClamp: cClamp,
    }));
    evaluated += cEval; covered += cCov; skipped += cSkip; clampMiss += cClamp;
  }
  cells.sort((x, y) => x.windowDays - y.windowDays || x.tDays - y.tDays);

  const pct = Math.round(level * 1000) / 10;
  const frac = evaluated ? covered / evaluated : null;
  return freeze({
    version: INTERVAL_VERSION, level, method: want, scope, basis, startPct, route,
    cells,
    overall: { evaluated, covered, skipped, fraction: frac, missedOnlyByClamp: clampMiss },
    why: bi(evaluated
      ? `留一法：${evaluated} 個藥評得了，${covered} 個的實測落在 ${pct}% 區間裡面（${sig(frac * 100, 3)}%），`
        + `另外 ${skipped} 個因為拿掉之後剩下的藥不到 ${MIN_SERIES} 個、評不了。`
        + (clampMiss ? `沒蓋到的裡面有 ${clampMiss} 個是實測本身就在 0 到 100 外面（分析值可以超過標示量），區間夾在 0–100 就一定蓋不到。` : '')
      : `留一法評不了任何一個藥：每一格拿掉一個之後剩下的藥都不到 ${MIN_SERIES} 個。`,
      evaluated
        ? `Leave one out: ${evaluated} drugs could be evaluated and ${covered} of them had their measured value inside the ${pct}% interval (${sig(frac * 100, 3)}%), `
          + `while ${skipped} more could not be evaluated because fewer than ${MIN_SERIES} drugs were left after removing one.`
          + (clampMiss ? ` Of the misses, ${clampMiss} had a measured value outside 0 to 100 in the first place (an assay result may exceed the label amount), which an interval clamped to 0-100 can never cover.` : '')
        : `Leave one out could evaluate no drug at all: in every cell fewer than ${MIN_SERIES} drugs are left after removing one.`),
  });
}

/**
 * 方便用：把 `fitStability` 的參數信賴區間換算成「第 horizonDays 天的含量，百分點的標準差」。
 *
 * delta 法：y = start·e^(−∫k dt) → sd(y) ≈ y·(∫k dt)·sd(ln ∫k dt)。
 * lnLoss＝這一趟模擬實際的 ∫k dt（−ln(溫度那一份剩下的比例)）。給了就用它；沒給才退回「參考溫度的 k × 天數」，
 * 那只在一直放在參考溫度時才對：冷藏的 k 小很多，照參考溫度算會把這一層算寬好幾十倍，放得比參考溫度熱則算窄。
 * sd(ln ∫k dt)：參考溫度的速率、活化能、兩者的共變異都算進去。
 *   ln k(T) = ln k_ref − (Ea/R)(1/T − 1/T_ref)，所以 ∂/∂Ea = −(1/T − 1/T_ref)/R；
 *   T 用這一趟的等效溫度（從 ∫k dt 反推，跟平均動力學溫度同一個意思）。一直放在參考溫度時活化能那一項是 0。
 * 截距（有第 0 天的量測時多估的那一個）的不確定度沒有算進去，所以仍是下限。
 * `ci95` 是 null（兩點剛好決定兩個參數）就回 null，不硬給。
 */
export function paramSdFromFit(fit, { horizonDays, startPct = 100, daysPerMonth = 30.4375, lnLoss = null } = {}) {
  need(isObj(fit), `paramSdFromFit 要傳 fitStability 的回傳值，收到 ${JSON.stringify(fit)?.slice(0, 60)}`);
  need(isNum(horizonDays) && horizonDays > 0, `paramSdFromFit 的 horizonDays 要大於 0，收到 ${horizonDays}`);
  need(isNum(startPct) && startPct >= 0, `paramSdFromFit 的 startPct 要是 0 以上，收到 ${startPct}`);
  need(isNum(daysPerMonth) && daysPerMonth > 0, `paramSdFromFit 的 daysPerMonth 要大於 0，收到 ${daysPerMonth}`);
  need(lnLoss === null || (isNum(lnLoss) && lnLoss >= 0), `paramSdFromFit 的 lnLoss 要是 0 以上的數字或 null，收到 ${lnLoss}`);
  const k = fit.kRefPerMonth, ci = fit.ci95;
  if (!isNum(k) || k <= 0 || !isObj(ci) || !Array.isArray(ci.kRefPerMonth) || !isNum(ci.tStar) || ci.tStar <= 0) return null;
  const [klo, khi] = ci.kRefPerMonth;
  if (!isNum(klo) || !isNum(khi) || klo <= 0 || khi <= 0) return null;
  const seLnK = Math.log(khi / klo) / (2 * ci.tStar); // 區間是在 ln k 上對稱的，所以寬度除以 2t* 就是 se
  if (!isNum(seLnK) || seLnK <= 0) return null;
  const kt = lnLoss ?? k * horizonDays / daysPerMonth;
  let v = seLnK * seLnK;
  const ea = fit.eaJPerMol, R = isNum(fit.gasConstant) && fit.gasConstant > 0 ? fit.gasConstant : 8.314462618;
  if (isNum(ea) && ea > 0 && Array.isArray(ci.eaKJ) && isNum(ci.eaKJ[0]) && isNum(ci.eaKJ[1]) && kt > 0) {
    const seEa = (ci.eaKJ[1] - ci.eaKJ[0]) / (2 * ci.tStar); // kJ/mol
    const kEff = kt / (horizonDays / daysPerMonth), dInvT = -R * Math.log(kEff / k) / ea; // 1/T_等效 − 1/T_ref
    const g = -1000 * dInvT / R; // ∂ln k/∂Ea，Ea 用 kJ/mol
    v += g * g * seEa * seEa + 2 * g * (isNum(ci.covLnKEaKJ) ? ci.covLnKEaKJ : 0);
  }
  if (!(v > 0)) return null;
  return startPct * Math.exp(-kt) * kt * Math.sqrt(v);
}

// 每一種數據長度（窗）各自跟「假設完全不會變」逐點比的勝負：圖只畫 353 天那一格，短的那幾格引擎常常輸（驗收：首頁 57 比 3、區間裡 1 勝 5 敗，讀的人對不起來）
export const byWindow = c => {
  const key = r => `${r.seriesId}|${r.windowDays}|${r.tDays}`, ok = r => r.basis === 'initial' && r.predictedPct !== null && r.observedPct !== null;
  const flat = new Map((c.rows ?? []).filter(r => r.method === 'flat' && ok(r)).map(r => [key(r), r])), by = new Map();
  for (const e of (c.rows ?? []).filter(r => r.method === 'engine' && ok(r))) {
    const f = flat.get(key(e)); if (!f) continue;
    const g = by.get(e.windowDays) ?? { w: e.windowDays, win: 0, lose: 0, tie: 0, drugs: new Set() }; by.set(e.windowDays, g);
    const a = Math.abs(e.errorPp), b = Math.abs(f.errorPp); if (Math.abs(a - b) <= 1e-9) g.tie++; else if (a < b) g.win++; else g.lose++; g.drugs.add(e.seriesId);
  }
  return [...by.values()].sort((x, y) => x.w - y.w).map(g => ({ w: g.w, win: g.win, lose: g.lose, tie: g.tie, n: g.drugs.size }));
};

// 一份模擬結果配哪一種區間：畫面（摘要那一塊）與 CLI 共用，規則只寫一份。
//
// 不給區間的情況，各有理由：
//   · 沒有誤差表、剩餘含量算不出來、先結冰（結冰之後的化學流失不是主結論）、沒有安定性數據：回 null
//   · 只填了單點半衰期（ownRate）：地面回驗驗的是「拿這個藥自己的安定性數據擬合、往後推」，
//     單一個半衰期的品質（EPI Suite 這類估計常差到一個數量級）不在驗證範圍裡。
//     拿那一格的誤差給區間，等於假裝這個用法驗過（2027-01-02 驗收）：回 { iv: null, skip }
// 其餘照 interval.js：兩點實測、整張試驗表、原廠資料走 own；類別先驗走 prior（驗證的藥不到 5 個，它自己會說給不出）。
import { paramSdFromFit, predictionInterval } from './interval.js';
import { fitStability } from './fit.js';
import { endDay } from './timeline.js';

const freeze = Object.freeze;
const isNum = x => typeof x === 'number' && Number.isFinite(x);

export const OWN_RATE_SKIP = freeze({
  zh: '只填了一個半衰期的這個用法沒有驗過：地面回驗驗的是「拿這個藥自己的安定性數據擬合、往後推」，'
    + '單一個半衰期準不準（例如 EPI Suite 估的，常差到一個數量級）不在驗證範圍裡，所以不給區間。要區間，請填兩個溫度或匯入安定性試驗表。',
  en: 'Entering a single half-life is a use that has not been validated: the ground validation tests fitting a drug\u2019s own stability data and projecting forward, '
    + 'and how good one half-life is (an EPI Suite estimate, for example, is often off by an order of magnitude) lies outside it, so no interval is given. For an interval, enter two temperatures or import a stability table.',
});

/**
 * @param {object} o
 * @param {object} o.result  plan.js 的 simulate() 回傳值
 * @param {object|null} o.built  候選配方（buildMix 或 cands.js 的回傳值）；原廠傳 null
 * @param {object|null} o.calib  E1 地面回驗的誤差表（呼叫端讀進來傳給我們；本檔不讀檔）
 * @param {object|null} [o.product] 這一趟算的那一份產品（沒有候選配方時用它，例如 CLI 的原廠）
 * @param {number|null} [o.limitPct] 含量規格下限：給了才判斷「點估計過關、區間下緣沒過」
 * @returns {null | { iv, skip, low }}  low＝點估計在下限以上、區間下緣在下限以下
 */
// 這一份的數據在參考溫度下跨了幾天（誤差表的「窗」）：自己填的試驗表看擬合；原廠資料看 heatData 在參考溫度的最後一個點。
// 不知道（只填兩個溫度各一個速率）就是 null，interval.js 會在同一個預測距離取最寬的那一格，不假裝資料很長。
// 原廠胰島素的廠商數據在 25 °C 量到第 6 個月：以前當成不知道、取窗 60 天那一格，冷藏 180 天 99.83% 也被說成不能確定會過關
export function dataWindowDays(built, product = null) {
  if (isNum(built?.fit?.longestDaysAtRef)) return built.fit.longestDaysAtRef;
  const m = (built?.product ?? product)?.model, ref = m?.refTempC?.value, dpm = m?.daysPerMonth?.value;
  const at = (m?.heatData?.value ?? []).find(t => t.tempC === ref);
  const months = Math.max(...(at?.points ?? []).map(q => q.months).filter(isNum));
  return isNum(months) && months > 0 && isNum(dpm) ? months * dpm : null;
}

// 原廠那一份與它的胰島素變體沒有 buildMix 的 fit，但它們的 k 與活化能就是 heatData 用 fitStability 擬合出來的
// （逐位相同）。照樣擬合一次，參數那一層就有數字可用（驗收 C3：原廠的區間以前寫「這一份沒有擬合誤差可用」）。
// 擬合出來的 k 跟這一份 product 的 k 對不上（例如換過數據的變體）就回 null：參數那一層不拿別的模型的誤差來湊
export function heatFit(product) {
  const m = product?.model, dpm = m?.daysPerMonth?.value, heat = m?.heatData?.value, k = m?.kRefPerMonth?.value;
  if (!Array.isArray(heat) || !isNum(dpm) || !isNum(k) || k <= 0) return null;
  const pts = heat.flatMap(t => (t.points ?? []).map(p => ({ tempC: t.tempC, days: p.months * dpm, remainingPct: 100 - (p.lossPctLow + p.lossPctHigh) / 2 })));
  if (!pts.every(p => isNum(p.tempC) && isNum(p.days) && isNum(p.remainingPct))) return null;
  let f; try { f = fitStability(pts, { daysPerMonth: dpm, refTempC: m.refTempC?.value ?? null }); } catch { return null; }
  return f && isNum(f.kRefPerMonth) && Math.abs(f.kRefPerMonth / k - 1) < 1e-9 ? f : null;
}

export function rangeFor({ result: r, built = null, calib = null, product = null, limitPct = null }) {
  const left = r?.final?.remainingPct;
  // 結冰過就不能用，之後的剩餘含量只是照液態的算法往下算（跟 main.js 的 iced 同一個判斷）
  const frozen = r ? frozenIn(r) : false;
  const from = built?.stabilityFrom ?? 'own'; // 原廠與胰島素變體沒有 stabilityFrom：兩個溫度點就是它自己的數據
  if (!calib || !isNum(left) || frozen || from === 'none') return null;
  if (from === 'ownRate') return freeze({ iv: null, skip: OWN_RATE_SKIP, low: false });
  const fit = built?.fit ?? (from === 'own' ? heatFit(built?.product ?? product) : null);
  // 參數那一層照這一趟實際的溫度歷程算（∫k dt），不是「參考溫度的 k × 天數」：冷藏時後者會寬好幾十倍
  const heat = r.final?.loss?.heatPct, lnLoss = isNum(heat) && heat >= 0 && heat < 100 ? -Math.log(1 - heat / 100) : null;
  // 預測到第幾天：這一趟的最後一點。有上行或回程時比 plan.days 晚（交到手上那一刻），只在軌時就是 plan.days
  const horizonDays = endDay(r);
  let paramSd = null;
  try { paramSd = fit ? paramSdFromFit(fit, { horizonDays, lnLoss }) : null; } catch { paramSd = null; }
  const iv = predictionInterval({ pointPct: left, horizonDays, method: from === 'prior' ? 'prior' : 'own',
    paramSdPct: paramSd, calib, windowDays: dataWindowDays(built, product), startPct: 100 });
  const low = iv.lo !== null && isNum(limitPct) && left >= limitPct && iv.lo < limitPct;
  return freeze({ iv, skip: null, low });
}

// ── 判定：畫面（摘要、篩選表、其他放法、看板、測試報告）與 CLI 共用這一套 ──
// 點估計是 assay.js 的 within／out／unknown；核心三軸有一軸算不出來時，within 降成 partial。
// 點估計過關、但還不能說會過關的兩種：
//   thin＝溫度那一軸借同類文獻、那一類可用速率不到 3 筆（同類彼此差多少算不出來，1 筆撐不起「三年不過期」）
//   low ＝含模型誤差的區間下緣在下限以下
// rangeOf 是函式：thin 的時候不用算區間
export const CORE = freeze(['radiation', 'temperature', 'freezing']);
export const pointVerdict = f => (f.verdict === 'within' && CORE.some(a => f.unknownAxes.includes(a)) ? 'partial' : f.verdict);
export const thinPrior = built => built?.stabilityFrom === 'prior' && !((built.prior?.refRate?.n ?? 0) >= 3);
export const frozenIn = r => r.limitingAxis === 'freezing' || (r.events ?? []).some(e => e.type === 'freeze');
export function verdictFor(r, built, rangeOf = () => null, endsOf = () => null) {
  const v = pointVerdict(r.final);
  if (v !== 'within' || frozenIn(r)) return v;
  // 含量沒事，但含量以外的終點在這一趟裡先碰到規格（例如填了每日最大劑量、單一降解產物超過 ICH Q3B 的門檻）。
  // 降解產物那兩列是最壞的情況（少掉的藥全部算成一種產物），所以是「還不能說會過關」，不是「超出」
  const first = endsOf()?.first;
  if (first && first.endpointId !== 'assay') return 'endOver';
  return thinPrior(built) ? 'thin' : rangeOf()?.low ? 'low' : v;
}

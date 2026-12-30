// 把推估變成一份可否證的猜想目錄：每一條都寫清楚它靠什麼成立、什麼結果會推翻它、驗一次要花什麼、值不值得驗。
// 純函式：不碰畫面、不產 HTML、不讀檔，只 import 同樣純計算的 akin.js（「這個數字怎麼來的」已經在那邊結構化過，這裡不重做）。
//
// 為什麼要這一支：這個實驗室算出來的東西全部是預測，沒有人在太空實測過，使用者手上也沒有工作檯。能交到別人手上的
// 只有「可否證的猜想」本身。2026-12 Anthropic 的 Claude Conjectures 證明這個結構值錢（AI 掃公開資料 → 產出猜想 →
// 交給有工作檯的人驗），但那份目錄挨了批評：裡面有嚴重錯誤，270 條裡只有 4 條拿到初步支持。所以這一支的重點不是
// 「多生幾條」，是誠實性——寧可一條都不生，也不生一條編出來的。
//
// 鐵律（違反就是這個模組失去用處）：
//   1. 算不出來的軸不產猜想。axes[a].used === null 的軸，誠實的輸出是「這條軸沒有數字」，不是編一個預測。
//      （23 個真藥的端到端驗證裡有 22 個只算得出輻射那一軸，剩餘含量是留空的。這些藥產出的猜想就是少，照實少。）
//   2. 不確定範圍一律從真實的數字推：類推值用 akin.js 的留一驗證，熱流失用廠商自己報的上下限，
//      輻射用量到的劑量率範圍。推不出範圍就寫「範圍未知」並說明為什麼，不抓一個 ±10%。
//   3. 查到的實測值不可說成推估、類推不可說成量測、外推不可說成內插。三者在 restsOn 裡分開列，名稱不混用。
//   4. measure 一定要先寫出地面上能驗到什麼程度。只寫「送上太空測」的猜想沒有人會接，程式裡用 need() 擋住。
//
// 排序原則（整個模組的靈魂）：一條猜想值得驗，是因為它又是承重的、又是搖晃的。
//   只承重不搖晃＝已經知道答案，不用驗；只搖晃不承重＝錯了也沒差。
//   所以 rank = loadBearing × shaky，兩個量一起吃，不只按不確定度排。權重與門檻全部攤在 CONJECT_RULES 給人對帳。

import { explainOne, AKIN_VALIDATION, AKIN_LIMITS } from './akin.js';

const AXIS_IDS = ['radiation', 'temperature', 'freezing', 'vacuum', 'microgravity', 'light'];
const DAY = 86400, K0 = 273.15;

// ── 代價等級 ──
// 只分三級，照「驗一次要動用什麼」分，不是照錢的絕對值（錢隨機構差很多，級別不會）。
const COST = {
  groundAccelerated: { order: 0, zh: '地面加速試驗', en: 'accelerated test on the ground' },
  groundLongRun: { order: 1, zh: '地面長期試驗', en: 'long-run test on the ground' },
  orbit: { order: 2, zh: '要送上軌道', en: 'requires a flight' },
};

// ── 門檻與權重 ──
// 每一個都要寫得出來路；寫不出來路的就不要有這個門檻。
const RULES = {
  // shaky 的五個成分。權重是「這一項錯掉的時候，整條猜想有多沒救」的排序，加起來是 1。
  // 不適用的成分 raw 記 0（例如熱流失不靠任何類推值，readAcross 那一項就是 0），所以滿分很難拿到——
  // 這是刻意的：分數只拿來排序，不拿來當「有幾成把握」講。
  shakyWeights: { readAcross: 0.30, spread: 0.20, distance: 0.10, extrapolation: 0.25, band: 0.15 },
  // 下限：有些事情一旦成立，不管加權和算出來多小，搖晃程度都不會低於這個數
  shakyFloors: {
    noBand: 0.60,      // 連範圍都推不出來：這條猜想連「差多少才算被推翻」都說不清楚
    bound: 0.30,       // 中央值是單邊的上限／下限，不是預測值（照被夾住的那一塊佔總量的比例打折）
  },
  // 把原始數字壓成 0–1 的刻度。來路：
  spreadFull: 30,      // 鄰居之間差 30 倍＝akin.js 的 SPREAD_WIDE，那一格只剩 41% 落在 3 倍內
  distanceFull: 3.0,   // akin.js 與 koh.js 的距離上限，比這遠就不算像
  extrapolationFull: 100, // 外推 100 倍（兩個數量級）當成滿檔。沒有驗證資料可以訂這個數，所以它只用來排序，不寫進使用者看得到的字
  bandFull: 10,        // 範圍寬到 10 倍＝只剩「大概在這一帶」
  // loadBearing：要錯幾倍才會翻掉「帶不帶上去」的決定。跟這條猜想自己的範圍比，
  // 範圍已經跨過界線＝這條決定答案（1.0）；還要再差半個數量級才翻得掉＝只剩一半。
  flipDecades: 0.5,
  looseBoundLeverage: 0.5, // 分配算不出來時，速率常數不影響現在這個數字，但它決定上限能不能收緊
  confidenceRaw: { measured: 0, good: 0.4, rough: 0.8, none: 1 }, // akin.js 的 confidence.level → 0–1
  sortKeys: ['rank 由大到小', 'loadBearing 由大到小', 'cheapness 由便宜到貴', 'id 字典序'],
  rank: 'loadBearing.score × shaky.score',
};

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`conject：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isBi = x => isText(x?.zh) && isText(x?.en);
const num = x => (Number.isFinite(x) ? x : null);
const clamp01 = x => Math.min(1, Math.max(0, x));
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const joinBi = (list, zh, en) => bi(list.map(x => x.zh).join(zh), list.map(x => x.en).join(en));
// src/mix.js 的 slug 的副本（那邊沒有匯出）。provenance 的名稱要對回 parts 的代號，靠的就是這個
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';

/** 百分比：3 位有效數字，但 1 以上最多兩位小數（89.4511 → 89.45、0.0307285 → 0.0307） */
// 這三個格式化函式都擋 null：沒有數字的東西被寫進猜想的字句，就是鐵律 1 破了，要當掉而不是生一句話出來
const mustNum = (x, what) => { need(Number.isFinite(x), `鐵律 1：要寫成${what}的值是 ${x}，沒有數字的東西不可以被寫進猜想的字句裡`); return x; };
const pct = x => { mustNum(x, '百分比'); return String(Number(Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(3))); };
const fold = x => { mustNum(x, '倍率'); return String(x >= 100 ? Math.round(x) : Number(x.toPrecision(3))); };
const days = x => { mustNum(x, '天數'); return String(Math.round(x)); };

// ── 一、把輸入攤平 ──
// run 可以是 assay.js 的 snapshot()，也可以是 plan.js 的 simulate() 回傳值（它把 snapshot 放在 .final，
// 外面還多帶了計畫、熱模型與整段的時間序列）。兩種都吃得下，而且時間序列有就用它的，不自己重算。
function readRun(run) {
  need(isObj(run), 'run 要是 assay.js 的 snapshot() 或 plan.js 的 simulate() 回傳值');
  const snap = isObj(run.final) && isObj(run.final.axes) ? run.final : run;
  need(isObj(snap.axes) && Array.isArray(snap.vector), 'run 裡找不到 axes／vector：不是 snapshot 也不是 simulate 的結果');
  need(isObj(snap.loss) && isObj(snap.radicals) && isObj(snap.crossings), 'run 缺 loss／radicals／crossings');
  const series = Array.isArray(run.t) && Array.isArray(run.remainingPct) && isObj(run.axes?.radiation)
    ? { tDays: run.t, remainingPct: run.remainingPct, used: Object.fromEntries(AXIS_IDS.map(a => [a, run.axes[a]?.used ?? null])) }
    : null;
  return { snap, series, outer: snap === run ? null : run };
}

/** 情境：claim 裡要寫得出「在哪裡、幾度、多少劑量、放多久」。snapshot 本身沒有溫度，所以溫度一定要由 opts 或 simulate 的結果給 */
function readScenario(snap, outer, opts) {
  const o = isObj(opts) ? opts : {};
  const endS = num(snap.t), runDays = endS === null ? null : endS / DAY;
  const plan = outer?.plan ?? null, thermal = outer?.thermal ?? null;
  const d = num(o.days) ?? num(plan?.days) ?? runDays;
  need(d !== null && d > 0, '算不出這一趟放了幾天：snapshot 的 t 是空的，opts.days 也沒有給');
  // 溫度：opts 優先（呼叫端說了算），其次 simulate 的熱模型。兩個都沒有就記 null，claim 裡就不寫溫度
  const tempC = num(o.tempC) ?? num(thermal?.mktC);
  const lo = num(o.tempMinC) ?? num(thermal?.minC), hi = num(o.tempMaxC) ?? num(thermal?.maxC);
  // 等溫：呼叫端明講 isothermal: true，或熱模型量到的最高最低只差 0.05 度以內。等溫才算得出中途每一天的預測值。
  // 只給一個 opts.tempC 不算——那可能只是標稱溫度，溫度其實在變的話，照等溫公式推出來的中途預測值就是編的。
  const isothermal = o.isothermal === true || (o.isothermal !== false && lo !== null && hi !== null && Math.abs(hi - lo) < 0.05);
  const doseGy = num(snap.doseGy);
  const ratePerDay = num(o.doseRatePerDay) ?? num(outer?.environment?.doseRatePerDay?.value) ?? (doseGy === null ? null : doseGy * 1000 / d);
  return freeze({
    label: isBi(o.label) ? o.label : bi(o.where === 'outside' ? '艙外' : 'ISS 艙內', o.where === 'outside' ? 'outside the station' : 'inside the ISS cabin'),
    days: d, tempC, tempMinC: lo, tempMaxC: hi, isothermal,
    doseGy, doseRateMilligrayPerDay: ratePerDay,
    sealed: o.sealed ?? plan?.sealed ?? null, where: o.where ?? plan?.where ?? null,
  });
}

/** 情境寫成一句話，放進 claim 裡。沒有的欄位就不寫，不要補一個假的 */
function scenarioText(s) {
  const zh = [], en = [];
  if (s.tempC !== null) { zh.push(`${Number(s.tempC.toPrecision(3))} °C`); en.push(`${Number(s.tempC.toPrecision(3))} °C`); }
  else if (s.tempMinC !== null && s.tempMaxC !== null) { zh.push(`${Number(s.tempMinC.toPrecision(3))} 到 ${Number(s.tempMaxC.toPrecision(3))} °C`); en.push(`${Number(s.tempMinC.toPrecision(3))} to ${Number(s.tempMaxC.toPrecision(3))} °C`); }
  if (s.doseRateMilligrayPerDay !== null) { zh.push(`${Number(s.doseRateMilligrayPerDay.toPrecision(3))} mGy/天`); en.push(`${Number(s.doseRateMilligrayPerDay.toPrecision(3))} mGy/day`); }
  if (s.sealed === true) { zh.push('密封'); en.push('sealed'); }
  if (s.sealed === false) { zh.push('沒有密封'); en.push('unsealed'); }
  const inside = zh.length ? `（${zh.join('、')}）` : '', insideEn = en.length ? ` (${en.join(', ')})` : '';
  return {
    withDays: bi(`${s.label.zh}${inside}放 ${days(s.days)} 天`, `${s.label.en}${insideEn} for ${days(s.days)} days`),
    // 只講條件、不講天數：猜想本身在講「第幾天」的時候用這個，不然會寫出「放 900 天…會在第 960 天跌破」這種自相矛盾的話
    conditions: bi(`${s.label.zh}${inside}`, `${s.label.en}${insideEn}`),
  };
}

// ── 二、資料窗：模型是在哪一段資料上配出來的 ──
// 熱流失的資料窗決定「哪一步是外推、外推多遠」。優先用廠商自己量到的點（model.heatData），
// 那是真的有人量過的溫度與月數；沒有那些點的時候（自己填兩個溫度各放一個月的配方），資料窗就是 1 個月，理由寫出來。
function heatWindow(product) {
  const m = product.model, rows = Array.isArray(m.heatData?.value) ? m.heatData.value : [];
  const temps = rows.map(r => num(r.tempC)).filter(x => x !== null);
  const months = rows.flatMap(r => (r.points ?? []).map(p => num(p.months))).filter(x => x !== null);
  if (temps.length && months.length) return {
    tempC: [Math.min(...temps), Math.max(...temps)], months: Math.max(...months),
    sources: m.heatData.sources ?? [],
    why: bi(`資料窗照廠商量到的點：溫度 ${Math.min(...temps)} 到 ${Math.max(...temps)} °C，最長 ${Math.max(...months)} 個月。`,
            `The data window is taken from the manufacturer's measured points: ${Math.min(...temps)} to ${Math.max(...temps)} °C, up to ${Math.max(...months)} months.`),
  };
  const lo = num(m.minDataTempC?.value) ?? num(m.refTempC.value), hi = num(m.maxDataTempC.value);
  const a = Math.min(lo, hi), b = Math.max(lo, hi);
  return {
    tempC: [a, b], months: 1, sources: [],
    why: rows.length
      ? bi(`安定性資料只記了溫度、沒有記每一點放了幾個月（${a} 與 ${b} °C），所以資料窗的時間長度只能照每月的流失速度當成 1 個月。`,
           `The stability data record temperatures but not how many months each point ran (${a} and ${b} °C), so the data window can only be taken as one month, from the monthly loss rate.`)
      : bi(`沒有逐點的安定性資料，只有兩個溫度各放一個月掉多少（${a} 與 ${b} °C），所以資料窗的時間長度就是 1 個月。`,
           `There are no point-by-point stability data, only the loss after one month at each of two temperatures (${a} and ${b} °C), so the data window is one month long.`),
  };
}

/** 溫度外推到什麼程度：照這個活化能，情境溫度的速度是資料邊界那一點的幾倍。在資料窗裡面就是內插（fold 1） */
function tempExtrapolation(product, tempC, win) {
  if (tempC === null) return null;
  const [lo, hi] = win.tempC;
  if (tempC >= lo && tempC <= hi) return { kind: 'interpolation', fold: 1, edgeC: null, outsideC: 0 };
  const edge = tempC < lo ? lo : hi, Ea = product.model.activationEnergy.value, R = product.model.gasConstant.value;
  const ratio = Math.exp(-Ea / R * (1 / (tempC + K0) - 1 / (edge + K0))); // 情境溫度的速度 ÷ 資料邊界那一點的速度
  return { kind: 'extrapolation', fold: Math.max(ratio, 1 / ratio), ratio, edgeC: edge, outsideC: Math.abs(tempC - edge) };
}

// ── 三、不確定範圍：一律從真實的數字推 ──
// 熱流失：廠商自己報的上下限。例如胰島素 37 °C 放 1 個月那一點寫 2.2–2.8%，相對差 1.27 倍——
// 模型是配在其中一個代表值上的，所以真值可以在那 1.27 倍裡的任何地方。把它平均分到中央值兩邊（各 √1.27 倍），
// 換算成速率常數 k 的倍率（流失 = 100(1−e^(−kt))，k 乘幾倍就是 kt 乘幾倍），再換回流失百分比。
function heatBand(product, lossPct, win) {
  const rows = Array.isArray(product.model.heatData?.value) ? product.model.heatData.value : [];
  let worst = 1, at = null;
  for (const r of rows) for (const p of r.points ?? []) {
    const lo = num(p.lossPctLow), hi = num(p.lossPctHigh);
    if (lo === null || hi === null || lo <= 0) continue;
    if (hi / lo > worst) { worst = hi / lo; at = { tempC: r.tempC, months: p.months, lossPctLow: lo, lossPctHigh: hi }; }
  }
  if (lossPct === null) return null;
  if (worst <= 1 || at === null) return freeze({
    kind: 'none', lowPct: null, highPct: null, fold: null, bound: null,
    why: rows.length
      ? bi('廠商量到的每一點都只報一個值、沒有上下限，所以這一軸的範圍推不出來。', 'Every point the manufacturer reports is a single value with no range, so no band can be derived for this axis.')
      : bi('這個配方只有兩個溫度各放一個月掉多少，各一個數字、沒有上下限，所以這一軸的範圍推不出來。', 'This formulation has only the loss after one month at each of two temperatures, one number each with no range, so no band can be derived for this axis.'),
  });
  const kFold = Math.sqrt(worst), kt = -Math.log(1 - lossPct / 100);
  const low = 100 * (1 - Math.exp(-kt / kFold)), high = 100 * (1 - Math.exp(-kt * kFold));
  return freeze({
    kind: 'measuredSpread', lowPct: low, highPct: high, fold: worst, kFold, bound: null,
    worstPoint: freeze({ ...at }), sources: product.model.heatData.sources ?? [],
    why: bi(`範圍從廠商自己報的上下限推：量到的點裡相對差最大的是 ${at.tempC} °C 放 ${at.months} 個月那一點（${at.lossPctLow}–${at.lossPctHigh}%，差 ${fold(worst)} 倍）。模型配在其中一個代表值上，所以把這 ${fold(worst)} 倍平均分到中央值兩邊（速率常數各乘、除 ${fold(kFold)} 倍）。`,
            `The band is derived from the manufacturer's own reported range: of the measured points, the widest relative spread is at ${at.tempC} °C after ${at.months} month(s) (${at.lossPctLow}–${at.lossPctHigh}%, a factor of ${fold(worst)}). The model is fitted to one representative value, so that factor of ${fold(worst)} is split evenly either side of the central value (the rate constant multiplied and divided by ${fold(kFold)}).`),
  });
}

// 輻射：量到的劑量率範圍。流失跟累積劑量成正比（還沒到上限之前），所以劑量率的範圍直接就是流失的範圍。
// 情境用的劑量率要落在量到的範圍裡才拿來用——拿 ISS 艙內量到的範圍去框火星的劑量是不對的。
// 不論範圍推不推得出來，輻射這一軸的中央值本來就是上限（水合電子、氫原子、過氧化氫全部算在有效成分頭上），所以 bound 一律是 upper。
function radBand(product, lossPct, scenario) {
  const r = product.model.issDoseRangeMilligrayPerDay, span = Array.isArray(r?.value) ? r.value.map(num) : null;
  const rate = scenario.doseRateMilligrayPerDay;
  const base = { bound: 'upper', boundWhy: bi('水合電子、氫原子與過氧化氫全部算在有效成分頭上，所以這個數字是上限，不是預測值：真的量到的流失會比它低。', 'Hydrated electrons, hydrogen atoms and hydrogen peroxide are all counted against the active ingredient, so this figure is an upper bound rather than a prediction: a measured loss will fall below it.') };
  if (lossPct === null) return null;
  if (!span || span.some(x => x === null) || rate === null || rate < span[0] || rate > span[1]) return freeze({
    ...base, kind: 'boundOnly', lowPct: 0, highPct: lossPct, fold: null,
    why: bi(`${rate === null ? '算不出這一趟的劑量率' : `這一趟的劑量率 ${Number(rate.toPrecision(3))} mGy/天 不在量到的範圍裡`}，所以範圍只能說「不超過中央值」，上下限推不出來。`,
            `${rate === null ? 'The dose rate for this run could not be determined' : `The dose rate for this run, ${Number(rate.toPrecision(3))} mGy/day, falls outside the measured range`}, so the band can say no more than "not above the central value"; no upper and lower limits can be derived.`),
  });
  const low = lossPct * span[0] / rate, high = lossPct * span[1] / rate;
  return freeze({
    ...base, kind: 'measuredRange', lowPct: low, highPct: high, fold: span[1] / span[0], sources: r.sources ?? [],
    why: bi(`範圍從量到的劑量率推：${span[0]}–${span[1]} mGy/天（${r.note || '量到的範圍'}），這一趟用的 ${Number(rate.toPrecision(3))} mGy/天 落在裡面。流失跟累積劑量成正比，所以劑量率差 ${fold(span[1] / span[0])} 倍，流失就差 ${fold(span[1] / span[0])} 倍。`,
            `The band is derived from the measured dose rate: ${span[0]}–${span[1]} mGy/day, inside which the ${Number(rate.toPrecision(3))} mGy/day used for this run falls. The loss is proportional to the accumulated dose, so a factor of ${fold(span[1] / span[0])} in dose rate is a factor of ${fold(span[1] / span[0])} in loss.`),
  });
}

/** 類推值的範圍：akin.js 的留一驗證。分子量 150 以上用像藥的那一組，以下用全部 890 筆那一組——不可以挑好看的那一組 */
function readAcrossBand(value, mw) {
  const drugLike = Number.isFinite(mw) && mw >= AKIN_LIMITS.drugLikeMw;
  const v = drugLike ? AKIN_VALIDATION.drugLike : AKIN_VALIDATION.all;
  const F = 3; // 留一驗證報的就是「落在 3 倍以內」的比例，所以範圍取 ÷3 到 ×3，不另外訂一個數
  return freeze({
    kind: 'leaveOneOut', low: value / F, high: value * F, fold: F * F, bound: null,
    coveragePct: v.within3, medianFold: v.median, drugLike,
    why: drugLike
      ? bi(`範圍照留一驗證訂：像藥的分子（分子量 ${AKIN_LIMITS.drugLikeMw} 以上）中位誤差 ${v.median} 倍、${v.within3}% 落在 3 倍以內，所以寫成類推值的 ÷3 到 ×3。`,
           `The band follows the leave-one-out validation: for drug-like molecules (molecular weight ${AKIN_LIMITS.drugLikeMw} and above) the median error is a factor of ${v.median} and ${v.within3}% fall within a factor of 3, so the band is the read-across value divided and multiplied by 3.`)
      : bi(`這一味不在那批像藥的分子裡（分子量 ${AKIN_LIMITS.drugLikeMw} 以上），對得上的是全部 ${AKIN_VALIDATION.all.n} 筆那一組：中位 ${v.median} 倍、${v.within3}% 落在 3 倍以內，所以寫成類推值的 ÷3 到 ×3。`,
           `This ingredient is not among the drug-like molecules (molecular weight ${AKIN_LIMITS.drugLikeMw} and above), so the applicable figures are those for all ${AKIN_VALIDATION.all.n} compounds: a median factor of ${v.median} with ${v.within3}% within a factor of 3; the band is therefore the read-across value divided and multiplied by 3.`),
  });
}

// ── 四、搖晃程度 ──
// parts：每一項是 { id, raw, why }，raw 是 0–1。權重在 RULES.shakyWeights，不適用的成分 raw 記 0。
// floors：{ id, value, why }，加權和再小也不會低於這裡面最大的那一個。
function shakyOf(parts, floors = []) {
  const rows = parts.map(p => {
    const w = RULES.shakyWeights[p.id] ?? fail(`shaky 沒有這一項的權重：${p.id}`);
    const raw = clamp01(p.raw);
    need(p.why == null || isBi(p.why), `shaky 的 ${p.id} 的 why 要有中文與英文，或是 null（不適用）`);
    return { id: p.id, weight: w, raw, contribution: w * raw, why: p.why ?? null };
  });
  const sum = rows.reduce((a, r) => a + r.contribution, 0);
  const hit = floors.filter(f => f.value > sum).sort((a, b) => b.value - a.value)[0] ?? null;
  const score = clamp01(hit ? hit.value : sum);
  const loud = rows.filter(r => r.contribution > 0 && r.why).sort((a, b) => b.contribution - a.contribution);
  const text = hit
    ? joinBi([bi(`搖晃程度 ${score.toFixed(2)}，由下限訂的：${hit.why.zh}`, `Uncertainty ${score.toFixed(2)}, set by a floor: ${hit.why.en}`)], '', ' ')
    : loud.length
      ? joinBi([bi(`搖晃程度 ${score.toFixed(2)}，主要來自：`, `Uncertainty ${score.toFixed(2)}, mostly from: `), joinBi(loud.map(r => r.why), '；', '; ')], '', '')
      : bi(`搖晃程度 ${score.toFixed(2)}：沒有一項可量的不確定來源。`, `Uncertainty ${score.toFixed(2)}: no quantifiable source of uncertainty applies.`);
  return freeze({ score, parts: rows, floors: floors.map(f => ({ ...f })), floorApplied: hit?.id ?? null, text });
}

const scaleFold = (f, full) => (f === null || !(f > 1) ? 0 : clamp01(Math.log10(f) / Math.log10(full)));

// ── 五、承重程度 ──
// 「這條如果錯了，會不會改變帶不帶上去的決定」。決定的界線是「流失用完允許量」，也就是 used = 1。
// 要錯幾倍才翻得掉（foldToFlip）跟這條猜想自己的範圍（bandFold）比：
//   範圍已經跨過界線 → 這條就是在決定答案，1.0
//   還要再差 10^flipDecades 倍才翻得掉 → 0.5，再遠就更低
// 這樣「只承重不搖晃」（離界線很遠、範圍又窄）跟「只搖晃不承重」都會被壓下去。
function leverageOf(used, bandFold, { what, extra = 1, extraWhy = null } = {}) {
  if (used === null || !(used > 0)) return { score: 0, foldToFlip: null, straddles: false, why: bi(`${what.zh}沒有數字，談不上承重。`, `${what.en} has no number, so it cannot be load-bearing.`) };
  const flip = used >= 1 ? used : 1 / used;        // 要縮小幾倍（已經超過）或放大幾倍（還沒超過）才碰到界線
  const band = bandFold === null || !(bandFold > 1) ? 1 : bandFold;
  const straddles = flip <= band;
  const base = straddles ? 1 : 1 / (1 + (Math.log10(flip / band) / RULES.flipDecades) ** 2);
  const score = clamp01(base * extra);
  const head = straddles
    ? bi(`${what.zh}只要差 ${fold(flip)} 倍就跨過規格界線，而它自己的範圍就有 ${fold(band)} 倍寬——範圍已經跨過界線，這一條在決定答案。`,
         `${what.en} needs to be wrong by only a factor of ${fold(flip)} to cross the specification boundary, and its own band is already ${fold(band)} wide: the band straddles the boundary, so this conjecture decides the answer.`)
    : bi(`${what.zh}要差 ${fold(flip)} 倍才跨得過規格界線，比它自己的範圍（${fold(band)} 倍）還遠 ${fold(flip / band)} 倍，所以就算錯了，帶不帶上去的答案多半不變。`,
         `${what.en} would have to be wrong by a factor of ${fold(flip)} to cross the specification boundary, which is ${fold(flip / band)} times beyond its own band (a factor of ${fold(band)}), so being wrong would most likely not change the answer.`);
  return { score, foldToFlip: flip, straddles, why: extraWhy ? joinBi([head, extraWhy], '', ' ') : head };
}

// ── 六、取樣時間表與中途的預測值 ──
// 地面上要照做的話，得知道哪一天量、那一天模型說多少。等溫的時候可以從終點往回推（熱流失 kt 跟時間成正比、
// 輻射流失跟累積劑量成正比），溫度會變的時候就只給日期、預測值留 null——不拿一個等溫的數字冒充。
const LADDER = [0, 30, 90, 180, 360, 540, 720];
function scheduleDays(total) {
  const list = LADDER.filter(d => d < total).concat(total);
  return [...new Set(list)].sort((a, b) => a - b);
}

function scheduleFor({ scenario, series, heatPct, radPct, heatB, radB, want }) {
  const ds = scheduleDays(scenario.days);
  const fromSeries = d => {
    if (!series) return null;
    const i = series.tDays.findIndex(x => x >= d - 1e-9);
    if (i < 0) return null;
    const v = want === 'remaining' ? series.remainingPct[i] : series.used[want];
    return Array.isArray(v) ? num(v[i]) : num(v);
  };
  const share = d => d / scenario.days;
  const heatAt = (L, d) => (L === null ? null : 100 * (1 - (1 - L / 100) ** share(d)));  // kt ∝ t（等溫）
  const radAt = (L, d) => (L === null ? null : L * share(d));                            // 流失 ∝ 累積劑量
  return freeze(ds.map(d => {
    const ser = fromSeries(d);
    if (!scenario.isothermal && ser === null) return { day: d, predicted: null, lowPct: null, highPct: null, from: 'none' };
    if (ser !== null && !scenario.isothermal) return { day: d, predicted: ser, lowPct: null, highPct: null, from: 'series' };
    const h = heatAt(heatPct, d), r = radAt(radPct, d);
    const hLo = heatAt(heatB?.lowPct ?? null, d), hHi = heatAt(heatB?.highPct ?? null, d);
    const rLo = radAt(radB?.lowPct ?? null, d), rHi = radAt(radB?.highPct ?? null, d);
    if (want === 'remaining') {
      const mid = h === null || r === null ? null : 100 - h - r;
      return { day: d, predicted: mid, lowPct: hHi === null || rHi === null ? null : 100 - hHi - rHi, highPct: hLo === null || rLo === null ? null : 100 - hLo - rLo, from: 'isothermal' };
    }
    if (want === 'temperature') return { day: d, predicted: h, lowPct: hLo, highPct: hHi, from: 'isothermal' };
    return { day: d, predicted: r, lowPct: rLo, highPct: rHi, from: 'isothermal' };
  }));
}

// 最早在哪一天就能被推翻：第一個「模型說已經掉得夠多、量得出來」的取樣點。
// 判準是模型預測的移動量有沒有大過量測本身分得出來的差距——比解析度還小的差別，量了也分不出對錯，
// 所以那種「驗得到」是假的。解析度預設 1 個百分點，是安定性指示型 HPLC 含量測定的一般重複性（呼叫端可以改）。
const ASSAY_RESOLUTION_PCT = 1.0;
function earliestFalsification(schedule, kind, resolutionPct = ASSAY_RESOLUTION_PCT) {
  for (const s of schedule) {
    if (s.day <= 0 || s.predicted === null) continue;
    const move = kind === 'remaining' ? 100 - s.predicted : s.predicted;  // 剩餘含量看離 100% 多遠，流失百分比看它自己
    if (move >= resolutionPct) return { day: s.day, movePct: move, resolutionPct };
  }
  return null;
}

// ── 七、每一條猜想 ──
function build(c) {
  // 程式裡擋住「只寫送上太空測」：每一條都要先寫出地面上能驗到什麼程度
  need(isBi(c.claim) && isBi(c.falsifies), `${c.id} 的 claim 或 falsifies 缺中文或英文`);
  need(isObj(c.measure) && isBi(c.measure.ground), `${c.id} 的 measure 沒有寫地面上能驗到什麼程度`);
  need(isBi(c.measure.what) && isBi(c.measure.how), `${c.id} 的 measure 沒有寫量什麼或用什麼方法`);
  need(c.cheapness in COST, `${c.id} 的代價等級不對：${c.cheapness}`);
  need(isObj(c.restsOn), `${c.id} 沒有 restsOn`);
  const rank = c.loadBearing.score * c.shaky.score;
  const why = c.loadBearing.score < 0.1 && c.shaky.score >= 0.3
    ? bi('搖晃但不承重：就算錯了，帶不帶上去的答案不變，所以排在後面。', 'Shaky but not load-bearing: being wrong would not change the answer, so it ranks low.')
    : c.shaky.score < 0.1 && c.loadBearing.score >= 0.3
      ? bi('承重但不搖晃：這一條會決定答案，但它已經夠確定了，驗它拿不到新東西。', 'Load-bearing but not shaky: it decides the answer, but it is already certain enough that verifying it would buy nothing.')
      : c.loadBearing.score < 0.1 && c.shaky.score < 0.1
        ? bi('既不承重也不搖晃：排在最後。', 'Neither load-bearing nor shaky: it ranks last.')
        : bi('又承重又搖晃：它會決定帶不帶上去，而現在答不出來——這種才值得花錢驗。', 'Both load-bearing and shaky: it decides whether the product can go, and the answer is not known — this is the kind worth paying to verify.');
  return {
    ...c, rank, rankWhy: why,
    cheapnessName: bi(COST[c.cheapness].zh, COST[c.cheapness].en),
    cheapnessOrder: COST[c.cheapness].order,
  };
}

/** restsOn 寫成一段話。三類分開講，名稱不混用：實測值／類推／外推 */
function restsOnText(r) {
  const list = [];
  if (r.measured.length) list.push(bi(`靠這些實測值：${r.measured.map(x => x.what.zh).join('、')}。`, `It rests on these measured values: ${r.measured.map(x => x.what.en).join(', ')}.`));
  if (r.readAcross.length) list.push(bi(`這些是類推來的、不是量出來的：${r.readAcross.map(x => `${x.what.zh}（借了 ${x.borrowedFrom.join('、')}，最近的距離 ${Number(x.nearestDistance.toPrecision(2))}，彼此差 ${fold(x.foldSpread)} 倍）`).join('；')}。`,
    `These are read across, not measured: ${r.readAcross.map(x => `${x.what.en} (borrowed from ${x.borrowedFrom.join(', ')}, nearest distance ${Number(x.nearestDistance.toPrecision(2))}, differing among themselves by a factor of ${fold(x.foldSpread)})`).join('; ')}.`));
  for (const e of r.extrapolations) {
    // step 是「這一步是外推還是內插」，kind 是「哪一個維度」（時間／溫度）。兩者不可以混用：
    // 拿 kind 去判內插的話，內插會被寫成「是外推，外推 1 倍」，那就是把內插說成外推。
    need(e.step === 'extrapolation' || e.step === 'interpolation', `restsOn 的 ${e.kind} 沒有寫是外推還是內插`);
    need(e.step === 'interpolation' || e.fold > 1, `${e.kind} 標成外推，倍率卻是 ${e.fold}`);
    list.push(e.step === 'interpolation'
      ? bi(`${e.what.zh}，這一步是內插，不是外推。`, `${e.what.en}: this step is an interpolation, not an extrapolation.`)
      : bi(`${e.what.zh}，這一步是外推，外推 ${fold(e.fold)} 倍。`, `${e.what.en}: this step is an extrapolation, by a factor of ${fold(e.fold)}.`));
  }
  for (const b of r.bounds) list.push(bi(`${b.what.zh}是單邊的${b.direction === 'upper' ? '上限' : '下限'}，不是預測值。`, `${b.what.en} is a one-sided ${b.direction} bound, not a prediction.`));
  for (const m of r.missing) list.push(bi(`${m.what.zh}沒有數字：${m.why.zh}`, `${m.what.en} has no number: ${m.why.en}`));
  return list.length ? joinBi(list, '', ' ') : bi('沒有記下這條猜想靠什麼成立。', 'What this conjecture rests on was not recorded.');
}

const emptyRests = () => ({ measured: [], readAcross: [], extrapolations: [], bounds: [], missing: [] });

/** provenance 的一味 → restsOn 要用的那幾欄。akin.js 已經把這些結構化過，這裡只是搬過來，不重算 */
function fromProvenance(entry) {
  const x = explainOne(entry);
  const d0 = x.borrowed.length ? Math.min(...x.borrowed.map(f => f.distance)) : null;
  return { explain: x, nearestDistance: d0, foldSpread: x.spread?.fold ?? null, level: x.confidence.level };
}

// ── 八、對外 ──

/** 哪些軸因為沒有數字而不產猜想。這是鐵律 1 的另一半：照實說沒有，不要編一個預測 */
export function gaps(run, product, opts) {
  const { snap, outer } = readRun(run);
  need(isObj(product?.model) && Array.isArray(product.axes), 'product 要是 assay.js 的 loadProduct() 回傳值');
  const s = readScenario(snap, outer, opts);
  const name = a => product.axes.find(x => x.id === a)?.name ?? bi(a, a);
  return freeze(AXIS_IDS.filter(a => snap.axes[a].used === null || snap.axes[a].grade === '—' || (a === 'freezing' && snap.axes[a].used === 0)).map(a => {
    const cell = snap.axes[a];
    const reason = cell.used === null ? 'noNumber' : cell.grade === '—' ? 'notApplicable' : 'didNotHappen';
    return {
      axis: a, name: name(a), grade: cell.grade, reason, scenario: s.label,
      // 等級是文或理＝這一軸其實有文獻說法，只是沒有被寫成數字。這跟「什麼都查不到」不一樣，
      // 對使用者的意義也不同：前者差的是把已知的話變成一個可以量的量，後者差的是資料本身。
      told: reason === 'noNumber' && '文理'.includes(cell.grade),
      why: reason === 'noNumber'
        ? ('文理'.includes(cell.grade)
          ? bi(`${name(a).zh}這一軸查得到文獻或標示的說法，但沒有被寫成數字，所以產不出可驗證的猜想——要先把它變成一個量得出來的量。引擎自己的說法：${cell.why.zh}`,
               `The ${name(a).en} axis has a statement from the literature or the label, but not one written as a number, so it yields no verifiable conjecture: it would first have to be turned into a measurable quantity. The engine's own words: ${cell.why.en}`)
          : bi(`${name(a).zh}這一軸算不出數字，所以產不出可驗證的猜想。引擎自己的說法：${cell.why.zh}`,
               `The ${name(a).en} axis has no number, so it yields no verifiable conjecture. The engine's own words: ${cell.why.en}`))
        : reason === 'notApplicable'
          ? bi(`${name(a).zh}這一軸在這個情境下不適用，不是算不出來。引擎自己的說法：${cell.why.zh}`, `The ${name(a).en} axis does not apply in this scenario; it is not a failure to compute. The engine's own words: ${cell.why.en}`)
          : bi(`${name(a).zh}這一軸在這個情境下沒有發生（藥水沒有結冰），而「有沒有結冰」是呼叫端餵進來的溫度走勢決定的，不是這裡預測出來的，所以不當成猜想。`, `The ${name(a).en} axis did not occur in this scenario (the solution never froze), and whether it freezes follows from the temperature history fed in rather than being predicted here, so it is not stated as a conjecture.`),
      sources: cell.sources ?? [],
    };
  }));
}

/**
 * 一個情境 → 排序好的猜想目錄。
 * run：assay.js 的 snapshot() 或 plan.js 的 simulate() 回傳值；product：loadProduct() 的回傳值；
 * provenance：mix.js 的 buildMix().provenance（沒有就傳 null 或 []）；
 * opts：{ days, tempC, tempMinC, tempMaxC, isothermal, doseRatePerDay, sealed, where, label }
 */
export function conjectures(run, product, provenance, opts) {
  const { snap, series, outer } = readRun(run);
  need(isObj(product?.model) && Array.isArray(product.axes) && Array.isArray(product.parts), 'product 要是 assay.js 的 loadProduct() 回傳值');
  const prov = provenance == null ? [] : provenance;
  need(Array.isArray(prov), 'provenance 要是陣列、null 或 undefined');
  const s = readScenario(snap, outer, opts), texts = scenarioText(s), where = texts.withDays, conds = texts.conditions;
  const id = (kind, extra = null) => [product.id, slug(`${s.label.en}-${days(s.days)}d`), kind, extra && slug(extra)].filter(Boolean).join('/');
  const allowed = 100 - product.limitPct, win = heatWindow(product);
  const heatPct = num(snap.loss.heatPct), radPct = num(snap.loss.radPct);
  const out = [];

  // 鐵律 1：算不出來的軸一條都不產。這個旗標就是 used === null 的那一句
  const has = a => snap.axes[a].used !== null && snap.axes[a].grade !== '—';

  // 這個情境的外推：時間與溫度。熱流失那一邊才有資料窗，輻射沒有（產率是每焦耳的常數）
  const months = s.days / product.model.daysPerMonth.value;
  const timeFold = months / win.months;
  const tx = tempExtrapolation(product, s.tempC, win);
  const heatExtrap = [];
  heatExtrap.push(timeFold > 1 ? {
    kind: 'time', step: 'extrapolation',
    what: bi(`放的時間（${days(s.days)} 天 ≈ ${Number(months.toPrecision(3))} 個月）比資料最長的 ${win.months} 個月長`, `the storage time (${days(s.days)} days ≈ ${Number(months.toPrecision(3))} months) is longer than the longest data point at ${win.months} month(s)`),
    fold: timeFold, from: win.months, to: months, note: win.why,
  } : {
    kind: 'time', step: 'interpolation',
    what: bi(`放的時間（${days(s.days)} 天 ≈ ${Number(months.toPrecision(3))} 個月）在資料的時間範圍（到 ${win.months} 個月）裡面`, `the storage time (${days(s.days)} days ≈ ${Number(months.toPrecision(3))} months) lies inside the data's time range (up to ${win.months} month(s))`),
    fold: 1, from: win.months, to: months, note: win.why,
  });
  if (tx && tx.kind === 'extrapolation') heatExtrap.push({
    step: 'extrapolation',
    kind: 'temperature', what: bi(`情境溫度 ${Number(s.tempC.toPrecision(3))} °C 在資料範圍（${win.tempC[0]}–${win.tempC[1]} °C）外面，差 ${Number(tx.outsideC.toPrecision(2))} 度`, `the scenario temperature of ${Number(s.tempC.toPrecision(3))} °C lies outside the data range (${win.tempC[0]}–${win.tempC[1]} °C) by ${Number(tx.outsideC.toPrecision(2))} °C`),
    fold: tx.fold, from: tx.edgeC, to: s.tempC,
    ratio: tx.ratio,
    note: bi(`照這個活化能，${Number(s.tempC.toPrecision(3))} °C 的流失速度是 ${tx.edgeC} °C 的 ${Number(tx.ratio.toPrecision(3))} 倍（${tx.ratio < 1 ? '慢' : '快'} ${fold(tx.fold)} 倍），這一段沒有資料。`,
             `With this activation energy the loss rate at ${Number(s.tempC.toPrecision(3))} °C is ${Number(tx.ratio.toPrecision(3))} times that at ${tx.edgeC} °C (${tx.ratio < 1 ? 'slower' : 'faster'} by a factor of ${fold(tx.fold)}), and there are no data in between.`),
  });
  if (tx && tx.kind === 'interpolation') heatExtrap.push({ kind: 'temperature', step: 'interpolation', what: bi(`情境溫度 ${Number(s.tempC.toPrecision(3))} °C 在資料範圍（${win.tempC[0]}–${win.tempC[1]} °C）裡面`, `the scenario temperature of ${Number(s.tempC.toPrecision(3))} °C lies inside the data range (${win.tempC[0]}–${win.tempC[1]} °C)`), fold: 1, from: null, to: s.tempC, note: win.why });
  const heatExtrapFold = heatExtrap.reduce((a, e) => a * Math.max(1, e.fold), 1);

  const heatB = has('temperature') ? heatBand(product, heatPct, win) : null;
  const radB = has('radiation') ? radBand(product, radPct, s) : null;

  // 速率常數分給誰：provenance 對回 parts 的代號，才知道哪一味是查到的、哪一味是類推的。
  // 不可以拿 radicals.shares[].basis 當根據——mix.js 把類推值也寫進 parts.kOH，那一欄會把類推說成 measured
  const provById = new Map(prov.map(e => [slug(e.name), e]));
  const shares = snap.radicals.shares ?? [];
  const readAcrossRows = prov.filter(e => e.grade === '理');
  const shareOf = key => shares.find(x => x.id === key || x.solute === key)?.share ?? null;

  // ── 猜想一：剩餘含量（兩種流失都算得出來才有）──
  if (has('temperature') && has('radiation') && num(snap.remainingPct) !== null) {
    const rem = snap.remainingPct, totalLoss = heatPct + radPct, used = totalLoss / allowed;
    const lowRem = heatB?.highPct == null || radB?.highPct == null ? null : 100 - heatB.highPct - radB.highPct;
    const highRem = heatB?.lowPct == null ? null : 100 - heatB.lowPct - 0; // 輻射是上限，低端沒有地板：最好的情況是輻射那一塊是 0
    const bandFold = lowRem === null || highRem === null ? null : (100 - lowRem) / (100 - highRem);
    const schedule = scheduleFor({ scenario: s, series, heatPct, radPct, heatB, radB, want: 'remaining' });
    const early = earliestFalsification(schedule, 'remaining');
    const straddle = lowRem !== null && highRem !== null && lowRem <= product.limitPct && highRem >= product.limitPct;
    const rests = emptyRests();
    rests.measured.push({ what: bi(`安定性數據（${win.why.zh}）`, `the stability data (${win.why.en})`), sources: win.sources, note: product.model.kRefPerMonth.note ?? '' });
    rests.extrapolations.push(...heatExtrap.map(e => ({ ...e })));
    rests.bounds.push({ what: bi('輻射那一塊的流失', 'the radiation part of the loss'), direction: 'upper', share: totalLoss > 0 ? radPct / totalLoss : 0, why: radB.boundWhy });
    if (!snap.radicals.complete) rests.missing.push({ what: bi('自由基分給哪一味', 'how the radicals divide between ingredients'), why: snap.radicals.why });
    const bandZh = lowRem === null || highRem === null
      ? `推估值 ${pct(rem)}%（範圍推不出來：${heatB?.why.zh ?? ''}）`
      : `有效成分剩餘含量在 ${pct(lowRem)}–${pct(highRem)}% 之間（推估值 ${pct(rem)}%）`;
    const bandEn = lowRem === null || highRem === null
      ? `an estimate of ${pct(rem)}% (no band could be derived: ${heatB?.why.en ?? ''})`
      : `the remaining content of the active ingredient lies between ${pct(lowRem)}% and ${pct(highRem)}% (estimate ${pct(rem)}%)`;
    out.push(build({
      id: id('remaining'), kind: 'remaining', axis: null, scenario: where,
      claim: bi(`這個配方在${where.zh}後，${bandZh}。`, `After ${where.en}, ${bandEn}.`),
      band: freeze({ lowPct: lowRem, highPct: highRem, midPct: rem, fold: bandFold, limitPct: product.limitPct, straddlesLimit: straddle, heat: heatB, radiation: radB }),
      measure: freeze({
        what: bi('有效成分的含量（佔標示量的百分比），以及每一個取樣點的降解產物。', 'The content of the active ingredient as a percentage of the labelled amount, plus degradation products at each sampling point.'),
        how: bi('安定性指示型 HPLC 含量測定（stability-indicating HPLC assay），同一批藥分裝、同一支管柱、每個時間點三重複；每次取樣同時量降解產物，才分得出「掉的量」跟「測不準」。', 'A stability-indicating HPLC assay: one batch split into units, the same column throughout, three replicates per time point; degradation products are measured at the same time so that real loss can be told apart from assay scatter.'),
        schedule, earliestFalsification: early,
        ground: early
          ? bi(`不用上軌道。整條猜想在地面上就能被推翻：同樣的溫度、同樣密封，放在恆溫箱裡照上面的時間表取樣。最早在第 ${days(early.day)} 天就分得出來——那一天模型說已經掉了 ${pct(early.movePct)}%，大過 HPLC 含量測定本身約 ${early.resolutionPct}% 的重複性，所以量到的值如果落在範圍外面，不必等到第 ${days(s.days)} 天就知道錯了。`,
               `No flight is needed. The whole conjecture can be refuted on the ground: hold the same temperature, keep it sealed, and sample from a constant-temperature cabinet on the schedule above. The earliest decisive point is day ${days(early.day)}, where the model says ${pct(early.movePct)}% has already been lost — more than the roughly ${early.resolutionPct}% repeatability of the HPLC assay itself — so if the measured value falls outside the band, it is known to be wrong without waiting for day ${days(s.days)}.`)
          : bi('不用上軌道，但地面上也不好驗：照模型算，每一個取樣點的流失都小於 HPLC 含量測定本身的重複性，量不出差別。要驗就得加大樣本數或換更靈敏的方法。', 'No flight is needed, but it is hard to verify on the ground either: by the model, the loss at every sampling point is smaller than the repeatability of the HPLC assay itself, so no difference could be measured. Verifying it would need many more replicates or a more sensitive method.'),
        needsOrbit: false,
        assumptions: [
          bi('地面的恆溫箱沒有輻射那一塊的流失。照模型，輻射佔總流失的比例很小，所以地面試驗測到的主要是熱流失；要把輻射那一塊也驗掉，要另外用伽馬射源。', 'A constant-temperature cabinet on the ground has no radiation loss. By the model the radiation part is a small fraction of the total, so a ground test chiefly measures the heat loss; verifying the radiation part needs a separate gamma source.'),
          bi('地面是 1 g。失重時液體貼著容器壁、空氣縮成圓泡，受熱與結冰的快慢會不一樣，這一點地面驗不到。', 'The ground is at 1 g. In weightlessness the liquid clings to the container wall and the air gathers into bubbles, changing how fast it warms and freezes; that cannot be verified on the ground.'),
        ],
      }),
      restsOn: freeze({ ...rests, text: restsOnText(rests) }),
      falsifies: lowRem === null || highRem === null
        ? bi(`在${where.zh}之後，用安定性指示型 HPLC 量到的有效成分含量跟推估值 ${pct(rem)}% 差一個數量級以上。（這一條的範圍推不出來，所以「差多少才算錯」只能講到這個程度——這本身就是要先去補的東西。）`,
             `After ${where.en}, a stability-indicating HPLC assay measures a content of the active ingredient more than an order of magnitude away from the estimate of ${pct(rem)}%. (No band could be derived for this conjecture, so how far off counts as wrong can only be stated this loosely — which is itself the first thing to fix.)`)
        : bi(`在${where.zh}之後，用安定性指示型 HPLC 量到的有效成分含量低於 ${pct(lowRem)}% 或高於 ${pct(highRem)}%（三重複的平均）。中途任何一個取樣點落在那一天的範圍外面，也一樣推翻它。`,
             `After ${where.en}, a stability-indicating HPLC assay measures a content of the active ingredient below ${pct(lowRem)}% or above ${pct(highRem)}% (mean of three replicates). Any intermediate sampling point falling outside that day's band refutes it just as well.`),
      loadBearing: freeze(leverageOf(used, bandFold, {
        what: bi('總流失', 'the total loss'),
        extraWhy: straddle ? bi(`範圍 ${pct(lowRem)}–${pct(highRem)}% 把規格下限 ${product.limitPct}% 夾在裡面：現在答不出「帶不帶上去」。`, `The band of ${pct(lowRem)}–${pct(highRem)}% brackets the specification limit of ${product.limitPct}%: whether it can go is not answerable as things stand.`) : null,
      })),
      shaky: shakyOf([
        { id: 'readAcross', raw: 0, why: bi('熱流失不靠任何類推來的速率常數。', 'The heat loss does not rest on any read-across rate constant.') },
        { id: 'spread', raw: 0, why: null },
        { id: 'distance', raw: 0, why: null },
        { id: 'extrapolation', raw: scaleFold(heatExtrapFold, RULES.extrapolationFull), why: bi(`外推 ${fold(heatExtrapFold)} 倍（${heatExtrap.filter(e => e.fold > 1).map(e => e.what.zh).join('；')}）`, `extrapolated by a factor of ${fold(heatExtrapFold)} (${heatExtrap.filter(e => e.fold > 1).map(e => e.what.en).join('; ')})`) },
        { id: 'band', raw: scaleFold(bandFold, RULES.bandFull), why: bandFold === null ? null : bi(`範圍本身有 ${fold(bandFold)} 倍寬`, `the band is itself a factor of ${fold(bandFold)} wide`) },
      ], [
        ...(lowRem === null || highRem === null ? [{ id: 'noBand', value: RULES.shakyFloors.noBand, why: bi('連範圍都推不出來。', 'No band could be derived at all.') }] : []),
        { id: 'bound', value: RULES.shakyFloors.bound * (totalLoss > 0 ? radPct / totalLoss : 0), why: bi(`輻射那一塊是上限，佔總流失的 ${pct(totalLoss > 0 ? radPct / totalLoss * 100 : 0)}%。`, `The radiation part is an upper bound and accounts for ${pct(totalLoss > 0 ? radPct / totalLoss * 100 : 0)}% of the total loss.`) },
      ]),
      cheapness: 'groundLongRun',
      sharesMeasureWith: snap.crossings.total !== null || snap.crossings.temperature !== null ? [id('shelf-life')] : [],
    }));
  }

  // ── 猜想二：跌破規格下限的那一天（引擎真的走到才有；沒跨過就沒有這一條）──
  {
    const crossS = num(snap.crossings.total) ?? num(snap.crossings.temperature) ?? num(snap.crossings.radiation);
    if (has('temperature') && crossS !== null && heatB && heatB.kFold) {
      const day = crossS / DAY, f = heatB.kFold;             // k 乘幾倍，到達下限的時間就除以幾倍
      const lowD = day / f, highD = day * f, bandFold = f * f;
      const used = s.days / day;                              // 「放到第幾天」跟「打算放幾天」比：比 1 大＝這一趟就會跌破
      const schedule = scheduleFor({ scenario: s, series, heatPct, radPct, heatB, radB, want: 'remaining' });
      const rests = emptyRests();
      rests.measured.push({ what: bi(`安定性數據（${win.why.zh}）`, `the stability data (${win.why.en})`), sources: win.sources, note: product.model.activationEnergy.note ?? '' });
      rests.extrapolations.push(...heatExtrap.map(e => ({ ...e })));
      if (num(snap.crossings.total) !== null && radPct > 0) rests.bounds.push({ what: bi('輻射那一塊吃掉的允許量', 'the share of the allowance eaten by radiation'), direction: 'upper', share: radPct / (heatPct + radPct), why: radB.boundWhy });
      out.push(build({
        id: id('shelf-life'), kind: 'shelfLife', axis: 'temperature', scenario: where,
        claim: bi(`這個配方在${conds.zh}的條件下，會在第 ${days(lowD)} 到 ${days(highD)} 天之間跌破 ${product.limitPct}% 的規格下限（推估第 ${days(day)} 天；這一趟打算放 ${days(s.days)} 天）。`,
                  `Under the conditions of ${conds.en}, this formulation falls below the ${product.limitPct}% specification limit between day ${days(lowD)} and day ${days(highD)} (estimate: day ${days(day)}; this run is meant to keep it for ${days(s.days)} days).`),
        band: freeze({ lowDay: lowD, highDay: highD, midDay: day, fold: bandFold, heat: heatB }),
        measure: freeze({
          what: bi('有效成分含量跌到規格下限的那一天。', 'The day on which the content of the active ingredient falls to the specification limit.'),
          how: bi('同一批藥分裝，放在同一個恆溫箱裡，照時間表取樣做安定性指示型 HPLC 含量測定，畫出含量對時間的曲線，看它什麼時候穿過規格下限。', 'One batch split into units in a single constant-temperature cabinet, sampled on schedule with a stability-indicating HPLC assay; the content-versus-time curve shows when it crosses the specification limit.'),
          schedule, earliestFalsification: earliestFalsification(schedule, 'remaining'),
          ground: bi(`不用上軌道。這一條完全是地面試驗的題目：同溫度、同密封放到第 ${days(highD)} 天就定案。更早也驗得到——中途每一個取樣點都對得上一個預測值，任何一點落在那一天的範圍外面，這條就倒了，不必等到最後。`,
                     `No flight is needed. This is entirely a ground-test question: holding the same temperature and seal to day ${days(highD)} settles it. It can also be refuted earlier — every intermediate sampling point has a predicted value, and any point outside that day's band brings this down without waiting for the end.`),
          needsOrbit: false,
          assumptions: [
            bi('一級反應：流失速度跟剩下的量成正比，整段時間都照同一個速率常數。真的降解走別的級數或有自我催化，曲線的形狀就不一樣。', 'A first-order reaction: the loss rate is proportional to what remains, with one rate constant throughout. If the real degradation follows another order or is autocatalytic, the curve has a different shape.'),
            bi('地面的恆溫箱沒有輻射那一塊，也沒有失重。', 'A constant-temperature cabinet on the ground has neither the radiation part nor weightlessness.'),
          ],
        }),
        restsOn: freeze({ ...rests, text: restsOnText(rests) }),
        falsifies: bi(`量到的含量在第 ${days(highD)} 天還在 ${product.limitPct}% 以上，或在第 ${days(lowD)} 天之前就跌到 ${product.limitPct}% 以下。`,
                      `The measured content is still above ${product.limitPct}% on day ${days(highD)}, or has already fallen below ${product.limitPct}% before day ${days(lowD)}.`),
        loadBearing: freeze(leverageOf(used, bandFold, {
          what: bi('跌破下限的那一天跟打算放的天數比', 'the day it falls below the limit, against the days it is meant to keep'),
          extraWhy: bi(`打算放 ${days(s.days)} 天，推估第 ${days(day)} 天跌破，範圍 ${days(lowD)}–${days(highD)} 天。`, `It is meant to keep for ${days(s.days)} days; the estimate is day ${days(day)}, with a band of days ${days(lowD)}–${days(highD)}.`),
        })),
        shaky: shakyOf([
          { id: 'readAcross', raw: 0, why: bi('不靠類推來的速率常數。', 'It does not rest on a read-across rate constant.') },
          { id: 'spread', raw: 0, why: null },
          { id: 'distance', raw: 0, why: null },
          { id: 'extrapolation', raw: scaleFold(heatExtrapFold, RULES.extrapolationFull), why: bi(`外推 ${fold(heatExtrapFold)} 倍`, `extrapolated by a factor of ${fold(heatExtrapFold)}`) },
          { id: 'band', raw: scaleFold(bandFold, RULES.bandFull), why: bi(`範圍 ${days(lowD)}–${days(highD)} 天，寬 ${fold(bandFold)} 倍`, `the band of days ${days(lowD)}–${days(highD)} is a factor of ${fold(bandFold)} wide`) },
        ], []),
        cheapness: 'groundLongRun',
        sharesMeasureWith: [id('remaining')],
      }));
    }
  }

  // ── 猜想三：溫度那一軸自己（熱流失）──
  if (has('temperature')) {
    const used = snap.axes.temperature.used, bandFold = heatB?.lowPct == null ? null : (heatB.highPct / heatB.lowPct);
    const schedule = scheduleFor({ scenario: s, series, heatPct, radPct, heatB, radB, want: 'temperature' });
    const rests = emptyRests();
    rests.measured.push({ what: bi(`安定性數據（${win.why.zh}）`, `the stability data (${win.why.en})`), sources: win.sources, note: '' });
    rests.extrapolations.push(...heatExtrap.map(e => ({ ...e })));
    const bandZh = heatB?.lowPct == null ? `推估掉 ${pct(heatPct)}%（範圍推不出來）` : `熱造成的流失在 ${pct(heatB.lowPct)}–${pct(heatB.highPct)}% 之間（推估 ${pct(heatPct)}%）`;
    const bandEn = heatB?.lowPct == null ? `an estimated loss of ${pct(heatPct)}% (no band could be derived)` : `the loss caused by heat lies between ${pct(heatB.lowPct)}% and ${pct(heatB.highPct)}% (estimate ${pct(heatPct)}%)`;
    out.push(build({
      id: id('temperature'), kind: 'axis', axis: 'temperature', scenario: where,
      claim: bi(`這個配方在${where.zh}後，${bandZh}，佔規格允許的 ${pct(allowed)}% 的 ${pct(used * 100)}%。`,
                `After ${where.en}, ${bandEn}, which is ${pct(used * 100)}% of the ${pct(allowed)}% the specification allows.`),
      band: freeze({ lowPct: heatB?.lowPct ?? null, highPct: heatB?.highPct ?? null, midPct: heatPct, fold: bandFold, heat: heatB }),
      measure: freeze({
        what: bi('只有熱造成的那一塊流失：同溫度、同密封、沒有輻射的對照組。', 'The loss caused by heat alone: a control at the same temperature and seal with no radiation.'),
        how: bi('恆溫箱 + 安定性指示型 HPLC。要同時驗阿瑞尼士那一段，就再放兩個溫度（資料窗裡一個、窗外一個）各一組，看三組配出來的活化能對不對得上。', 'A constant-temperature cabinet plus a stability-indicating HPLC assay. To test the Arrhenius step as well, run two further temperatures — one inside the data window and one outside it — and check whether the activation energy fitted from all three agrees.'),
        schedule, earliestFalsification: earliestFalsification(schedule, 'temperature'),
        ground: bi('不用上軌道，這一軸本來就是地面試驗的題目。地面能驗到的程度：一、每個取樣點的流失對不對；二、阿瑞尼士外推對不對（多放兩個溫度就驗得到，這是整條鏈路裡最便宜又最吃重的一塊）。地面驗不到的：失重對受熱與結冰速度的影響。',
                   'No flight is needed; this axis is a ground-test question to begin with. What the ground settles: first, whether the loss at each sampling point is right; second, whether the Arrhenius extrapolation holds — two extra temperatures test that, and it is the cheapest load-bearing piece in the whole chain. What the ground cannot settle: how weightlessness changes the rate of warming and freezing.'),
        needsOrbit: false,
        assumptions: [bi('一級反應、單一活化能，整段時間與整個溫度範圍都一樣。', 'A first-order reaction with a single activation energy, the same throughout the run and across the whole temperature range.')],
      }),
      restsOn: freeze({ ...rests, text: restsOnText(rests) }),
      falsifies: heatB?.lowPct == null
        ? bi(`沒有輻射的對照組在同溫度放 ${days(s.days)} 天後，量到的熱流失跟推估值 ${pct(heatPct)}% 差一個數量級以上。`, `A radiation-free control at the same temperature for ${days(s.days)} days shows a heat loss more than an order of magnitude away from the estimate of ${pct(heatPct)}%.`)
        : bi(`沒有輻射的對照組在同溫度放 ${days(s.days)} 天後，量到的熱流失低於 ${pct(heatB.lowPct)}% 或高於 ${pct(heatB.highPct)}%。另外，三個溫度配出來的活化能如果跟 ${Math.round(product.model.activationEnergy.value / 1000)} kJ/mol 差一倍以上，外推那一段也一起倒。`,
             `A radiation-free control at the same temperature for ${days(s.days)} days shows a heat loss below ${pct(heatB.lowPct)}% or above ${pct(heatB.highPct)}%. Separately, if the activation energy fitted from three temperatures differs from ${Math.round(product.model.activationEnergy.value / 1000)} kJ/mol by more than a factor of two, the extrapolation step falls with it.`),
      loadBearing: freeze(leverageOf(used, bandFold, { what: bi('熱流失', 'the heat loss') })),
      shaky: shakyOf([
        { id: 'readAcross', raw: 0, why: bi('不靠類推來的速率常數。', 'It does not rest on a read-across rate constant.') },
        { id: 'spread', raw: 0, why: null },
        { id: 'distance', raw: 0, why: null },
        { id: 'extrapolation', raw: scaleFold(heatExtrapFold, RULES.extrapolationFull), why: bi(`外推 ${fold(heatExtrapFold)} 倍`, `extrapolated by a factor of ${fold(heatExtrapFold)}`) },
        { id: 'band', raw: scaleFold(bandFold, RULES.bandFull), why: bandFold === null ? null : bi(`範圍寬 ${fold(bandFold)} 倍`, `the band is a factor of ${fold(bandFold)} wide`) },
      ], heatB?.lowPct == null ? [{ id: 'noBand', value: RULES.shakyFloors.noBand, why: heatB?.why ?? bi('範圍推不出來。', 'No band could be derived.') }] : []),
      cheapness: 'groundLongRun',
      sharesMeasureWith: [id('remaining')],
    }));
  }

  // ── 猜想四：輻射那一軸（上限，不是預測值）──
  if (has('radiation')) {
    const used = snap.axes.radiation.used;
    // 上限的「要錯幾倍才翻得掉」從範圍的高端算：高端都碰不到界線，這一軸就不是決定答案的那一條
    const high = radB?.highPct ?? radPct, bandFold = radB?.fold ?? null;
    const usedHigh = high / allowed;
    const schedule = scheduleFor({ scenario: s, series, heatPct, radPct, heatB, radB, want: 'radiation' });
    const rests = emptyRests();
    rests.measured.push({ what: bi(`水的輻解產率（${product.model.yieldAll.note || '三種自由基＋過氧化氫合計'}）`, 'the radiolysis yield of water (all three radicals plus hydrogen peroxide)'), sources: product.model.yieldAll.sources ?? [], note: '' });
    rests.measured.push({ what: bi('有效成分的莫耳濃度', 'the molar concentration of the active ingredient'), sources: product.model.proteinMolPerL.sources ?? [], note: product.model.proteinMolPerL.note ?? '' });
    rests.bounds.push({ what: bi('整個輻射流失', 'the whole radiation loss'), direction: 'upper', share: 1, why: radB.boundWhy });
    // 分配：算得出來就逐味列，算不出來就照實說沒有分配（這是「上限為什麼鬆」的理由，不是一個數字）
    if (snap.radicals.complete) {
      for (const sh of shares) {
        const e = provById.get(sh.id) ?? provById.get(sh.solute ?? '');
        if (e && e.grade === '理') {
          const f = fromProvenance(e);
          rests.readAcross.push({ what: bi(`${e.name} 的反應速率常數（分到 ${pct(sh.share * 100)}% 的自由基）`, `the rate constant of ${e.name} (taking ${pct(sh.share * 100)}% of the radicals)`), value: sh.kOH, borrowedFrom: f.explain.borrowed.map(b => b.name), nearestDistance: f.nearestDistance, foldSpread: f.foldSpread, confidence: f.explain.confidence, classes: f.explain.classes });
        } else if (sh.basis === 'residueSum') {
          rests.bounds.push({ what: bi(`${sh.name?.zh ?? sh.id} 的反應速率常數`, `the rate constant of ${sh.name?.en ?? sh.id}`), direction: 'upper', share: sh.share ?? 1, why: bi('整個分子的實測值沒查到，用各胺基酸「個數 × 速率常數」加總代替，那是高估。', 'No measured value for the whole molecule was found; the sum over its amino acids of count × rate constant is used instead, which is an overestimate.') });
        } else if (e && e.grade === '文') {
          rests.measured.push({ what: bi(`${e.name} 的反應速率常數（分到 ${pct((sh.share ?? 1) * 100)}% 的自由基）`, `the rate constant of ${e.name} (taking ${pct((sh.share ?? 1) * 100)}% of the radicals)`), sources: [], note: e.why?.zh ?? '' });
        }
      }
    } else {
      rests.missing.push({ what: bi('自由基分給哪一味', 'how the radicals divide between ingredients'), why: snap.radicals.why });
    }
    out.push(build({
      id: id('radiation'), kind: 'axis', axis: 'radiation', scenario: where,
      claim: bi(`這個配方在${where.zh}（累積 ${Number(snap.doseGy.toPrecision(3))} 戈雷）後，輻射造成的有效成分流失不超過 ${pct(high)}%，佔規格允許的 ${pct(allowed)}% 的 ${pct(usedHigh * 100)}%。這是上限、不是預測值：真的量到的會低於它。`,
                `After ${where.en} (${Number(snap.doseGy.toPrecision(3))} Gy accumulated), the loss of active ingredient caused by radiation is not above ${pct(high)}%, which is ${pct(usedHigh * 100)}% of the ${pct(allowed)}% the specification allows. This is an upper bound, not a prediction: a measured value will fall below it.`),
      band: freeze({ lowPct: radB?.lowPct ?? 0, highPct: high, midPct: radPct, fold: bandFold, bound: 'upper', radiation: radB }),
      measure: freeze({
        what: bi('照了同樣累積劑量之後，有效成分少了多少。', 'How much active ingredient is lost after the same accumulated dose.'),
        how: bi(`在 ⁶⁰Co 或 ¹³⁷Cs 伽馬射源裡照到 ${Number(snap.doseGy.toPrecision(3))} 戈雷（劑量用 Fricke 或丙胺酸劑量計核過），同時放一組不照射、同溫度的對照組，兩組都做安定性指示型 HPLC；兩組的差就是輻射那一塊。`,
                 `Irradiate to ${Number(snap.doseGy.toPrecision(3))} Gy in a ⁶⁰Co or ¹³⁷Cs gamma source (dose verified with Fricke or alanine dosimetry) alongside an unirradiated control at the same temperature, and assay both by stability-indicating HPLC; the difference between them is the radiation part.`),
        schedule, earliestFalsification: null,
        ground: bi(`不用上軌道，而且不用等。伽馬射源幾小時就送得完 ${Number(snap.doseGy.toPrecision(3))} 戈雷，${days(s.days)} 天的累積劑量一個上午就照完——這是整份目錄裡最便宜的一條。地面驗不到的只有一件事：劑量率。射源的劑量率比太空高好幾個數量級，自由基彼此重合的機會不一樣，所以「總劑量相同、結果就相同」本身是一個假設；要驗它，就拿弱射源照幾個月當第二組。`,
                   `No flight is needed, and no waiting either. A gamma source delivers ${Number(snap.doseGy.toPrecision(3))} Gy in hours, so the dose accumulated over ${days(s.days)} days takes a morning — the cheapest item in this catalogue. Only one thing cannot be settled on the ground: dose rate. A source runs orders of magnitude above the rate in space, so radicals meet one another differently, and "the same total dose gives the same result" is itself an assumption; testing it means a second arm with a weak source over months.`),
        needsOrbit: false,
        assumptions: [
          bi('同樣的總劑量、不同的劑量率，結果一樣。這一點沒有驗過。', 'The same total dose gives the same result at a different dose rate. This has not been tested.'),
          bi('太空的輻射是混合場（質子、重離子、次級中子），伽馬射源不是。相對生物效應在化學降解上一般比在細胞上小，但沒有量過。', 'Radiation in space is a mixed field (protons, heavy ions, secondary neutrons); a gamma source is not. Relative effectiveness is generally smaller for chemical degradation than for cells, but it has not been measured here.'),
        ],
      }),
      restsOn: freeze({ ...rests, text: restsOnText(rests) }),
      falsifies: bi(`照到 ${Number(snap.doseGy.toPrecision(3))} 戈雷之後，照射組比不照射的對照組多掉超過 ${pct(high)}%（三重複的平均，扣掉對照組的熱流失）。量到比這個少不算推翻——這一條是上限，低於它本來就是它允許的。`,
                    `After ${Number(snap.doseGy.toPrecision(3))} Gy, the irradiated arm has lost more than ${pct(high)}% beyond the unirradiated control (mean of three replicates, with the control's heat loss subtracted). Measuring less than that does not refute it: this is an upper bound, and falling below it is what it allows.`),
      loadBearing: freeze(leverageOf(usedHigh, bandFold, {
        what: bi('輻射流失的上限', 'the upper bound on the radiation loss'),
        extraWhy: usedHigh < 1 ? bi(`連上限都只用掉允許量的 ${pct(usedHigh * 100)}%，所以在這個劑量下輻射不是會不會過關的關鍵。`, `Even the upper bound uses only ${pct(usedHigh * 100)}% of the allowance, so at this dose radiation is not what decides whether it passes.`) : null,
      })),
      shaky: shakyOf([
        { id: 'readAcross', raw: snap.radicals.complete ? Math.max(0, ...shares.map(sh => { const e = provById.get(sh.id) ?? provById.get(sh.solute ?? ''); return e && e.grade === '理' ? RULES.confidenceRaw[fromProvenance(e).level] * (sh.share ?? 1) : 0; })) : 0, why: bi('分到自由基的那幾味裡有類推來的速率常數。', 'Some of the ingredients taking a share of the radicals have a read-across rate constant.') },
        { id: 'spread', raw: snap.radicals.complete ? Math.max(0, ...shares.map(sh => { const e = provById.get(sh.id) ?? provById.get(sh.solute ?? ''); return e && e.grade === '理' ? scaleFold(fromProvenance(e).foldSpread, RULES.spreadFull) : 0; })) : 0, why: bi('借來的化合物彼此差很多。', 'The compounds borrowed from differ widely among themselves.') },
        { id: 'distance', raw: snap.radicals.complete ? Math.max(0, ...shares.map(sh => { const e = provById.get(sh.id) ?? provById.get(sh.solute ?? ''); return e && e.grade === '理' ? clamp01((fromProvenance(e).nearestDistance ?? 0) / RULES.distanceFull) : 0; })) : 0, why: bi('借來的化合物不夠像。', 'The compounds borrowed from are not close enough.') },
        { id: 'extrapolation', raw: 0, why: null },
        { id: 'band', raw: scaleFold(bandFold, RULES.bandFull), why: bandFold === null ? null : bi(`量到的劑量率範圍差 ${fold(bandFold)} 倍`, `the measured dose rates span a factor of ${fold(bandFold)}`) },
      ], [{ id: 'bound', value: RULES.shakyFloors.bound, why: radB.boundWhy }]),
      cheapness: 'groundAccelerated',
      sharesMeasureWith: [],
    }));
  }

  // ── 猜想五：自由基分給誰（分配算得出來、而且不只一味在搶，才有）──
  if (has('radiation') && snap.radicals.complete && shares.length > 1) {
    const mine = shares.slice().sort((a, b) => b.share - a.share);
    const bandFold = Math.max(1, ...shares.map(sh => { const e = provById.get(sh.id) ?? provById.get(sh.solute ?? ''); return e && e.grade === '理' ? 9 : 1; })); // 類推值 ÷3 到 ×3＝9 倍
    const rests = emptyRests();
    for (const sh of shares) {
      const e = provById.get(sh.id) ?? provById.get(sh.solute ?? '');
      if (e && e.grade === '理') { const f = fromProvenance(e); rests.readAcross.push({ what: bi(`${e.name} 的反應速率常數`, `the rate constant of ${e.name}`), value: sh.kOH, borrowedFrom: f.explain.borrowed.map(b => b.name), nearestDistance: f.nearestDistance, foldSpread: f.foldSpread, confidence: f.explain.confidence, classes: f.explain.classes }); }
      else if (sh.basis === 'residueSum') rests.bounds.push({ what: bi(`${sh.name?.zh ?? sh.id} 的反應速率常數`, `the rate constant of ${sh.name?.en ?? sh.id}`), direction: 'upper', share: sh.share ?? 1, why: bi('各胺基酸「個數 × 速率常數」加總，高估。', 'The sum over its amino acids of count × rate constant, which is an overestimate.') });
      else rests.measured.push({ what: bi(`${sh.name?.zh ?? sh.id} 的反應速率常數 ${sh.kOH.toPrecision(3)} L/(mol·s)`, `the rate constant of ${sh.name?.en ?? sh.id}, ${sh.kOH.toPrecision(3)} L/(mol·s)`), sources: sh.sources ?? [], note: sh.pH ? `pH ${sh.pH}` : '' });
    }
    const radUsedHigh = (radB?.highPct ?? radPct) / allowed;
    const lev = leverageOf(radUsedHigh, radB?.fold ?? null, { what: bi('輻射流失的上限', 'the upper bound on the radiation loss') });
    out.push(build({
      id: id('radical-share'), kind: 'radicalShare', axis: 'radiation', scenario: where,
      claim: bi(`在${conds.zh}的條件下，氫氧自由基按反應速率 × 濃度分給各溶質的比例是：${mine.map(x => `${x.name?.zh ?? x.id} ${pct(x.share * 100)}%`).join('、')}。`,
                `Under the conditions of ${conds.en}, hydroxyl radicals divide between the solutes by rate × concentration as: ${mine.map(x => `${x.name?.en ?? x.id} ${pct(x.share * 100)}%`).join(', ')}.`),
      band: freeze({ shares: freeze(mine.map(x => ({ id: x.id, share: x.share, kOH: x.kOH, basis: x.basis }))), fold: bandFold }),
      measure: freeze({
        what: bi('照射之後每一個溶質各自少了多少（不只有效成分）。', 'How much of each solute is lost after irradiation, not only the active ingredient.'),
        how: bi('同一瓶照伽馬射線，用 HPLC 或 LC-MS 同時定量每一個溶質（防腐劑、安定劑都要），把各自的消耗量除以總消耗量，就是量到的分配比例。要直接驗速率常數本身，就做脈衝輻解（pulse radiolysis）或用硫氰酸鹽當競爭對手的競爭動力學。',
                'Irradiate one vial with gamma rays and quantify every solute at once by HPLC or LC-MS (preservatives and stabilisers included); each solute\'s consumption divided by the total consumption is the measured apportionment. To test a rate constant itself, use pulse radiolysis or competition kinetics against thiocyanate.'),
        schedule: freeze([]), earliestFalsification: null,
        ground: bi('完全在地面上驗得完，而且一天就夠：一次照射加一次 LC-MS 就分得出比例；脈衝輻解量單一速率常數也是一次上機的事。這一條不需要任何飛行機會。',
                   'Entirely settled on the ground, and in a day: one irradiation plus one LC-MS run gives the apportionment, and pulse radiolysis for a single rate constant is one session on the instrument. This item needs no flight opportunity at all.'),
        needsOrbit: false,
        assumptions: [
          bi('競爭動力學：自由基在碰到任何溶質之前都還沒反應，而且每一次碰撞的結果跟濃度無關。濃度很高或有微胞、聚集時不成立。', 'Competition kinetics: a radical has not yet reacted before it meets any solute, and the outcome of each encounter does not depend on concentration. This fails at high concentration or where micelles or aggregates form.'),
          bi('借來的速率常數不一定是在同一個 pH 量的，而羧酸、胺這類成分的速率常數會隨 pH 變。', 'A borrowed rate constant was not necessarily measured at the same pH, and for groups such as carboxylic acids and amines the rate constant changes with it.'),
        ],
      }),
      restsOn: freeze({ ...rests, text: restsOnText(rests) }),
      falsifies: bi(`照射之後量到的各溶質消耗比例，有任何一味跟上面的數字差兩倍以上（例如 ${mine[0].name?.zh ?? mine[0].id} 量到的比例低於 ${pct(mine[0].share * 50)}% 或高於 ${pct(Math.min(100, mine[0].share * 200))}%）。`,
                    `The measured consumption ratios after irradiation differ from the figures above by more than a factor of two for any one solute (for instance, ${mine[0].name?.en ?? mine[0].id} measured below ${pct(mine[0].share * 50)}% or above ${pct(Math.min(100, mine[0].share * 200))}%).`),
      loadBearing: freeze({ ...lev, score: clamp01(lev.score * (mine[0].share ?? 1)), why: joinBi([lev.why, bi(`分配只影響輻射那一塊，所以它的承重程度最多就是輻射那一軸的承重程度乘上最大的那一份（${pct(mine[0].share * 100)}%）。`, `The apportionment affects only the radiation part, so it can be no more load-bearing than that axis multiplied by the largest share (${pct(mine[0].share * 100)}%).`)], '', ' ') }),
      shaky: shakyOf([
        { id: 'readAcross', raw: Math.max(0, ...shares.map(sh => { const e = provById.get(sh.id) ?? provById.get(sh.solute ?? ''); return e && e.grade === '理' ? RULES.confidenceRaw[fromProvenance(e).level] : sh.basis === 'residueSum' ? RULES.confidenceRaw.rough : 0; })), why: bi('有溶質的速率常數不是量出來的。', 'Some solute\'s rate constant is not a measured value.') },
        { id: 'spread', raw: Math.max(0, ...shares.map(sh => { const e = provById.get(sh.id) ?? provById.get(sh.solute ?? ''); return e && e.grade === '理' ? scaleFold(fromProvenance(e).foldSpread, RULES.spreadFull) : 0; })), why: bi('借來的化合物彼此差很多。', 'The compounds borrowed from differ widely.') },
        { id: 'distance', raw: Math.max(0, ...shares.map(sh => { const e = provById.get(sh.id) ?? provById.get(sh.solute ?? ''); return e && e.grade === '理' ? clamp01((fromProvenance(e).nearestDistance ?? 0) / RULES.distanceFull) : 0; })), why: bi('借來的化合物不夠像。', 'The compounds borrowed from are not close enough.') },
        { id: 'extrapolation', raw: 0, why: null },
        { id: 'band', raw: scaleFold(bandFold, RULES.bandFull), why: bi(`最不確定的那一味的速率常數有 ${fold(bandFold)} 倍寬`, `the least certain rate constant spans a factor of ${fold(bandFold)}`) },
      ], shares.some(sh => sh.basis === 'residueSum') ? [{ id: 'bound', value: RULES.shakyFloors.bound, why: bi('有一味的速率常數是殘基加總的高估值。', 'One rate constant is an overestimate obtained by summing over residues.') }] : []),
      cheapness: 'groundAccelerated',
      sharesMeasureWith: [],
    }));
  }

  // ── 猜想六：每一味類推來的速率常數（一味一條）──
  for (const e of readAcrossRows) {
    const f = fromProvenance(e), key = slug(e.name), sh = shareOf(key);
    const band = readAcrossBand(e.kOH, e.mw);
    const radUsedHigh = has('radiation') ? (radB?.highPct ?? radPct) / allowed : null;
    const lev = has('radiation')
      ? leverageOf(radUsedHigh, radB?.fold ?? null, { what: bi('輻射流失的上限', 'the upper bound on the radiation loss') })
      : { score: 0, foldToFlip: null, straddles: false, why: bi('這個情境算不出輻射那一軸，這個速率常數影響不到任何數字。', 'The radiation axis is not computed in this scenario, so this rate constant affects no number at all.') };
    const factor = sh === null ? RULES.looseBoundLeverage : sh;
    const extraWhy = sh === null
      ? bi(`自由基的分配沒有算出來，所以這一味的速率常數現在不影響任何數字；它決定的是那個上限收不收得緊（折半計入，係數 ${RULES.looseBoundLeverage}）。`,
           `The apportionment of radicals was not computed, so this rate constant affects no number as things stand; what it decides is whether that upper bound can be tightened (counted at half weight, a factor of ${RULES.looseBoundLeverage}).`)
      : bi(`它控制 ${pct(sh * 100)}% 的自由基分配，承重程度照這個比例打折。`, `It controls ${pct(sh * 100)}% of the apportionment, and its load-bearing score is scaled by that share.`);
    const rests = emptyRests();
    rests.readAcross.push({ what: bi(`${e.name} 跟氫氧自由基的反應速率常數`, `the rate constant of ${e.name} with the hydroxyl radical`), value: e.kOH, borrowedFrom: f.explain.borrowed.map(b => b.name), nearestDistance: f.nearestDistance, foldSpread: f.foldSpread, confidence: f.explain.confidence, classes: f.explain.classes });
    if (f.explain.classes.length) for (const c of f.explain.classes) rests.bounds.push({ what: bi(`${e.name} 落在「${c.name.zh}」這一類`, `${e.name} falls into the "${c.name.en}" class`), direction: 'upper', share: 1, why: bi(c.zh, c.en) });
    out.push(build({
      id: id('rate-constant', e.name), kind: 'rateConstant', axis: 'radiation', scenario: where,
      claim: bi(`${e.name} 跟氫氧自由基的二級反應速率常數在 ${band.low.toPrecision(2)} 到 ${band.high.toPrecision(2)} L/(mol·s) 之間（類推值 ${e.kOH.toPrecision(3)}，範圍照留一驗證的 ${band.coveragePct}% 覆蓋率訂成 ÷3 到 ×3）。`,
                `The second-order rate constant of ${e.name} with the hydroxyl radical lies between ${band.low.toPrecision(2)} and ${band.high.toPrecision(2)} L/(mol·s) (read-across value ${e.kOH.toPrecision(3)}; the band is set to divided and multiplied by 3 from the ${band.coveragePct}% coverage in leave-one-out validation).`),
      band: freeze({ low: band.low, high: band.high, mid: e.kOH, fold: band.fold, unit: 'L/(mol·s)', validation: band }),
      measure: freeze({
        what: bi('這一味跟氫氧自由基的二級反應速率常數。', 'This ingredient\'s second-order rate constant with the hydroxyl radical.'),
        how: bi('脈衝輻解（pulse radiolysis）直接追自由基的消失，或用硫氰酸鹽（SCN⁻）當已知對手做競爭動力學；兩種都是單次上機、同一個下午就有數字。pH 要調到這個配方實際的 pH，因為會隨帶電狀態變。',
                'Pulse radiolysis following the decay of the radical directly, or competition kinetics against thiocyanate (SCN⁻) as a known competitor; either is a single session and gives a number the same afternoon. The pH must be set to the formulation\'s actual pH, since the constant changes with charge state.'),
        schedule: freeze([]), earliestFalsification: null,
        ground: bi('百分之百在地面上驗得完，而且是整份目錄裡最快的一條：一次脈衝輻解就定案，不必等時間、不必上軌道。這一條之所以值得先驗，是因為它是類推的——類推錯了，整個分配跟著錯。',
                   'Entirely settled on the ground and the fastest item in this catalogue: one pulse-radiolysis session decides it, with no waiting and no flight. It is worth doing early precisely because it is read across — if the read-across is wrong, the whole apportionment is wrong with it.'),
        needsOrbit: false,
        assumptions: [bi('量到的速率常數在配方的 pH、離子強度與濃度下跟在稀水溶液裡一樣。', 'The measured rate constant in dilute aqueous solution carries over to the formulation\'s pH, ionic strength and concentration.')],
      }),
      restsOn: freeze({ ...rests, text: restsOnText(rests) }),
      falsifies: bi(`脈衝輻解或競爭動力學量到的速率常數低於 ${band.low.toPrecision(2)} 或高於 ${band.high.toPrecision(2)} L/(mol·s)（同 pH、同離子強度）。`,
                    `Pulse radiolysis or competition kinetics measures a rate constant below ${band.low.toPrecision(2)} or above ${band.high.toPrecision(2)} L/(mol·s) at the same pH and ionic strength.`),
      loadBearing: freeze({ ...lev, score: clamp01(lev.score * factor), why: joinBi([lev.why, extraWhy], '', ' ') }),
      shaky: shakyOf([
        { id: 'readAcross', raw: RULES.confidenceRaw[f.level], why: f.explain.confidence.text },
        { id: 'spread', raw: scaleFold(f.foldSpread, RULES.spreadFull), why: f.explain.spread?.text ?? null },
        { id: 'distance', raw: clamp01((f.nearestDistance ?? 0) / RULES.distanceFull), why: f.explain.borrowed.length ? f.explain.borrowed[0].likeness : null },
        { id: 'extrapolation', raw: 0, why: null },
        { id: 'band', raw: scaleFold(band.fold, RULES.bandFull), why: band.why },
      ], f.explain.classes.length ? [{ id: 'bound', value: RULES.shakyFloors.bound, why: bi(`它看起來是${f.explain.classes.map(c => c.name.zh).join('、')}，這幾類的類推最不準。`, `It looks like ${f.explain.classes.map(c => c.name.en).join(' / ')}, the classes where read-across is least reliable.`) }] : []),
      cheapness: 'groundAccelerated',
      sharesMeasureWith: snap.radicals.complete && shares.length > 1 ? [id('radical-share')] : [],
    }));
  }

  // ── 猜想七：結冰（真的結了才有。沒結冰是呼叫端餵進來的溫度走勢決定的，不是這裡預測的，不當猜想）──
  if (snap.axes.freezing.used === 1) {
    const ev = snap.events.find(e => e.type === 'freeze'), day = ev ? ev.t / DAY : null;
    const fromModel = outer?.thermal?.minutesToFreeze != null;
    const rests = emptyRests();
    rests.measured.push({ what: bi('結冰之後怎樣的那一格（引擎照資料檔原文搬出來的）', 'the cell describing what follows freezing, copied verbatim from the data file'), sources: snap.axes.freezing.sources ?? [], note: '' });
    if (!fromModel) rests.missing.push({ what: bi('結冰那一刻是算出來的還是餵進來的', 'whether the moment of freezing was computed or fed in'), why: bi('這一趟是直接把結冰旗標餵給引擎的，不是熱模型算出來的，所以「第幾天結冰」不是這裡的預測。', 'This run had the frozen flag fed to the engine rather than computed by a thermal model, so the day of freezing is not a prediction made here.') });
    out.push(build({
      id: id('freezing'), kind: 'freezing', axis: 'freezing', scenario: where,
      claim: bi(`這個配方在${conds.zh}的條件下會結冰${day === null ? '' : `，第一次結冰在第 ${days(day)} 天`}，而結冰本身就算超出規格允許範圍。`,
                `Under the conditions of ${conds.en} this formulation freezes${day === null ? '' : `, first on day ${days(day)}`}, and freezing is itself treated as being outside the allowed range.`),
      band: freeze({ day, fold: null, bound: null }),
      measure: freeze({
        what: bi('藥水有沒有結冰、第幾天結、解凍後有效成分與外觀還剩什麼（聚集、混濁、沉澱）。', 'Whether the solution freezes, on what day, and what remains of the active ingredient and appearance after thawing (aggregation, cloudiness, precipitate).'),
        how: bi('同樣的容器放進可程式恆溫箱跑同一條溫度曲線，瓶內插熱電偶看結冰的平台；解凍後做安定性指示型 HPLC 加上外觀與粒徑（蛋白質還要看聚集）。', 'Put the same container through the same temperature profile in a programmable cabinet with a thermocouple inside to catch the freezing plateau; after thawing, run a stability-indicating HPLC assay plus appearance and particle size (and aggregation for a protein).'),
        schedule: freeze([]), earliestFalsification: day === null ? null : { day, movePct: null, resolutionPct: null },
        ground: bi('不用上軌道。溫度曲線在地面的恆溫箱就重現得了，凍融對藥的影響也在地面量得到——這一條地面驗得比太空清楚，因為瓶內可以插熱電偶。地面驗不到的只有失重時液體貼壁、結冰從哪裡開始這一段。',
                   'No flight is needed. The temperature profile can be reproduced in a cabinet on the ground and the effect of freeze–thaw measured there — better than in orbit, in fact, since a thermocouple can be put inside the vial. The only part the ground cannot settle is where freezing starts when the liquid clings to the wall in weightlessness.'),
        needsOrbit: false,
        assumptions: [bi('到了冰點就開始結冰。真的藥水可能過冷幾度才結，會晚一點。', 'Freezing is assumed to begin at the freezing point; a real solution may supercool by several degrees and freeze later.')],
      }),
      restsOn: freeze({ ...rests, text: restsOnText(rests) }),
      falsifies: bi(`同樣的溫度曲線跑完，瓶內的熱電偶從頭到尾沒有看到結冰的平台${day === null ? '' : `，或第一次結冰比第 ${days(day)} 天晚一倍以上`}。`,
                    `After the same temperature profile, the thermocouple inside the vial never shows a freezing plateau${day === null ? '' : `, or the first freezing comes more than twice as late as day ${days(day)}`}.`),
      loadBearing: freeze({ score: 1, foldToFlip: 1, straddles: true, why: bi('結冰在引擎裡直接等於超出允許範圍，所以這一條成立與否就是「帶不帶上去」本身。', 'In the engine, freezing is by definition outside the allowed range, so whether this holds is the take-it-or-not question itself.') }),
      shaky: shakyOf([
        { id: 'readAcross', raw: 0, why: null },
        { id: 'spread', raw: 0, why: null },
        { id: 'distance', raw: 0, why: null },
        { id: 'extrapolation', raw: 0, why: null },
        { id: 'band', raw: 0, why: null },
      ], [{ id: 'noBand', value: RULES.shakyFloors.noBand, why: bi('結冰是「有或沒有」，沒有範圍可以推；過冷幾度就會差好幾天。', 'Freezing is a yes or no with no band to derive; a few degrees of supercooling shifts it by days.') }]),
      cheapness: 'groundAccelerated',
      sharesMeasureWith: [],
    }));
  }

  // 鐵律 1 的最後一道關：掛在沒有數字（或不適用）的軸上的猜想，寧可當掉也不要讓它流出去
  for (const c of out) if (c.axis) need(has(c.axis), `鐵律 1：${c.axis} 這一軸沒有數字或不適用，不可以產出猜想 ${c.id}`);
  // 排序：rank 由大到小，一樣大就看承重程度，再一樣就先排便宜的
  const sorted = out.sort((a, b) => b.rank - a.rank || b.loadBearing.score - a.loadBearing.score || a.cheapnessOrder - b.cheapnessOrder || (a.id < b.id ? -1 : 1));
  return freeze(sorted);
}

/**
 * 多個情境合成一份目錄。runs＝[{ run, product, provenance, opts }, ...]
 * 一條軸只要在任何一個情境算得出數字就不算缺口；每個情境都算不出來的，才是真的缺口。
 */
export function catalogue(runs) {
  need(Array.isArray(runs) && runs.length > 0, 'catalogue 要傳至少一個 { run, product, provenance, opts }');
  const all = [], perScenario = [], gapRows = [];
  runs.forEach((r, i) => {
    need(isObj(r) && isObj(r.run) && isObj(r.product), `第 ${i + 1} 個情境缺 run 或 product`);
    const cs = conjectures(r.run, r.product, r.provenance ?? null, r.opts);
    const gs = gaps(r.run, r.product, r.opts);
    all.push(...cs); gapRows.push(...gs.map(g => ({ ...g, scenarioIndex: i })));
    perScenario.push({ index: i, product: r.product.id, label: cs[0]?.scenario ?? gs[0]?.scenario ?? bi('（沒有名稱）', '(unnamed)'), conjectures: cs.length, gaps: gs.length });
  });
  const quantified = new Set(all.map(c => c.axis).filter(Boolean));
  const byAxis = new Map();
  for (const g of gapRows) { if (quantified.has(g.axis)) continue; const k = g.axis; byAxis.set(k, [...(byAxis.get(k) ?? []), g]); }
  const merged = [...byAxis.entries()].map(([axis, rows]) => {
    const reasons = [...new Set(rows.map(r => r.reason))], all = rows.length === runs.length;
    const head = reasons.length > 1 ? bi('在不同情境裡原因不一樣', 'for different reasons in different scenarios')
      : reasons[0] === 'noNumber' ? bi('沒有數字', 'has no number')
      : reasons[0] === 'notApplicable' ? bi('不適用（不是算不出來）', 'does not apply, rather than failing to compute')
      : bi('沒有發生，而且發不發生是呼叫端餵進來的條件決定的', 'did not occur, and whether it occurs follows from the conditions fed in');
    return {
      axis, name: rows[0].name, inEveryScenario: all, scenarios: rows.length, reasons,
      told: rows.every(r => r.told),
      why: bi(`${rows[0].name.zh}這一軸在${all ? `全部 ${runs.length} 個` : `${runs.length} 個情境裡的 ${rows.length} 個`}情境${head.zh}，所以${all ? '整份目錄裡' : '那幾個情境'}一條猜想都產不出來。${rows[0].why.zh}`,
              `The ${rows[0].name.en} axis ${head.en} in ${all ? `all ${runs.length}` : `${rows.length} of the ${runs.length}`} scenario(s), so it yields no conjecture ${all ? 'anywhere in this catalogue' : 'in those scenarios'}. ${rows[0].why.en}`),
    };
  });
  const sorted = all.sort((a, b) => b.rank - a.rank || b.loadBearing.score - a.loadBearing.score || a.cheapnessOrder - b.cheapnessOrder || (a.id < b.id ? -1 : 1));
  const counts = {
    total: sorted.length,
    byKind: sorted.reduce((m, c) => ({ ...m, [c.kind]: (m[c.kind] ?? 0) + 1 }), {}),
    byCheapness: sorted.reduce((m, c) => ({ ...m, [c.cheapness]: (m[c.cheapness] ?? 0) + 1 }), {}),
    needingOrbit: sorted.filter(c => c.measure.needsOrbit).length,
    straddlingTheLimit: sorted.filter(c => c.loadBearing.straddles).length,
    noBand: sorted.filter(c => c.shaky.floorApplied === 'noBand').length,
  };
  const head = bi(
    `${runs.length} 個情境合起來產出 ${counts.total} 條可驗證的猜想，其中 ${counts.needingOrbit} 條需要飛行機會、${counts.byCheapness.groundAccelerated ?? 0} 條在地面加速試驗就驗得完。${merged.length ? `有 ${merged.length} 條軸從頭到尾產不出猜想，照實不產：${merged.map(g => `${g.name.zh}（${g.reasons.join('／')}）`).join('、')}。` : ''}`,
    `Across ${runs.length} scenario(s) the catalogue holds ${counts.total} verifiable conjecture(s), of which ${counts.needingOrbit} need a flight opportunity and ${counts.byCheapness.groundAccelerated ?? 0} are settled by an accelerated test on the ground.${merged.length ? ` ${merged.length} axis/axes yield nothing throughout and are honestly left empty: ${merged.map(g => `${g.name.en} (${g.reasons.join('/')})`).join(', ')}.` : ''}`);
  return freeze({ headline: head, scenarios: perScenario, conjectures: sorted, gaps: merged, counts, rules: RULES });
}

export const CONJECT_RULES = freeze(structuredClone({ ...RULES, cost: COST, assayResolutionPct: ASSAY_RESOLUTION_PCT, axes: AXIS_IDS }));
export const CONJECT_COST_TIERS = freeze(Object.keys(COST));

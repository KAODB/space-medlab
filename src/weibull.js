// 疫苗與活性生物製劑：Weibull 模型。終點是效價，不是剩餘含量——活疫苗壞掉是感染力沒了，不是某個分子變了，
// 量的是效價（感染單位），掉一個 log10 就不合格。所以這一支不回 assay 終點，回 potencyLog（掉幾個 log10）與 potency（%）。
// 純計算：不 import 畫面、不連網、不讀檔，參數由呼叫端從 data/kin-weibull.json 傳進來。
//
// 模型：恆溫下 L(t) ＝ (t/δ)^p，L＝效價掉了幾個 log10，效價 % ＝ 100·10^(−L)。
//   δ（deltaDays）＝在參考溫度掉第一個 log10 要幾天；p（shapeP）＜ 1 是前快後慢（同一批裡有耐的與不耐的），p ＝ 1 就是一級。
//
// 變溫怎麼算（這一段是整支的關鍵，寫清楚免得有人以為少做了一步）：
//   Peleg 的速率式是 dL/dt ＝ p·δ(T)^(−p)·t*^(p−1)，t* ＝ δ(T)·L^(1/p)（在現在的溫度下要花多久才會掉到現在這個 L）。
//   代進去化簡得 dL/dt ＝ (p/δ(T))·L^(1−1/p)。p ＜ 1 時 1 − 1/p ＜ 0，L ＝ 0 那一點會發散，積不下去。
//   換個變數就沒有這個問題：令 s ＝ L^(1/p)（s 就是「換算到現在這個溫度的等效天數」），
//     ds/dt ＝ (1/p)·L^(1/p−1)·dL/dt ＝ (1/p)·s^(1−p)·(p/δ)·s^(p−1) ＝ 1/δ(T)。
//   所以 s(t) ＝ ∫ dt/δ(T(t))、L ＝ s^p。跟 Peleg 的式子是同一個模型（代數恆等，上面三行就是推導），
//   但被積的東西是 1/δ(T)，在哪裡都有界：不用替 t ＝ 0 另外寫一個解析起步，恆溫時還跟解析解一致到機器精度。
//   test/weibull.test.mjs 的「Peleg 原式」那一節拿原式另外積一次，比對兩條路，確認換元沒有換錯。
//
// 溫度換算：Bigelow 式 log10 δ(T) ＝ log10 δ_ref − (T − T_ref)/z，也就是 δ(T) ＝ δ_ref·10^((T_ref − T)/z)；
//   z（zC）＝δ 變十倍要幾度。另一種寫法是 1/δ 照阿瑞尼士走（eaKJ）。兩個都有就用 z，why 會寫明。
//   p 當成不隨溫度變——這是假設，不是量到的，所以一定進 assumptions。
import { result, integrate, arrhenius, dayAtLimit } from './kinetics.js';

export const KIND = 'weibull';
export const SPEC = Object.freeze({
  kind: KIND,
  params: Object.freeze([
    { name: 'deltaDays', unit: '天', positive: true },
    { name: 'shapeP', unit: '無單位', positive: true },
    { name: 'zC', unit: '°C', positive: true },
    { name: 'eaKJ', unit: 'kJ/mol', positive: true },
  ].map(Object.freeze)),
});

/** 參考溫度附近幾度以內不用換算（歷程全部落在這個範圍內時，沒有 z、沒有活化能也算得出來） */
export const TEMP_TOL_C = 2;

// 結凍那一句的出處。只讀到摘要：摘要寫「Freezing damages the freeze-sensitive aluminum adjuvanted vaccines,
// through separation of lattice between aluminum adjuvant and antigen, leading to formation of aluminum aggregates,
// and loss of potency」。PMID 與期刊、年、卷、頁對過 NCBI esummary。
export const FREEZE_SOURCE = 'Vaccine 2018;36:6902-6910，doi 10.1016/j.vaccine.2018.10.023（PMID 30322744，摘要）';

const bi = (zh, en) => ({ zh, en });
const pos = x => typeof x === 'number' && Number.isFinite(x) && x > 0;
const sig = (x, n = 4) => String(Number(x.toPrecision(n)));

/**
 * 疫苗的效價曲線。
 * params = { deltaDays, shapeP, zC, eaKJ }（zC 與 eaKJ 二選一，都可以是 null）。
 * ctx（由 project 補上）= { refTempC, meta, prior, kin, … }；ctx.grade 可以蓋過等級（預設「理」＝由類別文獻值推）。
 * 任何必要參數缺了就回 grade:'空' 並在 missing 列出來，不 throw。
 */
export function run(params, history, ctx = {}) {
  if (params === null || typeof params !== 'object') throw new Error(`weibull：params 要是物件，收到 ${JSON.stringify(params)}`);
  if (ctx === null || typeof ctx !== 'object') throw new Error(`weibull：ctx 要是物件，收到 ${JSON.stringify(ctx)}`);
  const { tDays, tempC, minC } = history ?? {};
  if (!Array.isArray(tDays) || !Array.isArray(tempC) || !Array.isArray(minC)) throw new Error('weibull：history 要是 kinetics.js 的 historyOf() 或 constantHistory() 回傳值');

  const delta = pos(params.deltaDays) ? params.deltaDays : null;
  const p = pos(params.shapeP) ? params.shapeP : null;
  const z = pos(params.zC) ? params.zC : null;
  const ea = pos(params.eaKJ) ? params.eaKJ : null;
  const refC = typeof ctx.refTempC === 'number' && Number.isFinite(ctx.refTempC) ? ctx.refTempC : null;

  const lo = Math.min(...tempC), hi = Math.max(...tempC);
  const frozen = minC.some(v => v < 0);
  const assumptions = [];
  if (frozen) {
    assumptions.push(bi(
      `這一趟有降到 0 °C 以下的時候（最低 ${sig(Math.min(...minC), 3)} °C），這個模型沒有算結凍這條路。含鋁佐劑的疫苗被凍過，佐劑與抗原之間的結合會散掉、鋁聚集成團，效價跟著掉（${FREEZE_SOURCE}）；這個檔的參數來自液態的活性減毒病毒疫苗，原文 −20 °C 那一欄沒有量到損失，代表不了含鋁佐劑的疫苗。`,
      `This run spends time below 0 °C (down to ${sig(Math.min(...minC), 3)} °C) and the model does not account for freezing. In an aluminium-adjuvanted vaccine freezing breaks up the bond between adjuvant and antigen, the aluminium aggregates and potency goes with it (Vaccine 2018;36:6902-6910, doi 10.1016/j.vaccine.2018.10.023, PMID 30322744, abstract). The parameters in this file come from liquid live attenuated viral vaccines, whose -20 °C column shows no measured loss, and they cannot stand in for an aluminium-adjuvanted product.`));
  }

  // ── 算不算得出來 ──
  const missing = [];
  if (delta === null) missing.push('deltaDays');
  if (p === null) missing.push('shapeP');
  if (refC === null) missing.push('refTempC');
  const needsConvert = refC !== null && (Math.abs(lo - refC) > TEMP_TOL_C || Math.abs(hi - refC) > TEMP_TOL_C);
  const cannotConvert = needsConvert && z === null && ea === null;
  if (cannotConvert) missing.push('zC', 'eaKJ');

  if (missing.length) {
    const why = cannotConvert && delta !== null && p !== null
      ? bi(`參考溫度是 ${refC} °C，這一趟走的是 ${sig(lo, 4)} 到 ${sig(hi, 4)} °C，差超過 ${TEMP_TOL_C} °C，可是沒有 z（δ 變十倍要幾度）也沒有活化能，換不到這個溫度。查不到的是溫度關係，不是 δ 本身：${refC} °C 的 δ 有數字（${sig(delta, 4)} 天），離開參考溫度就沒有根據了。`,
        `The reference temperature is ${refC} °C and this run spans ${sig(lo, 4)} to ${sig(hi, 4)} °C, more than ${TEMP_TOL_C} °C away, with neither a z nor an activation energy to carry the rate across. What is missing is the temperature relationship rather than delta itself: delta at ${refC} °C has a value (${sig(delta, 4)} days), and away from the reference temperature it has nothing behind it.`)
      : bi(`Weibull 模型算不出來：${missing.join('、')}沒有數字。`,
        `The Weibull model cannot be computed: ${missing.join(', ')} ${missing.length > 1 ? 'have' : 'has'} no value.`);
    const blank = { t: [...tDays], y: tDays.map(() => null), grade: '空', gapKind: 'notFound', limit: null, limitSource: null, why, sources: [] };
    return freezeWith(result(KIND, { potencyLog: blank, potency: { ...blank } }, { assumptions, missing }), null);
  }

  // ── δ(T) ──
  const byZ = z !== null;              // 兩個都有就用 z
  const canConvert = byZ || ea !== null;
  // 換不了的時候（溫度在參考溫度 ±TEMP_TOL_C 以內，上面才會放行到這裡）整趟套參考溫度的 δ。
  // 這是近似，不是量到的，所以下面一定會進 assumptions——不寫的話看的人會以為那 2 °C 有算進去。
  const deltaAt = T => {
    if (T === refC || !canConvert) return delta;
    return byZ ? delta * 10 ** ((refC - T) / z) : 1 / arrhenius(1 / delta, ea, refC, T);
  };

  // ── s ＝ ∫ dt/δ(T)、L ＝ s^p（推導見檔頭）──
  const s = integrate((_y, T) => [1 / deltaAt(T)], [0], history).map(v => v[0]);
  const L = s.map(v => v ** p);
  const pct = L.map(v => 100 * 10 ** (-v));
  // 掉滿一個 log10 是哪一天：L ＝ 1 等於 s ＝ 1，而 s 在恆溫時是時間的直線，所以在 s 上內插才是準的。
  // 歷程沒走到就是 null——不往歷程以外外推。
  const daysToOneLog = dayAtLimit(tDays, s, 1, 'up');

  const grade = typeof ctx.grade === 'string' ? ctx.grade : '理';
  // 真的有換算才算有用到 z／活化能：溫度在容差以內、但 z 有值的時候照樣會換，那也要照實說
  const converted = canConvert && (lo !== refC || hi !== refC);
  const used = ['deltaDays', 'shapeP', ...(converted ? [byZ ? 'zC' : 'eaKJ'] : [])];
  const meta = ctx.meta ?? null;
  const sources = [...new Set(used.flatMap(k => (meta?.[k]?.sourceIds ?? []))
    .map(id => ctx.kin?.sources?.[id]?.text).filter(t => typeof t === 'string' && t.trim() !== ''))];

  assumptions.push(bi(
    `形狀參數 p 當成不隨溫度變：只有 δ 隨溫度改，p 照 ${sig(p, 3)} 一路用到底。沒有人報過儲存溫度下的形狀參數，所以這是假設，不是量到的。`,
    `The shape parameter is taken not to vary with temperature: only delta moves with temperature and p stays at ${sig(p, 3)} throughout. Nobody reports a shape parameter at storage temperature, so this is an assumption rather than a measurement.`));
  if (!canConvert && (lo !== refC || hi !== refC)) {
    assumptions.push(bi(
      `這一趟走的是 ${sig(lo, 4)} 到 ${sig(hi, 4)} °C，落在參考溫度 ${refC} °C 上下 ${TEMP_TOL_C} °C 以內，但沒有溫度關係可以換算，所以整趟直接套參考溫度的 δ ＝ ${sig(delta, 4)} 天。這幾度的差沒有算進去。`,
      `This run spans ${sig(lo, 4)} to ${sig(hi, 4)} °C, within ${TEMP_TOL_C} °C of the reference temperature of ${refC} °C, but there is no temperature relationship to convert with, so the delta of the reference temperature (${sig(delta, 4)} days) is used throughout. The few degrees of difference are not accounted for.`));
  }
  if (converted) {
    assumptions.push(byZ
      ? bi(`${refC} °C 以外的每一格都是用 Bigelow 式 z ＝ ${sig(z, 4)} °C 換過去的：溫度每差 ${sig(z, 4)} 度，δ 差十倍。${ea === null ? '' : `這一類同時有活化能（${sig(ea, 4)} kJ/mol），照約定取 z、不用活化能。`}換算出來的不是量到的數字。`,
        `Every interval away from ${refC} °C is carried across with a Bigelow z of ${sig(z, 4)} °C: every ${sig(z, 4)} degrees changes delta tenfold.${ea === null ? '' : ` This class also carries an activation energy (${sig(ea, 4)} kJ/mol); by convention z is used and the activation energy is not.`} What comes out of the conversion is not a measured number.`)
      : bi(`${refC} °C 以外的每一格是用活化能 ${sig(ea, 4)} kJ/mol 換的（1/δ 照阿瑞尼士走），沒有 z 可用。換算出來的不是量到的數字。`,
        `Every interval away from ${refC} °C is carried across with an activation energy of ${sig(ea, 4)} kJ/mol, with 1/delta following Arrhenius, because no z was available. What comes out of the conversion is not a measured number.`));
  }
  // 參數自己帶的註腳（δ 的來源、z 是怎麼配出來的、這一類只有兩支疫苗撐著…）照原文搬進來，不要在這裡改寫
  for (const k of used) {
    const note = meta?.[k]?.note;
    if (note?.zh && note?.en && !assumptions.some(a => a.zh === note.zh)) assumptions.push(bi(note.zh, note.en));
  }

  const span = converted ? `，這一趟走過 ${sig(lo, 4)} 到 ${sig(hi, 4)} °C` : '';
  const spanEn = converted ? `, over a run spanning ${sig(lo, 4)} to ${sig(hi, 4)} °C` : '';
  const oneLog = daysToOneLog === null
    ? `${sig(tDays.at(-1), 4)} 天之內還沒有掉滿一個 log10`
    : `第 ${sig(daysToOneLog, 4)} 天掉滿一個 log10`;
  const oneLogEn = daysToOneLog === null
    ? `the first log10 has not gone within ${sig(tDays.at(-1), 4)} days`
    : `the first log10 is gone on day ${sig(daysToOneLog, 4)}`;

  const out = result(KIND, {
    potencyLog: {
      t: [...tDays], y: L, grade, limit: null, limitSource: null, sources,
      why: bi(
        `照 Weibull 式 L ＝ (t/δ)^p 算：${refC} °C 的 δ ＝ ${sig(delta, 4)} 天、p ＝ ${sig(p, 3)}${span}，${sig(tDays.at(-1), 4)} 天掉了 ${sig(L.at(-1), 3)} 個 log10，${oneLog}。變溫那幾格是把每一格的 1/δ(T) 累加起來（等效天數），不是把幾個溫度的結果平均。`,
        `Computed from the Weibull form L = (t/delta)^p with delta = ${sig(delta, 4)} days at ${refC} °C and p = ${sig(p, 3)}${spanEn}: ${sig(L.at(-1), 3)} log10 of potency is gone after ${sig(tDays.at(-1), 4)} days, and ${oneLogEn}. Across changing temperatures the reciprocal delta of each interval is accumulated as an equivalent time rather than the results at several temperatures being averaged.`),
    },
    potency: {
      t: [...tDays], y: pct, grade, limit: null, limitSource: null, sources,
      why: bi(
        `效價 ％ ＝ 100 × 10^(−L)，L 是上面那一條「掉了幾個 log10」：${sig(tDays.at(-1), 4)} 天剩 ${sig(pct.at(-1), 3)} ％。合格線沒有設（掉一個 log10 算不合格是常見的判法，但那條線要由規格那一邊設，這裡不替它決定）。`,
        `Potency in per cent is 100 x 10^(-L), where L is the log10 loss above: ${sig(pct.at(-1), 3)} per cent is left after ${sig(tDays.at(-1), 4)} days. No limit is set here; a one-log drop is the usual way to call a vaccine failed, but that line belongs to the specification side and this model does not decide it.`),
    },
  }, { assumptions, missing: [] });

  return freezeWith(out, daysToOneLog);
}

// 標準回傳上面再掛 extra。result() 回的那一份是凍的，所以攤平成新物件再凍一次——
// extra 不在 F0 的標準形狀裡（A3、A4、A5 也各有自己的 extra），掛在最外層、不動 endpoints 裡面任何一格。
function freezeWith(out, daysToOneLog) {
  return Object.freeze({ ...out, extra: Object.freeze({ daysToOneLog }) });
}

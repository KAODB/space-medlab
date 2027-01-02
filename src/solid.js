// 粉劑與凍乾：固體那一段自己算。殘餘水分隨時間、玻璃轉移溫度離儲存溫度還有幾度、
// 「固體放到第幾天重構、泡好之後再放幾天」接成一條含量曲線。
// 純計算：不 import 畫面、不連網、不讀檔；容器透濕量與溶液那一段的參數由呼叫端傳進來；回傳的物件一律凍結。
//
// 四條規矩，違反哪一條就不要出貨：
//   1. **固體沒有自己的安定性數據，含量就回 null**。`data/prior.json` 十個類別全部是水溶液的水解速率，
//      固態的降解受殘餘水分與結晶型控制，不受「每公升幾莫耳」控制，兩者不是同一件事。
//      E1b 的地面回頭驗證量到了這件事的代價：只能靠類別先驗時，36 組地面實測裡只有 4 組給得出數字，
//      那 4 組平均差 93 個百分點（預測第 880 天剩 0%，實測 83–105%），原因就是拿水溶液的水解速率去算錠劑與粉劑。
//      所以這一支寧可整條曲線留空，也不退到溶液的先驗。測試（test/solid.test.mjs）釘著這一條。
//   2. **殘餘水分與玻璃轉移溫度是兩個不同的機制**，各自一個終點（`moisturePct`、`tgMarginK`），
//      不混成一個「固體穩不穩」的分數：水分是吸進來多少水，玻璃轉移溫度是那些水讓基質軟到什麼程度。
//   3. **重構之後能放幾天是另一組數據**。乾粉的速率推不出重構後的速率（一個是固態、一個是溶液），
//      查不到就 null 標 `notFound`。溶液那一段的參數一律由呼叫端傳進來。
//   4. 沒有數字的地方回 null，不用 0 頂替；算不出來回 `grade:'空'` 並在 `missing` 列出是哪一格，不 throw。
//
// 跟主引擎的分工：有 `mix.solid` 時，`buildMix` 組給主引擎的 product 仍然是「重構後的溶液」那一份
//（主引擎只會算溶液），固體那一段由這一支另外算。這件事 `buildMix` 會寫進 `issues` 告訴使用者。
//
// 劑型判斷的取名（B5 新增類別時沿用這一套，理由寫在 docs/粉劑與凍乾.md）：
//   · 劑型掛在 `mix.solid.form`，是 `mix.formulation` 的兄弟，不是一個類別——類別照降解機轉分，劑型照物理狀態分。
//   · 值用小寫英文單字、英式拼法、不縮寫：`'powder'`、`'lyophilised'`。新增一種固體劑型＝在 `SOLID_FORMS` 多一個值。
//   · 劑型**不餵進** `prior.js` 的 `classify`（它的 `features()` 會把 `form`／`container` 併進分類用的字串，
//     餵進去會改到既有配方分到哪一類）。固體要有自己的先驗時，另開類別並用 `solid-` 開頭，
//     這樣「溶液的先驗不准拿來算固體」這一條用字串就檢查得出來。
import { arrhenius, constantHistory, DAYS_PER_MONTH, firstOrder, result } from './kinetics.js';
import { fitStability } from './fit.js';

export const KIND = 'solid';
const K0 = 273.15;

// 輸入的合理範圍：只用來擋單位傳錯（例如把 K 當成 °C、把公克當成毫克），不是物理上的上限
const MAX_TG_C = 1000, MAX_CAKE_MG = 1e5, MAX_GT_K = 100, MAX_POINTS = 2000, MAX_REMAIN_PCT = 110, MAX_IN_USE_DAYS = 3650;
const IN_USE_STEPS_PER_DAY = 4, MAX_IN_USE_STEPS = 240; // 重構之後那一段畫幾個點

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isText = x => typeof x === 'string' && x.trim() !== '';
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = msg => { throw new Error(`solid：${msg}`); };
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 3) => (x === 0 ? '0' : String(Number(x.toPrecision(n))));
const numOrNull = x => (isNum(x) ? x : null);

/** 劑型。新增一種固體劑型就在這裡多一個值（取名規矩見檔頭） */
export const SOLID_FORMS = freeze(['powder', 'lyophilised']);
export const SOLID_FORM_NAME = freeze({
  powder: bi('粉劑', 'powder'),
  lyophilised: bi('凍乾', 'lyophilised'),
});
/** `mix.solid` 認得的欄位。不認得的鍵原樣略過（別的模組可以往上加自己的區塊） */
export const SOLID_FIELDS = freeze(['form', 'residualMoisturePct', 'tgC', 'tgDryC', 'gordonTaylorK', 'cakeMg', 'stability', 'reconstitution']);

// ── 出處 ──
// 每一筆都自己對過帳：esummary 回來的標題、期刊、年、卷、頁跟這裡寫的一致（對帳表在 docs/粉劑與凍乾.md）。
// 引用到的句子逐字照原文抄，並註明在原文哪裡讀到的。
export const SOLID_SOURCES = freeze({
  // 式子的形狀：全文 Eq (1) 印的是 Tg,mix =（w2·Tg2 + k·w1·Tg1）/（w2 + k·w1），下標 1 是水、2 是溶質，
  // 跟本模組的寫法（下標 1 是乾燥固體、2 是水）是同一條式子，只是標號相反
  gordonTaylor: {
    text: 'Drake AC 等. PLoS One 2018;13:e0190713，doi 10.1371/journal.pone.0190713（PMID 29304068，PMC5755887）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC5755887/',
    where: bi('全文 Models for predicting the glass transition temperature，式 (1)：「T g , m i x = ( w 2 T g 2 + k w 1 T g 1 ) / ( w 2 + k w 1 ) where w is the mass fraction and the subscripts 1 and 2 refer to water and solute, respectively」',
      'Full text, "Models for predicting the glass transition temperature", Eq. (1): "T g , m i x = ( w 2 T g 2 + k w 1 T g 1 ) / ( w 2 + k w 1 ) where w is the mass fraction and the subscripts 1 and 2 refer to water and solute, respectively"'),
    readLevel: 'fulltext',
  },
  // 水的玻璃轉移溫度：同一篇的表 3。原文那一格寫「Water 136 1.94」，並註明取自 Katkov 與 Levine 2004
  waterTg: {
    text: 'Drake AC 等. PLoS One 2018;13:e0190713，doi 10.1371/journal.pone.0190713（PMID 29304068，PMC5755887）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC5755887/',
    where: bi('全文表 3「Parameters for use in the CK model」第一列：Water 的 Tg 寫 136 K（原文註明取自 Katkov 與 Levine 2004，Cryobiology 2004;49:62-82）',
      'Full text, Table 3 "Parameters for use in the CK model", first row: the Tg of water is given as 136 K (the paper attributes it to Katkov and Levine 2004, Cryobiology 2004;49:62-82)'),
    readLevel: 'fulltext',
  },
  // 同一個數字的第二個出處，獨立一篇：全文逐字寫「the very low T g of water, 136 K」
  waterTgAlso: {
    text: 'Newman A, Zografi G. AAPS PharmSciTech 2019;21:26，doi 10.1208/s12249-019-1562-1（PMID 31848763，PMC6917632）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC6917632/',
    where: bi('全文 Effects of Absorbed Water on the Glass Transition Temperature：「the very low T g of water, 136 K, should greatly reduce the "dry" T g of an amorphous solid」',
      'Full text, "Effects of Absorbed Water on the Glass Transition Temperature": "the very low T g of water, 136 K, should greatly reduce the \u201Cdry\u201D T g of an amorphous solid"'),
    readLevel: 'fulltext',
  },
  // 餘裕幾度才算安全：經驗法則，不是法規
  tgMargin: {
    text: 'Hancock BC, Shamblin SL, Zografi G. Pharm Res 1995;12:799-806，doi 10.1023/a:1016292416526（PMID 7667182）',
    url: 'https://pubmed.ncbi.nlm.nih.gov/7667182/',
    where: bi('摘要：「it was necessary to cool to at least 50 K below the experimental Tg before the molecular motions detected by DSC could be considered to be negligible over the lifetime of a typical pharmaceutical product」，結論另寫「glassy pharmaceutical solids should be expected to experience significant molecular mobility at temperatures up to fifty degrees below their glass transition temperature」',
      'Abstract: "it was necessary to cool to at least 50 K below the experimental Tg before the molecular motions detected by DSC could be considered to be negligible over the lifetime of a typical pharmaceutical product"; the conclusion adds that "glassy pharmaceutical solids should be expected to experience significant molecular mobility at temperatures up to fifty degrees below their glass transition temperature"'),
    readLevel: 'abstract',
  },
  tgMarginAlso: {
    text: 'Newman A, Zografi G. AAPS PharmSciTech 2019;21:26，doi 10.1208/s12249-019-1562-1（PMID 31848763，PMC6917632）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC6917632/',
    where: bi('全文 Effects of Absorbed Water on the Glass Transition Temperature：吸進來的水會讓分子運動快到足以產生物理變化，「unless the operating temperature is significantly less than the resulting T gmix , e.g. , about 50°C below T gmix」',
      'Full text, "Effects of Absorbed Water on the Glass Transition Temperature": absorbed water raises molecular mobility enough to bring about physical change, "unless the operating temperature is significantly less than the resulting T gmix , e.g. , about 50\u00B0C below T gmix"'),
    readLevel: 'fulltext',
  },
  // 水是增塑劑、而且這條關係就是用 Gordon–Taylor 描述的：只讀到摘要（全文要訂閱）
  plasticiser: {
    text: 'Hancock BC, Zografi G. Pharm Res 1994;11:471-7，doi 10.1023/a:1018941810744（PMID 8058600）',
    url: 'https://pubmed.ncbi.nlm.nih.gov/8058600/',
    where: bi('摘要：「This plasticization effect could generally be described using a simplified form of the Gordon-Taylor/Kelley-Bueche relationships derived from polymer free volume theory」（全文要訂閱，只讀到摘要）',
      'Abstract: "This plasticization effect could generally be described using a simplified form of the Gordon-Taylor/Kelley-Bueche relationships derived from polymer free volume theory" (the full text is behind a subscription; only the abstract was read)'),
    readLevel: 'abstract',
  },
});

/** 水的玻璃轉移溫度。Gordon–Taylor 要用到的第二個純成分，兩篇獨立的出處都寫 136 K */
export const WATER_TG_K = freeze({
  value: 136, unit: 'K',
  note: bi('水的玻璃轉移溫度，文獻值 136 K（−137.15 °C）。水比任何固體都低得多，所以一點點殘餘水分就會把凍乾餅的玻璃轉移溫度拉下來。',
    'The glass transition temperature of water, a published value of 136 K (\u2212137.15 \u00B0C). It is far below that of any solid, so a little residual moisture pulls the glass transition of a lyophilised cake a long way down.'),
  sources: freeze([SOLID_SOURCES.waterTg.text, SOLID_SOURCES.waterTgAlso.text]),
});

/**
 * 儲存溫度要比玻璃轉移溫度低幾度，分子運動才小到可以忽略。
 * **這是經驗法則，不是法規**：原文量的是消旋吲哚美辛、聚乙烯吡咯烷酮與蔗糖三個模型化合物，
 * 結論是要低於玻璃轉移溫度 50 K 以上，差分掃描熱量計量得到的分子運動才在一個藥品的壽命裡可以忽略。
 */
export const TG_MARGIN_K = freeze({
  value: 50, unit: 'K',
  note: bi('經驗法則，不是法規：文獻量了三個模型化合物，要低於玻璃轉移溫度至少 50 K，差分掃描熱量計量得到的分子運動才在一個藥品的壽命裡算得上可以忽略；反過來說，玻璃轉移溫度以下 50 度以內都還有明顯的分子運動。',
    'A rule of thumb, not a regulatory limit: the source measured three model compounds and found that the material has to be at least 50 K below its glass transition temperature before the molecular motions seen by differential scanning calorimetry count as negligible over the lifetime of a product; read the other way, significant molecular mobility persists anywhere within fifty degrees below the glass transition.'),
  sources: freeze([SOLID_SOURCES.tgMargin.text, SOLID_SOURCES.tgMarginAlso.text]),
});

/** 失重下重構沒有算。最接近的前例在 data/priorart.json（呼叫端可以用 ctx.priorArt 換成實際那一筆） */
export const DEFAULT_PRIOR_ART = freeze(bi(
  'IVGEN 在軌製造靜脈輸液（NASA/TM-2011-217033，data/priorart.json）',
  'IVGEN, in-orbit production of intravenous fluid (NASA/TM-2011-217033, data/priorart.json)'));

// ── 檢查 ──

const pointErrors = (points, add) => {
  if (points.length < 2) { add(`固體的安定性試驗表至少要兩個量測點，收到 ${points.length} 個`, `The stability table for the solid needs at least two measured points, received ${points.length}`); return; }
  if (points.length > MAX_POINTS) { add(`固體的安定性試驗表最多 ${MAX_POINTS} 個量測點，收到 ${points.length} 個`, `The stability table for the solid takes at most ${MAX_POINTS} measured points, received ${points.length}`); return; }
  let bad = 0;
  points.forEach((q, i) => {
    const zh = `固體的安定性試驗表第 ${i + 1} 個點`, en = `point ${i + 1} of the stability table for the solid`;
    if (!isObj(q)) { bad++; add(`${zh}要是一個物件`, `${en} must be an object`); return; }
    if (!isNum(q.tempC) || q.tempC <= -K0) { bad++; add(`${zh}的溫度要高於絕對零度（−273.15 °C），收到 ${q.tempC}`, `The temperature of ${en} must be above absolute zero (\u2212273.15 \u00B0C), received ${q.tempC}`); }
    if (!isNum(q.days) || q.days < 0) { bad++; add(`${zh}的天數要是 0 或正數，收到 ${q.days}`, `The number of days of ${en} must be 0 or positive, received ${q.days}`); }
    if (!isNum(q.remainingPct) || q.remainingPct <= 0 || q.remainingPct > MAX_REMAIN_PCT) { bad++; add(`${zh}的剩餘含量要大於 0、不超過 ${MAX_REMAIN_PCT}，收到 ${q.remainingPct}`, `The remaining content of ${en} must be above 0 and no more than ${MAX_REMAIN_PCT}, received ${q.remainingPct}`); }
  });
  if (bad) return;
  if (!points.some(q => q.days > 0)) add('固體的安定性試驗表每一個點的天數都是 0：沒有時間就算不出速率', 'Every point in the stability table for the solid is at day zero: with no elapsed time no rate can be computed');
  const temps = new Set(points.map(q => q.tempC)), times = new Set(points.map(q => q.days));
  if (temps.size < 2 && times.size < 2) add('固體的安定性試驗表至少要兩個不同的時間或兩個不同的溫度，不然沒有東西可以擬合', 'The stability table for the solid needs at least two different times or two different temperatures, otherwise there is nothing to fit');
  const params = 1 + (temps.size >= 2 ? 1 : 0) + (points.some(q => q.days === 0) ? 1 : 0);
  if (points.length < params) add(`固體的安定性試驗表只有 ${points.length} 個量測點，卻要估 ${params} 個參數：擬合不了`, `The stability table for the solid holds only ${points.length} measured points but ${params} parameters would have to be estimated: there is nothing to fit`);
};

/**
 * 粉劑與凍乾那幾格填得對不對。只擋範圍與型別；「填了但算不出來」不是錯，那是 `missing` 與說明文字的事。
 * pack 目前用不到（容器代號由 `mix.formulation.container` 那一邊驗），留著是為了跟 formulationErrors 同一個簽名。
 */
export function solidErrors(s, { pack = null } = {}) {
  void pack;
  const out = [], add = (zh, en) => { out.push(bi(zh, en)); };
  if (s === null || s === undefined) return freeze(out);
  if (!isObj(s)) { add('粉劑與凍乾那幾格要是一個物件', 'The powder and lyophilisate fields must be an object'); return freeze(out); }

  const numField = (value, path, zhWhat, enWhat, { min = 0, max = Infinity, allowZero = true } = {}) => {
    if (value === null || value === undefined) return;
    if (!isNum(value)) return add(`${zhWhat}（solid.${path}）要是數字或留空，收到 ${JSON.stringify(value)}`, `${enWhat} (solid.${path}) must be a number or left empty, received ${JSON.stringify(value)}`);
    if (value < min || value > max) add(`${zhWhat}（solid.${path}）要在 ${min} 到 ${max === Infinity ? '無上限' : max} 之間，收到 ${value}`, `${enWhat} (solid.${path}) must be between ${min} and ${max === Infinity ? 'no upper bound' : max}, received ${value}`);
    else if (!allowZero && value === 0) add(`${zhWhat}（solid.${path}）不可以是 0`, `${enWhat} (solid.${path}) must not be zero`);
  };

  if (s.form !== null && s.form !== undefined && s.form !== '' && !SOLID_FORMS.includes(s.form)) {
    add(`劑型（solid.form）只能是 ${SOLID_FORMS.join(' 或 ')}，收到 ${JSON.stringify(s.form)}`, `The dosage form (solid.form) must be ${SOLID_FORMS.join(' or ')}, received ${JSON.stringify(s.form)}`);
  }
  numField(s.residualMoisturePct, 'residualMoisturePct', '殘餘水分', 'The residual moisture', { max: 100 });
  numField(s.tgC, 'tgC', '玻璃轉移溫度', 'The glass transition temperature', { min: -K0, max: MAX_TG_C });
  numField(s.tgDryC, 'tgDryC', '乾態的玻璃轉移溫度', 'The glass transition temperature of the dry solid', { min: -K0, max: MAX_TG_C });
  numField(s.gordonTaylorK, 'gordonTaylorK', 'Gordon–Taylor 係數', 'The Gordon-Taylor constant', { max: MAX_GT_K, allowZero: false });
  numField(s.cakeMg, 'cakeMg', '凍乾餅重量', 'The cake weight', { max: MAX_CAKE_MG, allowZero: false });

  if (s.stability !== null && s.stability !== undefined) {
    if (!isObj(s.stability)) add('固體的安定性數據（solid.stability）要是 { points: [...] } 或留空', 'The stability data for the solid (solid.stability) must be { points: [...] } or left empty');
    else if (!Array.isArray(s.stability.points)) add('固體的安定性數據要寫成 { points: [{ tempC, days, remainingPct }] }', 'The stability data for the solid must be written as { points: [{ tempC, days, remainingPct }] }');
    else pointErrors(s.stability.points, add);
  }

  if (s.reconstitution !== null && s.reconstitution !== undefined) {
    if (!isObj(s.reconstitution)) add('重構那幾格（solid.reconstitution）要是一個物件或留空', 'The reconstitution fields (solid.reconstitution) must be an object or left empty');
    else {
      numField(s.reconstitution.day, 'reconstitution.day', '第幾天重構', 'The day of reconstitution');
      numField(s.reconstitution.inUseDays, 'reconstitution.inUseDays', '重構之後放幾天', 'The number of days in use after reconstitution', { max: MAX_IN_USE_DAYS, allowZero: false });
      numField(s.reconstitution.inUseTempC, 'reconstitution.inUseTempC', '重構之後放在幾度', 'The temperature in use after reconstitution', { min: -K0, max: MAX_TG_C });
    }
  }
  return freeze(out);
}

// ── 整理 ──

const pick = (o, keys) => { const out = {}; let any = false; for (const k of keys) { const v = o[k]; out[k] = v; if (v !== null) any = true; } return any ? out : null; };

/**
 * 整理成固定形狀：每一格不是數字就是 null，沒填的整塊是 null。不補預設值。
 * 不認得的鍵原樣略過（別的模組可以往 `mix.solid` 上加自己的區塊，這裡不會擋也不會吞）。
 */
export function normaliseSolid(s) {
  if (s === null || s === undefined) return null;
  if (!isObj(s)) fail(`normaliseSolid：粉劑與凍乾那幾格要是物件或 null，收到 ${JSON.stringify(s)}`);

  const points = isObj(s.stability) && Array.isArray(s.stability.points)
    ? s.stability.points.filter(q => isObj(q) && isNum(q.tempC) && isNum(q.days) && q.days >= 0 && isNum(q.remainingPct) && q.remainingPct > 0)
      .map(q => ({ tempC: q.tempC, days: q.days, remainingPct: q.remainingPct, batch: isText(q.batch) ? q.batch.trim() : null }))
    : [];
  const reconstitution = isObj(s.reconstitution)
    ? pick({ day: numOrNull(s.reconstitution.day), inUseDays: numOrNull(s.reconstitution.inUseDays), inUseTempC: numOrNull(s.reconstitution.inUseTempC) }, ['day', 'inUseDays', 'inUseTempC'])
    : null;

  const out = {
    form: SOLID_FORMS.includes(s.form) ? s.form : null,
    residualMoisturePct: numOrNull(s.residualMoisturePct),
    tgC: numOrNull(s.tgC),
    tgDryC: numOrNull(s.tgDryC),
    gordonTaylorK: numOrNull(s.gordonTaylorK),
    cakeMg: numOrNull(s.cakeMg),
    stability: points.length ? { points } : null,
    reconstitution,
  };
  return SOLID_FIELDS.every(k => out[k] === null) ? null : freeze(out);
}

// ── 玻璃轉移溫度隨水分：Gordon–Taylor ──

/**
 * Tg ＝（w1·Tg1 ＋ K·w2·Tg2）/（w1 ＋ K·w2），絕對溫度算、回攝氏。
 * w1 是乾燥固體的重量分率、w2 是水的，Tg2 取 WATER_TG_K。
 * 乾態的值、係數、水分三樣少一樣就回 null（不拿 `tgC` 頂替：那一格是「在某一個水分下量到的」，不是乾態值）。
 */
export function gordonTaylorTgC({ tgDryC = null, gordonTaylorK = null, moisturePct = null } = {}) {
  if (!isNum(tgDryC) || !isNum(gordonTaylorK) || gordonTaylorK <= 0) return null;
  if (!isNum(moisturePct) || moisturePct < 0 || moisturePct >= 100) return null;
  const w2 = moisturePct / 100, w1 = 1 - w2, denom = w1 + gordonTaylorK * w2;
  if (!(denom > 0)) return null;
  return (w1 * (tgDryC + K0) + gordonTaylorK * w2 * WATER_TG_K.value) / denom - K0;
}

// ── 水分隨時間：容器透進來多少水 ──

/**
 * 把 `src/pack.js` 的 `packEffect()` 結果換成「每天透進來幾克水」。
 *
 * packEffect 算的是**藥水往外跑**（瓶內當相對濕度 100%、瓶外是環境濕度）：
 *   `loss_g = WVTR ×（es(T)×(100−RH_out)/100）/ dp_test × 面積 × 天數`
 * 乾粉反過來，瓶內當相對濕度 0%、水往裡面走，推動力變成 `es(T)×RH_out/100`，
 * 兩者只差一個 `RH_out /（100 − RH_out）`，所以從 packEffect 的結果換算得回來，不必再算一次飽和蒸氣壓。
 *
 * 要的東西：`packEffect` 真的算出了 `detail.h2oLossG`（需要容器的水蒸氣透過率、表面積、裝量與環境溫濕度，
 * 少一樣它自己就回 null），以及跟它同一次呼叫用的環境相對濕度。
 * **瓶內當成 0% 是上限**：真的凍乾餅吸了水之後表面濕度會上升、推動力會變小，所以算出來的水分偏高。
 */
export function moistureIngressFromPack(pack, { humidityPct = null } = {}) {
  const blank = (zh, en) => freeze({ gPerDay: null, why: bi(zh, en), sources: [] });
  if (!isObj(pack) || !isObj(pack.detail)) return blank('沒有給容器的計算結果（src/pack.js 的 packEffect()），算不出透進來多少水。', 'No container result (packEffect() from src/pack.js) was given, so the water coming in cannot be computed.');
  const lossG = pack.detail.h2oLossG, days = pack.days;
  if (!isNum(lossG)) return blank(`${pack.container?.name?.zh ?? '這個容器'}算不出水蒸氣透過量（要有容器的水蒸氣透過率、表面積、裝量與環境溫濕度，少一樣就算不出來），所以水分不算隨時間變。`,
    `No water vapour transmission could be computed for ${pack.container?.name?.en ?? 'this container'} (it needs the container's water vapour transmission rate, its surface area, the fill volume and the ambient temperature and humidity; one missing is enough), so the moisture is not taken to change over time.`);
  if (!isNum(days) || days <= 0) return blank('容器的計算結果裡天數是 0 或沒有，換不出每天幾克。', 'The container result has zero days or none, so a figure per day cannot be derived.');
  if (!isNum(humidityPct) || humidityPct < 0 || humidityPct >= 100) {
    return blank(`要有容器外面的相對濕度才換得出往裡面走的推動力，收到 ${JSON.stringify(humidityPct)}${isNum(humidityPct) && humidityPct >= 100 ? '：外面是 100% 的話瓶內外的推動力算不出比例，這一路回空' : ''}。`,
      `The ambient relative humidity is needed to convert the driving force to the inward direction, received ${JSON.stringify(humidityPct)}${isNum(humidityPct) && humidityPct >= 100 ? '; at 100% outside the ratio between the two driving forces is undefined, so this route is left empty' : ''}.`);
  }
  const factor = humidityPct / (100 - humidityPct);
  const gPerDay = lossG / days * factor;
  return freeze({
    gPerDay,
    why: bi(`每天透進來 ${sig(gPerDay, 3)} 克水：把${pack.container?.name?.zh ?? '容器'}往外跑的 ${sig(lossG, 3)} 克（${sig(days, 4)} 天）換成往裡面走的方向——瓶內當相對濕度 0%、瓶外 ${sig(humidityPct, 3)}%，往裡面走的推動力是往外跑的 ${sig(factor, 3)} 倍。瓶內當成全乾是上限：餅吸了水之後推動力會變小，所以算出來的水分偏高。`,
      `${sig(gPerDay, 3)} g of water enters per day: the ${sig(lossG, 3)} g computed as leaving ${pack.container?.name?.en ?? 'the container'} over ${sig(days, 4)} days, converted to the inward direction with 0% relative humidity inside and ${sig(humidityPct, 3)}% outside, where the inward driving force is ${sig(factor, 3)} times the outward one. Taking the inside as bone dry is an upper bound: as the cake takes up water the driving force falls, so the computed moisture reads high.`),
    sources: freeze([...(pack.sources ?? [])]),
  });
}

// ── 固體那一段的時間軸 ──

function checkHistory(history) {
  if (!isObj(history)) fail('history 要是 kinetics.js 的 historyOf() 或 constantHistory() 回傳值');
  const { tDays, tempC } = history;
  if (!Array.isArray(tDays) || tDays.length < 2 || !tDays.every(isNum)) fail(`history.tDays 要是至少 2 個數字的陣列，收到 ${JSON.stringify(tDays)?.slice(0, 60)}`);
  if (!Array.isArray(tempC) || tempC.length !== tDays.length || !tempC.every(isNum)) fail('history.tempC 要跟 tDays 等長，而且每一點都是數字');
  for (let i = 1; i < tDays.length; i++) if (!(tDays[i] > tDays[i - 1])) fail(`history.tDays 要嚴格遞增，第 ${i} 點 ${tDays[i - 1]} 之後是 ${tDays[i]}`);
}

/**
 * 固體那一段走到第 cut 天的時間軸。
 * T[i] 是「結束在第 i 點的那一格」的溫度（照 kinetics.js 檔頭的約定），第 0 點取那一刻的溫度；span[i] 是那一格幾天。
 */
function solidAxis(history, cut) {
  const { tDays, tempC } = history;
  const t = [tDays[0]], T = [tempC[0]], span = [0];
  for (let i = 0; i + 1 < tDays.length; i++) {
    if (tDays[i] >= cut) break;
    const end = Math.min(tDays[i + 1], cut);
    t.push(end); T.push(tempC[i + 1]); span.push(end - tDays[i]);
    if (end >= cut) break;
  }
  return { t, T, span };
}

// ── 主函式 ──

/**
 * 粉劑與凍乾的三個終點。回 `kinetics.js` 的 `result()` 組出來的標準結果。
 *
 *   solid   ＝ `normaliseSolid()` 的回傳值（或還沒整理過的那一份，這裡自己會整理一次）
 *   history ＝ `historyOf()` 或 `constantHistory()` 的回傳值
 *   ctx（全部選填）：
 *     · `solution`：重構之後那一段的溶液動力學 `{ kRefPerMonth, refTempC, eaKJ, grade, sources }`
 *       （`buildMix` 回傳的 `model` 就是這三個數字，`activationEnergy` 記得除以 1000 換成 kJ/mol）。
 *       **固體那一段不會碰它**；沒給就只有固體段。
 *     · `moistureGPerDay`、`moistureWhy`、`moistureSources`：容器每天透進來幾克水（`moistureIngressFromPack()` 的結果）。
 *     · `limitPct`、`limitSource`：剩餘含量的規格下限（使用者自己填的）。
 *     · `moistureLimitPct`、`moistureLimitSource`：殘餘水分的規格上限（使用者自己填的；沒有通用值，不替他填）。
 *     · `priorArt`：`data/priorart.json` 裡最接近的那一筆的名稱 `{ zh, en }`。
 *     · `gasConstant`、`daysPerMonth`：擬合固體試驗表用的常數，預設跟 `kinetics.js` 同值。
 */
export function solidProjection(solid, history, ctx = {}) {
  const s = normaliseSolid(solid);
  checkHistory(history);
  if (!isObj(ctx)) fail('ctx 要是物件');
  const missing = [], assumptions = [];
  const need = (path, ok) => { if (!ok) missing.push(path); return ok; };
  const priorArt = isObj(ctx.priorArt) && isText(ctx.priorArt.zh) && isText(ctx.priorArt.en) ? ctx.priorArt : DEFAULT_PRIOR_ART;
  const formName = s?.form ? SOLID_FORM_NAME[s.form] : null;

  // 失重下重構：固定加這一句（spec 第 6 條）
  assumptions.push(bi(`失重下重構沒有算：混勻要多久、氣泡趕不趕得出去、粉末在發射那一段會不會重排，這一支都沒有算進去。最接近的前例是${priorArt.zh}。`,
    `Reconstitution in weightlessness is not modelled: how long mixing takes, whether the bubbles can be driven out, and whether the powder rearranges during ascent are all left out. The closest precedent is ${priorArt.en}.`));

  // ── 一、殘餘水分 ──
  const m0 = s?.residualMoisturePct ?? null;
  const cakeMg = s?.cakeMg ?? null;
  const gPerDay = isNum(ctx.moistureGPerDay) ? ctx.moistureGPerDay : null;
  const moistureSources = [...(Array.isArray(ctx.moistureSources) ? ctx.moistureSources.filter(isText) : [])];
  const rising = m0 !== null && cakeMg !== null && gPerDay !== null;
  // 水分隨時間：累積透進來的水 ÷ 凍乾餅重量（餅重當成固定，不把吸進來的水加進分母）
  const moistureAt = t => (m0 === null ? null : rising ? m0 + 1e5 * gPerDay * t / cakeMg : m0);
  need('solid.residualMoisturePct', m0 !== null);
  if (m0 !== null && !rising) {
    if (cakeMg === null) missing.push('solid.cakeMg');
    if (gPerDay === null) missing.push('容器的水蒸氣透過量');
    assumptions.push(bi(`殘餘水分當成一路不變（${sig(m0, 3)}%）：${cakeMg === null ? '沒有填凍乾餅重量' : '容器算不出透進來多少水'}，所以沒有算容器透進來的水。`,
      `The residual moisture is held constant at ${sig(m0, 3)}%: ${cakeMg === null ? 'no cake weight was entered' : 'no water ingress could be computed for the container'}, so water coming in through the container is not included.`));
  }
  if (rising) {
    assumptions.push(bi('水分＝本來的水分加上透進來的水 ÷ 凍乾餅重量。餅重當成固定（吸進來的水沒有加回分母），水分高到接近飽和時這條直線就不成立。',
      'The moisture is the starting moisture plus the water that comes in divided by the cake weight. The cake weight is held constant (the water taken up is not added back into the denominator), so this straight line breaks down as the cake approaches saturation.'));
  }

  // ── 二、玻璃轉移溫度的餘裕 ──
  const gt = isNum(s?.tgDryC) && isNum(s?.gordonTaylorK) && s.gordonTaylorK > 0;
  const tgAt = t => {
    if (gt) return gordonTaylorTgC({ tgDryC: s.tgDryC, gordonTaylorK: s.gordonTaylorK, moisturePct: moistureAt(t) });
    return s?.tgC ?? null;
  };
  if (!gt) {
    if (isNum(s?.tgC)) {
      assumptions.push(bi(`玻璃轉移溫度用你填的 ${sig(s.tgC, 4)} °C 一路不變：沒有同時填乾態的值（tgDryC）與 Gordon–Taylor 係數，水分變了之後的玻璃轉移溫度算不出來。你填的那個值是在某一個水分下量到的，水分變了它就不對。`,
        `The glass transition is held at the ${sig(s.tgC, 4)} \u00B0C entered by hand: without both the dry value (tgDryC) and the Gordon-Taylor constant, the glass transition at a different moisture content cannot be computed. The value entered was measured at one particular moisture content and no longer holds once that changes.`));
      if (!isNum(s?.tgDryC)) missing.push('solid.tgDryC');
      if (!isNum(s?.gordonTaylorK)) missing.push('solid.gordonTaylorK');
    } else missing.push('solid.tgC');
  }

  // ── 三、含量：固體段與溶液段接成一條 ──
  const table = s?.stability?.points ?? null;
  need('solid.stability.points', table !== null);
  const gasConstant = isNum(ctx.gasConstant) && ctx.gasConstant > 0 ? ctx.gasConstant : undefined;
  const daysPerMonth = isNum(ctx.daysPerMonth) && ctx.daysPerMonth > 0 ? ctx.daysPerMonth : DAYS_PER_MONTH;
  const raw = table === null || solidErrors({ stability: { points: table } }).length ? null
    : fitStability(table, { ...(gasConstant === undefined ? {} : { gasConstant }), daysPerMonth });
  // 擬合出來的速率不是正的（數值上掉到 0）就當成沒有擬合：阿瑞尼士換算規定速率要大於 0
  const fit = raw !== null && raw.kRefPerMonth > 0 ? raw : null;
  const hasEa = fit !== null && isNum(fit.eaJPerMol) && fit.eaJPerMol > 0;
  const kAt = T => (hasEa ? arrhenius(fit.kRefPerMonth, fit.eaJPerMol / 1000, fit.refTempC, T) : fit.kRefPerMonth);

  const recon = s?.reconstitution ?? null;
  const reconDay = isNum(recon?.day) ? recon.day : null;
  const inUseDays = isNum(recon?.inUseDays) && recon.inUseDays > 0 ? recon.inUseDays : null;
  const inUseTempC = isNum(recon?.inUseTempC) ? recon.inUseTempC : null;
  const lastDay = history.tDays.at(-1);
  const reconInRun = reconDay !== null && reconDay <= lastDay;
  // 夾在歷程裡面：重構日填成負的（檢查會擋，但這一支收得到還沒驗過的那一份）也不會讓時間軸往回走
  const cut = reconInRun ? Math.max(reconDay, history.tDays[0]) : lastDay;
  const axis = solidAxis(history, cut);

  // 固體段：只能用固體自己的試驗表擬合出來的速率。沒有就整條留空——不准退到 data/prior.json（那十類全部是水溶液）
  let solidY = axis.t.map(() => null), endY = null;
  if (fit !== null) {
    let kt = 0;
    solidY = axis.t.map((t, i) => { kt += kAt(axis.T[i]) * axis.span[i] / daysPerMonth; return 100 * Math.exp(-kt); });
    endY = solidY.at(-1);
    if (!hasEa) {
      assumptions.push(bi(`固體段整段用同一個速率，沒有隨溫度修正：你的固體試驗表只有 ${fit.perTemp.length} 個溫度，活化能估不出來。實際溫度比試驗的 ${sig(fit.refTempC, 4)} °C 高的那幾段會低估流失（往不安全的方向錯）。不借溶液那一邊的活化能：那是水溶液的數字。`,
        `One single rate is used across the whole solid stage, with no temperature correction: your table for the solid holds only ${fit.perTemp.length} temperature(s), so no activation energy could be estimated. Wherever the real temperature is above the ${sig(fit.refTempC, 4)} \u00B0C of the test, the loss reads low, which errs towards unsafe. The activation energy from the solution side is not borrowed: that is a figure for an aqueous solution.`));
    }
  }

  // 溶液段：重構之後那幾天，起點是固體段的終點。參數由呼叫端給（使用者的溶液數據或類別先驗）
  const sol = isObj(ctx.solution) ? ctx.solution : null;
  const solParams = sol === null ? null : { kRefPerMonth: sol.kRefPerMonth ?? null, refTempC: sol.refTempC ?? null, eaKJ: sol.eaKJ ?? null };
  const wantInUse = reconInRun && inUseDays !== null && inUseTempC !== null;
  if (reconDay !== null && !wantInUse && reconInRun) {
    if (inUseDays === null) missing.push('solid.reconstitution.inUseDays');
    if (inUseTempC === null) missing.push('solid.reconstitution.inUseTempC');
  }
  let inUseT = [], inUseY = [], inUseBlank = null;
  if (wantInUse) {
    const steps = Math.max(2, Math.min(MAX_IN_USE_STEPS, Math.ceil(inUseDays * IN_USE_STEPS_PER_DAY)));
    const h = constantHistory({ days: inUseDays, tempC: inUseTempC, n: steps });
    const out = firstOrder(solParams ?? {}, h, { grade: sol?.grade ?? '理', sources: [] });
    const y = out.endpoints.assay.y;
    inUseT = h.tDays.slice(1).map(d => cut + d);
    if (out.endpoints.assay.grade === '空' || endY === null) {
      inUseY = inUseT.map(() => null);
      // 固體段就算不出來時，缺的是固體自己的數據（已經在 missing 裡），不要再怪到溶液那一邊
      inUseBlank = endY === null ? 'solid' : solParams === null ? 'solution' : out.missing.join('、');
      if (endY !== null) {
        if (solParams === null) missing.push('重構之後的溶液動力學（ctx.solution）');
        else for (const k of out.missing) missing.push(`ctx.solution.${k}`);
      }
    } else {
      inUseY = y.slice(1).map(v => v * endY / 100);
    }
  }

  const assayT = [...axis.t, ...inUseT], assayY = [...solidY, ...inUseY];
  const assayComputed = assayY.some(isNum);
  const solidSources = fit === null ? [] : ['使用者自己填的固體安定性試驗表（不是文獻值）'];
  const inUseSources = wantInUse && inUseBlank === null ? [...(Array.isArray(sol?.sources) ? sol.sources.filter(isText) : [])] : [];

  const formWord = formName ? formName.zh : '固體';
  const formWordEn = formName ? formName.en : 'solid';
  const assayWhy = fit === null
    ? bi(`${formWord}這一段的剩餘含量沒有算：沒有這個${formWord}自己的安定性數據。data/prior.json 那十個類別全部是水溶液的水解速率，固態的降解受殘餘水分與結晶型控制、不受濃度控制，所以不拿溶液的類別先驗來算固體——那會整條算錯，而且看不出來。`,
      `No remaining content is projected for the ${formWordEn} stage: there is no stability data for this ${formWordEn} itself. All ten classes in data/prior.json are hydrolysis rates for aqueous solutions, while degradation in the solid state is governed by residual moisture and crystal form rather than by concentration, so a class-level prior for solutions is not used for a solid: it would be wrong for the whole curve and the error would not show.`)
    : bi(`${formWord}那一段照一級反應算，速率是你填的固體試驗表擬合出來的（${fit.n} 個量測點、${fit.perTemp.length} 個溫度）：參考溫度 ${sig(fit.refTempC, 4)} °C 下每月 ${sig(fit.kRefPerMonth, 3)}`
      + (hasEa ? `、活化能 ${sig(fit.eaJPerMol / 1000, 4)} kJ/mol` : '，活化能這張表估不出來')
      + `，到第 ${sig(cut, 4)} 天剩 ${sig(endY, 4)}%。`
      + (wantInUse
        ? (inUseBlank === null
          ? `第 ${sig(cut, 4)} 天重構，之後在 ${sig(inUseTempC, 3)} °C 放 ${sig(inUseDays, 3)} 天，用溶液的動力學從這個點接下去，到第 ${sig(assayT.at(-1), 4)} 天剩 ${sig(assayY.at(-1), 4)}%。`
          : `第 ${sig(cut, 4)} 天重構，但重構之後那一段算不出來（${inUseBlank === 'solution' ? '呼叫端沒有給溶液的動力學' : `少了 ${inUseBlank}`}），所以那幾天留空。`)
        : reconDay === null ? '沒有填重構，整趟都當成固體。'
          : reconInRun ? '重構那幾格沒填齊，重構之後那一段留空。'
            : `重構排在第 ${sig(reconDay, 4)} 天，比這一趟的 ${sig(lastDay, 4)} 天還晚，所以整趟都當成固體。`),
      `The ${formWordEn} stage is treated as a first-order reaction, with the rate fitted to the table you entered for the solid (${fit.n} measured points at ${fit.perTemp.length} temperature(s)): ${sig(fit.kRefPerMonth, 3)} per month at a reference temperature of ${sig(fit.refTempC, 4)} \u00B0C`
      + (hasEa ? `, activation energy ${sig(fit.eaJPerMol / 1000, 4)} kJ/mol` : ', with no activation energy estimable from that table')
      + `, leaving ${sig(endY, 4)}% at day ${sig(cut, 4)}.`
      + (wantInUse
        ? (inUseBlank === null
          ? ` It is reconstituted on day ${sig(cut, 4)} and then held at ${sig(inUseTempC, 3)} \u00B0C for ${sig(inUseDays, 3)} days, carried on from that point with the kinetics of the solution, leaving ${sig(assayY.at(-1), 4)}% at day ${sig(assayT.at(-1), 4)}.`
          : ` It is reconstituted on day ${sig(cut, 4)}, but the stage after reconstitution cannot be computed (${inUseBlank === 'solution' ? 'the caller gave no kinetics for the solution' : `${inUseBlank} missing`}), so those days are left empty.`)
        : reconDay === null ? ' No reconstitution was entered, so the whole run is taken as a solid.'
          : reconInRun ? ' The reconstitution fields are incomplete, so the stage after reconstitution is left empty.'
            : ` Reconstitution is set for day ${sig(reconDay, 4)}, later than the ${sig(lastDay, 4)} days of this run, so the whole run is taken as a solid.`));

  const moistureComputed = m0 !== null;
  // 餘裕＝那一刻的玻璃轉移溫度減掉那一格的儲存溫度（T[i] 照 kinetics.js 的時間軸約定取）
  const tgMargin = axis.t.map((t, i) => { const tg = tgAt(t); return tg === null ? null : tg - axis.T[i]; });
  const tgComputed = tgMargin.some(isNum);

  const endpoints = {
    assay: {
      t: assayT, y: assayY,
      // 兩段都畫得出來時，等級取比較弱的那一段：溶液段來自類別先驗（'理'）就整條標成推算的
      grade: assayComputed ? (wantInUse && inUseBlank === null && (sol?.grade ?? '理') === '理' ? '理' : '算') : '空',
      ...(assayComputed ? {} : { gapKind: 'notFound' }),
      limit: assayComputed && isNum(ctx.limitPct) ? ctx.limitPct : null,
      limitSource: assayComputed && isNum(ctx.limitPct) ? (isText(ctx.limitSource) ? ctx.limitSource : '使用者自己填的規格下限') : null,
      why: assayWhy, sources: [...solidSources, ...inUseSources],
    },
    moisturePct: {
      t: [...axis.t], y: axis.t.map(t => moistureAt(t)),
      grade: moistureComputed ? (rising ? '理' : '算') : '空',
      ...(moistureComputed ? {} : { gapKind: 'notFound' }),
      limit: moistureComputed && isNum(ctx.moistureLimitPct) ? ctx.moistureLimitPct : null,
      limitSource: moistureComputed && isNum(ctx.moistureLimitPct) ? (isText(ctx.moistureLimitSource) ? ctx.moistureLimitSource : '使用者自己填的規格上限') : null,
      why: moistureComputed
        ? (rising
          ? bi(`本來 ${sig(m0, 3)}%，加上容器每天透進來的 ${sig(gPerDay, 3)} 克水除以 ${sig(cakeMg, 4)} 毫克的餅重，到第 ${sig(axis.t.at(-1), 4)} 天是 ${sig(moistureAt(axis.t.at(-1)), 3)}%。`
            + (isObj(ctx.moistureWhy) && isText(ctx.moistureWhy.zh) ? ctx.moistureWhy.zh : ''),
            `Starting from ${sig(m0, 3)}%, plus the ${sig(gPerDay, 3)} g of water that comes in through the container each day divided by a cake weight of ${sig(cakeMg, 4)} mg, reaching ${sig(moistureAt(axis.t.at(-1)), 3)}% at day ${sig(axis.t.at(-1), 4)}.`
            + (isObj(ctx.moistureWhy) && isText(ctx.moistureWhy.en) ? ` ${ctx.moistureWhy.en}` : ''))
          : bi(`你填的 ${sig(m0, 3)}%，一路不變：${cakeMg === null ? '沒有填凍乾餅重量' : '容器算不出透進來多少水'}，所以沒有算容器透進來的水。`,
            `The ${sig(m0, 3)}% you entered, held constant: ${cakeMg === null ? 'no cake weight was entered' : 'no water ingress could be computed for the container'}, so water coming in through the container is not included.`))
        : bi('沒有填殘餘水分，這一格算不出來。水分是凍乾餅最關鍵的一個數字：卡爾費休滴定量得到，填進來這一整塊才算得動。',
          'No residual moisture was entered, so this field cannot be computed. Moisture is the single most important figure for a lyophilised cake; it comes from Karl Fischer titration, and entering it is what makes this whole block computable.'),
      sources: rising ? [...moistureSources] : [],
    },
    tgMarginK: {
      t: [...axis.t], y: tgMargin,
      grade: tgComputed ? (gt ? '理' : '算') : '空',
      ...(tgComputed ? {} : { gapKind: 'notFound' }),
      limit: tgComputed ? TG_MARGIN_K.value : null,
      limitSource: tgComputed
        ? `經驗法則，不是法規：要低於玻璃轉移溫度至少 ${TG_MARGIN_K.value} K 分子運動才算可以忽略（${SOLID_SOURCES.tgMargin.text}）`
        : null,
      why: tgComputed
        ? (gt
          ? bi(`玻璃轉移溫度照 Gordon–Taylor 算（乾態 ${sig(s.tgDryC, 4)} °C、係數 ${sig(s.gordonTaylorK, 3)}、水的玻璃轉移溫度 ${WATER_TG_K.value} K），`
            + `水分 ${sig(moistureAt(axis.t[0]), 3)}% 時是 ${sig(tgAt(axis.t[0]), 4)} °C；到第 ${sig(axis.t.at(-1), 4)} 天餘裕 ${sig(tgMargin.at(-1), 3)} K。`
            + `低於 ${TG_MARGIN_K.value} K 就進入文獻說「還有明顯分子運動」的範圍——那是經驗法則，不是法規。`,
            `The glass transition is computed with the Gordon-Taylor equation (a dry value of ${sig(s.tgDryC, 4)} \u00B0C, a constant of ${sig(s.gordonTaylorK, 3)} and a glass transition of ${WATER_TG_K.value} K for water), `
            + `giving ${sig(tgAt(axis.t[0]), 4)} \u00B0C at ${sig(moistureAt(axis.t[0]), 3)}% moisture, and a margin of ${sig(tgMargin.at(-1), 3)} K at day ${sig(axis.t.at(-1), 4)}. `
            + `Below ${TG_MARGIN_K.value} K the material is in the range where the literature expects significant molecular mobility, which is a rule of thumb rather than a regulatory limit.`)
          : bi(`玻璃轉移溫度用你填的 ${sig(s.tgC, 4)} °C（在某一個水分下量到的），減掉每一格的儲存溫度；到第 ${sig(axis.t.at(-1), 4)} 天餘裕 ${sig(tgMargin.at(-1), 3)} K。`
            + `低於 ${TG_MARGIN_K.value} K 就進入文獻說「還有明顯分子運動」的範圍——那是經驗法則，不是法規。`,
            `The glass transition is taken as the ${sig(s.tgC, 4)} \u00B0C you entered, measured at one particular moisture content, less the storage temperature of each interval, giving a margin of ${sig(tgMargin.at(-1), 3)} K at day ${sig(axis.t.at(-1), 4)}. `
            + `Below ${TG_MARGIN_K.value} K the material is in the range where the literature expects significant molecular mobility, which is a rule of thumb rather than a regulatory limit.`))
        : bi('沒有填玻璃轉移溫度，也沒有填乾態的值與 Gordon–Taylor 係數，這一格算不出來。',
          'Neither a glass transition temperature nor a dry value with a Gordon-Taylor constant was entered, so this field cannot be computed.'),
      sources: tgComputed ? (gt ? [SOLID_SOURCES.gordonTaylor.text, ...WATER_TG_K.sources, ...TG_MARGIN_K.sources] : [...TG_MARGIN_K.sources]) : [],
    },
  };

  return result(KIND, endpoints, { assumptions, missing: [...new Set(missing)] });
}

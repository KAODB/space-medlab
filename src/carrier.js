// 奈米載體（脂質體、脂質奈米粒）：載體漏不漏跟藥本身穩不穩拆成不同的列，再加粒徑漂移。
// 一瓶脂質體壞掉有四種壞法，彼此獨立，用一個數字代表整瓶會把人騙了：
//   assay          藥自己的化學安定性（水解、氧化）——不是本模型算的，由呼叫端把藥自己那一類的先驗參數傳進 ctx.payloadParams
//   lysoLipid      磷脂的酯鍵水解成溶血磷脂，膜開始漏（一級）
//   encapsulation  包封的藥漏出來，相對第 0 天還剩幾成（一級）
//   particleNm     粒徑漂移（線性）
// 四條各自可以是 null：缺哪一條就只有那一條回「空」，其他照算。藥還在、載體已經不是同一個劑型了，這種情形畫面要看得出來。
//
// 純計算：只 import ./kinetics.js，不連網、不讀檔、不碰畫面。參數由呼叫端從 data/kin-carrier.json 傳進來。
// 數字的來處與每一條的但書寫在 data/kin-carrier.json 的 params[x].note 與 gaps，算式與顯示規則寫在 docs/模型-載體.md。

import { result, firstOrder, arrhenius, DAYS_PER_MONTH } from './kinetics.js';

export const KIND = 'carrier';

export const SPEC = {
  kind: KIND,
  params: [
    { name: 'lipidHydrolysisPerMonth', unit: '每月（一級速率常數 k）', positive: true }, // 磷脂水解
    { name: 'leakPerMonth', unit: '每月（一級速率常數 k）', positive: true },            // 包封的藥漏出來
    { name: 'eaLeakKJ', unit: 'kJ/mol', positive: true },                               // 滲漏的活化能（查不到，留 null）
    { name: 'sizeDriftNmPerMonth', unit: '奈米／月', positive: true },                   // 粒徑漂移
    { name: 'r0Nm', unit: '奈米', positive: true },                                      // 第 0 天的粒徑
  ],
};

/** 離參考溫度幾度以內還算「在量測溫度附近」。同 A1，出處是 src/extrap.js 的 EXTRAP_RULES.storageConditions */
export const TEMP_BAND_C = 2;

// 結凍那一句的出處。只讀到摘要：原文寫 the freezing and the dehydration destabilize the vesicle organization
// with the concomitant drug leakage，所以這裡只說「結凍會破壞囊泡結構、包的藥跟著漏」，不替它加「融合」這個字。
const FREEZE_SOURCE = {
  zh: 'Pharmaceutics 2018;10(3):139，doi 10.3390/pharmaceutics10030139（PMID 30154315，PMC6161153，摘要）',
  en: 'Pharmaceutics 2018;10(3):139, doi 10.3390/pharmaceutics10030139 (PMID 30154315, PMC6161153, abstract only)',
};

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`carrier：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => String(Number(x.toPrecision(n)));
// result() 自己照登記表與曲線填的六格，從別處拿來的終點要先拔掉，不然 result() 會擋下來
const PICK = ['t', 'y', 'grade', 'gapKind', 'why', 'sources', 'limit', 'limitSource'];
const strip = e => Object.fromEntries(PICK.filter(k => k in e && !(k === 'gapKind' && e.gapKind == null)).map(k => [k, e[k]]));

/**
 * ∫k dt（單位：月），照 kinetics.js 檔頭的時間軸約定：第 i 格（t[i] 到 t[i+1]）用結束在 t[i+1] 那一格的溫度。
 * 回傳每個歷程點上的累積值（第 0 點是 0），長度跟 history.tDays 一樣。跟 firstOrder 用同一個累加法，
 * 所以同一組 k 在兩邊會得到一模一樣的數字（deliveredPct 要把兩條相乘，差一點點就對不起來）。
 *
 * eaKJ 是 null 時不換算溫度，整趟都用 refTempC 量到的 kRef。會走到這裡的只有「還在 ±TEMP_BAND_C 容許帶內」的歷程
 * （出了帶又沒有活化能的，呼叫端已經讓那一條回空白了），所以這等於「在量測溫度附近就當速率一樣」，
 * 跟 A1 在帶內用解析解是同一條規矩。why 會把這件事寫出來，不讓它看起來像換算過。
 */
function integralK(history, kRef, eaKJ, refTempC) {
  const { tDays, tempC } = history, out = [0];
  let kt = 0;
  for (let i = 0; i + 1 < tDays.length; i++) {
    const T = tempC[i + 1], k = T === refTempC || !isNum(eaKJ) ? kRef : arrhenius(kRef, eaKJ, refTempC, T);
    kt += k * (tDays[i + 1] - tDays[i]) / DAYS_PER_MONTH;
    out.push(kt);
  }
  return out;
}

/** 這一趟有沒有走出參考溫度的 ±TEMP_BAND_C；refTempC 是 null 就算走出去了 */
function outOfBand(history, refTempC) {
  if (!isNum(refTempC)) return { out: true, lo: Math.min(...history.tempC), hi: Math.max(...history.tempC) };
  const lo = Math.min(...history.tempC), hi = Math.max(...history.tempC);
  return { out: lo < refTempC - TEMP_BAND_C || hi > refTempC + TEMP_BAND_C, lo, hi };
}

/**
 * 四條終點各算各的。
 * params  從 data/kin-carrier.json 來（paramsFor(kin,'nano-carrier').values），任何一格可以是 null。
 * ctx     project() 會補上 { prior, kin, meta, refTempC }；呼叫端另外可以給：
 *           payloadParams  { kRefPerMonth, refTempC, eaKJ }：包的是哪一類藥，交給 kinetics.firstOrder 算 assay 那一條
 *           payloadGrade   assay 那一條的等級（預設「理」；使用者自己填了兩點安定性就傳「算」）
 *           payloadSources assay 那一條要掛的出處文字
 *           payloadName    包的那個藥叫什麼（{zh,en}，只進說明文字）
 *           r0Nm           使用者自己那一瓶第 0 天的粒徑（奈米）；有給就蓋過資料檔的文獻值
 */
export function run(params, history, ctx = {}) {
  need(isObj(params), `run：params 要是物件（參數名對到數字或 null），收到 ${JSON.stringify(params)}`);
  need(isObj(history) && Array.isArray(history.tDays) && Array.isArray(history.tempC) && Array.isArray(history.minC),
    'run：history 要是 kinetics.js 的 historyOf() 或 constantHistory() 的回傳值');
  need(isObj(ctx), `run：ctx 要是物件，收到 ${JSON.stringify(ctx)}`);

  const t = [...history.tDays], nulls = t.map(() => null);
  const refTempC = isNum(ctx.refTempC) ? ctx.refTempC : null;
  const band = outOfBand(history, refTempC);
  const missing = new Set(), assumptions = [];
  const srcOf = name => (ctx.kin?.classes?.[ctx.prior?.classId ?? 'nano-carrier']?.params?.[name]?.sourceIds ?? [])
    .map(id => ctx.kin?.sources?.[id]?.text).filter(s => typeof s === 'string' && s.trim() !== '');
  const blank = (why, gapKind = 'notFound') => ({ t, y: nulls, grade: '空', gapKind, limit: null, limitSource: null, sources: [], why });
  const noRefTemp = (zh, en) => blank(bi(
    `${zh}算不出來：這一份資料檔沒有寫參考溫度，沒有參考溫度就不知道那個速率是幾度量的。`,
    `${en} cannot be computed: this data file carries no reference temperature, and without one there is no way to tell what temperature the rate was measured at.`));
  const span = `${sig(band.lo, 4)} 到 ${sig(band.hi, 4)} °C`, spanEn = `${sig(band.lo, 4)} to ${sig(band.hi, 4)} °C`;
  // 溫度那一段怎麼講：換算過、在容許帶內沒換算、整趟都在參考溫度，三種說法
  const tempNote = (eaKJ, what = '', whatEn = '') => {
    const moved = band.lo !== refTempC || band.hi !== refTempC;
    if (!moved) return ['', ''];
    if (isNum(eaKJ)) return [`，${what} ${sig(eaKJ, 4)} kJ/mol，這一趟走過 ${span}，不在 ${refTempC} °C 的那幾格是外推、不是量到的`,
      `, with ${whatEn} of ${sig(eaKJ, 4)} kJ/mol; the run spans ${spanEn}, and every interval away from ${refTempC} °C is an extrapolation rather than a measurement`];
    return [`，這一趟走過 ${span}，都在 ${refTempC} °C 的 ±${TEMP_BAND_C} °C 容許帶內；沒有活化能可以換算，所以整趟當成跟 ${refTempC} °C 量到的速率一樣，沒有換算過溫度`,
      `; the run spans ${spanEn}, all within ${TEMP_BAND_C} °C of ${refTempC} °C, and with no activation energy to convert with the rate measured at ${refTempC} °C is used throughout rather than being adjusted for temperature`];
  };

  // ── 1. 藥本身 ──
  const endpoints = {};
  const pp = isObj(ctx.payloadParams) ? ctx.payloadParams : null;
  const payloadZh = ctx.payloadName?.zh ? `包的${ctx.payloadName.zh}` : '包在裡面的藥';
  const payloadEn = ctx.payloadName?.en ? `the encapsulated ${ctx.payloadName.en}` : 'the encapsulated drug';
  if (pp === null) {
    missing.add('payloadParams');
    endpoints.assay = blank(bi(
      '沒有指定包的是哪一類藥，所以藥本身的剩餘含量沒有算。載體的三條（溶血磷脂、包封率、粒徑）跟這一條無關，照樣有數字。',
      'The class of the encapsulated drug was not specified, so the remaining content of the drug itself was not projected. The three carrier rows (lysophospholipid, encapsulation and particle size) do not depend on it and are unaffected.'));
  } else {
    const fo = firstOrder(pp, history, { grade: ctx.payloadGrade ?? '理', sources: ctx.payloadSources ?? [] });
    fo.missing.forEach(k => missing.add(`payloadParams.${k}`));
    const e = strip(fo.endpoints.assay);
    endpoints.assay = { ...e, why: bi(
      `${payloadZh}自己的化學安定性，跟載體分開算：${e.why.zh}`,
      `The chemical stability of ${payloadEn} itself, projected separately from the carrier: ${e.why.en}`) };
  }

  // ── 2. 溶血磷脂（磷脂水解，一級） ──
  const kHyd = isNum(params.lipidHydrolysisPerMonth) ? params.lipidHydrolysisPerMonth : null;
  const eaHyd = isNum(ctx.prior?.eaKJ?.mid) ? ctx.prior.eaKJ.mid : null;
  if (kHyd === null) {
    missing.add('lipidHydrolysisPerMonth');
    endpoints.lysoLipid = blank(bi(
      '沒查到磷脂在儲存溫度下每月水解多少，所以溶血磷脂這一條沒有數字。',
      'No rate was found for how much phospholipid hydrolyses per month at a storage temperature, so the lysophospholipid row has no value.'));
  } else if (refTempC === null) {
    missing.add('refTempC');
    endpoints.lysoLipid = noRefTemp('溶血磷脂', 'The lysophospholipid row');
  } else if (band.out && eaHyd === null) {
    missing.add('eaKJ');
    endpoints.lysoLipid = blank(bi(
      `這一趟走過 ${span}，離速率的量測溫度 ${refTempC} °C 超過 ${TEMP_BAND_C} °C，而這一類沒有磷脂水解的活化能可以換算，所以溶血磷脂這一條回空白，不硬換。`,
      `This run spans ${spanEn}, more than ${TEMP_BAND_C} °C away from the ${refTempC} °C at which the rate was measured, and this class has no activation energy for phospholipid hydrolysis to convert with, so the lysophospholipid row is left blank rather than forced.`));
  } else {
    const y = integralK(history, kHyd, eaHyd, refTempC).map(kt => 100 * (1 - Math.exp(-kt)));
    endpoints.lysoLipid = { t, y, grade: '理', limit: null, limitSource: null, sources: srcOf('lipidHydrolysisPerMonth'),
      why: bi(
        `磷脂的酯鍵水解當一級反應算：${refTempC} °C 每月 k＝${sig(kHyd, 3)}`
        + tempNote(eaHyd, '活化能', 'an activation energy')[0]
        + `，${sig(t.at(-1), 4)} 天有 ${sig(y.at(-1), 3)}% 的磷脂水解成溶血磷脂。這個速率是人工紅血球那一批在 pH 6.5 量的——磷脂水解最穩的谷底——所以它是下界，別的 pH 只會更快。`,
        `Ester hydrolysis of the phospholipid, taken as first order: k = ${sig(kHyd, 3)} per month at ${refTempC} °C`
        + tempNote(eaHyd, '活化能', 'an activation energy')[1]
        + `, leaving ${sig(y.at(-1), 3)}% of the phospholipid hydrolysed to lysophospholipid after ${sig(t.at(-1), 4)} days. The rate was measured on the haemoglobin-vesicle batch at pH 6.5, the floor of the hydrolysis rate, so it is a lower bound and any other pH is faster.`) };
    assumptions.push(bi(
      '溶血磷脂的百分比當成「水解掉的磷脂」，也就是一個酯鍵斷掉算一分子溶血磷脂：原文量的是完整脂質剩幾成，主要降解產物就是溶血磷脂醯膽鹼與棕櫚酸。',
      'The lysophospholipid percentage is taken to equal the phospholipid that has hydrolysed, i.e. one broken ester bond counts as one lysophospholipid molecule: the paper measures the percent of intact lipid remaining and reports lysophosphatidylcholine and palmitic acid as the main degradation products.'));
    assumptions.push(bi(
      '同一個 4 °C、兩個時間點算出來的水解速率差到三倍，原文自己說游離脂肪酸會把 pH 拉低、反過來加速水解，所以這不是乾淨的一級反應；這裡取兩者的幾何平均，數字只當量級看。',
      'The two time points at the same 4 °C give hydrolysis rates that differ by a factor of three, and the paper itself notes that free fatty acid lowers the pH and thereby accelerates the hydrolysis, so this is not a clean first-order process; the geometric mean of the two is used here and the figure should be read as an order of magnitude.'));
  }

  // ── 3. 包封率（一級滲漏） ──
  const kLeak = isNum(params.leakPerMonth) ? params.leakPerMonth : null;
  const eaLeak = isNum(params.eaLeakKJ) ? params.eaLeakKJ : null;
  if (kLeak === null) {
    missing.add('leakPerMonth');
    endpoints.encapsulation = blank(bi(
      '沒查到包封的藥在儲存溫度下每月漏多少，所以包封率這一條沒有數字。',
      'No rate was found for how much encapsulated drug leaks per month at a storage temperature, so the encapsulation row has no value.'));
  } else if (refTempC === null) {
    missing.add('refTempC');
    endpoints.encapsulation = noRefTemp('包封率', 'The encapsulation row');
  } else if (band.out && eaLeak === null) {
    missing.add('eaLeakKJ');
    endpoints.encapsulation = blank(bi(
      `這一趟走過 ${span}，離滲漏速率的量測溫度 ${refTempC} °C 超過 ${TEMP_BAND_C} °C，而滲漏的活化能沒查到：唯一能兩點推算的是 6.5 與 10.0 kJ/mol，低到不像熱活化過程（磷脂水解是 53–64），拿去換算會讓高溫的預測整個偏掉。所以包封率這一條回空白，也不借磷脂水解的活化能來頂替。`,
      `This run spans ${spanEn}, more than ${TEMP_BAND_C} °C away from the ${refTempC} °C at which the leakage rate was measured, and no activation energy for leakage was found: the only two-point estimate available is 6.5 and 10.0 kJ/mol, too low to represent a thermally activated process (phospholipid hydrolysis is 53-64), and converting with it would skew every warm-temperature projection. The encapsulation row is therefore left blank, and the activation energy for phospholipid hydrolysis is not borrowed in its place.`));
  } else {
    const y = integralK(history, kLeak, eaLeak, refTempC).map(kt => 100 * Math.exp(-kt));
    endpoints.encapsulation = { t, y, grade: '理', limit: null, limitSource: null, sources: srcOf('leakPerMonth'),
      why: bi(
        `包封的藥漏出來當一級反應算，相對第 0 天的包封率：${refTempC} °C 每月 k＝${sig(kLeak, 3)}`
        + tempNote(eaLeak, '滲漏活化能', 'a leakage activation energy')[0]
        + `，${sig(t.at(-1), 4)} 天還有 ${sig(y.at(-1), 4)}% 的藥留在載體裡。這個速率來自插在雙層膜裡的親脂小分子（不飽和大豆卵磷脂、沒有聚乙二醇脂質）；上市的脂質體藥是飽和鏈＋膽固醇＋聚乙二醇脂質、藥載在內水相，「從膜裡跑掉」跟「從內水相穿出去」不是同一個機制，套到上市產品會高估很多，能安全類推的只有相對順序。`,
        `Leakage of the encapsulated drug, taken as first order and expressed relative to the day-0 encapsulation: k = ${sig(kLeak, 3)} per month at ${refTempC} °C`
        + tempNote(eaLeak, '滲漏活化能', 'a leakage activation energy')[1]
        + `, leaving ${sig(y.at(-1), 4)}% of the drug still inside the carrier after ${sig(t.at(-1), 4)} days. The rate comes from lipophilic small molecules embedded in the bilayer of unsaturated soybean lecithin with no PEG-lipid; marketed liposomal drugs use saturated chains with cholesterol and a PEG-lipid and carry the drug in the inner aqueous phase, and escaping from the bilayer is not the same mechanism as crossing out of the inner aqueous phase, so applied to a marketed product this overestimates the loss by a wide margin and only the relative ordering transfers safely.`) };
    assumptions.push(bi(
      '包封率這一條是「相對第 0 天還剩幾成」，第 0 天定為 100%：第 0 天絕對的包封率是每個配方自己的數字，文獻那幾筆（64.6%、90.0%、95.7%）彼此差很多，不能當成這一瓶的起點。',
      'The encapsulation row is the share remaining relative to day 0, with day 0 set to 100%: the absolute day-0 encapsulation is a property of each formulation, and the literature values (64.6%, 90.0%, 95.7%) differ too much from one another to stand in as the starting point for this product.'));
  }

  // ── 4. 粒徑（線性漂移） ──
  const drift = isNum(params.sizeDriftNmPerMonth) ? params.sizeDriftNmPerMonth : null;
  const ownR0 = isNum(ctx.r0Nm) ? ctx.r0Nm : null;
  const r0 = ownR0 ?? (isNum(params.r0Nm) ? params.r0Nm : null);
  if (drift === null || r0 === null) {
    if (drift === null) missing.add('sizeDriftNmPerMonth');
    if (r0 === null) missing.add('r0Nm');
    endpoints.particleNm = blank(bi(
      drift === null && r0 === null ? '沒查到粒徑漂移的速率，也沒有第 0 天的粒徑，所以粒徑這一條沒有數字。'
        : drift === null ? '沒查到粒徑在儲存溫度下每月漂移多少，所以粒徑這一條沒有數字。'
          : '沒有第 0 天的粒徑可以當起點（呼叫端沒給 ctx.r0Nm，資料檔也沒有），所以粒徑這一條沒有數字。',
      drift === null && r0 === null ? 'Neither a drift rate for the particle size nor a day-0 size was found, so the particle-size row has no value.'
        : drift === null ? 'No rate was found for how much the particle size drifts per month at a storage temperature, so the particle-size row has no value.'
          : 'There is no day-0 particle size to start from (the caller passed no ctx.r0Nm and the data file has none), so the particle-size row has no value.'));
  } else if (refTempC === null) {
    missing.add('refTempC');
    endpoints.particleNm = noRefTemp('粒徑', 'The particle-size row');
  } else if (band.out) {
    endpoints.particleNm = blank(bi(
      `這一趟走過 ${span}，離粒徑漂移的量測溫度 ${refTempC} °C 超過 ${TEMP_BAND_C} °C。粒徑漂移沒有任何活化能可以換算（有做 25 °C 的幾篇都只把它畫在圖裡、沒有寫成數字），所以這一條回空白。`,
      `This run spans ${spanEn}, more than ${TEMP_BAND_C} °C away from the ${refTempC} °C at which the size drift was measured. There is no activation energy at all for size drift to convert with (the papers that measured 25 °C show it only in figures, never as a number), so this row is left blank.`));
  } else {
    const y = t.map(d => r0 + drift * d / DAYS_PER_MONTH);
    endpoints.particleNm = { t, y, grade: '理', limit: null, limitSource: null, sources: srcOf('sizeDriftNmPerMonth'),
      why: bi(
        `粒徑當線性漂移算：第 0 天 ${sig(r0, 4)} 奈米（${ownR0 === null ? '文獻那兩種脂質體第 0 天粒徑的幾何平均，不是這一瓶量到的' : '呼叫端給的、這一瓶自己量到的'}），${refTempC} °C 每月長 ${sig(drift, 3)} 奈米，${sig(t.at(-1), 4)} 天長到 ${sig(y.at(-1), 4)} 奈米`
        + `${tempNote(null)[0] || '，整趟都在參考溫度'}。`,
        `Particle size taken as a linear drift: ${sig(r0, 4)} nm at day 0 (${ownR0 === null ? 'the geometric mean of the day-0 sizes of the two liposomes in the literature, not a measurement of this product' : 'supplied by the caller as a measurement of this product'}), growing ${sig(drift, 3)} nm per month at ${refTempC} °C, reaching ${sig(y.at(-1), 4)} nm after ${sig(t.at(-1), 4)} days`
        + `${tempNote(null)[1] || ', with the whole run at the reference temperature'}.`) };
    assumptions.push(bi(
      '粒徑當線性漂移：兩筆來源都只量了第 0 天與第 30 天兩個點，兩點之間長什麼樣子沒有人量過，所以不假設它會加速或收斂。',
      'The particle size is treated as drifting linearly: both sources measured only day 0 and day 30, and nobody has measured the shape in between, so no acceleration or levelling off is assumed.'));
  }

  // ── 結凍 ──
  if (history.minC.some(v => v < 0)) {
    assumptions.push(bi(
      `這一趟有降到 0 °C 以下（最低 ${sig(Math.min(...history.minC), 4)} °C）。沒有凍保護劑的脂質體，結凍與脫水會破壞囊泡結構、包的藥跟著漏出來（${FREEZE_SOURCE.zh}），上面四條都沒有把這件事算進去：結凍過的那一瓶會比這裡畫的更壞。`,
      `This run drops below 0 °C (to ${sig(Math.min(...history.minC), 4)} °C). In a liposome without a cryoprotectant, freezing and dehydration destabilise the vesicle organisation and the encapsulated drug leaks with it (${FREEZE_SOURCE.en}); none of the four rows above accounts for that, so a batch that has been frozen is worse than what is drawn here.`));
  }

  const out = result(KIND, endpoints, { assumptions, missing: [...missing] });

  // ── 還在載體裡的藥 ──
  // 標準回傳之外多掛一格 extra：剩餘含量乘包封率，也就是「到了手上還真的在載體裡的那一份」。
  // 不是登記表上的終點（ENDPOINTS 沒有它），所以不放進 endpoints；標準回傳的每一格都沒有動。
  const a = out.endpoints.assay.y, e = out.endpoints.encapsulation.y;
  const dy = t.map((_, i) => (isNum(a[i]) && isNum(e[i]) ? a[i] * e[i] / 100 : null));
  const extra = {
    deliveredPct: dy.some(isNum) ? {
      id: 'deliveredPct', name: bi('還在載體裡的藥', 'Drug still inside the carrier'), unit: '%', direction: 'down',
      t, y: dy, final: dy.at(-1) ?? null,
      why: bi('剩餘含量乘上包封率：藥沒有降解、而且還沒漏出來的那一份。兩條都有數字才算得出來。',
        'The remaining content multiplied by the encapsulation: the share of the drug that has neither degraded nor leaked out. It can only be computed when both rows carry numbers.'),
    } : null,
  };
  return freeze({ ...out, extra });
}

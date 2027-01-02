// 降解產物：把這一趟算出來的藥物流失，換成「單一降解產物」與「降解產物總量」兩個終點，並掛上 ICH Q3B(R2) 的三道門檻。
// 純計算：不 import 畫面、不連網、不讀檔，資料由呼叫端傳進來；回傳的物件一律凍結。
//
// 門檻一律照法規原文，不是這裡訂的。附件一的三張表逐格抄在 Q3B_RULES 裡，每格帶原文片語：
//   ICH Q3B(R2)《Impurities in New Drug Products》ICH Harmonised Tripartite Guideline，Step 4，2003-02-05
//   （附件二於 2006-06-06 修訂；本模組用到的是附件一與 §1.3，那兩處自 R1 的 Step 4 版起沒有改）
// 原文是 PDF，沒有 PMID／DOI，所以 readLevel 標 document，出處寫文件編號、年份與網址。
// 報告門檻第一列在 PDF 裡的「≤」是 Symbol 字型的 0xA3，純文字抽出來會掉成空白；逐字核對時要看原始字碼，不要照抽出來的「1 g」讀。
//
// 四條規矩，違反哪一條就不要出貨：
//   1. 降解產物的量不等於「100 減掉剩餘含量」。一個酯水解會長出兩個產物、氧化可能長出好幾個、聚集長出來的是高分子量
//      物種根本不是小分子降解物。少掉多少藥是「藥的消耗量」，要換成某個降解產物量出來的重量百分比，得有那個產物對
//      原料藥的分子量比例（mwRatio）。查不到就不要拿 1 去頂替再當成量到的數字——本模組的做法是：照實說這個數字算的是
//      藥的消耗量，並且把沒拿到的比例列進 missing 與 assumptions，讓看的人知道還差一步換算。
//   2. 適用範圍照 §1.3 原文。生物／生技製劑、胜肽、寡核苷酸那幾類 Q3B 根本不管，那兩列回 '—'，不是回 0、也不是回「空」。
//   3. 沒有每日最大劑量就查不到門檻。那時候估計值照給、limit 留 null，不要拿一個「常見劑量」湊出門檻。
//   4. 輻射那一條通道沒算就不要當成 0。assay.js 的 remaining 也是這樣：兩條通道少一條就不相加（src/assay.js 第 240 行）。

import { result, dayAtLimit } from './kinetics.js';

const PRODUCT_KINDS = [
  // 前七個跟 src/extrap.js 的 EXTRAP_RULES.kinds 同一份（test/impurity.test.mjs 有對）
  'protein', 'peptide', 'suspension', 'emulsion', 'liposome', 'smallMolecule', 'unknown',
  // Q3B §1.3 另外點名、extrap 沒有的那幾類
  'oligonucleotide', 'radiopharmaceutical', 'fermentation', 'semiSynthetic', 'herbal', 'animalOrPlantCrude',
];
// §1.3 逐字點名不管的產品類型
const OUT_OF_SCOPE = ['protein', 'peptide', 'oligonucleotide', 'radiopharmaceutical', 'fermentation', 'semiSynthetic', 'herbal', 'animalOrPlantCrude'];
// 劑型：Q3B 管的是「化學合成原料藥做成的製劑」，沒有因為是懸液／乳劑／微脂體就排除，但那幾種的失效主要在物理相態，含量分析看不到
const DOSAGE_FORM = ['suspension', 'emulsion', 'liposome'];
const MAX_PCT = 100; // 降解產物不會超過原料藥的 100%

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`impurity：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = x => isText(x?.zh) && isText(x?.en);
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => String(Number(x.toPrecision(n)));

export const KIND = 'impurity';

// ── 出處 ──

const Q3B_SOURCE = {
  text: 'ICH Q3B(R2)，Impurities in New Drug Products，ICH Harmonised Tripartite Guideline，Step 4，2003-02-05（附件二 2006-06-06 修訂）',
  url: 'https://database.ich.org/sites/default/files/Q3B%28R2%29%20Guideline.pdf',
  readLevel: 'document',
};
const citeText = `${Q3B_SOURCE.text}（${Q3B_SOURCE.url}）`;

// ── 附件一：三張門檻表 ──
// loOpen＝true 代表「劑量 > loMg」，false 代表「劑量 ≥ loMg」；hiMg＝null 代表沒有上界；
// hiOpen＝true 代表「劑量 < hiMg」，false 代表「劑量 ≤ hiMg」。
// tdiUg＝每日總攝取量那一支，一律存成微克的整數（原文寫 2 mg、3 mg 的那兩格也換成 2000、3000）：
// 存成毫克的話 100 × 0.05 ÷ 5 會算出 1.0000000000000002，把「兩支一樣高」誤判成「百分比那一支比較低」。
const band = (loMg, loOpen, hiMg, hiOpen, pct, tdiUg, dose, quote) => ({ loMg, loOpen, hiMg, hiOpen, pct, tdiUg, dose, quote });

const REPORTING = [
  band(0, true, 1000, false, 0.1, null, '\u2264 1 g', '0.1%'),
  band(1000, true, null, false, 0.05, null, '> 1 g', '0.05%'),
];
const IDENTIFICATION = [
  band(0, true, 1, true, 1.0, 5, '< 1 mg', '1.0% or 5 \u00b5g TDI, whichever is lower'),
  band(1, false, 10, false, 0.5, 20, '1 mg - 10 mg', '0.5% or 20 \u00b5g TDI, whichever is lower'),
  band(10, true, 2000, false, 0.2, 2000, '>10 mg - 2 g', '0.2% or 2 mg TDI, whichever is lower'),
  band(2000, true, null, false, 0.10, null, '> 2 g', '0.10%'),
];
const QUALIFICATION = [
  band(0, true, 10, true, 1.0, 50, '< 10 mg', '1.0% or 50 \u00b5g TDI, whichever is lower'),
  band(10, false, 100, false, 0.5, 200, '10 mg - 100 mg', '0.5% or 200 \u00b5g TDI, whichever is lower'),
  band(100, true, 2000, false, 0.2, 3000, '>100 mg - 2 g', '0.2% or 3 mg TDI, whichever is lower'),
  band(2000, true, null, false, 0.15, null, '> 2 g', '0.15%'),
];

const TABLE = { reporting: REPORTING, identification: IDENTIFICATION, qualification: QUALIFICATION };
export const THRESHOLD_KINDS = freeze(['reporting', 'identification', 'qualification']);

export const Q3B_RULES = freeze({
  what: bi('ICH Q3B(R2) 附件一的三張降解產物門檻表，逐格抄進來，每格帶劑量區間與原文片語。數字不是本模組訂的。',
    'The three degradation-product threshold tables of ICH Q3B(R2) Attachment 1, transcribed cell by cell, each with its dose band and the wording it comes from. None of the numbers originates here.'),
  source: { ...Q3B_SOURCE },
  productKinds: [...PRODUCT_KINDS],
  tables: {
    reporting: { clause: 'ICH Q3B(R2) 附件一，Reporting Thresholds', name: bi('報告門檻', 'Reporting threshold'),
      definition: { clause: 'ICH Q3B(R2) §7', quote: 'Reporting Threshold: A limit above (>) which a degradation product should be reported' },
      bands: REPORTING.map(b => ({ ...b })) },
    identification: { clause: 'ICH Q3B(R2) 附件一，Identification Thresholds', name: bi('鑑定門檻', 'Identification threshold'),
      definition: { clause: 'ICH Q3B(R2) §7', quote: 'Identification Threshold: A limit above (>) which a degradation product should be identified' },
      bands: IDENTIFICATION.map(b => ({ ...b })) },
    qualification: { clause: 'ICH Q3B(R2) 附件一，Qualification Thresholds', name: bi('安全性確認門檻', 'Qualification threshold'),
      definition: { clause: 'ICH Q3B(R2) §7', quote: 'Qualification Threshold: A limit above (>) which a degradation product should be qualified' },
      bands: QUALIFICATION.map(b => ({ ...b })) },
  },
  notes: {
    basis: { clause: 'ICH Q3B(R2) 附件一註 2', quote: 'Thresholds for degradation products are expressed either as a percentage of the drug substance or as total daily intake (TDI) of the degradation product. Lower thresholds can be appropriate if the degradation product is unusually toxic.',
      note: bi('門檻有兩種寫法：佔原料藥的百分比，或降解產物的每日總攝取量。兩支都有的列取低者。毒性特別強的降解產物，門檻可以更低——本模組不知道是哪一個產物，所以不會自己調低。',
        'A threshold is written either as a percentage of the drug substance or as a total daily intake of the degradation product. Where a band gives both, the lower one applies. An unusually toxic degradation product can warrant a lower threshold; this module does not know which product it is and therefore never lowers one on its own.') },
    dose: { clause: 'ICH Q3B(R2) 附件一註 1', quote: 'The amount of drug substance administered per day',
      note: bi('劑量欄位是「每天投予多少原料藥」，不是一瓶的含量、也不是一次的劑量。', 'The dose column is the amount of drug substance administered per day, not the content of one container and not a single dose.') },
    higher: { clause: 'ICH Q3B(R2) 附件一註 3', quote: 'Higher thresholds should be scientifically justified.',
      note: bi('門檻要放寬得提科學理由。', 'A higher threshold calls for scientific justification.') },
    decimals: { clause: 'ICH Q3B(R2) §5', quote: 'the use of two decimal places for thresholds (See Attachment 1) does not necessarily indicate the precision of the acceptance criteria',
      note: bi('附件一寫到小數第二位，不代表規格就要訂到那個精度。', 'The two decimal places in Attachment 1 do not themselves set the precision of an acceptance criterion.') },
    total: { clause: 'ICH Q3B(R2) §4', quote: 'All degradation products at a level greater than (>) the reporting threshold should be summed and reported as total degradation products.',
      note: bi('總量是「每一個超過報告門檻的降解產物加起來」，是一串量到的波峰相加。Q3B 沒有給通用的總量上限，所以總量那一列的規格只能由使用者自己填。',
        'The total is the sum of every degradation product above the reporting threshold, i.e. a sum of measured peaks. Q3B gives no general ceiling for the total, so the limit on that row can only come from the user.') },
  },
  scope: {
    clause: 'ICH Q3B(R2) §1.3',
    quote: 'The following types of products are not covered in this guideline: biological/biotechnological products, peptides, oligonucleotides, radiopharmaceuticals, fermentation products and semi-synthetic products derived therefrom, herbal products, and crude products of animal or plant origin.',
    objective: { clause: 'ICH Q3B(R2) §1.1', quote: 'new drug products produced from chemically synthesised new drug substances' },
    outOfScope: [...OUT_OF_SCOPE],
    dosageForms: [...DOSAGE_FORM],
    note: bi('Q3B 只管化學合成原料藥做成的製劑。懸液、乳劑、微脂體是劑型不是分子類別，沒有被 §1.3 排除，但那幾種的失效主要在物理相態，降解產物這兩列看不到。',
      'Q3B covers only drug products made from chemically synthesised drug substances. Suspension, emulsion and liposome are dosage forms rather than molecule classes, so §1.3 does not exclude them; their failure is mostly a change of physical state, which these two rows cannot see.'),
  },
});

// ── 門檻查表 ──

const inBand = (dose, b) => (b.loOpen ? dose > b.loMg : dose >= b.loMg) && (b.hiMg === null || (b.hiOpen ? dose < b.hiMg : dose <= b.hiMg));

function basisFor(kind, doseMg) {
  const table = TABLE[kind], row = table.find(b => inBand(doseMg, b));
  need(row, `thresholds：每日最大劑量 ${doseMg} 毫克落不進 ${kind} 的任何一個區間，門檻表抄錯了`);
  const tdiPct = row.tdiUg === null ? null : row.tdiUg / (10 * doseMg); // ＝100 × (tdiUg/1000) ÷ doseMg，但不經過 0.05 那種除不盡的中間值
  const taken = tdiPct !== null && tdiPct < row.pct ? 'tdi' : 'percent';
  const pct = taken === 'tdi' ? tdiPct : row.pct;
  const tie = tdiPct !== null && tdiPct === row.pct;
  return {
    kind, pct, percentPct: row.pct, tdiUg: row.tdiUg, tdiMg: row.tdiUg === null ? null : row.tdiUg / 1000, tdiPct, taken, tie,
    dose: row.dose, quote: row.quote, clause: Q3B_RULES.tables[kind].clause, name: Q3B_RULES.tables[kind].name,
    why: bi(
      `每日最大劑量 ${sig(doseMg, 4)} 毫克落在「${row.dose}」那一列，${Q3B_RULES.tables[kind].name.zh}是 ${row.quote}`
      + (row.tdiUg === null ? `，這一列只有百分比這一支，門檻 ${sig(pct, 3)}%。`
        : `：百分比那一支是 ${sig(row.pct, 3)}%，每日總攝取量那一支換算成 ${sig(tdiPct, 3)}%（${row.tdiUg} 微克 ÷ ${sig(doseMg, 4)} 毫克），`
          + (tie ? `兩支一樣，門檻 ${sig(pct, 3)}%。` : `取低者 ${sig(pct, 3)}%。`)),
      `A maximum daily dose of ${sig(doseMg, 4)} mg falls in the "${row.dose}" row, where the ${Q3B_RULES.tables[kind].name.en.toLowerCase()} reads ${row.quote}`
      + (row.tdiUg === null ? `; that row offers only the percentage branch, so the threshold is ${sig(pct, 3)}%.`
        : `: the percentage branch gives ${sig(row.pct, 3)}%, the total-daily-intake branch converts to ${sig(tdiPct, 3)}% (${row.tdiUg} ug divided by ${sig(doseMg, 4)} mg), `
          + (tie ? `the two coincide, so the threshold is ${sig(pct, 3)}%.` : `and the lower of the two is ${sig(pct, 3)}%.`))),
  };
}

/**
 * 查 ICH Q3B(R2) 附件一的三道門檻。maxDailyDoseMg＝每天投予多少原料藥（毫克）。
 * 沒有劑量就查不到門檻：這一支要數字，呼叫端沒拿到劑量的話不要呼叫它（impurities 自己會擋）。
 */
export function thresholds(maxDailyDoseMg) {
  need(isNum(maxDailyDoseMg) && maxDailyDoseMg > 0, `thresholds：每日最大劑量要是大於 0 的毫克數，收到 ${maxDailyDoseMg}`);
  const basis = Object.fromEntries(THRESHOLD_KINDS.map(k => [k, basisFor(k, maxDailyDoseMg)]));
  return freeze({
    maxDailyDoseMg,
    reportingPct: basis.reporting.pct,
    identificationPct: basis.identification.pct,
    qualificationPct: basis.qualification.pct,
    basis,
    source: { ...Q3B_SOURCE },
  });
}

/** 這一種產品 Q3B 管不管。不知道（unknown 或沒給）回 null，不要猜 */
export function inScope(productKind) {
  const kind = productKind === undefined || productKind === null ? 'unknown' : productKind;
  need(PRODUCT_KINDS.includes(kind), `inScope：productKind 只能是 ${PRODUCT_KINDS.join('、')} 或不給，收到 ${JSON.stringify(productKind)}`);
  return kind === 'unknown' ? null : !OUT_OF_SCOPE.includes(kind);
}

// ── 兩個終點 ──

const out = (endpoints, meta, extra) => Object.freeze({ ...result(KIND, endpoints, meta), extra: freeze(extra) });

const NO_EXTRA = { thresholds: null, daysToReporting: null, daysToIdentification: null, daysToQualification: null, scope: null, mwRatio: null, pathways: null, clippedAt100: false, channels: null };

function checkLoss(lossPct) {
  need(isObj(lossPct), `impurities：lossPct 要是 { t, heat, rad }，收到 ${JSON.stringify(lossPct)}`);
  const { t, heat, rad } = lossPct;
  need(Array.isArray(t) && t.length >= 1 && t.every(isNum), 'impurities：lossPct.t 要是一串數字（天）');
  for (let i = 1; i < t.length; i++) need(t[i] > t[i - 1], `impurities：lossPct.t 要嚴格遞增，第 ${i} 點 ${t[i - 1]} 之後是 ${t[i]}`);
  need(Array.isArray(heat) && heat.length === t.length, `impurities：lossPct.heat 有 ${heat?.length} 點，t 有 ${t.length} 點，要等長`);
  need(heat.every(v => v === null || isNum(v)), 'impurities：lossPct.heat 只能放數字或 null，不要用 0 頂替');
  need(rad === null || rad === undefined || (Array.isArray(rad) && rad.length === t.length), `impurities：lossPct.rad 要是 null 或跟 t 等長的陣列，收到 ${Array.isArray(rad) ? `${rad.length} 點` : JSON.stringify(rad)}`);
  if (Array.isArray(rad)) need(rad.every(v => v === null || isNum(v)), 'impurities：lossPct.rad 只能放數字或 null，不要用 0 頂替');
  return { t: [...t], heat: [...heat], rad: Array.isArray(rad) ? [...rad] : null };
}

function checkPathways(pathways) {
  if (pathways === null || pathways === undefined) return null;
  need(Array.isArray(pathways) && pathways.length > 0, `impurities：pathways 要是 null 或至少一條路徑，收到 ${JSON.stringify(pathways)}`);
  let sum = 0;
  const list = pathways.map((p, i) => {
    const at = `impurities：pathways 第 ${i + 1} 條`;
    need(isObj(p), `${at}要是 { name, share }`);
    need(isBi(p.name), `${at}的 name 要是 { zh, en }`);
    need(isNum(p.share) && p.share > 0 && p.share <= 1, `${at}的 share 要在 0 到 1 之間，收到 ${p.share}`);
    sum += p.share;
    return { name: bi(p.name.zh, p.name.en), share: p.share };
  });
  need(sum <= 1 + 1e-9, `impurities：pathways 的 share 加起來是 ${sig(sum, 6)}，不能超過 1`);
  return { list, sum, max: Math.max(...list.map(p => p.share)) };
}

/**
 * 降解產物的兩個終點。
 *
 *   lossPct        = { t:number[], heat:(number|null)[], rad:(number|null)[]|null }
 *                    ＝ assay.js 的 snapshot().loss 沿時間攤開：heat＝熱那一條通道的藥物流失（百分點）、rad＝輻射那一條。
 *                    rad 是 null＝那一條通道沒算，兩條就不相加（同 src/assay.js 第 240 行）：兩個終點回「空」。
 *   maxDailyDoseMg = 每天投予多少原料藥（毫克）。沒給就查不到門檻：limit 留 null，估計值照給。
 *   mwRatio        = 降解產物對原料藥的分子量（或莫耳）比例。預設 1 代表「不換算」：數字停在「少掉多少藥」，
 *                    不是某個降解產物量出來的重量百分比。沒傳進來時會列進 missing 與 assumptions。
 *   pathways       = [{ name:{zh,en}, share }]，降解路徑各佔多少。null＝不知道，單一降解產物取最壞的情況（只有一種）。
 *   productKind    = Q3B_RULES.productKinds 之一；§1.3 排除的那幾類回 '—'；unknown 或沒給回「空」。
 *   totalSpecPct   = 使用者自己填的總量規格（%）。Q3B 沒有通用的總量上限，沒填就是 null。
 */
export function impurities(args = {}) {
  need(isObj(args), `impurities：參數要是一個物件，收到 ${JSON.stringify(args)}`);
  const { lossPct, maxDailyDoseMg = null, mwRatio = 1, pathways = null, productKind = null, totalSpecPct = null } = args;
  const { t, heat, rad } = checkLoss(lossPct);
  need(isNum(mwRatio) && mwRatio > 0, `impurities：mwRatio 要是大於 0 的數字，收到 ${mwRatio}`);
  need(maxDailyDoseMg === null || (isNum(maxDailyDoseMg) && maxDailyDoseMg > 0), `impurities：maxDailyDoseMg 要是大於 0 的毫克數或 null，收到 ${maxDailyDoseMg}`);
  need(totalSpecPct === null || (isNum(totalSpecPct) && totalSpecPct > 0), `impurities：totalSpecPct 要是大於 0 的百分比或 null，收到 ${totalSpecPct}`);
  const ways = checkPathways(pathways);
  const scoped = inScope(productKind);
  const kind = productKind === undefined || productKind === null ? 'unknown' : productKind;
  const ratioGiven = 'mwRatio' in args;
  const nulls = t.map(() => null);

  // ── 1. 適用範圍（§1.3）：排除的那幾類不是「算不出來」，是這份指引根本不管 ──
  if (scoped === false) {
    const why = bi(
      `${Q3B_RULES.scope.clause} 逐字把這一類排除在外：「${Q3B_RULES.scope.quote}」。${Q3B_RULES.scope.objective.clause} 也寫明這份指引管的是「${Q3B_RULES.scope.objective.quote}」。`
      + '所以這兩列對這個產品不適用，不是算不出來。蛋白質與胜肽的降解要看的是聚集體、片段、去醯胺、氧化那幾個各自的終點；那是生物製劑規格的事，不是 Q3B 的百分比門檻。',
      `${Q3B_RULES.scope.clause} excludes this product type in so many words: "${Q3B_RULES.scope.quote}". ${Q3B_RULES.scope.objective.clause} likewise limits the guideline to "${Q3B_RULES.scope.objective.quote}". `
      + 'These two rows therefore do not apply to this product, which is not the same as being incomputable. Degradation of a protein or a peptide is followed through aggregates, fragments, deamidation and oxidation as separate endpoints, which belong to a biologic specification rather than to the percentage thresholds of Q3B.');
    const blank = { t, y: [...nulls], grade: '—', limit: null, limitSource: null, why, sources: [citeText] };
    return out({ degradantSingle: { ...blank }, degradantTotal: { ...blank, y: [...nulls] } },
      { assumptions: [], missing: [] },
      { ...NO_EXTRA, scope: { productKind: kind, inScope: false, clause: Q3B_RULES.scope.clause, quote: Q3B_RULES.scope.quote }, mwRatio: ratioGiven ? mwRatio : null });
  }

  const scopeExtra = { productKind: kind, inScope: scoped, clause: Q3B_RULES.scope.clause, quote: Q3B_RULES.scope.quote };

  // ── 2. 不知道是哪一種產品：適用範圍對不起來，不要猜 ──
  if (scoped === null) {
    const why = bi(
      `沒有說這是哪一種產品，${Q3B_RULES.scope.clause} 的適用範圍就對不起來。那一條逐字排除的是：「${Q3B_RULES.scope.quote}」——`
      + '是化學合成的小分子製劑才適用這三道門檻，是蛋白質、胜肽、寡核苷酸就完全不適用。兩邊差的不是數字大小，是這兩列該不該出現，所以這裡留空。',
      `The product type was not stated, so the scope of ${Q3B_RULES.scope.clause} cannot be settled. That clause excludes, verbatim: "${Q3B_RULES.scope.quote}". `
      + 'The three thresholds apply to a chemically synthesised small-molecule product and do not apply at all to a protein, a peptide or an oligonucleotide. What differs between the two cases is not the size of a number but whether these two rows belong in the report, so they are left blank.');
    const blank = { t, y: [...nulls], grade: '空', gapKind: 'notFound', limit: null, limitSource: null, why, sources: [citeText] };
    return out({ degradantSingle: { ...blank }, degradantTotal: { ...blank, y: [...nulls] } },
      { assumptions: [], missing: ['productKind'] },
      { ...NO_EXTRA, scope: scopeExtra, mwRatio: ratioGiven ? mwRatio : null });
  }

  // ── 3. 輻射那一條通道沒算：兩條通道少一條就不相加，不要拿 0 頂替 ──
  if (rad === null) {
    const why = bi(
      '輻射那一條通道這一趟沒有算出數字，熱與輻射兩條就不相加——把沒算的那一條當成 0，會讓少掉的藥看起來比較少、降解產物也跟著看起來比較少。'
      + '（src/assay.js 的 remaining 也是這樣：兩條通道少一條就回 null。）確定這一趟沒有劑量的話，呼叫端把 rad 填成一串 0 再傳進來。',
      'The radiation channel produced no value on this run, so the thermal and radiation losses are not added together: treating the missing channel as zero would make the drug look less consumed and the degradation products correspondingly smaller. '
      + '(The remaining() helper in src/assay.js behaves the same way: with one channel missing it returns null.) If the run genuinely carries no dose, the caller should pass rad as an array of zeros.');
    const blank = { t, y: [...nulls], grade: '空', gapKind: 'notFound', limit: null, limitSource: null, why, sources: [citeText] };
    return out({ degradantSingle: { ...blank }, degradantTotal: { ...blank, y: [...nulls] } },
      { assumptions: [], missing: ['rad'] },
      { ...NO_EXTRA, scope: scopeExtra, mwRatio: ratioGiven ? mwRatio : null, channels: { heat: true, rad: false } });
  }

  // ── 4. 估計值 ──
  let clipped = false;
  const totalY = t.map((_, i) => {
    if (heat[i] === null || rad[i] === null) return null;
    const v = (heat[i] + rad[i]) * mwRatio;
    if (v > MAX_PCT) { clipped = true; return MAX_PCT; }
    return v < 0 ? 0 : v;
  });
  const share = ways === null ? 1 : ways.max;
  const singleY = totalY.map(v => (v === null ? null : v * share));
  const computable = totalY.some(isNum);
  const th = maxDailyDoseMg === null ? null : thresholds(maxDailyDoseMg);

  // ── 5. 門檻 ──
  const qualLimit = th === null ? null : th.qualificationPct;
  const limitSource = th === null ? null
    : `${Q3B_RULES.tables.qualification.clause}：每日最大劑量「${th.basis.qualification.dose}」→ ${th.basis.qualification.quote} → ${sig(qualLimit, 3)}%。${citeText}`;
  const days = th === null || !computable ? { reporting: null, identification: null, qualification: null } : {
    reporting: dayAtLimit(t, singleY, th.reportingPct, 'up'),
    identification: dayAtLimit(t, singleY, th.identificationPct, 'up'),
    qualification: dayAtLimit(t, singleY, th.qualificationPct, 'up'),
  };

  // ── 6. 說明 ──
  const ratioSentence = bi(
    ratioGiven
      ? `呼叫端給的分子量比例是 ${sig(mwRatio, 4)}，數字已經照它換算過。`
      : '沒有拿到降解產物對原料藥的分子量比例，所以沒有做這一步換算：這個數字算的是「少掉多少藥」，不是某一個降解產物量出來的重量百分比。'
        + '一個酯水解會長出兩個產物、兩個加起來的重量還比消耗掉的藥重（多了一個水分子）；氧化可能長出好幾個，各自分掉這個總量。拿 1 當比例再當成量到的數字，會得到一個看起來合理、意思不一樣的百分比。',
    ratioGiven
      ? `The caller supplied a molecular-weight ratio of ${sig(mwRatio, 4)}, and the figures are converted with it.`
      : 'No molecular-weight ratio between the degradation products and the drug substance was supplied, so that conversion was not performed: the figure counts how much drug was consumed, not the measured weight percentage of any one degradation product. '
        + 'Hydrolysis of an ester yields two products whose combined weight exceeds the drug consumed, by one molecule of water; oxidation can yield several, each taking a share of the total. Taking the ratio to be 1 and then reading the result as a measured value gives a percentage that looks reasonable and means something else.');

  const singleWhy = bi(
    (th === null
      ? '沒有給每日最大劑量，Q3B 附件一的門檻是按劑量分段查的，所以查不到門檻；估計值照給，規格那一格留空。'
      : `${th.basis.qualification.why.zh}鑑定門檻同一張表查出來是 ${sig(th.identificationPct, 3)}%、報告門檻 ${sig(th.reportingPct, 3)}%。`)
    + (ways === null
      ? '單一降解產物取最壞的情況：假設只長出一種產物，所以等於總量。'
      : `降解路徑${ways.list.length} 條裡最大的一條佔 ${sig(100 * ways.max, 3)}%（${ways.list.map(p => `${p.name.zh} ${sig(100 * p.share, 3)}%`).join('、')}），單一降解產物照那一條分。`)
    + ratioSentence.zh
    + '實際量到的會比這個低：藥可能揮發、可能變成偵測器看不到的東西、降解產物自己還會再降解。',
    (th === null
      ? 'No maximum daily dose was given, and the Attachment 1 thresholds are looked up by dose band, so no threshold could be found; the estimate still stands and the limit cell is left empty.'
      : `${th.basis.qualification.why.en} From the same tables the identification threshold is ${sig(th.identificationPct, 3)}% and the reporting threshold ${sig(th.reportingPct, 3)}%.`)
    + (ways === null
      ? ' The largest single degradation product is taken at its worst case: one product only, so it equals the total.'
      : ` Of the ${ways.list.length} degradation pathways supplied the largest takes ${sig(100 * ways.max, 3)}% (${ways.list.map(p => `${p.name.en} ${sig(100 * p.share, 3)}%`).join(', ')}), and the single largest product is apportioned to it.`)
    + ' ' + ratioSentence.en
    + ' What is actually measured will come out lower: some of the drug can evaporate, some can turn into something the detector does not see, and degradation products degrade further themselves.');

  const totalWhy = bi(
    `${Q3B_RULES.notes.total.clause} 定義的總量是「每一個超過報告門檻的降解產物加起來」：「${Q3B_RULES.notes.total.quote}」。Q3B 沒有給通用的總量上限，`
    + (isNum(totalSpecPct) ? `這裡的 ${sig(totalSpecPct, 3)}% 是使用者自己填的規格。` : '使用者也沒有填自己的規格，所以這一列沒有規格線。')
    + '這裡的數字是把熱與輻射兩條通道各自算出來的藥物流失加起來。兩條都是刻意放寬的上限，加起來本來就可能超過 100——'
    + '就「藥被消耗掉多少」而言這是上限；就「量到的降解產物重量加起來」而言它不是上限，因為水解會把水的重量加進產物裡。'
    + ratioSentence.zh,
    `The total as defined in ${Q3B_RULES.notes.total.clause} is the sum of every degradation product above the reporting threshold: "${Q3B_RULES.notes.total.quote}". Q3B gives no general ceiling for the total, and `
    + (isNum(totalSpecPct) ? `the ${sig(totalSpecPct, 3)}% here is a specification the user entered.` : 'the user entered none, so this row carries no limit line.')
    + ' The figure adds the drug losses computed on the thermal and the radiation channel. Both are deliberately generous ceilings and their sum can exceed 100 on its own. '
    + 'As a bound on how much drug has been consumed it is an upper bound; as a bound on the summed weight of the degradation products actually measured it is not, because hydrolysis adds the weight of water to the products. '
    + ratioSentence.en);

  const blankWhy = bi(
    '熱那一條通道整趟都沒有算出數字，降解產物就推不出來。',
    'The thermal channel produced no value anywhere on this run, so no degradation product can be derived from it.');

  // ── 7. 假設 ──
  const assumptions = [
    bi('這兩列是從「藥少掉多少」推出來的估計，不是量出來的降解產物。Q3B 的門檻比的是分析方法量到的降解產物，要拿這兩列去對規格，得先有這個產品自己的降解產物分析數據。',
      'Both rows are estimates derived from how much drug disappeared, not measured degradation products. The Q3B thresholds apply to degradation products as an analytical procedure measures them, so checking these rows against a specification calls for this product\u2019s own degradation-product data.'),
    bi('熱與輻射兩條通道的流失是各自算出來的上限，這裡直接相加，沒有扣掉兩條打到同一個分子的部分。',
      'The losses on the thermal and the radiation channel are each computed as a ceiling and are added here as they stand, with no deduction for the share of molecules that both channels hit.'),
  ];
  if (!ratioGiven) assumptions.push(bi(
    '降解產物對原料藥的分子量比例沒有拿到，所以沒有做那一步換算（mwRatio 留在 1＝不換算）。要把這兩列換成重量百分比，呼叫端要給那個比例。',
    'The molecular-weight ratio between the degradation products and the drug substance was not supplied, so that conversion was not performed (mwRatio stays at 1, meaning no conversion). Converting these rows into weight percentages requires the caller to supply that ratio.'));
  if (ways === null) assumptions.push(bi(
    '降解路徑不知道，單一降解產物照「只長出一種」算，那是給定總量之下最壞的情況。知道路徑各佔多少就傳 pathways 進來。',
    'The degradation pathways are unknown, so the single largest product is computed as if there were only one, the worst case for a given total. Pass pathways in when the split is known.'));
  else if (ways.sum < 1 - 1e-9) assumptions.push(bi(
    `給進來的降解路徑加起來只佔 ${sig(100 * ways.sum, 3)}%，剩下的 ${sig(100 * (1 - ways.sum), 3)}% 沒有歸到任何一條：單一降解產物算的是「已知路徑裡最大的那一條」，沒算進來的那一份有可能更大。`,
    `The pathways supplied account for only ${sig(100 * ways.sum, 3)}%, leaving ${sig(100 * (1 - ways.sum), 3)}% unassigned: the single largest product is the largest of the known pathways, and the unassigned share could be larger still.`));
  if (DOSAGE_FORM.includes(kind)) assumptions.push(bi(
    `${kind === 'suspension' ? '懸液' : kind === 'emulsion' ? '乳劑' : '微脂體'}是劑型，§1.3 沒有排除它，但這一型主要的失效在物理相態（沉降、凝聚、油滴長大、漏藥），那不是降解產物，這兩列看不到。`,
    `A ${kind} is a dosage form and \u00a71.3 does not exclude it, but its dominant failure is a change of physical state (settling, coalescence, droplet growth, leakage), which is not a degradation product and which these two rows cannot see.`));
  if (clipped) assumptions.push(bi(
    '兩條通道的流失加起來超過 100%，那一段壓回 100：降解產物不會超過原料藥的 100%。會走到這裡，代表那一段兩條上限已經重疊得沒有意義了。',
    'Where the two channel losses add to more than 100% the curve is clipped at 100, since a degradation product cannot exceed 100% of the drug substance. Reaching that point means the two ceilings have overlapped to the point of meaninglessness.'));

  const missing = [];
  if (!computable) missing.push('heat');
  if (maxDailyDoseMg === null) missing.push('maxDailyDoseMg');
  if (!ratioGiven) missing.push('mwRatio');
  if (ways === null) missing.push('pathways');
  if (totalSpecPct === null) missing.push('totalSpecPct');

  const sources = [citeText];
  const grade = computable ? '理' : '空';
  const gapKind = computable ? undefined : 'notFound';
  const cell = (y, why, limit, src) => ({
    t, y: computable ? y : [...nulls], grade, ...(computable ? {} : { gapKind }),
    limit: computable ? limit : null, limitSource: computable && limit !== null ? src : null,
    why: computable ? why : blankWhy, sources,
  });

  return out({
    degradantSingle: cell(singleY, singleWhy, qualLimit, limitSource),
    degradantTotal: cell(totalY, totalWhy, totalSpecPct, isNum(totalSpecPct) ? `使用者自己填的總降解產物規格 ${sig(totalSpecPct, 3)}%；${Q3B_RULES.notes.total.clause} 沒有給通用的總量上限。${citeText}` : null),
  }, { assumptions, missing }, {
    thresholds: th,
    daysToReporting: days.reporting,
    daysToIdentification: days.identification,
    daysToQualification: days.qualification,
    scope: scopeExtra,
    mwRatio: ratioGiven ? mwRatio : null,
    pathways: ways === null ? null : { list: ways.list.map(p => ({ name: bi(p.name.zh, p.name.en), share: p.share })), sum: ways.sum, max: ways.max },
    clippedAt100: clipped,
    channels: { heat: heat.some(isNum), rad: rad.some(isNum) },
  });
}

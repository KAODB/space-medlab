// 報告裡「含量以外的終點」那一塊：把五個非一級模型（成核、Weibull、氧氣鏈鎖、懸液乳劑、奈米載體）
// 與五組終點（降解產物、聚集體、效價、微粒、封蓋）算出來的東西收成一張表，每列一個終點，
// 並指出「最先出事的是哪一個終點、第幾天」。
//
// 這是唯一一個 import 所有模型的檔。純計算：不碰畫面、不連網、不讀檔，資料一律由呼叫端傳進來
// （`data` 是各個 loadKin()／loadPotency() 的回傳值，`sim` 是 plan.js 的 simulate() 回傳值）。
//
// 三件跟畫面有關、寫在這裡而不是寫在畫面裡的事，理由都是「摺起來就等於沒講」：
//   1. `row.notes`：非摺不可的那幾句（規格線只能當參考、數字是換算出來的不是量到的）挑出來，
//      畫面要把它排在摺疊區外面。判斷靠 PINNED 那幾條正則比對英文句（英文是 ASCII、比中文穩），
//      句子改寫時 test/endpoints.test.mjs 會紅，不會安靜地摺回去。
//   2. `row.gap`：沒有數字的列分成兩種——`unmeasured`（公開資料確定沒人量過，要附證據）與
//      `notFound`（我沒查到）。兩種在畫面上要分開標，而且不准寫「缺數據」。
//   3. `row.tri`：三態的格子（例如「這一趟有沒有發射振動」）`false` 是「確定沒有」、`null` 是「不知道」，
//      畫面上要分得開。這裡只把三態原樣帶出去，不替它填 false。
//
// 模組自己 throw 的時候（那是程式接錯，不是查不到數字）不吞掉、也不混成「空」：記進 `problems`，
// 其餘的列照樣出得來，整份報告不會因為一支模組接錯就整塊不見。

import {
  ENDPOINTS, KIN_VERSION, constantHistory, dayAtLimit, historyOf, modelOf, project,
} from './kinetics.js';
import * as NUCLEATION from './nucleation.js';
import * as WEIBULL from './weibull.js';
import * as OXYGEN from './oxygen.js';
import * as DISPERSE from './disperse.js';
import * as CARRIER from './carrier.js';
import { aggregateEndpoint } from './aggregate.js';
import { impurities } from './impurity.js';
import { potencyEndpoint, potencyFromAssay, vvmUsed } from './potency.js';
import { particles } from './particles.js';
import { closure } from './closure.js';
import { solidProjection, moistureIngressFromPack } from './solid.js';
import { o2Context } from './formulation.js';
import { gravityProfile } from './disperse.js';
import { BORROWED_WHY, honestGrade } from './grade.js';

const freeze = Object.freeze;
const bi = (zh, en) => freeze({ zh, en });
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isText = x => typeof x === 'string' && x.trim() !== '';
const fail = m => { throw new Error(`endpoints：${m}`); };

export const ENDPOINTS_VERSION = 'endpoints/1';

/** 模型代號 → run()。`project()` 照 CLASS_MODEL 挑，挑不到的類別自己走一級反應 */
export const MODELS = freeze({
  [NUCLEATION.KIND]: NUCLEATION.run,
  [WEIBULL.KIND]: WEIBULL.run,
  [OXYGEN.KIND]: OXYGEN.run,
  [DISPERSE.KIND]: DISPERSE.run,
  [CARRIER.KIND]: CARRIER.run,
});

/** 每個模型的 SPEC（給呼叫端拿去 loadKin 用，免得畫面那一層自己記哪個 SPEC 配哪個檔） */
export const MODEL_SPECS = freeze({
  [NUCLEATION.KIND]: NUCLEATION.SPEC,
  [WEIBULL.KIND]: WEIBULL.SPEC,
  [OXYGEN.KIND]: OXYGEN.SPEC,
  [DISPERSE.KIND]: DISPERSE.SPEC,
  [CARRIER.KIND]: CARRIER.SPEC,
});

// 劑型代號有兩套字彙，不可以共用同一格：
//   · ICH Q3B（src/impurity.js）的 productKind：protein、peptide、smallMolecule…，§1.3 排除生物／生技製劑
//   · 聚集體規格（src/aggregate.js 的 AGG_RULES）的代號：現在只有 ivig 一條
// 共用一格的話，productKind 填 'protein' 會讓聚集體那邊去查一條不存在的規格，或反過來。
/** 類別 → ICH Q3B 的劑型代號。使用者自己填的優先，這只是沒填時的預設 */
export const CLASS_PRODUCT_KIND = freeze({
  'bio-aggregation': 'protein',
  'bio-peptide': 'peptide',
  'bio-vaccine': 'protein',        // Q3B §1.3 把生物／生技製劑排除在外，所以這一格的用處是讓那兩列回「不適用」而不是「沒查到」
  'nano-carrier': 'liposome',
  'phys-disperse': 'suspension',   // 乳劑要使用者自己改成 emulsion：光看類別分不出懸液還是乳劑
  'sm-ester': 'smallMolecule',
  'sm-amide': 'smallMolecule',
  'sm-betalactam': 'smallMolecule',
  'sm-oxidizable': 'smallMolecule',
  'sm-nucleoside': 'smallMolecule',
  'bio-deamidation': 'peptide',
  'na-oligo': 'oligonucleotide',  // Q3B §1.3 逐字點名寡核苷酸不在範圍內
});

/** 資料檔代號 → 檔名（不含副檔名）。呼叫端照這個抓 data/*.json，本檔不讀檔 */
export const DATA_FILES = freeze({
  [NUCLEATION.KIND]: 'kin-nucleation',
  [WEIBULL.KIND]: 'kin-weibull',
  [OXYGEN.KIND]: 'kin-oxygen',
  [DISPERSE.KIND]: 'kin-disperse',
  [CARRIER.KIND]: 'kin-carrier',
  potency: 'potency',
});

// ── 非摺不可的那幾句 ──
// 每一條都對著英文句比對：英文是 ASCII，不會因為全形標點或換行而漏掉。
// why 與 assumptions 兩邊都比；命中的原樣（兩種語言）放進 row.notes，畫面排在摺疊區外面。
/** 使用者自己在表單上填的下限：沒有藥典出處時掛這一句（英文在 src/text.js 的 EN 對照表） */
export const USER_LIMIT_SOURCE = '這條下限是使用者自己填的，沒有藥典出處';

export const PINNED = freeze([
  freeze({
    id: 'referenceOnly',
    // 聚集體：規格線指名的波峰跟模型參數算的波峰不保證同一種量法，摺起來使用者會讀成合格判定
    re: /reference only and not an acceptance decision/i,
    what: bi('這條規格線只能當參考，不能當允收判定', 'this limit is a reference only, not an acceptance decision'),
  }),
  freeze({
    id: 'converted',
    // 超出容差帶的數字是拿活化能換算出來的，不是量到的
    re: /(?:extrapolation|converted with an activation energy) rather than (?:a )?measure/i,
    what: bi('超出容差帶的那幾格是換算出來的，不是量到的', 'the intervals outside the tolerance band are converted, not measured'),
  }),
  freeze({
    id: 'upperBound',
    // 從剩餘含量推出來的效價是上限，不是量到的效價
    re: /not a measured potency but an upper bound/i,
    what: bi('這一列是上限，不是量到的效價', 'this row is an upper bound, not a measured potency'),
  }),
]);

/** 一段句子（{zh,en}）命中哪幾條 PINNED */
const pinsOf = s => (isObj(s) && isText(s.en) ? PINNED.filter(p => p.re.test(s.en)) : []);

// ── 從標準結果攤成表的列 ──

/**
 * 一份標準結果 → 每個終點一列。
 * `from` 是這一列哪裡來的（給畫面分組與排序用），`notes` 是非摺不可的那幾句。
 */
function rowsOf(res, { from, extra = null, assumptions = null } = {}) {
  const says = assumptions ?? (Array.isArray(res.assumptions) ? res.assumptions : []);
  return Object.entries(res.endpoints).map(([id, e]) => {
    // why 與 assumptions 都要看：量法那一句在 assumptions、換算那一句在 why
    const hits = new Map();
    for (const s of [e.why, ...says]) for (const p of pinsOf(s)) if (!hits.has(p.id)) hits.set(p.id, freeze({ id: p.id, what: p.what, text: bi(s.zh, s.en) }));
    return freeze({
      endpointId: id,
      kind: res.kind,
      from,
      name: e.name,
      unit: e.unit,
      direction: e.direction,
      t: e.t,
      y: e.y,
      final: e.final,
      limit: e.limit,
      limitSource: e.limitSource,
      daysToLimit: e.daysToLimit,
      grade: e.grade,
      // 沒有數字的列分兩種，畫面要分開標；有數字的列這一格是 null
      gap: e.grade === '空' ? freeze({
        gapKind: e.gapKind,
        // unmeasured＝公開資料確定沒人量過（＝商機），證據就是這一列自己的出處
        opportunity: e.gapKind === 'unmeasured',
        evidence: e.sources,
      }) : null,
      why: e.why,
      sources: e.sources,
      notes: freeze([...hits.values()]),
      extra,
    });
  });
}

// ── 剩餘含量那一列：直接用引擎算好的，不重算 ──

/**
 * 一級類別的「剩餘含量」那一列。
 * **直接讀 `sim.final.remainingPct`，不拿 `firstOrder()` 重算**：重算的是另一條路（每一格取結束點的溫度），
 * 引擎是梯形累加，升降溫程序下兩者差得出來。報告上的那個數字必須跟引擎同一個，不然同一頁會出現兩個含量。
 */
export function assayRow(sim, { limitPct = null, limitSource = null, built = null } = {}) {
  if (!isObj(sim) || !Array.isArray(sim.t) || !isObj(sim.final)) fail('assayRow：sim 要是 plan.js 的 simulate() 回傳值');
  const t = [...sim.t];
  const y = Array.isArray(sim.remainingPct) && sim.remainingPct.length === t.length
    ? sim.remainingPct.map(v => (isNum(v) ? v : null))
    : t.map(() => null);
  const final = isNum(sim.final.remainingPct) ? sim.final.remainingPct : null;
  const reg = ENDPOINTS.assay;
  const axes = sim.final.axes ?? {};
  // 算不出來的時候跟著算不出來的那一軸（先看溫度），才說得出是哪一種空
  const blameAxis = axes.temperature?.used === null ? 'temperature' : 'radiation';
  const gapKind = sim.final.axes?.[blameAxis]?.gap?.gapKind ?? 'notFound';
  const raw = final === null ? '空' : (sim.final.axes?.temperature?.grade ?? '理');
  const grade = honestGrade(built, 'assay', raw); // 速率或活化能借同類的：「算」降成「理」，理由放在摺疊區外面（src/grade.js）
  return freeze({
    endpointId: 'assay',
    kind: 'engine',
    from: 'engine',
    name: reg.name,
    unit: reg.unit,
    direction: reg.direction,
    t,
    y: final === null ? t.map(() => null) : y,
    final,
    limit: isNum(limitPct) ? limitPct : null,
    limitSource: isNum(limitPct) ? limitSource : null,
    daysToLimit: isNum(sim.daysToLimit) ? sim.daysToLimit : null,
    grade,
    gap: final === null ? freeze({ gapKind, opportunity: gapKind === 'unmeasured', evidence: freeze([]) }) : null,
    why: bi(
      final === null
        ? '剩餘含量算不出來：這一趟有一軸沒有數字，兩種流失不能相加。'
        : `剩餘含量直接取引擎算好的那一個數字（第 ${t.at(-1)} 天剩 ${final.toPrecision(4)}%），沒有另外再算一遍：同一頁上不可以出現兩個含量。`,
      final === null
        ? 'The remaining content cannot be computed: one axis of this run carries no value, so the two kinds of loss cannot be added.'
        : `The remaining content is taken straight from the figure the engine computed (${final.toPrecision(4)}% left after ${t.at(-1)} days) and is not computed a second time: one page must not carry two different contents.`),
    sources: freeze([]),
    notes: freeze(grade === raw ? [] : [freeze({ id: 'borrowedRate', what: bi('速率或活化能是借同類文獻的', 'the rate or activation energy is borrowed from the class'), text: BORROWED_WHY })]),
    extra: null,
  });
}

// ── 每一塊終點各自怎麼算 ──

const HISTORY_MIN_POINTS = 2;

/** sim → 歷程。sim 沒給（或點數不夠）就回 null，所有吃歷程的終點整塊跳過 */
function historyFrom(sim, fallback) {
  if (isObj(sim) && Array.isArray(sim.t) && sim.t.length >= HISTORY_MIN_POINTS) {
    try { return historyOf(sim); } catch { /* 時間軸不合格：下面改用恆溫歷程 */ }
  }
  return isObj(fallback) ? constantHistory(fallback) : null;
}

/** 把 simulate() 的每一軸「用掉幾成」換回百分點，給降解產物那一支當輸入 */
function lossOverTime(sim, allowedPct) {
  if (!isObj(sim) || !isObj(sim.axes) || !isNum(allowedPct)) return null;
  const back = a => {
    const used = sim.axes[a]?.used;
    if (!Array.isArray(used) || used.length !== sim.t.length) return null;
    return used.map(u => (isNum(u) ? u * allowedPct : null));
  };
  const heat = back('temperature');
  if (heat === null) return null;
  return { t: [...sim.t], heat, rad: back('radiation') };
}

// ── 主函式 ──

/**
 * 報告那一塊的全部內容。
 *
 *   built       buildMix() 的回傳值（原廠那一份沒有 mix 時傳 null）
 *   prior       priorFor() 的回傳值（分不出類別時 null）
 *   sim         plan.js 的 simulate() 回傳值
 *   product     loadProduct() 的回傳值，只用它的 limitPct（含量那一列的規格下限）
 *   formulation 製劑條件（normalise 過的，沒填就 null）
 *   solid       粉劑與凍乾（normaliseSolid 過的，沒填就 null）
 *   pack        loadPack() 的回傳值，只傳給 o2Context 換頂空的透氧量；沒有就 null
 *   packResult  pack.js 的 packEffect() 回傳值（算容器透濕量用）。這一層刻意不自己叫 packEffect：
 *               它要 env，拿進來等於讓這個純計算的檔多背一份環境資料
 *   data        { nucleation, weibull, oxygenChain, disperse, carrier, potency } —— loadKin()／loadPotency() 的回傳值，
 *               沒載入的那一支留 null／不給，`project()` 會回「空」並講明是哪個模型沒有載入
 *   specs       使用者自己填的規格線（本檔不替任何產品內建）：
 *               { aggregatePct, initialAggregatePct, aggregateRuleId, minPotencyPct, maxLogLoss, vvmType,
 *                 totalDegradantPct, maxDailyDoseMg, productKind, containerMl, containerType, particleMethod,
 *                 particleBaseline, particlePerEvent, moistureLimitPct, moistureLimitSource, humidityPct }
 *               productKind 是 ICH Q3B 那一套（沒填就照 CLASS_PRODUCT_KIND 帶）、aggregateRuleId 是聚集體規格那一套（不猜）
 *
 * 回 { version, results, table, first, problems }：
 *   results  每一支模組的標準結果（原封不動，畫面要看 assumptions 時從這裡拿）
 *   table    每個終點一列（rowsOf 的形狀）
 *   first    最先碰到規格的那一個終點 { endpointId, kind, day }。刻意不是 kinetics.js 的 firstToFail()：
 *            那一支只看標準結果，比不到引擎算的含量那一列，也比得到已經被去重掉、使用者看不到的那幾列。
 *            這裡照留在 table 上的列比——使用者看得到的才算數。兩者在沒有去重的情況下會一致（測試有對）
 *   problems 哪一支模組 throw 了、訊息是什麼（程式接錯，不是查不到數字）
 */
export function endpointsFor(args = {}) {
  if (!isObj(args)) fail(`endpointsFor：參數要是一個物件，收到 ${JSON.stringify(args)}`);
  const {
    built = null, prior = null, sim = null, product = null,
    formulation = null, solid = null, pack = null, packResult = null, data = {}, specs = {},
  } = args;
  if (!isObj(data)) fail('endpointsFor：data 要是一個物件（各個 loadKin 的回傳值）');
  if (!isObj(specs)) fail('endpointsFor：specs 要是一個物件（使用者填的規格線）');

  const results = [], cand = [], problems = [];
  const keep = (label, fn) => {
    try { return fn(); } catch (err) { problems.push(freeze({ where: label, message: String(err?.message ?? err) })); return null; }
  };
  const take = (label, res, opts) => {
    if (res === null) return null;
    results.push(res);
    // extra 一律帶上去：微粒那一列真正有內容的就是 extra.events（結凍幾次、有沒有發射），
    // 封蓋那一列是 extra 的壓力明細。共同介面的 result() 沒有 extra 這一格，各模組自己掛在標準結果旁邊
    for (const row of rowsOf(res, { from: label, extra: res.extra ?? null, ...opts })) cand.push(row);
    return res;
  };

  const limitPct = isNum(product?.limitPct) ? product.limitPct : null;
  // 自己配的配方沒有藥典出處（model.limit.sources 是空的）：照實說這條線是使用者自己填的，
  // 不要讓它看起來像有出處。kinetics.js 的 result() 要求 limitSource 是字串，英文靠 text.js 的 EN 對照表
  const limitSource = limitPct === null ? null
    : (product?.model?.limit?.sources?.[0] ?? USER_LIMIT_SOURCE);
  const allowedPct = limitPct === null ? null : 100 - limitPct;

  // 一、剩餘含量：引擎算好的那一個數字，不重算
  if (isObj(sim)) { const row = keep('assay', () => assayRow(sim, { limitPct, limitSource, built })); if (row) cand.push(row); }

  const history = historyFrom(sim, null);

  // 二、類別自己的模型（成核／Weibull／氧氣鏈鎖／懸液乳劑／奈米載體；其餘走一級反應）
  let modelRes = null;
  const kind = isObj(prior) && isText(prior.classId) ? modelOf(prior.classId) : null;
  if (history !== null && isObj(prior)) {
    modelRes = keep('model', () => {
      const ctx = {};
      if (kind === OXYGEN.KIND) {
        // 氧氣那一條要頂空與裝量：沒填製劑條件就只傳得出 null，模型自己會回「空」
        ctx.o2 = formulation === null ? null : o2Context(formulation, {
          pressurePa: sim?.environment?.pressurePa?.value ?? null,
          days: sim?.plan?.days ?? null, pack, product,
        });
        ctx.drugMolPerL = isNum(specs.drugMolPerL) ? specs.drugMolPerL : null;
      }
      if (kind === DISPERSE.KIND) {
        // orbitG 一定要由呼叫端給（data/env.json 的 cabin.g／outside.g，那裡有 NASA 的出處）：
        // 沒有就不排重力歷程，乳析那一格回「空」，不替使用者假設重力
        const orbitG = sim?.environment?.g?.value ?? null;
        ctx.g = sim === null || !isNum(orbitG) ? null : gravityProfile(sim, history, { orbitG });
        ctx.containerHeightMm = isNum(specs.containerHeightMm) ? specs.containerHeightMm : null;
      }
      if (kind === CARRIER.KIND && isNum(specs.r0Nm)) ctx.r0Nm = specs.r0Nm;
      ctx.limit = limitPct; ctx.limitSource = limitSource;
      return project(prior, history, { models: MODELS, kins: data, ctx });
    });
  }

  // 三、四、類別自己的終點包裝：成核 → 聚集體、Weibull → 效價。
  // 包裝過的那一份才進表，原樣那一份只補「包裝沒有帶到的終點」（例如成核算不出來時那一條 assay）——
  // 兩份都進表的話，同一個終點會出現兩次（疫苗的 potency 曾經就是這樣，限制線還掛在看不到的那一份上）
  if (modelRes !== null) {
    const wrapped = kind === NUCLEATION.KIND
      ? keep('aggregate', () => aggregateEndpoint(modelRes, {
        initialPct: isNum(specs.initialAggregatePct) ? specs.initialAggregatePct : null,
        maxPct: isNum(specs.aggregatePct) ? specs.aggregatePct : null,
        // AGG_RULES 的代號（現在只有 ivig），使用者自己填；不從類別猜——猜錯會掛上一條別人的藥典上限
        productKind: isText(specs.aggregateRuleId) ? specs.aggregateRuleId : null,
      }))
      : kind === WEIBULL.KIND
        ? keep('potency', () => potencyEndpoint(modelRes, {
          minPotencyPct: isNum(specs.minPotencyPct) ? specs.minPotencyPct : null,
          maxLogLoss: isNum(specs.maxLogLoss) ? specs.maxLogLoss : null,
        }))
        : null;
    if (wrapped === null) {
      // 其他類別：模型自己那幾個終點（含量、頂空氧、油滴、乳析、包封率…）照原樣進表
      take('model', modelRes);
    } else {
      take(kind === NUCLEATION.KIND ? 'aggregate' : 'potency', wrapped);
      const covered = new Set(Object.keys(wrapped.endpoints));
      const rest = Object.fromEntries(Object.entries(modelRes.endpoints).filter(([id]) => !covered.has(id)));
      if (Object.keys(rest).length) { results.push(modelRes); for (const row of rowsOf({ ...modelRes, endpoints: rest }, { from: 'model', extra: modelRes.extra ?? null })) cand.push(row); }
    }
  }

  // 四之二、其他類別也想看效價：從剩餘含量推一條上限（不是量到的效價，PINNED 會把那一句挑出來）
  if (modelRes !== null && kind !== WEIBULL.KIND && isNum(specs.minPotencyPct) && isObj(modelRes.endpoints.assay)) {
    take('potency', keep('potency', () => potencyFromAssay(modelRes.endpoints.assay, { minPotencyPct: specs.minPotencyPct })));
  }

  // 五、溫度監測標籤走了幾成：型別由使用者填，程式不替任何疫苗猜
  if (history !== null && isText(specs.vvmType) && data.potency) {
    take('vvm', keep('vvm', () => vvmUsed(specs.vvmType, history, { table: data.potency })));
  }

  // 六、降解產物（ICH Q3B）：從引擎每一軸「用掉幾成」換回百分點
  const lossPct = lossOverTime(sim, allowedPct);
  // 使用者自己填的劑型優先；沒填就照類別帶（CLASS_PRODUCT_KIND），兩個都沒有才是 null
  const q3bKind = isText(specs.productKind) ? specs.productKind
    : (isObj(prior) && isText(prior.classId) ? CLASS_PRODUCT_KIND[prior.classId] ?? null : null);
  if (lossPct !== null) {
    take('impurity', keep('impurity', () => impurities({
      lossPct,
      maxDailyDoseMg: isNum(specs.maxDailyDoseMg) ? specs.maxDailyDoseMg : null,
      productKind: q3bKind,
      totalSpecPct: isNum(specs.totalDegradantPct) ? specs.totalDegradantPct : null,
    })));
  }

  // 七、次可見微粒：交的是藥典上限與這一趟的事件次數，不是顆數的預測值
  if (history !== null) {
    const riskFlags = [];
    if (isObj(formulation)) {
      if (isText(formulation.surfactant?.name) && /polysorbate|聚山梨醇酯|tween/i.test(formulation.surfactant.name)) riskFlags.push('polysorbate');
      if (formulation.container?.closure === 'syringe' || specs.containerType === 'syringe') riskFlags.push('siliconeOil');
    }
    const aggRow = cand.find(r => r.endpointId === 'aggregate');
    if (aggRow?.extra?.riskToParticles === true) riskFlags.push('aggregate');
    take('particles', keep('particles', () => particles({
      history, sim,
      containerMl: isNum(specs.containerMl) ? specs.containerMl : (isNum(formulation?.fillMl) ? formulation.fillMl : null),
      method: isText(specs.particleMethod) ? specs.particleMethod : null,
      baseline: isObj(specs.particleBaseline) ? specs.particleBaseline : null,
      perEvent: isObj(specs.particlePerEvent) ? specs.particlePerEvent : null,
      riskFlags,
    })));
  }

  // 八、容器封蓋：艙壓與封口當下瓶內的壓力差，針筒另外算推桿位移
  if (history !== null && isNum(sim?.environment?.pressurePa?.value) && isObj(formulation)) {
    take('closure', keep('closure', () => closure({
      history,
      pressurePa: sim.environment.pressurePa.value,
      container: {
        type: specs.containerType ?? (formulation.container?.closure === 'syringe' ? 'syringe' : 'vial'),
        headspaceMl: formulation.headspace?.ml ?? null,
        fillMl: formulation.fillMl ?? null,
        fillTempC: isNum(specs.fillTempC) ? specs.fillTempC : null,
        fillPressurePa: isNum(specs.fillPressurePa) ? specs.fillPressurePa : null,
        innerDiameterMm: isNum(specs.innerDiameterMm) ? specs.innerDiameterMm : null,
        holdKPa: isNum(specs.holdKPa) ? specs.holdKPa : null,
        breakLooseN: isNum(specs.breakLooseN) ? specs.breakLooseN : null,
      },
    })));
  }

  // 九、粉劑與凍乾：殘餘水分、玻璃轉移溫度餘裕、重構後那一段
  if (history !== null && isObj(solid)) {
    take('solid', keep('solid', () => {
      const moisture = packResult === null
        ? null
        : moistureIngressFromPack(packResult, { humidityPct: isNum(specs.humidityPct) ? specs.humidityPct : null });
      const m = isObj(built?.model) && isNum(built.model.kRefPerMonth) ? built.model : null;
      return solidProjection(solid, history, {
        solution: m === null ? undefined : {
          kRefPerMonth: m.kRefPerMonth, refTempC: m.refTempC,
          eaKJ: isNum(m.activationEnergy) ? m.activationEnergy / 1000 : null,
          grade: '算', sources: [],
        },
        moistureGPerDay: moisture?.gPerDay ?? null,
        moistureSources: moisture?.sources ?? [],
        limitPct, limitSource,
        moistureLimitPct: isNum(specs.moistureLimitPct) ? specs.moistureLimitPct : null,
        moistureLimitSource: isText(specs.moistureLimitSource) ? specs.moistureLimitSource : null,
      });
    }));
  }

  // 同一個終點只留一列。挑法寫死在這裡，不靠先後順序：
  //   · assay（剩餘含量）：引擎算得出數字就用引擎的（spec 第 2 條，同一頁不可以有兩個含量）；
  //     引擎那一軸是空的、而類別模型算得出來（例如易氧化類走氧氣鏈鎖模型），就用模型那一份，
  //     不然使用者會看到一個空格、旁邊卻有一條算得出來的曲線。
  //   · 其他終點：有數字的贏沒數字的；都有數字就留先放進來的那一份（包裝過的一定先放）。
  const better = (a, b) => {
    if (a.endpointId === 'assay') {
      const aNum = isNum(a.final), bNum = isNum(b.final);
      if (aNum !== bNum) return aNum ? a : b;
      return a.from === 'engine' ? a : b;
    }
    return isNum(a.final) || !isNum(b.final) ? a : b;
  };
  // 勝出的那一列沒有規格線、被淘汰的那一列有，就把規格線接過去：規格是產品的屬性，
  // 不是「哪一個模型畫了這條曲線」的屬性（例如聚集模型算得出含量曲線，但它不負責含量的下限）。
  // 第幾天碰到規格一定要照勝出的那條曲線重算：直接沿用被淘汰那一列的天數，會變成一條曲線配另一條的天數
  const merge = (win, lose) => {
    if (isNum(win.limit) || !isNum(lose.limit)) return win;
    return freeze({ ...win, limit: lose.limit, limitSource: lose.limitSource,
      daysToLimit: dayAtLimit(win.t, win.y, lose.limit, win.direction) });
  };
  const picked = new Map();
  for (const row of cand) {
    const had = picked.get(row.endpointId);
    if (!had) { picked.set(row.endpointId, row); continue; }
    const win = better(had, row);
    picked.set(row.endpointId, merge(win, win === had ? row : had));
  }
  const table = [...picked.values()];

  // 最先碰到規格的那一個終點。含量那一列可能不是標準結果（引擎算的那一份不是），所以照留下來的表比一次
  let first = null;
  for (const r of table) if (isNum(r.daysToLimit) && (first === null || r.daysToLimit < first.day)) first = { endpointId: r.endpointId, kind: r.kind, day: r.daysToLimit };

  return freeze({
    version: ENDPOINTS_VERSION,
    results: freeze(results),
    table: freeze(table),
    first: first === null ? null : freeze({ ...first }),
    problems: freeze(problems),
  });
}

export const ENDPOINT_LIMITS = freeze({
  version: ENDPOINTS_VERSION,
  kinVersion: KIN_VERSION,
  pinnedIds: freeze(PINNED.map(p => p.id)),
  models: freeze(Object.keys(MODELS)),
});

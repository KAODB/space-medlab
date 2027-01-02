// 非一級模型的共同介面：五個模型（成核、Weibull、氧氣鏈鎖、懸液乳劑、奈米載體）與五組終點（降解產物、聚集體、
// 效價、微粒、容器封蓋）都照同一個形狀進出，畫面才接得起來。
// 純計算：不 import 畫面、不連網、不讀檔，資料由呼叫端傳進來（data/kin-<模型>.json）；回傳的物件一律凍結。
//
// 四條規矩，違反哪一條就不要出貨：
//   1. 終點只有 ENDPOINTS 登記過的才算數。名稱、單位、往哪個方向壞由這裡定，模組不准自己改——
//      不然同一個「聚集體 %」在兩個模組裡會變成兩種單位，畫面疊不起來、firstToFail 也比不出先後。
//   2. 算不出來就回 grade:'空' 並在 missing 列出是哪一個參數，不准 throw、不准用預設值頂替。
//      throw 會讓整份報告掉一塊（使用者只看到錯誤訊息）；用預設值頂替會讓看的人以為那是量出來的。
//   3. 彙總值不准手填。loadKin 會從 members 把每個參數的幾何平均與樣本數重算一次，跟檔案裡存的對不起來就 throw，
//      訊息說得出是哪一類、哪一格、差多少（同 prior.js 的第 2 條規矩：存的那一份只是給人看的，對帳以重算為準）。
//   4. 沒有數字的地方回 null，不用 0 頂替；null 一定要說得出是哪一種空（unmeasured／notFound）。
//
// 時間軸的約定（historyOf 與 integrate 都照這一條）：history.tempC[0] 是第 0 天那一刻的溫度，
// 之後每一個 tempC[i] 是「結束在第 i 點的那一格」的平均動力學溫度（simulate 的 record 就是這樣記的）。
// 所以第 i 格（t[i] 到 t[i+1]）用的溫度是 tempC[i+1]，不是 tempC[i]。恆溫時兩種取法一樣，有升降溫時差很多。

export const KIN_VERSION = 'kin/1';
export const R_GAS = 8.314;            // J/(mol·K)，跟 prior.js 的 LIMITS.gasConstant 同值
export const DAYS_PER_MONTH = 30.4375; // 跟 prior.js 的 LIMITS.daysPerMonth 同值

const K0 = 273.15;
const GRADES = ['算', '理', '空', '—']; // 算＝由使用者自己的數據算、理＝由類別文獻值推、空＝沒有數字、—＝這個終點對這種產品不適用
const GAPS = ['unmeasured', 'notFound'];
const READ_LEVELS = ['fulltext', 'abstract', 'document']; // document＝官方文件（ICH、世界衛生組織、NASA 技術報告、藥典），那種沒有 PMID
const REL_TOL = 1e-9;                  // 彙總值重算跟存檔的相對誤差
// 出處要核得回去的兩條正則。同樣兩條在 test/_bi.mjs 也寫了一份，故意不共用：
// 共用的話這裡改壞了、測試會跟著一起錯，等於沒有人在看
const CITE_ID = /PMID \d+|doi 10\.|PMC\d+/i;
const CITE_YEAR = /\d{4};\S*\d/;

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`kinetics：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = x => isText(x?.zh) && isText(x?.en);
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => String(Number(x.toPrecision(n)));
const hasCjk = s => /[\u3400-\u9fff]/.test(s);

// ── 終點登記表 ──
// unit 是會印在畫面上的字串（中文），direction 是「往哪個方向算壞掉」：
// down＝掉到規格下限算壞（剩餘含量、效價、包封率、玻璃轉移溫度的餘裕）；up＝升到規格上限算壞（降解產物、聚集體、粒徑、顆數）。
// headspaceO2 的方向 SPEC 沒有寫，這裡訂成 up（氧氣漏進去才是壞事），理由寫在 docs/非一級模型介面.md；要改的話連同那一份一起改。
// particles10／particles25 的 10 與 25 是微米，照代號讀出來的（次可見微粒一向量這兩個尺寸）。
const E = (id, zh, en, unit, direction) => [id, { id, name: bi(zh, en), unit, direction }];
export const ENDPOINTS = freeze(Object.fromEntries([
  E('assay', '剩餘含量', 'Remaining content', '%', 'down'),
  E('degradantSingle', '單一降解產物', 'Largest single degradation product', '%', 'up'),
  E('degradantTotal', '降解產物總量', 'Total degradation products', '%', 'up'),
  E('aggregate', '聚集體', 'Aggregates', '%', 'up'),
  E('potency', '效價', 'Potency', '%', 'down'),
  E('potencyLog', '效價掉幾個 log10', 'Potency loss in log10', 'log10', 'up'),
  E('dropletNm', '油滴直徑', 'Oil droplet diameter', '奈米', 'up'),
  E('creamMm', '乳析位移', 'Creaming front displacement', '毫米', 'up'),
  E('encapsulation', '包封率', 'Encapsulation efficiency', '%', 'down'),
  E('lysoLipid', '溶血磷脂', 'Lysophospholipid', '%', 'up'),
  E('particleNm', '粒徑', 'Particle size', '奈米', 'up'),
  E('particles10', '每容器 10 微米以上的顆數', 'Particles of 10 um and above per container', '顆／容器', 'up'),
  E('particles25', '每容器 25 微米以上的顆數', 'Particles of 25 um and above per container', '顆／容器', 'up'),
  E('headspaceO2', '頂空氧', 'Headspace oxygen', '%', 'up'),
  E('closureDeltaKPa', '封蓋內外壓差', 'Pressure difference across the closure', '千帕', 'up'),
  E('plungerMm', '針筒推桿位移', 'Syringe plunger displacement', '毫米', 'up'),
  E('tgMarginK', '玻璃轉移溫度離儲存溫度幾度', 'Margin between the glass transition and the storage temperature', 'K', 'down'),
  E('moisturePct', '殘餘水分', 'Residual moisture', '%', 'up'),
  E('vvmUsedPct', '溫度監測標籤走了幾成', 'Share of the vaccine vial monitor used up', '%', 'up'),
]));

// ── 哪一類走哪一個模型 ──
export const CLASS_MODEL = freeze({
  'bio-aggregation': 'nucleation',
  'bio-vaccine': 'weibull',
  'sm-oxidizable': 'oxygenChain',
  'phys-disperse': 'disperse',
  'nano-carrier': 'carrier',
});
/** 沒列到的類別一律走一級反應 */
export const modelOf = classId => CLASS_MODEL[classId] ?? 'firstOrder';

// ── 溫度歷程 ──

/** simulate() 的結果 → { tDays, tempC, minC, maxC }。tempC 取 mkt；時間不是嚴格遞增的點（換段那一秒的重複點）去掉 */
export function historyOf(sim) {
  need(isObj(sim) && Array.isArray(sim.t) && isObj(sim.tempC), 'historyOf 要給 plan.js 的 simulate() 回傳值');
  const { min, mean, max, mkt } = sim.tempC;
  for (const [name, a] of [['t', sim.t], ['tempC.min', min], ['tempC.mean', mean], ['tempC.max', max], ['tempC.mkt', mkt]]) {
    need(Array.isArray(a), `historyOf：simulate 的 ${name} 不是陣列`);
    need(a.length === sim.t.length, `historyOf：simulate 的 ${name} 有 ${a.length} 點，t 有 ${sim.t.length} 點，兩邊要一樣長`);
  }
  const tDays = [], tempC = [], minC = [], maxC = [];
  sim.t.forEach((x, i) => {
    if (!isNum(x)) fail(`historyOf：simulate 的 t 第 ${i + 1} 點不是數字，收到 ${x}`);
    if (tDays.length && x <= tDays.at(-1)) return; // 換段那一秒的重複點：時間沒有往前走的點一律丟掉
    for (const [name, v] of [['tempC.mkt', mkt[i]], ['tempC.min', min[i]], ['tempC.max', max[i]]]) need(isNum(v), `historyOf：simulate 的 ${name} 第 ${i + 1} 點不是數字，收到 ${v}`);
    tDays.push(x); tempC.push(mkt[i]); minC.push(min[i]); maxC.push(max[i]);
  });
  need(tDays.length >= 2, `historyOf：去掉重複點之後只剩 ${tDays.length} 點，至少要 2 點`);
  return freeze({ tDays, tempC, minC, maxC });
}

/** 恆溫歷程。n＝幾格（回 n+1 點） */
export function constantHistory({ days, tempC, n = 240 } = {}) {
  need(isNum(days) && days > 0, `constantHistory：days 要是正數，收到 ${days}`);
  need(isNum(tempC), `constantHistory：tempC 要是數字，收到 ${tempC}`);
  need(Number.isInteger(n) && n >= 1, `constantHistory：n 要是 1 以上的整數，收到 ${n}`);
  const tDays = Array.from({ length: n + 1 }, (_, i) => days * i / n), same = tDays.map(() => tempC);
  return freeze({ tDays, tempC: same, minC: [...same], maxC: [...same] });
}

/** 把 fromC 量到的速率常數換到 toC。eaKJ 是 kJ/mol */
export function arrhenius(k, eaKJ, fromC, toC) {
  need(isNum(k) && k > 0, `arrhenius：k 要是大於 0 的數字，收到 ${k}`);
  need(isNum(eaKJ) && eaKJ > 0, `arrhenius：eaKJ 要是大於 0 的數字，收到 ${eaKJ}`);
  need(isNum(fromC) && isNum(toC), `arrhenius：溫度要是數字，收到 ${fromC} 與 ${toC}`);
  return k * Math.exp(-eaKJ * 1000 / R_GAS * (1 / (toC + K0) - 1 / (fromC + K0)));
}

/**
 * 四階 Runge–Kutta。rhs(y, tempC, tDays) 回 dy/dt（每天），每一格內溫度當常數（用這一格結束那一點的溫度，見檔頭的約定）。
 * 回傳每個歷程點上的 y（含第 0 點的 y0），所以長度跟 history.tDays 一樣。
 */
export function integrate(rhs, y0, history, { maxStepDays = 0.25 } = {}) {
  need(typeof rhs === 'function', 'integrate：rhs 要是函式');
  need(Array.isArray(y0) && y0.length > 0 && y0.every(isNum), `integrate：y0 要是至少一個數字的陣列，收到 ${JSON.stringify(y0)}`);
  checkHistory(history, 'integrate');
  need(isNum(maxStepDays) && maxStepDays > 0, `integrate：maxStepDays 要是正數，收到 ${maxStepDays}`);
  const { tDays, tempC } = history, n = y0.length;
  const call = (y, T, t) => {
    const d = rhs(y, T, t);
    need(Array.isArray(d) && d.length === n, `integrate：rhs 要回 ${n} 個數字的陣列，在第 ${sig(t, 6)} 天收到 ${JSON.stringify(d)}`);
    need(d.every(isNum), `integrate：rhs 在第 ${sig(t, 6)} 天回了非數字：${JSON.stringify(d)}`);
    return d;
  };
  let y = [...y0];
  const out = [[...y]];
  for (let i = 0; i + 1 < tDays.length; i++) {
    const span = tDays[i + 1] - tDays[i], T = tempC[i + 1], steps = Math.max(1, Math.ceil(span / maxStepDays)), h = span / steps;
    let t = tDays[i];
    for (let s = 0; s < steps; s++) {
      const k1 = call(y, T, t);
      const k2 = call(y.map((v, j) => v + h / 2 * k1[j]), T, t + h / 2);
      const k3 = call(y.map((v, j) => v + h / 2 * k2[j]), T, t + h / 2);
      const k4 = call(y.map((v, j) => v + h * k3[j]), T, t + h);
      y = y.map((v, j) => v + h / 6 * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]));
      t = s === steps - 1 ? tDays[i + 1] : t + h;
    }
    out.push([...y]);
  }
  return freeze(out);
}

function checkHistory(history, who) {
  need(isObj(history), `${who}：history 要是 historyOf() 或 constantHistory() 的回傳值`);
  const { tDays, tempC, minC, maxC } = history;
  for (const [name, a] of [['tDays', tDays], ['tempC', tempC], ['minC', minC], ['maxC', maxC]]) {
    need(Array.isArray(a) && a.length >= 2, `${who}：history.${name} 要是至少 2 點的陣列`);
    need(a.length === tDays.length, `${who}：history.${name} 有 ${a.length} 點，tDays 有 ${tDays.length} 點，四個陣列要等長`);
    need(a.every(isNum), `${who}：history.${name} 有不是數字的點`);
  }
  for (let i = 1; i < tDays.length; i++) need(tDays[i] > tDays[i - 1], `${who}：history.tDays 要嚴格遞增，第 ${i} 點 ${tDays[i - 1]} 之後是 ${tDays[i]}`);
}

// ── 標準回傳 ──

/** 第幾天碰到規格（線性內插）。沒有碰到回 null；一開始就在界外回第一點的天數 */
export function dayAtLimit(t, y, limit, direction) {
  if (!isNum(limit)) return null;
  const past = v => (direction === 'down' ? v <= limit : v >= limit);
  let prevI = -1;
  for (let i = 0; i < y.length; i++) {
    if (!isNum(y[i])) continue;
    if (past(y[i])) {
      if (prevI < 0) return t[i];
      const a = y[prevI], b = y[i];
      return a === b ? t[i] : t[prevI] + (t[i] - t[prevI]) * (limit - a) / (b - a);
    }
    prevI = i;
  }
  return null;
}

/**
 * 組出並凍結標準回傳。每個終點呼叫端給 { t, y, grade, gapKind, why, sources, limit, limitSource }，
 * 名稱、單位、方向照 ENDPOINTS 填，final 與 daysToLimit 由這裡算——那兩格手填過一次就會跟曲線對不上。
 */
export function result(kind, endpoints, { assumptions = [], missing = [] } = {}) {
  need(isText(kind), `result：kind 要是字串，收到 ${kind}`);
  need(isObj(endpoints) && Object.keys(endpoints).length > 0, 'result：endpoints 至少要有一個終點');
  need(Array.isArray(assumptions) && assumptions.every(isBi), 'result：assumptions 要是一串中英文都有的句子');
  need(Array.isArray(missing) && missing.every(isText), 'result：missing 要是一串參數名稱');

  const out = {};
  for (const [id, e] of Object.entries(endpoints)) {
    const reg = ENDPOINTS[id], at = `result：終點「${id}」`;
    need(reg, `${at}不在登記表裡。現有的是：${Object.keys(ENDPOINTS).join('、')}`);
    need(isObj(e), `${at}要是物件`);
    for (const k of ['id', 'name', 'unit', 'direction', 'final', 'daysToLimit']) need(!(k in e), `${at}不要自己填 ${k}，那一格由 result 照登記表或曲線填`);
    need(Array.isArray(e.t) && e.t.length >= 1 && e.t.every(isNum), `${at}的 t 要是一串數字（天）`);
    for (let i = 1; i < e.t.length; i++) need(e.t[i] > e.t[i - 1], `${at}的 t 要嚴格遞增，第 ${i} 點 ${e.t[i - 1]} 之後是 ${e.t[i]}`);
    need(Array.isArray(e.y) && e.y.length === e.t.length, `${at}的 y 有 ${e.y?.length} 點，t 有 ${e.t.length} 點，要等長`);
    need(e.y.every(v => v === null || isNum(v)), `${at}的 y 只能放數字或 null，不要用 0 頂替`);
    need(GRADES.includes(e.grade), `${at}的等級只能是 ${GRADES.join('／')}，收到 ${e.grade}`);
    const blank = e.grade === '空' || e.grade === '—';
    need(!blank || e.y.every(v => v === null), `${at}的等級是「${e.grade}」，y 就要整串是 null`);
    need(blank || e.y.some(isNum), `${at}的等級是「${e.grade}」，y 就要至少有一個數字`);
    need(e.grade === '空' ? GAPS.includes(e.gapKind) : (e.gapKind ?? null) === null, `${at}：gapKind 只有等級是「空」的時候才有，而且只能是 ${GAPS.join(' 或 ')}；現在等級「${e.grade}」、gapKind ${JSON.stringify(e.gapKind ?? null)}`);
    need(isBi(e.why), `${at}缺中文或英文的 why`);
    need(!hasCjk(e.why.en), `${at}的 why.en 裡有中文字`);
    need(Array.isArray(e.sources) && e.sources.every(isText), `${at}的 sources 要是一串出處文字（沒有就放空陣列）`);
    const limit = e.limit ?? null, limitSource = e.limitSource ?? null;
    need(limit === null || isNum(limit), `${at}的 limit 要是數字或 null，收到 ${limit}`);
    need(limit === null ? limitSource === null : isText(limitSource), `${at}：有規格就要有 limitSource（出處），沒規格就兩格都是 null`);
    const final = e.y.at(-1) ?? null;
    out[id] = { id, name: reg.name, unit: reg.unit, direction: reg.direction, t: [...e.t], y: [...e.y], final, limit, limitSource, daysToLimit: dayAtLimit(e.t, e.y, limit, reg.direction), grade: e.grade, ...(e.grade === '空' ? { gapKind: e.gapKind } : {}), why: bi(e.why.zh, e.why.en), sources: [...e.sources] };
  }
  return freeze({ version: KIN_VERSION, kind, endpoints: out, assumptions: assumptions.map(a => bi(a.zh, a.en)), missing: [...missing] });
}

// ── 一級反應 ──

/** 從 priorFor() 的回傳值取出一級反應要的三個數字。查不到速率就是 kRefPerMonth: null */
export function paramsFromPrior(prior) {
  need(isObj(prior) && isText(prior.classId) && isObj(prior.eaKJ) && isObj(prior.refRate), 'paramsFromPrior 的參數要是 prior.js 的 priorFor() 回傳值');
  return freeze({
    kRefPerMonth: isNum(prior.refRate.kPerMonth) ? prior.refRate.kPerMonth : null,
    refTempC: isNum(prior.refRate.tempC) ? prior.refRate.tempC : null,
    eaKJ: isNum(prior.eaKJ.mid) ? prior.eaKJ.mid : null,
  });
}

/**
 * 一級反應 ＋ 阿瑞尼士：沿著歷程把 ∫k dt 累加起來，回含 assay 終點的標準結果。
 * params = { kRefPerMonth, refTempC, eaKJ }，任何一個是 null 就回 grade:'空' 並在 missing 列出，不 throw。
 * ctx（選填）= { grade, sources, gapKind, limit, limitSource, why, assumptions }：預設 grade 是「理」，
 * 因為這支的參數通常來自類別先驗；使用者自己填了兩個溫度點的話，呼叫端傳 grade:'算'。
 */
export function firstOrder(params, history, ctx = {}) {
  need(isObj(params), 'firstOrder：params 要是 { kRefPerMonth, refTempC, eaKJ }');
  checkHistory(history, 'firstOrder');
  need(isObj(ctx), 'firstOrder：ctx 要是物件');
  const { tDays, tempC } = history, sources = ctx.sources ?? [], limit = ctx.limit ?? null, limitSource = ctx.limitSource ?? null;
  const missing = ['kRefPerMonth', 'refTempC', 'eaKJ'].filter(k => !isNum(params[k]));
  need(!missing.includes('kRefPerMonth') || params.kRefPerMonth === null || params.kRefPerMonth === undefined, `firstOrder：kRefPerMonth 要是數字或 null，收到 ${params.kRefPerMonth}`);
  if (missing.length) {
    return result('firstOrder', { assay: { t: [...tDays], y: tDays.map(() => null), grade: '空', gapKind: ctx.gapKind ?? 'notFound', limit: null, limitSource: null, sources,
      why: ctx.why ?? bi(`一級反應算不出來：${missing.join('、')}沒有數字。`, `The first-order projection cannot be computed: ${missing.join(', ')} ${missing.length > 1 ? 'have' : 'has'} no value.`) } },
    { assumptions: ctx.assumptions ?? [], missing });
  }
  const { kRefPerMonth: kRef, refTempC, eaKJ } = params;
  const y = [100], extrapolated = new Set();
  let kt = 0;
  for (let i = 0; i + 1 < tDays.length; i++) {
    const T = tempC[i + 1], k = T === refTempC ? kRef : arrhenius(kRef, eaKJ, refTempC, T);
    if (T !== refTempC) extrapolated.add(true);
    kt += k * (tDays[i + 1] - tDays[i]) / DAYS_PER_MONTH;
    y.push(100 * Math.exp(-kt));
  }
  const lo = Math.min(...tempC), hi = Math.max(...tempC);
  const why = ctx.why ?? bi(
    `照一級反應與阿瑞尼士公式算：${refTempC} °C 每月 k＝${sig(kRef, 3)}、活化能 ${sig(eaKJ, 4)} kJ/mol`
    + (extrapolated.size ? `，這一趟走過 ${sig(lo, 4)} 到 ${sig(hi, 4)} °C，不在參考溫度的那幾格是外推、不是量到的` : '')
    + `，${sig(tDays.at(-1), 4)} 天剩 ${sig(y.at(-1), 4)}%。`,
    `Computed as a first-order reaction following the Arrhenius equation: k = ${sig(kRef, 3)} per month at ${refTempC} °C with an activation energy of ${sig(eaKJ, 4)} kJ/mol`
    + (extrapolated.size ? `; the run spans ${sig(lo, 4)} to ${sig(hi, 4)} °C, and every interval away from the reference temperature is an extrapolation rather than a measurement` : '')
    + `, leaving ${sig(y.at(-1), 4)}% after ${sig(tDays.at(-1), 4)} days.`);
  return result('firstOrder', { assay: { t: [...tDays], y, grade: ctx.grade ?? '理', limit, limitSource, why, sources } }, { assumptions: ctx.assumptions ?? [], missing: [] });
}

// ── 模型自己的資料檔 ──

const kins = new WeakSet();

/** 載入並對帳一個 data/kin-<模型>.json。spec = { kind, params: [{ name, unit, positive }] } */
export function loadKin(json, spec) {
  need(isObj(spec) && isText(spec.kind) && Array.isArray(spec.params) && spec.params.length > 0, 'loadKin：spec 要是 { kind, params: [{ name, unit, positive }] }');
  spec.params.forEach((p, i) => need(isObj(p) && isText(p.name) && isText(p.unit) && typeof p.positive === 'boolean', `loadKin：spec.params 第 ${i + 1} 個要是 { name, unit, positive }`));
  const names = spec.params.map(p => p.name);
  need(new Set(names).size === names.length, 'loadKin：spec.params 有重複的參數名稱');

  need(isObj(json), 'loadKin：資料不是物件');
  need(json.schema === KIN_VERSION, `loadKin：schema 要是 ${KIN_VERSION}，收到 ${json.schema}`);
  need(json.kind === spec.kind, `loadKin：這一份的 kind 是「${json.kind}」，spec 要的是「${spec.kind}」`);
  need(isBi(json.what) && isText(json.generatedBy), 'loadKin：缺 what（中英文各一句）或 generatedBy');
  need(isObj(json.sources) && Object.keys(json.sources).length > 0, 'loadKin：sources 是空的');
  need(isObj(json.classes) && Object.keys(json.classes).length > 0, 'loadKin：classes 是空的');

  const lib = structuredClone(json);
  // 哪幾筆出處只被官方文件引用：那幾筆沒有 PMID／DOI，照共同段落第 2 條改驗文件編號或年份＋網址
  const docOnly = new Set(Object.keys(lib.sources));
  for (const c of Object.values(lib.classes)) for (const m of c.members ?? []) if (m?.readLevel !== 'document') docOnly.delete(m?.source);
  for (const [k, s] of Object.entries(lib.sources)) {
    const at = `loadKin：出處「${k}」`;
    need(isObj(s) && isText(s.text), `${at}沒有寫文字（期刊、年、卷、頁或 DOI）`);
    need(isText(s.url) && /^https:\/\//.test(s.url), `${at}的 url 要是 https 網址，收到 ${s.url}`);
    if (docOnly.has(k)) need(/\d{4}/.test(s.text) || /[A-Z]{2,}[- ]?\d/.test(s.text), `${at}只被官方文件引用，出處文字要有文件編號或年份：${s.text}`);
    else {
      need(CITE_ID.test(s.text), `${at}的文字沒有 PMID、DOI 或 PMC 編號，核不回去：${s.text}`);
      need(CITE_YEAR.test(s.text), `${at}的文字沒有「年;卷頁」那一段，核不回去：${s.text}`);
    }
  }

  for (const [classId, c] of Object.entries(lib.classes)) {
    const at = `loadKin：類別「${classId}」`;
    need(isObj(c), `${at}要是物件`);
    need(isNum(c.refTempC), `${at}的 refTempC 要是數字，收到 ${c.refTempC}`);
    need(isObj(c.params), `${at}缺 params`);
    need(Array.isArray(c.members), `${at}缺 members（沒有成員就放空陣列）`);
    need(Array.isArray(c.gaps), `${at}缺 gaps（查不到什麼要照實寫，沒有就放空陣列）`);
    c.gaps.forEach((g, i) => need(isBi(g), `${at}的第 ${i + 1} 條 gaps 缺中文或英文`));
    need(Object.keys(c.params).sort().join() === [...names].sort().join(), `${at}的 params 是 ${Object.keys(c.params).join('、')}，spec 要的是 ${names.join('、')}`);

    c.members.forEach((m, i) => {
      const where = `${at}第 ${i + 1} 個成員（${m?.compound?.zh ?? '?'}）`;
      need(isObj(m), `${where}要是物件`);
      need(isBi(m.compound), `${where}缺名稱`);
      need(isBi(m.conditions), `${where}沒有寫量測條件`);
      need(isNum(m.tempC), `${where}沒有溫度`);
      need(isObj(m.values) && Object.keys(m.values).length > 0, `${where}的 values 是空的`);
      for (const [k, v] of Object.entries(m.values)) {
        const p = spec.params.find(x => x.name === k);
        need(p, `${where}的 values 有 spec 沒有的參數「${k}」`);
        need(isNum(v), `${where}的 ${k} 要是數字，收到 ${v}`);
        need(!p.positive || v > 0, `${where}的 ${k} 要大於 0（幾何平均算不了 0 或負數），收到 ${v}`);
      }
      need(isText(m.reported), `${where}沒有寫原文逐字怎麼報的（含單位）`);
      need(m.conversion === null || isText(m.conversion), `${where}的 conversion 要是換算的算式或 null`);
      need(isText(m.source) && isObj(lib.sources[m.source]), `${where}的出處「${m.source}」不在 sources 裡——沒有一手出處的數字不收`);
      need(isBi(m.where), `${where}沒有寫數字在原文的哪裡`);
      need(READ_LEVELS.includes(m.readLevel), `${where}的 readLevel 只能是 ${READ_LEVELS.join('／')}，收到 ${m.readLevel}`);
      need(typeof m.usable === 'boolean', `${where}的 usable 要是 true 或 false`);
      // 不採用的成員照樣留著，但一定要說為什麼。默默丟掉一筆數字，等於偷偷把彙總值調好看
      need(m.usable ? m.whyNotUsable === null : isText(m.whyNotUsable), `${where}：usable 是 false 就要在 whyNotUsable 寫明為什麼，是 true 就要是 null`);
    });

    for (const p of spec.params) {
      const q = c.params[p.name], cell = `${at}的 params.${p.name}`;
      need(isObj(q), `${cell}要是物件`);
      need(q.unit === p.unit, `${cell}的單位寫「${q.unit}」，spec 是「${p.unit}」`);
      need(isBi(q.note), `${cell}沒有寫這個數字是怎麼來的`);
      need(Array.isArray(q.sourceIds) && q.sourceIds.every(id => isObj(lib.sources[id])), `${cell}的 sourceIds 有對不到 sources 的：${JSON.stringify(q.sourceIds)}`);
      // 彙總值重算：只收 usable 而且就在參考溫度量的成員，取幾何平均
      const used = c.members.filter(m => m.usable && m.tempC === c.refTempC && isNum(m.values[p.name])).map(m => m.values[p.name]);
      need(q.n === used.length, `${cell}的 n 寫 ${q.n}，實際有 ${used.length} 個可用成員（usable 且在 ${c.refTempC} °C）`);
      if (used.length === 0) {
        need(q.value === null, `${cell}沒有任何可用成員，value 就要是 null，不要填數字`);
      } else {
        need(q.value !== null && !('gapKind' in q), `${cell}有 ${used.length} 個可用成員，value 不該是 null`);
        const gm = 10 ** (used.reduce((s, x) => s + Math.log10(x), 0) / used.length);
        need(isNum(q.value) && Math.abs(q.value / gm - 1) < REL_TOL, `${cell}的 value 寫 ${q.value}，從 ${used.length} 個成員重算的幾何平均是 ${gm}——彙總值不准手填`);
        need(!p.positive || q.value > 0, `${cell}的 value 要大於 0，收到 ${q.value}`);
      }
      if (q.value !== null) need(!('gapKind' in q), `${cell}有數字，不該有 gapKind`);
      else {
        need(GAPS.includes(q.gapKind), `${cell}是 null，gapKind 只能是 ${GAPS.join(' 或 ')}：${q.gapKind}`);
        need(q.gapKind !== 'unmeasured' || q.sourceIds.length > 0, `${cell}標 unmeasured（確認沒人量過）要附證據：sourceIds 不能是空的`);
      }
    }
  }

  lib.spec = { kind: spec.kind, params: spec.params.map(p => ({ ...p })) };
  kins.add(freeze(lib));
  return lib;
}

/** 某一類的參數。沒有這一類就全部 null */
export function paramsFor(kin, classId) {
  need(kins.has(kin), 'paramsFor 的第一個參數要是 loadKin() 的回傳值');
  need(isText(classId), `paramsFor：classId 要是字串，收到 ${classId}`);
  const names = kin.spec.params.map(p => p.name), c = kin.classes[classId] ?? null;
  return freeze({
    values: Object.fromEntries(names.map(n => [n, c ? c.params[n].value : null])),
    meta: Object.fromEntries(names.map(n => [n, c ? c.params[n] : null])),
    refTempC: c ? c.refTempC : null,
  });
}

// ── 照類別挑模型 ──

/**
 * 照 CLASS_MODEL 挑模型算這一類。models／kins 由呼叫端傳進來（{ nucleation: fn, … }、{ nucleation: loadKin 的回傳值, … }），
 * 所以本檔不用 import 任何一個模型。一級反應自己算；該走的模型沒傳進來就回一個 assay 是「空」的結果，why 寫明是哪個模型沒載入。
 */
export function project(prior, history, { models = {}, kins: kinMap = {}, ctx = {} } = {}) {
  need(isObj(prior) && isText(prior.classId), 'project 的第一個參數要是 prior.js 的 priorFor() 回傳值');
  checkHistory(history, 'project');
  need(isObj(models) && isObj(kinMap) && isObj(ctx), 'project：models、kins、ctx 都要是物件');
  const kind = modelOf(prior.classId);
  const sources = Array.isArray(prior.sources) ? prior.sources.map(s => (isText(s) ? s : s?.text)).filter(isText) : [];
  if (kind === 'firstOrder') return firstOrder(paramsFromPrior(prior), history, { grade: '理', sources, ...ctx });

  const run = models[kind];
  if (typeof run !== 'function') {
    return result(kind, { assay: { t: [...history.tDays], y: history.tDays.map(() => null), grade: '空', gapKind: 'notFound', limit: null, limitSource: null, sources: [],
      why: bi(`「${prior.name?.zh ?? prior.classId}」要走 ${kind} 這個模型，但呼叫端沒有把它傳進來（models.${kind} 是空的），所以這一趟算不出任何終點。`,
        `"${prior.name?.en ?? prior.classId}" needs the ${kind} model, but the caller did not pass it in (models.${kind} is empty), so no endpoint could be computed on this run.`) } },
    { assumptions: [], missing: [] });
  }
  const kin = kinMap[kind] ?? null;
  const p = kin ? paramsFor(kin, prior.classId) : null;
  const out = run(p ? p.values : {}, history, { ...ctx, prior, kin, meta: p ? p.meta : null, refTempC: p ? p.refTempC : null });
  need(isObj(out) && out.version === KIN_VERSION && isObj(out.endpoints), `project：models.${kind} 沒有回 result() 組出來的標準結果`);
  return out;
}

/** 一串標準結果裡，哪一個終點最先碰到規格。全部都沒有碰到就回 null */
export function firstToFail(results) {
  need(Array.isArray(results), 'firstToFail 要給一串標準結果');
  let best = null;
  results.forEach((r, i) => {
    need(isObj(r) && r.version === KIN_VERSION && isObj(r.endpoints), `firstToFail：第 ${i + 1} 份不是 result() 組出來的標準結果`);
    for (const [endpointId, e] of Object.entries(r.endpoints)) {
      if (!isNum(e.daysToLimit)) continue;
      if (best === null || e.daysToLimit < best.day) best = { endpointId, kind: r.kind, day: e.daysToLimit };
    }
  });
  return best === null ? null : freeze(best);
}

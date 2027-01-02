// 自由配方 → 推估引擎吃得下的 product。使用者自己配：有效成分填一個、其他成分填幾個都行，每一味的反應速率常數
// 先查實測值，查不到就用 koh.js 向描述符最接近的化合物類推。純計算：不碰畫面，只 import 同樣純計算的 assay.js 與 koh.js。
import { classify, priorFor } from './prior.js';
// 通用常數（氣體常數、水的輻解產率、原子量、等級與六軸的名稱）沿用 data/insulin.json 那一份，連同它們的出處：
// 那些是水本身的性質與物理常數，不是胰島素的。凡是只有胰島素才成立的東西，一律不帶進來。
import { loadProduct } from './assay.js';
import { estimateKOH } from './koh.js';
import { groupsOf } from './groups.js';
// 安定性數據不只吃得下「兩個溫度各放一個月」：一整張試驗表（幾個溫度 × 幾個時間點）走 fit.js 一次擬合，
// 活化能帶 95% 信賴區間，還檢定得出一級反應配不配得上。四個數字那一條舊路一行都沒改。
import { fitStability, toExtrapStability } from './fit.js';
// 製劑條件（pH、緩衝、頂空氧、容器材質…）全部選填。沒填的時候這裡一行都不做事：
// normalise(null) 回 null、formulationErrors(null) 回空陣列，組出來的 product 逐字跟以前一樣。
import { formulationErrors, normalise as normaliseFormulation } from './formulation.js';
// 粉劑與凍乾（掛在 mix.solid，全部選填）。沒填的時候這裡一行都不做事：normaliseSolid(null) 回 null、
// solidErrors(null) 回空陣列，組出來的 product 逐字跟以前一樣。固體那一段的三個終點由 src/solid.js 自己算，
// 不經過主引擎——主引擎只會算溶液，所以 buildMix 組給它的 product 仍然是「重構後的溶液」那一份。
import { normaliseSolid, solidErrors } from './solid.js';

const ROLES = ['active', 'buffer', 'preservative', 'stabiliser', 'other'];
const CONTAINERS = ['vial', 'pen'];
const K0 = 273.15, WATER_MW = 18.015;
const MAX_POINTS = 2000, MAX_REMAIN_PCT = 110; // 一張試驗表最多幾個點、剩餘含量容許超過 100 多少（分析本身的誤差）
const MIN_LIMIT = 0.01, MAX_SOLIDS = 1000; // 每毫升最多溶 1000 毫克（就是 1 毫升的重量）

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isText = x => typeof x === 'string' && x.trim() !== '';
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = msg => { throw new Error(`mix：${msg}`); };
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig3 = x => String(Number(x.toPrecision(3)));
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';

const ROLE_NAME = {
  active: bi('有效成分', 'active ingredient'), buffer: bi('緩衝劑', 'buffer'), preservative: bi('防腐劑', 'preservative'),
  stabiliser: bi('安定劑', 'stabiliser'), other: bi('其他成分', 'other'),
};

/** 一味成分：使用者填的名稱與毫克數，加上查結構時拿到的分子量與描述符 */
function ingredientErrors(ing, where, add) {
  if (!isObj(ing)) return add(`${where}要是一個物件`, `${where} must be an object`);
  if (!isText(ing.name)) add(`${where}沒有名稱`, `${where} has no name`);
  if (!isNum(ing.mgPerMl) || ing.mgPerMl <= 0) add(`${where}的毫克／毫升要大於 0，收到 ${ing.mgPerMl}`, `${where}: mg/mL must be greater than 0, received ${ing.mgPerMl}`);
  if (!isNum(ing.mw) || ing.mw <= 0) add(`${where}沒有分子量：先查到結構才算得出莫耳濃度`, `${where} has no molecular weight: the structure must be looked up before a molar concentration can be computed`);
  if (ing.cid !== null && !Number.isInteger(ing.cid)) add(`${where}的 PubChem 編號要是整數或 null`, `${where}: the PubChem id must be an integer or null`);
  if (ing.d !== null && !(Array.isArray(ing.d) && ing.d.length === 8 && ing.d.every(isNum))) add(`${where}的描述符要是 8 個數字或 null`, `${where}: the descriptors must be 8 numbers or null`);
  if (ing.role !== undefined && !ROLES.includes(ing.role)) add(`${where}的角色只能是 ${ROLES.join('、')}`, `${where}: the role must be one of ${ROLES.join(', ')}`);
}

export function validateMix(mix, { pack = null } = {}) {
  const out = [], add = (zh, en) => { out.push(bi(zh, en)); };
  if (!isObj(mix)) { add('配方要是一個物件', 'The formulation must be an object'); return freeze(out); }
  if (!isText(mix.name)) add('配方沒有名稱', 'The formulation has no name');
  if (!isNum(mix.limitPct) || mix.limitPct <= MIN_LIMIT || mix.limitPct >= 100) add(`規格下限要在 ${MIN_LIMIT} 和 100 之間，收到 ${mix.limitPct}`, `The specification limit must be between ${MIN_LIMIT} and 100, received ${mix.limitPct}`);
  if (!CONTAINERS.includes(mix.container)) add(`容器只能是 ${CONTAINERS.join(' 或 ')}`, `The container must be ${CONTAINERS.join(' or ')}`);
  ingredientErrors(mix.active, '有效成分', add);
  const others = mix.others ?? [];
  if (!Array.isArray(others)) add('其他成分要是一個陣列', 'The other ingredients must be an array');
  else others.forEach((o, i) => ingredientErrors(o, `第 ${i + 1} 味其他成分`, add));
  const names = [mix.active?.name, ...others.map(o => o?.name)].filter(isText).map(slug);
  if (new Set(names).size !== names.length) add('有兩味成分的名稱一樣，分不出來', 'Two ingredients have the same name and cannot be told apart');
  if (mix.stability !== null && mix.stability !== undefined) stabilityErrors(mix.stability, add);
  if (mix.ownRate !== null && mix.ownRate !== undefined) {
    const o = mix.ownRate;
    if (!isObj(o)) add('分子自己的速率要是一個物件', 'The molecule\u2019s own rate must be an object');
    else {
      if (!isNum(o.halfLifeDays) || o.halfLifeDays <= 0) add(`25 °C 半衰期要是大於 0 的天數，收到 ${o.halfLifeDays}`, `The half-life at 25 °C must be a positive number of days, received ${o.halfLifeDays}`);
      if (o.tempC !== undefined && o.tempC !== null && (!isNum(o.tempC) || o.tempC < -20 || o.tempC > 80)) add(`速率的量測溫度要在 −20 到 80 °C 之間，收到 ${o.tempC}`, `The rate's temperature must be between \u221220 and 80 °C, received ${o.tempC}`);
      if (o.source !== undefined && o.source !== null && !isText(o.source)) add('速率的出處要是文字', 'The rate\u2019s source must be text');
    }
  }
  // 製劑條件：沒填就整塊跳過（formulationErrors 自己也會回空陣列，這一層只是講明「沒填不是錯」）
  if (mix.formulation !== null && mix.formulation !== undefined) for (const m of formulationErrors(mix.formulation, { pack })) out.push(m);
  // 粉劑與凍乾：同上，沒填就整塊跳過
  if (mix.solid !== null && mix.solid !== undefined) for (const m of solidErrors(mix.solid, { pack })) out.push(m);
  if (!out.length) {
    const solids = mix.active.mgPerMl + others.reduce((a, o) => a + o.mgPerMl, 0);
    if (solids >= MAX_SOLIDS) add(`每毫升溶進去 ${solids.toPrecision(4)} 毫克，比 1 毫升藥水還重，水的濃度會變成 0 或負的`, `${solids.toPrecision(4)} mg of solids per mL weighs as much as the millilitre of solution itself, leaving zero or negative water`);
  }
  return freeze(out);
}

// 一整張安定性試驗表：{ points: [{ tempC, days, remainingPct, batch? }] }。
// 這裡只擋「擬合不了」跟「單位顯然傳錯」；數據難不難看是 fit.js 的 issues 要講的事，不在這裡擋
function stabilityTableErrors(points, add) {
  if (points.length < 2) return add(`安定性試驗表至少要兩個量測點，收到 ${points.length} 個`, `A stability table needs at least two measured points, received ${points.length}`);
  if (points.length > MAX_POINTS) return add(`安定性試驗表最多 ${MAX_POINTS} 個量測點，收到 ${points.length} 個`, `A stability table takes at most ${MAX_POINTS} measured points, received ${points.length}`);
  let bad = 0;
  points.forEach((q, i) => {
    const zh = `安定性試驗表第 ${i + 1} 個點`, en = `point ${i + 1} of the stability table`;
    if (!isObj(q)) { bad++; return add(`${zh}要是一個物件`, `${en} must be an object`); }
    if (!isNum(q.tempC) || q.tempC <= -K0) { bad++; add(`${zh}的溫度要高於絕對零度（−273.15 °C），收到 ${q.tempC}`, `The temperature of ${en} must be above absolute zero (−273.15 °C), received ${q.tempC}`); }
    if (!isNum(q.days) || q.days < 0) { bad++; add(`${zh}的天數要是 0 或正數，收到 ${q.days}`, `The number of days of ${en} must be 0 or positive, received ${q.days}`); }
    if (!isNum(q.remainingPct) || q.remainingPct <= 0 || q.remainingPct > MAX_REMAIN_PCT) { bad++; add(`${zh}的剩餘含量要大於 0、不超過 ${MAX_REMAIN_PCT}，收到 ${q.remainingPct}`, `The remaining content of ${en} must be above 0 and no more than ${MAX_REMAIN_PCT}, received ${q.remainingPct}`); }
  });
  if (bad) return;
  const temps = new Set(points.map(q => q.tempC)), times = new Set(points.map(q => q.days));
  if (temps.size < 2 && times.size < 2) add('安定性試驗表至少要兩個不同的時間或兩個不同的溫度，不然沒有東西可以擬合', 'A stability table needs at least two different times or two different temperatures, otherwise there is nothing to fit');
  if (!points.some(q => q.days > 0)) add('安定性試驗表每一個點的天數都是 0：沒有時間就算不出速率', 'Every point in the stability table is at day zero: with no elapsed time no rate can be computed');
  // 兩個溫度要多估一個活化能，有第 0 天的量測要多估一個截距：參數比點數還多就擬合不了
  const params = 1 + (temps.size >= 2 ? 1 : 0) + (points.some(q => q.days === 0) ? 1 : 0);
  if (points.length < params) add(`安定性試驗表只有 ${points.length} 個量測點，卻要估 ${params} 個參數（速率${temps.size >= 2 ? '、活化能' : ''}${points.some(q => q.days === 0) ? '、第 0 天的起點' : ''}）：擬合不了，要嘛多幾個點、要嘛拿掉第 0 天那一筆`,
    `The stability table holds only ${points.length} measured points but ${params} parameters would have to be estimated (the rate${temps.size >= 2 ? ', the activation energy' : ''}${points.some(q => q.days === 0) ? ', the day-zero starting value' : ''}): there is nothing to fit. Either add points or drop the day-zero reading`);
}

function stabilityErrors(st, add) {
  if (isObj(st) && Array.isArray(st.points)) return stabilityTableErrors(st.points, add);
  // ↓ 四個數字那一條路，一行都沒改
  if (!isObj(st)) return add('安定性數據要是一個物件（兩個溫度各放一個月掉多少）', 'Stability data must be an object (the loss after one month at each of two temperatures)');
  const keys = ['lowC', 'lowLossPct', 'highC', 'highLossPct'], miss = keys.filter(k => !isNum(st[k]));
  if (miss.length) return add(`安定性數據的 ${miss.join('、')} 要是數字`, `The stability data's ${miss.join(', ')} must be numbers`);
  if (st.lowC >= st.highC) add(`低溫那一格（${st.lowC} °C）要比高溫那一格（${st.highC} °C）低`, `The low temperature (${st.lowC} °C) must be below the high temperature (${st.highC} °C)`);
  for (const k of ['lowLossPct', 'highLossPct']) if (st[k] <= 0 || st[k] >= 100) add(`${k} 要在 0 和 100 之間，收到 ${st[k]}`, `${k} must be between 0 and 100, received ${st[k]}`);
  if (st.highLossPct <= st.lowLossPct) add(`高溫掉的要比低溫多，收到 ${st.highLossPct}% 與 ${st.lowLossPct}%：這樣算出來的活化能是零或負的`, `The high temperature must lose more than the low, received ${st.highLossPct}% and ${st.lowLossPct}%: that gives a zero or negative activation energy`);
}

// ── 反應速率常數：查實測，查不到就類推 ──
const SOURCE = 'Buxton 等 1988，J Phys Chem Ref Data 17:513，表 8';
const OWN_DATA = '使用者自己填的安定性數據（不是文獻值）';
// 自己配的藥水，哪一軸都不能說「沒人量過」：太空裡量過的藥有幾十種，這一份有沒有在裡面沒把握，一律算我沒查到
const NOT_FOUND = { gapKind: 'notFound', why: bi('自己配的配方：這一軸沒查到這個配方的數字；有沒有人量過沒把握，一律算我沒查到。', 'A formulation entered by hand: no number was found for this axis, and whether anyone has measured it is not certain, so it counts as not found.') };

// 使用者填不出安定性數據時，不留空，退到同類的文獻先驗（data/prior.json）。
// 退到先驗不等於編造：先驗本身有一手出處，而且這條路一律標成「理」、拿不到「文」。
// 兩種情形仍然回「沒有數字」，不硬給：
//   ① 這一類不是一級反應（例如蛋白質聚集有誘導期）——一級外推會高估剩餘含量，往不安全的方向錯
//   ② 這一類查不到參考溫度下的速率（10 類裡有 8 類的同類離散度也算不出來）
// 主類別不是一級反應時，改用 alsoApplies 裡是一級的那一類（通常是化學降解），
// 並在說明裡講明「這只是化學降解那一路，真正的機轉是聚集，所以這個數字是上限」。
// SMILES → 分類吃得下的官能基清單 [先壞的, ...其餘]。讀不懂或分子量 1000 以上就回 undefined，讓名稱規則接手
function structureGroupsOf(smiles) {
  const g = groupsOf(smiles);
  if (!g.ok) return undefined;
  const list = [g.primary, ...g.also].filter(isText);
  return list.length ? list : undefined;
}

// 活化能外借的黑名單：這兩類的 Ea 量的不是「藥自己」的化學降解，借去當藥的 Ea 連方向都錯。
// nano-carrier 的 53.5–64 kJ/mol 是磷脂水解（載體的殼），不是包在裡面那個藥的；
// bio-vaccine 的 145–196 kJ/mol 量自食品基質 50–72 °C 的病毒熱失活（成員 flags 寫明「不是疫苗製劑」），
// 拿去外推 2–8 °C 冷藏的降解，機轉跟溫度範圍都不對。
// 兩類各自的專屬模型（kin-carrier 的磷脂水解、效價的 Weibull）照用原值——這裡擋的只是
// 「借去當藥自己的 Ea」這一條路（單溫度試驗表與單點速率）。
const EA_NO_LEND = new Set(['nano-carrier', 'bio-vaccine']);
const lendableEa = cls => cls && isNum(cls.eaKJ?.mid) && cls.eaKJ.mid > 0 && !EA_NO_LEND.has(cls.classId) ? cls : null;

// structureGroups 是選填的：有效成分查到結構（SMILES）時，groups.js 認出來的官能基會從這裡進分類，
// 理由就從「名稱看起來有酯鍵」變成「結構裡有酯鍵」。沒有 SMILES 時這一格是 undefined，走的路跟以前一模一樣
const probeOf = mix => ({ name: mix.active.name, dosageForm: mix.container ?? null, priorClass: mix.priorClass ?? null,
  structureGroups: isText(mix.active.smiles) ? structureGroupsOf(mix.active.smiles) : undefined });

function priorPath(mix, priors) {
  if (!priors) return null;
  const hit = classify(priors, probeOf(mix));
  if (!hit.classId) return { kind: 'none', why: hit.why };
  const first = priorFor(priors, hit.classId);
  const usable = p => p.firstOrder === true && p.refRate?.value !== null && p.refRate?.kPerMonth != null;
  if (usable(first)) return { kind: 'prior', prior: first, primary: first, viaAlso: false, cls: hit };
  // 會聚集的蛋白質同時也在走化學降解，所以聚集這一類給不出一級的數字時，可以退到化學降解那一路
  // 當上限。這個關係 prior.js 的分類規則本來就有（bio-aggregation 的 also 是 bio-peptide），
  // 但使用者直接指定類別時走的是另一條規則、不帶 also，所以這裡明寫一次。
  const COMPANION = { 'bio-aggregation': 'bio-peptide' };
  for (const alt of [...(hit.alsoApplies ?? []), ...(COMPANION[hit.classId] ? [COMPANION[hit.classId]] : [])]) {
    const p2 = priorFor(priors, alt);
    if (usable(p2)) return { kind: 'prior', prior: p2, primary: first, viaAlso: true, cls: hit };
  }
  // primary 帶出來：就算這一類給不出速率，它的活化能中位值還借得到（只有一個溫度的試驗表會用）
  return { kind: 'none', primary: first, why: first.firstOrder === false
    ? bi(`${first.name.zh}不是一級反應，一級外推會把剩餘含量算得偏高、往不安全的方向錯，所以不給數字。`,
         `${first.name.en} is not a first-order process; a first-order extrapolation would read high and err towards unsafe, so no number is given.`)
    : bi(`${first.name.zh}查不到參考溫度下的速率，推不出剩餘含量。`,
         `${first.name.en} has no rate at the reference temperature, so no remaining content can be projected.`) };
}

function rateFor(lib, ing) {
  const e = estimateKOH(lib, { cid: ing.cid ?? undefined, name: ing.name, descriptors: ing.d ?? undefined });
  if (e.value === null) return { kOH: null, kOHRef: null, est: e };
  const where = e.kind === 'measured'
    ? bi(`表 8 第 ${e.row.n} 列，第 ${e.row.page} 頁`, `Table 8, entry ${e.row.n}, p. ${e.row.page}`)
    : bi(`沒有這一味的實測值，借表 8 裡描述符最接近的 ${e.from.length} 個化合物類推：${e.from.map(x => x.row.name).join('、')}`,
         `No measured value for this ingredient; read across from the ${e.from.length} compounds closest in descriptor space in Table 8: ${e.from.map(x => x.row.name).join(', ')}`);
  return { kOH: e.value, kOHRef: { pH: e.kind === 'measured' ? (e.row.ph ?? '原文未標') : '借來的值，pH 不一定相同', sources: [SOURCE], where, note: e.why }, est: e };
}

// ── 每一軸的格子 ──
// 算得出來的三軸，引擎自己會放數字上去，這裡的字只是備援；算不出來的三軸，照實說沒有這個配方的資料
const CELL = {
  radiation: () => ({ grade: '算', text: bi('照水的輻解產率與各溶質搶自由基的比例算', 'Computed from the radiolysis yield of water and each solute\u2019s share of the radicals'), source: SOURCE }),
  temperature: has => has
    ? { grade: '算', text: bi('照使用者填的兩個溫度點，用一級反應與阿瑞尼士公式算', 'Computed from the two temperature points entered by hand, as a first-order reaction following the Arrhenius equation'), source: OWN_DATA }
    : { grade: '空', text: bi('這個配方沒有安定性數據，溫度這一軸算不出來', 'This formulation has no stability data, so the temperature axis cannot be computed'), source: '' },
  freezing: has => has
    ? { grade: '算', text: bi('藥水結冰就當成超出允許範圍', 'Freezing is treated as being outside the allowed range'), source: OWN_DATA }
    : { grade: '空', text: bi('這個配方沒有安定性數據，結冰之後會怎樣算不出來', 'This formulation has no stability data, so what happens after freezing cannot be computed'), source: '' },
  vacuum: () => ({ grade: '理', text: bi('容器密封就不適用；漏氣會蒸發、濃縮，這個配方沒有資料可以算', 'Does not apply while the container is sealed; a leak would evaporate and concentrate the solution, and there is no data for this formulation'), source: '' }),
  microgravity: () => ({ grade: '空', text: bi('微重力對這個配方有什麼影響，沒有查到資料', 'No data was found on what microgravity does to this formulation'), source: '' }),
  light: () => ({ grade: '空', text: bi('這個配方對光的安定性沒有查到資料', 'No data was found on this formulation\u2019s stability to light'), source: '' }),
};

// 借來的先驗要把「速率靠幾筆、靠誰」跟「活化能靠幾個化合物」分開講（驗收：「7 個化合物」寫在一起，
// 讀起來像 7 筆撐著整個數字，其實醯胺類的速率只有 1 筆、是一個 pH 6 的雙胜肽）。
// 三筆以內逐筆列名稱與條件；同類彼此差多少算不出來就照說，不寫成 0
// 這個藥本身是不是這一類的成員（乙醯胺酚就在醯胺類裡）：是的話要講它自己的哪一筆用上了、哪一筆沒有，
// 不然「這個藥自己的資訊一筆都沒有」就不是真的（驗收）。名稱比對：括號、頓號、斜線拆成別名，不分大小寫
const aliases = n => String(n ?? '').split(/[（）()、/,，]/).map(x => x.trim().toLowerCase()).filter(Boolean);
export const selfIn = (cls, active) => {
  const mine = new Set(aliases(active?.name));
  const m = mine.size ? cls?.members?.find(x => [...aliases(x.compound?.zh), ...aliases(x.compound?.en)].some(a => mine.has(a))) : null;
  if (!m) return null;
  const used = cls.members.filter(x => x.rate?.usable);
  // only＝類別速率就是它自己這一筆（醯胺類以外，β-內醯胺類目前就只有安莫西林一筆可用速率）
  return freeze({ name: m.compound, eaKJ: m.eaKJ, rateUsed: !!m.rate?.usable, only: used.length === 1 && used[0] === m,
    n: used.length, conditions: m.conditions ?? null, rateWhy: m.rate?.reported ?? null });
};
const selfNote = self => (!self ? null : bi(
  `這一類的成員裡有這個藥本身（${self.name.zh}）：它的活化能 ${self.eaKJ} kJ/mol 算在中位數裡；`
    + (!self.rateUsed ? `它自己的速率沒有用——${self.rateWhy?.zh ?? '理由沒有寫'}`
      : self.only ? `類別速率就是它自己這一筆（${self.conditions?.zh ?? '量的條件沒有寫'}）：是這個分子自己的文獻量測，但量的是文獻裡的條件，不是這個配方。`
      : `它的速率是類別速率 ${self.n} 筆裡的一筆。`),
  `This drug itself is a member of the class (${self.name.en}): its activation energy of ${self.eaKJ} kJ/mol is in the median; `
    + (!self.rateUsed ? `its own rate was not used: ${self.rateWhy?.en ?? 'no reason recorded'}`
      : self.only ? `the class rate is its own single value (${self.conditions?.en ?? 'conditions not recorded'}): a published measurement of this very molecule, but under the paper's conditions, not this formulation.`
      : `its rate is one of the ${self.n} values in the class rate.`)));

const priorBasis = p => {
  const used = p.members.filter(m => m.rate?.usable), n = used.length;
  const who = k => used.map(m => `${m.compound[k]}${m.conditions?.[k] ? `${k === 'zh' ? '，' : ', '}${m.conditions[k]}` : ''}`).join(k === 'zh' ? '；' : '; ');
  const spread = p.logSd === null
    ? bi('同類彼此差多少算不出來，速率不到 3 筆', 'how far compounds in the class differ cannot be computed with fewer than 3 rates')
    : bi(`同類彼此大約差 ${sig3(10 ** p.logSd)} 倍`, `compounds in the class differ by roughly a factor of ${sig3(10 ** p.logSd)}`);
  return bi(`${p.refRate.tempC} °C 每月掉 ${sig3(p.refRate.value)}%（${n <= 3 ? `速率只有 ${n} 筆：${who('zh')}` : `${n} 筆速率的幾何平均`}；${spread.zh}）；`
    + `活化能取 ${p.eaKJ.n} 個化合物的中位 ${p.eaKJ.mid} kJ/mol`,
    `${sig3(p.refRate.value)}% lost per month at ${p.refRate.tempC} °C (${n <= 3 ? `only ${n} rate${n === 1 ? '' : 's'}: ${who('en')}` : `the geometric mean of ${n} rates`}; ${spread.en}); `
    + `the activation energy is the median of ${p.eaKJ.n} compounds, ${p.eaKJ.mid} kJ/mol`);
};

const cells = (hasStability, viaPrior = false, priorSource = null, table = null, oneRateCell = null) => Object.fromEntries(Object.entries(CELL).map(([a, f]) => {
  const c = f(hasStability);
  // 分子自己的單點速率：速率是使用者填的、活化能是借的，所以溫度與結冰降成「理」、出處寫明一半一半
  if (oneRateCell && (a === 'temperature' || a === 'freezing') && c.grade === '算') {
    return [a, { ...c, grade: '理', source: oneRateCell.cite,
      text: a === 'temperature'
        ? bi(`照使用者填的 ${oneRateCell.tempC} °C 半衰期（${oneRateCell.halfLifeDays} 天）與借來的類別活化能，用一級反應與阿瑞尼士公式算`,
             `Computed from the half-life entered by hand (${oneRateCell.halfLifeDays} days at ${oneRateCell.tempC} °C) and a class-borrowed activation energy, as a first-order reaction following the Arrhenius equation`)
        : bi(`${c.text.zh}；溫度參數一半是填的、一半是借的，不是這個藥自己量的`,
             `${c.text.en}; the temperature parameters are half entered, half borrowed, not measured on this drug`) }];
  }
  // 一整張試驗表：溫度那一格要講清楚是幾個溫度、幾個點擬合出來的，不是「兩個溫度點」。
  // 活化能是借同類文獻來的（只有一個溫度那種表）時，這一格降成「理」、出處掛文獻
  if (table && a === 'temperature' && c.grade === '算') {
    const base = bi(`照使用者填的安定性試驗表（${table.temps} 個溫度、${table.n} 個量測點）一次擬合，用一級反應與阿瑞尼士公式`,
      `Computed from the stability table entered by hand (${table.n} measured points at ${table.temps} temperature(s)), fitted in one pass as a first-order reaction following the Arrhenius equation`);
    if (!table.borrowed) return [a, { ...c, text: base }];
    return [a, { ...c, grade: '理', source: table.borrowed.cite,
      text: bi(`${base.zh}；活化能不是你的數據給的，是「${table.borrowed.name.zh}」這一類的文獻中位值`,
               `${base.en}; the activation energy does not come from your data but is the published median for the class "${table.borrowed.name.en}"`) }];
  }
  // 退到類別先驗時：這兩格是從同類的文獻推的，不是量的，等級降成「理」、出處掛文獻不掛使用者
  if (!viaPrior || !hasStability || !(a === 'temperature' || a === 'freezing') || c.grade !== '算') return [a, c];
  return [a, { ...c, grade: '理', source: priorSource ?? c.source,
    text: bi(`${c.text.zh}；速率與活化能來自同類的文獻先驗，不是這個藥自己量的`,
             `${c.text.en}; the rate and activation energy come from the class-level published prior, not from a measurement of this drug`) }];
}));

/**
 * 組一個產品。template＝data/insulin.json（只拿通用常數），lib＝loadKoh() 的回傳值。
 * 回傳 { product, parts, issues, provenance }：provenance 逐味記下速率常數是查到的還是推的、借了誰。
 */
export function buildMix(mix, lib, template, opts = {}) {
  const bad = validateMix(mix, { pack: opts.pack ?? null });
  if (bad.length) { const err = new Error(`mix：${bad.map(m => m.zh).join('；')}`); err.issues = bad; throw err; }
  // 製劑條件：整理成固定形狀（沒填就是 null）。只有 pH 會走進 product 的 model.phRange，其餘只跟著回傳值出去
  const formulation = normaliseFormulation(mix.formulation);
  // 粉劑與凍乾：整理成固定形狀（沒填就是 null）。這一塊不會走進 product 的任何一格
  const solid = normaliseSolid(mix.solid);
  if (!isObj(template?.model) || !isObj(template.grades)) fail('template 要是 data/insulin.json 那一份');
  const t = template.model, others = mix.others ?? [], st = mix.stability ?? null;
  const issues = [], note = (zh, en) => { issues.push(bi(zh, en)); };
  const provenance = [];

  const activeMol = mix.active.mgPerMl / mix.active.mw;
  const solidsMg = mix.active.mgPerMl + others.reduce((a, o) => a + o.mgPerMl, 0);
  const waterMol = (MAX_SOLIDS - solidsMg) / WATER_MW;

  // 每一味的速率常數
  const rows = [mix.active, ...others].map((ing, i) => {
    const r = rateFor(lib, ing), role = i === 0 ? 'active' : (ing.role ?? 'other');
    provenance.push({ name: ing.name, role, cid: ing.cid ?? null, mgPerMl: ing.mgPerMl, mw: ing.mw,
      molPerL: ing.mgPerMl / ing.mw, kOH: r.kOH, kind: r.est.kind, grade: r.est.grade,
      chk: r.est.row?.chk ?? null, // 查到實測值時，那一列的抄寫對帳狀態（兩個來源一致／人工確認／單一來源）；類推時是 null，鄰居各自帶自己的
      from: r.est.from.map(x => ({ name: x.row.name, k: x.row.k, distance: x.distance, chk: x.row.chk })),
      foldSpread: r.est.foldSpread, why: r.est.why });
    return { ing, role, ...r };
  });
  const noRate = rows.filter(r => r.kOH === null);
  if (noRate.length) note(`這 ${noRate.length} 味查不到也推不出反應速率常數：${noRate.map(r => r.ing.name).join('、')}。輻射那一軸會算不出分配比例，改用上限（全部算在有效成分頭上）。`,
    `No rate constant could be found or estimated for ${noRate.length} ingredient(s): ${noRate.map(r => r.ing.name).join(', ')}. The radiation axis cannot divide the radicals and falls back to the upper bound, counting them all against the active ingredient.`);
  const guessed = rows.filter(r => r.est.kind === 'readAcross');
  if (guessed.length) note(`這 ${guessed.length} 味的反應速率常數是類推的，不是量出來的：${guessed.map(r => r.ing.name).join('、')}。留一驗證下，像藥的分子中位誤差 1.6 倍、八成落在 3 倍以內。`,
    `The rate constants for ${guessed.length} ingredient(s) are read across, not measured: ${guessed.map(r => r.ing.name).join(', ')}. In leave-one-out validation on drug-like molecules the median error is a factor of 1.6, with 82% within a factor of 3.`);

  // 一整張試驗表走 fit.js；填四個數字的照舊（fit 是 null，下面每一格都走原本那一支）
  const table = st !== null && Array.isArray(st.points) ? st.points : null;
  const fit = table ? fitStability(table, { gasConstant: t.gasConstant.value, daysPerMonth: t.daysPerMonth.value }) : null;
  // 擬合給不出正的活化能（表裡只有一個溫度，或高溫掉得沒有比低溫多），而引擎規定活化能要大於 0：
  // 退到同類的文獻中位值，並且講明那不是使用者的數據給的。連類別都分不出來就整張表當成沒有安定性數據處理
  const eaPath = fit !== null && !(fit.eaJPerMol > 0) ? priorPath(mix, opts.priors ?? null) : null;
  const eaClass = eaPath ? (eaPath.kind === 'prior' ? eaPath.prior : eaPath.primary ?? null) : null;
  const eaBorrow = lendableEa(eaClass);
  const tableUsable = fit !== null && fit.kRefPerMonth > 0 && (fit.eaJPerMol > 0 || eaBorrow !== null);
  const ownStability = st !== null && (table === null || tableUsable);
  const fallback = ownStability ? null : priorPath(mix, opts.priors ?? null);
  // 分子自己的單點速率（使用者填的：自己查 EPI Suite、文獻單點、或自己的初步實測）。
  // 速率用它、活化能仍借同類的文獻中位值；兩點實測（上面那條路）永遠優先。
  // 借不到活化能（分不出類別，或那一類沒有活化能）就等於沒填：單點沒有溫度外推的錨，
  // 硬當等溫用，艙外那種 −40 到 +50 °C 的歷程會整個錯掉。
  const ownRateGiven = isObj(mix.ownRate) && isNum(mix.ownRate.halfLifeDays) && mix.ownRate.halfLifeDays > 0;
  const oneRate = !ownStability && ownRateGiven ? mix.ownRate : null;
  // 使用者填了半衰期卻沒有用上：這一句不可以只留在 issues 裡（驗收 D3：網頁一個字都沒說）。
  // 原因有兩種——有更好的數據（兩點實測、整張試驗表）優先，或借不到活化能——都走 drop()
  let ownRateDropped = null;
  const drop = (zh, en) => { ownRateDropped = bi(zh, en); issues.push(ownRateDropped); };
  if (ownRateGiven && ownStability) drop(`你也填了 25 °C 半衰期 ${mix.ownRate.halfLifeDays} 天，但${table !== null ? '匯入的整張安定性試驗表' : '兩個溫度的實測'}優先：半衰期沒有用上。`,
    `You also entered a half-life of ${mix.ownRate.halfLifeDays} days at 25 °C, but ${table !== null ? 'the imported stability table' : 'the measurements at two temperatures'} take precedence: the half-life was not used.`);
  const oneEaClass = oneRate ? (fallback?.kind === 'prior' ? fallback.prior : fallback?.primary ?? null) : null;
  const oneEa = lendableEa(oneEaClass);
  const usingOwnRate = oneRate !== null && oneEa !== null;
  const oneK = usingOwnRate ? Math.LN2 / (oneRate.halfLifeDays / t.daysPerMonth.value) : null;
  const oneTempC = usingOwnRate ? (isNum(oneRate.tempC) ? oneRate.tempC : 25) : null;
  const oneCite = usingOwnRate
    ? `速率：使用者填的 ${oneTempC} °C 半衰期${isText(oneRate.source) ? `（${oneRate.source}）` : ''}；活化能：${oneEa.name.zh}類別先驗（${oneEa.eaKJ.n} 個化合物，data/prior.json）`
    : null;
  const usingPrior = !usingOwnRate && fallback?.kind === 'prior';
  const hasStability = ownStability || usingOwnRate || usingPrior;
  if (usingOwnRate) note(`安定性的兩點沒有填，但你填了這個分子自己在 ${oneTempC} °C 的半衰期 ${oneRate.halfLifeDays} 天${isText(oneRate.source) ? `（出處：${oneRate.source}）` : '（沒有寫出處）'}，`
    + `換算成每月 k＝${sig3(oneK)}。活化能借「${oneEa.name.zh}」這一類的文獻中位 ${oneEa.eaKJ.mid} kJ/mol（${oneEa.eaKJ.n} 個化合物）：`
    + `速率是這個分子自己的、換到別的溫度是借同類推的，所以溫度那一軸標成「理」，離 ${oneTempC} °C 越遠越虛。`,
    `The two stability points were not entered, but you entered this molecule's own half-life at ${oneTempC} °C: ${oneRate.halfLifeDays} days${isText(oneRate.source) ? ` (source: ${oneRate.source})` : ' (no source given)'}, `
    + `which converts to k = ${sig3(oneK)} per month. The activation energy is borrowed from the class "${oneEa.name.en}" (median ${oneEa.eaKJ.mid} kJ/mol, ${oneEa.eaKJ.n} compounds): `
    + `the rate is this molecule's own, but moving to any other temperature rests on the class, so the temperature axis is graded as derived and gets softer the farther the run sits from ${oneTempC} °C.`);
  if (oneRate !== null && !usingOwnRate) drop(`你填了 25 °C 半衰期 ${oneRate.halfLifeDays} 天，但${oneEaClass ? (EA_NO_LEND.has(oneEaClass.classId) ? `「${oneEaClass.name.zh}」這一類的活化能量的不是藥自己的化學降解（載體的磷脂水解、或食品基質的病毒熱失活），不外借` : `「${oneEaClass.name.zh}」這一類沒有可借的活化能`) : '這個配方分不出類別、借不到活化能'}：`
    + '單點速率沒有溫度外推的錨，所以沒有用上，溫度那一軸照沒有安定性數據處理。',
    `You entered a half-life of ${oneRate.halfLifeDays} days at 25 °C, but ${oneEaClass ? (EA_NO_LEND.has(oneEaClass.classId) ? `the class "${oneEaClass.name.en}" measures its activation energy on something other than the drug's own degradation (the carrier's phospholipid hydrolysis, or viral heat inactivation in food matrices), so it is not lent out` : `the class "${oneEaClass.name.en}" has no activation energy to borrow`) : 'no class could be identified for this formulation, so no activation energy can be borrowed'}: `
    + 'a single-point rate has no anchor for temperature extrapolation, so it was not used and the temperature axis is treated as having no stability data.');
  const self = usingPrior ? selfIn(fallback.prior, mix.active) : null;
  if (usingPrior) {
    const p = fallback.prior;
    note(`沒有填安定性數據，所以溫度那一軸退到「${p.name.zh}」這一類的文獻先驗：`
      + `${priorBasis(p).zh}。`
      + `這不是這個藥自己的數據，是同類的，所以整條溫度軸標成推算的。`
      + (fallback.viaAlso ? `另外：這個配方其實被分到「${fallback.primary.name.zh}」，那一類不是一級反應，`
        + `所以這裡走的是化學降解那一路，真正的機轉沒算進去——這個數字是上限，真值會更差。` : ''),
      `No stability data was entered, so the temperature axis falls back to the published prior for "${p.name.en}": `
      + `${priorBasis(p).en}. `
      + `This is not this drug's own data but its class's, so the whole temperature axis is marked as derived.`
      + (fallback.viaAlso ? ` Also: this formulation classifies as "${fallback.primary.name.en}", which is not first-order, `
        + `so this is the chemical-degradation route only and the real mechanism is not included — the number is an upper bound and the truth is worse.` : ''));
    if (self) note(selfNote(self).zh, selfNote(self).en);
  }
  if (table !== null && !tableUsable) note(`你填的安定性試驗表（${fit.n} 個量測點）擬合不出可以用的溫度參數：`
      + (fit.kRefPerMonth > 0 ? `表裡只有 ${fit.perTemp.length} 個溫度或高溫掉得沒有比低溫多，活化能估不出來，同類的文獻也分不出類別。` : '擬合出來的速率不是正的。')
      + `這張表的數字沒有被丟掉，只是推不出隨溫度變化的流失；要算溫度那一軸，表裡至少要兩個溫度、而且高溫掉得比低溫多。`,
    `The stability table entered by hand (${fit.n} measured points) does not yield usable temperature parameters: `
      + (fit.kRefPerMonth > 0 ? `it holds only ${fit.perTemp.length} temperature(s), or the higher temperature did not lose more than the lower, so no activation energy could be estimated and no class could be identified for a published one. ` : 'the fitted rate is not positive. ')
      + `The table's figures have not been discarded; they simply do not support a temperature-dependent loss. The table needs at least two temperatures, with the higher one losing more, for the temperature axis to be computed.`);
  if (tableUsable && !(fit.eaJPerMol > 0)) note(`活化能不是你的數據給的，是同類的文獻值：你填的試驗表只有 ${fit.perTemp.length} 個溫度，或高溫掉得沒有比低溫多，活化能估不出來，`
      + `所以借了「${eaBorrow.name.zh}」這一類的中位值 ${eaBorrow.eaKJ.mid} kJ/mol（${eaBorrow.eaKJ.n} 個化合物）。`
      + `每月的流失速率還是你的數據算出來的，但溫度那一軸的等級降成「理」——換到別的溫度是靠同類的文獻推的，不是你量的。`,
    `The activation energy does not come from your data but from the published value for its class: your table holds only ${fit.perTemp.length} temperature(s), or the higher temperature did not lose more than the lower, so no activation energy could be estimated. `
      + `The median of ${eaBorrow.eaKJ.mid} kJ/mol for the class "${eaBorrow.name.en}" (${eaBorrow.eaKJ.n} compounds) was borrowed instead. `
      + `The monthly rate is still computed from your data, but the temperature axis is downgraded to derived: moving to another temperature rests on the class's literature, not on your measurements.`);
  if (tableUsable) for (const i of fit.issues) note(`安定性試驗表：${i.zh}`, `Stability table: ${i.en}`);
  // 填了半衰期卻沒用上時不可以寫「沒有填」：使用者明明填了（驗收 D3 的同一件事，這一條以前漏改）。英文以前少了「先驗也用不上」與理由
  if (!hasStability) note(`${ownRateGiven ? '填了的半衰期沒有用上（見上一條）' : '沒有填安定性數據'}，同類的文獻先驗也用不上：溫度與結冰這兩軸算不出來，剩餘含量會留空（輻射照樣算得出來）。`
      + (fallback?.why ? `${fallback.why.zh}` : ''),
    `${ownRateGiven ? 'The half-life entered was not used (see the note above)' : 'No stability data was entered'}, and no class prior applies either: the temperature and freezing axes cannot be computed and the remaining content is left blank (radiation is still computed).`
      + (fallback?.why?.en ? ` ${fallback.why.en}` : ''));
  // 填了粉劑或凍乾：主引擎算的是「重構後的溶液」那一份，固體那一段另外算，這件事要對使用者講明
  if (solid !== null) note(`你填的是${solid.form === 'lyophilised' ? '凍乾' : solid.form === 'powder' ? '粉劑' : '固體'}，但下面這條剩餘含量曲線算的是重構之後的溶液：主引擎只會算溶液。`
      + `固體那一段（殘餘水分、玻璃轉移溫度的餘裕、重構前的含量）由 src/solid.js 另外算，`
      + `而且只能用你填的固體安定性數據——${solid.stability === null ? '那一格還沒填，所以固體段的含量會是空的' : `已經填了 ${solid.stability.points.length} 個量測點`}。`,
    `You entered a ${solid.form === 'lyophilised' ? 'lyophilisate' : solid.form === 'powder' ? 'powder' : 'solid'}, but the remaining-content curve below is for the reconstituted solution: the main engine only computes solutions. `
      + `The solid stage (residual moisture, the margin to the glass transition, and the content before reconstitution) is computed separately by src/solid.js, and only from the stability data you enter for the solid itself \u2014 `
      + `${solid.stability === null ? 'that field is still empty, so the content of the solid stage will be blank' : `${solid.stability.points.length} measured points have been entered`}.`);

  // 熱流失的兩個參數。沒有數據時仍要給 loadProduct 一個大於 0 的數字（它規定如此），但 computes 會把溫度拿掉，算不到它
  const rate = p => -Math.log(1 - p / 100);
  const fitted = ownStability && fit !== null; // 一整張試驗表，而且擬合得出可以用的參數
  const kRef = fitted ? fit.kRefPerMonth : ownStability ? rate(st.lowLossPct) : usingOwnRate ? oneK : usingPrior ? fallback.prior.refRate.kPerMonth : 1e-9;
  const Ea = fitted ? (fit.eaJPerMol > 0 ? fit.eaJPerMol : eaBorrow.eaKJ.mid * 1000)
    : ownStability ? t.gasConstant.value * Math.log(rate(st.highLossPct) / rate(st.lowLossPct)) / (1 / (st.lowC + K0) - 1 / (st.highC + K0))
    : usingOwnRate ? oneEa.eaKJ.mid * 1000
    : usingPrior ? fallback.prior.eaKJ.mid * 1000 : 1;
  const refC = fitted ? fit.refTempC : ownStability ? st.lowC : usingOwnRate ? oneTempC : usingPrior ? fallback.prior.refRate.tempC : 25;
  const maxC = fitted ? fit.maxTempC : ownStability ? st.highC : usingOwnRate ? oneTempC : usingPrior ? fallback.prior.refRate.tempC : 25;
  const eaCite = eaBorrow ? `${eaBorrow.name.zh}類別先驗（${eaBorrow.eaKJ.n} 個化合物，data/prior.json）` : null;
  const tableCell = fitted
    ? { n: fit.n, temps: fit.perTemp.length, borrowed: fit.eaJPerMol > 0 ? null : { name: eaBorrow.name, cite: eaCite } }
    : null;
  const oneRateCell = usingOwnRate ? { halfLifeDays: oneRate.halfLifeDays, tempC: oneTempC, cite: oneCite } : null;
  const priorCite = usingPrior
    ? `${fallback.prior.name.zh}類別先驗（速率 ${fallback.prior.refRate.n} 筆、活化能 ${fallback.prior.eaKJ.n} 個化合物，data/prior.json）`
    : null;
  const own = fitted
    ? bi(`使用者自己填的安定性試驗表：${fit.n} 個量測點、${fit.perTemp.length} 個溫度（${sig3(fit.minTempC)} 到 ${sig3(fit.maxTempC)} °C）`
         + (fit.eaJPerMol > 0 ? '' : `；活化能不是這張表給的，借的是「${eaBorrow.name.zh}」這一類的文獻中位值`),
         `A stability table entered by hand: ${fit.n} measured points at ${fit.perTemp.length} temperature(s) (${sig3(fit.minTempC)} to ${sig3(fit.maxTempC)} °C)`
         + (fit.eaJPerMol > 0 ? '' : `; the activation energy does not come from that table but is borrowed from the published median for the class "${eaBorrow.name.en}"`))
    : ownStability
    ? bi(`使用者自己填的：${st.lowC} °C 每月掉 ${st.lowLossPct}%、${st.highC} °C 每月掉 ${st.highLossPct}%`, `Entered by hand: ${st.lowLossPct}% lost per month at ${st.lowC} °C and ${st.highLossPct}% at ${st.highC} °C`)
    : usingOwnRate
    ? bi(`速率是使用者填的（${oneTempC} °C 半衰期 ${oneRate.halfLifeDays} 天${isText(oneRate.source) ? `，出處：${oneRate.source}` : ''}），活化能借「${oneEa.name.zh}」這一類的文獻中位值`,
         `The rate was entered by hand (half-life ${oneRate.halfLifeDays} days at ${oneTempC} °C${isText(oneRate.source) ? `, source: ${oneRate.source}` : ''}); the activation energy is borrowed from the published median for the class "${oneEa.name.en}"`)
    : usingPrior
      ? bi(`不是這個藥自己的數據：退到「${fallback.prior.name.zh}」這一類的文獻先驗（速率 ${fallback.prior.refRate.n} 筆、活化能 ${fallback.prior.eaKJ.n} 個化合物）`,
           `Not this drug's own data: fallen back to the published prior for "${fallback.prior.name.en}" (${fallback.prior.refRate.n} rate${fallback.prior.refRate.n === 1 ? '' : 's'}, activation energy from ${fallback.prior.eaKJ.n} compounds)`)
      : bi('這個配方沒有安定性數據，這一格算不到', 'This formulation has no stability data and this field is never used');
  // 用先驗時出處掛文獻（先驗自己帶的那幾筆），不掛使用者；使用者填的才掛使用者。
  // 先驗那一條：溫度那一軸同時用到速率與活化能，兩邊的文獻都照列，但速率那幾篇排最前面（速率常常只有一篇）
  const rateKeys = usingPrior ? new Set(fallback.prior.members.filter(m => m.rate?.usable).map(m => m.source)) : null;
  const mineSources = usingPrior ? [...(fallback.prior.sources ?? [])].sort((a, b) => rateKeys.has(b?.key) - rateKeys.has(a?.key)).map(x => (typeof x === 'string' ? x : x.text ?? x.citation ?? JSON.stringify(x)))
    : usingOwnRate ? (oneEa.sources ?? []).map(x => (typeof x === 'string' ? x : x.text ?? x.citation ?? JSON.stringify(x))) : [];
  const mineField = (value, unit = null) => ({ value, unit, sources: mineSources, note: own });
  // 活化能借自同類文獻時，出處要掛那幾篇文獻，不能跟著「使用者自己填的」一起空著
  const borrowedEaNote = fitted && !(fit.eaJPerMol > 0)
    ? bi(`不是這張表給的：借「${eaBorrow.name.zh}」這一類的文獻中位值 ${eaBorrow.eaKJ.mid} kJ/mol（${eaBorrow.eaKJ.n} 個化合物）`,
         `Not from this table: the published median of ${eaBorrow.eaKJ.mid} kJ/mol for the class "${eaBorrow.name.en}" (${eaBorrow.eaKJ.n} compounds) was borrowed`)
    : null;
  const eaField = value => (borrowedEaNote
    ? { value, unit: 'J/mol', sources: (eaBorrow.sources ?? []).map(x => (typeof x === 'string' ? x : x.text ?? x.citation ?? JSON.stringify(x))), note: borrowedEaNote }
    : mineField(value, 'J/mol'));

  const parts = [
    { id: 'solution', layer: bi('整瓶藥水', 'Whole solution'), name: bi(`${mix.name}（整瓶藥水）`, `${mix.name} (whole solution)`),
      concMolPerL: null, solute: null, kOH: null, kOHRef: null, noCompete: null,
      computes: hasStability ? ['radiation', 'temperature', 'freezing'] : ['radiation'], note: '', cells: cells(hasStability, usingPrior, priorCite, tableCell, oneRateCell) },
    { id: 'water', layer: bi('最小成分', 'Smallest unit'), name: bi(`水（溶劑，約 ${sig3(waterMol)} 莫耳／公升）`, `Water (solvent, about ${sig3(waterMol)} mol/L)`),
      concMolPerL: waterMol, solute: 'water', kOH: null, kOHRef: null,
      noCompete: { reason: bi('水是溶劑：氫氧自由基就是在水裡產生、在水裡擴散的，碰到水不會被用掉。', 'Water is the solvent: hydroxyl radicals are formed in it and diffuse through it; meeting water does not use them up.'),
        kOHBelow: null, sources: [SOURCE], where: bi('表 8 沒有水這一列', 'Table 8 has no entry for water') },
      computes: [], note: '不參與競爭：見 noCompete', cells: cells(hasStability, usingPrior, priorCite, tableCell, oneRateCell) },
    ...rows.map(({ ing, role, kOH, kOHRef }) => {
      const mol = ing.mgPerMl / ing.mw, id = slug(ing.name);
      return { id, layer: ROLE_NAME[role], name: bi(`${ing.name}（${ROLE_NAME[role].zh}，${sig3(mol * 1000)} 毫莫耳／公升）`, `${ing.name} (${ROLE_NAME[role].en}, ${sig3(mol * 1000)} mmol/L)`),
        concMolPerL: mol, solute: id, kOH, kOHRef, noCompete: null,
        computes: role === 'active' && hasStability ? ['radiation', 'temperature', 'freezing'] : ['radiation'], note: '', cells: cells(hasStability, usingPrior, priorCite, tableCell, oneRateCell) };
    }),
  ];

  const activeId = slug(mix.active.name);
  const json = {
    id: `mix-${slug(mix.name)}`, name: bi(mix.name, mix.name), limitPct: mix.limitPct,
    generatedBy: bi('使用者自己配的配方，由 src/mix.js 組出來', 'A formulation entered by hand, assembled by src/mix.js'),
    grades: structuredClone(template.grades), axes: template.axes.map(a => ({ ...structuredClone(a), gap: NOT_FOUND })),
    parts,
    // residues 只有拆解蛋白質時才用得上。這裡的有效成分不一定是蛋白質，所以只放它自己一列，整分子的速率常數寫在 proteinKOH.measured
    residues: [{ name: bi(mix.active.name, mix.active.name), abbr: bi('—', '—'), count: 1, positions: [],
      relativeReactivity: 1, relativeTotal: 1, sharePct: 100, kOH: rows[0].kOH, kOHRef: rows[0].kOHRef,
      sources: rows[0].kOH === null ? [] : [SOURCE], note: '有效成分自己，不是胺基酸殘基' }],
    model: {
      // 通用常數：水的輻解產率、氣體常數、原子量。這些是水與物理的性質，跟是哪個藥無關，出處照留
      gasConstant: structuredClone(t.gasConstant), daysPerMonth: structuredClone(t.daysPerMonth),
      yieldAll: structuredClone(t.yieldAll), yields: structuredClone(t.yields), yieldRadicals: structuredClone(t.yieldRadicals),
      atomicMass: structuredClone(t.atomicMass), minTempC: structuredClone(t.minTempC),
      issDoseMilligrayPerDay: structuredClone(t.issDoseMilligrayPerDay), issDoseRangeMilligrayPerDay: structuredClone(t.issDoseRangeMilligrayPerDay),
      marsDoseGy: structuredClone(t.marsDoseGy),
      // 這個配方自己的
      kRefPerMonth: mineField(kRef, '每月'), refTempC: mineField(refC, '°C'),
      activationEnergy: eaField(Ea), maxDataTempC: mineField(maxC, '°C'),
      ...(hasStability ? { minDataTempC: mineField(refC, '°C') } : {}),
      proteinMolPerL: { value: activeMol, unit: '莫耳／公升', sources: [], note: bi(`使用者自己填的：每毫升 ${mix.active.mgPerMl} 毫克 ÷ 分子量 ${sig3(mix.active.mw)}`, `Entered by hand: ${mix.active.mgPerMl} mg/mL ÷ a molecular weight of ${sig3(mix.active.mw)}`) },
      limit: { value: mix.limitPct, unit: '%', sources: [], note: bi(`使用者自己填的下限 ${mix.limitPct}%`, `A specification limit of ${mix.limitPct}% entered by hand`) },
      protein: activeId,
      proteinKOH: { measured: rows[0].kOH, measuredRef: rows[0].kOHRef,
        measuredNote: rows[0].kOH === null
          ? bi('這一味的反應速率常數查不到也推不出來。', 'No rate constant for this ingredient could be found or estimated.')
          : rows[0].est.why,
        residueSumRef: { pH: '—', sources: [SOURCE], where: bi('沒有拆成殘基：有效成分不一定是蛋白質', 'Not broken into residues: the active ingredient is not necessarily a protein'), note: null } },
      explain: {
        heat: fitted
          ? bi(`流失照一級反應算，速度跟溫度的關係照阿瑞尼士公式。兩個參數是把使用者填的整張安定性試驗表（${fit.n} 個量測點、${fit.perTemp.length} 個溫度）在對數尺度上一次擬合出來的：`
               + `參考溫度 ${sig3(fit.refTempC)} °C 下每月 ${sig3(fit.kRefPerMonth)}`
               + (fit.eaJPerMol > 0 ? `、活化能 ${sig3(fit.eaJPerMol / 1000)} kJ/mol。` : `。活化能這張表估不出來（只有一個溫度，或高溫掉得沒有比低溫多），借的是「${eaBorrow.name.zh}」這一類的文獻中位值 ${eaBorrow.eaKJ.mid} kJ/mol。`)
               + (fit.ci95?.eaKJ ? `活化能的 95% 信賴區間是 ${sig3(fit.ci95.eaKJ[0])} 到 ${sig3(fit.ci95.eaKJ[1])} kJ/mol（自由度 ${fit.df}）。` : '')
               + (fit.lackOfFit && fit.lackOfFit.p < 0.05 ? `純誤差檢定說一級反應配不上這組數據（p = ${sig3(fit.lackOfFit.p)}）：這一條曲線要當成概略值看。` : ''),
               `Loss is treated as a first-order reaction and its rate follows the Arrhenius equation. Both parameters were fitted in one pass, on a log scale, to the whole stability table entered by hand (${fit.n} measured points at ${fit.perTemp.length} temperature(s)): `
               + `${sig3(fit.kRefPerMonth)} per month at a reference temperature of ${sig3(fit.refTempC)} °C`
               + (fit.eaJPerMol > 0 ? `, activation energy ${sig3(fit.eaJPerMol / 1000)} kJ/mol. ` : `. The activation energy cannot be estimated from that table (only one temperature, or the higher temperature did not lose more than the lower), so the published median of ${eaBorrow.eaKJ.mid} kJ/mol for the class "${eaBorrow.name.en}" is borrowed instead. `)
               + (fit.ci95?.eaKJ ? `The 95% confidence interval for the activation energy is ${sig3(fit.ci95.eaKJ[0])} to ${sig3(fit.ci95.eaKJ[1])} kJ/mol (${fit.df} degrees of freedom). ` : '')
               + (fit.lackOfFit && fit.lackOfFit.p < 0.05 ? `A pure-error test says a first-order model does not fit this data (p = ${sig3(fit.lackOfFit.p)}): read this curve as approximate. ` : ''))
          : ownStability
          ? bi(`流失照一級反應算，速度跟溫度的關係照阿瑞尼士公式，兩個溫度點是使用者自己填的：${st.lowC} °C 每月掉 ${st.lowLossPct}%、${st.highC} °C 每月掉 ${st.highLossPct}%。`,
               `Loss is treated as a first-order reaction and its rate follows the Arrhenius equation, from two points entered by hand: ${st.lowLossPct}% lost per month at ${st.lowC} °C and ${st.highLossPct}% at ${st.highC} °C.`)
          : usingOwnRate
          ? bi(`流失照一級反應算，速度跟溫度的關係照阿瑞尼士公式。速率是使用者填的（${oneTempC} °C 半衰期 ${oneRate.halfLifeDays} 天，即每月 k＝${sig3(oneK)}${isText(oneRate.source) ? `；出處：${oneRate.source}` : ''}），`
               + `活化能是借的（「${oneEa.name.zh}」這一類的中位 ${oneEa.eaKJ.mid} kJ/mol，${oneEa.eaKJ.n} 個化合物）。`
               + `在 ${oneTempC} °C 附近這條線幾乎只靠你填的速率；溫度離得越遠，借來的活化能佔的比重越大，數字越虛。`,
               `Loss is treated as a first-order reaction following the Arrhenius equation. The rate was entered by hand (half-life ${oneRate.halfLifeDays} days at ${oneTempC} °C, i.e. k = ${sig3(oneK)} per month${isText(oneRate.source) ? `; source: ${oneRate.source}` : ''}), `
               + `and the activation energy is borrowed (the median ${oneEa.eaKJ.mid} kJ/mol for the class "${oneEa.name.en}", ${oneEa.eaKJ.n} compounds). `
               + `Near ${oneTempC} °C this curve rests almost entirely on the rate you entered; the farther the temperature moves, the more it rests on the borrowed activation energy.`)
          : usingPrior
            ? bi(`流失照一級反應算，速度跟溫度的關係照阿瑞尼士公式。但兩個參數不是這個藥自己量的，是「${fallback.prior.name.zh}」這一類的文獻先驗：`
                 + `${priorBasis(fallback.prior).zh}。`
                 + `同類的藥彼此差很多，所以這個數字只能當成量級，填進這個藥自己的安定性數據就會準得多。`,
                 `Loss is treated as a first-order reaction following the Arrhenius equation, but neither parameter was measured on this drug. Both come from the published prior for "${fallback.prior.name.en}": `
                 + `${priorBasis(fallback.prior).en}. `
                 + `Drugs within a class differ widely, so read this as an order of magnitude; entering this drug's own stability data makes it far sharper.`)
            : bi('這個配方沒有安定性數據，熱流失算不出來。', 'This formulation has no stability data, so the heat loss cannot be computed.'),
        radiation: bi('輻射的流失算的是上限：水吸收能量打出自由基，自由基按各溶質的反應速率 × 濃度分配，但水合電子、氫原子與過氧化氫仍然全部算在有效成分頭上。',
                      'The radiation loss is an upper bound: water absorbs the energy and produces radicals, which are divided by each solute\u2019s reaction rate × concentration, while hydrated electrons, hydrogen atoms and hydrogen peroxide are still all counted against the active ingredient.'),
      },
      heatData: { value: [], unit: '%', sources: [], note: bi('這個配方沒有廠商量到的點', 'There are no manufacturer-measured points for this formulation') },
      // 使用者填了 pH 就寫出那個 pH。換算沒有做（也不會做）：沒有通用的 pH 修正係數，差多少由 formulation.flags 提醒
      phRange: formulation?.pH === null || formulation === null
        ? { value: null, unit: null, sources: [], note: bi('使用者沒有填 pH；借來的速率常數不一定是在同一個 pH 量的', 'No pH was entered; a borrowed rate constant was not necessarily measured at the same pH') }
        : { value: String(formulation.pH), unit: 'pH', sources: [],
            note: bi(`使用者填的 pH ${formulation.pH}；借來的速率常數不一定是在同一個 pH 量的，這裡沒有換算`,
              `A pH of ${formulation.pH} entered by hand; a borrowed rate constant was not necessarily measured at the same pH, and no conversion is applied here`) },
      assumptions: [bi('整瓶藥水當成均勻的水溶液，沒有考慮沉澱、分層或容器吸附。', 'The whole solution is treated as a uniform aqueous solution, with no precipitation, layering or adsorption to the container.')],
    },
    sources: structuredClone(template.sources ?? []),
  };
  if (!hasStability) for (const q of json.parts) q.computes = q.computes.filter(a => a !== 'temperature' && a !== 'freezing');

  const product = loadProduct(json);
  const partIds = hasStability ? ['solution'] : ['water', ...rows.map(r => slug(r.ing.name))];
  // 這個配方照分類規則屬於哪一類（不論安定性走哪一條路都分）。終點表用它挑類別模型：
  // 不能拿 product 去分——product 是從胰島素的範本長出來的，分下去一律是蛋白質（小分子會被算聚集體）
  const classId = opts.priors ? classify(opts.priors, probeOf(mix)).classId ?? null : null;
  return freeze({ product, parts: partIds, issues, provenance, hasStability, ownStability, classId,
    // 製劑條件：normalise 的結果（沒填就是 null）。報告上的提醒走 formulation.flags，不在這裡算
    formulation,
    // 粉劑與凍乾：normaliseSolid 的結果（沒填就是 null）。三個終點由 src/solid.js 的 solidProjection 算，
    // 呼叫端拿這一格加上歷程（與容器的透濕量）去呼叫它；product 這一份仍然是重構後的溶液
    solid,
    // stabilityFrom 的四個值 lambda.js 都認得（own／ownRate／prior／none），試驗表算「使用者自己的數據」＝'own'；
    // 是四個數字還是一整張表看 stabilityShape，整份擬合結果在 fit
    stabilityFrom: ownStability ? 'own' : usingOwnRate ? 'ownRate' : usingPrior ? 'prior' : 'none',
    // 填了半衰期卻沒有用上的那一句（issues 裡也有同一句）；用上了或根本沒填就是 null
    ownRateDropped,
    // 分子自己的單點速率（用上了才有）：速率與它的出處、借了誰的活化能
    ownRate: usingOwnRate ? freeze({ halfLifeDays: oneRate.halfLifeDays, kPerMonth: oneK, tempC: oneTempC, source: isText(oneRate.source) ? oneRate.source : null,
      eaFrom: freeze({ classId: oneEa.classId, name: oneEa.name, eaKJ: oneEa.eaKJ }) }) : null,
    stabilityShape: table !== null ? 'table' : st !== null ? 'twoPoints' : 'none',
    fit, extrapStability: fitted ? toExtrapStability(fit, table) : null,
    prior: usingPrior ? freeze({ classId: fallback.prior.classId, name: fallback.prior.name, viaAlso: fallback.viaAlso,
      primaryClassId: fallback.primary.classId, primaryName: fallback.primary.name,
      refRate: fallback.prior.refRate, eaKJ: fallback.prior.eaKJ, sources: fallback.prior.sources ?? null, why: fallback.prior.why ?? null, self }) : null,
    model: { kRefPerMonth: hasStability ? kRef : null, refTempC: hasStability ? refC : null, activationEnergy: hasStability ? Ea : null, maxDataTempC: hasStability ? maxC : null } });
}

export const MIX_ROLES = freeze([...ROLES]);

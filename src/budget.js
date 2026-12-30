// 真實太空站的預算：一個藥品安定性實驗受哪些資源限制、照公開價目表要多少錢。純計算，不碰畫面、不 import。
// 資料在 data/budget.json，由呼叫端讀進來交給 loadBudget()。每個數字都有出處；查不到的是 null，附 gapKind 與 why：
//   unmeasured ＝ 有官方說法證明沒公開（例如價目表寫「表外項目逐案定價」）
//   notFound   ＝ 這次沒查到。沒把握就歸這一類。
// 錢一律帶幣別與年份；costOf() 遇到不同年份的錢要相加會直接丟錯。

const KINDS = ['official', 'measured', 'reported', 'derived'];
const GAPS = ['unmeasured', 'notFound'];
const ROUTES = ['commercial', 'pam'];
const INPUTS = ['samples', 'days', 'massKg', 'crewHours', 'cold', 'route'];
const MONEY = /^[A-Z]{3}(\/|$)/;                                        // 單位以幣別開頭，例如 USD、USD/kg

const fail = msg => { throw new Error(`budget：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = b => isText(b?.zh) && isText(b?.en);
const isDate = x => isText(x) && /^\d{4}(-\d{2}(-\d{2}(T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})?)?)?)?$/.test(x);
const words = s => s.trim().split(/\s+/).length;
const bi = (zh, en) => ({ zh, en });
const cents = x => Math.round(x * 100) / 100;                           // 27.2 × 20000 這種乘法會冒出 0.0000000001
const uniq = a => [...new Set(a)];
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const loaded = new WeakSet();
const check = lib => need(loaded.has(lib), '第一個參數要是 loadBudget() 的回傳值');

// 一格數字的規矩，loadBudget 用；路徑只拿來寫錯誤訊息
function checkField(o, path, ids) {
  need('value' in o && typeof o.unit === 'string', `${path} 缺 value 或 unit`);
  need(Array.isArray(o.sourceIds) && o.sourceIds.every(i => ids.has(i)), `${path} 的 sourceIds 對不到 sources`);
  need(isBi(o.note), `${path} 缺中文或英文說明`);
  if (o.value === null) {
    need(GAPS.includes(o.gapKind), `${path} 是 null，gapKind 要是 ${GAPS.join(' 或 ')}`);
    need(isBi(o.why), `${path} 是 null，缺中文或英文的 why`);
    need(o.gapKind !== 'unmeasured' || o.sourceIds.length > 0, `${path} 標 unmeasured，要附證明沒公開的出處`);
    need(!('kind' in o), `${path} 是 null，不該有 kind`);
  } else {
    need(KINDS.includes(o.kind), `${path} 的 kind 不對：${o.kind}`);
    need(o.sourceIds.length > 0, `${path} 沒有出處`);
    need(!('gapKind' in o) && !('why' in o), `${path} 有數字，不該有 gapKind 或 why`);
  }
  if (MONEY.test(o.unit) || 'currency' in o) {
    need(/^[A-Z]{3}$/.test(o.currency ?? '') && o.unit.startsWith(o.currency), `${path} 是錢，缺幣別或幣別跟單位對不上`);
    need(o.value === null ? (o.year === null || Number.isInteger(o.year)) : Number.isInteger(o.year), `${path} 是錢，缺年份`);
    need(o.value === null || (typeof o.value === 'number' && o.value >= 0), `${path} 的金額不是 0 以上的數字`);
  }
}

/**
 * 檢查並凍結 data/budget.json 的內容。
 * @param {object} json 讀進來的 JSON
 * @returns {object} 凍結過的副本，之後的函式只收這個
 */
export function loadBudget(json) {
  need(json && typeof json === 'object', '資料不是物件');
  const b = structuredClone(json);
  need(b.schema === 'budget/1', `schema 要是 budget/1，收到 ${b.schema}`);
  need(isDate(b.fetchedAt), 'fetchedAt 不是時間');
  need(Array.isArray(b.sources) && b.sources.length > 0, 'sources 是空的');
  const ids = new Set();
  for (const s of b.sources) {
    need(isText(s.id) && !ids.has(s.id), `sources 的代號空白或重複：${s.id}`); ids.add(s.id);
    need(isText(s.type) && isText(s.org) && isText(s.title) && /^https?:\/\//.test(s.url ?? '') && isText(s.license) && isDate(s.fetchedAt),
      `sources 的 ${s.id} 缺類型、機構、標題、網址、授權或抓取時間`);
    need(['published', 'updated'].every(k => !(k in s) || isDate(s[k])), `sources 的 ${s.id} 的日期格式不對`);
    need(s.type !== 'literature' || (isText(s.quote) && isText(s.quoteLocation)), `sources 的 ${s.id} 是文獻，缺原文或位置`);
    if ('quote' in s) {
      need(isText(s.quote) && isText(s.quoteLocation), `sources 的 ${s.id} 有原文就要有位置`);
      need(words(s.quote) <= 30, `sources 的 ${s.id} 的原文超過 30 個英文字`);
    }
  }
  (function walk(o, path) {
    if (!o || typeof o !== 'object') return;
    if ('kind' in o || ('value' in o && 'unit' in o)) return checkField(o, path, ids);
    for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k);
  })({ ...b, sources: null }, '');
  loaded.add(freeze(b));
  return b;
}

// realCapacity 的每一步長這樣：group 是 perYear／perResupply／perCycle，sourceIds 是所有輸入的出處合起來
const step = (group, id, label, o) => ({ group, id, label, ...o });
const from = (group, id, label, f, path) => step(group, id, label, {
  value: f.value, unit: f.unit, ...(f.value === null ? { gapKind: f.gapKind, why: f.why } : { kind: f.kind }),
  formula: bi(`取自 ${path}`, `Taken from ${path}`), sourceIds: f.sourceIds,
});
// 算一步：輸入裡有 null 就整步 null，沿用那一格的 gapKind 與 why，不拿 0 頂替。calc 收到的是各輸入的 value
const derived = (group, id, label, inputs, unit, calc, extraIds = []) => {
  const sourceIds = uniq([...inputs.flatMap(f => f.sourceIds), ...extraIds]);
  const gap = inputs.find(f => f.value === null);
  return step(group, id, label, gap
    ? { value: null, unit, gapKind: gap.gapKind, why: gap.why, formula: bi('有輸入是 null，這一步不算', 'An input is null, so this step is not computed'), sourceIds }
    : { unit, kind: 'derived', sourceIds, ...calc(...inputs.map(f => f.value)) });
};
const span = (group, id, label, a, b, unit) => derived(group, id, label, [a, b], unit, (x, y) => ({   // a ＝ 最新一年（當 value），b ＝ 前一年
  value: x, low: Math.min(x, y), high: Math.max(x, y), kind: a.kind,
  formula: bi('最新一年當 value，兩年的最小與最大當 low／high', 'Latest year as value; min and max of the two years as low/high'),
}));

/**
 * 真實太空站一年、每一趟補給、每一輪實驗，能讓藥品安定性實驗做到什麼程度。
 * 每一步都附算式與出處；算不出來的那一步是 null，附 gapKind 與 why。
 * @param {object} lib loadBudget() 的回傳值
 * @returns {{perYear: object, perResupply: object, perCycle: object, binding: object, steps: object[]}}
 */
export function realCapacity(lib) {
  check(lib);
  const { returns: r, ich, caps, issnl: { fy24, fy25 }, studies: { du2011: du } } = lib;
  const years = [r.cargoDragon2024, r.cargoDragon2025, r.cargoDragon2026];
  const pulls = ich.year1LongTermPulls;
  const stats = (...n) => ({ mean: n.reduce((a, b) => a + b, 0) / n.length, lo: Math.min(...n), hi: Math.max(...n), n });

  const steps = [
    derived('perYear', 'cargoReturns', bi('貨運龍飛船一年回地球幾趟', 'Cargo Dragon returns per year'), years, 'flights/yr', (...v) => {
      const { mean, lo, hi, n } = stats(...v);
      return { value: mean, low: lo, high: hi, formula: bi(`(${n.join(' + ')}) ÷ ${n.length} ＝ ${mean}（2024–2026）；最少 ${lo}、最多 ${hi}`, `(${n.join(' + ')}) / ${n.length} = ${mean} (2024-2026); min ${lo}, max ${hi}`) };
    }),
    derived('perYear', 'pullsPerStudyPerYear', bi('一個實驗一年最多拿回幾次樣品', 'Sample pulls per study per year, at most'), years, 'pulls/yr', (...v) => {
      const { mean, lo, hi } = stats(...v);
      return { value: mean, low: lo, high: hi, formula: bi('每趟回程最多帶回一個時間點 → 次數 ≤ 回程班次；只算貨運龍飛船，載人飛船的回程量沒有公開', 'At most one time point per return flight -> pulls <= returns; cargo Dragon only, crew-vehicle return capacity is not published') };
    }, du.returnDays.sourceIds),
    from('perYear', 'ichPullsYear1', bi('ICH Q1 第一年要驗幾次', 'ICH Q1 long-term pulls in year one'), pulls, 'ich.year1LongTermPulls'),
    derived('perYear', 'ichCoverage', bi('回程班次夠 ICH 第一年的幾成', 'Share of ICH year-one pulls the return flights can cover'), [...years, pulls], 'fraction', (...v) => {
      const p = v.pop(), { mean, lo, hi } = stats(...v);
      return { value: mean / p, low: lo / p, high: hi / p, formula: bi(`${mean} ÷ ${p} ＝ ${mean / p}（${lo} ÷ ${p} 到 ${hi} ÷ ${p}）`, `${mean} / ${p} = ${mean / p} (${lo}/${p} to ${hi}/${p})`) };
    }),
    from('perYear', 'companyDownmassKg', bi('商業路線每家公司一年最多下行', 'Commercial route: downmass per company per year'), caps.companyDownmassKgPerYear, 'caps.companyDownmassKgPerYear'),
    from('perYear', 'companyCrewHours', bi('商業路線每家公司一年最多太空人時間', 'Commercial route: crew hours per company per year'), caps.companyCrewHoursPerYear, 'caps.companyCrewHoursPerYear'),
    step('perYear', 'studiesPerYear', bi('一年能做幾個藥品安定性實驗', 'Drug-stability studies per year'), {
      value: null, unit: 'studies/yr', gapKind: 'notFound',
      why: bi('公開資料沒有一個安定性實驗用多少質量與太空人時間（Du 2011 沒寫），年報也沒單獨數安定性實驗，所以配額除不出實驗數', 'No public per-study mass or crew time (Du 2011 gives neither) and the annual reports do not count stability studies, so the caps cannot be divided into a study count'),
      formula: bi('配額 ÷ 每個實驗的用量 → 分母查不到', 'Allocation / per-study use -> denominator not found'),
      sourceIds: uniq([...lib.issnl.stabilityStudiesPerYear.sourceIds, ...du.massKg.sourceIds, ...du.crewHours.sourceIds, ...caps.companyDownmassKgPerYear.sourceIds]),
    }),
    span('perYear', 'payloadsAllFields', bi('國家實驗室一年送上去的載荷（所有領域）', 'National Lab payloads delivered per year, all fields'), fy25.payloadsDelivered, fy24.payloadsDelivered, 'payloads/yr'),
    span('perYear', 'crewTimeUse', bi('太空人時間用掉配額的幾成', 'Crew time used vs. allocation'), fy25.crewTimeUse, fy24.crewTimeUse, 'fraction'),
    span('perYear', 'upmassUse', bi('上行質量用掉配額的幾成', 'Upmass used vs. allocation'), fy25.upmassUse, fy24.upmassUse, 'fraction'),
    span('perYear', 'coldStowageUse', bi('冷藏空間用掉配額的幾成', 'Cold stowage used vs. allocation'), fy25.coldStowageUse, fy24.coldStowageUse, 'fraction'),
    span('perYear', 'poweredLockersUse', bi('供電櫃位用掉配額的幾成', 'Powered lockers used vs. allocation'), fy25.poweredLockersUse, fy24.poweredLockersUse, 'fraction'),
    span('perYear', 'leftOnGround', bi('準備好卻因資源不足沒上去的載荷', 'Payloads ready but left on the ground for lack of resources'), fy25.leftOnGround, fy24.leftOnGround, 'payloads/yr'),

    derived('perResupply', 'pullsPerStudyPerResupply', bi('一趟回程一個實驗拿回幾次', 'Pulls per study per return flight'), [du.returnDays, du.plannedIntervalMonths], 'pulls', () => ({
      value: 1, formula: bi('一趟回程把某一時間點的樣品帶回地面 ＝ 1 次（Du 2011 四套藥盒各搭不同班次）', 'One return flight brings back one time point = 1 (Du 2011 kits each came back on a different flight)'),
    })),
    from('perResupply', 'returnMassKg', bi('一趟貨運龍飛船帶回多少（所有單位合計）', 'Return mass of one cargo Dragon, all users'), r.returnMassKgCrs32, 'returns.returnMassKgCrs32'),
    from('perResupply', 'poweredLockers', bi('一趟的供電櫃位數', 'Powered lockers per Dragon'), r.poweredLockersPerDragon, 'returns.poweredLockersPerDragon'),
    from('perResupply', 'polarUnitsMax', bi('一趟最多飛過幾台 Polar 冷凍櫃', 'Most Polar freezers flown on one flight'), r.polarUnitsPerFlightMax, 'returns.polarUnitsPerFlightMax'),
    from('perResupply', 'coldReturnKg', bi('一趟能冷藏帶回多少', 'Cold return capacity per Dragon'), r.coldReturnKgPerDragon, 'returns.coldReturnKgPerDragon'),
    step('perResupply', 'studiesPerResupply', bi('一趟回程能帶幾個實驗的樣品', 'Studies whose samples fit on one return flight'), {
      value: null, unit: 'studies', gapKind: 'notFound',
      why: bi('每個實驗佔多少冷藏空間、每趟分給商業用戶多少，都沒有公開', 'Neither the cold space per study nor the share of each return flight given to commercial users is published'),
      formula: bi('分給商業用戶的回程空間 ÷ 每個實驗的用量 → 兩個都查不到', 'Commercial share of return space / per-study use -> neither found'),
      sourceIds: uniq([...r.coldReturnKgPerDragon.sourceIds, ...du.massKg.sourceIds]),
    }),

    span('perCycle', 'timeToFlightMonths', bi('上太空所需時間（年報指標，沒寫起算點）', 'Time to flight (report metric; start point not defined)'), fy25.timeToFlightMonths, fy24.timeToFlightMonths, 'months'),
    derived('perCycle', 'monthsToYearOnePoint', bi('上太空所需時間加 12 個月在站上', 'Time to flight plus 12 months on orbit'), [fy25.timeToFlightMonths, fy24.timeToFlightMonths, ich.submissionLongTermMonths], 'months', (a, b, m) => {
      const lo = Math.min(a, b), hi = Math.max(a, b);
      return { value: a + m, low: lo + m, high: hi + m, formula: bi(`${lo}–${hi} 個月上太空 ＋ ${m} 個月在站上 ＝ ${lo + m}–${hi + m} 個月；假設剛好有一趟在第 ${m} 個月回來，所以是下限`, `${lo}-${hi} months to flight + ${m} months on orbit = ${lo + m}-${hi + m} months; assumes a return flight lands exactly at month ${m}, so a lower bound`) };
    }),
    from('perCycle', 'submissionLongTermMonths', bi('ICH 送件要幾個月長期數據', 'Months of long-term data ICH expects at submission'), ich.submissionLongTermMonths, 'ich.submissionLongTermMonths'),
    from('perCycle', 'du2011PlannedIntervalMonths', bi('Du 2011 原本計畫多久取回一次', 'Du 2011 planned pull interval'), du.plannedIntervalMonths, 'studies.du2011.plannedIntervalMonths'),
    derived('perCycle', 'du2011ActualIntervalDays', bi('Du 2011 實際平均多久取回一次', 'Du 2011 actual mean pull interval'), [du.returnDays], 'day', days => {
      const station = days.slice(1), last = days.at(-1), mean = cents(last / station.length);   // 第一套留在太空梭上 13 天就回來，不算站上的取樣
      return { value: mean, formula: bi(`站上三套在第 ${station.join('、')} 天回來 → ${last} ÷ ${station.length} ＝ ${mean} 天`, `Station kits back on days ${station.join(', ')} -> ${last} / ${station.length} = ${mean} days`) };
    }),
  ];

  // 哪一項卡住：回程班次最多的一年也少於 ICH 第一年的次數就算卡住；國家實驗室的配額兩年裡有一年用到 100% 以上也算。
  // 輸入是 null 的放進 unknown，不當成「沒卡住」
  const verdicts = [['returnFlights', steps[0].value === null || pulls.value === null ? null : steps[0].high < pulls.value]];
  for (const k of ['upmassUse', 'crewTimeUse', 'coldStowageUse', 'poweredLockersUse']) {
    const v = [fy24[k].value, fy25[k].value];
    verdicts.push([k, v.includes(null) ? null : Math.max(...v) >= 1]);
  }
  const pick = want => verdicts.filter(([, x]) => x === want).map(([k]) => k);
  const binding = {
    tight: pick(true), loose: pick(false), unknown: pick(null),
    note: bi('回程班次少於 ICH 第一年要的次數就算卡住；配額用量兩年裡有一年 ≥ 100% 也算。其餘是「有配額沒用完」。', 'Return flights bind when they are fewer than ICH year-one pulls; an allocation binds when either year reached 100 percent. The rest had allocation left unused.'),
    sourceIds: uniq([...steps[0].sourceIds, ...pulls.sourceIds, ...['upmassUse', 'crewTimeUse', 'coldStowageUse', 'poweredLockersUse'].flatMap(k => [...fy24[k].sourceIds, ...fy25[k].sourceIds])]),
  };
  const group = g => Object.fromEntries(steps.filter(s => s.group === g).map(s => [s.id, s]));
  return freeze({ perYear: group('perYear'), perResupply: group('perResupply'), perCycle: group('perCycle'), binding, steps });
}

/**
 * 一次真實實驗照 NASA 公開價目表（2021 年起）的每一筆費用。價錢沒有出處、超過配額或缺輸入的那一筆 amount 是 null。
 * @param {object} lib loadBudget() 的回傳值
 * @param {{samples:number, days:number, massKg:number, crewHours:number, cold?:boolean, route?:'commercial'|'pam'}} input
 *   samples 樣品數、days 在站上放幾天、massKg 上下行的重量、crewHours 太空人時數、cold 要不要溫控、
 *   route：commercial ＝ 商業用途價目（Table A），pam ＝ 私人太空人任務價目（Table B，NASA 向任務業者收的價）
 */
export function costLines(lib, input = {}) {
  check(lib);
  need(input && typeof input === 'object', '第二個參數要是物件');
  const bad = Object.keys(input).filter(k => !INPUTS.includes(k));
  need(bad.length === 0, `看不懂的輸入：${bad.join('、')}`);
  const { samples, days, massKg, crewHours, cold = false, route = 'commercial' } = input;
  need(ROUTES.includes(route), `route 要是 ${ROUTES.join(' 或 ')}，收到 ${route}`);
  need(typeof cold === 'boolean', 'cold 要是 true 或 false');
  for (const [k, v] of Object.entries({ samples, days, massKg, crewHours })) need(v == null || (Number.isFinite(v) && v >= 0), `${k} 要是 0 以上的數字，收到 ${v}`);
  need(samples == null || (Number.isInteger(samples) && samples >= 1), `samples 要是 1 以上的整數，收到 ${samples}`);
  need(massKg == null || massKg > 0, 'massKg 要大於 0');

  const P = route === 'pam' ? lib.prices.pam2021 : lib.prices.commercial2021;
  const caps = lib.caps, page = lib.sources.some(s => s.id === 'nasa-price-page') ? ['nasa-price-page'] : [];   // 「表外逐案定價」那句話的出處
  const lines = [];
  const add = (id, label, price, qty, qtyUnit, cap) => {
    const base = { id, label, qty: qty ?? null, qtyUnit, unitPrice: price.value, currency: price.currency, year: price.year, sourceIds: [...price.sourceIds] };
    if (qty == null) return lines.push({ ...base, amount: null, gapKind: 'noInput', why: bi('這一筆缺輸入', 'Input missing for this line') });
    if (price.value === null) return lines.push({ ...base, amount: null, gapKind: price.gapKind, why: price.why });
    if (cap && qty > cap.value) return lines.push({ ...base, amount: null, gapKind: 'unmeasured', sourceIds: uniq([...base.sourceIds, ...cap.sourceIds, ...page]),
      why: bi(`超過每家公司每年 ${cap.value} ${cap.unit.split('/')[0]} 的上限，表外逐案定價`, `Over the ${cap.value} ${cap.unit.split('/')[0]} per-company yearly cap; priced case by case outside the policy`) });
    lines.push({ ...base, amount: cents(price.value * qty) });
  };
  const capOf = f => (route === 'commercial' ? f : null);                 // 私人太空人任務的表沒有每家公司的上限

  if (cold) add('conditionedRoundTrip', bi('溫控貨物來回', 'Conditioned cargo, round trip'), P.conditionedRoundTripPerKg, massKg, 'kg');
  else {
    add('upmass', bi('上行', 'Upmass'), P.upmassPerKg, massKg, 'kg', capOf(caps.companyUpmassKgPerYear));
    add('downmass', bi('下行', 'Downmass'), P.downmassPerKg, massKg, 'kg', capOf(caps.companyDownmassKgPerYear));
  }
  add('crew', bi('太空人時間', 'Crew time'), P.crewPerHour, crewHours, 'h', capOf(caps.companyCrewHoursPerYear));
  if (days == null || days > 0) {
    if (cold) add('coldStowage', bi('在站上冷藏', 'On-orbit cold stowage'), P.coldStowagePerDay, days, 'day');
    else {
      // ponytail: 袋數只照重量算（每袋 27.2 公斤），體積放不下要多袋時會低估
      const bags = massKg == null ? null : Math.ceil(massKg / caps.ctbeMassKg.value);
      add('stowage', bi('在站上保管', 'On-orbit stowage'), P.stowagePerCtbeDay, bags == null || days == null ? null : bags * days, 'CTBE·day');
    }
  }
  return freeze(lines);
}

/**
 * 一次真實實驗照 NASA 公開價目表的總價。任何一筆的價錢沒有出處、超過配額，或四個輸入缺任何一個，就回 null，不湊數。
 * 這是 NASA 的「全額償還價值」：走國家實驗室時由 NASA 付；私人太空人任務業者向客戶收多少不公開。
 * @returns {null|{value:number, currency:string, year:number, unit:string, perSample:number, kind:'derived', route:string, lines:object[], sourceIds:string[], note:object}}
 */
export function costOf(lib, input = {}) {
  const lines = costLines(lib, input);
  const { samples, days, massKg, crewHours, route = 'commercial' } = input;
  if ([samples, days, massKg, crewHours].some(v => v == null) || lines.some(l => l.amount === null)) return null;
  const years = uniq(lines.map(l => `${l.currency} ${l.year}`));
  need(years.length === 1, `不同幣別或年份的錢不能相加：${years.join('、')}`);
  const value = cents(lines.reduce((s, l) => s + l.amount, 0));
  return freeze({
    value, currency: lines[0].currency, year: lines[0].year, unit: lines[0].currency, perSample: cents(value / samples),
    kind: 'derived', route, lines, sourceIds: uniq(lines.flatMap(l => l.sourceIds)),
    note: bi(`NASA 公開價目表的全額償還價值（${lines[0].year} 年美元）。走國家實驗室時由 NASA 付；私人太空人任務業者向客戶收的價錢不公開。`,
      `NASA's full reimbursable value from the public price list (${lines[0].year} USD). On the National Lab route NASA pays it; what a private-mission provider charges its customer is not public.`),
  });
}

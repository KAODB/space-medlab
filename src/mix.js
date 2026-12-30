// 自由配方 → 推估引擎吃得下的 product。使用者自己配：有效成分填一個、其他成分填幾個都行，每一味的反應速率常數
// 先查實測值，查不到就用 koh.js 向描述符最接近的化合物類推。純計算：不碰畫面，只 import 同樣純計算的 assay.js 與 koh.js。
import { classify, priorFor } from './prior.js';
// 通用常數（氣體常數、水的輻解產率、原子量、等級與六軸的名稱）沿用 data/insulin.json 那一份，連同它們的出處：
// 那些是水本身的性質與物理常數，不是胰島素的。凡是只有胰島素才成立的東西，一律不帶進來。
import { loadProduct } from './assay.js';
import { estimateKOH } from './koh.js';

const ROLES = ['active', 'buffer', 'preservative', 'stabiliser', 'other'];
const CONTAINERS = ['vial', 'pen'];
const K0 = 273.15, WATER_MW = 18.015;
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

export function validateMix(mix) {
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
  if (!out.length) {
    const solids = mix.active.mgPerMl + others.reduce((a, o) => a + o.mgPerMl, 0);
    if (solids >= MAX_SOLIDS) add(`每毫升溶進去 ${solids.toPrecision(4)} 毫克，比 1 毫升藥水還重，水的濃度會變成 0 或負的`, `${solids.toPrecision(4)} mg of solids per mL weighs as much as the millilitre of solution itself, leaving zero or negative water`);
  }
  return freeze(out);
}

function stabilityErrors(st, add) {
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
function priorPath(mix, priors) {
  if (!priors) return null;
  const probe = { name: mix.active.name, dosageForm: mix.container ?? null, priorClass: mix.priorClass ?? null };
  const hit = classify(priors, probe);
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
  return { kind: 'none', why: first.firstOrder === false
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

const cells = (hasStability, viaPrior = false, priorSource = null) => Object.fromEntries(Object.entries(CELL).map(([a, f]) => {
  const c = f(hasStability);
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
  const bad = validateMix(mix);
  if (bad.length) { const err = new Error(`mix：${bad.map(m => m.zh).join('；')}`); err.issues = bad; throw err; }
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

  const ownStability = st !== null;
  const fallback = ownStability ? null : priorPath(mix, opts.priors ?? null);
  const usingPrior = fallback?.kind === 'prior';
  const hasStability = ownStability || usingPrior;
  if (usingPrior) {
    const p = fallback.prior;
    note(`沒有填安定性數據，所以溫度那一軸退到「${p.name.zh}」這一類的文獻先驗：`
      + `${p.refRate.tempC} °C 每月掉 ${p.refRate.value}%、活化能中位 ${p.eaKJ.mid} kJ/mol（${p.eaKJ.n} 個化合物）。`
      + `這不是這個藥自己的數據，是同類的，所以整條溫度軸標成推算的。`
      + (fallback.viaAlso ? `另外：這個配方其實被分到「${fallback.primary.name.zh}」，那一類不是一級反應，`
        + `所以這裡走的是化學降解那一路，真正的機轉沒算進去——這個數字是上限，真值會更差。` : ''),
      `No stability data was entered, so the temperature axis falls back to the published prior for "${p.name.en}": `
      + `${p.refRate.value}% lost per month at ${p.refRate.tempC} °C, median activation energy ${p.eaKJ.mid} kJ/mol (${p.eaKJ.n} compounds). `
      + `This is not this drug's own data but its class's, so the whole temperature axis is marked as derived.`
      + (fallback.viaAlso ? ` Also: this formulation classifies as "${fallback.primary.name.en}", which is not first-order, `
        + `so this is the chemical-degradation route only and the real mechanism is not included — the number is an upper bound and the truth is worse.` : ''));
  }
  if (!hasStability) note('沒有填安定性數據，同類的文獻先驗也用不上：溫度與結冰這兩軸算不出來，剩餘含量會留空（輻射照樣算得出來）。'
      + (fallback?.why ? `${fallback.why.zh}` : ''),
    'No stability data was entered: the temperature and freezing axes cannot be computed and the remaining content is left blank (radiation is still computed).');

  // 熱流失的兩個參數。沒有數據時仍要給 loadProduct 一個大於 0 的數字（它規定如此），但 computes 會把溫度拿掉，算不到它
  const rate = p => -Math.log(1 - p / 100);
  const kRef = ownStability ? rate(st.lowLossPct) : usingPrior ? fallback.prior.refRate.kPerMonth : 1e-9;
  const Ea = ownStability ? t.gasConstant.value * Math.log(rate(st.highLossPct) / rate(st.lowLossPct)) / (1 / (st.lowC + K0) - 1 / (st.highC + K0))
    : usingPrior ? fallback.prior.eaKJ.mid * 1000 : 1;
  const refC = ownStability ? st.lowC : usingPrior ? fallback.prior.refRate.tempC : 25;
  const maxC = ownStability ? st.highC : usingPrior ? fallback.prior.refRate.tempC : 25;
  const priorCite = usingPrior
    ? `${fallback.prior.name.zh}類別先驗（${fallback.prior.eaKJ.n} 個化合物，data/prior.json）`
    : null;
  const own = ownStability
    ? bi(`使用者自己填的：${st.lowC} °C 每月掉 ${st.lowLossPct}%、${st.highC} °C 每月掉 ${st.highLossPct}%`, `Entered by hand: ${st.lowLossPct}% lost per month at ${st.lowC} °C and ${st.highLossPct}% at ${st.highC} °C`)
    : usingPrior
      ? bi(`不是這個藥自己的數據：退到「${fallback.prior.name.zh}」這一類的文獻先驗（${fallback.prior.eaKJ.n} 個化合物）`,
           `Not this drug's own data: fallen back to the published prior for "${fallback.prior.name.en}" (${fallback.prior.eaKJ.n} compounds)`)
      : bi('這個配方沒有安定性數據，這一格算不到', 'This formulation has no stability data and this field is never used');
  // 用先驗時出處掛文獻（先驗自己帶的那幾筆），不掛使用者；使用者填的才掛使用者。
  const mineSources = usingPrior ? (fallback.prior.sources ?? []).map(x => (typeof x === 'string' ? x : x.text ?? x.citation ?? JSON.stringify(x))) : [];
  const mineField = (value, unit = null) => ({ value, unit, sources: mineSources, note: own });

  const parts = [
    { id: 'solution', layer: bi('整瓶藥水', 'Whole solution'), name: bi(`${mix.name}（整瓶藥水）`, `${mix.name} (whole solution)`),
      concMolPerL: null, solute: null, kOH: null, kOHRef: null, noCompete: null,
      computes: hasStability ? ['radiation', 'temperature', 'freezing'] : ['radiation'], note: '', cells: cells(hasStability, usingPrior, priorCite) },
    { id: 'water', layer: bi('最小成分', 'Smallest unit'), name: bi(`水（溶劑，約 ${sig3(waterMol)} 莫耳／公升）`, `Water (solvent, about ${sig3(waterMol)} mol/L)`),
      concMolPerL: waterMol, solute: 'water', kOH: null, kOHRef: null,
      noCompete: { reason: bi('水是溶劑：氫氧自由基就是在水裡產生、在水裡擴散的，碰到水不會被用掉。', 'Water is the solvent: hydroxyl radicals are formed in it and diffuse through it; meeting water does not use them up.'),
        kOHBelow: null, sources: [SOURCE], where: bi('表 8 沒有水這一列', 'Table 8 has no entry for water') },
      computes: [], note: '不參與競爭：見 noCompete', cells: cells(hasStability, usingPrior, priorCite) },
    ...rows.map(({ ing, role, kOH, kOHRef }) => {
      const mol = ing.mgPerMl / ing.mw, id = slug(ing.name);
      return { id, layer: ROLE_NAME[role], name: bi(`${ing.name}（${ROLE_NAME[role].zh}，${sig3(mol * 1000)} 毫莫耳／公升）`, `${ing.name} (${ROLE_NAME[role].en}, ${sig3(mol * 1000)} mmol/L)`),
        concMolPerL: mol, solute: id, kOH, kOHRef, noCompete: null,
        computes: role === 'active' && hasStability ? ['radiation', 'temperature', 'freezing'] : ['radiation'], note: '', cells: cells(hasStability, usingPrior, priorCite) };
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
      activationEnergy: mineField(Ea, 'J/mol'), maxDataTempC: mineField(maxC, '°C'),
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
        heat: ownStability
          ? bi(`流失照一級反應算，速度跟溫度的關係照阿瑞尼士公式，兩個溫度點是使用者自己填的：${st.lowC} °C 每月掉 ${st.lowLossPct}%、${st.highC} °C 每月掉 ${st.highLossPct}%。`,
               `Loss is treated as a first-order reaction and its rate follows the Arrhenius equation, from two points entered by hand: ${st.lowLossPct}% lost per month at ${st.lowC} °C and ${st.highLossPct}% at ${st.highC} °C.`)
          : usingPrior
            ? bi(`流失照一級反應算，速度跟溫度的關係照阿瑞尼士公式。但兩個參數不是這個藥自己量的，是「${fallback.prior.name.zh}」這一類的文獻先驗：`
                 + `${fallback.prior.refRate.tempC} °C 每月掉 ${fallback.prior.refRate.value}%、活化能取中位 ${fallback.prior.eaKJ.mid} kJ/mol（${fallback.prior.eaKJ.n} 個化合物）。`
                 + `同類的藥彼此差很多，所以這個數字只能當成量級，填進這個藥自己的安定性數據就會準得多。`,
                 `Loss is treated as a first-order reaction following the Arrhenius equation, but neither parameter was measured on this drug. Both come from the published prior for "${fallback.prior.name.en}": `
                 + `${fallback.prior.refRate.value}% lost per month at ${fallback.prior.refRate.tempC} °C, median activation energy ${fallback.prior.eaKJ.mid} kJ/mol (${fallback.prior.eaKJ.n} compounds). `
                 + `Drugs within a class differ widely, so read this as an order of magnitude; entering this drug's own stability data makes it far sharper.`)
            : bi('這個配方沒有安定性數據，熱流失算不出來。', 'This formulation has no stability data, so the heat loss cannot be computed.'),
        radiation: bi('輻射的流失算的是上限：水吸收能量打出自由基，自由基按各溶質的反應速率 × 濃度分配，但水合電子、氫原子與過氧化氫仍然全部算在有效成分頭上。',
                      'The radiation loss is an upper bound: water absorbs the energy and produces radicals, which are divided by each solute\u2019s reaction rate × concentration, while hydrated electrons, hydrogen atoms and hydrogen peroxide are still all counted against the active ingredient.'),
      },
      heatData: { value: [], unit: '%', sources: [], note: bi('這個配方沒有廠商量到的點', 'There are no manufacturer-measured points for this formulation') },
      phRange: { value: null, unit: null, sources: [], note: bi('使用者沒有填 pH；借來的速率常數不一定是在同一個 pH 量的', 'No pH was entered; a borrowed rate constant was not necessarily measured at the same pH') },
      assumptions: [bi('整瓶藥水當成均勻的水溶液，沒有考慮沉澱、分層或容器吸附。', 'The whole solution is treated as a uniform aqueous solution, with no precipitation, layering or adsorption to the container.')],
    },
    sources: structuredClone(template.sources ?? []),
  };
  if (!hasStability) for (const q of json.parts) q.computes = q.computes.filter(a => a !== 'temperature' && a !== 'freezing');

  const product = loadProduct(json);
  const partIds = hasStability ? ['solution'] : ['water', ...rows.map(r => slug(r.ing.name))];
  return freeze({ product, parts: partIds, issues, provenance, hasStability, ownStability,
    stabilityFrom: ownStability ? 'own' : usingPrior ? 'prior' : 'none',
    prior: usingPrior ? freeze({ classId: fallback.prior.classId, name: fallback.prior.name, viaAlso: fallback.viaAlso,
      primaryClassId: fallback.primary.classId, primaryName: fallback.primary.name,
      refRate: fallback.prior.refRate, eaKJ: fallback.prior.eaKJ, sources: fallback.prior.sources ?? null, why: fallback.prior.why ?? null }) : null,
    model: { kRefPerMonth: hasStability ? kRef : null, refTempC: hasStability ? refC : null, activationEnergy: hasStability ? Ea : null, maxDataTempC: hasStability ? maxC : null } });
}

export const MIX_ROLES = freeze([...ROLES]);

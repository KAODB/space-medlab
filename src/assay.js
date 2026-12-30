// 推估引擎：一個藥的每個成分，在六種太空條件下理應變多少。純計算：不 import、不碰畫面，資料由呼叫端傳進來（data/*.json）。
// 算法搬自 ../成分往上推估/推估.py。沒有數字的地方一律回 null，不用 0 代替。單位：秒、°C、戈雷、莫耳／公升。
const AXIS_IDS = ['radiation', 'temperature', 'freezing', 'vacuum', 'microgravity', 'light'];
const GRADES = ['算', '文', '理', '空', '—']; // 順序＝有多少根據，多到少
const GAPS = ['unmeasured', 'notFound']; // 某一軸算不出數字時是哪一種空：unmeasured＝公開資料確定沒有人量過（要附出處）；notFound＝沒查到，沒把握一律用這個
const CONSTANTS = ['kRefPerMonth', 'refTempC', 'activationEnergy', 'gasConstant', 'daysPerMonth', 'yieldAll', 'proteinMolPerL', 'limit', 'minTempC', 'maxDataTempC'];
const KELVIN = 273.15, DAY = 86400;
// 輸入的合理範圍：只用來擋單位傳錯（例如把 K 當成 °C），不是物理數字
const RANGE = { tempC: [-250, 250], months: [0, 1200], gy: [0, 1e6], t: [0, 1e10], doseRateGyPerS: [0, 1e4], frozen: [0, 1], uvWm2: [0, 1e5], g: [0, 100] };

const fail = msg => { throw new Error(`assay：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const inRange = (name, v) => { const [lo, hi] = RANGE[name]; need(Number.isFinite(v) && v >= lo && v <= hi, `${name} 要是 ${lo} 到 ${hi} 之間的數字，收到 ${v}`); return v; };
const bi = (zh, en) => ({ zh, en });
const joinBi = (list, zh, en) => bi(list.map(x => x.zh).join(zh), list.map(x => x.en).join(en));
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = x => isText(x?.zh) && isText(x?.en);
const isRate = x => x === null || (Number.isFinite(x) && x > 0);
const isRef = r => r && isText(r.pH) && Array.isArray(r.sources) && r.sources.length > 0 && r.sources.every(isText) && isBi(r.where) && (r.note === null || isBi(r.note)); // 反應速率常數的 pH、出處、位置
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const uniq = list => [...new Set(list)];

// ── 資料 ──
const loaded = new WeakSet();
const check = product => need(loaded.has(product), '第一個參數要是 loadProduct() 的回傳值');

export function loadProduct(json) {
  need(json && typeof json === 'object', '資料不是物件');
  const p = structuredClone(json);
  need(isText(p.id) && isBi(p.name), 'id 或 name 缺中文或英文');
  need(p.limitPct > 0 && p.limitPct < 100, `limitPct 要在 0 和 100 之間，收到 ${p.limitPct}`);
  for (const g of GRADES) need(isBi(p.grades?.[g]?.name) && isBi(p.grades[g].text), `grades 缺「${g}」`);
  need(Array.isArray(p.axes) && p.axes.map(a => a.id).join() === AXIS_IDS.join(), `axes 要照順序是 ${AXIS_IDS.join('、')}`);
  p.axes.forEach(a => {
    const g = a.gap, where = `axes 的 ${a.id}.gap`, cited = t => p.sources?.some(s => s.text === t && /^https?:\/\//.test(s.url ?? ''));
    need(isBi(a.name), `axes 的 ${a.id} 缺名稱`);
    need(GAPS.includes(g?.gapKind), `${where} 的 gapKind 只能是 ${GAPS.join(' 或 ')}：${g?.gapKind}`);
    need(isBi(g.why), `${where} 缺中文或英文的 why`);
    need(g.gapKind !== 'unmeasured' || (Array.isArray(g.sources) && g.sources.length > 0 && g.sources.every(cited)), `${where} 標 unmeasured（確認沒人量過）要附證據：出處要列在 sources 裡、而且有網址`);
  });
  for (const c of CONSTANTS) need(Number.isFinite(p.model?.[c]?.value) && Array.isArray(p.model[c].sources), `model.${c} 沒有數值或出處欄`);
  for (const c of ['kRefPerMonth', 'activationEnergy', 'gasConstant', 'daysPerMonth', 'yieldAll', 'proteinMolPerL']) need(p.model[c].value > 0, `model.${c} 要大於 0`);
  need(p.model.limit.value === p.limitPct, 'limitPct 跟 model.limit 不一致');
  need(isText(p.model.protein) && isBi(p.model.explain?.heat) && isBi(p.model.explain?.radiation), 'model 缺 protein 或 explain');
  const oh = p.model.yields?.value?.hydroxylRadical; // µmol/J
  need(oh > 0 && oh * 1e-6 <= p.model.yieldAll.value, 'model.yields 的 hydroxylRadical 不對，或比 yieldAll 還大');
  const pk = p.model.proteinKOH;
  need(pk && isRate(pk.measured) && isBi(pk.measuredNote) && isRef(pk.residueSumRef) && (pk.measured === null || isRef(pk.measuredRef)), 'model.proteinKOH 的數值或出處不對');
  need(Array.isArray(p.residues) && p.residues.length > 0, 'residues 是空的');
  p.residues.forEach((r, i) => need(isBi(r.name) && Number.isInteger(r.count) && r.count > 0 && isRate(r.kOH) && (r.kOH === null || isRef(r.kOHRef)), `residues 第 ${i + 1} 列（${r.name?.zh}）有欄位不對`));
  need(Array.isArray(p.parts) && p.parts.length > 0, 'parts 是空的');
  const seen = new Set();
  for (const q of p.parts) {
    need(isText(q.id) && !seen.has(q.id), `成分代號空白或重複：${q.id}`); seen.add(q.id);
    need(isBi(q.name) && isBi(q.layer), `${q.id} 缺名稱或層`);
    need(isRate(q.concMolPerL) && isRate(q.kOH), `${q.id} 的 concMolPerL 或 kOH 要是正數或 null`);
    need(q.kOH === null || isRef(q.kOHRef), `${q.id} 的 kOH 沒有寫 pH、出處或位置`);
    need(q.noCompete === null || (isBi(q.noCompete?.reason) && isRate(q.noCompete.kOHBelow) && q.kOH === null), `${q.id} 的 noCompete 不對：要有中英文理由，而且不能同時有 kOH`);
    need(q.solute === null || isText(q.solute), `${q.id} 的 solute 要是文字或 null`);
    need(Array.isArray(q.computes) && q.computes.every(a => AXIS_IDS.slice(0, 3).includes(a)), `${q.id} 的 computes 不對`);
    for (const a of AXIS_IDS) {
      const c = q.cells?.[a], where = `${q.id} × ${a} 那一格`;
      need(c && GRADES.includes(c.grade), `${where}沒有等級或等級不對`);
      need(isBi(c.text), `${where}缺中文或英文`);
      need(typeof c.source === 'string' && (isText(c.source) || !'算文'.includes(c.grade)), `${where}沒有出處`);
    }
  }
  loaded.add(freeze(p));
  return p;
}

// ── 純函式（跟 推估.py 同名算法一致）──
const C = (product, name) => product.model[name].value;

export function kAt(product, tempC) {
  check(product); inRange('tempC', tempC);
  return C(product, 'kRefPerMonth') * Math.exp(-C(product, 'activationEnergy') / C(product, 'gasConstant') * (1 / (tempC + KELVIN) - 1 / (C(product, 'refTempC') + KELVIN)));
}
const decayPct = kt => 100 * (1 - Math.exp(-kt)); // kt＝∫k dt
export const heatLossPct = (product, tempC, months) => decayPct(kAt(product, tempC) * inRange('months', months));

// share＝氫氧自由基打在蛋白質上的比例。只有氫氧自由基照比例分，水合電子、氫原子、過氧化氫都算在蛋白質頭上；1＝全部算在蛋白質頭上
const radPct = (product, gy, share = 1) => 100 * Math.min(1, (C(product, 'yieldAll') - (1 - share) * C(product, 'yields').hydroxylRadical * 1e-6) * gy / C(product, 'proteinMolPerL'));
export function radLossPct(product, gy) { check(product); return radPct(product, inRange('gy', gy)); }

// 兩種流失直接相加（跟 推估.py 一樣）；劑量很大時會小於 0，那是「上限相加」的結果，不是真的含量
export const remainingPct = (product, tempC, months, gy) => 100 - heatLossPct(product, tempC, months) - radLossPct(product, gy);

export function monthsToLimit(product, tempC, gy) {
  const k = kAt(product, tempC), room = 100 - product.limitPct - radLossPct(product, gy);
  return room > 0 ? -Math.log(1 - room / 100) / k : 0;
}

function pick(product, ids) {
  check(product); need(Array.isArray(ids) && ids.length > 0, 'parts 要是至少一個成分代號的陣列');
  return uniq(ids).map(id => product.parts.find(q => q.id === id) ?? fail(`不認得的成分：${id}`));
}

// 蛋白質的反應速率常數：有整個分子的實測值就用；沒有就用各殘基「個數 × k」加總（高估），有一個殘基沒有 k 就沒有總和
function proteinRate(product) {
  const pk = product.model.proteinKOH;
  if (pk.measured !== null) return { kOH: pk.measured, basis: 'measured', ref: pk.measuredRef };
  const known = product.residues.every(r => r.kOH !== null);
  return known ? { kOH: product.residues.reduce((s, r) => s + r.count * r.kOH, 0), basis: 'residueSum', ref: pk.residueSumRef } : { kOH: null, basis: null, ref: null };
}

// 氫氧自由基分給誰。競爭動力學：share_i = k_i·c_i ÷ Σ k_j·c_j
// 四類分開回報：shares＝會搶的溶質；notCompeting＝不參與（附理由）；mixture＝整瓶藥水這種混合物，選到就照上限算；missing＝會搶但沒查到數字
export function radicalShares(product, partIds) {
  const chosen = pick(product, partIds), protein = proteinRate(product);
  const notCompeting = chosen.filter(q => q.noCompete).map(q => ({ id: q.id, name: q.name, ...q.noCompete }));
  const mixture = chosen.filter(q => !q.noCompete && q.solute === null).map(q => q.id);
  const rows = chosen.filter(q => !q.noCompete && q.solute !== null).map(q => {
    const k = q.kOH !== null ? { kOH: q.kOH, basis: 'measured', ref: q.kOHRef } : q.solute === product.model.protein ? protein : { kOH: null, basis: null, ref: null };
    return { id: q.id, name: q.name, solute: q.solute, share: null, kOH: k.kOH, concMolPerL: q.concMolPerL, basis: k.basis, pH: k.ref?.pH ?? null, sources: k.ref?.sources ?? [], where: k.ref?.where ?? null, note: k.ref?.note ?? null };
  });
  // 同一種分子的不同層（胺基酸、鏈、摺疊…）只算一次，用第一個數字齊全的那一層
  const full = r => r.kOH !== null && r.concMolPerL !== null;
  const shares = uniq(rows.map(r => r.solute)).map(s => rows.find(r => r.solute === s && full(r)) ?? rows.find(r => r.solute === s));
  const lacking = shares.filter(r => !full(r)), complete = lacking.length === 0 && mixture.length === 0;
  if (complete) { const total = shares.reduce((s, r) => s + r.kOH * r.concMolPerL, 0); shares.forEach(r => { r.share = r.kOH * r.concMolPerL / total; }); }
  return freeze({ shares, notCompeting, mixture, missing: lacking.map(r => r.id), complete, why: sharesWhy(product, { shares, mixture, lacking, complete }) });
}

function sharesWhy(product, { shares, mixture, lacking, complete }) {
  if (complete && !shares.length) return bi('選到的成分都不跟別人搶氫氧自由基，沒有東西要分。', 'None of the chosen parts compete for hydroxyl radicals, so there is nothing to divide.');
  if (complete) return bi('照各溶質的反應速率 × 濃度分配氫氧自由基。', "Hydroxyl radicals are divided by each solute's reaction rate × concentration.");
  const list = [];
  if (mixture.length) list.push(bi('整瓶藥水是混合物，不拆開分配；要看誰分到多少，請改選各個溶質。', 'The whole solution is a mixture and is not divided; to see who takes how much, choose the individual solutes instead.'));
  if (lacking.length) {
    const what = joinBi(lacking.map(r => { const k = r.kOH === null, c = r.concMolPerL === null; return bi(`${r.name.zh}缺${[k && '反應速率常數', c && '濃度'].filter(Boolean).join('與')}`, `${r.name.en}: no ${[k && 'rate constant', c && 'concentration'].filter(Boolean).join(' or ')}`); }), '；', '; ');
    list.push(bi(`算不出來：${what.zh}。`, `Cannot be calculated: ${what.en}.`));
  }
  return joinBi(list, '', ' ');
}

// ── 自由基的去路（競爭動力學）──
// 水被輻射打出氫氧自由基之後，它只有這幾條路：被溶質搶走（只有這一條會改動藥）、跟另一個氫氧自由基復合成過氧化氫、
// 被水自己累積下來的輻解產物（超氧陰離子、過氧化氫）吃掉、跟水合電子中和。被搶走與被吃掉都是一級反應（速率 ∝ [·OH]），
// 彼此復合是二級（∝ [·OH]²），所以誰佔上風完全看穩態濃度，而穩態濃度看劑量率：劑量率越低，[·OH] 越低，復合越輪不到。
// 在 ISS 艙內（0.3 毫戈雷／天）算出來，復合佔的比例是 10⁻¹⁵ 這個量級——推導與每一個數字寫在 docs/輻射那一軸的推導.md。
// 速率常數全部抄自 Buxton 等 1988（J Phys Chem Ref Data 17:513）表 2「Reactions in the radiolysis of pure water」，第 518 頁。
const RAD_SOURCE = 'Buxton 等 1988，J Phys Chem Ref Data 17:513，表 2（第 518 頁）';
const RAD_WHERE = bi('表 2「純水輻解裡的反應」，第 518 頁', 'Table 2, "Reactions in the radiolysis of pure water", p. 518');
// 原表這兩列印的就是 2k，不是 k。[·OH] 的消耗速率是 2k[·OH]²，所以常數本身已經含那個 2，用的時候不要再乘一次。
const K_REC = 1.1e10;   // ·OH + ·OH → H₂O₂，原表印「2k = 1.1 × 10¹⁰」
const K_EE = 1.1e10;    // e⁻aq + e⁻aq → H₂ + 2OH⁻，原表印「2k = 1.1 × 10¹⁰」
const K_O2 = 8e9;       // ·OH + O₂·⁻ → OH⁻ + O₂
const K_H2O2 = 2.7e7;   // ·OH + H₂O₂ → H₂O + HO₂·（同一個值也在表 8 第 159 列、第 689 頁，就是 data/koh.json 的那一筆）
const K_EAQ = 3.0e10;   // ·OH + e⁻aq → OH⁻
const YIELD_KEYS = ['hydroxylRadical', 'hydratedElectron', 'hydrogenAtom', 'hydrogenPeroxide'];

// 三條非溶質的路都往「搶得比實際多」的方向取，這樣溶質分到的比例是下限、藥的流失是上限
const CEIL_O2 = bi('上限：水合電子與氫原子全部變成超氧陰離子，而且整趟一個都沒有被消掉。真正的穩態遠低於此；超氧陰離子歧化的速率常數在 Bielski 等 1985，不在 Buxton 1988 裡，沒有讀到原文，所以不拿它入算，改用這個不需要它的上限。',
  'An upper bound: every hydrated electron and hydrogen atom is taken to become superoxide, and none of it is removed for the whole run. The true steady state is far lower; the rate constant for superoxide dismutation is in Bielski et al. 1985, not in Buxton 1988, and that paper was not read, so it is not used — this bound does not need it.');
const CEIL_H2O2 = bi('上限：過氧化氫整趟一個都沒有被消掉。', 'An upper bound: none of the hydrogen peroxide is removed for the whole run.');
const CEIL_EAQ = bi('上限：水合電子只被自己消掉，溶氧、溶質、水（e⁻aq + H₂O → H· + OH⁻，表 2 的 1.9 × 10¹）都不算，所以在高劑量率下寬到會蓋過溶質；低劑量率下它小到無所謂，本實驗室用得到的劑量率都在那一端。真正的穩態遠低於此。',
  'An upper bound: hydrated electrons are removed only by each other, counting neither dissolved oxygen, nor the solutes, nor water itself (e⁻aq + H₂O → H· + OH⁻, 1.9 × 10¹ in Table 2); at high dose rates it is therefore loose enough to overtake the solutes, while at low dose rates it is too small to matter — and every dose rate this laboratory is for lies at that end. The true steady state is far lower.');
const REC_NOTE = bi('二級反應：速率是 2k[·OH]²，佔比隨劑量率升高，劑量率低就輪不到它。', 'A second-order reaction: the rate is 2k[·OH]², so its share rises with the dose rate and falls away when the dose rate is low.');

const sci = x => x.toExponential(2);
// 快滿 100% 的時候多留幾位：99.9998% 四捨五入成「100%」會把「不是全部」這件事抹掉
const pctText = f => (f >= 0.999 ? `${(f * 100).toPrecision(6)}%` : f >= 1e-4 ? `${(f * 100).toPrecision(3)}%` : `${(f * 100).toExponential(2)}%`);

/**
 * 在某個劑量率下，氫氧自由基各往哪裡去。doseRateGyPerS＝現在的劑量率，doseGy＝到現在累積的劑量（次級產物靠它累積）。
 * 回傳每一條路的 fraction（加起來是 1）、穩態濃度、以及復合要佔到一半需要多高的劑量率。算不出來一律回 null，不用 0 頂替。
 */
export function radicalFate(product, partIds, opts) { check(product); return fateFrom(product, radicalShares(product, partIds), opts); }

function fateFrom(product, v, { doseRateGyPerS, doseGy = 0 } = {}) {
  inRange('doseRateGyPerS', doseRateGyPerS); inRange('gy', doseGy);
  const blank = why => freeze({ doseRateGyPerS, doseGy, productionMolPerLPerS: null, steadyStateMolPerL: null, lifetimeS: null,
    soluteScavengingPerS: null, scavengingPerS: null, halfRecombinationGyPerS: null, channels: [], toSolutes: null, toOthers: null, complete: false, why, sources: [] });
  const y = C(product, 'yields'), lack = YIELD_KEYS.filter(n => !(y?.[n] > 0));
  if (lack.length) return blank(bi(`model.yields 缺 ${lack.join('、')}，自由基的去路算不出來；缺的數字不用 0 頂替。`, `model.yields is missing ${lack.join(', ')}, so the fate of the radicals cannot be computed; the missing figures are not replaced with zero.`));
  if (!v.complete) return blank(joinBi([bi('不知道每一味搶走多少，就算不出自由基的去路。', 'Without each ingredient\u2019s share there is no way to work out where the radicals go.'), v.why], '', ' '));
  const gOH = y.hydroxylRadical * 1e-6, gRed = (y.hydratedElectron + y.hydrogenAtom) * 1e-6, gH2O2 = y.hydrogenPeroxide * 1e-6; // µmol/J → mol/J
  const R = gOH * doseRateGyPerS; // 每公升每秒打出幾莫耳氫氧自由基
  if (R === 0) return blank(bi('劑量率是 0，沒有自由基要分。', 'The dose rate is zero, so there are no radicals to divide.'));

  const other = (id, name, k, conc, note) => ({ kind: 'other', id, name, kOH: k, concMolPerL: conc, perS: k * conc, note, sources: [RAD_SOURCE], where: RAD_WHERE });
  const first = [ // 一級的那幾條：速率都是 k·c·[·OH]，這裡先把 k·c 算出來
    ...v.shares.map(s => ({ kind: 'solute', id: s.id, name: s.name, kOH: s.kOH, concMolPerL: s.concMolPerL, perS: s.kOH * s.concMolPerL, note: s.note, sources: s.sources, where: s.where })),
    other('superoxide', bi('超氧陰離子（·OH + O₂·⁻）', 'Superoxide (·OH + O₂·⁻)'), K_O2, gRed * doseGy, CEIL_O2),
    other('peroxide', bi('過氧化氫（·OH + H₂O₂）', 'Hydrogen peroxide (·OH + H₂O₂)'), K_H2O2, gH2O2 * doseGy, CEIL_H2O2),
    other('hydratedElectron', bi('水合電子（·OH + e⁻aq）', 'Hydrated electron (·OH + e⁻aq)'), K_EAQ, Math.sqrt(gRed * doseRateGyPerS / K_EE), CEIL_EAQ),
  ];
  const s1 = first.reduce((s, c) => s + c.perS, 0);
  // 穩態：打出來的 ＝ 被一級反應抓走的 ＋ 自己復合掉的，R = s1·x + K_REC·x²。
  // 取 2R /(s1 + √…) 這個寫法：s1 很大時 (−s1 + √(s1²+…)) 會把有效位數整個吃掉，直接得到 0。
  const x = 2 * R / (s1 + Math.sqrt(s1 * s1 + 4 * K_REC * R));
  const rec = { kind: 'recombination', id: 'recombination', name: bi('彼此復合（2·OH → H₂O₂）', 'Recombination (2·OH → H₂O₂)'), kOH: K_REC, concMolPerL: x, perS: K_REC * x, note: REC_NOTE, sources: [RAD_SOURCE], where: RAD_WHERE };
  const channels = [...first, rec].map(c => ({ ...c, fraction: c.perS * x / R }));
  const toSolutes = channels.filter(c => c.kind === 'solute').reduce((s, c) => s + c.fraction, 0);
  const out = {
    doseRateGyPerS, doseGy, productionMolPerLPerS: R, steadyStateMolPerL: x, lifetimeS: 1 / (s1 + K_REC * x),
    soluteScavengingPerS: first.filter(c => c.kind === 'solute').reduce((s, c) => s + c.perS, 0), scavengingPerS: s1,
    // 2·OH → H₂O₂ 佔一半時的劑量率：s1·x ＝ K_REC·x² ＝ R/2 兩式一解，得 R = 2·s1²/K_REC。
    // 這是「其他去路維持現在這麼大」時的答案。實際上劑量率一拉高，·OH + e⁻aq 會先一步接手（它的 k 是 3.0e10，
    // ·OH + ·OH 的 2k 只有 1.1e10，自由基主導時前者永遠快 2.96 倍），所以這個數字是 2·OH → H₂O₂ 這一條自己的尺標，
    // 不是「自由基彼此反應開始主導」的門檻。拿來回答「復合差多遠才算得上一回事」剛好。
    halfRecombinationGyPerS: 2 * s1 * s1 / (K_REC * gOH),
    channels, toSolutes, toOthers: 1 - toSolutes, complete: true,
    sources: uniq([RAD_SOURCE, ...product.model.yields.sources, ...channels.flatMap(c => c.sources)]),
  };
  return freeze({ ...out, why: fateWhy(out) });
}

function fateWhy({ doseRateGyPerS, steadyStateMolPerL: x, channels, toSolutes, halfRecombinationGyPerS: half }) {
  const rec = channels.find(c => c.id === 'recombination');
  const others = channels.filter(c => c.kind === 'other').reduce((s, c) => s + c.fraction, 0); // 用加的：1 減兩項在極端情況下會掉成負的
  return joinBi([
    bi(`劑量率 ${sci(doseRateGyPerS)} 戈雷／秒時，氫氧自由基的穩態濃度是 ${sci(x)} 莫耳／公升：溶質搶走 ${pctText(toSolutes)}，彼此復合 ${pctText(rec.fraction)}，水自己的輻解產物 ${pctText(others)}。`,
      `At a dose rate of ${sci(doseRateGyPerS)} Gy/s the steady-state hydroxyl radical concentration is ${sci(x)} mol/L: the solutes take ${pctText(toSolutes)}, recombination with another hydroxyl radical takes ${pctText(rec.fraction)}, and water's own radiolysis products take ${pctText(others)}.`),
    bi(`復合是二級反應：其他去路維持現在這麼大的話，要到 ${sci(half)} 戈雷／秒（這裡的 ${sci(half / doseRateGyPerS)} 倍）它才會佔一半。`,
      `Recombination is second order: with the other channels held as they are now, it would take ${sci(half)} Gy/s, ${sci(half / doseRateGyPerS)} times the rate here, for it to account for half.`),
    bi('除了溶質那幾條，其他三條都用「整趟一個都沒有被消掉」的上限算，所以溶質分到的比例是下限、藥的流失是上限。',
      'Every channel but the solutes is computed with a deliberately generous ceiling — nothing removes them for the whole run — so the solutes\u2019 share is a lower bound and the drug\u2019s loss is an upper bound.'),
  ], '', ' ');
}

// ── 邊跑邊算 ──
const EXTRAPOLATED_COLD = bi('有一段時間藥水結冰或低於 0 °C，算法在那裡不適用；那一段的熱流失是外推，不可信。', 'For part of the run the solution was frozen or below 0 °C, where the method does not apply; the heat loss for that part is an extrapolation and not reliable.');
const SEALED = bi('容器一直密封，沒有漏氣，這一軸不適用。', 'The container stayed sealed, so this axis does not apply.');
const NOT_FROZEN = bi('到目前為止沒有結冰。', 'Not frozen so far.');

export function startRun(product, { parts } = {}) {
  const chosen = pick(product, parts), allowed = 100 - product.limitPct, monthS = C(product, 'daysPerMonth') * DAY;
  const has = axis => chosen.some(q => q.computes.includes(axis));
  const radicals = radicalShares(product, parts);
  const proteinIds = chosen.filter(q => q.solute === product.model.protein).map(q => q.id);
  const mine = radicals.complete ? radicals.shares.find(s => proteinIds.includes(s.id)) : undefined, share = mine?.share ?? 1; // 分不出來就全部算在蛋白質頭上
  const events = [];
  const lowData = product.model.minDataTempC; // 資料最低的溫度點。自己填兩個溫度點時才有這一欄，原廠資料檔沒有：沒有就不判斷冷端，不能因為缺欄位就壞掉
  let last = null, kt = 0, dose = 0, maxRate = 0, froze = false, leaked = false, cold = false, hot = false, below = false, limited = false, prev = null;
  const crossed = { temperature: null, radiation: null, total: null }; // 各自在第幾秒用完允許量（total＝兩種流失加起來）

  const loss = () => ({ heatPct: has('temperature') ? decayPct(kt) : null, radPct: has('radiation') ? radPct(product, dose, share) : null });
  const remaining = l => (l.heatPct === null || l.radPct === null ? null : Math.max(0, 100 - l.heatPct - l.radPct)); // 兩種流失是上限相加，加起來會超過 100：最低算 0
  const overLimit = l => l.heatPct >= allowed || l.radPct >= allowed || (froze && has('freezing')) || (remaining(l) !== null && remaining(l) <= product.limitPct);
  const sourcesOf = (...names) => uniq(names.flatMap(n => product.model[n].sources));

  // 沒有數字的軸：把選到的成分在 csv 的那一格照原文搬出來；多個成分時，前面加上成分名稱
  function fromCells(axis) {
    const cells = chosen.map(q => ({ name: q.name, ...q.cells[axis] })), grade = GRADES.find(g => cells.some(c => c.grade === g));
    const told = cells.filter(c => c.grade === grade || !'空—'.includes(c.grade));
    const why = chosen.length === 1 || '空—'.includes(grade) ? told[0].text : joinBi(told.map(c => bi(`${c.name.zh}：${c.text.zh}`, `${c.name.en}: ${c.text.en}`)), '；', '; ');
    return { used: null, value: null, unit: null, grade, why, sources: uniq(told.map(c => c.source).filter(isText)), gap: product.axes.find(a => a.id === axis).gap }; // gap：這一軸是哪一種空（資料檔 axes[].gap）
  }
  // 自由基彼此復合算不算數，是算出來的、不是假設的：fateLine 把那一趟的穩態濃度與各條去路的佔比寫進來
  function fateLine(fate) {
    const rec = fate.channels.find(c => c.id === 'recombination');
    const notShared = C(product, 'yieldAll') - C(product, 'yields').hydroxylRadical * 1e-6, notSharedPct = (100 * notShared / C(product, 'yieldAll')).toPrecision(3);
    return bi(`自由基彼此復合是算過的，不是假設的：在這一趟最高的劑量率 ${sci(fate.doseRateGyPerS)} 戈雷／秒下，氫氧自由基的穩態濃度只有 ${sci(fate.steadyStateMolPerL)} 莫耳／公升，復合只佔 ${pctText(rec.fraction)}，溶質搶走 ${pctText(fate.toSolutes)}，所以上面的分配沒有被復合改寫。數字仍然是上限，原因在別處：水合電子、氫原子與過氧化氫佔輻解產物的 ${notSharedPct}%，這一份完全沒有參與分配、整份算在有效成分頭上，而且一個自由基就當成改動一個分子、沒有修復。`,
      `Recombination between radicals was computed, not assumed: at ${sci(fate.doseRateGyPerS)} Gy/s, the highest dose rate on this run, the steady-state hydroxyl radical concentration is only ${sci(fate.steadyStateMolPerL)} mol/L, recombination accounts for ${pctText(rec.fraction)} and the solutes take ${pctText(fate.toSolutes)}, so the apportioning above is not rewritten by it. The figure is still an upper bound, for other reasons: hydrated electrons, hydrogen atoms and hydrogen peroxide make up ${notSharedPct}% of the radiolysis products, that part is not apportioned at all but counted in full against the active ingredient, and one radical is taken to alter one molecule, with no repair.`);
  }
  function radiationWhy(fate) {
    const pct = (share * 100).toPrecision(3);
    // 多味溶質時不放 explain.radiation：那句話說的是「沒有扣掉被別人搶走的」，跟下一句「照比例分配」會打架
    const list = !radicals.complete ? [product.model.explain.radiation, radicals.why]
      : radicals.shares.length === 1 ? [product.model.explain.radiation]
        : [radicals.why, bi(`蛋白質分到 ${pct}%。水合電子、氫原子、過氧化氫仍然全部算在蛋白質頭上，所以還是上限。`, `The protein receives ${pct}%. Hydrated electrons, hydrogen atoms and hydrogen peroxide are still all counted against the protein, so this remains an upper bound.`)];
    if (radicals.complete && radicals.shares.length > 1 && mine?.basis === 'residueSum') list.push(bi('蛋白質的反應速率是各胺基酸加總，高估。', "The protein's reaction rate is a sum over its amino acids, which is an overestimate."));
    if (fate?.complete) list.push(fateLine(fate));
    return joinBi(list, '', ' ');
  }
  // 外推警語分冷、熱兩端。出處是空的＝這個溫度點是使用者自己填的，不可以說成廠商／文獻的資料上限（那會把別人的出處掛在他自己填的數字上）
  function heatWhy() {
    const hi = product.model.maxDataTempC, list = [product.model.explain.heat];
    if (cold) list.push(EXTRAPOLATED_COLD);
    if (below) list.push(lowData.sources.length
      ? bi(`有一段時間低於 ${lowData.value} °C，比廠商或文獻資料的最低溫度還低，往下是外推。`, `For part of the run the temperature was below ${lowData.value} °C, lower than the lowest in the manufacturer or published data; below that the result is an extrapolation.`)
      : bi(`有一段時間低於 ${lowData.value} °C，比你自己填的最低溫度點還低，往下是外推。`, `For part of the run the temperature was below ${lowData.value} °C, lower than the lowest temperature point you entered yourself; below that the result is an extrapolation.`));
    if (hot) list.push(hi.sources.length
      ? bi(`有一段時間超過 ${hi.value} °C，廠商或文獻資料只到這裡，再高也是外推。`, `For part of the run the temperature was above ${hi.value} °C, the highest in the manufacturer or published data; beyond it the result is also an extrapolation.`)
      : bi(`有一段時間超過你自己填的最高溫度點 ${hi.value} °C，再高是外推。`, `For part of the run the temperature was above ${hi.value} °C, the highest temperature point you entered yourself; beyond it the result is an extrapolation.`));
    return joinBi(list, '', ' ');
  }
  function axesNow(l, fate) {
    const num = (value, why, sources) => ({ used: value / allowed, value, unit: '%', grade: '算', why, sources });
    const axes = Object.fromEntries(AXIS_IDS.map(a => [a, fromCells(a)]));
    if (l.radPct !== null) axes.radiation = num(l.radPct, radiationWhy(fate), uniq([...sourcesOf('yieldAll', 'proteinMolPerL', 'limit'), ...(radicals.complete && radicals.shares.length > 1 ? radicals.shares.flatMap(s => s.sources) : [])]));
    if (l.heatPct !== null) axes.temperature = num(l.heatPct, heatWhy(), sourcesOf('kRefPerMonth', 'limit'));
    if (has('freezing')) {
      const cell = chosen.find(q => q.computes.includes('freezing')).cells.freezing;
      axes.freezing = { used: froze ? 1 : 0, value: froze ? 1 : 0, unit: null, grade: cell.grade, why: froze ? cell.text : joinBi([NOT_FROZEN, cell.text], '', ' '), sources: [cell.source] };
    }
    if (!leaked) axes.vacuum = { used: 0, value: null, unit: null, grade: '—', why: SEALED, sources: [] };
    return axes;
  }

  return {
    push(state) {
      need(state && typeof state === 'object', 'push 要傳一個物件');
      const { sealed } = state; for (const k of ['t', 'tempC', 'doseRateGyPerS', 'frozen', 'uvWm2', 'g']) inRange(k, state[k]);
      need(typeof sealed === 'boolean', `sealed 要是 true 或 false，收到 ${sealed}`);
      need(last === null || state.t > last.t, `t 要遞增：上一次 ${last?.t}，這次 ${state.t}`);
      // 到這裡輸入都沒問題，才開始改狀態。uvWm2 與 g 目前只檢查：沒有可以算的數字
      const { t, tempC, doseRateGyPerS: rate } = state, k = kAt(product, tempC);
      if (last) { const dt = t - last.t; kt += (last.k + k) / 2 * dt / monthS; dose += (last.rate + rate) / 2 * dt; }
      last = { t, k, rate }; if (rate > maxRate) maxRate = rate;
      cold ||= state.frozen > 0 || tempC < C(product, 'minTempC'); hot ||= tempC > C(product, 'maxDataTempC'); if (lowData) below ||= tempC < lowData.value;
      if (state.frozen > 0 && !froze) { froze = true; events.push({ t, type: 'freeze', text: bi('藥水第一次結冰', 'The solution froze for the first time') }); }
      if (!sealed && !leaked) { leaked = true; events.push({ t, type: 'leak', text: bi('容器第一次漏氣', 'The container leaked for the first time') }); }
      const l = loss(), now = { temperature: l.heatPct, radiation: l.radPct, total: l.heatPct === null || l.radPct === null ? null : l.heatPct + l.radPct };
      for (const a in crossed) if (crossed[a] === null && now[a] !== null && now[a] >= allowed) crossed[a] = prev && prev.v[a] !== null && now[a] > prev.v[a] ? prev.t + (t - prev.t) * (allowed - prev.v[a]) / (now[a] - prev.v[a]) : t; // 跟上一步之間用直線找跨過去的那一刻
      prev = { t, v: now };
      if (!limited && overLimit(l)) { limited = true; events.push({ t, type: 'limit', text: bi('用完允許的流失量', 'The allowed loss was used up') }); }
    },
    /** 只要幾個數字、不要整份快照時用（每一步都可以叫） */
    peek() { const l = loss(); return { remainingPct: remaining(l), temperature: l.heatPct === null ? null : l.heatPct / allowed, radiation: l.radPct === null ? null : l.radPct / allowed }; },
    snapshot() {
      const l = loss(), fate = l.radPct === null ? null : fateFrom(product, radicals, { doseRateGyPerS: maxRate, doseGy: dose }), axes = axesNow(l, fate), vector = AXIS_IDS.map(a => axes[a].used);
      const counted = AXIS_IDS.filter(a => axes[a].used !== null && axes[a].grade !== '—'); // 不適用的軸不能拿來當「在範圍內」的根據
      const worst = counted.reduce((m, a) => (axes[a].used > (m ? axes[m].used : 0) ? a : m), null);
      return {
        t: last?.t ?? null, doseGy: dose, remainingPct: remaining(l), loss: l, axes, vector, radicals, radicalFate: fate, crossings: { ...crossed },
        parts: Object.fromEntries(chosen.map(q => [q.id, Object.fromEntries(AXIS_IDS.map(a => [a, { ...q.cells[a], used: q.computes.includes(a) || (a === 'vacuum' && !leaked) ? axes[a].used : null }]))])),
        verdict: overLimit(l) ? 'out' : counted.length ? 'within' : 'unknown',
        unknownAxes: AXIS_IDS.filter(a => axes[a].used === null), limitingAxis: worst, events: events.map(e => ({ ...e })),
      };
    },
  };
}

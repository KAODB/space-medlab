// 易氧化的酚、兒茶酚、烯二醇（sm-oxidizable）：把氧氣當成「會用完的反應物」，不是當成無限供應。
// 純計算：不 import 畫面、不連網、不讀檔，資料由呼叫端傳進來（data/kin-oxygen.json、類別先驗）；回傳的物件一律凍結。
//
// 為什麼這一類不照一級反應算（prior.json 的 firstOrderNote 已經寫了，這裡只補工程上的做法）：
// 氧化是鏈鎖反應，速率正比於溶氧。一瓶藥裡的氧是有限的——頂空那幾毫升空氣加上溶在藥水裡的那一點點——
// 氧用完，這條路就停了。照一級外推會讓曲線一路掉下去，算到 180 天、900 天時把損失說得比氧氣允許的還多。
// 所以這一支解兩條聯立的方程式：藥的濃度 D 與「瓶裡還剩多少莫耳氧」N，兩者用計量比 ν 綁在一起。
//
// 三件事這一支刻意不做：
//   1. 不驗證使用者填的製劑條件（那是 C3 的事）。ctx.o2 少一格就退回「氧氣無限供應」那條路，並在 why 寫明少了哪一格。
//   2. 不算螯合劑、抗氧化劑的效果——沒有通用的數字可用。它們會把速率壓下來，所以這一支算出來的是損失的上限。
//   3. 不碰甲硫胺酸氧化（那一類要不要另立由 B5 決定）。
//
// 方向性（看的人一定要知道是偏哪一邊）：
//   - 氧氣夠的時候，沒算自催化 → 低估損失；
//   - 氧氣快用完的時候，一級會高估，這一支會把曲線壓平 → 這才是這一支存在的理由；
//   - 假設均勻混合（失重下沒有對流）→ 高估氧氣送到藥水裡的速度 → 高估損失。

import { result, integrate, arrhenius, firstOrder, paramsFromPrior, R_GAS, DAYS_PER_MONTH } from './kinetics.js';

export const KIND = 'oxygenChain';

/** 給 loadKin 對帳用。單位字串要跟 data/kin-oxygen.json 的 params[x].unit 一字不差 */
export const SPEC = {
  kind: KIND,
  params: [
    { name: 'nuO2PerMol', unit: '莫耳氧／莫耳藥', positive: true },
    { name: 'autocatalysis', unit: '倍', positive: true },
  ],
};

const K0 = 273.15;
const P_STD_PA = 101325;   // 標準大氣壓：定義值（國際度量衡大會 1954），不是量出來的，所以不掛出處
const REF_C = 25;          // OXY_CONSTANTS 裡亨利常數、擴散係數、空氣飽和濃度的溫度
const SEC_PER_DAY = 86400;

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = msg => { throw new Error(`oxygen：${msg}`); };
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => String(Number(x.toPrecision(n)));

// ── 物理常數 ──
// 每一個都帶出處文字（過共同段落第 2 條的兩條正則）與「在原文的哪裡讀到的」。
// 查不到可核對的出處的常數就是 null，依賴它的那一條路徑回「空」——現在沒有 null 的。
export const OXY_CONSTANTS = freeze({
  henryCpMolPerLPa: {
    value: 1.3e-8, unit: '莫耳／（公升·帕）', tempC: REF_C,
    note: bi('氧在水裡的亨利溶解度常數 H^cp。原表寫 1.3×10⁻⁵ 莫耳／（立方公尺·帕），換成公升要除以 1000。彙編把這個值列在 Burkholder 等 2019（美國航太總署噴射推進實驗室的動力學評估）名下，另外七筆獨立來源也是同一個值，只有一筆寫 1.2×10⁻⁵。',
      "Henry's solubility constant H^cp for oxygen in water. The table gives 1.3e-5 mol/(m3 Pa); dividing by 1000 converts it to litres. The compilation attributes this value to Burkholder et al. (2019), the NASA Jet Propulsion Laboratory kinetics evaluation; seven further independent entries give the same value and only one gives 1.2e-5."),
    source: "Sander R. Compilation of Henry's law constants (version 5.0.0) for water as solvent. Atmos Chem Phys 2023;23:10901-12440，doi 10.5194/acp-23-10901-2023",
    url: 'https://henrys-law.org/henry/casrn/7782-44-7',
    where: bi('該彙編的線上資料庫，氧（CAS 7782-44-7）那一頁的表格第一列', 'The online database of that compilation, first row of the table on the oxygen page (CAS 7782-44-7)'),
    readLevel: 'fulltext',
  },
  henryTempCoeffK: {
    value: 1500, unit: 'K', tempC: null,
    note: bi('亨利常數的溫度係數 d ln H^cp / d(1/T)，單位是 K。H(T) = H(298.15 K)·exp(B·(1/T − 1/298.15))，B 就是這個值。溫度升高、H 變小，也就是水裡溶得下的氧變少。彙編註明這是 298.15 K 附近的范特荷夫近似，原文另有多參數式。',
      "Temperature coefficient of the Henry constant, d ln H^cp / d(1/T), in kelvin. H(T) = H(298.15 K) * exp(B * (1/T - 1/298.15)) with B as this value. A higher temperature gives a smaller H, i.e. less oxygen dissolves. The compilation notes this is the Van 't Hoff approximation near 298.15 K; the original publication carries a multi-parameter form."),
    source: "Sander R. Compilation of Henry's law constants (version 5.0.0) for water as solvent. Atmos Chem Phys 2023;23:10901-12440，doi 10.5194/acp-23-10901-2023",
    url: 'https://henrys-law.org/henry/casrn/7782-44-7',
    where: bi('同一列的第二欄', 'Second column of the same row'),
    readLevel: 'fulltext',
  },
  airO2Fraction: {
    value: 0.20946, unit: '莫耳分率', tempC: null,
    note: bi('乾燥空氣裡氧的莫耳分率（海平面）。只用來定義「空氣飽和」這個參考狀態——使用者自己那一瓶的頂空氧比例走 ctx.o2.o2Fraction，不用這個值。',
      'Mole fraction of oxygen in dry air at sea level. It only defines the air-saturated reference state; the oxygen fraction of the headspace of the vial being modelled comes from ctx.o2.o2Fraction instead.'),
    source: 'Somerville GA, Proctor RA. BMC Microbiol 2013;13:9，doi 10.1186/1471-2180-13-9（PMID 23324109）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC3551634/',
    where: bi('全文 Background：「most biological experiments rely on an oxygen concentration of 20.946%; specifically, the concentration of oxygen in dry air at sea level」',
      'Full text, Background: "most biological experiments rely on an oxygen concentration of 20.946%; specifically, the concentration of oxygen in dry air at sea level"'),
    readLevel: 'fulltext',
  },
  airSaturatedMolPerLAt25C: {
    value: 2.5743e-4, unit: '莫耳／公升', tempC: REF_C,
    note: bi('25 °C、與空氣平衡的蒸餾水裡的溶氧，拿來對帳用：原文寫 5.77 毫升／公升，照標準狀態莫耳體積 22.414 公升／莫耳換成 5.77/22414 ＝ 2.5743×10⁻⁴ 莫耳／公升（＝8.24 毫克／公升，跟常見的溶氧表對得上，所以原文那個毫升數是標準狀態的體積，不是 25 °C 的體積）。本模組算氧氣分配一律用亨利常數，不用這個值；兩者在 25 °C 差 7%（亨利那一條給 2.76×10⁻⁴），差在水蒸氣分壓與彙編的進位。',
      'Dissolved oxygen in distilled water in equilibrium with air at 25 C, kept as a cross-check. The source states 5.77 mL/L; at the standard-state molar volume of 22.414 L/mol that is 5.77/22414 = 2.5743e-4 mol/L (= 8.24 mg/L, which matches the usual dissolved-oxygen tables, confirming that the millilitres are a standard-state volume rather than a volume at 25 C). This module always partitions oxygen with the Henry constant rather than this value; the two differ by 7% at 25 C (Henry gives 2.76e-4), the gap being the water vapour pressure and rounding in the compilation.'),
    source: 'Somerville GA, Proctor RA. BMC Microbiol 2013;13:9，doi 10.1186/1471-2180-13-9（PMID 23324109）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC3551634/',
    where: bi('全文 Background：「The dissolved oxygen content of distilled water at 25°C is 5.77 ml/L」，原文引 Carpenter JH. Limnol Oceanogr 1966;11:264-277（doi 10.4319/lo.1966.11.2.0264）',
      'Full text, Background: "The dissolved oxygen content of distilled water at 25 C is 5.77 ml/L", which the source attributes to Carpenter JH. Limnol Oceanogr 1966;11:264-277 (doi 10.4319/lo.1966.11.2.0264)'),
    readLevel: 'fulltext',
  },
  diffusionCm2PerS: {
    value: 2.1e-5, unit: '平方公分／秒', tempC: REF_C,
    note: bi('氧在水裡的擴散係數，只用在失重那一項檢查（擴散時間比反應時間）。原文引化學與物理手冊第 69 版，沒有給溫度係數；這裡一律用 25 °C 的值，因為那一項檢查只看幾個數量級。',
      'Diffusion coefficient of oxygen in water, used only for the weightlessness check that compares the diffusion time with the reaction time. The source attributes it to the 69th edition of the CRC Handbook of Chemistry and Physics and gives no temperature coefficient; the 25 C value is used throughout because that check only looks at orders of magnitude.'),
    source: 'Somerville GA, Proctor RA. BMC Microbiol 2013;13:9，doi 10.1186/1471-2180-13-9（PMID 23324109）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC3551634/',
    where: bi('全文 Background：「The diffusion coefficient for oxygen into water is 2.1×10-5 cm2/second at 25°C」',
      'Full text, Background: "The diffusion coefficient for oxygen into water is 2.1x10-5 cm2/second at 25 C"'),
    readLevel: 'fulltext',
  },
});

// ── 小工具（匯出是為了讓測試與文件各自驗得到）──

/** 亨利溶解度常數換溫度：H(T) = H(25 °C)·exp(B·(1/T − 1/298.15))，回 莫耳／（公升·帕） */
export function henryAt(tempC) {
  if (!isNum(tempC)) fail(`henryAt：溫度要是數字，收到 ${tempC}`);
  const { value: h25 } = OXY_CONSTANTS.henryCpMolPerLPa, { value: b } = OXY_CONSTANTS.henryTempCoeffK;
  return h25 * Math.exp(b * (1 / (tempC + K0) - 1 / (REF_C + K0)));
}

/** 跟 1 大氣壓的空氣平衡時，水裡的溶氧（莫耳／公升）。這是類別速率常數假設的那個狀態 */
export function airSaturatedMolPerL(tempC) {
  return henryAt(tempC) * OXY_CONSTANTS.airO2Fraction.value * P_STD_PA;
}

/**
 * 液柱要高到幾公分，氧靠擴散走完一趟才會慢過反應（公分）。
 * 比的是擴散時間 L²/D 與反應時間 1/k：門檻 L* = √(D/k)。液柱比這個矮，當成均勻混合就站得住。
 */
export function mixingThresholdCm(kObsPerDay) {
  if (!isNum(kObsPerDay) || kObsPerDay <= 0) return null;
  const dCm2PerDay = OXY_CONSTANTS.diffusionCm2PerS.value * SEC_PER_DAY;
  return Math.sqrt(dCm2PerDay / kObsPerDay);
}

/** 圓柱容器裝了 fillMl 毫升、內徑 innerDiameterMm 毫米時的液柱高度（公分） */
export function columnHeightCm(fillMl, innerDiameterMm) {
  if (!isNum(fillMl) || fillMl <= 0 || !isNum(innerDiameterMm) || innerDiameterMm <= 0) return null;
  const rCm = innerDiameterMm / 20; // 毫米 → 半徑公分
  return fillMl / (Math.PI * rCm * rCm);
}

// ── 讀 ctx.o2（欄位名跟 C3 約好，不要改名）──
const O2_FIELDS = [
  ['headspaceMl', '頂空體積', 'the headspace volume', v => v > 0],
  ['o2Fraction', '頂空氧比例', 'the headspace oxygen fraction', v => v >= 0 && v <= 1],
  ['pressurePa', '瓶內壓力', 'the pressure inside the vial', v => v > 0],
  ['fillMl', '裝多少藥水', 'how much solution it holds', v => v > 0],
];

function readO2(o2) {
  if (!isObj(o2)) return { ok: false, missing: [bi('沒有給頂空條件（ctx.o2）', 'the headspace conditions (ctx.o2) were not given')] };
  const missing = [];
  for (const [key, zh, en, ok] of O2_FIELDS) {
    if (!isNum(o2[key]) || !ok(o2[key])) missing.push(bi(`${zh}（${key}）沒有給或不是合理的數字`, `${en} (${key}) was not given or is not a sensible number`));
  }
  if (missing.length) return { ok: false, missing };
  // 透氧量沒給就當 0（密封不透氧）。真實容器會慢慢漏氧進來，所以這樣算出來的後段是損失的下限
  const ingress = isNum(o2.ingressMolPerDay) && o2.ingressMolPerDay >= 0 ? o2.ingressMolPerDay : null;
  return {
    ok: true, missing: [],
    headspaceL: o2.headspaceMl / 1000, fillL: o2.fillMl / 1000,
    o2Fraction: o2.o2Fraction, pressurePa: o2.pressurePa,
    ingressMolPerDay: ingress ?? 0, ingressGiven: ingress !== null,
  };
}

// ── 組回傳 ──
// 標準形狀之外多一格 extra：氧的預算、速率常數、混合檢查。驗收要看 extra.maxLossPct，
// 文件（docs/模型-氧化.md）寫了它有哪些欄位。result() 回來的物件已經凍結，這裡只凍最外面一層。
const out = (endpoints, meta, extra) => Object.freeze({ ...result(KIND, endpoints, meta), extra: freeze(extra) });

// 算不出任何東西時的 extra：形狀跟算得出來的時候一樣，呼叫端不用分兩種寫法
const BLANK_EXTRA = Object.freeze({ maxLossPct: null, k2RefLPerMolPerDay: null, mixing: null, o2: null, unlimitedOxygen: null });

const blankEndpoint = (history, why, sources = []) => ({
  t: [...history.tDays], y: history.tDays.map(() => null),
  grade: '空', gapKind: 'notFound', limit: null, limitSource: null, why, sources,
});

const sourceTexts = prior => (Array.isArray(prior?.sources) ? prior.sources.map(s => (typeof s === 'string' ? s : s?.text)).filter(s => typeof s === 'string' && s.trim() !== '') : []);

/**
 * 氧氣鏈鎖模型。
 * params  = { nuO2PerMol, autocatalysis }（都可以是 null）
 * history = kinetics.historyOf() 或 constantHistory() 的回傳值
 * ctx     = { prior, o2, drugMolPerL, grade, limit, limitSource, … }
 *   ctx.o2 = { headspaceMl, o2Fraction, pressurePa, fillMl, ingressMolPerDay }（欄位名跟 C3 約好）
 *   ctx.o2.innerDiameterMm（選填）：有的話才算得出液柱高度，失重那一項檢查會從「只報門檻」變成「報比值」
 * 任何必要的數字是 null 就回 grade:'空' 並在 missing 列出，不 throw、不用預設值頂替。
 */
export function run(params, history, ctx = {}) {
  if (!isObj(params)) fail(`run：params 要是 { nuO2PerMol, autocatalysis }，收到 ${params}`);
  if (!isObj(ctx)) fail('run：ctx 要是物件');
  const prior = isObj(ctx.prior) && isObj(ctx.prior.eaKJ) && isObj(ctx.prior.refRate) ? ctx.prior : null;
  const sources = sourceTexts(prior);
  const limit = ctx.limit ?? null, limitSource = ctx.limitSource ?? null;
  const grade = ctx.grade ?? '理';

  // 連類別先驗都沒有：兩個終點都空著
  if (prior === null) {
    const why = bi('沒有把類別先驗傳進來（ctx.prior），連一級反應的速率常數都沒有，這一趟算不出任何終點。',
      'The class prior was not passed in (ctx.prior), so not even the first-order rate constant is available and no endpoint could be computed on this run.');
    return out({ assay: blankEndpoint(history, why), headspaceO2: blankEndpoint(history, why) },
      { assumptions: [], missing: ['prior'] }, BLANK_EXTRA);
  }

  const base = paramsFromPrior(prior);
  const baseMissing = ['kRefPerMonth', 'refTempC', 'eaKJ'].filter(k => !isNum(base[k]));
  const nu = isNum(params.nuO2PerMol) && params.nuO2PerMol > 0 ? params.nuO2PerMol : null;
  const autoRaw = isNum(params.autocatalysis) && params.autocatalysis >= 0 ? params.autocatalysis : null;
  const a = autoRaw ?? 0;
  const o2 = readO2(ctx.o2);
  const d0 = isNum(ctx.drugMolPerL) && ctx.drugMolPerL > 0 ? ctx.drugMolPerL : null;

  // 速率常數本身就缺：照 firstOrder 的講法回「空」，兩個終點都空著
  if (baseMissing.length) {
    const fo = firstOrder(base, history, { sources, gapKind: 'notFound' });
    const why = fo.endpoints.assay.why;
    return out({ assay: blankEndpoint(history, why, sources), headspaceO2: blankEndpoint(history, why) },
      { assumptions: [], missing: baseMissing }, BLANK_EXTRA);
  }

  // 氧在參考溫度下的二階速率常數：k2 = k_obs / 空氣飽和溶氧。假設那些 k_obs 是在空氣飽和的溶液裡量的
  const kRefPerDay = base.kRefPerMonth / DAYS_PER_MONTH;
  const k2Ref = kRefPerDay / airSaturatedMolPerL(base.refTempC);
  const kObsAt = T => (T === base.refTempC ? kRefPerDay : arrhenius(kRefPerDay, base.eaKJ, base.refTempC, T));
  const k2At = T => kObsAt(T) / airSaturatedMolPerL(T);

  // 失重那一項檢查：液柱要高過這個門檻，擴散才會慢過反應。
  // 門檻用這一趟最熱的那一格算（反應最快、門檻最矮），這樣「液柱矮過門檻」這句話整趟都成立
  const hottestC = Math.max(...history.tempC);
  const kHotPerDay = kObsAt(hottestC);
  const thresholdCm = mixingThresholdCm(kHotPerDay);
  const columnCm = o2.ok ? columnHeightCm(ctx.o2.fillMl, ctx.o2.innerDiameterMm) : null;
  const diffusionSlower = columnCm !== null && thresholdCm !== null ? columnCm > thresholdCm : null;
  const mixing = { thresholdCm, columnCm, diffusionSlower, diffusionDays: columnCm === null ? null : columnCm ** 2 / (OXY_CONSTANTS.diffusionCm2PerS.value * SEC_PER_DAY), reactionDays: 1 / kHotPerDay, atTempC: hottestC };

  const assumptions = [];
  // 逐一看過 prior 裡拿得到速率的成員：兩個（α-硫辛酸、大麻二酚）的 conditions 只寫「水溶液」「水相」，
  // 都沒有寫有沒有除氧或通氧。k2 的換算假設它們是空氣飽和的——真要是除過氧的，k2 其實更大
  assumptions.push(bi(
    `把類別的每月速率當成「空氣飽和的溶液」裡量到的，才換得出每莫耳氧的速率常數 k₂＝${sig(k2Ref, 3)} 公升／（莫耳·天）。拿得到速率的那幾個成員，原文只寫了是水溶液，沒有寫有沒有除氧或通氧；真的是除過氧的話，k₂ 比這裡算的更大，氧氣足的那一段會低估。`,
    `The monthly rate of the class is taken to have been measured in an air-saturated solution, which is what makes the per-mole-of-oxygen rate constant k2 = ${sig(k2Ref, 3)} L/(mol day) derivable. The members that carry a rate are described in their sources only as aqueous solutions, with nothing said about deoxygenation or sparging; had they been deoxygenated, k2 would be larger than this and the oxygen-rich part of the run would be underestimated.`));
  if (autoRaw === null) {
    assumptions.push(bi('沒有自催化係數可用，自催化那一項當成 0。鏈鎖反應一旦起頭會自己接力，所以氧氣還夠的那一段，這裡是低估了損失。',
      'No autocatalysis coefficient is available, so that term is set to zero. A chain reaction propagates itself once started, so while oxygen is still plentiful the loss computed here is on the low side.'));
  }
  assumptions.push(bi('螯合劑與抗氧化劑的效果沒有算進去（沒有通用的數字可用）。兩者都會把速率壓下來，所以這條曲線是損失的上限。',
    'The effect of a chelator or an antioxidant is not included, there being no general figure to use. Both slow the reaction down, so this curve is an upper bound on the loss.'));

  // ── 氧氣無限供應：結果就是一級反應（數字直接沿用 firstOrder 算的那一份，一個位元都不差）──
  if (nu === null || !o2.ok || d0 === null) {
    const lack = [
      ...(nu === null ? [bi('每莫耳藥要用掉幾莫耳氧（nuO2PerMol）查不到', 'how many moles of oxygen are consumed per mole of drug (nuO2PerMol) was not found')] : []),
      ...(d0 === null ? [bi('沒有給藥的莫耳濃度（ctx.drugMolPerL）', 'the molar concentration of the drug (ctx.drugMolPerL) was not given')] : []),
      ...o2.missing,
    ];
    const fo = firstOrder(base, history, { grade, sources, limit, limitSource });
    const y = [...fo.endpoints.assay.y];
    assumptions.push(bi('氧氣當成無限供應，所以這一趟跟一級反應算出來的一樣。',
      'Oxygen is treated as being in unlimited supply, so this run comes out the same as a first-order reaction.'));
    const whyAssay = bi(
      `${lack.map(l => l.zh).join('；')}，所以沒辦法算氧氣什麼時候用完：這裡當成氧氣無限供應，照一級反應算，${sig(history.tDays.at(-1), 4)} 天剩 ${sig(y.at(-1), 4)}%。氧氣一旦用完，真正的曲線會比這一條平，所以這是損失的上限。`,
      `${lack.map(l => l.en).join('; ')}, so there is no way to tell when the oxygen runs out: oxygen is treated as unlimited here and the run is computed as a first-order reaction, leaving ${sig(y.at(-1), 4)}% after ${sig(history.tDays.at(-1), 4)} days. Once the oxygen is exhausted the real curve flattens out below this one, so this is an upper bound on the loss.`);
    const whyHead = bi('沒有頂空氧的起始條件，頂空氧算不出來。填了頂空體積、氧比例、瓶內壓力與裝量之後才有這一條。',
      'Without starting conditions for the headspace there is no headspace oxygen curve. It appears once the headspace volume, the oxygen fraction, the pressure and the fill volume are given.');
    return out({ assay: { t: [...history.tDays], y, grade, limit, limitSource, why: whyAssay, sources }, headspaceO2: blankEndpoint(history, whyHead) },
      { assumptions, missing: nu === null ? ['nuO2PerMol'] : [] },
      { maxLossPct: null, k2RefLPerMolPerDay: k2Ref, mixing, o2: null, unlimitedOxygen: true });
  }

  // ── 氧氣會用完：解 D（藥，莫耳／公升）與 N（瓶裡還剩幾莫耳氧，頂空＋溶在藥水裡）──
  const { headspaceL, fillL, o2Fraction, pressurePa, ingressMolPerDay, ingressGiven } = o2;
  const t0 = history.tempC[0];
  const pO2Start = pressurePa * o2Fraction;
  // 氣液很快平衡：溶氧 O = H(T)·pO2，pO2 由頂空的莫耳數、體積、溫度算（理想氣體）。
  // 總氧 N = n_gas·(1 + κ)，κ＝溶在藥水裡的那一份佔頂空那一份的幾倍
  const kappaAt = T => henryAt(T) * R_GAS * (T + K0) * 1000 * fillL / headspaceL;
  const gasMolOf = (n, T) => n / (1 + kappaAt(T));
  const dissolvedOf = (n, T) => henryAt(T) * R_GAS * (T + K0) * 1000 * gasMolOf(n, T) / headspaceL;
  const nGas0 = pO2Start * (headspaceL / 1000) / (R_GAS * (t0 + K0));
  const n0 = nGas0 + henryAt(t0) * pO2Start * fillL;
  const inertMol = pressurePa * (1 - o2Fraction) * (headspaceL / 1000) / (R_GAS * (t0 + K0));
  const drugMol = d0 * fillL;
  const maxLossPct = Math.min(100, 100 * n0 / (nu * drugMol));

  // dD/dt = −k₂(T)·D·O·(1 + a·(D₀−D)/D₀)；dN/dt = −ν·V液·|dD/dt| ＋ 透進來的氧。
  // D 與 N 都夾在 0 以上再算速率，而且兩條方程式共用同一個 rate，所以氧的莫耳數守恆到浮點精度
  const rhs = ([d, n], T) => {
    const dPos = d > 0 ? d : 0, nPos = n > 0 ? n : 0;
    const o = dissolvedOf(nPos, T);
    const rate = k2At(T) * dPos * o * (1 + a * (d0 - dPos) / d0);
    return [-rate, -nu * fillL * rate + ingressMolPerDay];
  };
  const path = integrate(rhs, [d0, n0], history);
  const y = path.map(([d]) => 100 * d / d0);
  const nSeries = path.map(([, n]) => n);
  const headY = path.map(([, n], i) => {
    // 第 i 點的氣液分配用 tempC[i]：第 0 點是那一刻的溫度，之後每一點是「結束在這一點的那一格」的溫度（見 kinetics.js 檔頭）
    const T = history.tempC[i];
    const g = gasMolOf(n > 0 ? n : 0, T), denom = g + inertMol;
    return denom > 0 ? 100 * g / denom : null;
  });

  if (!ingressGiven) {
    assumptions.push(bi('沒有給容器的透氧量（ingressMolPerDay），當成完全不透氧。真實容器會慢慢漏氧進來，所以氧用完之後那一段是損失的下限。',
      'No oxygen transmission was given for the container (ingressMolPerDay), so it is treated as perfectly impermeable. A real container slowly lets oxygen in, so the part of the run after the oxygen is exhausted is a lower bound on the loss.'));
  }
  // 失重下沒有對流：氧從頂空進到藥水裡要靠擴散。擴散比反應慢的時候要講明白
  if (diffusionSlower === true) {
    assumptions.push(bi('失重下沒有對流，氧從頂空進到藥水要靠擴散；這裡當成均勻混合，是損失的上限。',
      'In weightlessness there is no convection, so oxygen has to diffuse from the headspace into the solution; it is taken to be uniformly mixed here, which is an upper bound on the loss.'));
  } else if (thresholdCm !== null) {
    assumptions.push(columnCm === null
      ? bi(`失重下沒有對流，氧要靠擴散走進藥水。照這一趟最熱的 ${sig(hottestC, 3)} °C 算，液柱要高過 ${sig(thresholdCm, 3)} 公分，擴散才會慢過反應；一般小瓶差得很遠，所以當成均勻混合。沒有給容器內徑（ctx.o2.innerDiameterMm），算不出這一瓶的液柱高度。`,
        `In weightlessness there is no convection and oxygen has to diffuse into the solution. At the hottest ${sig(hottestC, 3)} C of this run, the liquid column would have to stand taller than ${sig(thresholdCm, 3)} cm for diffusion to be slower than the reaction, which a vial is nowhere near, so the solution is taken to be uniformly mixed. The inner diameter of the container (ctx.o2.innerDiameterMm) was not given, so the column height of this vial cannot be worked out.`)
      : bi(`失重下沒有對流，氧要靠擴散走進藥水：液柱 ${sig(columnCm, 3)} 公分，走完一趟約 ${sig(mixing.diffusionDays, 3)} 天，反應的時間尺度是 ${sig(mixing.reactionDays, 3)} 天，擴散快得多，所以當成均勻混合。`,
        `In weightlessness there is no convection and oxygen has to diffuse into the solution: the column is ${sig(columnCm, 3)} cm, which takes about ${sig(mixing.diffusionDays, 3)} days to cross, against a reaction time scale of ${sig(mixing.reactionDays, 3)} days, so diffusion is much the faster and the solution is taken to be uniformly mixed.`));
  }

  const endDay = sig(history.tDays.at(-1), 4), finalPct = sig(y.at(-1), 4);
  const whyAssay = o2Fraction === 0
    ? bi(`頂空填的氧是 0，所以氧化這條路算出來是 0——這只代表「氧化」這一條是 0，水解、光、輻射那幾軸各算各的。${ingressMolPerDay > 0 ? `容器每天透進 ${sig(ingressMolPerDay, 3)} 莫耳氧，那一份有算。` : '容器也當成不透氧。'}`,
      `The headspace was entered with no oxygen, so this oxidation route comes out at zero. That is zero for the oxidation route only; hydrolysis, light and radiation are computed separately. ${ingressMolPerDay > 0 ? `The container lets in ${sig(ingressMolPerDay, 3)} mol of oxygen a day, which is accounted for.` : 'The container is also treated as impermeable.'}`)
    : bi(`瓶裡一開始有 ${sig(n0 * 1e6, 3)} 微莫耳氧（頂空 ${sig(nGas0 * 1e6, 3)} ＋ 溶在藥水裡 ${sig((n0 - nGas0) * 1e6, 3)}），藥有 ${sig(drugMol * 1e6, 3)} 微莫耳；每氧化一莫耳藥用掉 ${sig(nu, 3)} 莫耳氧，所以這一瓶的氧最多只夠氧化掉 ${sig(maxLossPct, 3)}%。照 ${base.refTempC} °C 的類別速率換算的二階速率常數 k₂＝${sig(k2Ref, 3)} 公升／（莫耳·天），解出 ${endDay} 天剩 ${finalPct}%；氧氣用掉多少、曲線就平多少。`,
      `The vial starts with ${sig(n0 * 1e6, 3)} micromoles of oxygen (${sig(nGas0 * 1e6, 3)} in the headspace and ${sig((n0 - nGas0) * 1e6, 3)} dissolved in the solution) against ${sig(drugMol * 1e6, 3)} micromoles of drug; at ${sig(nu, 3)} moles of oxygen per mole of drug oxidised, the oxygen in this vial is only enough to oxidise ${sig(maxLossPct, 3)}% of it. With the second-order rate constant k2 = ${sig(k2Ref, 3)} L/(mol day) derived from the class rate at ${base.refTempC} C, the solution leaves ${finalPct}% after ${endDay} days; the curve flattens as the oxygen is used up.`);
  const whyHead = bi(`頂空氧的莫耳分率：一開始 ${sig(100 * o2Fraction, 3)}%，${endDay} 天後 ${headY.at(-1) === null ? '算不出來（頂空沒有其他氣體可以當分母）' : `${sig(headY.at(-1), 3)}%`}。瓶子當成硬的、體積不變，氮氣那一份不會變，所以分率只隨氧被吃掉而掉。`,
    `Mole fraction of oxygen in the headspace: ${sig(100 * o2Fraction, 3)}% at the start and ${headY.at(-1) === null ? 'not computable (no other gas is left in the headspace to serve as a denominator)' : `${sig(headY.at(-1), 3)}%`} after ${endDay} days. The vial is taken to be rigid and of constant volume and the nitrogen fraction does not change, so the fraction falls only as the oxygen is consumed.`);

  return out({
    assay: { t: [...history.tDays], y, grade, limit, limitSource, why: whyAssay, sources },
    headspaceO2: headY.some(isNum)
      ? { t: [...history.tDays], y: headY, grade, limit: null, limitSource: null, why: whyHead, sources: [] }
      : blankEndpoint(history, whyHead),
  }, { assumptions, missing: [] }, {
    maxLossPct,
    k2RefLPerMolPerDay: k2Ref,
    mixing,
    o2: {
      initialMol: n0, headspaceMolAtStart: nGas0, dissolvedMolAtStart: n0 - nGas0, inertMol,
      finalMol: nSeries.at(-1), molSeries: nSeries,
      ingressTotalMol: ingressMolPerDay * history.tDays.at(-1),
      drugMol, nuO2PerMol: nu, autocatalysis: autoRaw,
      airSaturatedMolPerLAtRef: airSaturatedMolPerL(base.refTempC),
    },
    unlimitedOxygen: false,
  });
}

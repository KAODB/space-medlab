// 包裝模組：容器本身擋掉多少。氧氣與水蒸氣透進來多少、290–450 奈米透過多少光、面密度擋掉多少輻射。
// 純計算：不 import、不碰畫面，資料由呼叫端傳進來（data/pack.json）。沒有數字的地方一律回 null，不用 0 代替。
//
// 為什麼要有這個模組：Du 等 2011 在太空站放了 880 天的真實藥品，固體劑型過了 880 天只剩 27% 合格。
// **但原文沒有說包裝是主因**——地面對照組用的是一模一樣的包裝，包裝解釋不了飛行與地面的差別。
// 作者寫的是輻射與分裝容器「appear to influence」安定性。本模組照原文的口徑，不替它加碼（見 pack.json 的 premiseCorrections）。
//
// 三個數字各自的算法與假設都寫在 data/pack.json 的 method 裡，回傳的 why 會把當次用到的那幾條搬出來。
const GRADES = ['文', '理', '空', '—'];          // 跟 assay.js 同一套：文＝文獻實測、理＝由別的量推算、空＝沒有數字、—＝不適用
const BASES = ['measured', 'limit', 'derived'];
const RATE_CELLS = ['otr', 'wvtr'];
const CELLS = [...RATE_CELLS, 'lightTransmissionPct', 'lightLimitPct', 'arealDensityGPerCm2', 'vacuumMassLossPct'];
const GEOMETRY = ['outerDiameterMm', 'heightMm', 'wallThicknessUm', 'massG', 'surfaceAreaCm2', 'fillMl'];
const PCT_CELLS = ['lightTransmissionPct', 'lightLimitPct', 'vacuumMassLossPct'];
const FAMILIES = ['glass', 'plastic', 'blister', 'foil'];

// 這個模組自己的規則（不是資料）。資料那邊的常數在 pack.json 的 method 裡，連出處一起
const SECONDARY_FLOOR = 1.0;   // g/cm²：比這薄的容器，二次粒子可以抵銷那點衰減，算出來的數字要當成「等於沒有」
const STP_K = 273.15, STP_PA = 101325; // 標準狀況，ASTM D-3985 報 cm³ 用的就是這個
const WATER_G_PER_ML = 1.0;    // 藥水當水算；濃縮液要另外給密度
const O2_TEST_BAR = 1.0;       // ASTM D-3985 用一個大氣壓純氧，所以表上的數字對應 1 bar 氧分壓差
const VACUUM_BAR = 1e-6;       // 氧分壓低於這個就當成真空：算出來的量不是 0，但小到等於沒有
const MAX_DAYS = 36500;
const RANGE = { days: [0, MAX_DAYS], tempC: [-250, 250], humidityPct: [0, 100], pressurePa: [0, 1e8], o2Fraction: [0, 1], doseRateGyPerS: [0, 1e4] };

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`pack：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = x => isText(x?.zh) && isText(x?.en);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const uniq = list => [...new Set(list)];
const joinBi = (list, zh, en) => bi(list.map(x => x.zh).join(zh), list.map(x => x.en).join(en));
const sig = (x, n = 3) => (x === 0 ? '0' : String(Number(x.toPrecision(n))));

/** 水的飽和蒸氣壓（百帕），T 用攝氏。Alduchov & Eskridge 1996 改良的 Magnus 式，出處在 pack.json */
const es = tempC => 6.1094 * Math.exp(17.625 * tempC / (tempC + 243.04));

// ── 資料 ──
const loaded = new WeakSet();
let current = null; // loadPack() 登記的那一份，給不傳 pack 的呼叫用
const resolve = pack => {
  const p = pack ?? current;
  need(p !== null, '還沒有載入資料：先叫 loadPack(data/pack.json)，或是在參數裡傳 pack');
  need(loaded.has(p), 'pack 要是 loadPack() 的回傳值');
  return p;
};

/** 一格數字的規矩。這裡每一條都對應一條鐵律，違反就丟錯，不默默吞掉 */
function checkCell(c, where, ids, { positive = false } = {}) {
  need(isObj(c), `${where}不是物件`);
  need(c.value === null || Number.isFinite(c.value), `${where}的 value 要是數字或 null，收到 ${c.value}`);
  need(GRADES.includes(c.grade), `${where}的等級要是 ${GRADES.join('、')}，收到 ${c.grade}`);
  need(isBi(c.note), `${where}缺中文或英文說明`);
  need(Array.isArray(c.sourceIds) && c.sourceIds.every(isText), `${where}的 sourceIds 要是字串陣列`);
  c.sourceIds.forEach(i => need(ids.has(i), `${where}的出處代號 ${i} 在 sources 裡找不到`));
  need(c.unit === null || isText(c.unit), `${where}的 unit 要是文字或 null`);
  need(c.conditions === null || isBi(c.conditions), `${where}的 conditions 要是中英文或 null`);
  need(c.referenceThicknessUm === null || c.referenceThicknessUm > 0, `${where}的 referenceThicknessUm 要大於 0 或 null`);
  if (c.value !== null) {
    // 鐵律一：每一個數字都要有一手出處
    need(c.sourceIds.length > 0, `${where}有數字 ${c.value} 卻沒有出處：查不到就要寫 null`);
    need('文理'.includes(c.grade), `${where}有數字就不能標成「${c.grade}」`);
    need(BASES.includes(c.basis), `${where}的 basis 要是 ${BASES.join('、')}，收到 ${c.basis}`);
    // 鐵律三：查到的不可說成推算的，推算的不可說成量到的
    need(c.grade === '理' ? c.basis === 'derived' : c.basis !== 'derived', `${where}的等級「${c.grade}」跟 basis「${c.basis}」對不起來`);
    if (c.grade === '理') need(Array.isArray(c.derivedFrom) && c.derivedFrom.length > 0 && c.derivedFrom.every(isText), `${where}是推算的，要寫 derivedFrom：從哪幾個量推來的`);
    else need(c.derivedFrom === null, `${where}的等級標成「${c.grade}」（量到的）卻填了 derivedFrom：推算的不可以說成量到的`);
    // 鐵律二：不可以用 0 代替「沒有數字」——填 0 就要說明為什麼是 0
    if (c.value === 0) need(isBi(c.zeroReason), `${where}填了 0，要在 zeroReason 寫清楚這個 0 是量到的下限還是物理上的零，不能拿 0 當「查不到」`);
    need(!positive || c.value >= 0, `${where}的數字不能是負的，收到 ${c.value}`);
  } else {
    need(c.basis === null && c.derivedFrom === null && c.zeroReason === null, `${where}沒有數字，basis、derivedFrom、zeroReason 都要是 null`);
    need('空—'.includes(c.grade), `${where}沒有數字就不能標成「${c.grade}」`);
    // 鐵律一的另一半：查不到就要講「查不到」，不可以寫成別的樣子蒙混過去
    if (c.grade === '空') need(/查不到/.test(c.note.zh), `${where}是查不到的格子，note 要寫「查不到」，現在寫的是：${c.note.zh.slice(0, 30)}…`);
    else need(!/查不到/.test(c.note.zh), `${where}標的是「不適用」，說明卻寫「查不到」：兩件事不一樣`);
  }
}

export function loadPack(json) {
  need(isObj(json), '資料不是物件');
  need(json.schema === 'pack/1', `schema 要是 pack/1，收到 ${json.schema}`);
  need(isBi(json.what), '缺 what');
  need(Array.isArray(json.premiseCorrections) && json.premiseCorrections.every(isBi), 'premiseCorrections 要是中英文的陣列');
  const p = structuredClone(json);

  need(Array.isArray(p.sources) && p.sources.length > 0, 'sources 是空的');
  const ids = new Set();
  for (const s of p.sources) {
    need(isText(s.id) && !ids.has(s.id), `sources 的代號空白或重複：${s.id}`); ids.add(s.id);
    need(isText(s.citation) && /^https?:\/\//.test(s.url ?? ''), `sources 的 ${s.id} 缺完整引用或網址`);
    need(['literature', 'standard', 'datasheet'].includes(s.kind), `sources 的 ${s.id} 的 kind 不對：${s.kind}`);
    need(isBi(s.note), `sources 的 ${s.id} 缺中文或英文說明`);
    // 文獻與標準要留原文，才驗得出引用有沒有被轉述歪掉
    need(s.kind === 'datasheet' || (isText(s.quote) && isText(s.quoteLocation)), `sources 的 ${s.id} 是${s.kind}，要附原文與位置`);
  }

  const m = p.method;
  need(isObj(m?.radiation) && isObj(m.water) && isObj(m.oxygen) && isObj(m.thickness), 'method 要有 radiation、water、oxygen、thickness 四節');
  for (const [k, v] of Object.entries(m)) {
    need(isText(v.formula), `method.${k} 沒有寫公式`);
    need(Array.isArray(v.caveats) && v.caveats.every(isBi), `method.${k} 的 caveats 要是中英文的陣列`);
  }
  need(isBi(m.radiation.spectrum), 'method.radiation 要寫清楚假設的是哪個能譜');
  checkCell(m.radiation.lambdaGPerCm2, 'method.radiation.lambdaGPerCm2', ids, { positive: true });
  need(m.radiation.lambdaGPerCm2.value > 0, '輻射衰減長度要大於 0');
  for (const k of ['testCondition', 'testTempC']) checkCell(m.water[k], `method.water.${k}`, ids);
  need(m.water.testCondition.value > 0 && m.water.testCondition.value <= 100, '水蒸氣試驗的相對濕度要在 0 到 100 之間');

  need(Array.isArray(p.containers) && p.containers.length > 0, 'containers 是空的');
  const seen = new Set();
  for (const c of p.containers) {
    need(isText(c.id) && !seen.has(c.id), `容器代號空白或重複：${c.id}`); seen.add(c.id);
    need(isBi(c.name) && isBi(c.material), `${c.id} 缺名稱或材質`);
    need(FAMILIES.includes(c.family), `${c.id} 的 family 要是 ${FAMILIES.join('、')}，收到 ${c.family}`);
    need(typeof c.clear === 'boolean', `${c.id} 的 clear 要是 true 或 false`);
    for (const k of CELLS) {
      checkCell(c[k], `${c.id} 的 ${k}`, ids, { positive: true });
      if (PCT_CELLS.includes(k)) need(c[k].value === null || c[k].value <= 100, `${c.id} 的 ${k} 是百分比，不能超過 100，收到 ${c[k].value}`);
    }
    for (const k of RATE_CELLS) need(c[k].value === null || c[k].referenceThicknessUm !== null, `${c.id} 的 ${k} 有數字，就要寫 referenceThicknessUm：量在多厚的膜上`);
    if (c.geometry !== null) {
      need(isObj(c.geometry), `${c.id} 的 geometry 要是物件或 null`);
      for (const k of GEOMETRY) {
        checkCell(c.geometry[k], `${c.id} 的 geometry.${k}`, ids, { positive: true });
        need(c.geometry[k].value === null || c.geometry[k].value > 0, `${c.id} 的 geometry.${k} 要大於 0`);
      }
    }
  }
  loaded.add(freeze(p));
  current = p;
  return p;
}

/** 列出有哪些容器，連每一格現在是什麼等級 */
export function containers(pack) {
  const p = resolve(pack);
  return freeze(p.containers.map(c => ({
    id: c.id, name: c.name, material: c.material, family: c.family, clear: c.clear,
    grades: Object.fromEntries(CELLS.map(k => [k, c[k].grade])),
    known: CELLS.filter(k => c[k].value !== null),
    hasGeometry: c.geometry !== null,
  })));
}

const find = (p, id) => p.containers.find(c => c.id === id) ?? fail(`不認得的容器：${id}。有的是 ${p.containers.map(c => c.id).join('、')}`);

// ── 輸入 ──
// env 的每一格可以是數字，也可以是 { value }（loadEnv 或 sample 的回傳值都是後者）
const num = (x, name) => {
  const v = isObj(x) ? x.value : x;
  if (v === null || v === undefined) return null;
  need(Number.isFinite(v), `env.${name} 要是數字、{ value: 數字 } 或 null，收到 ${JSON.stringify(x)}`);
  const [lo, hi] = RANGE[name] ?? [-Infinity, Infinity];
  need(v >= lo && v <= hi, `env.${name} 要是 ${lo} 到 ${hi} 之間，收到 ${v}`);
  return v;
};

/** 呼叫端給的幾何，蓋過容器自己的預設。每一格都可以只給一部分 */
function geometryOf(container, given) {
  const own = container.geometry, out = {}, from = {};
  for (const k of GEOMETRY) {
    const mine = isObj(given) && given[k] !== undefined && given[k] !== null ? given[k] : null;
    if (mine !== null) {
      need(Number.isFinite(mine) && mine > 0, `geometry.${k} 要是大於 0 的數字，收到 ${mine}`);
      out[k] = mine; from[k] = 'caller';
    } else { out[k] = own?.[k]?.value ?? null; from[k] = out[k] === null ? null : 'data'; }
  }
  return { value: out, from };
}

/** 透過率換到實際壁厚：均勻膜的透過量跟厚度成反比。換算過就不是量到的了，等級降成「理」 */
function atWall(cell, wallUm) {
  if (cell.value === null) return { value: null, grade: cell.grade, scaled: false, factor: null };
  if (!(wallUm > 0) || cell.referenceThicknessUm === null || wallUm === cell.referenceThicknessUm) return { value: cell.value, grade: cell.grade, scaled: false, factor: 1 };
  const factor = cell.referenceThicknessUm / wallUm;
  return { value: cell.value * factor, grade: '理', scaled: true, factor };
}

/** 幾個等級裡最沒有根據的那一個（文 → 理 → 空 → — 由強到弱），全部沒有就是「空」 */
const worstGrade = grades => { const got = grades.filter(g => GRADES.includes(g)); return got.length ? GRADES[Math.max(...got.map(g => GRADES.indexOf(g)))] : '空'; };

/**
 * 容器擋掉多少。
 *   containerId：containers() 列出來的代號
 *   days：放多久（天）
 *   env：環境。看 tempC、humidityPct、pressurePa、o2Fraction、doseRateGyPerS；每一格可以是數字或 { value }，缺的就算不出對應的那一項
 *   product：loadProduct() 的回傳值，只用它的 model.gasConstant 換標準狀況的莫耳體積
 *   geometry（選填）：{ surfaceAreaCm2, fillMl, wallThicknessUm, … }，蓋過容器自己的預設
 *   pack（選填）：loadPack() 的回傳值；不給就用最後一次 loadPack 登記的那一份
 */
export function packEffect(containerId, { days, env, product, geometry, pack } = {}) {
  const p = resolve(pack), c = find(p, containerId);
  need(Number.isFinite(days) && days >= 0 && days <= MAX_DAYS, `days 要是 0 到 ${MAX_DAYS} 之間的數字，收到 ${days}`);
  need(isObj(env), 'env 要是一個物件');
  const R = product?.model?.gasConstant?.value;
  need(Number.isFinite(R) && R > 0, 'product 要是 loadProduct() 的回傳值（這裡要用它的 model.gasConstant 換莫耳體積）');

  const tempC = num(env.tempC, 'tempC'), rhOut = num(env.humidityPct, 'humidityPct');
  const pressurePa = num(env.pressurePa, 'pressurePa'), o2Fraction = num(env.o2Fraction, 'o2Fraction');
  const doseRate = num(env.doseRateGyPerS, 'doseRateGyPerS');
  const geo = geometryOf(c, geometry), { surfaceAreaCm2: areaCm2, fillMl, wallThicknessUm: wallUm } = geo.value;
  const areaM2 = areaCm2 === null ? null : areaCm2 / 1e4;
  const missing = [], note = (zh, en) => missing.push(bi(zh, en));
  const used = new Set(), cite = cell => cell.sourceIds.forEach(i => used.add(i));
  // 缺一格的時候要分清楚是「查不到」還是「不適用」：兩件事不一樣，不可以混成同一句話
  const gap = (cell, zhWhat, enWhat, zhAxis, enAxis) => cell.grade === '—'
    ? note(`${c.name.zh}不適用${zhWhat}，${zhAxis}這一項不算。`, `The ${enWhat} does not apply to the ${c.name.en}, so ${enAxis} is not computed.`)
    : note(`${c.name.zh}的${zhWhat}查不到，${zhAxis}這一項算不出來。`, `No ${enWhat} is known for the ${c.name.en}, so ${enAxis} cannot be computed.`);

  // ── 光：290–450 奈米透過多少（0 到 1）──
  const lightCell = c.lightTransmissionPct;
  const lightTransmitted = lightCell.value === null ? null : lightCell.value / 100;
  if (lightTransmitted === null) gap(lightCell, '透光率', 'light transmission', '光', 'light');
  else cite(lightCell);

  // ── 輻射：面密度擋掉幾成 ──
  const areal = c.arealDensityGPerCm2, lambda = p.method.radiation.lambdaGPerCm2;
  let doseAttenuation = null, doseGy = null, doseAvoidedGy = null, thin = false;
  if (areal.value === null) gap(areal, '面密度', 'areal density', '輻射衰減', 'the radiation attenuation');
  else {
    doseAttenuation = 1 - Math.exp(-areal.value / lambda.value);
    thin = areal.value < SECONDARY_FLOOR;
    cite(areal); cite(lambda);
    if (doseRate !== null) { doseGy = doseRate * days * 86400; doseAvoidedGy = doseGy * doseAttenuation; }
  }

  // ── 水：藥水跑掉幾個百分比 ──
  const wvtr = atWall(c.wvtr, wallUm), water = p.method.water;
  let h2oLossPct = null, h2oLossG = null, driveRatio = null;
  const needWater = [[wvtr.value === null, '容器的水蒸氣透過率', "the container's water vapour transmission rate"],
                     [areaM2 === null, '容器的表面積', "the container's surface area"],
                     [fillMl === null, '裝多少藥水', 'how much solution it holds'],
                     [tempC === null, '環境溫度', 'the ambient temperature'],
                     [rhOut === null, '環境相對濕度', 'the ambient relative humidity']].filter(x => x[0]);
  if (needWater.length) note(`少了${needWater.map(x => x[1]).join('、')}，水的流失算不出來。`, `Without ${needWater.map(x => x[2]).join(', ')}, the water loss cannot be computed.`);
  else {
    // 推動力＝飽和蒸氣壓 ×（裡面 100% − 外面的相對濕度）。試驗那一側是 38 °C、90% 對乾燥
    const driveNow = es(tempC) * (100 - rhOut) / 100, driveTest = es(water.testTempC.value) * water.testCondition.value / 100;
    driveRatio = driveNow / driveTest;
    h2oLossG = wvtr.value * driveRatio * areaM2 * days;
    h2oLossPct = h2oLossG / (fillMl * WATER_G_PER_ML) * 100;
    cite(c.wvtr); cite(water.testCondition); cite(water.testTempC); used.add('alduchov1996');
  }

  // ── 氧：透進去幾莫耳 ──
  const otr = atWall(c.otr, wallUm), molarVolumeCm3 = R * STP_K / STP_PA * 1e6;
  let o2IngressMol = null, o2IngressMolPerBar = null, pO2Bar = null;
  if (otr.value === null || areaM2 === null) {
    note(`少了${[otr.value === null && '容器的氧氣透過率', areaM2 === null && '容器的表面積'].filter(Boolean).join('、')}，氧氣算不出來。`,
      `Without ${[otr.value === null && "the container's oxygen transmission rate", areaM2 === null && "the container's surface area"].filter(Boolean).join(' and ')}, the oxygen ingress cannot be computed.`);
  } else {
    o2IngressMolPerBar = otr.value * O2_TEST_BAR * areaM2 * days / molarVolumeCm3;
    cite(c.otr);
    if (pressurePa !== null && o2Fraction !== null) { pO2Bar = pressurePa * o2Fraction / 1e5; o2IngressMol = o2IngressMolPerBar * pO2Bar; }
    else note('沒有給艙壓或氧氣比例，算不出實際氧分壓：只給「每 1 bar 氧分壓差」的量（o2IngressMolPerBar），要換算請乘上實際分壓。',
      'Without a pressure and an oxygen fraction the actual oxygen partial pressure is unknown: only the amount per 1 bar of oxygen partial pressure difference is given (o2IngressMolPerBar); multiply it by the actual partial pressure.');
  }

  const grade = worstGrade([
    lightTransmitted === null ? null : lightCell.grade,
    doseAttenuation === null ? null : '理',                    // 一定是推的：面密度換衰減
    h2oLossPct === null ? null : worstGrade([wvtr.grade, '理']), // 一定是推的：換推動力
    o2IngressMolPerBar === null ? null : worstGrade([otr.grade, '理']),
  ].filter(g => g !== null));

  return freeze({
    container: { id: c.id, name: c.name, material: c.material, family: c.family, clear: c.clear },
    days, o2IngressMol, h2oLossPct, lightTransmitted, doseAttenuation,
    grade,
    sources: uniq([...used]).map(i => p.sources.find(s => s.id === i).citation),
    sourceIds: uniq([...used]),
    why: why(p, c, { lightTransmitted, doseAttenuation, h2oLossPct, o2IngressMol, o2IngressMolPerBar, pO2Bar, thin, areal, lambda, wvtr, otr, driveRatio, tempC, rhOut, missing, grade }),
    missing: freeze(missing),
    detail: {
      o2IngressMolPerBar,
      o2IngressCm3: o2IngressMol === null ? null : o2IngressMol * molarVolumeCm3,
      o2IngressCm3PerBar: o2IngressMolPerBar === null ? null : o2IngressMolPerBar * molarVolumeCm3,
      pO2Bar, molarVolumeCm3, h2oLossG, driveRatio,
      doseGy, doseAvoidedGy, arealDensityGPerCm2: areal.value, lambdaGPerCm2: lambda.value, secondaryFloorGPerCm2: SECONDARY_FLOOR, belowSecondaryFloor: thin,
      lightTransmissionPct: lightCell.value, lightLimitPct: c.lightLimitPct.value, vacuumMassLossPct: c.vacuumMassLossPct.value,
      rates: { otr: { ...otr, unit: c.otr.unit, referenceThicknessUm: c.otr.referenceThicknessUm }, wvtr: { ...wvtr, unit: c.wvtr.unit, referenceThicknessUm: c.wvtr.referenceThicknessUm } },
      geometry: geo.value, geometryFrom: geo.from, areaM2,
    },
    cells: Object.fromEntries(CELLS.map(k => [k, c[k]])),
  });
}

function why(p, c, x) {
  const list = [];
  if (x.o2IngressMolPerBar !== null) {
    list.push(bi(`氧氣：照廠商量到的 ${sig(c.otr.value)} ${c.otr.unit}（${c.otr.conditions.zh}）乘上面積與天數，再用 R × 273.15 ÷ 101325 換成莫耳。`,
                 `Oxygen: the maker's measured ${sig(c.otr.value)} ${c.otr.unit} (${c.otr.conditions.en}) multiplied by the area and the number of days, converted to moles with R x 273.15 / 101325.`));
    if (x.otr.scaled) list.push(bi(`透過率是量在 ${c.otr.referenceThicknessUm} 微米的膜上，已照壁厚換算（差 ${sig(x.otr.factor)} 倍），所以這一項是推算的，不是量到的。`,
                                   `That rate was measured on ${c.otr.referenceThicknessUm} µm film and has been rescaled to the wall thickness (a factor of ${sig(x.otr.factor)}), so this figure is derived, not measured.`));
    if (c.otr.zeroReason) list.push(c.otr.zeroReason);
    if (x.pO2Bar !== null && x.pO2Bar < VACUUM_BAR) list.push(bi(`環境的氧分壓只有 ${sig(x.pO2Bar)} bar（外面幾乎是真空），透進去的氧氣等於沒有：這是算出來的，不是查不到。`,
                                                                `The ambient oxygen partial pressure is only ${sig(x.pO2Bar)} bar (outside is effectively vacuum), so the oxygen that gets in comes to nothing: that is a computed result, not a missing one.`));
  }
  if (x.h2oLossPct !== null) {
    list.push(bi(`水：廠商量在 38 °C、相對濕度 90% 對乾燥側，換算到 ${sig(x.tempC)} °C、相對濕度 ${sig(x.rhOut)}% 的推動力是原來的 ${sig(x.driveRatio)} 倍。藥水那一側當成 100%。`,
                 `Water: the maker measures at 38 °C with 90% relative humidity against a dry side; at ${sig(x.tempC)} °C and ${sig(x.rhOut)}% relative humidity the driving force is ${sig(x.driveRatio)} times that. The solution side is taken as 100%.`));
    if (c.wvtr.zeroReason) list.push(c.wvtr.zeroReason);
    list.push(p.method.water.caveats[0]);
  }
  if (x.doseAttenuation !== null) {
    list.push(bi(`輻射：面密度 ${sig(x.areal.value)} g/cm²，照 1 − exp(−x ÷ ${sig(x.lambda.value)}) 算出擋掉 ${sig(x.doseAttenuation * 100, 2)}%。衰減長度是從太空站實測的「10 g/cm² 擋掉 32% 吸收劑量」反推的，假設的能譜是${p.method.radiation.spectrum.zh}`,
                 `Radiation: at an areal density of ${sig(x.areal.value)} g/cm², 1 - exp(-x / ${sig(x.lambda.value)}) gives a ${sig(x.doseAttenuation * 100, 2)}% reduction. The attenuation length is back-calculated from the 32% reduction in absorbed dose measured behind 10 g/cm² on the ISS, and the assumed spectrum is ${p.method.radiation.spectrum.en}`));
    if (x.thin) list.push(bi(`這個容器的面密度不到 ${SECONDARY_FLOOR} g/cm²，二次粒子可以抵銷甚至反轉這點衰減：算出來的 ${sig(x.doseAttenuation * 100, 2)}% 要讀成「等於沒有」，容器擋不住太空站裡的高能質子與重離子。`,
                            `This container's areal density is below ${SECONDARY_FLOOR} g/cm², where secondaries can offset or even reverse the small reduction: the computed ${sig(x.doseAttenuation * 100, 2)}% should be read as no effect at all, because the container does not stop the high-energy protons and heavy ions inside the ISS.`));
    list.push(p.method.radiation.caveats[0]);
  }
  if (x.lightTransmitted !== null) {
    const cell = c.lightTransmissionPct;
    list.push(bi(`光：290–450 奈米透過 ${sig(cell.value)}%。${cell.zeroReason ? cell.zeroReason.zh : cell.note.zh}`,
                 `Light: ${sig(cell.value)}% transmitted over 290-450 nm. ${cell.zeroReason ? cell.zeroReason.en : cell.note.en}`));
  }
  if (c.lightLimitPct.value !== null && x.lightTransmitted === null) {
    list.push(bi(`沒有這個容器實際透多少光的數字；有的是法規限值 ${sig(c.lightLimitPct.value)}%（${c.lightLimitPct.conditions.zh}），那是有色容器要達到的上限，不是這一個容器的穿透率。`,
                 `There is no figure for what this container actually transmits; what there is is the regulatory ceiling of ${sig(c.lightLimitPct.value)}% (${c.lightLimitPct.conditions.en}), which is the limit a coloured container must meet, not this container's transmission.`));
  }
  list.push(...x.missing);
  if (!list.length) list.push(bi(`${c.name.zh}這一個容器，四項都沒有查到可以用的數字。`, `For the ${c.name.en} none of the four quantities has a usable number.`));
  if (x.grade === '空') list.push(bi('整體等級是「空」：沒有一項算得出來。', "The overall grade is 'not found': nothing could be computed."));
  return joinBi(list, '', ' ');
}

export const PACK_LIMITS = freeze({
  grades: [...GRADES], bases: [...BASES], cells: [...CELLS], rateCells: [...RATE_CELLS], geometry: [...GEOMETRY], families: [...FAMILIES],
  secondaryFloorGPerCm2: SECONDARY_FLOOR, stpTempK: STP_K, stpPressurePa: STP_PA,
  waterGPerMl: WATER_G_PER_ML, o2TestBar: O2_TEST_BAR, maxDays: MAX_DAYS,
});

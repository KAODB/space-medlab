// 候選配方模型：一份使用者自己填的配方規格 → 推估引擎吃得下的 product 與 parts。純計算：不碰畫面，只 import 同樣是純計算的 assay.js。
// 規格沒填的格子一律用原廠配方（data/insulin.json）的值。改過的 JSON 一律丟回 loadProduct 驗，資料有錯就讓它 throw（訊息已經說是哪一格）。
// 能重算的欄位（六聚體的鋅、水的濃度、各成分的莫耳濃度）照 ../成分往上推估/推估.py 的算式重算；重算不了的（名稱、pH、廠商的安定性數據與出處）留著，寫進 issues 給畫面照實講。
import { loadProduct } from './assay.js';

const EXCIPIENT_MG = { 'm-cresol': 'cresolMgPerMl', glycerol: 'glycerolMgPerMl', zinc: 'zincMgPerMl' }; // 可加減的賦形劑代號 → 資料檔裡那一味的毫克／毫升
export const EXCIPIENT_IDS = Object.freeze(Object.keys(EXCIPIENT_MG));
const CONTAINERS = ['vial', 'pen'], DEFAULT_CONTAINER = 'vial'; // 原廠是小瓶裝（model.assumptions 第一條）
const SPEC_KEYS = ['name', 'unitsPerMl', 'excipients', 'container', 'limitPct', 'stability'];
const STABILITY_KEYS = ['lowC', 'lowLossPct', 'highC', 'highLossPct'];
const AXES = ['radiation', 'temperature', 'freezing']; // 成分自己算得出來的三軸（parts[].computes）
const K0 = 273.15;

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isText = x => typeof x === 'string' && x.trim() !== '';
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fmt = x => (typeof x === 'string' ? `「${x}」` : isObj(x) || Array.isArray(x) ? JSON.stringify(x) : String(x));
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const fail = msg => { throw new Error(`cands：${msg}`); };
// 成分名稱括號裡寫死的濃度（「間甲酚（防腐劑，23.1 毫莫耳／公升）」）：引擎用的是重算過的 concMolPerL，字就不能再寫原廠那一個
const sig3 = x => String(Number(x.toPrecision(3))); // 跟資料檔一樣留三位有效位
const renumber = (name, molPerL) => bi(name.zh.replace(/[\d.]+ (毫?)莫耳／公升/, (_, milli) => `${sig3(milli ? molPerL * 1000 : molPerL)} ${milli}莫耳／公升`), name.en.replace(/[\d.]+ (m?)mol\/L/, (_, milli) => `${sig3(milli ? molPerL * 1000 : molPerL)} ${milli}mol/L`)); // 照原文的單位換算，前面的「約／about」留著

// ── 原廠配方的規格 ──
export function stockSpec(raw) {
  const m = raw?.model;
  const ok = isObj(raw) && isObj(m) && isText(raw.name?.zh) && isNum(raw.limitPct) && isNum(m.unitsPerMl?.value) && isNum(m.mgPerUnit?.value) && EXCIPIENT_IDS.every(id => isNum(m[EXCIPIENT_MG[id]]?.value));
  if (!ok) fail('資料不是 data/insulin.json 那種格式：缺 name、limitPct、model.unitsPerMl、model.mgPerUnit 或賦形劑的毫克數');
  return freeze({ name: raw.name.zh, unitsPerMl: m.unitsPerMl.value, excipients: Object.fromEntries(EXCIPIENT_IDS.map(id => [id, m[EXCIPIENT_MG[id]].value])), container: DEFAULT_CONTAINER, limitPct: raw.limitPct, stability: null });
}

// 補完預設值。excipients 與 stability 照固定順序重建（excipients 少掉某個 key＝這個配方裡沒有它）；認不得的 key 留在後面，由 validateSpec 擋下來
function normalize(stock, spec) {
  const s = isObj(spec) ? spec : {}, pick = (k) => (s[k] === undefined ? stock[k] : s[k]);
  const sort = (o, keys) => Object.fromEntries([...keys, ...Object.keys(o).filter(k => !keys.includes(k))].filter(k => Object.hasOwn(o, k)).map(k => [k, o[k]]));
  const ex = pick('excipients'), st = pick('stability');
  return {
    name: pick('name'), unitsPerMl: pick('unitsPerMl'),
    excipients: isObj(ex) ? sort(ex, EXCIPIENT_IDS) : ex,
    container: pick('container'), limitPct: pick('limitPct'),
    stability: st === null || st === undefined ? null : isObj(st) ? sort(st, STABILITY_KEYS) : st,
  };
}

// ── 檢查使用者填的規格 ──
export function validateSpec(raw, spec) {
  const stock = stockSpec(raw), out = [], add = (zh, en) => { out.push(bi(zh, en)); };
  if (spec !== undefined && spec !== null && !isObj(spec)) { add(`配方要是一個物件，收到 ${fmt(spec)}`, `The spec must be an object, received ${fmt(spec)}`); return freeze(out); }
  for (const k of Object.keys(isObj(spec) ? spec : {})) if (!SPEC_KEYS.includes(k)) add(`配方沒有「${k}」這一格`, `The spec has no field called "${k}"`);
  const s = normalize(stock, spec);
  if (!isText(s.name)) add(`名稱不能空白，收到 ${fmt(s.name)}`, `The name cannot be blank, received ${fmt(s.name)}`);
  if (!isNum(s.unitsPerMl) || s.unitsPerMl <= 0) add(`有效成分濃度（單位／毫升）要大於 0，收到 ${fmt(s.unitsPerMl)}`, `The active ingredient concentration (units/mL) must be greater than 0, received ${fmt(s.unitsPerMl)}`);
  if (!isObj(s.excipients)) add(`賦形劑要是一個物件（代號 → 毫克／毫升），收到 ${fmt(s.excipients)}`, `Excipients must be an object (id to mg/mL), received ${fmt(s.excipients)}`);
  else for (const [id, mg] of Object.entries(s.excipients)) {
    if (!EXCIPIENT_IDS.includes(id)) add(`不認得的賦形劑代號「${id}」，只能是 ${EXCIPIENT_IDS.join('、')}`, `Unknown excipient id "${id}"; it must be one of ${EXCIPIENT_IDS.join(', ')}`);
    else if (!isNum(mg) || mg <= 0) add(`${id} 的濃度（毫克／毫升）要大於 0，收到 ${fmt(mg)}；這個配方裡不要它就把這一格整個拿掉`, `The concentration of ${id} (mg/mL) must be greater than 0, received ${fmt(mg)}; leave the field out entirely for a formula without it`);
  }
  if (!CONTAINERS.includes(s.container)) add(`容器只能是 ${CONTAINERS.join(' 或 ')}，收到 ${fmt(s.container)}`, `The container must be ${CONTAINERS.join(' or ')}, received ${fmt(s.container)}`);
  if (!isNum(s.limitPct) || s.limitPct <= 0 || s.limitPct >= 100) add(`規格下限要在 0 和 100 之間（不含兩端），收到 ${fmt(s.limitPct)}`, `The specification limit must be between 0 and 100 (exclusive), received ${fmt(s.limitPct)}`);
  if (s.stability !== null) stabilityErrors(s.stability, add);
  // 水是 1 毫升扣掉溶進去的東西，溶太多水會變成負的（算式見 rebuild）
  if (!out.length) {
    const solids = s.unitsPerMl * raw.model.mgPerUnit.value + Object.values(s.excipients).reduce((a, b) => a + b, 0);
    if (solids >= 1000) add(`每毫升溶進去 ${solids.toPrecision(4)} 毫克，比 1 毫升藥水還重，水的濃度會變成 0 或負的`, `${solids.toPrecision(4)} mg of solids per mL weighs as much as the millilitre of solution itself, which would leave zero or negative water`);
  }
  return freeze(out);
}

function stabilityErrors(st, add) {
  if (!isObj(st)) return add(`安定性數據要是一個物件（兩個溫度各放一個月掉多少），收到 ${fmt(st)}`, `Stability data must be an object (the loss after one month at each of two temperatures), received ${fmt(st)}`);
  for (const k of Object.keys(st)) if (!STABILITY_KEYS.includes(k)) add(`安定性數據沒有「${k}」這一格`, `The stability data has no field called "${k}"`);
  const miss = STABILITY_KEYS.filter(k => !isNum(st[k]));
  if (miss.length) return add(`安定性數據的 ${miss.join('、')} 要是數字`, `The stability data's ${miss.join(', ')} must be numbers`);
  if (st.lowC <= -K0 || st.highC <= -K0) add(`溫度要高於 −273.15 °C（絕對零度），收到 ${st.lowC} °C 與 ${st.highC} °C`, `Temperatures must be above −273.15 °C (absolute zero), received ${st.lowC} °C and ${st.highC} °C`);
  if (st.lowC >= st.highC) add(`低溫那一格（${st.lowC} °C）要比高溫那一格（${st.highC} °C）低`, `The low temperature (${st.lowC} °C) must be below the high temperature (${st.highC} °C)`);
  for (const k of ['lowLossPct', 'highLossPct']) if (st[k] <= 0 || st[k] >= 100) add(`${k}（放一個月掉幾 %）要在 0 和 100 之間（不含兩端），收到 ${st[k]}`, `${k} (percent lost in one month) must be between 0 and 100 (exclusive), received ${st[k]}`);
  if ([st.lowLossPct, st.highLossPct].every(v => v > 0 && v < 100) && st.highLossPct <= st.lowLossPct) add(`高溫（${st.highC} °C）掉的要比低溫（${st.lowC} °C）多，收到 ${st.highLossPct}% 與 ${st.lowLossPct}%：這樣算出來的活化能是零或負的，物理上說不通`, `The high temperature (${st.highC} °C) must lose more than the low temperature (${st.lowC} °C), received ${st.highLossPct}% and ${st.lowLossPct}%: that gives a zero or negative activation energy, which makes no physical sense`);
}

// ── 組一個候選 ──
export function buildCandidate(raw, spec) {
  const stock = stockSpec(raw), bad = validateSpec(raw, spec);
  if (bad.length) { const err = new Error(`cands：${bad.map(m => m.zh).join('；')}`); err.issues = bad; throw err; }
  const s = normalize(stock, spec);
  const sameFormula = s.unitsPerMl === stock.unitsPerMl && EXCIPIENT_IDS.every(id => s.excipients[id] === stock.excipients[id]);
  const isStock = sameFormula && s.stability === null && s.limitPct === stock.limitPct;
  const dataSource = s.stability ? 'user' : sameFormula ? 'maker' : 'none'; // 溫度那一軸的安定性數據從哪來
  const issues = [];
  if (dataSource === 'none') issues.push(bi('缺安定性數據：溫度與結冰這兩軸算不出來，剩餘含量會留空（輻射照樣算得出來）。', 'No stability data: the temperature and freezing axes cannot be computed and the remaining content is left blank (radiation is still computed).'));
  const product = isStock ? loadProduct(raw) : loadProduct(rebuild(raw, stock, s, sameFormula, dataSource, issues));
  // 沒有安定性數據就不能拿整瓶藥水（solution）去算熱與結冰，改選個別成分：水、有填的賦形劑、胰島素的胺基酸鏈
  const parts = dataSource === 'none' ? ['water', ...EXCIPIENT_IDS.filter(id => Object.hasOwn(s.excipients, id)), 'chains'] : ['solution'];
  for (const id of parts) if (!product.parts.some(q => q.id === id)) fail(`資料檔裡沒有「${id}」這個成分`);
  const can = Object.fromEntries(AXES.map(a => [a, parts.some(id => product.parts.find(q => q.id === id).computes.includes(a))]));
  const m = product.model, value = k => (dataSource === 'none' ? null : m[k].value); // 算不出溫度就沒有「實際用到的」安定性數字
  const model = { kRefPerMonth: value('kRefPerMonth'), refTempC: value('refTempC'), activationEnergy: value('activationEnergy'), maxDataTempC: value('maxDataTempC') };
  return freeze({ spec: s, isStock, parts, product, dataSource, can, model, issues });
}

// 照使用者填的配方改一份 JSON。只動算得出來的欄位；動過的地方對不起來就寫進 issues
function rebuild(raw, stock, s, sameFormula, dataSource, issues) {
  const j = structuredClone(raw), m = j.model, note = (zh, en) => { issues.push(bi(zh, en)); };
  // 值改過的那一欄，出處就不是原廠標示了：清空 sources、note 改寫成這個數字是怎麼來的（畫面照 sources 列出處）
  const mine = (key, zh, en) => { if (m[key]) { m[key].sources = []; m[key].note = bi(zh, en); } };
  j.id = `custom-${specKey(s)}`;
  if (s.name !== stock.name) j.name = bi(s.name, s.name); // 報告抬頭掛候選自己的名字，不掛原廠的（使用者只填一個名字，中英文就都是它）；沒改過名就留原廠那一句，下面照實講它沒跟著配方換
  if (s.limitPct !== stock.limitPct) {
    j.limitPct = s.limitPct; m.limit.value = s.limitPct; // loadProduct 會檢查這兩個相等
    // 下限換成使用者填的，藥典與那兩篇論文講的是原廠標示的下限、不是這個數字：assay 的 sourcesOf 會把 limit.sources 當成溫度與輻射那兩軸的出處，留著就等於替使用者的數字掛別人的名字
    m.limit.sources = []; m.limit.note = bi(`使用者自己填的下限 ${s.limitPct}%`, `A specification limit of ${s.limitPct}% entered by hand`);
    note(`規格下限改成 ${s.limitPct}%：limitPct 與 model.limit 都跟著改了，出處已經清空（藥典與原廠標示講的是 ${stock.limitPct}%，不是這個下限的來源）。`, `The specification limit was changed to ${s.limitPct}%: both limitPct and model.limit were updated and the citations were cleared (the pharmacopoeia and the manufacturer's label state ${stock.limitPct}%, and are not the source of this limit).`);
  }
  if (s.unitsPerMl !== stock.unitsPerMl) {
    const r = s.unitsPerMl / stock.unitsPerMl;
    m.unitsPerMl.value = s.unitsPerMl; m.proteinMolPerL.value *= r;
    mine('unitsPerMl', `使用者自己填的：每毫升 ${s.unitsPerMl} 單位`, `Entered by hand: ${s.unitsPerMl} units/mL`);
    mine('proteinMolPerL', `照使用者填的單位數按比例換算（原廠 ${stock.unitsPerMl} 單位／毫升 ÷ 這個配方 ${s.unitsPerMl}）`, `Scaled from the manufacturer's value by the strength entered by hand (${stock.unitsPerMl} → ${s.unitsPerMl} units/mL)`);
    for (const q of j.parts) if (q.solute === m.protein && q.concMolPerL !== null) q.concMolPerL *= r; // 胰島素那幾層（胺基酸、鏈、摺疊）同比例縮放
    note(`有效成分濃度改成每毫升 ${s.unitsPerMl} 單位（原廠 ${stock.unitsPerMl} 單位）：model.proteinMolPerL 與胰島素那幾層的莫耳濃度跟著換算${s.name === stock.name ? '，但名稱沒有改過，抬頭沿用原廠那一句，裡面寫的單位數也沒跟著換' : ''}。`, `The active ingredient concentration was changed to ${s.unitsPerMl} units/mL (the manufacturer's is ${stock.unitsPerMl}): model.proteinMolPerL and the molar concentrations of the insulin layers were scaled with it${s.name === stock.name ? ", but the name was left unchanged, so the heading carries the manufacturer's sentence and the strength written in it did not change with the formula" : ''}.`);
  }
  for (const id of EXCIPIENT_IDS) {
    const mg = s.excipients[id], key = EXCIPIENT_MG[id];
    if (mg === undefined) { j.parts = j.parts.filter(q => q.id !== id); m[key].value = 0; mine(key, '這個配方裡沒有這一味', 'Not present in this formulation'); } // 這個配方裡沒有它：整層拿掉
    else if (mg !== stock.excipients[id]) { const q = j.parts.find(x => x.id === id); q.concMolPerL = q.concMolPerL * mg / stock.excipients[id]; q.name = renumber(q.name, q.concMolPerL); m[key].value = mg; mine(key, `使用者自己填的：每毫升 ${mg} 毫克`, `Entered by hand: ${mg} mg/mL`); } // 用原廠的比例換算，不另外查分子量
  }
  // 重算（算式跟 ../成分往上推估/推估.py 一樣）：每個六聚體幾個鋅；水的濃度＝1 毫升扣掉溶進去的胰島素、間甲酚、甘油（鋅太少，那邊也沒扣）
  const zinc = j.parts.find(q => q.id === 'zinc')?.concMolPerL ?? 0, aw = m.atomicMass.value, water = j.parts.find(q => q.id === 'water');
  m.zincPerHexamer.value = 6 * zinc / m.proteinMolPerL.value;
  if (m.zincPerHexamer.value !== raw.model.zincPerHexamer.value) mine('zincPerHexamer', '照這個配方的鋅與胰島素濃度算出來的，不是原廠標示的那個數字', "Computed from this formulation's zinc and insulin concentrations, not the manufacturer's stated value");
  const hex = j.parts.find(q => q.id === 'hexamer'); // 六聚體名稱裡的鋅數也是寫死的一個數字，zincPerHexamer 重算過就得跟著改
  if (hex && m.zincPerHexamer.value !== raw.model.zincPerHexamer.value) hex.name = bi(hex.name.zh.replace(/[\d.]+(?= 個鋅)/, sig3(m.zincPerHexamer.value)), hex.name.en.replace(/[\d.]+(?= zinc)/, sig3(m.zincPerHexamer.value)));
  if (water) { const was = water.concMolPerL; water.concMolPerL = (1000 - s.unitsPerMl * m.mgPerUnit.value - (s.excipients['m-cresol'] ?? 0) - (s.excipients.glycerol ?? 0)) / (2 * aw.H + aw.O); if (water.concMolPerL !== was) water.name = renumber(water.name, water.concMolPerL); }
  if (s.stability) {
    const { lowC, lowLossPct, highC, highLossPct } = s.stability, R = m.gasConstant.value;
    const rate = p => -Math.log(1 - p / 100), kLow = rate(lowLossPct), kHigh = rate(highLossPct); // 每月流失速率常數：一級反應
    m.kRefPerMonth.value = kLow; m.refTempC.value = lowC; m.maxDataTempC.value = highC;
    // 這四個數字不再是廠商的，出處就不能再掛廠商：畫面會照 sources 列出處
    const own = bi(`使用者自己填的：${lowC} °C 每月掉 ${lowLossPct}%、${highC} °C 每月掉 ${highLossPct}%`, `Entered by hand: ${lowLossPct}% lost per month at ${lowC} °C and ${highLossPct}% at ${highC} °C`);
    for (const k of ['kRefPerMonth', 'refTempC', 'activationEnergy', 'maxDataTempC']) { m[k].sources = []; m[k].note = own; }
    // 冷端也要有一條「數據到這裡為止」的界線：minTempC（0 °C）講的是結冰，不是外推界線，所以另外開一欄，形狀照 maxDataTempC
    m.minDataTempC = { ...m.maxDataTempC, value: lowC, sources: [], note: bi(`使用者自己填的最低溫度點，比 ${lowC} °C 更低就是外推`, `The lowest temperature entered by hand; below ${lowC} °C the result is an extrapolation`) };
    m.explain.heat = { zh: `流失照一級反應算，速度跟溫度的關係照阿瑞尼士公式，兩個溫度點是使用者自己填的：${lowC} °C 每月掉 ${lowLossPct}%、${highC} °C 每月掉 ${highLossPct}%。`,
      en: `Loss is treated as a first-order reaction and its rate follows the Arrhenius equation, from two points entered by hand: ${lowLossPct}% lost per month at ${lowC} °C and ${highLossPct}% at ${highC} °C.` };
    // 廠商量到的點不是這個配方的：清掉內容但留著欄位原本的形狀（value 是陣列、unit 照舊），免得讀的人以為這一欄換了個型別
    m.heatData = { ...m.heatData, value: [], sources: [], note: bi('廠商量到的那幾個點不是這個配方的，已經拿掉', "The manufacturer's measured points are not this formula's and were removed") };
    if (m.k37PerMonth) m.k37PerMonth = { ...m.k37PerMonth, sources: [], note: own };
    m.activationEnergy.value = R * Math.log(kHigh / kLow) / (1 / (lowC + K0) - 1 / (highC + K0)); // 兩點的阿瑞尼士式
    note(`安定性用自己填的兩個溫度算出來（${lowC} °C 每月掉 ${lowLossPct}%、${highC} °C 每月掉 ${highLossPct}%）：model 的 kRefPerMonth、refTempC、activationEnergy、maxDataTempC 都換成這兩點算的，這四格的出處已經清空、說明改寫成使用者自己填的；model.heatData 清空、model.k37PerMonth 與 model.explain.heat 也跟著改了，廠商的出處不會再掛在這幾個數字上。`, `Stability was derived from the two temperatures entered by hand (${lowLossPct}% lost per month at ${lowC} °C, ${highLossPct}% at ${highC} °C): model.kRefPerMonth, refTempC, activationEnergy and maxDataTempC were all replaced with values derived from those two points, those four fields' citations were cleared and their notes rewritten as entered by hand; model.heatData was emptied and model.k37PerMonth and model.explain.heat were rewritten too, so the manufacturer's citations no longer hang on any of these numbers.`);
    note(`低於 ${lowC} °C 與高於 ${highC} °C 都是外推，沒有數據撐著：冷藏這種比 ${lowC} °C 更低的溫度，流失是一路往下外推出來的。兩端的界線寫在 model.minDataTempC 與 model.maxDataTempC。`, `Anything below ${lowC} °C or above ${highC} °C is an extrapolation with no data behind it: at refrigeration temperatures, and anywhere else below ${lowC} °C, the loss is extrapolated all the way down. Both bounds are recorded in model.minDataTempC and model.maxDataTempC.`);
  }
  // 沒有安定性數據：資料面上就不要再留下算得出溫度的路，不然畫面只要選「整瓶藥水」，這個配方就會拿原廠的 k 算出原廠的答案
  // （model 的 kRefPerMonth 那幾格清不掉：loadProduct 規定它們是大於 0 的數字，清成 null 或拿掉整份資料會被擋下來，所以改用 computes 擋）
  if (dataSource === 'none') {
    for (const q of j.parts) q.computes = q.computes.filter(a => a !== 'temperature' && a !== 'freezing');
    note('沒有安定性數據：parts 的 computes 已經把溫度與結冰拿掉，選「整瓶藥水」也算不出熱流失與結冰。但 model 的 kRefPerMonth、refTempC、activationEnergy、maxDataTempC 跟它們的出處還是原廠那一組（資料檢查規定這幾格必須是大於 0 的數字，清不成空的），凡是不看 computes、直接拿 model 算溫度的地方，算出來的仍然是原廠配方的答案。', "No stability data: temperature and freezing were removed from the parts' computes, so even the whole solution yields no heat loss and no freezing. But model.kRefPerMonth, refTempC, activationEnergy and maxDataTempC, and their citations, are still the manufacturer's (the data check requires these fields to be numbers above zero, so they cannot be emptied); anything that computes a temperature straight from the model without consulting computes still returns the manufacturer's formula's answer.");
  }
  if (!sameFormula) {
    note(`配方跟原廠不一樣：成分名稱括號裡的濃度已經跟著重算，但每一格的說明文字、model.phRange（${raw.model.phRange?.value}）、model.explain.radiation 都沿用原廠配方的數字與說法，重算不了；引擎算的時候用的是改過的濃度。`, `The formula differs from the manufacturer's: the concentrations inside the parts' names were recomputed with it, but the text in each of their cells, model.phRange (${raw.model.phRange?.value}) and model.explain.radiation still carry the manufacturer's numbers and wording, which cannot be recomputed; the engine itself computes with the concentrations as changed.`);
    if (s.excipients.zinc === undefined) note('這個配方裡沒有鋅：model.zincPerHexamer 重算成 0，但六聚體與摺疊那幾層的名稱與文字還在講鋅拉起來的六聚體。', 'This formula has no zinc: model.zincPerHexamer was recomputed to 0, but the names and text of the hexamer and fold layers still describe a zinc-held hexamer.');
  }
  return j;
}

// 快取的鍵：同一份配方一定得到同一個字串（賦形劑的順序不算數；名稱不算數，名稱不影響計算）
export function specKey(spec) {
  const s = isObj(spec) ? spec : {};
  const ex = isObj(s.excipients) ? Object.keys(s.excipients).sort().map(id => `${id}=${s.excipients[id]}`).join(',') : String(s.excipients);
  const st = isObj(s.stability) ? STABILITY_KEYS.map(k => s.stability[k]).join('/') : '—';
  return [`u=${s.unitsPerMl}`, ex, String(s.container), `limit=${s.limitPct}`, st].join('|');
}

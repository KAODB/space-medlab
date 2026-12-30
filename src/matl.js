// 醫材材料引擎：一個器材的材料，在輻射與真空這兩條軸上理應撐到哪裡。
// 問的是跟藥水同一套問題（放多久會壞、哪一條軸先出事），對象換成器材的材料。
// 純計算：不 import、不碰畫面、不產 HTML，資料由呼叫端傳進來（data/matl.json）。
//
// 兩條軸的證據強度差很多，本檔不把它們混在一起講：
//   輻射：主來源是 Nordion 的伽瑪相容性手冊（原始資料為 AAMI TIR 17），給的是「這一類高分子」的耐受劑量，
//         不是任何一個牌號的實測值。每一格用 basis 欄標 'class'；basis 是 'grade' 的才准掛牌號（product 欄）。
//   真空出氣：每一格都是某一個牌號的單次 ASTM E595 測試，basis 一律 'grade'，牌號與 GSFC 資料編號都在格子裡。
// 查不到就回 null 並在 note 寫「查不到」，不用 0 代替，也不估一個好看的數字。
//
// 介面跟 koh.js／assay.js 有一點不同：那兩支每個函式都要把載好的資料當第一個參數傳進去，
// 這一支照約定的簽名（radiationFate(id, {...})、vacuumFate(id)、materials()）做，所以載好的資料記在模組裡。
// 一個模組同時只有一份資料；loadMatl() 驗證不過就 throw，而且驗證完才換掉，壞資料不會污染已經載好的那份。
const GRADES = ['文', '理', '空']; // 跟 assay.js 同一套：文＝有文獻實測、理＝由別的量推算、空＝沒有數字
const BASES = ['grade', 'class', 'derived']; // grade＝某個牌號的實測、class＝整類材料公布的值、derived＝從別的量推的
const BEHAVIOURS = ['crosslink', 'scission'];
const COMP_KINDS = ['repeatUnit', 'alloyMassPct', 'unknown'];
// composition 的 notFound 可以列的兩件事：'composition'＝整個組成寫不出來；
// 'plus'＝本體寫得出來，但本體以外確定有的東西（塑化劑、填料、硫化劑）沒有公開比例。
// 分兩種是因為「PVC 是 C2H3Cl、但塑化劑佔多少不知道」跟「TPU 根本沒有單一重複單元」不是同一回事。
const COMP_NOT_FOUND = ['composition', 'plus'];
const NUMBER_KEYS = { radiation: ['limitKGy'], vacuum: ['tmlPct', 'cvcmPct', 'wvrPct'], temperature: ['minC', 'maxC'] };
const BLOCKS = ['composition', 'radiation', 'vacuum', 'temperature'];
const LIMIT_KEYS = ['nasaTmlPct', 'nasaCvcmPct', 'sterilizeKGy', 'issDoseMilligrayPerDay', 'issDoseRangeMilligrayPerDay', 'negligibleFraction'];
const NOT_FOUND = '查不到'; // notFound 不是空的，note 裡就一定要有這三個字：擋「把 null 改成 0、note 照留」
const DATA_REF = /^(GSFC|GFC|SRI)\d{4,6}$/; // GSFC 測試編號的寫法，廠商自己測的那幾格沒有編號（null）
const DAYS_PER_YEAR = 365.25;
const KGY_TO_GY = 1000;

// 合格線與參考劑量。資料檔的 limits 要跟這裡一模一樣，對不上就 throw：
// 兩邊都寫一份是為了「模組常數」與「有出處的資料」都在，而不是讓它們各自漂走。
export const MATL_LIMITS = Object.freeze({
  nasaTmlPct: 1.0,                              // ASTM E595／NASA：總質量損失上限
  nasaCvcmPct: 0.10,                            // ASTM E595／NASA：可凝結揮發物上限
  sterilizeKGy: 25,                             // 醫材常用的輻射滅菌劑量
  issDoseMilligrayPerDay: 0.287,                // ISS 艙內每日劑量（11 趟任務中位數）
  issDoseRangeMilligrayPerDay: Object.freeze([0.204, 0.362]),
  negligibleFraction: 0.01,                     // 劑量不到耐受劑量的這個比例就回 negligible（本檔自己訂的，不是查到的）
});

const bi = (zh, en) => ({ zh, en });
const joinBi = (list, zh = '', en = ' ') => bi(list.map(x => x.zh).join(zh), list.map(x => x.en).join(en));
const fail = msg => { throw new Error(`matl：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = x => isText(x?.zh) && isText(x?.en);
const isNum = x => Number.isFinite(x);
const isNumOrNull = x => x === null || Number.isFinite(x);
const isSources = x => Array.isArray(x) && x.every(isText);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };

const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
const sup = n => String(n).split('').map(c => SUP[c] ?? c).join('');
/** 讀得懂的數字。跨好幾個數量級，所以大的小的都寫成 10 的次方，中間的留小數 */
function fmt(x, digits = 3) {
  if (!Number.isFinite(x)) return '—';
  if (x === 0) return '0';
  const a = Math.abs(x);
  if (a >= 1e5 || a < 1e-3) { const e = Math.floor(Math.log10(a)); return `${+(x / 10 ** e).toPrecision(2)}×10${sup(e)}`; }
  return String(+x.toPrecision(digits));
}
/** 出氣的百分比照資料來源的寫法印兩位小數：0.00 要看得出是「量到 0」，15.49 不可以被四捨五入成 15.5 */
const pct = x => (x === null ? null : x.toFixed(2));

// ── 資料 ──
let lib = null; // loadMatl() 載好的那一份（凍結過）
const check = () => need(lib !== null, '還沒載資料：先呼叫 loadMatl(json)');

function checkBlock(m, key, b) {
  const where = `${m.id} 的 ${key} `;
  need(b && typeof b === 'object', `${where}整塊不見了`);
  need(GRADES.includes(b.grade), `${where}沒有等級或等級不對（只能是 ${GRADES.join('、')}）`);
  need(b.basis === null || BASES.includes(b.basis), `${where}的 basis 不對（只能是 null 或 ${BASES.join('、')}）`);
  need(Array.isArray(b.notFound), `${where}少了 notFound`);
  need(isSources(b.sources), `${where}的 sources 要是一串非空字串`);
  need(typeof b.note === 'string', `${where}少了 note`);
  // 「查不到」跟 null 要是同一件事。少了這一條，把 null 改成 0、note 照留，就沒有人擋得住
  need(b.notFound.length === 0 || b.note.includes(NOT_FOUND), `${where}有查不到的欄位，note 卻沒有寫「${NOT_FOUND}」`);
  need(!b.note.includes(NOT_FOUND) || b.notFound.length > 0, `${where}的 note 寫了「${NOT_FOUND}」，notFound 卻是空的`);
  // 只要有一個數字，就一定要有出處；全部沒有數字才可以沒有出處
  const keys = NUMBER_KEYS[key] ?? [];
  const some = keys.some(k => b[k] !== null);
  need(!some || b.sources.length > 0, `${where}有數字卻沒有出處`);
  need(!some || '文理'.includes(b.grade), `${where}有數字，等級卻是「${b.grade}」`);
  need(some || keys.length === 0 || '理空'.includes(b.grade), `${where}沒有任何數字，等級卻是「${b.grade}」`);
  for (const k of keys) {
    need(isNumOrNull(b[k]), `${where}的 ${k} 要是數字或 null，收到 ${JSON.stringify(b[k])}`);
    need((b[k] === null) === b.notFound.includes(k), `${where}的 ${k} 是 ${JSON.stringify(b[k])}，跟 notFound 對不起來（null 與 notFound 必須同進同出）`);
  }
  need(b.notFound.every(k => keys.includes(k) || (key === 'composition' && COMP_NOT_FOUND.includes(k))), `${where}的 notFound 列到不存在的欄位`);
  // basis 與牌號：說是某個牌號的實測，就要寫出是哪個牌號；說是整類材料的值，就不准掛牌號
  if ('product' in b) {
    need(b.product === null || isText(b.product), `${where}的 product 要是文字或 null`);
    need(b.basis !== 'grade' || isText(b.product), `${where}的 basis 是 grade 卻沒有寫牌號`);
    need(b.basis !== 'class' || b.product === null, `${where}的 basis 是 class（整類材料的值）卻掛了牌號「${b.product}」`);
    need(keys.length === 0 || some === (b.basis !== null), `${where}的 basis 跟有沒有數字對不起來`);
  }
}

export function loadMatl(json) {
  need(json && typeof json === 'object', '資料不是物件');
  need(json.schema === 'matl/1', `schema 要是 matl/1，收到 ${json.schema}`);
  const d = structuredClone(json);
  need(isBi(d.what), '缺 what');
  need(isText(d.source?.citation) && isText(d.source?.outgassing) && isText(d.source?.criterion) && isBi(d.source?.note), 'source 缺引用、出氣來源、判準或說明');
  need(isBi(d.criteria?.radiation) && isBi(d.criteria?.vacuum), 'criteria 缺輻射或真空的判準');
  for (const k of LIMIT_KEYS) {
    const v = d.limits?.[k];
    need(v && (isNum(v.value) || (Array.isArray(v.value) && v.value.every(isNum))), `limits.${k} 沒有數值`);
    need(isSources(v.sources) && typeof v.note === 'string', `limits.${k} 的 sources 或 note 不對`);
    need(v.sources.length > 0 || isText(v.note), `limits.${k} 沒有出處，也沒有說明為什麼沒有`);
    const mine = MATL_LIMITS[k], same = Array.isArray(mine) ? mine.join() === v.value.join() : mine === v.value;
    need(same, `limits.${k} 跟 MATL_LIMITS 對不上：資料檔 ${JSON.stringify(v.value)}、模組 ${JSON.stringify(mine)}`);
  }
  need(Array.isArray(d.materials) && d.materials.length > 0, 'materials 是空的');
  const seen = new Set();
  for (const m of d.materials) {
    need(isText(m.id) && !seen.has(m.id), `材料代號空白或重複：${m.id}`); seen.add(m.id);
    need(isBi(m.name) && isBi(m.family) && isBi(m.use), `${m.id} 缺名稱、類別或用途`);
    for (const k of BLOCKS) checkBlock(m, k, m[k]);

    const c = m.composition;
    need(COMP_KINDS.includes(c.kind), `${m.id} 的 composition.kind 不對`);
    need((c.kind === 'unknown') === c.notFound.includes('composition'), `${m.id} 的 composition.kind 跟 notFound 對不起來`);
    need((c.kind === 'unknown') === (c.grade === '空'), `${m.id} 的 composition 等級跟 kind 對不起來`);
    need(c.kind === 'unknown' || c.sources.length > 0, `${m.id} 的 composition 有組成卻沒有出處`);
    need(Array.isArray(c.plus) && c.plus.every(p => isBi(p?.what) && isNumOrNull(p.massPct)), `${m.id} 的 composition.plus 不對`);
    need(c.plus.some(p => p.massPct === null) === c.notFound.includes('plus'), `${m.id} 的 composition.plus 有沒有查到比例，跟 notFound 對不起來`);
    if (c.kind === 'repeatUnit') {
      need(isText(c.formula) && c.atoms && typeof c.atoms === 'object' && c.massPct === null, `${m.id} 的重複單元缺化學式或原子個數`);
      need(Object.values(c.atoms).every(n => Number.isInteger(n) && n > 0), `${m.id} 的原子個數要是正整數`);
    } else if (c.kind === 'alloyMassPct') {
      need(c.formula === null && c.atoms === null && c.massPct && typeof c.massPct === 'object', `${m.id} 的合金成分欄不對`);
      for (const [el, v] of Object.entries(c.massPct)) {
        const ok = v === 'balance' || (Array.isArray(v) && v.length === 2 && (v[0] === null || isNum(v[0])) && isNum(v[1]) && v[1] > 0 && (v[0] === null || v[0] <= v[1]));
        need(ok, `${m.id} 的 ${el} 成分要是 'balance' 或 [下限或 null, 上限]，收到 ${JSON.stringify(v)}`);
      }
    } else {
      need(c.formula === null && c.atoms === null && c.massPct === null, `${m.id} 的 composition 是 unknown，欄位卻不是空的`);
    }

    const r = m.radiation;
    need(r.limitKGy === null || r.limitKGy > 0, `${m.id} 的耐受劑量要大於 0 或是 null，不可以是 ${r.limitKGy}`);
    need(typeof r.atLeast === 'boolean', `${m.id} 的 atLeast 要是 true 或 false`);
    need(r.behaviour === null || BEHAVIOURS.includes(r.behaviour), `${m.id} 的 behaviour 不對`);
    need(r.rangeKGy === null || (Array.isArray(r.rangeKGy) && r.rangeKGy.length === 2 && r.rangeKGy.every(x => isNum(x) && x > 0) && r.rangeKGy[0] <= r.rangeKGy[1]), `${m.id} 的 rangeKGy 不對`);
    need(r.rangeKGy === null || r.limitKGy === r.rangeKGy[0], `${m.id} 給了劑量範圍，limitKGy 就要取範圍的下緣（偏保守）`);

    const v = m.vacuum;
    for (const k of NUMBER_KEYS.vacuum) need(v[k] === null || (v[k] >= 0 && v[k] <= 100), `${m.id} 的 ${k} 要在 0 到 100 之間`);
    need(v.dataRef === null || DATA_REF.test(v.dataRef), `${m.id} 的 dataRef 寫法不對：${v.dataRef}`);
    need(v.year === null || (Number.isInteger(v.year) && v.year >= 1960 && v.year <= 2100), `${m.id} 的 year 不對`);
    need(v.manufacturerCode === null || isText(v.manufacturerCode), `${m.id} 的 manufacturerCode 要是文字或 null`);

    const t = m.temperature;
    for (const k of NUMBER_KEYS.temperature) need(t[k] === null || (t[k] >= -273.15 && t[k] <= 2000), `${m.id} 的 ${k} 要在 -273.15 到 2000 °C 之間`);
    need(t.minC === null || t.maxC === null || t.minC < t.maxC, `${m.id} 的使用溫度下限不小於上限`);
    need((t.minC === null && t.maxC === null) === (t.criterion === null), `${m.id} 有使用溫度就要寫判準，沒有就不要寫`);
    need(t.criterion === null || isBi(t.criterion), `${m.id} 的使用溫度判準缺中文或英文`);
  }
  lib = freeze(d);
  return lib;
}

// ── 查詢 ──
const find = id => (isText(id) ? lib.materials.find(m => m.id === id) : null) ?? fail(`不認得的材料：${id}`);
const pick = id => { check(); return find(id); };

/** 有哪些材料。給呼叫端列選單用：每一條附上四塊的等級，看得出哪一格有數字 */
export function materials() {
  check();
  return freeze(lib.materials.map(m => ({
    id: m.id, name: m.name, family: m.family, use: m.use,
    grades: { composition: m.composition.grade, radiation: m.radiation.grade, vacuum: m.vacuum.grade, temperature: m.temperature.grade },
    hasRadiationLimit: m.radiation.limitKGy !== null,
    hasOutgassing: m.vacuum.tmlPct !== null,
  })));
}

/** 整塊原始資料。呼叫端要自己顯示 note、出處、牌號時用 */
export function material(id) { return pick(id); }

/** 在 ISS 艙內待幾天會吃到多少戈雷。median 用 11 趟任務的中位數，low/high 用那 11 趟的最低與最高 */
export function issDoseGy(days) {
  check();
  need(isNum(days) && days >= 0 && days <= 4e5, `days 要是 0 到 400000 之間的數字，收到 ${days}`);
  const [lo, hi] = MATL_LIMITS.issDoseRangeMilligrayPerDay;
  return freeze({ median: MATL_LIMITS.issDoseMilligrayPerDay * days / 1000, low: lo * days / 1000, high: hi * days / 1000 });
}

/** 反過來：某個劑量相當於在 ISS 艙內待幾天。min 是用最高的每日劑量算的（最快吃到），max 是用最低的算的 */
export function issDaysForDose(doseGy) {
  check();
  need(isNum(doseGy) && doseGy >= 0 && doseGy <= 1e9, `doseGy 要是 0 到 1e9 之間的數字，收到 ${doseGy}`);
  const [lo, hi] = MATL_LIMITS.issDoseRangeMilligrayPerDay;
  return freeze({ median: doseGy * 1000 / MATL_LIMITS.issDoseMilligrayPerDay, min: doseGy * 1000 / hi, max: doseGy * 1000 / lo });
}

const years = d => d / DAYS_PER_YEAR;

function basisWhy(b) {
  if (b.basis === 'grade') return bi(`這個數字是牌號「${b.product}」的實測值。`, `This figure was measured on the grade “${b.product}”.`);
  if (b.basis === 'class') return bi(
    '這個數字是整類材料公布的耐受劑量，不是任何一個牌號的實測值：同一張表上同一種高分子的不同行就能差 10 到 100 倍，所以它的不確定度是數量級等級，不是幾成。',
    'This is a published tolerance for the material class, not a measurement of any one grade: on the same table, different rows for the same polymer differ by factors of 10 to 100, so its uncertainty is a matter of orders of magnitude, not percent.');
  return bi('這個數字是從別的量推出來的。', 'This figure was derived from other quantities.');
}

const VERDICT_WHY = {
  negligible: bi('連耐受劑量的 1% 都不到：在這個劑量下，輻射不是這個材料會先出事的地方。', 'Under 1% of the tolerance dose: at this dose, radiation is not where this material fails first.'),
  within: bi('還在耐受劑量以內。', 'Still within the tolerance dose.'),
  over: bi('已經超過耐受劑量。', 'The tolerance dose has been exceeded.'),
};

/**
 * 一個材料吃了 doseGy 戈雷，相對於它公布的耐受劑量在哪裡。
 * fractionOfLimit＝劑量 ÷ 耐受劑量；verdict＝negligible／within／over，查不到耐受劑量就是 unknown、fractionOfLimit 回 null。
 * why 裡一定會把劑量換算成「在 ISS 艙內待幾年」，還有跟滅菌劑量比，免得算出來的比例看起來像一回事。
 */
export function radiationFate(id, { doseGy } = {}) {
  const m = pick(id), r = m.radiation;
  need(isNum(doseGy) && doseGy >= 0 && doseGy <= 1e9, `doseGy 要是 0 到 1e9 之間的數字，收到 ${doseGy}`);
  const out = { fractionOfLimit: null, verdict: 'unknown', grade: r.grade, why: null, sources: r.sources, limitKGy: r.limitKGy, doseGy, basis: r.basis, atLeast: r.atLeast, behaviour: r.behaviour, product: r.product, note: r.note };
  if (r.limitKGy === null) {
    out.why = bi(`${m.name.zh}：查不到公布的耐受劑量，所以不給比例，也不填一個「很大的數字」當作沒事。為什麼查不到，寫在 note。`,
      `${m.name.en}: no published tolerance dose was found, so no fraction is given and no large number is substituted for one. The note says why.`);
    return freeze(out);
  }
  const limitGy = r.limitKGy * KGY_TO_GY, frac = doseGy / limitGy;
  out.fractionOfLimit = frac;
  out.verdict = frac >= 1 ? 'over' : frac < MATL_LIMITS.negligibleFraction ? 'negligible' : 'within';
  const toLimit = issDaysForDose(limitGy), toSter = issDaysForDose(MATL_LIMITS.sterilizeKGy * KGY_TO_GY), here = issDaysForDose(doseGy);
  const rangeZh = r.rangeKGy ? `（原文給的是 ${fmt(r.rangeKGy[0])}–${fmt(r.rangeKGy[1])} kGy，這裡取下緣）` : '';
  const rangeEn = r.rangeKGy ? ` (the source gives ${fmt(r.rangeKGy[0])}–${fmt(r.rangeKGy[1])} kGy; the lower end is used)` : '';
  const atLeastZh = r.atLeast ? `（原文寫的是「大於 ${fmt(r.limitKGy)} kGy」，真正的上限更高，所以這裡算出來的比例是高估）` : '';
  const atLeastEn = r.atLeast ? ` (the source states “> ${fmt(r.limitKGy)} kGy”, so the true limit is higher and this fraction is an overestimate)` : '';
  const list = [bi(
    `${m.name.zh}：公布的耐受劑量 ${fmt(r.limitKGy)} kGy${atLeastZh}${rangeZh}。這次的劑量 ${fmt(doseGy)} 戈雷是它的 ${fmt(frac * 100)}%。`,
    `${m.name.en}: published tolerance dose ${fmt(r.limitKGy)} kGy${atLeastEn}${rangeEn}. The dose of ${fmt(doseGy)} Gy is ${fmt(frac * 100)}% of it.`), VERDICT_WHY[out.verdict]];
  list.push(bi(
    `換算成在 ISS 艙內待多久（照 11 趟任務的每日劑量中位數 ${MATL_LIMITS.issDoseMilligrayPerDay} mGy/天）：這個劑量約 ${fmt(years(here.median))} 年，耐受劑量 ${fmt(r.limitKGy)} kGy 約 ${fmt(years(toLimit.median))} 年，常用的滅菌劑量 ${MATL_LIMITS.sterilizeKGy} kGy 約 ${fmt(years(toSter.median))} 年。`,
    `Converted into time inside the ISS (at the median in-cabin dose rate of ${MATL_LIMITS.issDoseMilligrayPerDay} mGy/day across 11 missions): this dose is about ${fmt(years(here.median))} years, the tolerance dose of ${fmt(r.limitKGy)} kGy about ${fmt(years(toLimit.median))} years, and the usual sterilization dose of ${MATL_LIMITS.sterilizeKGy} kGy about ${fmt(years(toSter.median))} years.`));
  if (r.limitKGy < MATL_LIMITS.sterilizeKGy) list.push(bi(
    `注意順序：這個材料的耐受劑量 ${fmt(r.limitKGy)} kGy 比地面常用的滅菌劑量 ${MATL_LIMITS.sterilizeKGy} kGy 還低。輻射對它是個問題，但那是在地面滅菌那一關，不是在太空。`,
    `Note the order: this material's tolerance dose of ${fmt(r.limitKGy)} kGy is below the usual ground sterilization dose of ${MATL_LIMITS.sterilizeKGy} kGy. Radiation is a problem for it — at the sterilization step on the ground, not in space.`));
  list.push(basisWhy(r), lib.criteria.radiation);
  out.why = joinBi(list);
  return freeze(out);
}

/**
 * 一個材料的真空出氣，過不過 NASA 的兩條線（TML ≤ 1.0%、CVCM ≤ 0.10%）。
 * 查不到就 tml／cvcm 回 null、passesNasa 回 null——不是 false，也不是 0。
 */
export function vacuumFate(id) {
  const m = pick(id), v = m.vacuum;
  const out = { tml: v.tmlPct, cvcm: v.cvcmPct, wvr: v.wvrPct, passesNasa: null, grade: v.grade, why: null, sources: v.sources, product: v.product, dataRef: v.dataRef, year: v.year, note: v.note };
  if (v.tmlPct === null || v.cvcmPct === null) {
    out.why = bi(`${m.name.zh}：查不到這個材料的 ASTM E595 實測，所以 passesNasa 回 null，不是 false——沒有量過不等於不合格。為什麼查不到，寫在 note。`,
      `${m.name.en}: no ASTM E595 measurement was found for this material, so passesNasa is null rather than false — not having been measured is not the same as failing. The note says why.`);
    return freeze(out);
  }
  const tmlOk = v.tmlPct <= MATL_LIMITS.nasaTmlPct, cvcmOk = v.cvcmPct <= MATL_LIMITS.nasaCvcmPct;
  out.passesNasa = tmlOk && cvcmOk;
  const times = (x, lim) => `${fmt(x / lim)} 倍`;
  const list = [bi(
    `${m.name.zh}（測的是牌號「${v.product}」${v.dataRef ? `，${v.dataRef}` : ''}${v.year ? `，${v.year} 年` : ''}）：TML ${pct(v.tmlPct)}%、CVCM ${pct(v.cvcmPct)}%${v.wvrPct === null ? '、WVR 查不到' : `、WVR ${pct(v.wvrPct)}%`}。`,
    `${m.name.en} (measured on the grade “${v.product}”${v.dataRef ? `, ${v.dataRef}` : ''}${v.year ? `, ${v.year}` : ''}): TML ${pct(v.tmlPct)}%, CVCM ${pct(v.cvcmPct)}%${v.wvrPct === null ? ', WVR not found' : `, WVR ${pct(v.wvrPct)}%`}.`)];
  list.push(out.passesNasa
    ? bi(`兩條線都過（TML ≤ ${pct(MATL_LIMITS.nasaTmlPct)}%、CVCM ≤ ${pct(MATL_LIMITS.nasaCvcmPct)}%）。`, `Both criteria are met (TML ≤ ${pct(MATL_LIMITS.nasaTmlPct)}%, CVCM ≤ ${pct(MATL_LIMITS.nasaCvcmPct)}%).`)
    : bi(`過不了：${[!tmlOk && `TML 是合格線的 ${times(v.tmlPct, MATL_LIMITS.nasaTmlPct)}`, !cvcmOk && `CVCM 是合格線的 ${times(v.cvcmPct, MATL_LIMITS.nasaCvcmPct)}`].filter(Boolean).join('、')}。`,
        `It does not pass: ${[!tmlOk && `TML is ${fmt(v.tmlPct / MATL_LIMITS.nasaTmlPct)}× the limit`, !cvcmOk && `CVCM is ${fmt(v.cvcmPct / MATL_LIMITS.nasaCvcmPct)}× the limit`].filter(Boolean).join(', ')}.`));
  if (!tmlOk && cvcmOk) list.push(bi(
    'TML 與 CVCM 要分開看：跑掉的量超標，但幾乎沒有東西會凝結回來。對光學面與感測器來說，會結霧的 CVCM 才是直接的麻煩。',
    'TML and CVCM have to be read separately: more mass leaves than the limit allows, but almost none of it condenses back. For optics and sensors, it is the condensable CVCM that is the direct problem.'));
  list.push(basisWhy(v), lib.criteria.vacuum);
  out.why = joinBi(list);
  return freeze(out);
}

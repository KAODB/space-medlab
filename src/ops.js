// 太空實驗室的操作面，給「合格太空實驗室清單」的三項用：一個實驗放不放得進某種格位（第 10 項：單格 MLE／雙格 MLE／1U 的倍數，重量、功率）、
// 冷凍櫃還剩幾公升（第 3 項）、太空人操作一年要幾小時與多少錢（第 9 項）。純計算，不碰畫面。
// 數字先用現有的：EXPRESS 架每格的重量上限、MELFI 杜瓦瓶的容積在 data/iss.json（ops.json 寫成 { "iss": "設施/槽位/欄位" }，載入時換成那一格）；
// 太空人時間的價錢與每家公司每年的時數上限在 data/budget.json（交給 budget.js 的 costLines 算）。這兩個檔沒有的才寫在 data/ops.json，
// 規矩照 budget.json：每個數字有出處；查不到的是 null，附 gapKind 與 why（unmeasured 要附證明沒公開的出處，沒把握就 notFound），不湊。
// 每個結果都帶 formula 與 sourceIds；出處可能在三個檔的任何一個，用 sourceOf() 查。
import { modules } from './iss.js';
import { costLines } from './budget.js';

const KINDS = ['official', 'measured', 'reported', 'derived'];
const GAPS = ['unmeasured', 'notFound'];
const ITEM = ['format', 'units', 'massKg', 'powerW'];
const OP = ['timesPerYear', 'minutesEach'];
const LB = 0.45359237;                                                  // 1 磅幾公斤

const fail = msg => { throw new Error(`ops：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = b => isText(b?.zh) && isText(b?.en) && !/[\u3400-\u9fff]/.test(b.en);   // 英文說明不能夾中文
const isDate = x => isText(x) && /^\d{4}(-\d{2}(-\d{2}(T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})?)?)?)?$/.test(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isCell = o => isObj(o) && 'value' in o && 'unit' in o;
const bi = (zh, en) => ({ zh, en });
const cents = x => Math.round(x * 100) / 100;
const money = x => x.toLocaleString('en-US');
const uniq = a => [...new Set(a)];
const extra = (o, keys) => Object.keys(o).filter(k => !keys.includes(k));
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const loaded = new WeakMap();                                           // loadOps() 的回傳值 → 它引用的 { iss, budget }
const ctx = lib => loaded.get(lib) ?? fail('第一個參數要是 loadOps() 的回傳值');

// 一格數字的規矩（跟 budget.js 同一套），路徑只拿來寫錯誤訊息
function checkCell(c, path, ids) {
  need(isText(c.unit) && Array.isArray(c.sourceIds) && c.sourceIds.every(i => ids.has(i)), `${path} 缺 unit，或 sourceIds 對不到出處`);
  need(isBi(c.note), `${path} 缺中文或英文說明（英文不能夾中文）`);
  if (c.value === null) {
    need(GAPS.includes(c.gapKind) && isBi(c.why), `${path} 是 null，gapKind 要是 ${GAPS.join(' 或 ')}，也要有中英文 why`);
    need(c.gapKind !== 'unmeasured' || c.sourceIds.length > 0, `${path} 標 unmeasured，要附證明沒公開的出處`);
    need(!('kind' in c), `${path} 是 null，不該有 kind`);
  } else {
    need(KINDS.includes(c.kind), `${path} 的 kind 不對：${c.kind}`);
    need(c.sourceIds.length > 0, `${path} 沒有出處`);
    need(!('gapKind' in c) && !('why' in c), `${path} 有數字，不該有 gapKind 或 why`);
    need(c.kind !== 'derived' || c.note.en.includes('='), `${path} 是推算的，說明要寫出算式`);
  }
}

/**
 * 檢查並凍結 data/ops.json 的內容。iss、budget 要是 loadIss()、loadBudget() 的回傳值：ops.json 會引用它們的數字與出處。
 * @returns {object} 凍結過的副本，之後的函式只收這個
 */
export function loadOps(json, { iss, budget } = {}) {
  modules(iss); costLines(budget, {});                                  // 兩個都要是載入過的，不然這兩行會丟錯
  need(isObj(json), '資料不是物件');
  const o = structuredClone(json);
  need(o.schema === 'ops/1', `schema 要是 ops/1，收到 ${o.schema}`);
  need(isDate(o.fetchedAt) && isBi(o.about), 'fetchedAt 不是時間，或缺中英文 about');
  need(Array.isArray(o.sources) && o.sources.length > 0, 'sources 是空的');
  const ids = new Set([...iss.sources, ...budget.sources].map(s => s.id));
  need(ids.size === iss.sources.length + budget.sources.length, 'iss.json 與 budget.json 的出處代號重複');
  for (const s of o.sources) {
    need(isText(s.id) && !ids.has(s.id), `sources 的代號空白，或跟自己、iss.json、budget.json 的重複：${s.id}`); ids.add(s.id);
    need(isText(s.type) && isText(s.org) && isText(s.title) && /^https?:\/\//.test(s.url ?? '') && isText(s.license) && isDate(s.fetchedAt),
      `sources 的 ${s.id} 缺類型、機構、標題、網址、授權或抓取時間`);
    need(['published', 'updated'].every(k => !(k in s) || isDate(s[k])), `sources 的 ${s.id} 的日期格式不對`);
    need(s.type !== 'literature' || (isText(s.quote) && isText(s.quoteLocation)), `sources 的 ${s.id} 是文獻，缺原文或位置`);
    need(!('quote' in s) || (isText(s.quote) && isText(s.quoteLocation) && s.quote.trim().split(/\s+/).length <= 30), `sources 的 ${s.id} 的原文要有位置、不超過 30 個英文字`);
  }
  (function walk(x, path) {
    if (!x || typeof x !== 'object') return;
    if ('kind' in x || isCell(x)) return checkCell(x, path, ids);
    for (const [k, v] of Object.entries(x)) walk(v, path ? `${path}.${k}` : k);
  })({ ...o, sources: null }, '');
  // { "iss": "express/mdl/massLimit" } 換成 data/iss.json 的那一格；那一格已經由 loadIss() 照它自己的規矩檢查過
  const facs = new Map(iss.facilities.map(f => [f.id, f]));
  const ref = p => { const [f, slot, k] = p.split('/'), c = facs.get(f)?.slots.find(s => s.id === slot)?.[k]; need(isCell(c), `iss.json 沒有 ${p}`); return c; };
  (function resolve(x) { for (const [k, v] of Object.entries(x)) if (v && typeof v === 'object') { if (typeof v.iss === 'string') x[k] = ref(v.iss); else resolve(v); } })(o);

  need(isObj(o.formats) && Object.values(o.formats).every(f => isBi(f?.name)), 'formats 每一種都要有中英文名稱');
  need(isObj(o.bays) && Object.keys(o.bays).length > 0, 'bays 是空的');
  for (const [id, b] of Object.entries(o.bays)) {
    need(isBi(b.name) && (b.note === undefined || isBi(b.note)) && Object.hasOwn(o.formats, b.format) && Array.isArray(b.sizes) && b.sizes.length > 0
      && Array.isArray(b.sourceIds) && b.sourceIds.length > 0 && b.sourceIds.every(i => ids.has(i)), `bays.${id} 缺中英文名稱、sizes 或出處，或 format 不在 formats 裡`);
    need(b.host === null || facs.has(b.host), `bays.${id}.host 要是 iss.json 的設施代號（裝在 ISS 的哪一種設施裡），不在 ISS 上寫 null，收到 ${b.host}`);
    b.sizes.forEach((s, i) => need(isCell(s.units) && Number.isInteger(s.units.value) && s.units.value > (b.sizes[i - 1]?.units.value ?? 0) && s.units.unit === b.format
      && isCell(s.massKg) && ['kg', 'lb'].includes(s.massKg.unit) && isCell(s.powerW) && s.powerW.unit === 'W',
      `bays.${id}.sizes[${i}] 要有 units（由小到大的正整數，單位 ${b.format}）、massKg（kg 或 lb）與 powerW（W）`));
  }
  need(isObj(o.cold), 'cold 不是物件');
  for (const [id, c] of Object.entries(o.cold)) need(facs.has(id) && isBi(c.name) && isCell(c.volumeL) && c.volumeL.unit === 'L', `cold.${id} 的代號要是 iss.json 的設施，要有中英文名稱與 volumeL（L）`);
  loaded.set(freeze(o), { iss, budget });
  return o;
}

/** 結果裡的出處代號 → 那一筆出處（ops.json、iss.json、budget.json 都找） */
export function sourceOf(lib, id) {
  const { iss, budget } = ctx(lib);
  return [lib.sources, iss.sources, budget.sources].flat().find(s => s.id === id) ?? fail(`沒有這個出處：${id}`);
}

// 一項上限：want 是實驗要的，cap 是那一格（kg、lb 或 W）。不用電（0 瓦）不管上限多少都過；兩邊有一邊不知道就是 null，不拿 0 頂替
function limit(id, want, cap) {
  const [zh, en, unit, u] = id === 'mass' ? ['重量', 'Mass', 'kg', '公斤'] : ['功率', 'Power', 'W', '瓦'], base = { id, need: want, unit, sourceIds: cap.sourceIds };
  if (want === null) return { ...base, ok: null, limit: null, gapKind: 'noInput', why: bi(`沒給實驗的${zh}`, `${en} of the item not given`), formula: bi(`沒給實驗的${zh}，這一項不知道`, `${en} of the item not given, so this check is unknown`) };
  if (id === 'power' && want === 0) return { ...base, ok: true, limit: cap.value, formula: bi('不用電，上限多少都過', 'Needs no power, so any limit passes') };
  if (cap.value === null) return { ...base, ok: null, limit: null, gapKind: cap.gapKind, why: cap.why, formula: bi(`${zh}上限查不到，這一項不知道`, `${en} limit not found, so this check is unknown`) };
  const lim = cap.unit === 'lb' ? cents(cap.value * LB) : cap.value, ok = want <= lim, lb = cap.unit === 'lb';
  return { ...base, ok, limit: lim, formula: bi(`${want} ${u} ${ok ? '≤' : '＞'} 上限 ${lim} ${u}${lb ? `（${cap.value} 磅 × 0.4536）` : ''}`,
    `${want} ${unit} ${ok ? '<=' : '>'} limit ${lim} ${unit}${lb ? ` (${cap.value} lb x 0.4536)` : ''}`) };
}

/**
 * 一個實驗放不放得進一種格位。
 * @param {string} bayId bays 裡的代號（express、vast-haven1、tangolab、ice-cubes）
 * @param {{format:'MLE'|'U', units:number, massKg?:number|null, powerW?:number|null}} item
 *   format 與 units：幾格 MLE 或幾 U（正整數）；massKg 重量；powerW 用電，不用電給 0。沒給的那一項結果是 null（gapKind: noInput）
 * 一種格位有好幾種大小時（Vast 的單格、雙格；EXPRESS 的單格、雙格、四格容器），從裝得下的最小那一種試起：四項都過的第一種就用它；
 * 沒有全過的，用第一種沒有不過的（結果 null）；全都有不過的，用最大那一種說明為什麼不過。
 * @returns {{fits:true|false|null, bay:string, size:number|null, checks:object[], formula:object, sourceIds:string[]}}
 *   fits：四項都過是 true，有一項不過是 false，沒有不過但有不知道的是 null。size＝checks 是用哪一種大小（幾格／幾 U）檢查的。
 *   checks 每一項 { id: format|size|mass|power, ok, need, limit, unit, formula, sourceIds }，ok 是 null 時另有 gapKind 與 why
 */
export function fitOf(lib, bayId, item = {}) {
  ctx(lib);
  need(Object.hasOwn(lib.bays, bayId), `沒有這種格位：${bayId}`);
  need(isObj(item) && extra(item, ITEM).length === 0, `看不懂的輸入：${isObj(item) ? extra(item, ITEM).join('、') : item}`);
  const b = lib.bays[bayId], F = lib.formats, f = b.format, { format, units, massKg = null, powerW = null } = item;
  need(Object.hasOwn(F, format), `format 要是 ${Object.keys(F).join(' 或 ')}，收到 ${format}`);
  need(Number.isInteger(units) && units >= 1, `units 要是 1 以上的整數，收到 ${units}`);
  need(massKg === null || (Number.isFinite(massKg) && massKg > 0), `massKg 要大於 0，收到 ${massKg}`);
  need(powerW === null || (Number.isFinite(powerW) && powerW >= 0), `powerW 要是 0 以上的數字，收到 ${powerW}`);

  const done = (checks, size) => freeze({
    fits: checks.every(c => c.ok === true) ? true : checks.some(c => c.ok === false) ? false : null, bay: bayId, size, checks,
    formula: bi('格式、大小、重量、功率都過才放得進；有一項不過就放不進；沒有不過但有不知道的，結果是 null',
      'Fits only if format, size, mass and power all pass; any failure means it does not fit; no failure but an unknown gives null'),
    sourceIds: uniq(checks.flatMap(c => c.sourceIds)),
  });
  const fmt = { id: 'format', ok: format === f, need: format, limit: f, sourceIds: b.sourceIds,
    formula: bi(`這裡收「${F[f].name.zh}」，實驗是「${F[format].name.zh}」`, `This bay takes ${F[f].name.en}; the item is ${F[format].name.en}`) };
  if (!fmt.ok) return done([fmt], null);
  const size = (s, ok) => ({ id: 'size', ok, need: units, limit: s.value, unit: f, sourceIds: s.sourceIds, formula: ok
    ? bi(`要 ${units} ${f}，這一種最多 ${s.value} ${f}`, `Needs ${units} ${f}; this size takes up to ${s.value} ${f}`)
    : bi(`要 ${units} ${f}，這裡最大 ${s.value} ${f}`, `Needs ${units} ${f}; the largest here is ${s.value} ${f}`) });
  const tries = b.sizes.filter(s => s.units.value >= units).map(s => ({ size: s.units.value, checks: [fmt, size(s.units, true), limit('mass', massKg, s.massKg), limit('power', powerW, s.powerW)] }));
  if (!tries.length) return done([fmt, size(b.sizes.at(-1).units, false)], null);
  const t = tries.find(x => x.checks.every(c => c.ok === true)) ?? tries.find(x => x.checks.every(c => c.ok !== false)) ?? tries.at(-1);
  return done(t.checks, t.size);
}

/**
 * 一台冷凍櫃（MELFI 是一個杜瓦瓶）還剩幾公升：可用容積 − 已經放進去的。只扣這裡放的；站上別人放了多少沒有算。
 * @param {string} id cold 裡的代號，跟 data/iss.json 的設施代號一樣（polar、merlin、melfi、glacier、iceberg）
 * @param {number} usedL 已經放了幾公升
 * @returns {{id:string, value:number|null, unit:'L', capacity:number|null, used:number, fits:boolean|null, formula:object, note:object, sourceIds:string[], kind?:'derived', gapKind?:string, why?:object}}
 *   value 是剩下的公升數，放超過時是負的、fits 是 false；容積查不到時 value 與 fits 是 null，附 gapKind 與 why。note 是容積那一格的說明
 */
export function coldLeft(lib, id, usedL = 0) {
  ctx(lib);
  need(Object.hasOwn(lib.cold, id), `沒有這台冷凍櫃：${id}`);
  need(Number.isFinite(usedL) && usedL >= 0, `usedL 要是 0 以上的數字，收到 ${usedL}`);
  const v = lib.cold[id].volumeL, base = { id, unit: 'L', capacity: v.value, used: usedL, note: v.note, sourceIds: v.sourceIds };
  if (v.value === null) return freeze({ ...base, value: null, fits: null, gapKind: v.gapKind, why: v.why, formula: bi('容積查不到，剩幾公升算不出來', 'Volume not found, so what is left cannot be computed') });
  const left = cents(v.value - usedL);
  return freeze({ ...base, value: left, fits: left >= 0, kind: 'derived', formula: bi(`${v.value} − ${usedL} ＝ ${left} 公升`, `${v.value} - ${usedL} = ${left} L`) });
}

/**
 * 太空人操作一年要幾小時、照 NASA 商業價目表（Table A，在 data/budget.json）要多少錢。只算操作時間、一位太空人；安裝與取出不在內。
 * @param {object|object[]} ops 一個或好幾個 { timesPerYear 每年幾次（整數）, minutesEach 每次幾分鐘 }。自動執行的實驗不用放進來。
 *   每家公司每年最多 25 小時是合計：同一家公司的實驗要一起傳進來。超過就 overCap: true、usd 是 null（表外逐案定價，不湊數）；
 *   gapKind 與 why 說的是 usd 為什麼是 null，hours 一定算得出來
 * @returns {{hours:number, unit:'h/yr', usd:number|null, currency:string, year:number, unitPrice:number|null, capHours:number|null, overCap:boolean|null,
 *   items:object[], kind:'derived', formula:object, note:object, sourceIds:string[], gapKind?:string, why?:object}}
 */
export function crewTime(lib, ops = []) {
  const { budget } = ctx(lib), list = [ops].flat();
  for (const o of list) {
    need(isObj(o) && extra(o, OP).length === 0, `看不懂的輸入：${isObj(o) ? extra(o, OP).join('、') : o}`);
    need(Number.isInteger(o.timesPerYear) && o.timesPerYear >= 0, `timesPerYear 要是 0 以上的整數，收到 ${o.timesPerYear}`);
    need(Number.isFinite(o.minutesEach) && o.minutesEach >= 0, `minutesEach 要是 0 以上的數字，收到 ${o.minutesEach}`);
  }
  const minutes = cents(list.reduce((s, o) => s + o.timesPerYear * o.minutesEach, 0)), hours = cents(minutes / 60);
  const line = costLines(budget, { crewHours: hours }).find(l => l.id === 'crew'), cap = budget.caps.companyCrewHoursPerYear;
  const each = list.length ? list.map(o => [`${o.timesPerYear} 次 × ${o.minutesEach} 分`, `${o.timesPerYear} x ${o.minutesEach} min`]) : [['沒有太空人操作', 'No crew operations']];
  const cost = line.amount === null ? [line.why.zh, line.why.en]
    : [`${hours} × ${money(line.unitPrice)} ＝ ${money(line.amount)} 美元（${line.year} 年價目）`, `${hours} x ${money(line.unitPrice)} = ${money(line.amount)} USD (${line.year} price list)`];
  return freeze({
    hours, unit: 'h/yr', usd: line.amount, currency: line.currency, year: line.year, unitPrice: line.unitPrice,
    capHours: cap.value, overCap: cap.value === null ? null : hours > cap.value, kind: 'derived',
    ...(line.amount === null ? { gapKind: line.gapKind, why: line.why } : {}),
    items: list.map(o => ({ ...o, hours: cents(o.timesPerYear * o.minutesEach / 60) })),
    formula: bi(`${each.map(e => e[0]).join(' ＋ ')} ＝ ${minutes} 分 ＝ ${hours} 小時／年；${cost[0]}`, `${each.map(e => e[1]).join(' + ')} = ${minutes} min = ${hours} h/yr. ${cost[1]}`),
    note: bi(`只算操作時間、一位太空人；安裝與取出不在內。每家公司每年最多 ${cap.value} 小時是合計，同一家公司的實驗要一起算。`,
      `Operations only, one crew member; installation and removal are not included. The ${cap.value}-hour yearly cap is per company, so one company's experiments are added together.`),
    sourceIds: uniq([...line.sourceIds, ...cap.sourceIds]),
  });
}

// 太空實驗室的三種真實資源：電進得來（fitPower）、熱出得去（heatOut）、資料回得了地面（downlink）。純計算，不碰畫面。
// 放不放得進一格是 src/ops.js 的事（格式、大小、重量）；這裡只問同一格「供不供得起」。
// 數字先用現有的：EXPRESS 機架整座的供電 2000 瓦、散熱合計 2000 瓦、每格正常空氣冷卻 150 瓦、水冷 500 瓦都在 data/iss.json
// （power.json 寫成 { "iss": "設施/槽位或 env/欄位" }，載入時換成那一格）。這兩個檔沒有的才寫在 data/power.json。
// 規矩照 data/ops.json：每個數字有出處與原文引述；查不到的是 null，附 gapKind 與 why（unmeasured 要附證明沒公開的出處，沒把握就 notFound），不湊。
// 結果裡的 ok 是三態：true 過、false 不過、null 不知道。null 一定帶 gapKind 與 why——除了資料本身的 unmeasured／notFound，
// 還有兩種是算的時候才有的：noInput（沒給輸入）、notApplicable（這一格不在國際太空站上，整站的配給不適用）。
import { modules } from './iss.js';

const KINDS = ['official', 'measured', 'reported', 'derived'];
const GAPS = ['unmeasured', 'notFound'];                                // 資料檔只准這兩種
const RESULT_GAPS = [...GAPS, 'noInput', 'notApplicable'];              // 算出來的結果還可能是這兩種
const ROUTES = ['air', 'water'];                                        // 散熱方式：送風、接水冷迴路
const STATION = ['payloadPowerW', 'stationPowerW', 'isprMainMaxW', 'isprAuxMaxW', 'cabinAirSensibleW'];
const SUPPLY = ['volts', 'maxAmps', 'perSlotW', 'rackW'];
const FIT = ['watts', 'duty'];
const HEAT = ['watts'];
const DOWN = ['mbPerDay'];
const DAY_S = 86400, HOUR_S = 3600, BITS = 8;                           // 一天幾秒、一小時幾秒、一個位元組幾個位元
const MAX_QUOTE_WORDS = 30;

const fail = msg => { throw new Error(`power：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = b => isText(b?.zh) && isText(b?.en) && !/[\u3400-\u9fff]/.test(b.en);   // 英文說明不能夾中文
const isDate = x => isText(x) && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isCell = o => isObj(o) && 'value' in o && 'unit' in o;
const bi = (zh, en) => ({ zh, en });
const cents = x => Math.round(x * 100) / 100;
const pct = x => Math.round(x * 10000) / 10000;
const uniq = a => [...new Set(a)];
const extra = (o, keys) => Object.keys(o).filter(k => !keys.includes(k));
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const loaded = new WeakMap();                                           // loadPower() 的回傳值 → 它引用的 { iss }
const ctx = lib => loaded.get(lib) ?? fail('第一個參數要是 loadPower() 的回傳值');

// 三態的「每個條件都要過」：有一個不過就不過，有一個不知道就是不知道，其餘才算過。undefined（沒有那一項）當成過
const both = (...xs) => (xs.some(x => x === false) ? false : xs.some(x => x === null) ? null : true);

// 一格數字的規矩（跟 data/ops.json、data/iss.json 同一套），path 只拿來寫錯誤訊息
function checkCell(c, path, ids) {
  need(isText(c.unit) && Array.isArray(c.sourceIds) && c.sourceIds.every(i => ids.has(i)), `${path} 缺 unit，或 sourceIds 對不到出處`);
  need(isBi(c.note), `${path} 缺中文或英文說明（英文不能夾中文）`);
  const v = c.value;
  need(v === null || Number.isFinite(v) || typeof v === 'boolean' || isText(v), `${path} 的 value 要是數字、真假、文字或 null，收到 ${v}`);
  need(typeof v !== 'boolean' || c.unit === 'bool', `${path} 是真假值，unit 要寫 bool`);
  need(typeof v !== 'string' || c.unit === 'text', `${path} 是文字，unit 要寫 text`);
  if (v === null) {
    need(GAPS.includes(c.gapKind) && isBi(c.why), `${path} 是 null，gapKind 要是 ${GAPS.join(' 或 ')}，也要有中英文 why`);
    need(c.gapKind !== 'unmeasured' || c.sourceIds.length > 0, `${path} 標 unmeasured，要附證明沒公開的出處`);
    need(!('kind' in c), `${path} 是 null，不該有 kind`);
  } else {
    need(KINDS.includes(c.kind), `${path} 的 kind 不對：${c.kind}`);
    need(c.sourceIds.length > 0, `${path} 沒有出處`);
    need(!('gapKind' in c) && !('why' in c), `${path} 有數字，不該有 gapKind 或 why`);
    need(v !== 0 || isBi(c.zeroReason), `${path} 是 0，要寫 zeroReason 說明為什麼是 0`);
    need(c.kind !== 'derived' || (/[=＝]/.test(c.note.zh) && c.note.en.includes('=')), `${path} 是推算的，說明要寫出算式`);
  }
}

/**
 * 檢查並凍結 data/power.json 的內容。iss 要是 loadIss() 的回傳值：power.json 會引用它的數字與出處。
 * 哪一格錯就報哪一格的路徑。
 * @returns {object} 凍結過的副本，之後的函式只收這個
 */
export function loadPower(json, { iss } = {}) {
  modules(iss);                                                         // 要是載入過的，不然這行會丟錯
  need(isObj(json), '資料不是物件');
  const o = structuredClone(json);
  need(o.schema === 'power/1', `schema 要是 power/1，收到 ${o.schema}`);
  need(isDate(o.fetchedAt) && isBi(o.about), 'fetchedAt 不是日期，或缺中英文 about');
  need(Array.isArray(o.sources) && o.sources.length > 0, 'sources 是空的');
  const ids = new Set(iss.sources.map(s => s.id));
  for (const s of o.sources) {
    need(isText(s.id) && !ids.has(s.id), `sources 的代號空白，或跟自己、iss.json 的重複：${s.id}`); ids.add(s.id);
    need(isText(s.type) && isText(s.org) && isText(s.title) && /^https?:\/\//.test(s.url ?? '') && isText(s.license) && isDate(s.fetchedAt),
      `sources 的 ${s.id} 缺類型、機構、標題、網址、授權或抓取時間`);
    need(['published', 'updated'].every(k => !(k in s) || isDate(s[k])), `sources 的 ${s.id} 的日期格式不對`);
    need(isText(s.quote) && isText(s.quoteLocation), `sources 的 ${s.id} 缺原文引述 quote 或位置 quoteLocation`);
    need(s.quote.trim().split(/\s+/).length <= MAX_QUOTE_WORDS, `sources 的 ${s.id} 的原文超過 ${MAX_QUOTE_WORDS} 個英文字`);
  }
  (function walk(x, path) {
    if (!x || typeof x !== 'object') return;
    if ('kind' in x || isCell(x)) return checkCell(x, path, ids);
    for (const [k, v] of Object.entries(x)) walk(v, path ? `${path}.${k}` : k);
  })({ ...o, sources: null }, '');

  // { "iss": "express/env/powerW" } 換成 data/iss.json 的那一格：中間那段是槽位代號，或 env＝設施的 environment。
  // 那一格已經由 loadIss() 照它自己的規矩檢查過
  const facs = new Map(iss.facilities.map(f => [f.id, f]));
  for (const f of iss.facilities) need(!f.slots.some(s => s.id === 'env'), `iss.json 的設施 ${f.id} 有一個叫 env 的槽位，跟引用路徑的 env 撞名`);
  const ref = p => {
    const [fid, slot, k] = p.split('/'), f = facs.get(fid);
    const c = slot === 'env' ? f?.environment?.[k] : f?.slots.find(s => s.id === slot)?.[k];
    need(isCell(c), `iss.json 沒有 ${p}`);
    return c;
  };
  (function resolve(x) { for (const [k, v] of Object.entries(x)) if (v && typeof v === 'object') { if (typeof v.iss === 'string') x[k] = ref(v.iss); else resolve(v); } })(o);

  need(isObj(o.station) && STATION.every(k => isCell(o.station[k])), `station 要有 ${STATION.join('、')}`);
  need(o.station.payloadPowerW.value === null || o.station.payloadPowerW.unit === 'W', 'station.payloadPowerW 的單位要是 W');
  need(isObj(o.loops) && Object.keys(o.loops).length > 0, 'loops 是空的');
  for (const [id, l] of Object.entries(o.loops)) {
    need(isBi(l.name) && isCell(l.supplyC) && isCell(l.returnMaxC), `loops.${id} 缺中英文名稱、supplyC 或 returnMaxC`);
    need(Array.isArray(l.modules) && l.modules.length > 0 && l.modules.every(isText), `loops.${id}.modules 要寫有哪幾個艙提供這條迴路`);
  }
  need(isObj(o.bays) && Object.keys(o.bays).length > 0, 'bays 是空的');
  for (const [id, b] of Object.entries(o.bays)) {
    need(isBi(b.name) && (b.note === undefined || isBi(b.note)) && Array.isArray(b.sourceIds) && b.sourceIds.length > 0 && b.sourceIds.every(i => ids.has(i)),
      `bays.${id} 缺中英文名稱或出處`);
    need(b.host === null || facs.has(b.host), `bays.${id}.host 要是 iss.json 的設施代號（裝在 ISS 的哪一種設施裡），不在 ISS 上寫 null，收到 ${b.host}`);
    need(b.insideBay === null || (Object.hasOwn(o.bays, b.insideBay) && b.insideBay !== id),
      `bays.${id}.insideBay 要是另一個 bays 的代號（這一格本身插在那一格裡），沒有就寫 null，收到 ${b.insideBay}`);
    need(isObj(b.supply) && SUPPLY.every(k => isCell(b.supply[k])) && extra(b.supply, SUPPLY).length === 0, `bays.${id}.supply 要剛好有 ${SUPPLY.join('、')}`);
    need(b.supply.perSlotW.unit === 'W' && b.supply.rackW.unit === 'W', `bays.${id}.supply 的 perSlotW 與 rackW 單位要是 W`);
    need(isObj(b.cooling) && Object.keys(b.cooling).length > 0 && extra(b.cooling, ROUTES).length === 0,
      `bays.${id}.cooling 至少要有一種散熱方式，而且只能是 ${ROUTES.join('、')}`);
    for (const [r, c] of Object.entries(b.cooling)) {
      need(c.loop === null || Object.hasOwn(o.loops, c.loop), `bays.${id}.cooling.${r}.loop 要是 loops 的代號，不接水冷寫 null，收到 ${c.loop}`);
      need(isCell(c.perSlotW) && c.perSlotW.unit === 'W', `bays.${id}.cooling.${r} 要有 perSlotW（單位 W）`);
      need(Object.entries(c).every(([k, v]) => (k === 'loop' ? v === null || isText(v) : isCell(v))), `bays.${id}.cooling.${r} 裡除了 loop，每一項都要是一格數字`);
      need((r === 'water') === (c.loop !== null), `bays.${id}.cooling.${r}：接水冷才寫 loop，送風要寫 null`);
    }
    need(isCell(b.rackHeatW) && b.rackHeatW.unit === 'W', `bays.${id}.rackHeatW 要是一格數字（單位 W）`);
  }
  const d = o.downlink;
  need(isObj(d) && ['returnLinkMsps', 'returnUserMbps', 'publicMbps', 'forwardUserMbps', 'coverage', 'perPayloadMbps'].every(k => isCell(d[k])), 'downlink 缺速率、涵蓋率或 perPayloadMbps');
  need(d.coverage.unit === 'fraction' && d.coverage.value > 0 && d.coverage.value <= 1, `downlink.coverage 要是 0 到 1 的比例，收到 ${d.coverage.value}`);
  for (const key of ['lanes', 'alsoInPipe']) {
    need(isObj(d[key]) && Object.keys(d[key]).length > 0, `downlink.${key} 是空的`);
    for (const [k, l] of Object.entries(d[key])) {
      need(isBi(l.name) && isCell(l.mbps) && l.mbps.unit === 'Mbps' && extra(l, ['name', 'mbps']).length === 0,
        `downlink.${key}.${k} 要剛好有中英文 name 與 mbps（單位 Mbps）`);
    }
  }
  loaded.set(freeze(o), { iss });
  return o;
}

/** 結果裡的出處代號 → 那一筆出處（power.json、iss.json 都找） */
export function sourceOf(lib, id) {
  const { iss } = ctx(lib);
  return [lib.sources, iss.sources].flat().find(s => s.id === id) ?? fail(`沒有這個出處：${id}`);
}

// 一項上限：want 是實驗要的，cell 是那一格的上限。要 0 的話不管上限多少都過；上限不知道就是 null，不拿 0 頂替
function cap(id, want, cell, label, scope = 'slot') {
  const base = { id, scope, need: want, unit: 'W', sourceIds: cell.sourceIds };
  if (want === 0) return { ...base, ok: true, limit: cell.value, formula: bi(`要 0 瓦，${label.zh}的上限多少都過`, `0 W needed, so any limit on ${label.en} passes`) };
  if (cell.value === null) return { ...base, ok: null, limit: null, gapKind: cell.gapKind, why: cell.why,
    formula: bi(`${label.zh}的上限查不到，這一項不知道`, `The limit of ${label.en} was not found, so this check is unknown`) };
  const ok = want <= cell.value;
  return { ...base, ok, limit: cell.value,
    formula: bi(`${want} 瓦 ${ok ? '≤' : '＞'} ${label.zh}的 ${cell.value} 瓦`, `${want} W ${ok ? '<=' : '>'} ${cell.value} W for ${label.en}`) };
}

// 不在國際太空站上的格位：整站的配給不適用，不是「不知道」也不是「不過」
const naCheck = (id, want, scope) => ({ id, scope, need: want, limit: null, unit: 'W', ok: null, gapKind: 'notApplicable', sourceIds: [],
  why: bi('這一格不在國際太空站上，國際太空站分給酬載的配給不適用', 'This bay is not on the ISS, so the ISS payload allocation does not apply'),
  formula: bi('不在國際太空站上，這一項不適用', 'Not on the ISS, so this check does not apply') });

const L = {
  slot: bi('這一格', 'this position'), host: bi('外層那一格', 'the host position'), rack: bi('整座機架', 'the whole rack'),
  station: bi('國際太空站分給酬載的電力', 'the ISS payload power allocation'), cabin: bi('整個艙的酬載排進艙內空氣的熱', 'payload heat into this module cabin air'),
  air: bi('送風冷卻', 'forced-air cooling'), water: bi('水冷', 'water cooling'),
};

/**
 * 這一格供不供得起這麼多電。尖峰功率看這一格與整座機架的上限，平均功率看整站分給酬載的電力預算。
 * @param {string} bayId bays 裡的代號（express、vast-haven1、tangolab、ice-cubes）
 * @param {{watts:number, duty?:number}} item watts 尖峰幾瓦（0 以上，不用電給 0）；duty 一天裡有多少比例的時間真的在用電（大於 0、不超過 1，預設 1）
 * @returns {{ok:true|false|null, bay:string, watts:number, duty:number, averageW:number, energyWhPerDay:number,
 *   volts:object, maxAmps:object, checks:object[], kind:'derived', formula:object, note:object, sourceIds:string[]}}
 *   ok：每一項都過是 true，有一項不過是 false，沒有不過但有不知道的是 null。
 *   checks 每一項 { id: slot|hostSlot|rack|station, scope, ok, need, limit, unit, formula, sourceIds }，ok 是 null 時另有 gapKind 與 why；
 *   station 那一項另有 share（平均功率佔整站酬載電力的比例）。
 */
export function fitPower(lib, bayId, item = {}) {
  ctx(lib);
  need(Object.hasOwn(lib.bays, bayId), `沒有這種格位：${bayId}`);
  need(isObj(item) && extra(item, FIT).length === 0, `看不懂的輸入：${isObj(item) ? extra(item, FIT).join('、') : item}`);
  const { watts, duty = 1 } = item;
  need(Number.isFinite(watts) && watts >= 0, `watts 要是 0 以上的數字，收到 ${watts}`);
  need(Number.isFinite(duty) && duty > 0 && duty <= 1, `duty 要大於 0、不超過 1，收到 ${duty}`);

  const b = lib.bays[bayId], averageW = cents(watts * duty);
  const checks = [cap('slot', watts, b.supply.perSlotW, L.slot)];
  if (b.insideBay !== null) checks.push({ ...cap('hostSlot', watts, lib.bays[b.insideBay].supply.perSlotW, L.host), hostBay: b.insideBay });
  checks.push(cap('rack', watts, b.supply.rackW, L.rack, 'rack'));
  if (b.host === null) checks.push(naCheck('station', averageW, 'station'));
  else {
    const st = cap('station', averageW, lib.station.payloadPowerW, L.station, 'station');
    checks.push({ ...st, share: st.limit === null ? null : pct(averageW / st.limit) });
  }
  const sum = checks.every(c => c.ok === true) ? true : checks.some(c => c.ok === false) ? false : null;
  const dutyZh = duty === 1 ? '一直開著' : `一天裡有 ${cents(duty * 100)}% 的時間在用`;
  const dutyEn = duty === 1 ? 'powered the whole time' : `powered ${cents(duty * 100)}% of the day`;
  return freeze({
    ok: sum, bay: bayId, watts, duty, averageW, energyWhPerDay: cents(averageW * 24), kind: 'derived',
    volts: b.supply.volts, maxAmps: b.supply.maxAmps, checks,
    formula: bi(`尖峰 ${watts} 瓦、${dutyZh}，平均 ${watts} × ${duty} ＝ ${averageW} 瓦，一天 ${averageW} × 24 ＝ ${cents(averageW * 24)} 瓦時。每一格與整座機架看尖峰，整站的配給看平均。`,
      `${watts} W peak, ${dutyEn}: average ${watts} x ${duty} = ${averageW} W, or ${averageW} x 24 = ${cents(averageW * 24)} Wh per day. Position and rack limits are checked against the peak, the station allocation against the average.`),
    note: bi('整座機架那一項只算這一個實驗：同一座機架上別人用了多少，公開資料裡沒有，沒有算進去。整站那一項是跟所有酬載共用的配給，不是保證拿得到。',
      'The rack check counts this experiment only; what else in the same rack is drawing is not public and is not included. The station figure is an allocation shared with every payload, not a guarantee.'),
    sourceIds: uniq(checks.flatMap(c => c.sourceIds)),
  });
}

/**
 * 這一格怎麼把熱排掉、排得掉多少。電進去多少，熱就要出來多少，所以 watts 用耗電那個數字。
 * @param {string} bayId bays 裡的代號
 * @param {{watts:number}} item 要排掉幾瓦（0 以上）
 * @returns {{ok:true|false|null, bay:string, watts:number, path:'air'|'water'|null, loop:object|null, paths:object[],
 *   checks:object[], cabinAir:object, kind:'derived', formula:object, note:object, sourceIds:string[]}}
 *   paths 每一項 { id: air|water, loop, ok, need, limit, unit, hostLimit, hostBay, coolant, formula, sourceIds }：這一格自己的上限，
 *   加上「插在哪一格裡」那一層的上限，兩層都過才算過。path 是選到的方式（送風優先，排不掉才接水冷），都排不掉是 null。
 *   checks 放整座機架的散熱合計。cabinAir 是直接排進艙內空氣那條路，整個艙的酬載共用，不算進 ok。
 */
export function heatOut(lib, bayId, item = {}) {
  ctx(lib);
  need(Object.hasOwn(lib.bays, bayId), `沒有這種格位：${bayId}`);
  need(isObj(item) && extra(item, HEAT).length === 0, `看不懂的輸入：${isObj(item) ? extra(item, HEAT).join('、') : item}`);
  const { watts } = item;
  need(Number.isFinite(watts) && watts >= 0, `watts 要是 0 以上的數字，收到 ${watts}`);

  const b = lib.bays[bayId];
  const paths = ROUTES.filter(r => Object.hasOwn(b.cooling, r)).map(r => {
    const route = b.cooling[r], own = cap(r, watts, route.perSlotW, L[r]);
    const hostRoute = b.insideBay === null ? null : lib.bays[b.insideBay].cooling[r] ?? null;
    const host = hostRoute === null ? null : cap(r, watts, hostRoute.perSlotW, L.host);
    const ok = host === null ? own.ok : both(own.ok, host.ok);
    const gap = own.ok === null && own.gapKind ? own : host?.ok === null ? host : null;
    const loop = route.loop === null ? null : lib.loops[route.loop];
    return {
      id: r, loop: route.loop, ok, need: watts, limit: own.limit, unit: 'W',
      hostLimit: host === null ? null : host.limit, hostBay: b.insideBay,
      coolant: loop === null ? null : { id: route.loop, name: loop.name, supplyC: loop.supplyC, returnMaxC: loop.returnMaxC },
      ...(ok === null && gap ? { gapKind: gap.gapKind, why: gap.why } : {}),
      formula: bi(`${own.formula.zh}${host === null ? '' : `；外層那一格（${b.insideBay}）${host.formula.zh}`}`,
        `${own.formula.en}${host === null ? '' : `; host position (${b.insideBay}): ${host.formula.en}`}`),
      sourceIds: uniq([...own.sourceIds, ...(host?.sourceIds ?? []), ...(loop === null ? [] : [...loop.supplyC.sourceIds, ...loop.returnMaxC.sourceIds])]),
    };
  });
  const checks = [cap('rack', watts, b.rackHeatW, L.rack, 'rack')];
  const cabinAir = b.host === null ? { ...naCheck('cabinAir', watts, 'module'), counts: false }
    : { ...cap('cabinAir', watts, lib.station.cabinAirSensibleW, L.cabin, 'module'), counts: false };
  const taken = paths.find(p => p.ok === true) ?? null;
  const routeOk = taken ? true : paths.every(p => p.ok === false) ? false : null;
  const sum = both(routeOk, checks[0].ok);
  return freeze({
    ok: sum, bay: bayId, watts, path: taken?.id ?? null, loop: taken?.loop ?? null, paths, checks, cabinAir, kind: 'derived',
    formula: bi(`送風先試，排不掉才接水冷；有一種排得掉、整座機架的散熱合計也過，才算排得掉。${watts} 瓦${taken ? `走${L[taken.id].zh}` : ''}。`,
      `Forced air is tried first and water cooling only if the air cannot take it; the heat is rejected only if one route works and the rack's combined limit also passes. ${watts} W${taken ? ` via ${L[taken.id].en}` : ''}.`),
    note: bi('電進去多少，熱就要出來多少：watts 用的是耗電那個數字。送風只帶得走顯熱，水氣要靠艙內空氣。整座機架那一項只算這一個實驗。艙內空氣那條（cabinAir）是整個艙的酬載合計配給，不接機架送風的酬載才走，沒有算進 ok。',
      'Heat out equals power in, so watts is the electrical draw. Forced air carries sensible heat only; moisture goes to the cabin. The rack check counts this experiment alone. The cabin air route (cabinAir) is an allowance shared by every payload in the module and is for payloads that do not connect to rack air, so it is not counted in ok.'),
    sourceIds: uniq([...paths.flatMap(p => p.sourceIds), ...checks.flatMap(c => c.sourceIds), ...cabinAir.sourceIds]),
  });
}

// 一條下行管子：每天要傳 mb 百萬位元組，這條一天傳得完嗎、要花多久
function lane(id, l, mbPerDay, cov) {
  const r = l.mbps, base = { id, name: l.name, mbps: r.value, unit: 'Mbps', sourceIds: r.sourceIds };
  if (r.value === null) return { ...base, ok: null, hours: null, seconds: null, capacityMbPerDay: null, gapKind: r.gapKind, why: r.why,
    formula: bi('這條的速率查不到，算不出要多久', 'The rate of this lane was not found, so the time cannot be computed') };
  const seconds = cents(mbPerDay * BITS / r.value), hours = cents(seconds / HOUR_S);
  const capacity = cents(r.value * DAY_S * cov / BITS), ok = mbPerDay <= capacity;
  return { ...base, ok, hours, seconds, capacityMbPerDay: capacity,
    formula: bi(`${mbPerDay} MB × 8 ÷ ${r.value} Mbps ＝ ${seconds} 秒（${hours} 小時）；這條一天最多 ${r.value} × 86400 × ${cov} ÷ 8 ＝ ${capacity} MB`,
      `${mbPerDay} MB x 8 / ${r.value} Mbps = ${seconds} s (${hours} h); this lane carries at most ${r.value} x 86400 x ${cov} / 8 = ${capacity} MB a day`) };
}

/**
 * 每天量到這麼多資料，送得回地面嗎、要傳多久。用公開的 Ku 頻段（經 TDRS 中繼衛星）數字算。
 * @param {{mbPerDay:number}} item mbPerDay 一天幾百萬位元組（MB，不是位元）
 * @returns {{mbPerDay:number, unit:'MB/day', megabits:number, lane:string|null, hours:number|null, seconds:number|null,
 *   capacityMbPerDay:number|null, fits:true|false|null, availableHoursPerDay:number, lanes:object[], queue:object,
 *   kind:'derived', formula:object, note:object, sourceIds:string[], gapKind?:string, why?:object}}
 *   最上面那組數字用「有數字的管子裡最窄的那一條」算（lane 是哪一條）；每一條的結果都在 lanes 裡。
 *   fits：一天的量在一天之內傳得完是 true。queue 是排隊情形：涵蓋率、一天連得上幾小時、同一條管子裡還擠了誰、一個酬載分得到多少。
 */
export function downlink(lib, item = {}) {
  ctx(lib);
  need(isObj(item) && extra(item, DOWN).length === 0, `看不懂的輸入：${isObj(item) ? extra(item, DOWN).join('、') : item}`);
  const { mbPerDay } = item;
  need(Number.isFinite(mbPerDay) && mbPerDay >= 0, `mbPerDay 要是 0 以上的數字（百萬位元組／天），收到 ${mbPerDay}`);

  const d = lib.downlink, cov = d.coverage.value;
  const lanes = Object.entries(d.lanes).map(([id, l]) => lane(id, l, mbPerDay, cov));
  const known = lanes.filter(l => l.mbps !== null);
  const gov = known.length ? known.reduce((a, b) => (b.mbps < a.mbps ? b : a)) : null;
  const queue = freeze({
    coverage: cov, availableHoursPerDay: cents(24 * cov), coverageNote: d.coverage.note, coverageSourceIds: d.coverage.sourceIds,
    perPayload: { mbps: d.perPayloadMbps.value, unit: 'Mbps', sourceIds: d.perPayloadMbps.sourceIds,
      ...(d.perPayloadMbps.value === null ? { gapKind: d.perPayloadMbps.gapKind, why: d.perPayloadMbps.why } : {}) },
    alsoInPipe: Object.entries(d.alsoInPipe).map(([id, l]) => ({ id, name: l.name, mbps: l.mbps.value, unit: 'Mbps', note: l.mbps.note, sourceIds: l.mbps.sourceIds })),
  });
  const share = gov === null ? null : `${gov.name.zh}（${gov.mbps} Mbps）`;
  return freeze({
    mbPerDay, unit: 'MB/day', megabits: cents(mbPerDay * BITS), kind: 'derived',
    lane: gov?.id ?? null, hours: gov?.hours ?? null, seconds: gov?.seconds ?? null,
    capacityMbPerDay: gov?.capacityMbPerDay ?? null, fits: gov?.ok ?? null,
    availableHoursPerDay: queue.availableHoursPerDay, lanes, queue,
    ...(gov === null ? { gapKind: 'notFound', why: bi('每一條管子的速率都查不到', 'No lane has a published rate') } : {}),
    formula: gov === null
      ? bi('每一條管子的速率都查不到，傳多久算不出來', 'No lane has a published rate, so the time cannot be computed')
      : bi(`用最窄的那一條算：${share}。${gov.formula.zh}。一天只有約 ${queue.availableHoursPerDay} 小時連得上（涵蓋率 ${cov}）。`,
        `Computed on the narrowest lane: ${gov.name.en} (${gov.mbps} Mbps). ${gov.formula.en}. The link is reachable only about ${queue.availableHoursPerDay} hours a day (coverage ${cov}).`),
    note: bi('mbPerDay 是百萬位元組（MB），不是位元。這些都是所有酬載合計的公開配給，一個實驗實際分到多少由地面逐期排程決定，沒有公開數字。失訊那段資料先存在站上，連上了再補傳。',
      'mbPerDay is megabytes, not bits. These are the published allocations for all payloads combined; the share one experiment actually gets is scheduled from the ground increment by increment and is not published. Over loss of signal, data waits on board and is played back when the link returns.'),
    sourceIds: uniq([...lanes.flatMap(l => l.sourceIds), ...d.coverage.sourceIds, ...d.perPayloadMbps.sourceIds, ...queue.alsoInPipe.flatMap(a => a.sourceIds)]),
  });
}

// 艙內位置場：太空站裡不同位置自己的環境值（劑量、溫度、二氧化碳…），蓋在站內平均（data/env.json 的 cabin）上面。純計算：不碰畫面，資料由呼叫端傳進來（data/field.json）。
// 每個數值帶 kind（measured 量測、spec 規格、derived 自己算的）與 sourceIds（對到 field.sources）。查不到是 value: null，並寫 gapKind 與 why：
// unmeasured＝有證據沒人量過，notFound＝沒查到（沒把握一律用這個）。位置之間不互相頂替：機櫃沒有自己的值，就用站內平均，不拿所在艙段或別艙的值。
import { utcMs } from './env.js';

const KINDS = ['measured', 'spec', 'derived'], GAPS = ['unmeasured', 'notFound'];
const UNITS = { dosePerDay: 'mGy/day', doseEquivPerDay: 'mSv/day' }; // 吸收劑量與等效劑量不能互換；跟 env.json 的 cabin.dosePerDay 同單位
const SPLIT = ['doseGcrPerDay', 'doseSaaPerDay']; // 站內平均的劑量拆成這兩份；位置有自己的總劑量時，這兩份跟著重算
const SAME = { zh: '這個位置沒有自己的值，用的是站內平均', en: 'This location has no value of its own; the station average is used.' };

const fail = msg => { throw new Error(`field：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = o => isText(o?.zh) && isText(o?.en);
const isDay = s => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])(-\d\d)?$/.test(s) && (s.length === 7 || Number.isFinite(utcMs(s))); // 原文只寫到月的就寫到月
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const round = x => +x.toFixed(6);

const loaded = new WeakSet();
const check = field => need(loaded.has(field), '第一個參數要是 loadField() 的回傳值');

export function loadField(json) {
  need(json && typeof json === 'object', '資料不是物件');
  const f = structuredClone(json);
  need(isText(f.fetchedAt) && Number.isFinite(utcMs(f.fetchedAt)), 'fetchedAt 不是時間');
  need(Array.isArray(f.sources) && f.sources.length > 0, 'sources 是空的');
  const ids = new Set();
  for (const s of f.sources) {
    need(isText(s.id) && !ids.has(s.id), `sources 的代號空白或重複：${s.id}`); ids.add(s.id);
    need(isText(s.type) && isText(s.org) && isText(s.title) && /^https?:\/\//.test(s.url) && isText(s.license) && Number.isFinite(utcMs(s.fetchedAt ?? '')), `sources 的 ${s.id} 缺類型、機構、標題、網址、授權或抓取時間`);
    need(s.type !== 'literature' || (isText(s.quote) && s.quote.trim().split(/\s+/).length <= 30 && isText(s.quoteLocation)), `sources 的 ${s.id} 是文獻，缺 30 字以內的原文或原文位置`);
  }
  const known = list => Array.isArray(list) && list.every(i => ids.has(i));
  const gap = (g, path) => {
    need(GAPS.includes(g?.gapKind), `${path} 的 gapKind 只能是 ${GAPS.join(' 或 ')}：${g?.gapKind}`);
    need(isBi(g.why), `${path} 缺 why（中英文都要）`);
    need(g.sourceIds === undefined || known(g.sourceIds), `${path} 的 sourceIds 對不到 sources`);
  };
  need(known(f.doseSplit?.sourceIds) && f.doseSplit.sourceIds.length > 0 && isBi(f.doseSplit.note), 'doseSplit 要有出處與中英文說明');
  need(f.fields && typeof f.fields === 'object' && Object.keys(f.fields).length > 0, 'fields 是空的');
  for (const [k, d] of Object.entries(f.fields)) {
    need(isText(d.unit) && isBi(d.label), `fields.${k} 缺單位或名稱`);
    need(!UNITS[k] || d.unit === UNITS[k], `fields.${k} 的單位要是 ${UNITS[k]}：${d.unit}`);
    gap(d.missing, `fields.${k}.missing`);
  }
  need(Array.isArray(f.locations) && f.locations.length > 0, 'locations 是空的');
  const places = new Set();
  for (const l of f.locations) { need(isText(l.id) && !places.has(l.id), `locations 的代號空白或重複：${l.id}`); places.add(l.id); }
  for (const l of f.locations) {
    need(l.parent === null || places.has(l.parent), `${l.id} 的 parent 對不到：${l.parent}`);
    need(isBi(l.name) && l.values && typeof l.values === 'object', `${l.id} 缺名稱或 values`);
    for (const [k, v] of Object.entries(l.values)) {
      const path = `${l.id}.${k}`, d = f.fields[k];
      need(d, `${path} 不在 fields 裡`);
      need(v && 'value' in v && v.unit === d.unit, `${path} 缺 value，或單位不是 ${d.unit}：${v?.unit}`); // 原文是 µGy、mSv 的要先換成這一欄的單位
      if (v.value === null) { gap(v, path); continue; } // 查不到不能填 0、不能拿平均頂替：只能是 null 加原因
      need(Number.isFinite(v.value) && KINDS.includes(v.kind), `${path} 不是數字，或 kind 不對：${v.kind}`);
      need(known(v.sourceIds) && v.sourceIds.length > 0, `${path} 的 sourceIds 空白或對不到 sources`);
      need(isBi(v.note), `${path} 缺中文或英文說明`);
      if (v.kind !== 'spec') need(isBi(v.when), `${path} 是 ${v.kind}，要寫什麼時候量的（年份與太陽週期階段）`);
      if (v.kind !== 'spec' && k.startsWith('dose')) need(isDay(v.period?.from) && isDay(v.period?.to) && v.period.from <= v.period.to, `${path} 的 period 要有起訖日期`);
    }
  }
  loaded.add(freeze(f));
  return f;
}

/** 這個位置的每個欄位：有自己的值就是那個值；沒有就是 value: null 加原因（fields 裡寫的預設原因）。不往上找所在艙段 */
export function at(field, locationId) {
  check(field);
  const l = field.locations.find(x => x.id === locationId);
  need(l, `沒有「${locationId}」這個位置：不拿站內平均頂替`);
  return freeze(Object.fromEntries(Object.entries(field.fields).map(([k, d]) => [k, l.values[k] ?? { value: null, unit: d.unit, ...d.missing }])));
}

/**
 * 拿 data/env.json 的原始物件，回傳一份新的（不改原本那份）：cabin 裡這個位置有自己值的欄位換掉，沒有的保持站內平均、note 後面加一句說明。
 * 位置有自己的總劑量時，銀河宇宙射線／南大西洋異常區兩份跟著重算（拆法見 field.json 的 doseSplit），兩份加起來等於這個位置的總劑量。
 * 回傳的物件可以直接交給 loadEnv()：用到的出處會補進 sources。
 */
export function overlay(envJson, field, locationId) {
  const here = at(field, locationId);
  need(envJson?.cabin && typeof envJson.cabin === 'object' && Array.isArray(envJson.sources), 'envJson 要是 data/env.json 那種物件（有 cabin 與 sources）');
  const env = structuredClone(envJson), cabin = env.cabin, used = new Set(), dose = here.dosePerDay?.value != null ? here.dosePerDay : null;
  const split = dose && SPLIT.every(k => Number.isFinite(cabin[k]?.value) && here[k]?.value == null); // 位置自己有拆法的話就用它的，不重算
  for (const [k, box] of Object.entries(cabin)) {
    if (!box || typeof box !== 'object' || !('value' in box)) continue;
    const mine = here[k];
    if (mine && mine.value !== null) {
      need(mine.unit === box.unit, `${locationId}.${k} 的單位是 ${mine.unit}，站內平均是 ${box.unit}：不換`);
      cabin[k] = {
        value: mine.value, unit: mine.unit, kind: mine.kind === 'spec' ? 'assumed' : mine.kind, sourceIds: [...mine.sourceIds], // env 的 kind 沒有 spec，規格在那邊叫 assumed
        ...(mine.period && { period: { ...mine.period } }),
        note: { zh: `${locationId} 自己的值。${mine.note.zh}${mine.when ? `（${mine.when.zh}）` : ''}`, en: `Value for ${locationId}. ${mine.note.en}${mine.when ? ` (${mine.when.en})` : ''}` },
      };
      mine.sourceIds.forEach(i => used.add(i));
    } else if (!(split && SPLIT.includes(k))) box.note = { zh: `${box.note?.zh ?? ''}${SAME.zh}`, en: `${box.note?.en ?? ''} ${SAME.en}`.trim() };
  }
  if (split) {
    const g = cabin.doseGcrPerDay, gcr = Math.min(g.value, dose.value), ids = [...new Set([...g.sourceIds, ...dose.sourceIds, ...field.doseSplit.sourceIds])];
    const why = field.doseSplit.note, total = round(dose.value);
    need(SPLIT.every(k => cabin[k].unit === dose.unit), `env 的 ${SPLIT.join('、')} 單位跟 ${dose.unit} 不同：不拆`);
    cabin.doseGcrPerDay = { value: gcr, unit: g.unit, kind: 'derived', sourceIds: ids, note: { zh: `${locationId}：沿用站內平均的銀河宇宙射線那一份 ${round(g.value)}，不超過這個位置的總劑量 ${total}。${why.zh}`, en: `${locationId}: keeps the station-average galactic cosmic ray part ${round(g.value)}, capped at this location's total ${total}. ${why.en}` } };
    cabin.doseSaaPerDay = { value: dose.value - gcr, unit: cabin.doseSaaPerDay.unit, kind: 'derived', sourceIds: ids, note: { zh: `${locationId}：這個位置的總劑量 ${total} 減掉銀河宇宙射線那一份。${why.zh}`, en: `${locationId}: this location's total ${total} minus the galactic cosmic ray part. ${why.en}` } };
    ids.forEach(i => used.add(i));
  }
  for (const id of used) {
    const s = field.sources.find(x => x.id === id);
    if (!s) continue; // env 自己的出處（例如站內平均的 osdr-eda）
    const old = env.sources.find(x => x.id === id);
    if (old) need(old.url === s.url, `出處 ${id} 跟 env.json 裡同代號的不是同一份`);
    else env.sources.push(structuredClone(s));
  }
  return env;
}

// 實驗室裡的實驗：放在哪裡（位置）、放什麼（候選配方）、放多久。很多個一起算，背景執行緒數照訪客裝置的核心數（pool.js）。不碰畫面。
// 位置的環境＝站內平均（data/env.json 的 cabin）蓋上這個位置自己量到的值（data/field.json）。這個位置自己沒有量到，就用它所在那一艙量到的，
// 而且寫明是借整艙的；那一艙也沒有，就是站內平均。設備有設定溫度的（冷凍櫃、恆溫櫃），溫度用設定值：那是規格，不是量測。
import { createPool, lanesFor } from './pool.js';
import { overlay, at } from './field.js';

/** 每一艙在 field.json 裡的代號（整艙的量測） */
export const FIELD_OF = Object.freeze({ kibo: 'JPM', jlp: 'JLP', columbus: 'COL', destiny: 'LAB', node1: 'NOD1', node2: 'NOD2', node3: 'NOD3', quest: 'A/L', beam: 'BEAM' });

const has = (field, id) => !!id && field.locations.some(l => l.id === id);
const doseAt = (field, id) => (has(field, id) ? at(field, id).dosePerDay : null);
const bi = (zh, en) => ({ zh, en });

/**
 * 一個位置的環境。place＝{ module, fieldId?：這個位置在 field.json 的代號, setC?：{ value（°C）, note{zh,en}, source? } }。
 * 回 { key, json（交給 loadEnv）, dose: { from: own|module|station, id, value, kind }, temp: { from: setpoint|station, value, kind } }
 */
export function placeEnv(envJson, field, place) {
  const own = has(field, place.fieldId) ? place.fieldId : null, mod = FIELD_OF[place.module] ?? null;
  const pick = [own, mod].find(id => doseAt(field, id)?.value != null) ?? null;
  const json = pick ? overlay(envJson, field, pick) : structuredClone(envJson), c = json.cabin;
  if (pick && pick !== own) c.dosePerDay.note = bi(`這個位置自己的值沒有查到，用的是整艙（${pick}）量到的。${c.dosePerDay.note.zh}`, `No value of its own was found for this spot; the whole-module value (${pick}) is used. ${c.dosePerDay.note.en}`);
  const dose = { from: pick ? (pick === own ? 'own' : 'module') : 'station', id: pick, value: c.dosePerDay.value, kind: c.dosePerDay.kind };
  let temp = { from: 'station', value: c.tempC.value, kind: c.tempC.kind };
  if (place.setC) {
    const s = place.setC; if (!Number.isFinite(s.value) || s.value < -250 || s.value > 250) throw new Error(`lab：設定溫度不對：${s.value}`);
    const src = s.source; if (src && !json.sources.some(x => x.id === src.id)) json.sources.push(structuredClone(src));
    c.tempC = { value: s.value, unit: '°C', kind: 'assumed', sourceIds: src ? [src.id] : [], note: s.note ?? bi('設備的設定溫度（規格），不是量測。', 'The unit’s set temperature (a specification), not a measurement.') };
    temp = { from: 'setpoint', value: s.value, kind: 'assumed' };
  }
  return { key: `${pick ?? 'station'}|${place.setC?.value ?? ''}`, json, dose, temp };
}

/** 背景執行緒回來的結果只留要用的（每個實驗的完整結果有幾百 KB，幾百個實驗會把記憶體吃光） */
export function slim(r) {
  return { plan: r.plan, t: r.t, remainingPct: r.remainingPct, tempC: r.tempC, final: r.final, daysToLimit: r.daysToLimit, limitingAxis: r.limitingAxis, events: r.events,
    thermal: { model: r.thermal.model, minC: r.thermal.minC, maxC: r.thermal.maxC, meanC: r.thermal.meanC, minutesToFreeze: r.thermal.minutesToFreeze },
    environment: { doseRatePerDay: r.environment.doseRatePerDay, tempC: r.environment.tempC }, ...(r.returnTrip && { returnTrip: r.returnTrip }), ...(r.uplink && { uplink: r.uplink }) }; // 有回程、有上行才多那一格
  // 2026-12-31 修：原本只留 returnTrip，上行那一格在這裡被丟掉，所以「掉最多的一段」與前人紀錄都看不到上行四段
}

/** 一列下載用的數據。x＝{ place, cand, days, result, env } */
export function rowOf(x) {
  const r = x.result, f = r?.final, p = r?.plan ?? x.plan, frozen = r ? !!r.events?.some(e => e.type === 'freeze') : null; // 還在算的：空著，不要寫 false
  const status = x.error ? 'error' : r ? 'done' : 'running';
  return {
    status,
    module: x.place.module ?? '', place: x.place.label?.en ?? x.place.part ?? '', where: r?.plan?.where ?? x.plan?.where ?? '', candidate: x.cand?.label?.en ?? '', days: x.days,
    remainingPct: f?.remainingPct ?? null, remainingGap: f && f.remainingPct == null ? (f.loss?.heatPct === null ? f.axes?.temperature : f.axes?.radiation)?.gap?.gapKind ?? null : null, verdict: f?.verdict ?? null, limitingAxis: r?.limitingAxis ?? null, daysToLimit: r?.daysToLimit ?? null, frozen,
    sealed: r ? p?.sealed ?? null : null, finish: r && p?.where === 'outside' ? p.finish ?? null : null, insulationMm: r && p?.where === 'outside' ? p.insulationMm ?? null : null,
    returnMode: r?.returnTrip?.mode ?? null, returnFlightH: r?.returnTrip?.flightHours ?? null, returnDeliveryH: r?.returnTrip?.deliveryHours ?? null, deliveryDay: r?.returnTrip?.deliveryDays ?? null,
    tempC: x.env?.temp?.value ?? r?.thermal?.meanC ?? null, tempFrom: x.env?.temp?.from ?? (r?.plan?.where === 'outside' ? 'thermal-model' : null),
    doseMGyPerDay: x.env?.dose?.value ?? r?.environment?.doseRatePerDay?.value ?? null, doseFrom: x.env?.dose?.from ?? null, doseId: x.env?.dose?.id ?? null,
    error: x.error ?? null,
  };
}
const COLS = ['status', 'module', 'place', 'where', 'candidate', 'days', 'remainingPct', 'remainingGap', 'verdict', 'limitingAxis', 'daysToLimit', 'frozen', 'sealed', 'finish', 'insulationMm', 'returnMode', 'returnFlightH', 'returnDeliveryH', 'deliveryDay', 'tempC', 'tempFrom', 'doseMGyPerDay', 'doseFrom', 'doseId', 'error'];
export const DAILY = ['status', 'module', 'place', 'candidate', 'setC', 'remainingGap', 'where', 'sealed', 'finish', 'insulationMm', 'returnMode', 'day', 'remainingPct', 'tempMeanC', 'tempMinC', 'tempMaxC'];
/** 每個時間點一列（長表），x＝{ place, cand, setC, result }：每個實驗從第 0 天到最後一天的含量與溫度 */
export function dailyRows(x) {
  const r = x.result; if (!r) return [{ status: x.error ? 'error' : 'running', module: x.place.module ?? '', place: x.place.label?.en ?? '', candidate: x.cand?.label?.en ?? '' }]; // 還在算的也要有一列，不然會以為沒放過這個實驗
  const p = r.plan ?? x.plan ?? {};
  const gap = r.final && r.final.remainingPct == null ? (r.final.loss?.heatPct === null ? r.final.axes?.temperature : r.final.axes?.radiation)?.gap?.gapKind ?? null : null;
  const base = { module: x.place.module ?? '', place: x.place.label?.en ?? '', candidate: x.cand?.label?.en ?? '', setC: x.setC?.value ?? null, remainingGap: gap,
    where: p.where ?? '', returnMode: p.returnTrip?.mode ?? null, sealed: p.sealed ?? null, finish: p.where === 'outside' ? p.finish ?? null : null, insulationMm: p.where === 'outside' ? p.insulationMm ?? null : null };
  return r.t.map((d, i) => ({ status: 'done', ...base, day: +d.toFixed(4), remainingPct: r.remainingPct[i], tempMeanC: r.tempC?.mean?.[i] ?? null, tempMinC: r.tempC?.min?.[i] ?? null, tempMaxC: r.tempC?.max?.[i] ?? null }));
}
/** 含量以外的終點，一個終點一列。ends＝endpointsFor() 的回傳值 */
export const ENDPOINT_COLS = ['endpoint', 'name', 'unit', 'direction', 'value', 'limit', 'limitSource', 'daysToLimit', 'grade', 'gapKind', 'neverMeasured', 'from', 'firstToFail', 'notes', 'why', 'sources'];
export function endpointRows(ends) {
  if (!ends || !Array.isArray(ends.table)) return [];
  const firstId = ends.first?.endpointId ?? null;
  return ends.table.map(r => ({
    endpoint: r.endpointId, name: r.name?.en ?? '', unit: r.unit ?? '', direction: r.direction ?? '',
    value: r.final, limit: r.limit, limitSource: r.limitSource ?? '', daysToLimit: r.daysToLimit, grade: r.grade,
    // 兩種缺口在下載的檔案裡也要分得開：neverMeasured 為 true 的那幾列是「公開資料確定沒人量過」，
    // 也就是還沒有人做過的量測；gapKind 是 notFound 的只是這次沒查到。合成一欄就分不出來了
    gapKind: r.gap?.gapKind ?? '', neverMeasured: r.gap ? r.gap.opportunity : '',
    from: r.from ?? '', firstToFail: firstId === null ? '' : r.endpointId === firstId,
    // 非摺不可的那幾句（規格線只能當參考、數字是換算出來的）：在畫面上排在摺疊區外面，下載的檔案裡也要有
    notes: (r.notes ?? []).map(n => n.text?.en ?? '').filter(Boolean).join(' | '),
    why: r.why?.en ?? '', sources: (r.sources ?? []).join(' | '),
  }));
}

/** CSV（Excel 打得開：開頭加 BOM，逗號與引號照規矩跳脫）。字串開頭是 = + - @ 的前面加 '：配方名是使用者自己取的，試算表會把它當公式跑 */
export function toCsv(rows, cols = COLS) {
  const cell = v => { if (v === null || v === undefined) return ''; const s = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return `\ufeff${cols.join(',')}\n${rows.map(r => cols.map(k => cell(r[k])).join(',')).join('\n')}\n`;
}

/**
 * 很多個實驗一起算。raw＝{ product, env, finishes }（原廠配方與環境的原始 JSON），field＝loadField() 的回傳值，make＝開一個背景執行緒。
 * run({ place, plan, pid, json }) 回 Promise<{ result, env }>：place.where 是 outside 的用艙外模型；其餘照位置的環境算。json＝候選配方的 product JSON（原廠的不用給）
 */
export function createLab({ raw, field, make, size }) {
  let pool = null, env0 = raw.env, init = raw, stopped = false;
  const products = new Map(), places = new Map(), envs = new Map(); // 每一條背景執行緒都要先收到這些；換環境或執行緒掛掉重開時照原樣重送
  function start() { // 背景執行緒是第一個實驗排進來才開的：光是看 3D 不用開
    pool = createPool(make, [{ init }, ...[...products].map(([id, json]) => ({ addProduct: { id, json } })), ...[...envs.values()].map(e => ({ addEnv: { key: e.key, json: e.json } }))], size);
    return pool;
  }
  const lanes = () => (stopped ? null : pool && !pool.dead ? pool : start()); // 有一條背景執行緒掛掉（例如網路斷了一下，import 沒抓到）：下一次排實驗時重開一池
  const keyOf = place => `${place.module}|${place.fieldId ?? ''}|${place.setC?.value ?? ''}`;
  function envOf(place) { // 位置的環境：同一個位置只算一次（算一次要複製一份 100 KB 的環境資料），算好的那一份也送給每一條背景執行緒
    const k = keyOf(place); if (envs.has(k)) return envs.get(k);
    places.set(k, place); const e = placeEnv(env0, field, place); envs.set(k, e); lanes()?.tell({ addEnv: { key: e.key, json: e.json } }); return e;
  }
  function run({ place, plan, pid = null, json = null }) {
    try {
      const p = lanes(); if (!p) throw new Error('lab：已經停了');
      if (pid && !products.has(pid)) { products.set(pid, json); p.tell({ addProduct: { id: pid, json } }); }
      const e = plan.where === 'outside' ? null : envOf(place);
      return p.run({ plan, productId: pid, envKey: e?.key ?? null, slim: true }).then(result => ({ result, env: e }));
    } catch (err) { return Promise.reject(err); } // 設定溫度不合理這種：回一個失敗的 Promise，不要在呼叫的地方炸開（整批排隊會停在那裡）
  }
  return {
    get size() { return pool?.size ?? size ?? lanesFor(); }, get busy() { return pool?.busy ?? 0; }, run, envOf, // 還沒開工就不要為了問「會開幾條」把執行緒開起來
    /** 環境換成新的（例如抓到最新的太空天氣）：舊的那幾條丟掉重開，配方與每個位置的環境照新環境重算後重送。
     *  重開而不是送 init：已經排隊的實驗會拿舊環境的代號去算，那時新的還沒送到（訊息是照順序處理的） */
    reset(next) {
      env0 = next.env; init = next; envs.clear(); for (const [k, place] of places) envs.set(k, placeEnv(env0, field, place));
      if (!pool) return; const left = pool.handover(); pool = stopped ? null : start();
      for (const j of left) (pool ? pool.run(j.msg) : Promise.reject(new Error('lab：已經停了'))).then(j.resolve, j.reject); // 排隊中的實驗照原樣重排，用新環境算
    },
    stop() { stopped = true; pool?.stop(); pool = null; },
  };
}

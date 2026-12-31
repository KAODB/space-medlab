// 前人的紀錄：別人把藥、液體與耗材送上太空時，在這一趟的哪一段改了什麼、為什麼。
// 配合 mission.js 切出來的段（up-ground、up-pad、up-ascent、up-stow、orbit、back-flight、back-ground）；
// 關卡代號配合 data/safety.json 的 gates。純資料查詢：不算東西、不碰畫面、不連網。

const bi = (zh, en) => ({ zh, en });
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = v => typeof v === 'string' && v.trim() !== '';
const isBi = v => isObj(v) && isText(v.zh) && isText(v.en);
const need = (ok, msg) => { if (!ok) throw new Error(`priorart：${msg}`); };
const freeze = v => (Array.isArray(v) ? Object.freeze(v.map(freeze)) : isObj(v) ? Object.freeze(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, freeze(x)]))) : v);

/** mission.js 切出來的七段。資料檔裡的 legs 只能用這幾個 */
export const LEGS = ['up-ground', 'up-pad', 'up-ascent', 'up-stow', 'orbit', 'back-flight', 'back-ground'];
/** 拆解表的限制代碼。X 是「其他」，原文要寫明是什麼 */
export const CODES = { F: bi('流體', 'Fluids'), T: bi('散熱', 'Heat rejection'), L: bi('發射負載', 'Launch loads'), R: bi('輻射', 'Radiation'), M: bi('材料安全', 'Materials safety'), B: bi('電池與電力', 'Batteries and power'), E: bi('電磁相容', 'Electromagnetic compatibility'), C: bi('封存', 'Containment'), O: bi('操作', 'Operations'), S: bi('耗材與保存', 'Consumables and storage'), D: bi('資料', 'Data'), V: bi('體積重量功耗', 'Volume, mass and power'), X: bi('其他', 'Other') };
/** 依據只有兩種，跟拆解表一樣：原文明寫、推論 */
export const BASIS = { stated: bi('原文明寫', 'Stated in the source'), inferred: bi('推論', 'Inferred') };

/**
 * 讀 data/priorart.json，逐格檢查。對不上就 throw 並說是哪一格——
 * 這一份是講給別人聽「前人怎麼做」的，一筆掛錯出處比留白還糟。
 */
export function loadPriorArt(json) {
  need(isObj(json) && json.schema === 'priorart/1', 'schema 要是 priorart/1');
  need(isBi(json.about), 'about 要是中英兩份');
  need(Array.isArray(json.sources) && json.sources.length, 'sources 要是非空陣列');
  const byId = new Map();
  for (const s of json.sources) {
    need(isText(s.id) && !byId.has(s.id), `出處代號重複或空白：${s.id}`);
    for (const k of ['type', 'org', 'title', 'url', 'fetchedAt', 'license', 'read']) need(isText(s[k]), `出處「${s.id}」少了 ${k}`);
    need(/^https?:\/\//.test(s.url), `出處「${s.id}」的網址不是 http(s)：${s.url}`);
    byId.set(s.id, s);
  }
  need(Array.isArray(json.entries) && json.entries.length, 'entries 要是非空陣列');
  const seen = new Set(), used = new Set();
  for (const e of json.entries) {
    need(isText(e.id) && !seen.has(e.id), `entry 代號重複或空白：${e.id}`); seen.add(e.id);
    need(isText(e.deviceId), `${e.id} 少了 deviceId`);
    for (const k of ['device', 'what', 'why', 'where']) need(isBi(e[k]), `${e.id} 的 ${k} 要是中英兩份`);
    need(Array.isArray(e.legs) && e.legs.length && e.legs.every(l => LEGS.includes(l)), `${e.id} 的 legs 要是 ${LEGS.join('、')} 裡的`);
    need(Array.isArray(e.codes) && e.codes.length && e.codes.every(c => c in CODES), `${e.id} 的 codes 有不認得的：${e.codes}`);
    need(e.basis in BASIS, `${e.id} 的 basis 要是 stated 或 inferred，收到 ${e.basis}`);
    need(byId.has(e.sourceId), `${e.id} 的出處「${e.sourceId}」不在 sources 裡`);
    need(Array.isArray(e.gates), `${e.id} 的 gates 要是陣列（沒有對應的關卡就空著）`);
    used.add(e.sourceId);
  }
  for (const id of byId.keys()) need(used.has(id), `出處「${id}」沒有任何一筆用到，刪掉或補一筆`);
  need(Array.isArray(json.gaps), 'gaps 要是陣列');
  for (const g of json.gaps) {
    need(isText(g.field), 'gaps 每一項要有 field');
    need(g.gapKind === 'unmeasured' || g.gapKind === 'notFound', `${g.field} 的 gapKind 要是 unmeasured 或 notFound`);
    need(isBi(g.why), `${g.field} 的 why 要是中英兩份`);
    need(!/缺數據|缺資料/.test(g.why.zh), `${g.field} 不可以寫「缺數據」，要寫是哪一種空與為什麼`);
  }
  return freeze({ ...json, sourceById: Object.fromEntries(byId) });
}

/** 一筆加上它的出處、代碼與依據的說法，給畫面直接用 */
const dress = (lib, e) => freeze({
  ...e,
  source: lib.sourceById[e.sourceId],
  codeNames: e.codes.map(c => ({ code: c, name: CODES[c] })),
  basisName: BASIS[e.basis],
});

/** 這一段前人做過什麼。legId 是 mission.js 的段代號；沒有就回空陣列 */
export function forLeg(lib, legId) {
  need(isObj(lib) && Array.isArray(lib.entries), 'forLeg 的第一個參數要是 loadPriorArt() 的回傳值');
  return freeze(lib.entries.filter(e => e.legs.includes(legId)).map(e => dress(lib, e)));
}

/** 這一關有誰做過。gateId 是 data/safety.json 的 gates 代號 */
export function forGate(lib, gateId) {
  need(isObj(lib) && Array.isArray(lib.entries), 'forGate 的第一個參數要是 loadPriorArt() 的回傳值');
  return freeze(lib.entries.filter(e => e.gates.includes(gateId)).map(e => dress(lib, e)));
}

/**
 * 一整趟：mission.js 的每一段配上前人的紀錄。
 * legs 是 missionLegs() 的回傳值；只回有紀錄的段，每一段附這一段掉了幾個百分點，
 * 掉最多的那一段排在最前面——先看最該看的那一段別人怎麼做。
 */
export function alongMission(lib, legs) {
  need(isObj(lib) && Array.isArray(lib.entries), 'alongMission 的第一個參數要是 loadPriorArt() 的回傳值');
  need(Array.isArray(legs), 'alongMission 的第二個參數要是 missionLegs() 的回傳值');
  return freeze(legs
    .map(s => ({ id: s.id, name: s.name, days: s.days, lostPct: s.lostPct, entries: forLeg(lib, s.id) }))
    .filter(s => s.entries.length)
    .sort((a, b) => (b.lostPct ?? 0) - (a.lostPct ?? 0)));
}

/** 這一趟一共提到幾件器材、幾筆紀錄、幾筆是推論的——報告開頭用一句話交代得出來 */
export function tally(sections) {
  need(Array.isArray(sections), 'tally 要吃 alongMission() 的回傳值');
  const all = sections.flatMap(s => s.entries);
  return freeze({
    entries: all.length,
    devices: new Set(all.map(e => e.deviceId)).size,
    inferred: all.filter(e => e.basis === 'inferred').length,
    legs: sections.length,
  });
}

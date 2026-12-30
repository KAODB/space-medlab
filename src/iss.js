// 太空站骨架模組：真的國際太空站美國軌道段（Destiny、歐洲 Columbus、日本 Kibo 三個實驗艙，加三個節點艙）有幾個機架位、
// 每個位置在哪一面牆、現在裝什麼、每個設施裡面有幾個槽位、能控制哪些環境。3D 版面與槽位系統照這份資料長出來。
// 純資料：不 import、不碰畫面，資料由呼叫端傳進來（data/iss.json）。
//
// 每個數字都是一格 { value, unit, kind, sourceIds, note }：
//   kind＝measured（量出來的）、spec（規格書或官方頁寫的）、derived（從別的數字算出來的，note 要寫出算式）。
//   查不到就是 value: null，不准填 0、不准拿相近設施的值頂替。null 一定要寫 gapKind 與 why：
//   gapKind 只有兩種——unmeasured（確認沒有人公開過，要附證據）、notFound（沒查到；沒把握一律用這個）。
// 機架誰裝在哪裡會變：每個位置的 occupant 都寫 asOf（資料日期）與 mayHaveChanged；舊的狀態放在 history。
const CELL_KINDS = ['measured', 'spec', 'derived'];
const GAP_KINDS = ['unmeasured', 'notFound'];
const RACK_KINDS = ['payload', 'system', 'stowage', 'empty'];     // empty＝那一格沒有機架（官方圖寫 No Rack）
const FACILITY_KINDS = ['payload', 'system', 'stowage'];
const FACILITY_GAP_FIELDS = ['slots', 'environment', 'experimentTypes'];
const SOURCE_TYPES = ['literature', 'web'];
const MODULE_KINDS = ['lab', 'node'];
const FACES = ['O', 'D', 'P', 'S', 'F', 'A'];                        // 頂、底、左舷、右舷、前、後（太空站的位置代碼用的字母）
const MAX_QUOTE_WORDS = 30, MAX_QUOTE_CHARS = 300;                   // 文獻引文：一句、不超過 30 個英文字；日文原文沒有空格，另外限字數

const fail = msg => { throw new Error(`iss：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = x => isText(x?.zh) && isText(x?.en) && !/[\u3400-\u9fff]/.test(x.en); // 英文說明不能夾中文
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isDate = s => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/.test(s); // 2014-05 或 2014-05-01
const isTime = s => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const isCell = o => isObj(o) && ('value' in o || 'unit' in o);

/** 一格數字的規矩。每一條都對應派工單的一條鐵律，違反就丟錯 */
function checkCell(c, where, ids) {
  need(CELL_KINDS.includes(c.kind), `${where} 的 kind 要是 ${CELL_KINDS.join('、')}，收到 ${c.kind}`);
  need(isText(c.unit), `${where} 缺 unit`);
  const v = c.value;
  need(v === null || Number.isFinite(v) || typeof v === 'boolean' || isText(v), `${where} 的 value 要是數字、真假、文字或 null，收到 ${v}`);
  need(typeof v !== 'boolean' || c.unit === 'bool', `${where} 是真假值，unit 要寫 bool`);
  need(typeof v !== 'string' || c.unit === 'text', `${where} 是文字，unit 要寫 text`);
  need(Array.isArray(c.sourceIds) && c.sourceIds.every(i => ids.has(i)), `${where} 的 sourceIds 對不到 sources：${c.sourceIds}`);
  need(isBi(c.note), `${where} 缺中文或英文說明（英文說明不能夾中文）`);
  if (v === null) {
    need(GAP_KINDS.includes(c.gapKind), `${where} 是空的，gapKind 只能是 ${GAP_KINDS.join(' 或 ')}，收到 ${c.gapKind}`);
    need(isBi(c.why), `${where} 是空的，要用中英文寫 why`);
    need(c.gapKind !== 'unmeasured' || c.sourceIds.length > 0, `${where} 標 unmeasured（確認沒人公開）要附證據的出處`);
  } else {
    need(!('gapKind' in c) && !('why' in c), `${where} 有數字，不該有 gapKind 或 why`);
    need(c.sourceIds.length > 0, `${where} 有數字卻沒有出處`);
  }
  need(v !== 0 || isBi(c.zeroReason), `${where} 是 0，要寫 zeroReason 說明為什麼是 0`);
  need(c.kind !== 'derived' || v === null || (/[=＝]/.test(c.note.zh) && c.note.en.includes('=')), `${where} 是推算的，note 要寫出算式（含等號）`);
}

/** 位置上的一筆「誰裝在這裡」。occupant 與 history 用同一套規矩 */
function checkStay(o, where, ids, facs, kind) {
  need(isObj(o), `${where} 不是物件`);
  need(isDate(o.asOf), `${where} 的 asOf 要是 YYYY-MM 或 YYYY-MM-DD，收到 ${o.asOf}`);
  need(Array.isArray(o.sourceIds) && o.sourceIds.length > 0 && o.sourceIds.every(i => ids.has(i)), `${where} 的 sourceIds 是空的或對不到 sources`);
  need(isBi(o.note), `${where} 缺中文或英文說明`);
  need(o.rackTag === null || isText(o.rackTag), `${where} 的 rackTag（機架編號，如 ER-2）要是文字或 null`);
  if (o.facilityId === null) {
    need(kind === 'empty' || (GAP_KINDS.includes(o.gapKind) && isBi(o.why)), `${where} 沒有設施，gapKind 只能是 ${GAP_KINDS.join(' 或 ')}，而且要寫 why`);
  } else {
    const f = facs.get(o.facilityId);
    need(f, `${where} 的 facilityId 在 facilities 裡找不到：${o.facilityId}`);
    need(f.kind === kind, `${where} 是 ${kind} 位置，卻放了 ${f.kind} 設施 ${o.facilityId}`);
    need(!('gapKind' in o), `${where} 有設施，不該有 gapKind`);
  }
}

// ── 資料 ──
const loaded = new WeakSet();
const check = lib => { need(loaded.has(lib), '第一個參數要是 loadIss() 的回傳值'); return lib; };

export function loadIss(json) {
  need(isObj(json), '資料不是物件');
  const e = structuredClone(json);
  need(e.schema === 'iss/1', `schema 要是 iss/1，收到 ${e.schema}`);
  need(isBi(e.what) && isBi(e.occupancyNote), '缺 what 或 occupancyNote 的中英文說明');
  need(isTime(e.fetchedAt), 'fetchedAt 不是 UTC 時間（YYYY-MM-DDTHH:MM:SSZ）');

  // 出處
  need(Array.isArray(e.sources) && e.sources.length > 0, 'sources 是空的');
  const ids = new Set();
  for (const s of e.sources) {
    need(isText(s.id) && !ids.has(s.id), `sources 的代號空白或重複：${s.id}`); ids.add(s.id);
    need(SOURCE_TYPES.includes(s.type), `sources 的 ${s.id} type 要是 ${SOURCE_TYPES.join(' 或 ')}`);
    need(isText(s.org) && isText(s.title) && /^https:\/\//.test(s.url) && isText(s.license) && isTime(s.fetchedAt), `sources 的 ${s.id} 缺機構、標題、https 網址、授權或抓取時間`);
    need(s.type !== 'literature' || (isText(s.quote) && isText(s.quoteLocation)), `sources 的 ${s.id} 是文獻，缺原文 quote 或位置 quoteLocation`);
    if ('quote' in s) need(isText(s.quote) && s.quote.trim().split(/\s+/).length <= MAX_QUOTE_WORDS && s.quote.length <= MAX_QUOTE_CHARS, `sources 的 ${s.id} 引文要是一句、不超過 ${MAX_QUOTE_WORDS} 個字`);
  }

  // 每一格數字（sources 以外，不管藏多深）
  (function walk(o, path) {
    if (!o || typeof o !== 'object') return;
    if (isCell(o)) return checkCell(o, path, ids);
    for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k);
  })({ ...e, sources: null }, '');
  need(isObj(e.ispr) && ['height', 'width', 'depthUpper', 'externalVolume', 'payloadMass'].every(k => isCell(e.ispr[k])), 'ispr 缺標準機架的外形尺寸、體積或酬載質量');

  // 設施
  need(Array.isArray(e.facilities) && e.facilities.length > 0, 'facilities 是空的');
  const facs = new Map();
  for (const f of e.facilities) {
    const at = `facilities.${f.id}`;
    need(isText(f.id) && !facs.has(f.id), `facilities 的代號空白或重複：${f.id}`); facs.set(f.id, f);
    need(FACILITY_KINDS.includes(f.kind), `${at} 的 kind 要是 ${FACILITY_KINDS.join('、')}`);
    need(isBi(f.name) && isBi(f.purpose), `${at} 缺中英文名稱或用途`);
    need(Array.isArray(f.sourceIds) && f.sourceIds.length > 0 && f.sourceIds.every(i => ids.has(i)), `${at} 的 sourceIds 是空的或對不到 sources`);
    need(Array.isArray(f.slots) && isObj(f.environment), `${at} 要有 slots 陣列與 environment 物件（沒有就給空的）`);
    const slotIds = new Set();
    for (const s of f.slots) {
      need(isText(s.id) && !slotIds.has(s.id) && isBi(s.name) && isCell(s.count), `${at} 的槽位 ${s.id} 代號重複、缺名稱，或缺 count`); slotIds.add(s.id);
    }
    need(Object.values(f.environment).every(isCell), `${at}.environment 裡每一項都要是一格數字`);
    need(f.experimentTypes === undefined || (Array.isArray(f.experimentTypes) && f.experimentTypes.every(isBi)), `${at}.experimentTypes 要是中英文陣列`);
    // 槽位、環境、實驗類型查不到時不能只留空：要在 gaps 寫是哪一項、gapKind 與 why（實驗設施才要求；系統架與置物架本來就不放實驗）
    need(f.gaps === undefined || (Array.isArray(f.gaps) && f.gaps.every(g => FACILITY_GAP_FIELDS.includes(g.field) && GAP_KINDS.includes(g.gapKind) && isBi(g.why))), `${at}.gaps 每一項要寫 field（${FACILITY_GAP_FIELDS.join('、')}）、gapKind（${GAP_KINDS.join(' 或 ')}）與中英文 why`);
    if (f.kind === 'payload') {
      const has = { slots: f.slots.length > 0, environment: Object.keys(f.environment).length > 0, experimentTypes: f.experimentTypes?.length > 0 };
      for (const k of FACILITY_GAP_FIELDS) need(has[k] || f.gaps?.some(g => g.field === k), `${at} 沒有 ${k}，要在 gaps 寫為什麼是空的`);
    }
  }

  // 艙與機架位
  need(Array.isArray(e.modules) && e.modules.length > 0, 'modules 是空的');
  const modIds = new Set(), prefixes = new Set(), codes = new Set();
  for (const m of e.modules) {
    const at = `modules.${m.id}`;
    need(isText(m.id) && !modIds.has(m.id), `modules 的代號空白或重複：${m.id}`); modIds.add(m.id);
    need(MODULE_KINDS.includes(m.kind) && isBi(m.name), `${at} 的 kind 要是 ${MODULE_KINDS.join(' 或 ')}，而且要有中英文名稱`);
    need(m.note === undefined || isBi(m.note), `${at}.note 要是中英文說明`);
    need(/^[A-Z]{3}\d$/.test(m.codePrefix) && !prefixes.has(m.codePrefix), `${at} 的 codePrefix 要像 LAB1，且不能重複`); prefixes.add(m.codePrefix);
    need(Array.isArray(m.faces) && m.faces.length > 0 && m.faces.every(x => FACES.includes(x)), `${at} 的 faces 要是 ${FACES.join('')} 裡的字母`);
    for (const k of ['length', 'diameter', 'rackPositions', ...(m.kind === 'lab' ? ['volume', 'researchRackSites'] : ['experimentRacks'])]) need(isCell(m[k]), `${at} 缺 ${k}`);
    need(Array.isArray(m.positions), `${at} 缺 positions`);
    need(m.rackPositions.value === m.positions.length, `${at} 的機架位數 ${m.rackPositions.value} 跟列出來的 ${m.positions.length} 個位置對不起來`);
    const re = new RegExp(`^${m.codePrefix}([${m.faces.join('')}])([1-9])$`);
    for (const p of m.positions) {
      const pat = `${at}.${p.code}`, hit = re.exec(p.code);
      need(hit && !codes.has(p.code), `${pat} 的代碼不合 ${m.codePrefix}＋面＋第幾格，或重複`); codes.add(p.code);
      need(p.face === hit[1] && p.bay === Number(hit[2]), `${pat} 的 face／bay 跟代碼對不起來`);
      need(RACK_KINDS.includes(p.kind), `${pat} 的 kind 要是 ${RACK_KINDS.join('、')}`);
      need(p.label2014 === undefined || isText(p.label2014), `${pat}.label2014（2014 年配置圖上的標籤）要是文字`);
      checkStay(p.occupant, `${pat}.occupant`, ids, facs, p.kind);
      need(typeof p.occupant.mayHaveChanged === 'boolean', `${pat}.occupant 要寫 mayHaveChanged（true／false）`);
      need(Array.isArray(p.history), `${pat} 缺 history（沒有就給空陣列）`);
      p.history.forEach((h, i) => {
        need(RACK_KINDS.includes(h.kind), `${pat}.history[${i}] 的 kind 不對`);
        checkStay(h, `${pat}.history[${i}]`, ids, facs, h.kind);
        need(h.asOf <= (p.history[i + 1]?.asOf ?? p.occupant.asOf), `${pat}.history 要由舊到新，而且不能比 occupant 新`);
      });
      need(p.contents === undefined || (Array.isArray(p.contents) && p.contents.every(c => isBi(c.name) && isDate(c.asOf) && c.sourceIds?.length > 0 && c.sourceIds.every(i => ids.has(i)))), `${pat}.contents 每一項要有中英文名稱、asOf 與出處`);
    }
    if (m.kind === 'node') need(m.experimentRacks.value === m.positions.filter(p => p.kind === 'payload').length, `${at} 的 experimentRacks 跟 payload 位置數對不起來`);
  }
  loaded.add(freeze(e));
  return e;
}

// ── 查詢 ──
/** 所有艙（實驗艙在前、節點艙在後，照資料的順序） */
export const modules = lib => check(lib).modules;

/** 某個艙的全部機架位（含系統架與置物架，牆上每一格都點得到） */
export function racksOf(lib, moduleId) {
  const m = check(lib).modules.find(x => x.id === moduleId);
  need(m, `沒有這個艙：${moduleId}`);
  return m.positions;
}

/** 一個設施（EXPRESS 架、手套箱、冷凍庫……）的完整資料 */
export function facility(lib, id) {
  const f = check(lib).facilities.find(x => x.id === id);
  need(f, `沒有這個設施：${id}`);
  return f;
}

/** 一個設施裡面的槽位（置物櫃位、抽屜、杜瓦瓶、工作艙……）。空陣列＝沒查到或不放實驗，原因看 facility().gaps */
export const slotsOf = (lib, facilityId) => facility(lib, facilityId).slots;

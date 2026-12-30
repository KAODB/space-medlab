// 「這東西帶得上去嗎」的安全審查關卡。把公開文件裡寫的幾道關卡（毒性等級 THL 要包幾層密封、可燃性、payload safety review 的四個階段、
// 壓力容器與功能性尖銳物、電池）攤成一張逐條的檢查表。純計算：不碰畫面、不連網，資料全在 data/safety.json。
//
// 這不是法律意見，也不是「過得了」的保證。這裡只講公開文件裡寫了什麼關卡、你填進來的東西落在哪一邊。真正的等級是 NASA 的 SME 給的
// （毒性等級由 JSC 毒理與環境化學組、可燃性等級由 JSC 材料與製程部，寫在那件硬體的 HMST 上），密封層數最後由 ISRP 判。
//
// 規矩照 data/ops.json 與 src/ops.js：每個數字有 unit、kind 與 sourceIds；查不到的是 null，附 gapKind 與中英文 why
// （unmeasured 要附證明沒公開的出處——這份資料裡只有 JSC 20584 的表格自己印「Not Set」那兩格算數；沒把握一律 notFound），不湊。
// 每一條關卡另外要有 quotes：原文、在哪一頁、出自哪一筆出處。
//
// 檢查表的三種結果：ok === true 是「公開文件在這裡沒有擋你」，ok === false 是「踩到文件裡寫明的關卡」，
// ok === null 是「判不出來」，一定附 gapKind 與 why。null 不當成過，也不當成不過。

const KINDS = ['official', 'measured', 'reported', 'derived'];
const GAPS = ['unmeasured', 'notFound'];
const TOPICS = ['toxicity', 'flammability', 'review', 'pressure', 'sharps', 'battery', 'declare'];
// 程式會逐條算的關卡。資料檔少一條就載不進來：關卡的文字與出處都在資料檔，不寫死在程式裡
const GATES = ['hmst-declare', 'thl-habitable', 'thl-containment', 'voc-restricted', 'fhl-quantity',
  'test1-materials', 'offgas-test7', 'pressure-class', 'sharps-disclose', 'battery-approval', 'review-phases'];
const PHASES = ['0', 'I', 'II', 'III'];
const INPUT = ['parts', 'thl', 'volumeMl', 'container', 'sealed', 'sharps', 'pressurePsia', 'storedEnergyJ',
  'battery', 'levelsOfContainment', 'materialsPassTest1', 'reviewsDone'];
// 一味成分吃得下的欄位。前六個就是 src/mix.js 的成分格式（mix.active 與 mix.others 可以直接倒進來），後三個是這支自己要的
const PART = ['name', 'mgPerMl', 'role', 'cid', 'mw', 'd', 'cas', 'flammable', 'flashPointC', 'flammableMl'];
const CONTAINERS = ['vial', 'pen', 'syringe', 'autoinjector', 'bag', 'other'];
const SHARP_CONTAINERS = ['pen', 'syringe', 'autoinjector'];           // 這幾種容器本身通常帶針，sharps 沒填時 why 會提一句
const FT_LB = 1.3558179483314004;                                      // 1 ft·lbf 幾焦耳

const fail = msg => { throw new Error(`safety：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = b => isText(b?.zh) && isText(b?.en) && !/[\u3400-\u9fff]/.test(b.en);   // 英文說明不能夾中文
const isDate = x => isText(x) && /^\d{4}(-\d{2}(-\d{2}(T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})?)?)?)?$/.test(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isCell = o => isObj(o) && 'value' in o && 'unit' in o;
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isBool = x => x === true || x === false;
const bi = (zh, en) => ({ zh, en });
const uniq = a => [...new Set(a)];
const extra = (o, keys) => Object.keys(o).filter(k => !keys.includes(k));
const up = a => a.every((x, i) => i === 0 || x > a[i - 1]);             // 由小到大
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const loaded = new WeakSet();                                          // loadSafety() 的回傳值
const ctx = lib => { if (!loaded.has(lib)) fail('第一個參數要是 loadSafety() 的回傳值'); return lib; };
/** 名字一律這樣正規化之後才比對：小寫、非英數字換成一個空格。只做完全比對，不做模糊比對（理由見 src/salt.js 開頭） */
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const words = s => norm(s).split(' ').filter(Boolean);
const list = (a, sep = '、') => a.join(sep);

// 一格數字的規矩（跟 src/ops.js 同一套），路徑只拿來寫錯誤訊息
function checkCell(c, path, ids) {
  need(isText(c.unit) && Array.isArray(c.sourceIds) && c.sourceIds.every(i => ids.has(i)), `${path} 缺 unit，或 sourceIds 對不到出處`);
  need(isBi(c.note), `${path} 缺中文或英文說明（英文不能夾中文）`);
  if (c.value === null) {
    need(GAPS.includes(c.gapKind) && isBi(c.why), `${path} 是 null，gapKind 要是 ${list(GAPS, ' 或 ')}，也要有中英文 why`);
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
 * 檢查並凍結 data/safety.json 的內容。不需要別的資料檔。
 * @returns {object} 凍結過的副本，之後的函式只收這個
 */
export function loadSafety(json) {
  need(isObj(json), '資料不是物件');
  const o = structuredClone(json);
  need(o.schema === 'safety/1', `schema 要是 safety/1，收到 ${o.schema}`);
  need(isDate(o.fetchedAt) && isBi(o.about), 'fetchedAt 不是時間，或缺中英文 about');
  need(Array.isArray(o.sources) && o.sources.length > 0, 'sources 是空的');
  const ids = new Set();
  for (const s of o.sources) {
    need(isText(s.id) && !ids.has(s.id), `sources 的代號空白或重複：${s.id}`); ids.add(s.id);
    need(isText(s.type) && isText(s.org) && isText(s.title) && /^https?:\/\//.test(s.url ?? '') && isText(s.license) && isDate(s.fetchedAt),
      `sources 的 ${s.id} 缺類型、機構、標題、網址、授權或抓取時間`);
    need(['published', 'updated'].every(k => !(k in s) || isDate(s[k])), `sources 的 ${s.id} 的日期格式不對`);
    need(s.type !== 'literature' || (isText(s.quote) && isText(s.quoteLocation)), `sources 的 ${s.id} 是文獻，缺原文或位置`);
  }
  (function walk(x, path) {
    if (!x || typeof x !== 'object') return;
    if ('kind' in x || isCell(x)) return checkCell(x, path, ids);
    for (const [k, v] of Object.entries(x)) walk(v, path ? `${path}.${k}` : k);
  })({ ...o, sources: null }, '');

  // ── 關卡：每一條都要有中英文的名稱、問題與「公開文件裡寫的」，加上原文引述 ──
  need(isObj(o.gates), 'gates 不是物件');
  for (const id of GATES) need(Object.hasOwn(o.gates, id), `gates 少了程式要用的 ${id}`);
  for (const [id, g] of Object.entries(o.gates)) {
    need(TOPICS.includes(g.topic), `gates.${id}.topic 要是 ${list(TOPICS, '、')}，收到 ${g.topic}`);
    need(isBi(g.name) && isBi(g.ask) && isBi(g.says), `gates.${id} 缺中英文的 name、ask 或 says`);
    need(Array.isArray(g.sourceIds) && g.sourceIds.length > 0 && g.sourceIds.every(i => ids.has(i)), `gates.${id} 沒有出處，或 sourceIds 對不到`);
    need(Array.isArray(g.quotes) && g.quotes.length > 0, `gates.${id} 沒有原文引述`);
    g.quotes.forEach((q, i) => {
      need(isText(q.text) && isText(q.where) && ids.has(q.sourceId), `gates.${id}.quotes[${i}] 缺原文、位置，或 sourceId 對不到出處`);
      need(g.sourceIds.includes(q.sourceId), `gates.${id}.quotes[${i}] 的出處 ${q.sourceId} 不在這一條的 sourceIds 裡`);
      need(q.text.trim().split(/\s+/).length <= 45, `gates.${id}.quotes[${i}] 的原文超過 45 個英文字`);
      need(!/[\u3400-\u9fff]/.test(q.text), `gates.${id}.quotes[${i}] 的原文夾了中文，不是原文`);
    });
  }

  // ── 毒性等級：五級，各自的嚴重度、描述、要幾層密封 ──
  need(Array.isArray(o.thl) && o.thl.length === 5, 'thl 要有 0 到 4 五級');
  o.thl.forEach((t, i) => {
    need(t.level === i && isText(t.severity) && isBi(t.desc), `thl[${i}] 的 level 要是 ${i}，也要有 severity 與中英文 desc`);
    need(isCell(t.containment) && t.containment.unit === 'LoC/C' && Number.isInteger(t.containment.value) && t.containment.value >= 1 && t.containment.value <= 3,
      `thl[${i}].containment 要是 1 到 3 層（單位 LoC/C）`);
    for (const k of ['programApproval', 'inHabitableVolume']) need(isCell(t[k]) && t[k].unit === 'bool' && isBool(t[k].value), `thl[${i}].${k} 要是 true 或 false（單位 bool）`);
  });
  need(isCell(o.thlPerIngredient) && o.thlPerIngredient.value === null, 'thlPerIngredient 要是一格 null：一味成分自己沒有公開的 THL');

  // ── 可燃性等級：閃火點分段 × 體積界線 ──
  const f = o.fhl;
  need(isObj(f) && isCell(f.flashPointEdgesC) && Array.isArray(f.flashPointEdgesC.value) && f.flashPointEdgesC.value.every(isNum) && up(f.flashPointEdgesC.value) && f.flashPointEdgesC.unit === '°C',
    'fhl.flashPointEdgesC 要是由小到大的閃火點界線（°C）');
  need(Array.isArray(f.bands) && f.bands.length === f.flashPointEdgesC.value.length + 1, 'fhl.bands 的段數要比閃火點界線多一段');
  f.bands.forEach((b, i) => {
    need(isText(b.id) && isBi(b.label), `fhl.bands[${i}] 缺代號或中英文名稱`);
    const e = b.volumeEdgesMl;
    need(isCell(e) && e.unit === 'mL' && Array.isArray(e.value) && e.value.length > 0 && e.value.every(v => isNum(v) && v > 0) && up(e.value),
      `fhl.bands[${i}].volumeEdgesMl 要是由小到大的正數（mL）`);
    need(Array.isArray(b.levels) && b.levels.length === e.value.length + 1 && b.levels.every(Number.isInteger) && up(b.levels) && b.levels[0] === 0,
      `fhl.bands[${i}].levels 要從 0 開始、由小到大，而且比體積界線多一個`);
  });
  need(isCell(f.threeLoCFrom) && f.threeLoCFrom.unit === 'FHL' && Number.isInteger(f.threeLoCFrom.value), 'fhl.threeLoCFrom 要是一個 FHL 等級');

  need(isObj(o.test1) && ['burnMaxCm', 'specimens', 'specimenSizeCm', 'debrisTransfer'].every(k => isCell(o.test1[k])), 'test1 少了 burnMaxCm、specimens、specimenSizeCm 或 debrisTransfer');
  need(Array.isArray(o.pressure) && o.pressure.length > 0 && o.pressure.every(p => isText(p.id) && isBi(p.name) && isCell(p.maxPsia) && p.maxPsia.unit === 'psia'),
    'pressure 每一類要有代號、中英文名稱與 maxPsia（psia）');
  need(up(o.pressure.map(p => p.maxPsia.value)), 'pressure 要由小到大排');
  need(isObj(o.highPressure) && o.highPressure.psia?.unit === 'psia' && o.highPressure.energyJ?.unit === 'J' && o.highPressure.energyFtLb?.unit === 'ft·lbf',
    'highPressure 要有 psia、energyJ 與 energyFtLb');
  need(Math.abs(o.highPressure.energyFtLb.value * FT_LB - o.highPressure.energyJ.value) < 20,
    `highPressure 的 ${o.highPressure.energyFtLb.value} ft·lbf 換算成焦耳跟 energyJ 對不起來`);

  // ── 水溶性揮發性有機物：文件點名的那幾個，加上「可能是那一類、但文件沒點名」的字 ──
  need(isObj(o.voc) && Array.isArray(o.voc.named) && o.voc.named.length > 0 && o.voc.named.every(isText), 'voc.named 是空的');
  need(Array.isArray(o.voc.watchTokens) && o.voc.watchTokens.length > 0 && o.voc.watchTokens.every(t => isText(t) && words(t).length === 1),
    'voc.watchTokens 要是單一個字（例如 alcohol、glycol、ketone）');
  need(isCell(o.voc.perDayG) && o.voc.perDayG.unit === 'g/day', 'voc.perDayG 要有單位 g/day');

  // ── 化學品：名稱變體不准兩味撞在一起 ──
  need(Array.isArray(o.chemicals) && o.chemicals.length > 0, 'chemicals 是空的');
  const seen = new Map();
  for (const c of o.chemicals) {
    need(isText(c.id) && isBi(c.name) && Array.isArray(c.aliases) && c.aliases.length > 0, `chemicals.${c.id} 缺代號、中英文名稱或 aliases`);
    need(/^\d{2,7}-\d{2}-\d$/.test(c.cas ?? ''), `chemicals.${c.id} 的 CAS 號格式不對：${c.cas}`);
    need(isCell(c.vocRestricted) && c.vocRestricted.unit === 'bool' && isBool(c.vocRestricted.value), `chemicals.${c.id}.vocRestricted 要是 true 或 false`);
    for (const a of c.aliases) {
      const k = norm(a);
      need(k !== '', `chemicals.${c.id} 的別名「${a}」正規化之後是空的`);
      need(!seen.has(k), `別名「${a}」同時指到 ${seen.get(k)} 與 ${c.id}，分不出來`);
      seen.set(k, c.id);
    }
  }

  // ── 審查階段 ──
  need(Array.isArray(o.phases) && o.phases.length === PHASES.length, `phases 要有 ${list(PHASES, '、')} 四個階段`);
  o.phases.forEach((p, i) => {
    need(p.id === PHASES[i] && isBi(p.name) && isBi(p.when), `phases[${i}] 的代號要是 ${PHASES[i]}，也要有中英文 name 與 when`);
    need(isCell(p.required) && p.required.unit === 'bool' && isBool(p.required.value), `phases[${i}].required 要是 true 或 false`);
    need(Array.isArray(p.gives?.zh) && Array.isArray(p.gives?.en) && p.gives.zh.length === p.gives.en.length && p.gives.zh.length > 0
      && p.gives.zh.every(isText) && p.gives.en.every(x => isText(x) && !/[\u3400-\u9fff]/.test(x)),
      `phases[${i}].gives 的中英文要一樣多、都不能空（英文不能夾中文）`);
  });
  need(isObj(o.schedule) && ['dataLeadDays', 'kscCompleteDays', 'groundChangeReviewDays', 'phaseDurationDays'].every(k => isCell(o.schedule[k]) && o.schedule[k].unit === 'd'),
    'schedule 少了 dataLeadDays、kscCompleteDays、groundChangeReviewDays 或 phaseDurationDays（單位 d）');

  loaded.add(freeze(o));
  return o;
}

/** 結果裡的出處代號 → 那一筆出處 */
export function sourceOf(lib, id) {
  ctx(lib);
  return lib.sources.find(s => s.id === id) ?? fail(`沒有這個出處：${id}`);
}

/** 毒性等級第幾級那一列（0 到 4）。level 不在範圍內就丟錯，不回 undefined */
export function thlOf(lib, level) {
  ctx(lib);
  need(Number.isInteger(level) && level >= 0 && level <= 4, `毒性等級要是 0 到 4 的整數，收到 ${level}`);
  return lib.thl[level];
}

/**
 * 一個閃火點、一個體積落在可燃性等級第幾級。照 SSP 51721 的 FHL 表走：
 * 先用閃火點挑一段，再用體積在那一段裡往上走。段裡最後一條界線是「超過」才跳（原文寫 >），其餘界線是「達到」就跳（原文的區間在界線上重疊，取較高的那一級）。
 * @returns {{fhl:number, band:string, label:object, onEdge:boolean, capped:boolean, formula:object, sourceIds:string[]}}
 *   onEdge：體積剛好落在表上兩列的交界，回的是較高的那一級。capped：這一段的表格只排到這一級（閃火點高於 148 °C 那一段只排到 FHL 2）。
 */
export function fhlOf(lib, flashPointC, volumeMl) {
  ctx(lib);
  need(isNum(flashPointC), `閃火點要是數字，收到 ${flashPointC}`);
  need(isNum(volumeMl) && volumeMl > 0, `體積要大於 0，收到 ${volumeMl}`);
  const edges = lib.fhl.flashPointEdgesC.value;
  const bi_ = edges.findIndex(e => flashPointC < e), band = lib.fhl.bands[bi_ === -1 ? edges.length : bi_];
  const ve = band.volumeEdgesMl.value;
  let i = 0, onEdge = false;
  while (i < ve.length) {
    const last = i === ve.length - 1;
    if (last ? volumeMl > ve[i] : volumeMl >= ve[i]) { if (!last && volumeMl === ve[i]) onEdge = true; i++; } else break;
  }
  const fhl = band.levels[i], capped = i === ve.length && fhl < 4;
  return freeze({
    fhl, band: band.id, label: band.label, onEdge, capped,
    formula: bi(`閃火點 ${flashPointC} °C 落在「${band.label.zh}」這一段，${volumeMl} 毫升在這一段是 FHL ${fhl}`
      + (onEdge ? `（${volumeMl} 毫升剛好是表上兩列的交界，取較高的這一級）` : '')
      + (capped ? '（這一段的表格只排到這一級）' : ''),
      `A flash point of ${flashPointC} degC falls in the band "${band.label.en}", where ${volumeMl} mL is FHL ${fhl}`
      + (onEdge ? ` (${volumeMl} mL sits exactly on the edge between two rows of the table; the higher level is taken)` : '')
      + (capped ? ' (the table stops at this level for this band)' : '')),
    sourceIds: uniq([...lib.fhl.flashPointEdgesC.sourceIds, ...band.volumeEdgesMl.sourceIds]),
  });
}

// ── 檢查表的一列 ──
const row = (lib, id, ok, formula, rest = {}) => {
  const g = lib.gates[id], { sourceIds = [], ...more } = rest;                 // rest 自己帶的 sourceIds 是「加上去」，不是蓋掉這一條本來的
  return { id, topic: g.topic, name: g.name, ask: g.ask, says: g.says, ok, formula, quotes: g.quotes, ...more, sourceIds: uniq([...g.sourceIds, ...sourceIds]) };
};
const noInput = (zh, en) => ({ gapKind: 'noInput', why: bi(zh, en) });

function checkInput(o) {
  need(isObj(o) && extra(o, INPUT).length === 0, `看不懂的輸入：${isObj(o) ? list(extra(o, INPUT)) : o}`);
  need(Array.isArray(o.parts) && o.parts.length > 0, 'parts 要是一個非空的陣列（配方裡的每一味）');
  o.parts.forEach((p, i) => {
    need(isObj(p) && extra(p, PART).length === 0, `parts[${i}] 看不懂的欄位：${isObj(p) ? list(extra(p, PART)) : p}`);
    need(isText(p.name), `parts[${i}] 沒有名稱`);
    need(p.mgPerMl === undefined || p.mgPerMl === null || (isNum(p.mgPerMl) && p.mgPerMl > 0), `parts[${i}].mgPerMl 要大於 0，收到 ${p.mgPerMl}`);
    need(p.cas === undefined || p.cas === null || /^\d{2,7}-\d{2}-\d$/.test(p.cas), `parts[${i}].cas 的格式不對：${p.cas}`);
    need(p.flammable === undefined || p.flammable === null || isBool(p.flammable), `parts[${i}].flammable 要是 true、false 或 null，收到 ${p.flammable}`);
    need(p.flashPointC === undefined || p.flashPointC === null || isNum(p.flashPointC), `parts[${i}].flashPointC 要是數字，收到 ${p.flashPointC}`);
    need(p.flammable !== false || (p.flashPointC ?? null) === null, `parts[${i}] 同時宣告不可燃又填了閃火點 ${p.flashPointC}，兩個對不起來`);
    need(p.flammableMl === undefined || p.flammableMl === null || (isNum(p.flammableMl) && p.flammableMl > 0), `parts[${i}].flammableMl 要大於 0，收到 ${p.flammableMl}`);
  });
  need(o.thl === undefined || o.thl === null || (Number.isInteger(o.thl) && o.thl >= 0 && o.thl <= 4), `thl 要是 0 到 4 的整數或 null，收到 ${o.thl}`);
  need(o.volumeMl === undefined || o.volumeMl === null || (isNum(o.volumeMl) && o.volumeMl > 0), `volumeMl 要大於 0，收到 ${o.volumeMl}`);
  need(o.container === undefined || o.container === null || CONTAINERS.includes(o.container), `container 要是 ${list(CONTAINERS, ' 或 ')}，收到 ${o.container}`);
  for (const k of ['sealed', 'sharps', 'battery', 'materialsPassTest1']) need(o[k] === undefined || o[k] === null || isBool(o[k]), `${k} 要是 true、false 或 null，收到 ${o[k]}`);
  need(o.pressurePsia === undefined || o.pressurePsia === null || (isNum(o.pressurePsia) && o.pressurePsia > 0), `pressurePsia 要大於 0，收到 ${o.pressurePsia}`);
  need(o.storedEnergyJ === undefined || o.storedEnergyJ === null || (isNum(o.storedEnergyJ) && o.storedEnergyJ >= 0), `storedEnergyJ 要是 0 以上的數字，收到 ${o.storedEnergyJ}`);
  need(o.levelsOfContainment === undefined || o.levelsOfContainment === null || (Number.isInteger(o.levelsOfContainment) && o.levelsOfContainment >= 0),
    `levelsOfContainment 要是 0 以上的整數，收到 ${o.levelsOfContainment}`);
  need(o.reviewsDone === undefined || o.reviewsDone === null || (Array.isArray(o.reviewsDone) && o.reviewsDone.every(p => PHASES.includes(p))),
    `reviewsDone 要是 ${list(PHASES, '、')} 這幾個階段的陣列或 null，收到 ${JSON.stringify(o.reviewsDone)}`);
}

// 配方裡的每一味對到資料檔的化學品：只用完全比對（名稱正規化後相同，或 CAS 號相同）
function matchChemicals(lib, parts) {
  const byAlias = new Map(), byCas = new Map();
  for (const c of lib.chemicals) { c.aliases.forEach(a => byAlias.set(norm(a), c)); byCas.set(c.cas, c); }
  const named = new Set(lib.voc.named.map(norm)), watch = new Set(lib.voc.watchTokens.map(norm));
  return parts.map(p => {
    const chem = byAlias.get(norm(p.name)) ?? (p.cas ? byCas.get(p.cas) : undefined) ?? null;
    return {
      part: p, chem,
      namedVoc: chem ? chem.vocRestricted.value === true : named.has(norm(p.name)),
      watched: words(p.name).some(w => watch.has(w)),
    };
  });
}

/**
 * 一張逐條的安全審查檢查表。每一條回 pass（ok: true）、fail（ok: false）或不知道（ok: null，附 gapKind 與 why）。
 * 沒填的輸入不會被當成 0 或 false，那一條就是不知道。
 *
 * @param {object} lib loadSafety() 的回傳值
 * @param {object} input
 *   parts（必填）成分陣列，格式同 src/mix.js：{ name, mgPerMl?, role?, cid?, mw?, d? }；
 *     另外吃 cas（CAS 號，用來對毒性資料）、flammable（false＝呼叫端宣告這一味不可燃）、flashPointC（閃火點 °C）、flammableMl（這一味實際帶上去幾毫升）
 *   thl 毒性等級 0–4（NASA 的 SME 給的，不是算出來的）；沒填時毒性那兩條是不知道
 *   volumeMl 一個容器裝幾毫升（可燃性那一條拿來當易燃成分體積的上限）
 *   container 'vial'|'pen'|'syringe'|'autoinjector'|'bag'|'other'
 *   sealed 容器是不是氣密（hermetically sealed）
 *   sharps 有沒有針、刀片這類功能性尖銳物
 *   pressurePsia 容器內壓（psia）、storedEnergyJ 儲存能量（焦耳）
 *   battery 有沒有電池
 *   levelsOfContainment 設計上做了幾層獨立密封
 *   materialsPassTest1 非金屬材料過不過 NASA-STD-6001 的 Test 1
 *   reviewsDone 已經完成的審查階段，例如 ['0','I']
 * @returns {{ok:true|false|null, counts:object, checks:object[], formula:object, note:object, sourceIds:string[]}}
 *   ok：每一條都過是 true，有一條不過是 false，沒有不過但有不知道的是 null。
 *   checks 每一條 { id, topic, name, ask, says, ok, formula, quotes, sourceIds, ... }，ok 是 null 時另有 gapKind 與 why。
 */
export function checkSafety(lib, input = {}) {
  ctx(lib); checkInput(input);
  const { parts, thl = null, volumeMl = null, container = null, sealed = null, sharps = null,
    pressurePsia = null, storedEnergyJ = null, battery = null, levelsOfContainment = null,
    materialsPassTest1 = null, reviewsDone = null } = input;
  const hits = matchChemicals(lib, parts), checks = [];
  const name = p => p.name;

  // 1. 每一味都要報進 HMST：送審的清單要指得到特定的化學品，所以每一味要有 PubChem 編號或 CAS 號
  {
    const no = parts.filter(p => (p.cid ?? null) === null && (p.cas ?? null) === null);
    checks.push(no.length === 0
      ? row(lib, 'hmst-declare', true, bi(`${parts.length} 味成分都有 PubChem 編號或 CAS 號，報得進 HMST；配方要在簽 V1 之前凍結，之後只能減不能加。`,
        `Each of the ${parts.length} ingredient(s) carries a PubChem id or a CAS number and can be listed on the HMST. The formulation has to be frozen before the V1 form is signed; after that it can only be reduced.`))
      : row(lib, 'hmst-declare', null, bi(`這 ${no.length} 味只有名字：${list(no.map(name))}。送審的清單要指得到特定的化學品，所以判不出來。`,
        `${no.length} ingredient(s) have only a name: ${list(no.map(name), ', ')}. The submittal list has to point at a specific chemical, so this cannot be decided.`),
        noInput(`填上這幾味的 PubChem 編號或 CAS 號：${list(no.map(name))}。`, `Supply a PubChem id or a CAS number for: ${list(no.map(name), ', ')}.`)));
  }

  // 2. 毒性等級進不進得了艙內：THL 3 以下可以，THL 4 要擋在外面
  {
    const t = thl === null ? null : thlOf(lib, thl);
    checks.push(t === null
      ? row(lib, 'thl-habitable', null, bi('沒填毒性等級（THL）。這個等級是 JSC 毒理與環境化學組對整件硬體評的，寫在那件硬體的 HMST 上，不是從配方表算出來的；拿到 SME 給的等級之後填進 thl，這一條就判得出來。',
        'No Toxicity Hazard Level was given. The level is assessed for a whole end item by the JSC Toxicology and Environmental Chemistry Group and recorded on that end item\u2019s HMST; it is not computed from a formulation sheet. Once the subject matter expert has given it, pass it in as thl.'),
        { gapKind: lib.thlPerIngredient.gapKind, why: lib.thlPerIngredient.why, sourceIds: lib.thlPerIngredient.sourceIds, levels: lib.thl })
      : row(lib, 'thl-habitable', t.inHabitableVolume.value, bi(`THL ${thl}（${t.severity}）：${t.inHabitableVolume.value ? '艙內只能用 THL 3 以下，這一級在範圍內' : 'THL 4 要被擋在住人艙段之外'}。`,
        `THL ${thl} (${t.severity}): ${t.inHabitableVolume.value ? 'the habitable volume takes THL 3 and below, so this level is inside the range' : 'THL 4 must be prevented from entering the habitable volume'}.`),
        { level: t, sourceIds: t.inHabitableVolume.sourceIds }));
  }

  // 3. 要包幾層密封：marginal 一層、critical 兩層、catastrophic 三層
  {
    const t = thl === null ? null : thlOf(lib, thl), req = t?.containment.value ?? null;
    const sourceIds = t ? t.containment.sourceIds : [];
    checks.push(req === null
      ? row(lib, 'thl-containment', null, bi('沒填毒性等級，要幾層就算不出來。表上的對應是 THL 0 一層、THL 1 兩層、THL 2 到 4 三層；把等級填進 thl、設計做了幾層填進 levelsOfContainment 就判得出來。',
        'Without a Toxicity Hazard Level the number of levels cannot be worked out. The table maps THL 0 to one level, THL 1 to two and THL 2 to 4 to three. Pass the level in as thl, and the design\u2019s own count as levelsOfContainment.'),
        { gapKind: lib.thlPerIngredient.gapKind, why: lib.thlPerIngredient.why, sourceIds: lib.thlPerIngredient.sourceIds, levels: lib.thl })
      : levelsOfContainment === null
        ? row(lib, 'thl-containment', null, bi(`THL ${thl} 要 ${req} 層獨立密封，但沒填設計上做了幾層。`, `THL ${thl} needs ${req} independent levels of containment, but how many the design has was not given.`),
          { ...noInput('填上設計上做了幾層獨立密封（levelsOfContainment）。', 'Supply how many independent levels of containment the design has (levelsOfContainment).'), required: req, level: t, sourceIds })
        : row(lib, 'thl-containment', levelsOfContainment >= req,
          bi(`設計上 ${levelsOfContainment} 層 ${levelsOfContainment >= req ? '≥' : '＜'} THL ${thl}（${t.severity}）要的 ${req} 層`
            + (t.programApproval.value ? '；THL 4 另外要 ISS 計畫經理核准。' : '。'),
            `The design has ${levelsOfContainment} level(s) ${levelsOfContainment >= req ? '>=' : '<'} the ${req} required for THL ${thl} (${t.severity})`
            + (t.programApproval.value ? '. THL 4 also requires ISS Program Manager approval.' : '.')),
          { required: req, level: t, sourceIds }));
  }

  // 4. 水溶性揮發性有機物：文件點名的四個算踩到；名字裡有 alcohol、glycol、ketone 但沒被點名的，算判不出來
  {
    const bad = hits.filter(h => h.namedVoc), maybe = hits.filter(h => !h.namedVoc && h.watched);
    const g = lib.voc.perDayG;
    checks.push(bad.length > 0
      ? row(lib, 'voc-restricted', false, bi(`這 ${bad.length} 味是文件點名的水溶性揮發性有機物：${list(bad.map(h => name(h.part)))}。`
        + `要符合 SSP 30233 與介面文件，整個 ISS 一天合計准放出的量少於 ${g.value} 公克，而且要先有 ISSP 的 VOC 使用協議。`,
        `${bad.length} ingredient(s) are water-soluble volatile organic compounds the document names: ${list(bad.map(h => name(h.part)), ', ')}. `
        + `They must meet SSP 30233 and the interface document, less than ${g.value} g a day may be released in total for all of the ISS, and an ISSP Volatile Organic Compound Usage Agreement has to be in place first.`),
        { matched: bad.map(h => ({ name: name(h.part), chemical: h.chem?.id ?? null, cas: h.chem?.cas ?? null })), sourceIds: g.sourceIds })
      : maybe.length > 0
        ? row(lib, 'voc-restricted', null, bi(`沒有一味的名字對到文件點名的那幾個（${list(lib.voc.named)}），但這 ${maybe.length} 味的名字裡有「${list(uniq(maybe.flatMap(h => words(name(h.part)).filter(w => lib.voc.watchTokens.map(norm).includes(w)))), '」「')}」：${list(maybe.map(h => name(h.part)))}。`,
          `No ingredient name matches the compounds the document names (${list(lib.voc.named, ', ')}), but ${maybe.length} of them carry a watched word in their name: ${list(maybe.map(h => name(h.part)), ', ')}.`),
          { gapKind: 'notFound', why: bi('原文寫的是「such as … etc.」，同一段又寫「有些醇類、二醇類、酮類不在限制內」，所以沒被點名的這幾味是不是被限制的那一類，這次沒查到。',
            'The passage reads "such as ... etc." and also says some alcohols, glycols and ketones are not restricted, so whether these unnamed ingredients fall in the restricted group was not found.') })
        : row(lib, 'voc-restricted', true, bi(`${parts.length} 味的名字都沒有對到文件點名的那幾個（${list(lib.voc.named)}），名字裡也沒有「${list(lib.voc.watchTokens, '」「')}」。這是對名字做的篩檢，不是化學鑑定。`,
          `None of the ${parts.length} ingredient names matches the compounds the document names (${list(lib.voc.named, ', ')}), and none carries a watched word. This is a screen on names, not a chemical identification.`)));
  }

  // 5. 易燃液體的量：要閃火點，還要「這一味帶上去幾毫升」。只給整瓶的毫升數時，拿它當上限（整瓶都是這一味的最壞情況）。
  //    填 flammable: false 的那一味照 FHL 表第一列「不可燃的材料」處理，不用閃火點——那是呼叫端自己宣告的，不是這裡判的
  {
    const nonflam = parts.filter(p => p.flammable === false);
    const rows = parts.filter(p => p.flammable !== false && (p.flashPointC ?? null) !== null).map(p => {
      const exact = (p.flammableMl ?? null) !== null, ml = exact ? p.flammableMl : volumeMl;
      return ml === null ? { part: p, exact, fhl: null } : { part: p, exact, ...fhlOf(lib, p.flashPointC, ml), ml };
    });
    const sized = rows.filter(r => r.fhl !== null), noSize = rows.filter(r => r.fhl === null);
    const miss = parts.filter(p => p.flammable !== false && (p.flashPointC ?? null) === null);
    const worstExact = Math.max(-1, ...sized.filter(r => r.exact).map(r => r.fhl));
    const worst = sized.length ? Math.max(...sized.map(r => r.fhl)) : 0, bounded = sized.some(r => !r.exact);
    const settled = miss.length === 0 && noSize.length === 0;
    const three = lib.fhl.threeLoCFrom, detail = {
      parts: sized.map(r => ({ name: name(r.part), flashPointC: r.part.flashPointC, ml: r.ml, bounded: !r.exact, fhl: r.fhl, band: r.band, formula: r.formula })),
      nonflammable: nonflam.map(name), sourceIds: uniq(sized.flatMap(r => r.sourceIds)),
    };
    const said = nonflam.length ? bi(`這 ${nonflam.length} 味由呼叫端宣告為不可燃（FHL 表第一列）：${list(nonflam.map(name))}。`, `${nonflam.length} ingredient(s) are declared nonflammable by the caller, the first row of the FHL table: ${list(nonflam.map(name), ', ')}. `) : bi('', '');
    const whyMiss = () => noInput(
      `${miss.length ? `這 ${miss.length} 味沒填閃火點，也沒宣告不可燃：${list(miss.map(name))}。` : ''}${noSize.length ? `這 ${noSize.length} 味沒填帶上去幾毫升，整瓶的毫升數也沒填：${list(noSize.map(r => name(r.part)))}。` : ''}`
      + '可燃性等級要閃火點與帶上去的毫升數才排得進表；最後的等級是 JSC 材料與製程部評的，寫在 HMST 上。',
      `${miss.length ? `${miss.length} ingredient(s) have no flash point and are not declared nonflammable: ${list(miss.map(name), ', ')}. ` : ''}${noSize.length ? `${noSize.length} ingredient(s) have neither their own millilitres nor a container volume: ${list(noSize.map(r => name(r.part)), ', ')}. ` : ''}`
      + 'The level needs a flash point and the millilitres flown before the table can be walked; the final level is assigned by the JSC Materials and Processes Branch on the HMST.');
    checks.push(worstExact >= 1
      ? row(lib, 'fhl-quantity', false, bi(`最高落在 FHL ${worstExact}：${list(sized.filter(r => r.exact && r.fhl === worstExact).map(r => `${name(r.part)}（${r.formula.zh}）`))}。`
        + `FHL ${three.value} 以上要三層密封。`,
        `The highest level reached is FHL ${worstExact}: ${list(sized.filter(r => r.exact && r.fhl === worstExact).map(r => `${name(r.part)} (${r.formula.en})`), '; ')}. FHL ${three.value} and above need three levels of containment.`),
        { ...detail, sourceIds: uniq([...detail.sourceIds, ...three.sourceIds]) })
      : settled && worst === 0
        ? row(lib, 'fhl-quantity', true, bi(said.zh + (sized.length
          ? `${bounded ? `拿整瓶 ${volumeMl} 毫升當上限（最壞情況：整瓶都是這一味）算，` : ''}其餘每一味都排在 FHL 0（不算危害）：${list(sized.map(r => r.formula.zh), '；')}。`
          : '沒有可燃的成分要排。'),
          said.en + (sized.length
            ? `${bounded ? `Taking the whole ${volumeMl} mL as an upper bound, the worst case where the container holds nothing else, ` : ''}every remaining ingredient lands on FHL 0, not a hazard: ${list(sized.map(r => r.formula.en), '; ')}.`
            : 'There is no flammable ingredient to place.')), detail)
        : row(lib, 'fhl-quantity', null, !sized.length
          ? bi(said.zh + '沒有一味排得進表。', said.en + 'No ingredient could be placed in the table.')
          : bounded
            ? bi(said.zh + `拿整瓶 ${volumeMl} 毫升當上限算，最高到 FHL ${worst}；那是上限，不是這幾味實際的量。`,
              said.en + `Taking the whole ${volumeMl} mL as an upper bound the highest level reached is FHL ${worst}, which is a bound and not the amount actually present.`)
            : bi(said.zh + `排得進表的最高到 FHL ${worst}，但還有排不進去的，整條判不出來。`,
              said.en + `Of the ingredients that could be placed, the highest is FHL ${worst}, but others could not be placed, so this clause cannot be decided.`), { ...whyMiss(), ...detail }));
  }

  // 6. 材料要過 Test 1（上行火焰傳播）
  {
    const b = lib.test1.burnMaxCm, n = lib.test1.specimens;
    checks.push(materialsPassTest1 === null
      ? row(lib, 'test1-materials', null, bi(`沒填材料過不過 Test 1。判定條件是 ${n.value} 支試片沒有一支燒超過 ${b.value} 公分，也沒有一支靠掉落的燃燒碎屑把火傳出去。`,
        `Whether the materials pass Test 1 was not given. The criteria are that none of the ${n.value} specimens burns more than ${b.value} cm and none propagates a flame by the transfer of burning debris.`),
        { ...noInput('填上非金屬材料過不過 Test 1（materialsPassTest1）。', 'Supply whether the non-metals pass Test 1 (materialsPassTest1).'), sourceIds: uniq([...b.sourceIds, ...n.sourceIds]) })
      : row(lib, 'test1-materials', materialsPassTest1, materialsPassTest1
        ? bi(`材料過了 Test 1：沒有一支燒超過 ${b.value} 公分，也沒有靠碎屑傳火。`, `The materials pass Test 1: no specimen burns more than ${b.value} cm and none propagates a flame by burning debris.`)
        : bi('材料沒過 Test 1。沒過不等於不准用，但要另外做一次系統層級的可燃性評估。', 'The materials fail Test 1. That is not an outright bar, but a system-level flammability evaluation then has to be conducted.'),
        { sourceIds: b.sourceIds }));
  }

  // 7. 氣密容器裡的材料免做 Test 7（逸氣產物測定）
  checks.push(sealed === null
    ? row(lib, 'offgas-test7', null, bi('沒填容器是不是氣密。氣密的話，裡面的材料不用做 Test 7。', 'Whether the container is hermetically sealed was not given. If it is, the materials inside it do not need Test 7.'),
      noInput('填上容器是不是氣密（sealed）。', 'Supply whether the container is hermetically sealed (sealed).'))
    : row(lib, 'offgas-test7', sealed, sealed
      ? bi('容器是氣密的，裡面的材料吃得到 Test 7 的豁免；外面的外殼、襯墊、標籤不吃。', 'The container is hermetically sealed, so the materials inside it get the Test 7 exemption; the housing, padding and labels outside it do not.')
      : bi('容器不是氣密的，所以這條豁免不成立：裡面的材料要照必做測試表做 Test 7。', 'The container is not hermetically sealed, so the exemption does not apply and the materials inside it face Test 7 from the table of required tests.')));

  // 8. 容器算不算高壓系統：內壓或儲存能量，兩個其中一個超過就是
  {
    const hp = lib.highPressure, sourceIds = uniq([...hp.psia.sourceIds, ...hp.energyJ.sourceIds]);
    const overP = pressurePsia === null ? null : pressurePsia > hp.psia.value;
    const overE = storedEnergyJ === null ? null : storedEnergyJ > hp.energyJ.value;
    const cls = pressurePsia === null ? null : lib.pressure.find(p => pressurePsia <= p.maxPsia.value) ?? null;
    checks.push(overP === null
      ? row(lib, 'pressure-class', null, bi(`沒填容器內壓。超過 ${hp.psia.value} psia，或儲存能量超過 ${hp.energyJ.value} 焦耳（${hp.energyFtLb.value} ft-lbs），就是高壓系統。`,
        `No internal pressure was given. Above ${hp.psia.value} psia, or above ${hp.energyJ.value} J (${hp.energyFtLb.value} ft-lbs) of stored energy, the system is a high pressure system.`),
        { ...noInput('填上容器內壓（pressurePsia），要判「不是高壓系統」的話連儲存能量（storedEnergyJ）一起填。', 'Supply the internal pressure (pressurePsia), and the stored energy (storedEnergyJ) too if the answer is to be that it is not a high pressure system.'), sourceIds })
      : overP || overE
        ? row(lib, 'pressure-class', false, bi(`${overP ? `內壓 ${pressurePsia} psia ＞ ${hp.psia.value} psia` : `儲存能量 ${storedEnergyJ} 焦耳 ＞ ${hp.energyJ.value} 焦耳`}：這是高壓系統，走壓力容器那一套（含結構與斷裂控制）。`,
          `${overP ? `An internal pressure of ${pressurePsia} psia > ${hp.psia.value} psia` : `Stored energy of ${storedEnergyJ} J > ${hp.energyJ.value} J`}: this is a high pressure system and follows the pressure vessel route, structural and fracture control included.`),
          { klass: 'high-pressure', sourceIds })
        : overE === null
          ? row(lib, 'pressure-class', null, bi(`內壓 ${pressurePsia} psia ≤ ${hp.psia.value} psia，但沒填儲存能量。高壓的判定是「內壓或儲存能量」，兩個都要看才說得出不是高壓系統。`,
            `An internal pressure of ${pressurePsia} psia is at or below ${hp.psia.value} psia, but no stored energy was given. The high pressure test is an or on pressure and stored energy, so both are needed before the answer can be that it is not one.`),
            { ...noInput('填上儲存能量（storedEnergyJ）。', 'Supply the stored energy (storedEnergyJ).'), sourceIds })
          : row(lib, 'pressure-class', true, bi(`內壓 ${pressurePsia} psia ≤ ${hp.psia.value} psia、儲存能量 ${storedEnergyJ} 焦耳 ≤ ${hp.energyJ.value} 焦耳：不是高壓系統，歸「${cls?.name.zh ?? '表上沒有對應的那一類'}」。密封容器本身還是要有正的安全餘裕；毒性等級更高的材料要再加密封層數。`,
            `An internal pressure of ${pressurePsia} psia and stored energy of ${storedEnergyJ} J are both within the thresholds: not a high pressure system, falling under "${cls?.name.en ?? 'no matching class in the table'}". A sealed container still has to show positive margins of safety, and material at a higher toxicity level needs additional levels of containment.`),
            { klass: cls?.id ?? null, sourceIds: uniq([...sourceIds, ...(cls ? cls.maxPsia.sourceIds : [])]) }));
  }

  // 9. 針與刀片要向 ISRP 申報
  checks.push(sharps === null
    ? row(lib, 'sharps-disclose', null, bi('沒填有沒有功能性尖銳物。', 'Whether the item carries a functional sharp edge was not given.'),
      noInput(`填上有沒有針、刀片這類功能性尖銳物（sharps）。${SHARP_CONTAINERS.includes(container) ? `容器填的是 ${container}，這一類通常帶針。` : ''}`,
        `Supply whether the item carries a functional sharp edge such as a needle or a blade (sharps).${SHARP_CONTAINERS.includes(container) ? ` The container given is "${container}", which usually carries a needle.` : ''}`))
    : row(lib, 'sharps-disclose', !sharps, sharps
      ? bi('有功能性尖銳物：尺寸規定驗不過的部分要向 ISRP 申報，多數情況下要寫一份危害報告說明怎麼管。針不是不能上去，是要走這條路。',
        'There is a functional sharp edge: the part that cannot be verified against the dimensional requirements has to be disclosed to the ISRP, and in most cases a hazard report describing the control philosophy is required. A needle is not barred; it travels this route.')
      : bi('沒有功能性尖銳物，走介面文件的尖銳邊緣規定就好。', 'No functional sharp edge, so the ordinary sharp edge requirements of the interface document apply.')));

  // 10. 電池要另外過一關
  checks.push(battery === null
    ? row(lib, 'battery-approval', null, bi('沒填有沒有電池。', 'Whether the item has a battery was not given.'),
      noInput('填上有沒有電池（battery）。', 'Supply whether the item has a battery (battery).'))
    : row(lib, 'battery-approval', !battery, battery
      ? bi('有電池：JSC-20793 適用於載人太空船上的所有電池，每一個電池設計連同安全驗證計畫、地面與在軌使用計畫、飛行後處理，都要送技術審查小組核准，而且要在認證飛行與地面作業之前完成。',
        'There is a battery: JSC-20793 covers every battery on a crewed spacecraft, and each design, with its safety verification programme, its ground and on-orbit usage plans and its post-flight processing, must be approved by the technical review panel before certification for flight and ground operations.')
      : bi('沒有電池，這一關不適用。', 'No battery, so this gate does not apply.')));

  // 11. 四個審查階段
  {
    const req = lib.phases.filter(p => p.required.value === true).map(p => p.id);
    const s = lib.schedule, sourceIds = uniq([...s.dataLeadDays.sourceIds, ...s.kscCompleteDays.sourceIds]);
    const detail = { phases: lib.phases, schedule: s, requiredPhases: req, sourceIds };
    const left = reviewsDone === null ? null : req.filter(p => !reviewsDone.includes(p));
    checks.push(left === null
      ? row(lib, 'review-phases', null, bi(`沒填走到哪一個階段。必經的是 Phase ${list(req, '、')}（Phase 0 的技術交流會議不是必要的），每一場的資料要在會議前 ${s.dataLeadDays.value} 天送出。`,
        `How far the review has got was not given. Phases ${list(req, ', ')} are required, the Phase 0 technical interchange meeting is not, and data for each is due ${s.dataLeadDays.value} days before the meeting.`),
        { ...noInput("填上已經完成的審查階段（reviewsDone，例如 ['0','I']）。", "Supply the review phases already completed (reviewsDone, for example ['0','I'])."), ...detail })
      : left.length === 0
        ? row(lib, 'review-phases', true, bi(`必經的 Phase ${list(req, '、')} 都完成了。在甘迺迪太空中心處理的硬體，安全審查要在交件前 ${s.kscCompleteDays.value} 天完成。`,
          `The required phases ${list(req, ', ')} are all complete. Hardware processed at the Kennedy Space Center must have its reviews finished ${s.kscCompleteDays.value} days before delivery.`), detail)
        : row(lib, 'review-phases', false, bi(`還差 Phase ${list(left, '、')}。資料要在每一場會議前 ${s.dataLeadDays.value} 天送出（文件把這個天數標成還沒定案）。`,
          `Phases ${list(left, ', ')} are still outstanding. Data is due ${s.dataLeadDays.value} days before each meeting, a figure the document itself marks as to be resolved.`), detail));
  }

  const counts = { pass: checks.filter(c => c.ok === true).length, fail: checks.filter(c => c.ok === false).length, unknown: checks.filter(c => c.ok === null).length };
  return freeze({
    ok: counts.fail > 0 ? false : counts.unknown > 0 ? null : true, counts, checks,
    formula: bi(`${checks.length} 條裡 ${counts.pass} 條沒被擋、${counts.fail} 條踩到文件裡寫明的關卡、${counts.unknown} 條判不出來。有一條踩到就是 false；沒有踩到但有判不出來的，整體是 null，不當成過。`,
      `Of ${checks.length} clauses, ${counts.pass} are not blocked, ${counts.fail} run into a gate the documents state, and ${counts.unknown} cannot be decided. One hit makes the whole thing false; with no hit but something undecided the result is null, which does not count as passing.`),
    note: bi('這不是法律意見，也不是「過得了」的保證。這裡只講公開文件裡寫了什麼關卡、填進來的東西落在哪一邊。毒性等級由 JSC 毒理與環境化學組評、可燃性等級由 JSC 材料與製程部評，都寫在那件硬體的 HMST 上；密封層數最後由 ISRP 判。',
      'This is not legal advice and not a prediction of approval. It states what gates the public documents put in place and which side of them the entered values fall on. The toxicity level is assessed by the JSC Toxicology and Environmental Chemistry Group and the flammability level by the JSC Materials and Processes Branch, both recorded on the end item\u2019s HMST, and the number of containment levels is settled by the ISRP.'),
    sourceIds: uniq(checks.flatMap(c => c.sourceIds)),
  });
}

export const SAFETY_TOPICS = freeze([...TOPICS]);
export const SAFETY_GATES = freeze([...GATES]);
export const SAFETY_PHASES = freeze([...PHASES]);
export const SAFETY_CONTAINERS = freeze([...CONTAINERS]);
export const SAFETY_INPUT = freeze([...INPUT]);
export const SAFETY_PART_FIELDS = freeze([...PART]);

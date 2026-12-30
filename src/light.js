// 光這一軸：一份樣品在某個位置放幾天，照到的光等於 ICH Q1B 光安定性試驗曝光量的幾成。
// 純計算：不 import、不碰畫面，資料由呼叫端傳進來（data/light.json）。查不到的一律回 null，不用 0 代替。
//
// 這一軸算的是「用掉幾成 ICH 曝光量」，不是「含量少了幾 %」。ICH Q1B 的 120 萬 lux·hr 與 200 W·h/m² 是
// 註冊測試要給足的曝光條件（原文寫「not less than」），不是容許上限，也不帶任何降解速率。要換成含量，
// 得有該藥在同一組光源下的光降解速率；仿單一個都沒給，所以 lightFate() 的 lossPct 永遠是 null。
// 艙內燈具的近紫外線（320–400 奈米）輻照度查不到，所以艙內各場景的 uv 那一半固定是 null：
// 算得出來的只有可見光那一半，回傳的 complete 會是 false。窗邊兩半都算不出來，整條軸回 grade '空'。
//
// 遮光（shielding）是包裝那一邊的事。把 data/pack.json 的容器紀錄直接當 shielding 傳進來即可：
// 讀得懂 pack/1 的 lightTransmissionPct（{ value: 百分比 }），也讀得懂 transmittance（0–1）、transmittancePct（0–100）、
// 選填的 uvTransmittance／uvTransmittancePct、name、sources。只給可見光透光率、沒給紫外線的，紫外線那一半回 null
// （不會拿可見光的數字頂替）；只有「完全不透光」（透光率 0）時紫外線才跟著是 0。
// **不要讀 pack.json 的 lightLimitPct**：那是藥典規定「有色玻璃最多只能透多少」的上限（USP <660>），
// 不是這個容器的穿透率。透明瓶子也有這一欄，照著算會把實際透九成的瓶子講成只透兩成。pack.json 自己也這樣註記。
// 這個模組不改 data/pack.json，也不替包裝編數字。
const GRADES = ['算', '文', '理', '空', '—'];           // 跟 src/assay.js 同一套，順序＝有多少根據
const SCENE_IDS = ['iss-cabin', 'iss-cabin-rack-top', 'iss-cabin-floor', 'iss-window', 'transit-dark'];
const BASES = ['measured', 'specification', 'document', 'derived', 'definition']; // 一個數字是哪來的
const LUX_PER_FC = 1 / 0.3048 ** 2;                     // 呎燭光換 lux：1 ft = 0.3048 公尺（定義），不是量的
const HOURS_PER_DAY_MAX = 24;
// ICH Q1B 的門檻。寫在這裡當定值，載入時會跟 data/light.json 對帳，資料檔被改掉就載不進來
const LIMITS = { visibleLuxHours: 1.2e6, nearUvWhPerM2: 200, nearUvFromNm: 320, nearUvToNm: 400 };
const CLAUSE = 'ICH Q1B 1.C Procedure';

const bi = (zh, en) => ({ zh, en });
const joinBi = (list, zh, en) => bi(list.map(x => x.zh).join(zh), list.map(x => x.en).join(en));
const fail = msg => { throw new Error(`light：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = x => isText(x?.zh) && isText(x?.en);
const isNum = x => Number.isFinite(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const uniq = list => [...new Set(list.filter(isText))];
const pct = x => `${(x * 100).toPrecision(3)}%`;

const loaded = new WeakSet();
const check = lib => need(loaded.has(lib), '第一個參數要是 loadLight() 的回傳值');

// ── 資料 ──
// 數字的規矩（這一軸的鐵律，載入時就擋）：
//   1. 有數字就要有出處，而且出處字串要在 sources 裡找得到。
//   2. 0 只准出現在 basis 是 definition 的地方（例如「不透光的容器裡沒有光」）；量出來、文獻寫的、推出來的 0 都不收。
//   3. 沒有數字就寫 null，而且要有中英文的 why 說為什麼沒有。不可以用 0 代替 null。
export function loadLight(json) {
  need(json && typeof json === 'object', '資料不是物件');
  need(json.schema === 'light/1', `schema 要是 light/1，收到 ${json.schema}`);
  need(isBi(json.what) && isBi(json.transcription), '缺 what 或 transcription');
  const lib = structuredClone(json);

  need(Array.isArray(lib.sources) && lib.sources.length > 0, 'sources 是空的');
  lib.sources.forEach((s, i) => need(isText(s.text) && (s.url === null || isText(s.url)), `sources 第 ${i + 1} 筆缺 text 或 url`));
  const known = new Set(lib.sources.map(s => s.text));
  const srcOk = (list, where) => {
    need(Array.isArray(list), `${where} 的 sources 要是陣列`);
    list.forEach(s => need(known.has(s), `${where} 的出處「${s}」不在 sources 清單裡`));
    return list;
  };
  // 有數字一定要有出處（自己那一欄沒寫就算在整個場景的 sources 上）；0 只准來自定義；null 一定要有 why
  const valueOk = (v, where, fallbackSources = []) => {
    if (v === null || v === undefined) return;
    need(BASES.includes(v.basis) || (v.value === null && v.basis === null), `${where} 的 basis 不對：${v.basis}`);
    if (v.value === null) { need(isBi(v.why), `${where} 沒有數字，就要有中英文的 why 說為什麼`); return; }
    need(isNum(v.value) && v.value >= 0, `${where} 的數值要是 0 或正數，收到 ${v.value}`);
    need(v.value > 0 || v.basis === 'definition', `${where} 是 0，但 basis 是 ${v.basis}：0 只准當定義寫，不可以拿來代替「沒查到」`);
    if (v.basis !== 'definition') need(srcOk(v.sources ?? fallbackSources, where).length > 0, `${where} 有數字卻沒有出處`);
  };

  const ich = lib.ich;
  need(isText(ich?.guideline?.code) && isText(ich.guideline.title) && isText(ich.guideline.step4Date), 'ich.guideline 不全');
  srcOk([ich.guideline.source], 'ich.guideline');
  for (const [k, want] of [['visibleLuxHours', LIMITS.visibleLuxHours], ['nearUvWhPerM2', LIMITS.nearUvWhPerM2]]) {
    const t = ich[k];
    need(isNum(t?.value) && isText(t.unit) && isText(t.clause) && isText(t.quote) && isBi(t.note), `ich.${k} 缺欄位`);
    need(t.value === want, `ich.${k} 是 ${t?.value}，跟 ICH Q1B 的 ${want} 對不起來`);
    srcOk(t.sources, `ich.${k}`);
  }
  need(ich.nearUvBandNm?.from === LIMITS.nearUvFromNm && ich.nearUvBandNm?.to === LIMITS.nearUvToNm, '近紫外線的波長範圍要是 320–400 奈米');
  need(ich.nearUvBandNm.peakFrom === 350 && ich.nearUvBandNm.peakTo === 370, '近紫外燈最強能量的範圍要是 350–370 奈米');
  srcOk(ich.nearUvBandNm.sources, 'ich.nearUvBandNm');
  for (const k of ['option1', 'option2']) {
    const o = ich.lightSources?.[k];
    need(isText(o?.clause) && isText(o.standard) && Array.isArray(o.lamps) && o.lamps.length > 0 && isBi(o.note), `ich.lightSources.${k} 缺欄位`);
    srcOk(o.sources, `ich.lightSources.${k}`);
  }
  need(isText(ich.darkControl?.quote) && isBi(ich.darkControl.note), 'ich.darkControl 缺欄位');
  srcOk(ich.darkControl.sources, 'ich.darkControl');
  const act = ich.actinometry;
  need(isText(act?.compound) && act.solutionPctWeightPerVolume === 2 && act.wavelengthNm === 400 && Array.isArray(act.configurations), 'ich.actinometry 缺欄位');
  need(act.configurations.length === 2, 'ich.actinometry 要有兩種容器設定');
  act.configurations.forEach(c => {
    need(isText(c.id) && c.pathLengthCm === 1 && isNum(c.absorbanceChangeAtLeast) && c.absorbanceChangeAtLeast > 0 && isBi(c.note), `ich.actinometry 的 ${c.id} 缺欄位`);
  });
  need(act.configurations.find(c => c.id === 'ampoule')?.absorbanceChangeAtLeast === 0.9, '安瓿設定的吸光度差門檻要是 0.9');
  need(act.configurations.find(c => c.id === 'quartz-cell')?.absorbanceChangeAtLeast === 0.5, '石英槽設定的吸光度差門檻要是 0.5');
  srcOk(act.sources, 'ich.actinometry');
  need(Array.isArray(ich.packTiers?.order) && ich.packTiers.order.length === 3 && isBi(ich.packTiers.note), 'ich.packTiers 缺欄位');
  srcOk(ich.packTiers.sources, 'ich.packTiers');

  const env = lib.environment;
  need(isBi(env?.what), 'environment 缺 what');
  need(Array.isArray(env.cabin) && env.cabin.length > 0, 'environment.cabin 是空的');
  const seenCabin = new Set();
  env.cabin.forEach(c => {
    need(isText(c.id) && !seenCabin.has(c.id), `environment.cabin 的代號空白或重複：${c.id}`); seenCabin.add(c.id);
    need(isBi(c.what) && isBi(c.where) && isBi(c.note), `environment.cabin 的 ${c.id} 缺說明`);
    need(BASES.includes(c.basis), `environment.cabin 的 ${c.id} 的 basis 不對：${c.basis}`);
    need(isNum(c.lux) && c.lux > 0, `environment.cabin 的 ${c.id} 沒有照度`);
    srcOk(c.sources, `environment.cabin 的 ${c.id}`);
    // 原文寫呎燭光的，lux 要照定義換得回去，不能自己填一個
    if (c.fc !== undefined) need(Math.abs(c.lux - c.fc * LUX_PER_FC) < 1e-9, `environment.cabin 的 ${c.id}：${c.fc} fc 換算應該是 ${c.fc * LUX_PER_FC} lux，資料寫 ${c.lux}`);
    if (c.fcTo !== undefined) need(Math.abs(c.luxTo - c.fcTo * LUX_PER_FC) < 1e-9, `environment.cabin 的 ${c.id}：${c.fcTo} fc 換算對不起來`);
  });
  need(Array.isArray(env.luminaires) && env.luminaires.length > 0, 'environment.luminaires 是空的');
  env.luminaires.forEach(l => {
    need(isText(l.id) && isBi(l.mode) && isBi(l.note), `environment.luminaires 的 ${l.id} 缺說明`);
    for (const k of ['candelaDefault', 'candelaMax', 'candelaMin']) need(isNum(l[k]) && l[k] > 0, `environment.luminaires 的 ${l.id} 缺 ${k}`);
    srcOk(l.sources, `environment.luminaires 的 ${l.id}`);
  });
  // 這兩個是「查不到」的紀錄：一定要是 null ＋ 理由，哪天有人填了數字就要連出處一起填
  need(env.cabinNearUv?.value === null && isBi(env.cabinNearUv.why), 'environment.cabinNearUv 要是 null 加上中英文理由');
  srcOk(env.cabinNearUv.sources, 'environment.cabinNearUv');
  need(env.window?.lux === null && env.window?.uvWPerM2 === null && isBi(env.window.why), 'environment.window 的兩個數字都要是 null 加上中英文理由');
  need(isBi(env.standards?.what), 'environment.standards 缺 what');
  srcOk(env.standards.sources, 'environment.standards');

  need(Array.isArray(lib.scenes) && lib.scenes.map(s => s.id).join() === SCENE_IDS.join(), `scenes 要照順序是 ${SCENE_IDS.join('、')}`);
  lib.scenes.forEach(s => {
    const where = `scenes 的 ${s.id}`;
    need(isBi(s.name) && isBi(s.why), `${where} 缺名稱或 why`);
    need(typeof s.dark === 'boolean', `${where} 的 dark 要是 true 或 false`);
    srcOk(s.sources, where);
    valueOk(s.lux, `${where} 的 lux`, s.sources);
    valueOk(s.uvWPerM2, `${where} 的 uvWPerM2`, s.sources);
    // 不透光的場景才可以是 0；不是暗場景就不准出現 0
    if (!s.dark) for (const k of ['lux', 'uvWPerM2']) need(s[k]?.value !== 0, `${where} 不是暗場景，${k} 不可以是 0`);
    if (s.dark) need(s.lux?.value === 0 && s.uvWPerM2?.value === 0, `${where} 是暗場景，兩個數字都要是 0（定義）`);
    // 場景引用艙內那幾筆量測時，數字要對得起來
    if (s.lux?.from) {
      const row = env.cabin.find(c => c.id === s.lux.from) ?? fail(`${where} 的 lux.from 指到不存在的 ${s.lux.from}`);
      need(Math.abs(row.lux - s.lux.value) < 1e-9, `${where} 的照度 ${s.lux.value} 跟 environment.cabin 的 ${row.id}（${row.lux}）對不起來`);
      need(row.basis === s.lux.basis, `${where} 的 basis 跟 ${row.id} 的不一樣`);
    }
  });

  need(Array.isArray(lib.shieldings) && lib.shieldings.length > 0, 'shieldings 是空的');
  const seenShield = new Set();
  lib.shieldings.forEach(s => {
    need(isText(s.id) && !seenShield.has(s.id), `shieldings 的代號空白或重複：${s.id}`); seenShield.add(s.id);
    need(isBi(s.name) && isBi(s.note), `shieldings 的 ${s.id} 缺名稱或說明`);
    for (const k of ['transmittance', 'uvTransmittance']) {
      const v = s[k];
      need(v === null || (isNum(v) && v >= 0 && v <= 1), `shieldings 的 ${s.id} 的 ${k} 要是 0 到 1 之間或 null，收到 ${v}`);
    }
    if (s.transmittance === null) { need(s.basis === null, `shieldings 的 ${s.id} 沒有透光率，basis 要是 null`); need(s.uvTransmittance === null, `shieldings 的 ${s.id} 沒有可見光透光率，紫外線那一欄也不可以有數字`); }
    else {
      need(BASES.includes(s.basis), `shieldings 的 ${s.id} 的 basis 不對：${s.basis}`);
      need(s.basis === 'definition' || srcOk(s.sources, `shieldings 的 ${s.id}`).length > 0, `shieldings 的 ${s.id} 有數字卻沒有出處`);
    }
    srcOk(s.sources ?? [], `shieldings 的 ${s.id}`);
  });

  need(Array.isArray(lib.drugs) && lib.drugs.length > 0, 'drugs 是空的');
  const seenDrug = new Set();
  lib.drugs.forEach(d => {
    need(isText(d.id) && !seenDrug.has(d.id), `drugs 的代號空白或重複：${d.id}`); seenDrug.add(d.id);
    need(isBi(d.name), `drugs 的 ${d.id} 缺名稱`);
    need(d.lightSensitive === true || d.lightSensitive === false, `drugs 的 ${d.id} 的 lightSensitive 要是 true 或 false`);
    need(isBi(d.label?.requirement) && isText(d.label.quote) && isText(d.label.version), `drugs 的 ${d.id} 的 label 缺欄位`);
    srcOk([d.label.source, ...(isText(d.label.alsoSource) ? [d.label.alsoSource] : [])], `drugs 的 ${d.id}`);
    // 沒有光降解速率就是沒有：要寫 null 並說明，不准填 0
    need(d.kinetics === null, `drugs 的 ${d.id} 的 kinetics 要是 null：這份資料裡沒有任何一個藥查得到光降解速率`);
    need(isBi(d.kineticsWhy), `drugs 的 ${d.id} 缺 kineticsWhy`);
  });

  lib.bySceneId = new Map(lib.scenes.map(s => [s.id, s]));
  lib.byShieldingId = new Map(lib.shieldings.map(s => [s.id, s]));
  lib.byDrugId = new Map(lib.drugs.map(d => [d.id, d]));
  lib.sourceUrl = new Map(lib.sources.map(s => [s.text, s.url]));
  loaded.add(freeze(lib));
  return lib;
}

// ── 遮光 ──
const NO_SHIELD = { transmittance: 1, uvTransmittance: 1, name: bi('沒有遮光（裸露）', 'No shielding (directly exposed)'), sources: [], id: 'none' };

/**
 * 把 shielding 參數整理成 { transmittance, uvTransmittance, name, sources }。
 * 接受：null（沒有遮光）、0–1 的數字、shieldings 裡的代號、或 data/pack.json 的一筆容器紀錄（直接丟進來即可）。
 * 只有可見光透光率、沒有紫外線那一欄時，紫外線回 null（算不出來），除非完全不透光（0）。
 */
function resolveShielding(lib, s) {
  if (s === null || s === undefined) return { ...NO_SHIELD };
  if (typeof s === 'number') {
    need(isNum(s) && s >= 0 && s <= 1, `shielding 是數字時要在 0 到 1 之間，收到 ${s}`);
    return { id: null, transmittance: s, uvTransmittance: s === 0 ? 0 : null, name: bi(`透光率 ${pct(s)}（呼叫端給的）`, `Transmittance ${pct(s)} (given by the caller)`), sources: [] };
  }
  if (isText(s)) {
    const row = lib.byShieldingId.get(s) ?? fail(`不認得的遮光方式：${s}`);
    return { id: row.id, transmittance: row.transmittance, uvTransmittance: row.uvTransmittance, name: row.name, sources: [...(row.sources ?? [])] };
  }
  need(s && typeof s === 'object', 'shielding 要是 null、0–1 的數字、代號，或一筆包裝紀錄');
  const read = (a, b) => {
    if (isNum(s[a])) { need(s[a] >= 0 && s[a] <= 1, `shielding 的 ${a} 要在 0 到 1 之間，收到 ${s[a]}`); return s[a]; }
    if (isNum(s[b])) { need(s[b] >= 0 && s[b] <= 100, `shielding 的 ${b} 要在 0 到 100 之間，收到 ${s[b]}`); return s[b] / 100; }
    return null;
  };
  // data/pack.json（pack/1）的容器紀錄：透光率包在 lightTransmissionPct.value 裡，單位是百分比。
  // 它的 value 是 null 就是查不到，照樣回 null，不拿同一筆紀錄的 lightLimitPct（藥典上限）頂替
  const packed = s.lightTransmissionPct && typeof s.lightTransmissionPct === 'object' ? s.lightTransmissionPct : null;
  if (packed) need(packed.value === null || (isNum(packed.value) && packed.value >= 0 && packed.value <= 100), `shielding 的 lightTransmissionPct.value 要在 0 到 100 之間或 null，收到 ${packed.value}`);
  const t = packed ? (isNum(packed.value) ? packed.value / 100 : null) : read('transmittance', 'transmittancePct');
  const uv = read('uvTransmittance', 'uvTransmittancePct');
  const packIds = packed && Array.isArray(packed.sourceIds) ? packed.sourceIds.filter(isText) : [];
  const packSources = packed
    ? [`data/pack.json 的容器${isText(s.id) ? ` ${s.id}` : ''}${packIds.length ? `（出處代號 ${packIds.join('、')}）` : '（那一格沒有出處代號）'}`] : [];
  return {
    id: isText(s.id) ? s.id : null, transmittance: t,
    // 紫外線沒給就是不知道。只有「完全不透光」可以連紫外線一起當 0（金屬、鋁箔那一類）
    uvTransmittance: uv !== null ? uv : (t === 0 ? 0 : null),
    name: isBi(s.name) ? s.name : bi(`包裝紀錄${isText(s.id) ? `（${s.id}）` : ''}`, `Packaging record${isText(s.id) ? ` (${s.id})` : ''}`),
    sources: [...(Array.isArray(s.sources) ? s.sources.filter(isText) : []), ...packSources],
  };
}

const shieldWhy = sh => {
  const t = sh.transmittance;
  if (t === null) return bi(`${sh.name.zh}的透光率沒有數字，擋掉多少算不出來，所以這一軸回 null。`, `No transmittance figure for ${sh.name.en.toLowerCase()}, so how much is blocked cannot be computed and this axis returns null.`);
  if (t === 0) return bi(`${sh.name.zh}：完全不透光，照不到光就不累積曝光量。`, `${sh.name.en}: completely light-tight, so no exposure accumulates.`);
  if (t === 1 && sh.id === 'none') return bi('樣品是裸露的，沒有任何遮光。', 'The sample is directly exposed, with nothing shielding it.');
  const uv = sh.uvTransmittance === null
    ? bi('紫外線那一半沒有給透光率，所以紫外線算不出來。', 'No transmittance was given for the ultraviolet half, so the ultraviolet side cannot be computed.')
    : bi(`紫外線的透光率 ${pct(sh.uvTransmittance)}。`, `Ultraviolet transmittance ${pct(sh.uvTransmittance)}.`);
  return joinBi([bi(`${sh.name.zh}：可見光透光率 ${pct(t)}。`, `${sh.name.en}: visible transmittance ${pct(t)}.`), uv], '', ' ');
};

// ── 曝光量 ──
// 透光率不知道＝結果不知道，不可以當成 1。兩個例外是真的算得出來：本來就沒有光，或完全不透光（擋光的是乘以 0）
const apply = (v, t) => (v === 0 || t === 0 ? 0 : v === null || t === null ? null : v * t);
const share = (v, limit) => (v === null ? null : v / limit);
const worstOf = (...xs) => { const got = xs.filter(x => x !== null); return got.length ? Math.max(...got) : null; };

const ICH_NOTE = bi(
  `這是用掉幾成 ICH Q1B 確認性試驗的曝光量（可見光 ${LIMITS.visibleLuxHours.toLocaleString('en-US')} lux·hr、近紫外線 ${LIMITS.nearUvWhPerM2} W·h/m²，${CLAUSE}），不是含量少了幾 %：指引沒有給降解速率，仿單也沒有。`,
  `This is the fraction of the ICH Q1B confirmatory exposure used up (${LIMITS.visibleLuxHours.toLocaleString('en-US')} lux·hr visible and ${LIMITS.nearUvWhPerM2} W·h/m² near-UV, ${CLAUSE}), not a percentage of content lost: the guideline gives no degradation rate, and neither do the labels.`);

const UV_UNKNOWN = bi('近紫外線那一半算不出來（這個位置的 320–400 奈米輻照度沒查到），所以用掉的比例只算了可見光，是下限。',
  'The near-ultraviolet half cannot be computed (no irradiance over 320-400 nm was found for this position), so the fraction used counts visible light only and is a lower bound.');

function ichSources(lib) {
  return uniq([...lib.ich.visibleLuxHours.sources, ...lib.ich.nearUvWhPerM2.sources]);
}

/**
 * 一個場景放幾天，照到多少光。
 * @param lib loadLight() 的回傳值
 * @param scene 場景代號（SCENE_IDS）
 * @param days 天數
 * @param opts.hoursPerDay 一天照幾小時，預設 24（最壞情況：燈一直亮著。ISS 的作息與調光沒查到，所以不假設比 24 少）
 * @param opts.lux、opts.uvWPerM2 自己帶照度與近紫外線輻照度，蓋掉場景的預設值
 * @param opts.shielding 遮光：null、0–1、代號，或一筆包裝紀錄
 */
export function lightDose(lib, scene, days, { hoursPerDay = HOURS_PER_DAY_MAX, lux, uvWPerM2, shielding = null } = {}) {
  check(lib);
  const s = lib.bySceneId.get(scene) ?? fail(`不認得的場景：${scene}（可以用 ${SCENE_IDS.join('、')}）`);
  need(isNum(days) && days >= 0, `days 要是 0 或正數，收到 ${days}`);
  need(isNum(hoursPerDay) && hoursPerDay >= 0 && hoursPerDay <= HOURS_PER_DAY_MAX, `hoursPerDay 要在 0 到 ${HOURS_PER_DAY_MAX} 之間，收到 ${hoursPerDay}`);
  if (lux !== undefined) need(lux === null || (isNum(lux) && lux >= 0), `lux 要是 0 以上的數字或 null，收到 ${lux}`);
  if (uvWPerM2 !== undefined) need(uvWPerM2 === null || (isNum(uvWPerM2) && uvWPerM2 >= 0), `uvWPerM2 要是 0 以上的數字或 null，收到 ${uvWPerM2}`);

  const sh = resolveShielding(lib, shielding);
  const hours = days * hoursPerDay;
  const baseLux = lux !== undefined ? lux : (s.lux?.value ?? null);
  const baseUv = uvWPerM2 !== undefined ? uvWPerM2 : (s.uvWPerM2?.value ?? null);
  const gotLux = apply(baseLux, sh.transmittance), gotUv = apply(baseUv, sh.uvTransmittance);
  const luxHours = gotLux === null ? null : gotLux * hours;
  const uvWhPerM2 = gotUv === null ? null : gotUv * hours;
  const visible = share(luxHours, LIMITS.visibleLuxHours), uv = share(uvWhPerM2, LIMITS.nearUvWhPerM2);
  // 一點光都照不到（場景本來就是暗的，或包裝完全不透光）：跟 assay.js 的「容器一直密封」一樣，這一軸不適用
  const dark = gotLux === 0 && gotUv === 0;
  const used = worstOf(visible, uv);
  const complete = visible !== null && uv !== null;

  const why = [s.why, shieldWhy(sh)];
  if (lux !== undefined || uvWPerM2 !== undefined) why.push(bi('照度或近紫外線是呼叫端自己帶進來的，不是這份資料裡的數字。', 'The illuminance or near-UV irradiance was supplied by the caller, not taken from this data.'));
  if (!dark && used !== null) {
    why.push(bi(`${days} 天 × 一天 ${hoursPerDay} 小時 = ${hours} 小時。`, `${days} days × ${hoursPerDay} hours a day = ${hours} hours.`));
    if (hoursPerDay === HOURS_PER_DAY_MAX) why.push(bi('一天 24 小時是最壞情況：太空站的作息與調光紀錄沒查到，所以沒有假設燈會關。', 'Twenty-four hours a day is the worst case: no record of the station\'s duty cycle or dimming was found, so it is not assumed that the lights go off.'));
    if (!complete) why.push(UV_UNKNOWN);
    why.push(ICH_NOTE);
  }

  return freeze({
    scene: s.id, name: s.name, days, hoursPerDay, hours,
    lux: gotLux, uvWPerM2: gotUv, luxHours, uvWhPerM2,
    fractionOfIchExposure: { visible, uv, worst: used },
    used, complete, shielding: { id: sh.id, name: sh.name, transmittance: sh.transmittance, uvTransmittance: sh.uvTransmittance },
    // 暗場景跟 assay.js 的真空一樣：照不到光＝這一軸不適用（'—'），不是「算出來是 0」
    grade: dark ? '—' : used === null ? '空' : '算',
    why: joinBi(why, '', ' '),
    sources: uniq([...(s.sources ?? []), ...sh.sources, ...(used === null || dark ? [] : ichSources(lib))]),
  });
}

/**
 * 一份藥照了這麼多光，結論是什麼。
 * @param drugId data/light.json 的 drugs 代號（insulin-regular-u100 對應 data/insulin.json 那一支）
 * @param lux、hours 照度與小時數（兩個都給才算得出可見光那一半）
 * @param uvWhPerM2 近紫外線累積能量（W·h/m²），已經是能量不是功率
 * @param shielding 同 lightDose
 */
export function lightFate(lib, drugId, { lux, hours, uvWhPerM2, shielding = null } = {}) {
  check(lib);
  need(isText(drugId), 'drugId 要是文字');
  const drug = lib.byDrugId.get(drugId) ?? null;
  for (const [k, v] of [['lux', lux], ['hours', hours], ['uvWhPerM2', uvWhPerM2]]) {
    if (v !== undefined) need(v === null || (isNum(v) && v >= 0), `${k} 要是 0 以上的數字或 null，收到 ${v}`);
  }
  const sh = resolveShielding(lib, shielding);
  const gotLux = apply(lux ?? null, sh.transmittance);
  const luxHours = gotLux === null || hours === null || hours === undefined ? null : gotLux * hours;
  const gotUv = apply(uvWhPerM2 ?? null, sh.uvTransmittance);
  const visible = share(luxHours, LIMITS.visibleLuxHours), uv = share(gotUv, LIMITS.nearUvWhPerM2);
  const worst = worstOf(visible, uv);

  const why = [];
  if (drug) {
    why.push(bi(`${drug.name.zh}：${drug.label.requirement.zh}`, `${drug.name.en}: ${drug.label.requirement.en}`));
    why.push(bi('仿單只說要避光，沒有給光降解速率，所以這裡不報含量少了幾 %（lossPct 是 null）。',
      'The label says only to protect it from light and gives no photodegradation rate, so no percentage of content lost is reported here (lossPct is null).'));
  } else {
    why.push(bi(`「${drugId}」不在這份避光藥清單裡：曝光量照樣算，但這份資料說不出它對光敏不敏感。`,
      `"${drugId}" is not in this list of light-protected drugs: the exposure is still computed, but this data cannot say whether it is light sensitive.`));
  }
  why.push(shieldWhy(sh));
  if (worst === null) why.push(bi('曝光量算不出來：照度、小時數或近紫外線能量至少缺一個。', 'The exposure cannot be computed: the illuminance, the number of hours, or the near-UV energy is missing.'));
  else {
    if (visible === null || uv === null) why.push(visible === null
      ? bi('只給了近紫外線，可見光那一半算不出來。', 'Only the near-UV side was given; the visible half cannot be computed.')
      : UV_UNKNOWN);
    why.push(ICH_NOTE);
    if (worst >= 1) why.push(bi('已經照滿註冊測試用的曝光量，而這支藥的仿單要求避光：不能再假設它還在規格內，要實際檢驗。',
      'It has already received the full exposure used in the registration test, and this drug\'s label requires protection from light: it can no longer be assumed to be within specification and must be tested.'));
  }

  return freeze({
    drug: drug ? { id: drug.id, name: drug.name, lightSensitive: drug.lightSensitive, label: drug.label } : null,
    luxHours, uvWhPerM2: gotUv,
    fractionOfIchExposure: { visible, uv, worst },
    lossPct: null, // 永遠是 null：沒有任何一支藥查得到光降解速率，見 drugs[].kineticsWhy
    verdict: drug === null || worst === null ? 'unknown' : worst >= 1 ? 'out' : 'within',
    grade: worst === null ? '空' : drug === null ? '理' : '算',
    why: joinBi(why, '', ' '),
    sources: uniq([
      ...(drug ? [drug.label.source, ...(isText(drug.label.alsoSource) ? [drug.label.alsoSource] : [])] : []),
      ...sh.sources, ...(worst === null ? [] : ichSources(lib)),
    ]),
  });
}

export const LIGHT_LIMITS = freeze({ ...LIMITS, clause: CLAUSE, guideline: 'ICH Q1B（Step 4，1996-11-06）' });
export const LIGHT_SCENE_IDS = freeze([...SCENE_IDS]);
export const LIGHT_GRADES = freeze([...GRADES]);
export const LUX_PER_FOOTCANDLE = LUX_PER_FC;

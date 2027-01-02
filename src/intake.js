// 帶自己的樣品進來：一張配方表（CSV 或 JSON）→ 自由配方表單吃得下的草稿。
// 這裡只解析文字，不連網也不碰畫面：每一味的分子量與描述符還是要 find.js 去查（本機 903 筆，查不到才連 PubChem）。
// 匯出走同一份 JSON，所以配好的東西存得下來、下次再帶進來。

const ROLES = ['active', 'buffer', 'preservative', 'stabiliser', 'other'];
const CONTAINERS = ['vial', 'pen'];
const MAX_ROWS = 60; // 一份配方最多 60 味：再多就不是人填的表了

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isText = x => typeof x === 'string' && x.trim() !== '';

/** 名稱怎麼寫都收：中文、英文、大小寫、全形空白 */
const norm = s => String(s ?? '').replace(/\u3000/g, ' ').trim().toLowerCase();

const ROLE_WORDS = {
  active: ['active', 'active ingredient', 'api', '有效成分', '主成分', '主藥'],
  buffer: ['buffer', '緩衝劑', '緩衝'],
  preservative: ['preservative', '防腐劑', '抑菌劑'],
  stabiliser: ['stabiliser', 'stabilizer', '安定劑', '穩定劑'],
  other: ['other', 'excipient', '其他', '其他成分', '賦形劑'],
};
const CONTAINER_WORDS = { vial: ['vial', '小瓶', '瓶', '西林瓶'], pen: ['pen', '筆', '注射筆', '筆針'] };

const COL = { // 欄位標頭：中英都認
  name: ['成分', '名稱', '成分名稱', 'name', 'ingredient', 'component'],
  mgPerMl: ['毫克每毫升', '毫克/毫升', '毫克／毫升', 'mg/ml', 'mgperml', 'mg per ml', '濃度'],
  role: ['角色', '分類', 'role', 'type'],
};
const META = { // 表頭上方的設定行，寫成「# 名稱,xxx」
  name: ['名稱', '配方名稱', 'name', 'formulation'],
  container: ['容器', 'container'],
  limitPct: ['下限', '下限%', '下限％', 'limit', 'limitpct', 'limit%'],
  lowC: ['低溫', 'lowc', 'low c'], lowLossPct: ['低溫損失', 'lowlosspct'],
  highC: ['高溫', 'highc', 'high c'], highLossPct: ['高溫損失', 'highlosspct'],
};

// 製劑條件（C3）：表裡多認一種列，第一欄是「條件」／「condition」，後面是鍵與值，例如「條件,pH,7.4」。
// 舊的表沒有這種列，解析結果一模一樣（formulation 是 null，匯出時那一格也不會出現）。
const CONDITION_ROW = ['條件', '條件列', 'condition', 'conditions'];
const CONDITION = { // 鍵 → 放進 formulation 的哪一格、是數字還是文字
  pH: { path: ['pH'], kind: 'num', words: ['ph', '酸鹼值', 'ph值'] },
  buffer: { path: ['buffer', 'name'], kind: 'text', words: ['緩衝', '緩衝劑', 'buffer'] },
  bufferMM: { path: ['buffer', 'mM'], kind: 'num', words: ['緩衝濃度', '緩衝劑濃度', 'buffermm'] },
  ionicStrengthM: { path: ['ionicStrengthM'], kind: 'num', words: ['離子強度', 'ionicstrength', 'ionicstrengthm'] },
  surfactant: { path: ['surfactant', 'name'], kind: 'text', words: ['界面活性劑', 'surfactant'] },
  surfactantPctWv: { path: ['surfactant', 'pctWv'], kind: 'num', words: ['界面活性劑濃度', 'surfactantpct', 'surfactantpctwv'] },
  chelator: { path: ['chelator', 'name'], kind: 'text', words: ['螯合劑', 'chelator'] },
  chelatorMM: { path: ['chelator', 'mM'], kind: 'num', words: ['螯合劑濃度', 'chelatormm'] },
  antioxidant: { path: ['antioxidant', 'name'], kind: 'text', words: ['抗氧化劑', 'antioxidant'] },
  antioxidantMM: { path: ['antioxidant', 'mM'], kind: 'num', words: ['抗氧化劑濃度', 'antioxidantmm'] },
  headspaceMl: { path: ['headspace', 'ml'], kind: 'num', words: ['頂空', '頂空體積', 'headspace', 'headspaceml'] },
  headspaceO2Pct: { path: ['headspace', 'o2Pct'], kind: 'num', words: ['頂空氧', '頂空含氧', '頂空含氧百分比', 'headspaceo2', 'headspaceo2pct', 'o2pct'] },
  headspaceGas: { path: ['headspace', 'gas'], kind: 'text', words: ['頂空氣體', '氣體', 'headspacegas', 'gas'] },
  fillMl: { path: ['fillMl'], kind: 'num', words: ['裝量', '充填量', 'fill', 'fillml'] },
  containerMaterial: { path: ['container', 'materialId'], kind: 'text', words: ['容器材質', '材質', 'containermaterial', 'materialid'] },
  closure: { path: ['container', 'closure'], kind: 'text', words: ['封蓋', '蓋子', 'closure'] },
  phProfile: { kind: 'profile', words: ['ph曲線', 'ph速率曲線', 'ph-速率曲線', 'phprofile', 'phrate'] },
  // 粉劑與凍乾（C4）：同一種「條件」列，但放進 mix.solid 那一塊（dest: 'solid'），不是 formulation。
  // 劑型照物理狀態分、類別照降解機轉分，兩者不混：所以這幾格自己一塊，取名規矩見 src/solid.js 檔頭。
  // 固體的安定性試驗表（solid.stability.points）刻意不做成條件列：一張表一列填不下，走 JSON 那條路。
  form: { dest: 'solid', path: ['form'], kind: 'text', words: ['劑型', '固體劑型', 'form', 'dosageform'] },
  residualMoisturePct: { dest: 'solid', path: ['residualMoisturePct'], kind: 'num', words: ['殘餘水分', '水分', 'residualmoisture', 'residualmoisturepct', 'moisture'] },
  tgC: { dest: 'solid', path: ['tgC'], kind: 'num', words: ['玻璃轉移溫度', 'tg', 'tgc'] },
  tgDryC: { dest: 'solid', path: ['tgDryC'], kind: 'num', words: ['乾態玻璃轉移溫度', '乾態tg', 'tgdry', 'tgdryc'] },
  gordonTaylorK: { dest: 'solid', path: ['gordonTaylorK'], kind: 'num', words: ['gordontaylor係數', 'gordontaylork', 'gordontaylor', 'gtk'] },
  cakeMg: { dest: 'solid', path: ['cakeMg'], kind: 'num', words: ['餅重', '凍乾餅重量', 'cake', 'cakemg'] },
  reconstitutionDay: { dest: 'solid', path: ['reconstitution', 'day'], kind: 'num', words: ['第幾天重構', '重構日', 'reconstitutionday', 'reconday'] },
  inUseDays: { dest: 'solid', path: ['reconstitution', 'inUseDays'], kind: 'num', words: ['重構後天數', '重構後放幾天', 'inusedays'] },
  inUseTempC: { dest: 'solid', path: ['reconstitution', 'inUseTempC'], kind: 'num', words: ['重構後溫度', '重構後放在幾度', 'inusetemp', 'inusetempc'] },
};
const GAS_WORDS = { air: ['air', '空氣'], nitrogen: ['nitrogen', 'n2', '氮', '氮氣'], argon: ['argon', 'ar', '氬', '氬氣'] };
const FORM_WORDS = { powder: ['powder', '粉劑', '粉末', '乾粉'], lyophilised: ['lyophilised', 'lyophilized', 'lyophilisate', 'freezedried', '凍乾', '凍晶', '冷凍乾燥'] };

const matchWord = (table, value) => { const v = norm(value); return Object.keys(table).find(k => table[k].some(w => norm(w) === v)) ?? null; };
const matchCol = value => { const v = norm(value).replace(/\s|_/g, ''); return Object.keys(COL).find(k => COL[k].some(w => norm(w).replace(/\s|_/g, '') === v)) ?? null; };

/** 一行 CSV → 欄位陣列。認得雙引號裡的逗號與兩個雙引號代表的一個引號 */
export function splitCsvLine(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',' || c === '\t') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map(s => s.trim());
}

function fail(issues) { const e = new Error(issues.map(x => x.zh).join('；')); e.issues = issues; throw e; }

/**
 * 「條件」那一列 → 塞進 formulation（製劑條件）或 solid（粉劑與凍乾）的對應格。
 * 看不懂的鍵或讀不出來的數字都進 issues，不默默吞掉。
 */
function conditionRow(cells, form, solid, issues) {
  const key = Object.keys(CONDITION).find(k => CONDITION[k].words.some(w => norm(w) === norm(cells[1]).replace(/\s|_|－|–/g, '')));
  if (!key) return issues.push(bi(`條件那一列的「${cells[1] || '（空的）'}」看不懂`, `the condition row's "${cells[1] || '(empty)'}" is not recognised`));
  const spec = CONDITION[key];
  const num = v => { const s = String(v ?? '').replace(/,/g, '').trim(); if (s === '') return null; const n = Number(s); return isNum(n) ? n : undefined; };
  const put = (path, value) => { let o = spec.dest === 'solid' ? solid : form; for (const p of path.slice(0, -1)) o = (o[p] ??= {}); o[path.at(-1)] = value; };

  if (spec.kind === 'profile') {
    const pH = num(cells[2]), k = num(cells[3]);
    if (pH === undefined || k === undefined || pH === null || k === null) return issues.push(bi(`條件「${cells[1]}」要給 pH 跟相對速率兩個數字，例如「條件,phProfile,5,1」，收到 ${cells.slice(2).join('、') || '（空的）'}`, `the condition "${cells[1]}" needs a pH and a relative rate, e.g. "condition,phProfile,5,1", received ${cells.slice(2).join(', ') || '(empty)'}`));
    (form.phProfile ??= []).push({ pH, kRelative: k });
    return undefined;
  }
  if (spec.kind === 'num') {
    const v = num(cells[2]);
    if (v === undefined) return issues.push(bi(`條件「${cells[1]}」要是數字，收到 ${cells[2]}`, `the condition "${cells[1]}" must be a number, received ${cells[2]}`));
    if (v !== null) put(spec.path, v);
    return undefined;
  }
  const raw = String(cells[2] ?? '').trim();
  if (raw === '') return undefined;                       // 空著就是沒填，不要變成空字串
  // 氣體與劑型認得中英文好幾種寫法；對不上的字原樣放進去，由 formulationErrors／solidErrors 去擋並講明收到什麼
  const table = key === 'headspaceGas' ? GAS_WORDS : key === 'form' ? FORM_WORDS : null;
  put(spec.path, table === null ? raw : (matchWord(table, raw) ?? raw));
  return undefined;
}

function fromJson(obj) {
  const issues = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail([bi('這份 JSON 不是一個配方物件', 'this JSON is not a formulation object')]);
  const rows = [];
  const push = (ing, role, where) => {
    if (!ing || typeof ing !== 'object') return issues.push(bi(`${where}要是一個物件`, `${where} must be an object`));
    const name = String(ing.name ?? '').trim();
    if (!name) issues.push(bi(`${where}沒有名稱`, `${where} has no name`));
    const mg = typeof ing.mgPerMl === 'string' ? Number(ing.mgPerMl) : ing.mgPerMl;
    if (!isNum(mg) || mg <= 0) issues.push(bi(`${where}的毫克／毫升要大於 0`, `${where}: mg/mL must be greater than 0`));
    // 結構（SMILES）帶著走：存檔時寫進去的，帶回來就不必再查一次 PubChem，歸類也才接得上結構那條路
    if (name && isNum(mg) && mg > 0) rows.push({ name, mgPerMl: mg, role, ...(isText(ing.smiles) ? { smiles: ing.smiles.trim() } : {}) });
  };
  if (obj.active) push(obj.active, 'active', '有效成分');
  for (const [i, o] of (Array.isArray(obj.others) ? obj.others : []).entries())
    push(o, matchWord(ROLE_WORDS, o?.role) ?? (ROLES.includes(o?.role) ? o.role : 'other'), `第 ${i + 1} 味其他成分`);
  if (issues.length) fail(issues);
  return {
    name: String(obj.name ?? '').trim(),
    container: matchWord(CONTAINER_WORDS, obj.container) ?? (CONTAINERS.includes(obj.container) ? obj.container : null),
    limitPct: isNum(obj.limitPct) ? obj.limitPct : null,
    stability: obj.stability && typeof obj.stability === 'object'
      ? { lowC: obj.stability.lowC ?? null, lowLossPct: obj.stability.lowLossPct ?? null, highC: obj.stability.highC ?? null, highLossPct: obj.stability.highLossPct ?? null }
      : null,
    // 製劑條件原樣帶進來：每一格的範圍由 src/formulation.js 的 formulationErrors 檢查（validateMix 會叫它），這裡只認形狀
    formulation: obj.formulation && typeof obj.formulation === 'object' && !Array.isArray(obj.formulation) ? obj.formulation : null,
    // 粉劑與凍乾同上，由 src/solid.js 的 solidErrors 檢查。固體的安定性試驗表走這條路帶進來（CSV 的條件列填不下一整張表）
    solid: obj.solid && typeof obj.solid === 'object' && !Array.isArray(obj.solid) ? obj.solid : null,
    rows,
  };
}

function fromCsv(text) {
  const meta = {}, issues = [];
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '');
  let head = null, cols = null;
  const rows = [], form = {}, solid = {};
  for (const line of lines) {
    const cells = splitCsvLine(line.replace(/^#\s*/, ''));
    // 「條件」那一列：表頭上下都認，不會被當成一味成分
    if (CONDITION_ROW.some(w => norm(w) === norm(cells[0]))) { conditionRow(cells, form, solid, issues); continue; }
    if (line.startsWith('#')) { // 表頭上方的設定行
      const key = Object.keys(META).find(k => META[k].some(w => norm(w) === norm(cells[0])));
      if (key) meta[key] = cells[1] ?? '';
      continue;
    }
    if (!head) { // 第一行不是設定行就是欄位標頭
      cols = cells.map(matchCol);
      if (!cols.includes('name') || !cols.includes('mgPerMl')) {
        fail([bi(`第一行要是欄位標頭，至少有「成分」與「毫克每毫升」兩欄，收到：${cells.join('、') || '（空的）'}`,
          `the first row must be a header with at least a name column and a mg/mL column, received: ${cells.join(', ') || '(empty)'}`)]);
      }
      head = cells; continue;
    }
    const get = k => { const i = cols.indexOf(k); return i < 0 ? '' : (cells[i] ?? ''); };
    const name = get('name').trim();
    if (!name) continue; // 空白列跳過
    const mg = Number(get('mgPerMl').replace(/,/g, ''));
    if (!isNum(mg) || mg <= 0) { issues.push(bi(`「${name}」的毫克／毫升要大於 0，收到 ${get('mgPerMl') || '（空的）'}`, `"${name}": mg/mL must be greater than 0, received ${get('mgPerMl') || '(empty)'}`)); continue; }
    const roleCell = get('role');
    const role = roleCell ? matchWord(ROLE_WORDS, roleCell) : null;
    if (roleCell && !role) issues.push(bi(`「${name}」的角色看不懂：${roleCell}`, `"${name}": role not recognised: ${roleCell}`));
    rows.push({ name, mgPerMl: mg, role: role ?? (rows.length === 0 ? 'active' : 'other') }); // 沒寫角色時，第一味當有效成分
  }
  if (issues.length) fail(issues);
  const num = v => { const s = String(v ?? '').replace(/,/g, '').trim(); if (s === '') return null; const n = Number(s); return isNum(n) ? n : null; }; // 沒寫就是沒寫：空字串不可以變成 0
  const st = { lowC: num(meta.lowC), lowLossPct: num(meta.lowLossPct), highC: num(meta.highC), highLossPct: num(meta.highLossPct) };
  return {
    name: (meta.name ?? '').trim(),
    container: matchWord(CONTAINER_WORDS, meta.container),
    limitPct: num(meta.limitPct),
    stability: Object.values(st).every(v => v === null) ? null : st,
    formulation: Object.keys(form).length ? form : null, // 一列條件都沒有就是 null，跟以前一樣
    solid: Object.keys(solid).length ? solid : null,      // 同上：一列固體的條件都沒有就是 null
    rows,
  };
}

/**
 * 一份配方檔（CSV 或 JSON）→ { name, container, limitPct, stability, formulation, solid, rows }。
 * rows 的每一味只有名稱、毫克／毫升、角色：分子量與描述符要再查。
 * 看不懂的地方一律丟 Error，訊息放在 err.issues（中英各一份）。
 */
export function parseIntake(text) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!raw) fail([bi('檔案是空的', 'the file is empty')]);
  const out = raw.startsWith('{') ? fromJson(JSON.parse(raw)) : fromCsv(raw);
  if (!out.rows.length) fail([bi('這份檔案裡一味成分都沒有', 'this file has no ingredients')]);
  if (out.rows.length > MAX_ROWS) fail([bi(`一份配方最多 ${MAX_ROWS} 味，收到 ${out.rows.length} 味`, `at most ${MAX_ROWS} ingredients per formulation, received ${out.rows.length}`)]);
  const actives = out.rows.filter(r => r.role === 'active');
  if (actives.length === 0) out.rows[0].role = 'active'; // 沒有人標有效成分：第一味當它
  else if (actives.length > 1) fail([bi(`有效成分只能有一味，收到 ${actives.length} 味：${actives.map(r => r.name).join('、')}`, `only one active ingredient is allowed, received ${actives.length}: ${actives.map(r => r.name).join(', ')}`)]);
  return out;
}

/** 配好的配方 → 可以存起來、下次再帶進來的 JSON */
export function toIntakeJson(mix) {
  const ing = o => ({ name: o.name, mgPerMl: o.mgPerMl, ...(o.cid ? { cid: o.cid } : {}), ...(isText(o.smiles) ? { smiles: o.smiles.trim() } : {}) });
  return JSON.stringify({
    name: mix.name ?? '', container: mix.container ?? 'vial', limitPct: mix.limitPct ?? null,
    stability: mix.stability ?? null,
    // 沒填製劑條件就不要多出這一格：舊的配方匯出來跟以前逐字一樣
    ...(mix.formulation ? { formulation: mix.formulation } : {}),
    // 粉劑與凍乾同上：沒填就不要多出這一格
    ...(mix.solid ? { solid: mix.solid } : {}),
    active: mix.active ? ing(mix.active) : null,
    others: (mix.others ?? []).map(o => ({ ...ing(o), role: o.role })),
  }, null, 2);
}

/** 空白範本：使用者下載這一份，照著填自己的配方 */
export const INTAKE_TEMPLATE = [
  '# 名稱,我的配方',
  '# 容器,pen',
  '# 下限,95',
  '成分,毫克每毫升,角色',
  'insulin lispro,3.5,有效成分',
  'm-cresol,3.15,防腐劑',
  'glycerol,16,安定劑',
].join('\n');

export const INTAKE_LIMITS = Object.freeze({ maxRows: MAX_ROWS, roles: Object.freeze([...ROLES]), containers: Object.freeze([...CONTAINERS]) });

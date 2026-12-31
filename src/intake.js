// 帶自己的樣品進來：一張配方表（CSV 或 JSON）→ 自由配方表單吃得下的草稿。
// 這裡只解析文字，不連網也不碰畫面：每一味的分子量與描述符還是要 find.js 去查（本機 903 筆，查不到才連 PubChem）。
// 匯出走同一份 JSON，所以配好的東西存得下來、下次再帶進來。

const ROLES = ['active', 'buffer', 'preservative', 'stabiliser', 'other'];
const CONTAINERS = ['vial', 'pen'];
const MAX_ROWS = 60; // 一份配方最多 60 味：再多就不是人填的表了

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);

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
    if (name && isNum(mg) && mg > 0) rows.push({ name, mgPerMl: mg, role });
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
    rows,
  };
}

function fromCsv(text) {
  const meta = {}, issues = [];
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '');
  let head = null, cols = null;
  const rows = [];
  for (const line of lines) {
    const cells = splitCsvLine(line.replace(/^#\s*/, ''));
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
    rows,
  };
}

/**
 * 一份配方檔（CSV 或 JSON）→ { name, container, limitPct, stability, rows }。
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
  const ing = o => ({ name: o.name, mgPerMl: o.mgPerMl, ...(o.cid ? { cid: o.cid } : {}) });
  return JSON.stringify({
    name: mix.name ?? '', container: mix.container ?? 'vial', limitPct: mix.limitPct ?? null,
    stability: mix.stability ?? null,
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

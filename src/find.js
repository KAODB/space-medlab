// 查結構：使用者打一個藥名 → 去 PubChem 查 CID、分子量、結構式與八個描述符，組成 mix.js 吃得下的一味成分（補上 mgPerMl 就能用）。
// 瀏覽器裡直接 fetch PUG-REST：它回 access-control-allow-origin: *，不用自己架轉送。只查不算：不碰畫面，也不替使用者補數字——
// 描述符缺一個就把整組 d 設成 null、缺的寫進 missing。類推引擎寧可拒絕回答，也不要拿補零的描述符去算：補零會讓它找到完全不像的鄰居。
// 八個描述符的順序直接跟 koh.js 要，不在這裡另抄一份。抄一份總有一天會對不起來，而順序錯了不會壞掉，只會安靜地算錯。
import { DESCRIPTOR_KEYS } from './koh.js';

const PUG = 'https://pubchem.ncbi.nlm.nih.gov/rest/pug';
const AUTO = 'https://pubchem.ncbi.nlm.nih.gov/rest/autocomplete/compound';
const TIMEOUT_MS = 12000;   // 等一次 PubChem 多久。PUG-REST 自己的上限是 30 秒，但使用者在輸入框前面等不了那麼久
const SUGGEST_LIMIT = 10, MAX_SUGGEST = 50;
// PubChem 2026 年把屬性欄位 CanonicalSMILES 改名成 SMILES。照舊名要，它回來的是 ConnectivitySMILES 這個欄位，
// 讀 CanonicalSMILES 只會拿到空的——所以這裡一律要 SMILES，也只讀 SMILES。
const PLAIN = ['MolecularWeight', 'MolecularFormula', 'SMILES'];

const bi = (zh, en) => ({ zh, en });
const isText = x => typeof x === 'string' && x.trim() !== '';
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const joinBi = (list, zh, en) => bi(list.map(x => x.zh).join(zh), list.map(x => x.en).join(en));
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const quote = s => `\u300c${s}\u300d`; // 把使用者打的字夾起來，訊息才看得出是哪一格出事

/** 出事一律從這裡丟。kind 分得出是哪一種（input／network／timeout／abort／http／badJson），why 是中英文各一份，讓畫面照實講。 */
const fail = (kind, zh, en, extra = {}) => {
  const err = new Error(`find\uff1a${zh}`);
  Object.assign(err, { kind, why: bi(zh, en) }, extra);
  throw err;
};
const need = (ok, zh, en) => { if (!ok) fail('input', zh, en); };

/** 把 opts 檢查過、補上預設值。預設用 globalThis.fetch（要 bind：瀏覽器的 fetch 拔下來單獨叫會丟 Illegal invocation），逾時 12 秒。 */
function options(o) {
  need(o === undefined || isObj(o), 'opts 要是一個物件', 'opts must be an object');
  const given = o ?? {};
  const fetchImpl = given.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  need(typeof fetchImpl === 'function', '這個環境沒有 fetch：請用 opts.fetchImpl 傳一個進來', 'This environment has no fetch: pass one in as opts.fetchImpl');
  const timeoutMs = given.timeoutMs ?? TIMEOUT_MS;
  need(isNum(timeoutMs) && timeoutMs > 0, `opts.timeoutMs 要是大於 0 的數字，收到 ${given.timeoutMs}`, `opts.timeoutMs must be a number greater than 0, received ${given.timeoutMs}`);
  const signal = given.signal ?? null;
  need(signal === null || typeof signal?.addEventListener === 'function', 'opts.signal 要是 AbortSignal 或 null', 'opts.signal must be an AbortSignal or null');
  const limit = given.limit ?? SUGGEST_LIMIT;
  need(Number.isInteger(limit) && limit > 0 && limit <= MAX_SUGGEST, `opts.limit 要是 1 到 ${MAX_SUGGEST} 之間的整數，收到 ${given.limit}`, `opts.limit must be a whole number between 1 and ${MAX_SUGGEST}, received ${given.limit}`);
  return { fetchImpl, timeoutMs, signal, limit, suggestFallback: given.suggestFallback ?? true };
}

/**
 * 問 PubChem 一個網址，回 JSON。查無此物（404 或 PUGREST.NotFound）回 null：那不是錯誤，是答案。
 * 逾時、連不上、被取消、回非 200、回的不是 JSON 都 throw，kind 分得出是哪一種。
 */
async function ask(url, o) {
  // 已經被取消就不要再打出去。也不能只掛 abort 事件等它：已經 abort 過的 signal 不會再送一次事件，那樣會一直掛著
  if (o.signal?.aborted) fail('abort', '這次查詢在送出之前就被取消了', 'This lookup was cancelled before the request was sent', { url });
  const timer = AbortSignal.timeout(o.timeoutMs);
  const signal = o.signal ? AbortSignal.any([timer, o.signal]) : timer;
  let res;
  try {
    res = await o.fetchImpl(url, { signal, headers: { accept: 'application/json' } });
  } catch (err) {
    const why = String(err?.message ?? err);
    if (timer.aborted) fail('timeout', `問 PubChem 超過 ${o.timeoutMs / 1000} 秒還沒有回應`, `PubChem did not respond within ${o.timeoutMs / 1000} s`, { url });
    if (o.signal?.aborted) fail('abort', '這次查詢被取消了', 'This lookup was cancelled', { url });
    fail('network', `連不上 PubChem\uff08${why}\uff09`, `Could not reach PubChem (${why})`, { url, cause: err });
  }
  need(isObj(res) && Number.isInteger(res.status), 'opts.fetchImpl 沒有回一個 Response', 'opts.fetchImpl did not return a Response');
  if (res.status === 404) return null;
  if (res.status < 200 || res.status >= 300) fail('http', `PubChem 回 ${res.status}\uff0c不是查不到這個藥，是它那邊出問題`, `PubChem returned ${res.status}; this is a problem at their end, not a compound that cannot be found`, { url, status: res.status });
  let json;
  try { json = await res.json(); } catch (err) { fail('badJson', `PubChem 回的不是 JSON\uff08${String(err?.message ?? err)}\uff09`, `PubChem did not return JSON (${String(err?.message ?? err)})`, { url, status: res.status, cause: err }); }
  if (isObj(json?.Fault)) {
    if (String(json.Fault.Code ?? '').endsWith('NotFound')) return null;
    fail('http', `PubChem 回了一個錯誤：${json.Fault.Code ?? ''} ${json.Fault.Message ?? ''}`.trim(), `PubChem returned a fault: ${json.Fault.Code ?? ''} ${json.Fault.Message ?? ''}`.trim(), { url, status: res.status });
  }
  return json;
}

/** 藥名 → CID 清單（照 PubChem 給的順序）。查不到回空陣列。 */
async function cidsFor(name, o) {
  const json = await ask(`${PUG}/compound/name/${encodeURIComponent(name)}/cids/JSON`, o);
  const cids = json?.IdentifierList?.CID;
  return Array.isArray(cids) ? cids.filter(Number.isInteger) : [];
}

/** 前綴 → PubChem autocomplete 的候選藥名，給輸入框用。沒有命中回空陣列（它連 dictionary_terms 這個欄位都不會給）。 */
export async function suggest(prefix, opts) {
  const o = options(opts);
  need(isText(prefix), '要給一段藥名的開頭，不能是空白', 'A name prefix is required and cannot be blank');
  const json = await ask(`${AUTO}/${encodeURIComponent(prefix.trim())}/json?limit=${o.limit}`, o);
  const list = json?.dictionary_terms?.compound;
  return freeze(Array.isArray(list) ? list.filter(isText).map(s => s.trim()).slice(0, o.limit) : []);
}

function whyOf({ asked, matched, cid, otherCidCount, missing, mw }) {
  const list = [matched === asked
    ? bi(`PubChem 比對到 ${quote(matched)}\uff0cCID ${cid}。`, `PubChem matched ${quote(matched)}, CID ${cid}.`)
    : bi(`PubChem 沒有 ${quote(asked)} 這個名稱，改用它自己建議的 ${quote(matched)}，比對到 CID ${cid}。這不一定是你要的那個藥，名稱要給使用者看過。`,
         `PubChem has no compound named ${quote(asked)}; its own suggestion ${quote(matched)} was used instead and matched CID ${cid}. This is not necessarily the compound you meant, so the matched name must be shown to the user.`)];
  if (otherCidCount > 0) list.push(bi(`這個名稱還對到另外 ${otherCidCount} 個 CID\uff08鹽類、異構物、混合物都會各有一個\uff09，這裡取 PubChem 排第一個。`,
    `The name also matches ${otherCidCount} other CID(s) — salts, isomers and mixtures each have their own — and the first one PubChem returned was taken.`));
  if (mw === null) list.push(bi('PubChem 沒有給分子量，算不出莫耳濃度。', 'PubChem gave no molecular weight, so no molar concentration can be computed.'));
  if (missing.length) list.push(bi(`描述符缺了 ${missing.join('、')}\uff08離子與鹽類常常沒有 XLogP\uff09。八個缺一個就不能拿來找相像的化合物，所以整組留空，不補零。`,
    `The descriptors ${missing.join(', ')} are missing (ions and salts often have no XLogP). One missing value out of the eight makes the set unusable for finding similar compounds, so the whole set is left blank rather than padded with zeros.`));
  return joinBi(list, '', ' ');
}

/**
 * 藥名 → 結構與描述符。回傳的物件補上 mgPerMl 就是 mix.js 的一味成分：
 * { cid, name（你問的那個字）, matchedName（PubChem 實際比對到的名稱）, mw, formula, smiles, d, missing, otherCidCount, viaSuggestion, why }。
 * d＝八個描述符，順序照 DESCRIPTOR_ORDER；任何一個查不到就是 null，缺哪幾個寫在 missing（mw 另外看，它不是描述符）。
 * 查無此藥回 null，不 throw。先試 name 端點，查不到再試 autocomplete 的第一個建議（opts.suggestFallback: false 可以關掉這一層）。
 * 名稱是中文或商品名時 PubChem 多半查不到，就回 null，不硬猜。
 */
export async function findCompound(name, opts) {
  const o = options(opts);
  need(isText(name), '要給一個藥名，不能是空白', 'A compound name is required and cannot be blank');
  const asked = name.trim();
  let matched = asked, cids = await cidsFor(asked, o);
  if (!cids.length && o.suggestFallback) {
    const [first] = await suggest(asked, { ...(opts ?? {}), limit: 1 });
    if (isText(first) && norm(first) !== norm(asked)) { matched = first.trim(); cids = await cidsFor(matched, o); }
  }
  if (!cids.length) return null;

  const cid = cids[0];
  const json = await ask(`${PUG}/compound/cid/${cid}/property/${[...PLAIN, ...DESCRIPTOR_KEYS].join(',')}/JSON`, o);
  const p = json?.PropertyTable?.Properties?.find(row => row?.CID === cid) ?? json?.PropertyTable?.Properties?.[0];
  if (!isObj(p)) return null; // CID 查得到、屬性查不到：當成查無此藥，不給半套資料

  // 描述符只收真的數字。0 是答案（Charge、TPSA 常常就是 0），空字串與 null 不是：Number('') 會變成 0，不能讓它混進去
  const d = DESCRIPTOR_KEYS.map(k => (isNum(p[k]) ? p[k] : null));
  const missing = DESCRIPTOR_KEYS.filter((_, i) => d[i] === null);
  const raw = p.MolecularWeight; // PubChem 回的是字串，例如 "206.28"
  const mwNum = isNum(raw) ? raw : (isText(raw) ? Number(raw.trim()) : NaN);
  const mw = Number.isFinite(mwNum) && mwNum > 0 ? mwNum : null;
  const otherCidCount = cids.length - 1;

  return freeze({
    cid, name: asked, matchedName: matched, mw,
    formula: isText(p.MolecularFormula) ? p.MolecularFormula.trim() : null,
    smiles: isText(p.SMILES) ? p.SMILES.trim() : null,
    d: missing.length ? null : d,
    missing, otherCidCount, viaSuggestion: matched !== asked,
    why: whyOf({ asked, matched, cid, otherCidCount, missing, mw }),
  });
}

export const DESCRIPTOR_ORDER = DESCRIPTOR_KEYS; // 同一個凍結陣列，不是複本：這樣就不可能跟 koh.js 對不起來
export const LIMITS = freeze({ timeoutMs: TIMEOUT_MS, suggestLimit: SUGGEST_LIMIT, maxSuggest: MAX_SUGGEST });

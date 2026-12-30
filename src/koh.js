// 類推引擎（read-across）：給一個分子的描述符，從有實測速率常數的化合物裡找最像的幾個，借它們的值推估這一個。
// 純計算：不 import、不碰畫面，資料由呼叫端傳進來（data/koh.json）。查得到實測值就不推估；推不出來一律回 null，不用 0 代替。
// 方法：把描述符各自標準化後算歐氏距離，取最近的幾個，在 log10(k) 上按距離加權平均。這是「描述符距離」的類推，不是訓練過的模型，回傳的 grade 照實寫。
const DESCRIPTORS = ['XLogP', 'TPSA', 'HBondDonorCount', 'HBondAcceptorCount', 'RotatableBondCount', 'Complexity', 'HeavyAtomCount', 'Charge'];
const NEIGHBOURS = 5;            // 借幾個鄰居。少了不穩，多了把不像的也拉進來
const MAX_DISTANCE = 3.0;        // 標準化後的距離上限：比這更遠就不算「像」，寧可回答不知道
const DIFFUSION_LIMIT = 1.2e10;  // 小分子在水裡的擴散極限。庫裡有 91 筆超過它，那是大分子或錯合物：
// 它們的速率常數高是因為碰撞截面大、反應位置多，描述符看不出這件事，所以**不拿來當小分子的類推來源**。
// （直接查實測值時照樣查得到，那是原文量到的數字。）先前的做法是照借、再把結果夾在極限上，
// 結果 ondansetron、midazolam、ketamine、amiodarone 四個藥都停在天花板上，還掛著「理」當推估值講——
// 夾到上限其實是「這次推估失效」的訊號，不是一個答案。

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`koh：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = x => isText(x?.zh) && isText(x?.en);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = xs => { const m = mean(xs); return Math.sqrt(mean(xs.map(x => (x - m) ** 2))); };

const loaded = new WeakSet();
const check = lib => need(loaded.has(lib), '第一個參數要是 loadKoh() 的回傳值');

export function loadKoh(json) {
  need(json && typeof json === 'object', '資料不是物件');
  need(json.schema === 'koh/1', `schema 要是 koh/1，收到 ${json.schema}`);
  need(isBi(json.what) && isText(json.source?.citation) && isText(json.source?.doi), '缺 what 或 source');
  need(Array.isArray(json.descriptorKeys) && json.descriptorKeys.join() === DESCRIPTORS.join(), `descriptorKeys 要照順序是 ${DESCRIPTORS.join('、')}`);
  need(Array.isArray(json.rows) && json.rows.length > 0, 'rows 是空的');
  const lib = structuredClone(json);
  lib.rows.forEach((r, i) => {
    need(isText(r.name) && Number.isFinite(r.k) && r.k > 0, `第 ${i + 1} 列（${r.name}）沒有名稱或速率常數`);
    need(Number.isInteger(r.cid) && isText(r.smiles) && Number.isFinite(r.mw), `第 ${i + 1} 列（${r.name}）沒有結構`);
    need(Array.isArray(r.d) && r.d.length === DESCRIPTORS.length && r.d.every(Number.isFinite), `第 ${i + 1} 列（${r.name}）的描述符不全`);
    need(isText(r.chk), `第 ${i + 1} 列（${r.name}）沒有對帳結果`);
  });
  // 標準化用的平均與標準差，從這份資料自己算；標準差是 0 的那一維不參與距離（全部一樣，分不出遠近）
  const cols = DESCRIPTORS.map((_, j) => lib.rows.map(r => r.d[j]));
  lib.stats = { mean: cols.map(mean), sd: cols.map(c => sd(c) || 0) };
  lib.byCid = new Map(lib.rows.map(r => [r.cid, r]));
  lib.byName = new Map(lib.rows.map(r => [norm(r.name), r]));
  // 同一個 CID 不只一列是常態，不是例外：彙編常常把同一個分子的中性型與共軛酸各列一條（Adrenaline／Adrenaline, conjugate acid
  // 都是 CID 5816，差 1.4 倍，一個量在 pH 9.2、一個在 pH 1）。byCid 是 new Map(...)，重複的鍵後面蓋前面，
  // 所以 measured() 會安靜地回其中一列。這裡另外留一份「這個 CID 有哪幾列」，讓 measured() 講得出它挑了其中一個。
  lib.rowsByCid = new Map();
  for (const r of lib.rows) lib.rowsByCid.set(r.cid, [...(lib.rowsByCid.get(r.cid) ?? []), r]);
  loaded.add(freeze(lib));
  return lib;
}

/**
 * 查實測值。查得到就不必推估。
 * 回傳除了那一列本身，還會講清楚它是怎麼對上的，免得呼叫端拿到一個換過的東西卻不知道：
 *   matchedBy  'cid'｜'name'：是靠編號還是靠名稱對上的
 *   cidMismatch 給了 cid 卻是靠名稱對上、而且那一列的 cid 不一樣時，記下要的跟拿到的（否則是 null）
 *   siblings   同一個 CID 的其他列（共軛酸、不同 pH 的同一個分子，或編號本身給錯）。沒有就是空陣列
 */
export function measured(lib, { cid, name } = {}) {
  check(lib);
  const byCid = cid != null ? lib.byCid.get(cid) ?? null : null;
  const byName = !byCid && isText(name) ? lib.byName.get(norm(name)) ?? null : null;
  const row = byCid ?? byName;
  if (!row) return null;
  return freeze({
    ...row, kind: 'measured', matchedBy: byCid ? 'cid' : 'name',
    cidMismatch: !byCid && cid != null && row.cid !== cid ? { asked: cid, got: row.cid } : null,
    siblings: (lib.rowsByCid.get(row.cid) ?? []).filter(r => r !== row),
  });
}

const z = (lib, d) => d.map((v, j) => (lib.stats.sd[j] ? (v - lib.stats.mean[j]) / lib.stats.sd[j] : 0));
const dist = (a, b) => Math.sqrt(a.reduce((s, v, j) => s + (v - b[j]) ** 2, 0));

/** 最像的幾個化合物，近到遠。exclude＝不要把自己算進去（查得到實測值時就是自己） */
export function neighbours(lib, descriptors, { n = NEIGHBOURS, exclude = null, donorsOnly = false } = {}) {
  check(lib);
  need(Array.isArray(descriptors) && descriptors.length === DESCRIPTORS.length && descriptors.every(Number.isFinite), `描述符要是 ${DESCRIPTORS.length} 個數字`);
  const t = z(lib, descriptors);
  return freeze(lib.rows
    .filter(r => r.cid !== exclude && (!donorsOnly || r.k <= DIFFUSION_LIMIT))
    .map(r => ({ row: r, distance: dist(t, z(lib, r.d)) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, n));
}

/**
 * 推估一個分子的速率常數。回傳 value（推估值）、from（借了哪幾個）、foldSpread（鄰居之間差幾倍）、grade。
 * 查得到實測值就直接回那個值（grade '文'）；沒有、而且最近的鄰居也不夠像，就回 null（grade '空'）。
 */
export function estimateKOH(lib, { cid, name, descriptors } = {}) {
  check(lib);
  const hit = measured(lib, { cid, name });
  if (hit) {
    const zh = [`這個化合物在原始彙編裡就有實測值：${hit.k.toPrecision(3)} L/(mol·s)（第 ${hit.page} 頁，第 ${hit.n} 條，列名 ${hit.name}）。`];
    const en = [`This compound has a measured value in the source compilation: ${hit.k.toPrecision(3)} L/(mol·s) (page ${hit.page}, entry ${hit.n}, listed as ${hit.name}).`];
    if (hit.cidMismatch) {
      zh.push(`你給的編號是 CID ${hit.cidMismatch.asked}，彙編裡沒有這個編號；這一列是靠名稱對上的，它自己的編號是 CID ${hit.cidMismatch.got}，不一定是同一個東西。`);
      en.push(`The id given was CID ${hit.cidMismatch.asked}, which is not in the compilation; this row was matched by name and carries CID ${hit.cidMismatch.got}, which is not necessarily the same substance.`);
    }
    if (hit.siblings.length) {
      const others = hit.siblings.map(r => `${r.name} ${r.k.toPrecision(2)}（pH ${r.ph ?? '原文未標'}）`).join('、');
      zh.push(`同一個 CID ${hit.cid} 在彙編裡還有另外 ${hit.siblings.length} 列：${others}。這裡取的是「${hit.name}」（pH ${hit.ph ?? '原文未標'}）那一條，不是唯一的一條——帶電狀態與 pH 不同，值就不同，要哪一條由你的配方 pH 決定。`);
      en.push(`CID ${hit.cid} has ${hit.siblings.length} further row(s) in the compilation: ${hit.siblings.map(r => `${r.name} ${r.k.toPrecision(2)} (pH ${r.ph ?? 'not stated'})`).join('; ')}. The row taken here is "${hit.name}" (pH ${hit.ph ?? 'not stated'}), which is not the only one: the value depends on the charge state and the pH, and which row applies is decided by the pH of your formulation.`);
    }
    return freeze({ value: hit.k, kind: 'measured', grade: '文', from: [], foldSpread: null, row: hit, why: bi(zh.join(''), en.join(' ')) });
  }
  if (!Array.isArray(descriptors)) return freeze({ value: null, kind: null, grade: '空', from: [], foldSpread: null, row: null,
    why: bi('沒有這個化合物的實測值，也沒有可以拿來類推的描述符。', 'There is no measured value for this compound and no descriptors to read across from.') });
  const near = neighbours(lib, descriptors, { exclude: cid ?? null, donorsOnly: true });
  const usable = near.filter(x => x.distance <= MAX_DISTANCE);
  if (usable.length < 2) return freeze({ value: null, kind: null, grade: '空', from: near, foldSpread: null, row: null,
    why: bi(`資料裡沒有夠像的化合物（最近的距離 ${near[0]?.distance.toPrecision(3) ?? '—'}，上限 ${MAX_DISTANCE}），不推估。`,
            `No compound in the data is similar enough (nearest distance ${near[0]?.distance.toPrecision(3) ?? '—'}, limit ${MAX_DISTANCE}); no estimate is made.`) });
  // 在 log10(k) 上按 1/(距離+ε) 加權平均。速率常數跨好幾個數量級，算術平均會被最大的那個蓋掉
  const eps = 0.25, w = usable.map(x => 1 / (x.distance + eps));
  const logs = usable.map(x => Math.log10(x.row.k));
  const logK = logs.reduce((s, v, i) => s + v * w[i], 0) / w.reduce((a, b) => a + b, 0);
  const value = 10 ** logK; // 鄰居都在極限以下，加權對數平均不可能超過，不需要夾
  need(value <= DIFFUSION_LIMIT * 1.000001, `推估值 ${value} 超過擴散極限，表示有超限的化合物被當成類推來源`);
  const spread = 10 ** (Math.max(...logs) - Math.min(...logs)); // 鄰居之間差幾倍
  return freeze({
    value, kind: 'readAcross', grade: '理', from: usable, foldSpread: spread, row: null,
    why: bi(`沒有實測值，從描述符最接近的 ${usable.length} 個化合物類推：${usable.map(x => x.row.name).join('、')}。它們之間差 ${spread.toPrecision(2)} 倍，推估值 ${value.toPrecision(3)} L/(mol·s) 要當成同一個量級的估計，不是測出來的數字。`,
            `No measured value; read across from the ${usable.length} compounds closest in descriptor space: ${usable.map(x => x.row.name).join(', ')}. They differ among themselves by a factor of ${spread.toPrecision(2)}, so the estimate of ${value.toPrecision(3)} L/(mol·s) should be read as an order-of-magnitude figure, not a measurement.`),
  });
}

export const DESCRIPTOR_KEYS = freeze([...DESCRIPTORS]);
// 名稱比對用的正規化（小寫、去掉非英數）。src/salt.js 要拿同一個函式去對名稱變體，不自己抄一份：
// 抄一份總有一天會對不起來，而對不起來不會壞掉，只會安靜地查不到。
export const normaliseName = norm;
export const LIMITS = freeze({ neighbours: NEIGHBOURS, maxDistance: MAX_DISTANCE, diffusionLimit: DIFFUSION_LIMIT });

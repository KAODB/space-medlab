// 鑽取報告的資料層：把一次 simulate() 的結果排成「整瓶 → 哪一軸 → 哪個成分搶走自由基 → 同一個分子的四個層次 → 胺基酸」，一次只看一層。
// 只整理、不算物理：數字全部來自 result（plan.js 的 simulate()）與 product（loadProduct 過的那一份）。不碰畫面、不處理語言（中英文兩份都回傳，由主程式挑）。
// null 是沒有數字，不是 0：軸的狀態用 kind 分成 number／zero／na／none 四種，主程式照 kind 決定那一列怎麼畫。
import { radicalShares } from './assay.js';

const LEVEL_IDS = ['amino-acids', 'chains', 'fold', 'hexamer']; // 同一個分子的四個放大倍率：小到大
const TOP_N = 5; // 胺基酸看前幾種
const fail = msg => { throw new Error(`report：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const texts = list => [...new Set(list.filter(s => typeof s === 'string' && s.trim() !== ''))]; // 出處文字：去掉空白的、去重，保持第一次出現的順序
const bigFirst = (a, b) => (b.share ?? -1) - (a.share ?? -1); // 由大到小；沒有數字的排最後（排序是穩定的，所以彼此之間保持引擎的順序）

// 引擎給的 used：null＝沒有數字；容器一直密封時真空是 0 配等級「—」（不適用）；結冰算得出來、沒結冰就是 0。
// 輻射或溫度剛好算出 0（例如完全沒有劑量）也歸在 zero：那是「算得出來、是 0」，不是沒有數字。
const kindOf = cell => cell.used === null ? 'none' : cell.used !== 0 ? 'number' : cell.grade === '—' ? 'na' : 'zero';

/** 一次 simulate() 的結果 → 鑽取報告的四層資料。回傳整份凍結 */
export function drilldown({ product, result } = {}) {
  need(result && typeof result === 'object', '要傳 { product, result }；result 是 plan.js 的 simulate() 回傳');
  need(result.final && typeof result.final === 'object', 'result 缺 final，不是 simulate() 的回傳');
  need(result.final.axes && result.final.loss, 'result.final 缺 axes 或 loss');
  need(result.plan && Array.isArray(result.plan.parts) && result.plan.parts.length > 0, 'result.plan.parts 是空的');
  need(Number.isFinite(result.plan.days), `result.plan.days 要是數字，收到 ${result.plan?.days}`);
  need(product && typeof product === 'object', '要傳 product（loadProduct() 的回傳值）');
  need(Array.isArray(product.axes) && Array.isArray(product.parts) && Array.isArray(product.residues), 'product 缺 axes、parts 或 residues');
  need(Number.isFinite(product.limitPct) && typeof product.model?.protein === 'string', 'product 缺 limitPct 或 model.protein');
  need(Object.isFrozen(product), 'product 要是 loadProduct() 的回傳值（load 過的那一份整個是凍結的）');

  const { final } = result, allowancePct = 100 - product.limitPct;
  const radicals = radicalShares(product, result.plan.parts); // 成分代號不認得、product 沒 load 過，都在這裡 throw
  const rows = [...radicals.shares].sort(bigFirst);
  const lostOf = { radiation: final.loss.radPct, temperature: final.loss.heatPct }; // 含量損失只有這兩軸算得出來

  // 第一層：整瓶。六個軸照引擎的順序
  const axes = product.axes.map(a => {
    const cell = final.axes[a.id] ?? fail(`result.final.axes 缺 ${a.id}`);
    return {
      id: a.id, name: a.name, kind: kindOf(cell), lostPct: lostOf[a.id] ?? null, usedFrac: cell.used, grade: cell.grade, text: cell.why,
      canDrill: a.id === 'radiation' && cell.used !== null, // 現在只有輻射有成分分配；輻射本身沒有數字時下面也沒有東西可看
    };
  });

  // 第三層：同一個分子的四個層次，輻射那一欄
  const levels = LEVEL_IDS.map(id => {
    const q = product.parts.find(p => p.id === id) ?? fail(`product.parts 裡沒有 ${id} 這一層`);
    const c = q.cells?.radiation ?? fail(`${id} 少了 cells.radiation`);
    return { id, name: q.name, layer: q.layer, grade: c.grade, text: c.text, canDrill: id === 'amino-acids' && product.residues.length > 0 };
  });

  // 第四層：胺基酸。佔比用資料檔現成的 sharePct（相對反應性），不自己加總推
  const residues = product.residues
    .map(r => ({ name: r.name, abbr: r.abbr ?? null, count: r.count, share: Number.isFinite(r.sharePct) ? r.sharePct / 100 : null }))
    .sort(bigFirst);
  const top = residues.slice(0, TOP_N);
  const residueTop = { count: top.length, share: top.every(r => r.share !== null) ? top.reduce((s, r) => s + r.share, 0) : null };

  return freeze({
    top: {
      days: result.plan.days, lostPct: final.remainingPct === null ? null : 100 - final.remainingPct,
      remainingPct: final.remainingPct, limitPct: product.limitPct, allowancePct,
      daysToLimit: result.daysToLimit ?? null, limitingAxis: result.limitingAxis ?? null, axes,
    },
    // 第二層：輻射打出來的氫氧自由基被誰吃掉。分不出來時 share 是 null、shares 可能是空的，why 寫為什麼（例如選的是整瓶藥水，照上限算、沒有拆開）
    components: {
      shares: rows.map(s => ({ id: s.id, name: s.name, share: s.share, kOH: s.kOH, concMolPerL: s.concMolPerL, basis: s.basis, sources: s.sources, where: s.where, note: s.note })),
      notCompeting: radicals.notCompeting.map(n => ({ id: n.id, name: n.name, reason: n.reason, kOHBelow: n.kOHBelow, sources: n.sources, where: n.where })),
      complete: radicals.complete, why: radicals.why, mixture: radicals.mixture,
      topShare: radicals.shares.find(s => s.solute === product.model.protein)?.share ?? null,
    },
    levels, residues, residueTop,
    sources: texts([...axes.flatMap(a => final.axes[a.id].sources), ...rows.flatMap(s => s.sources), ...radicals.notCompeting.flatMap(n => n.sources),
      ...levels.map(l => product.parts.find(p => p.id === l.id).cells.radiation.source), ...product.residues.flatMap(r => r.sources ?? [])]),
  });
}

// 官能基比對：SMILES 字串 → 這個分子身上有哪幾種會先壞掉的官能基，以及哪一種先壞。
// 純計算：只 import 同樣純計算的 smiles.js，不碰畫面、不連網、不讀檔，不去 PubChem 查結構（那是 find.js 的事，這裡只吃字串）。
//
// 每一個官能基是一個寫死的圖形比對函式，旁邊附一條 SMARTS 字串當作給人看的定義——這不是通用的 SMARTS 引擎，
// 附的字串不會被執行。為什麼不裝現成的化學資訊套件，以及每一條的取捨，見 docs/結構歸類.md。

import { parseSmiles, neighboursOf } from './smiles.js';

const MAX_MW = 1000;   // 再大就不是小分子了：蛋白質與胜肽由 prior.js 的 rank 2 規則先接走，這裡不插手

// primary 照這個順序取第一個命中的（誰先壞）。理由寫在 docs/結構歸類.md
const PRIMARY_ORDER = ['betalactam', 'nucleoside', 'catechol', 'enediol', 'thiol', 'ester', 'amide', 'phenol'];
// also 的排序（primary 以外的全部，照同一套「誰先壞」往下排），這樣同一個分子每次回來的順序都一樣
const ALL_ORDER = ['betalactam', 'nucleoside', 'catechol', 'enediol', 'thiol', 'ester', 'lactone', 'amide',
  'carbamate', 'phenol', 'disulfide', 'thioether', 'asn-gly', 'phosphodiester'];

// 給人看的定義。寫成 SMARTS 是為了可以拿去別的工具對答案，程式本身不解析這些字串
const SMARTS = {
  betalactam: 'O=C1[NX3][#6][#6]1',
  nucleoside: '[#7;R]-[CX4;!R1]([OX2;R])  （環上的氮－醣環的端碳－環上的氧；氮與端碳之間那根鍵不在環上）',
  catechol: '[OX2H]-c:c-[OX2H]',
  enediol: '[OX2H]-[#6]=[#6]-[OX2H]',
  thiol: '[SX2H]',
  ester: '[CX3](=O)[OX2][#6]',
  lactone: '[CX3;R](=O)[OX2;R][#6;R]',
  amide: '[CX3](=O)[NX3]  （C－N 那根鍵不在環上，氮也不在芳香環上）',
  carbamate: '[NX3][CX3](=O)[OX2][#6]',
  phenol: 'c[OX2H]',
  disulfide: '[#16X2]-[#16X2]',
  thioether: '[#6][SX2;!R][#6]  （甲硫胺酸那一型：硫不在環上）',
  'asn-gly': '[NX3][CX4]([CH2][CX3](=O)[NX3H2])[CX3](=O)[NX3][CH2][CX3](=O)',
  phosphodiester: '[#6][OX2][PX4](=O)[OX2][#6]',
};

const NAME = {
  betalactam: { zh: 'β-內醯胺（四員環上的醯胺）', en: 'a beta-lactam (an amide inside a four-membered ring)' },
  nucleoside: { zh: '核苷（環上的氮接在醣環的端碳上）', en: 'a nucleoside (a ring nitrogen on the anomeric carbon of a sugar ring)' },
  catechol: { zh: '兒茶酚（芳香環上相鄰的兩個羥基）', en: 'a catechol (two adjacent hydroxyls on an aromatic ring)' },
  enediol: { zh: '烯二醇', en: 'an ene-diol' },
  thiol: { zh: '巰基', en: 'a thiol' },
  ester: { zh: '羧酸酯', en: 'a carboxylic ester' },
  lactone: { zh: '內酯（環上的酯）', en: 'a lactone (an ester inside a ring)' },
  amide: { zh: '醯胺（不在環上的）', en: 'an amide (not inside a ring)' },
  carbamate: { zh: '胺甲酸酯', en: 'a carbamate' },
  phenol: { zh: '酚羥基', en: 'a phenolic hydroxyl' },
  disulfide: { zh: '雙硫鍵', en: 'a disulfide' },
  thioether: { zh: '硫醚', en: 'a thioether' },
  'asn-gly': { zh: '天冬醯胺－甘胺酸序列', en: 'an asparagine-glycine sequence' },
  phosphodiester: { zh: '磷酸二酯', en: 'a phosphodiester' },
};

const bi = (zh, en) => ({ zh, en });
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const AROMATIC_EL = ['C', 'N', 'O', 'S', 'Se'];

/** 大小剛好是 sizes 裡那幾種的簡單環，每個環回一串原子索引。只找小環：官能基比對用不到大環 */
function smallRings(mol, sizes) {
  const max = Math.max(...sizes);
  const adj = mol.atoms.map(() => []);
  mol.bonds.forEach((b, k) => { adj[b.a].push({ to: b.b, bond: k }); adj[b.b].push({ to: b.a, bond: k }); });
  const out = [], seen = new Set();
  for (let v = 0; v < mol.atoms.length; v++) {
    const path = [v], onPath = new Set([v]);
    const dfs = (u, d) => {
      for (const e of adj[u]) {
        if (e.to === v) {
          if (d >= 3 && sizes.includes(d)) {
            const key = [...path].sort((x, y) => x - y).join(',');
            if (!seen.has(key)) { seen.add(key); out.push([...path]); }
          }
          continue;
        }
        if (e.to < v || onPath.has(e.to) || d >= max) continue;
        path.push(e.to); onPath.add(e.to);
        dfs(e.to, d + 1);
        path.pop(); onPath.delete(e.to);
      }
    };
    dfs(v, 1);
  }
  return out;
}

/**
 * 這個環算不算芳香環。PubChem 回的 SMILES 多半是凱庫勒式（大寫、雙鍵明寫），所以不能只看小寫的芳香標記：
 * 小寫全中就算；否則數 π 電子（環內雙鍵各出 1、環外雙鍵出 0、氮氧硫的孤對出 2），4n+2 才算。
 */
function isAromaticRing(mol, ring) {
  if (ring.some(k => !AROMATIC_EL.includes(mol.atoms[k].el))) return false;
  if (ring.every(k => mol.atoms[k].aromatic)) return true;
  const inRing = new Set(ring);
  let pi = 0;
  for (const k of ring) {
    const a = mol.atoms[k], nbs = neighboursOf(mol, k);
    const dblIn = nbs.some(e => inRing.has(e.to) && mol.bonds[e.bond].order === 2);
    const dblOut = nbs.some(e => !inRing.has(e.to) && mol.bonds[e.bond].order === 2);
    if (dblIn) pi += 1;
    else if (dblOut) pi += 0;                                              // 環外雙鍵（羰基）：不出電子，醌類就是這樣被排掉的
    else if (a.el === 'N' && nbs.length + a.hCount >= 3) pi += 2;           // 吡咯那一型的氮
    else if ((a.el === 'O' || a.el === 'S' || a.el === 'Se') && nbs.length === 2) pi += 2;
    else return false;                                                      // sp3 的碳：這個環不是芳香環
  }
  return pi === 6 || pi === 10;
}

/** 把一個分子整理成比對用得到的索引 */
function index(mol) {
  const nb = mol.atoms.map((_, k) => neighboursOf(mol, k));
  const rings = smallRings(mol, [5, 6]);
  const aromatic = rings.filter(r => isAromaticRing(mol, r));
  const aromaticAtoms = new Set(aromatic.flat());
  // 酚與兒茶酚只認全碳的芳香環（苯環那一型）：接在吡啶上的羥基會互變成吡啶酮，不是同一回事
  const carbocycle = new Set(aromatic.filter(r => r.every(k => mol.atoms[k].el === 'C')).flat());
  const el = k => mol.atoms[k].el;
  const dbl = (k, to) => nb[k].some(e => e.to === to && mol.bonds[e.bond].order === 2);
  const doubleTo = (k, element) => nb[k].filter(e => mol.bonds[e.bond].order === 2 && el(e.to) === element).map(e => e.to);
  // 羥基：氧、帶一個以上的氫、只接一個重原子、不帶電
  const isOH = k => el(k) === 'O' && mol.atoms[k].hCount >= 1 && nb[k].length === 1 && mol.atoms[k].charge === 0;
  // 羰基碳：碳，有一個只接它一個的雙鍵氧
  const carbonylO = k => (el(k) !== 'C' ? null : (doubleTo(k, 'O').find(o => nb[o].length === 1) ?? null));
  const bondBetween = (a, b) => nb[a].find(e => e.to === b)?.bond ?? null;
  const bondInRing = (a, b) => { const j = bondBetween(a, b); return j === null ? false : mol.bonds[j].inRing; };
  const ringSizeOf = (a, b) => { const j = bondBetween(a, b); return j === null ? null : mol.bonds[j].ringSize; };
  return { mol, nb, rings, aromatic, aromaticAtoms, carbocycle, el, dbl, doubleTo, isOH, carbonylO, bondBetween, bondInRing, ringSizeOf };
}

// ── 十四個比對函式。每一個回一串命中，命中裡的 atoms 是全域原子索引 ──
const MATCHERS = {
  // 四員環上的醯胺。環的大小直接看 C－N 那根鍵所在的最小環
  betalactam: ix => {
    const out = [];
    ix.mol.atoms.forEach((a, c) => {
      const o = ix.carbonylO(c); if (o === null) return;
      for (const e of ix.nb[c]) {
        if (ix.el(e.to) !== 'N' || ix.mol.bonds[e.bond].order !== 1) continue;
        if (ix.ringSizeOf(c, e.to) === 4) out.push([c, o, e.to]);
      }
    });
    return out;
  },
  // 環上的氮－端碳－環上的氧。端碳要是飽和的碳，C－O 那根鍵在環上、N－C 那根鍵不在環上（糖苷鍵是環外的）
  nucleoside: ix => {
    const out = [];
    ix.mol.atoms.forEach((a, c) => {
      if (a.el !== 'C' || a.aromatic) return;
      if (ix.nb[c].some(e => ix.mol.bonds[e.bond].order !== 1)) return;
      const ns = ix.nb[c].filter(e => ix.el(e.to) === 'N' && ix.mol.atoms[e.to].inRing && !ix.bondInRing(c, e.to));
      const os = ix.nb[c].filter(e => ix.el(e.to) === 'O' && ix.bondInRing(c, e.to));
      for (const n of ns) for (const o of os) out.push([n.to, c, o.to]);
    });
    return out;
  },
  // 芳香（全碳）環上相鄰的兩個羥基
  catechol: ix => {
    const out = [];
    ix.mol.bonds.forEach(b => {
      if (!ix.carbocycle.has(b.a) || !ix.carbocycle.has(b.b) || !b.inRing) return;
      const oa = ix.nb[b.a].map(e => e.to).filter(ix.isOH), ob = ix.nb[b.b].map(e => e.to).filter(ix.isOH);
      if (oa.length && ob.length) out.push([b.a, oa[0], b.b, ob[0]]);
    });
    return out;
  },
  // HO－C＝C－OH。芳香環上的那一對不算：凱庫勒式寫的兒茶酚長得一模一樣，但它是兒茶酚不是烯二醇
  enediol: ix => {
    const out = [];
    ix.mol.bonds.forEach(b => {
      if (b.order !== 2 || ix.el(b.a) !== 'C' || ix.el(b.b) !== 'C') return;
      if (ix.aromaticAtoms.has(b.a) || ix.aromaticAtoms.has(b.b)) return;
      const oa = ix.nb[b.a].map(e => e.to).filter(ix.isOH), ob = ix.nb[b.b].map(e => e.to).filter(ix.isOH);
      if (oa.length && ob.length) out.push([b.a, oa[0], b.b, ob[0]]);
    });
    return out;
  },
  thiol: ix => ix.mol.atoms.map((a, k) => k)
    .filter(k => ix.el(k) === 'S' && ix.mol.atoms[k].hCount >= 1 && ix.nb[k].length === 1).map(k => [k]),
  // 羧酸酯：羰基碳另外接一個單鍵氧，那個氧再接一個碳。羧酸（氧上有氫）不算，胺甲酸酯另外標
  ester: ix => {
    const out = [];
    ix.mol.atoms.forEach((a, c) => {
      const o = ix.carbonylO(c); if (o === null) return;
      if (ix.nb[c].some(e => ix.el(e.to) === 'N' && ix.mol.bonds[e.bond].order === 1)) return; // 那是胺甲酸酯
      for (const e of ix.nb[c]) {
        if (e.to === o || ix.el(e.to) !== 'O' || ix.mol.bonds[e.bond].order !== 1) continue;
        if (ix.mol.atoms[e.to].hCount >= 1) continue;                                           // 羧酸
        if (!ix.nb[e.to].some(x => x.to !== c && ix.el(x.to) === 'C')) continue;
        out.push([c, o, e.to]);
      }
    });
    return out;
  },
  // 內酯：酯，而且羰基碳跟那個氧之間的鍵在環上
  lactone: ix => MATCHERS.ester(ix).filter(m => ix.bondInRing(m[0], m[2])),
  // 醯胺：羰基碳接一個單鍵氮。C－N 在環上的是內醯胺（已經由 betalactam 或環本身處理），氮在芳香環上的不算
  amide: ix => {
    const out = [];
    ix.mol.atoms.forEach((a, c) => {
      const o = ix.carbonylO(c); if (o === null) return;
      if (ix.nb[c].some(e => e.to !== o && ix.el(e.to) === 'O' && ix.mol.bonds[e.bond].order === 1)) return; // 胺甲酸酯／碳酸酯
      for (const e of ix.nb[c]) {
        if (ix.el(e.to) !== 'N' || ix.mol.bonds[e.bond].order !== 1) continue;
        if (ix.bondInRing(c, e.to)) continue;                 // 內醯胺
        if (ix.aromaticAtoms.has(e.to)) continue;             // 芳香雜環上的氮
        out.push([c, o, e.to]);
      }
    });
    return out;
  },
  // 胺甲酸酯：氮－羰基碳－氧－碳
  carbamate: ix => {
    const out = [];
    ix.mol.atoms.forEach((a, c) => {
      const o = ix.carbonylO(c); if (o === null) return;
      const ns = ix.nb[c].filter(e => ix.el(e.to) === 'N' && ix.mol.bonds[e.bond].order === 1);
      const os = ix.nb[c].filter(e => e.to !== o && ix.el(e.to) === 'O' && ix.mol.bonds[e.bond].order === 1
        && ix.nb[e.to].some(x => x.to !== c && ix.el(x.to) === 'C'));
      for (const n of ns) for (const x of os) out.push([n.to, c, o, x.to]);
    });
    return out;
  },
  // 酚：芳香（全碳）環上的羥基。兒茶酚那一對不重複算
  phenol: ix => {
    const pairs = new Set(MATCHERS.catechol(ix).flatMap(m => [m[1], m[3]]));
    const out = [];
    ix.mol.atoms.forEach((a, k) => {
      if (!ix.isOH(k)) return;
      const c = ix.nb[k][0].to;
      if (!ix.carbocycle.has(c) || pairs.has(k)) return;
      out.push([c, k]);
    });
    return out;
  },
  disulfide: ix => ix.mol.bonds.filter(b => b.order === 1 && ix.el(b.a) === 'S' && ix.el(b.b) === 'S').map(b => [b.a, b.b]),
  // 硫醚：硫只接兩個碳、不在環上、身上沒有雙鍵（甲硫胺酸那一型）
  thioether: ix => ix.mol.atoms.map((a, k) => k).filter(k => ix.el(k) === 'S' && !ix.mol.atoms[k].inRing
    && ix.nb[k].length === 2 && ix.nb[k].every(e => ix.el(e.to) === 'C' && ix.mol.bonds[e.bond].order === 1))
    .map(k => [ix.nb[k][0].to, k, ix.nb[k][1].to]),
  // 天冬醯胺－甘胺酸：Asn 的 α 碳（身上掛一個 CH2－C(=O)NH2 側鏈）－羰基－氮－甘胺酸的 CH2－羰基
  'asn-gly': ix => {
    const out = [];
    ix.mol.atoms.forEach((a, ca) => {
      if (a.el !== 'C' || ix.carbonylO(ca) !== null) return;
      // 側鏈：CH2 接到一個帶 -NH2 的羰基
      const side = ix.nb[ca].find(e => ix.el(e.to) === 'C' && ix.mol.atoms[e.to].hCount === 2
        && ix.nb[e.to].some(x => { const o = ix.carbonylO(x.to); return o !== null && ix.nb[x.to].some(y => ix.el(y.to) === 'N' && ix.mol.atoms[y.to].hCount >= 2); }));
      if (!side) return;
      for (const e of ix.nb[ca]) {                                     // 主鏈羰基
        const c1 = e.to, o1 = ix.carbonylO(c1);
        if (o1 === null) continue;
        for (const n of ix.nb[c1]) {                                   // 肽鍵的氮
          if (ix.el(n.to) !== 'N' || ix.bondInRing(c1, n.to)) continue;
          for (const g of ix.nb[n.to]) {                               // 甘胺酸的 CH2
            if (g.to === c1 || ix.el(g.to) !== 'C' || ix.mol.atoms[g.to].hCount !== 2) continue;
            const c2 = ix.nb[g.to].find(x => x.to !== n.to && ix.carbonylO(x.to) !== null);
            if (c2) out.push([ca, c1, n.to, g.to, c2.to]);
          }
        }
      }
    });
    return out;
  },
  // 磷酸二酯：磷身上一個雙鍵氧，另外兩個單鍵氧各接一個碳
  phosphodiester: ix => {
    const out = [];
    ix.mol.atoms.forEach((a, p) => {
      if (a.el !== 'P' || !ix.doubleTo(p, 'O').length) return;
      const esters = ix.nb[p].filter(e => ix.el(e.to) === 'O' && ix.mol.bonds[e.bond].order === 1
        && ix.nb[e.to].some(x => x.to !== p && ix.el(x.to) === 'C'));
      if (esters.length >= 2) out.push([p, ...esters.map(e => e.to)]);
    });
    return out;
  },
};

const rank = id => { const i = ALL_ORDER.indexOf(id); return i < 0 ? ALL_ORDER.length : i; };

/**
 * SMILES 字串 → { ok, groups, primary, also, why }。
 * groups：[{ id, atoms:[原子索引], smarts }]，一個官能基命中幾次就有幾筆。
 * primary：誰先壞（照 PRIMARY_ORDER 取第一個命中的）；不在那張順序表裡的官能基只會出現在 also。
 * SMILES 讀不懂、或主體片段的分子量在 1000 以上，回 { ok:false }：那種要退回名稱規則，這裡不插手。
 */
export function groupsOf(smiles) {
  const mol = parseSmiles(smiles);
  if (!mol.ok) return freeze({ ok: false, groups: [], primary: null, also: [], mw: null, why: mol.why });
  if (mol.mw >= MAX_MW) {
    return freeze({
      ok: false, groups: [], primary: null, also: [], mw: mol.mw,
      why: bi(`主體的分子量是 ${mol.mw}，在 ${MAX_MW} 以上：這個大小的東西（蛋白質、胜肽、接合物）先壞的不是單一官能基，結構歸類不插手，退回名稱規則。`,
        `The main fragment's molecular weight is ${mol.mw}, at or above ${MAX_MW}: for something this large - a protein, a peptide, a conjugate - no single functional group fails first, so structural classification stands aside and the name rules apply.`),
    });
  }

  const ix = index(mol);
  const groups = [];
  for (const id of ALL_ORDER) {
    let hits = [];
    try { hits = MATCHERS[id](ix); } catch { hits = []; }   // 比對函式出意外時只當作沒命中，不讓整顆掛掉
    for (const atoms of hits) groups.push({ id, atoms: [...atoms].sort((a, b) => a - b), smarts: SMARTS[id] });
  }
  const ids = [...new Set(groups.map(g => g.id))];
  const primary = PRIMARY_ORDER.find(id => ids.includes(id)) ?? null;
  const also = ids.filter(id => id !== primary).sort((a, b) => rank(a) - rank(b));

  const listZh = xs => xs.map(id => NAME[id].zh).join('、');
  const listEn = xs => xs.map(id => NAME[id].en).join(', ');
  const why = primary === null
    ? (ids.length
      ? bi(`結構裡找到${listZh(also)}，但這幾種都不在「誰先壞」那張順序表上，所以沒有指定先壞的那一個。`,
        `The structure contains ${listEn(also)}, but none of these is on the list that ranks what fails first, so no leading group is named.`)
      : bi('結構讀得懂，但身上沒有這份工具認得的官能基。', 'The structure parses, but it carries none of the functional groups this tool recognises.'))
    : bi(`結構裡有${NAME[primary].zh}${also.length ? `，另外還有${listZh(also)}` : ''}。先壞的算${NAME[primary].zh}那一格。`,
      `The structure contains ${NAME[primary].en}${also.length ? `, and also ${listEn(also)}` : ''}. ${NAME[primary].en} is taken as what fails first.`);

  return freeze({ ok: true, groups, primary, also, mw: mol.mw, why });
}

export const GROUP_IDS = Object.freeze([...ALL_ORDER]);
export const GROUP_PRIMARY_ORDER = Object.freeze([...PRIMARY_ORDER]);
export const GROUP_SMARTS = freeze({ ...SMARTS });
export const GROUP_LIMITS = Object.freeze({ maxMw: MAX_MW });

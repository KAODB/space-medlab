// SMILES 字串 → 原子與鍵的圖。純計算：不 import、不碰畫面、不連網、不讀檔，只吃一個字串。
// 這不是通用的化學資訊套件：只實作 groups.js 認官能基用得到的部分（有機子集、方括號原子、電荷、分支、
// 環閉合、芳香小寫、`.` 分片段、隱含氫、每個原子所在最小環的大小）。為什麼不裝現成的套件，見 docs/結構歸類.md。
//
// 認不得的寫法一律回 { ok:false, why:{zh,en} }，不 throw：SMILES 是使用者貼進來的字串，壞掉的字串不可以讓頁面掛掉。

const MAX_LEN = 4000;        // 再長就不是一個小分子藥的 SMILES 了，擋掉免得環偵測跑太久
const MAX_ATOMS = 600;

const bi = (zh, en) => ({ zh, en });
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const bad = (zh, en) => freeze({ ok: false, why: bi(zh, en), atoms: [], bonds: [], fragments: [] });

// 有機子集：不用方括號就能寫的元素。兩個字母的要先比，否則 'Cl' 會被讀成 'C' 加 'l'
const ORGANIC = ['Cl', 'Br', 'B', 'C', 'N', 'O', 'P', 'S', 'F', 'I'];
const AROMATIC_BARE = ['c', 'n', 'o', 'p', 's', 'b']; // 芳香的有機子集，小寫
// 正常價數。有好幾個的，取第一個「大於等於已連鍵數」的那一個（硝基的 N 連了 5 根就算 5 價，不是 3 價補負氫）
const VALENCE = { B: [3], C: [4], N: [3, 5], O: [2], P: [3, 5], S: [2, 4, 6], F: [1], Cl: [1], Br: [1], I: [1] };
// 原子量（IUPAC 2021 標準原子量，四捨五入到小數三位）。算分子量用，只收藥物與常見對離子會出現的元素
const WEIGHT = {
  H: 1.008, He: 4.003, Li: 6.94, Be: 9.012, B: 10.81, C: 12.011, N: 14.007, O: 15.999, F: 18.998, Ne: 20.180,
  Na: 22.990, Mg: 24.305, Al: 26.982, Si: 28.085, P: 30.974, S: 32.06, Cl: 35.45, Ar: 39.948, K: 39.098,
  Ca: 40.078, Sc: 44.956, Ti: 47.867, V: 50.942, Cr: 51.996, Mn: 54.938, Fe: 55.845, Co: 58.933, Ni: 58.693,
  Cu: 63.546, Zn: 65.38, Ga: 69.723, Ge: 72.630, As: 74.922, Se: 78.971, Br: 79.904, Kr: 83.798, Rb: 85.468,
  Sr: 87.62, Y: 88.906, Zr: 91.224, Nb: 92.906, Mo: 95.95, Tc: 97, Ru: 101.07, Rh: 102.906, Pd: 106.42,
  Ag: 107.868, Cd: 112.414, In: 114.818, Sn: 118.710, Sb: 121.760, Te: 127.60, I: 126.904, Xe: 131.293,
  Cs: 132.905, Ba: 137.327, La: 138.905, Pt: 195.084, Au: 196.967, Hg: 200.592, Tl: 204.38, Pb: 207.2,
  Bi: 208.980, Gd: 157.25, Tc99: 97,
};
const BOND_CHARS = { '-': 1, '=': 2, '#': 3, '$': 4, ':': 1, '/': 1, '\\': 1 };

/** 方括號原子：[13C@@H+2:3] → { el, aromatic, charge, hCount, ok } */
function bracketAtom(s, start) {
  // start 指著 '['，回 { next, atom } 或 { why }
  let i = start + 1;
  const where = () => `第 ${start + 1} 個字`;
  if (i >= s.length) return { why: bi(`${where()}的方括號沒有關起來`, `the bracket atom starting at character ${start + 1} is never closed`) };
  while (i < s.length && /[0-9]/.test(s[i])) i++;                      // 同位素：讀過去，不用
  let el = null, aromatic = false;
  const two = s.slice(i, i + 2);
  if (/^[A-Z][a-z]$/.test(two) && (WEIGHT[two] !== undefined || two === 'Tc')) { el = two; i += 2; }
  else if (two === 'se' || two === 'as') { el = two === 'se' ? 'Se' : 'As'; aromatic = true; i += 2; }
  else if (/^[A-Z]$/.test(s[i])) { el = s[i]; i += 1; }
  else if (/^[a-z]$/.test(s[i])) { el = s[i].toUpperCase(); aromatic = true; i += 1; }
  else if (s[i] === '*') { el = '*'; i += 1; }
  else return { why: bi(`${where()}的方括號裡沒有元素符號`, `the bracket atom at character ${start + 1} has no element symbol`) };

  if (s[i] === '@') {                                                  // 手性標記：讀過去，不用
    i++;
    if (s[i] === '@') i++;
    else if (/^(TH|AL|SP|TB|OH)$/.test(s.slice(i, i + 2))) { i += 2; while (/[0-9]/.test(s[i])) i++; }
  }
  let hCount = 0;
  if (s[i] === 'H') { i++; let n = ''; while (/[0-9]/.test(s[i])) n += s[i++]; hCount = n === '' ? 1 : Number(n); }
  let charge = 0;
  while (s[i] === '+' || s[i] === '-') {
    const sign = s[i] === '+' ? 1 : -1; i++;
    let n = '';
    while (/[0-9]/.test(s[i])) n += s[i++];
    if (n !== '') charge += sign * Number(n);
    else { charge += sign; while (s[i] === (sign === 1 ? '+' : '-')) { charge += sign; i++; } } // [Fe++]
  }
  if (s[i] === ':') { i++; while (/[0-9]/.test(s[i])) i++; }           // 原子分類編號：讀過去，不用
  if (s[i] !== ']') return { why: bi(`${where()}的方括號裡有看不懂的寫法：${s.slice(start, Math.min(s.length, start + 12))}`, `the bracket atom at character ${start + 1} has syntax that is not recognised: ${s.slice(start, Math.min(s.length, start + 12))}`) };
  return { next: i + 1, atom: { el, aromatic, charge, hCount, bracket: true } };
}

/**
 * SMILES → { ok, atoms, bonds, fragments, primaryFragment, counterions, mw, heavy }。
 * atoms：[{ el, aromatic, charge, hCount, inRing, ringSizes }]，ringSizes 是這個原子所在最小環的大小（沒有環就是 null）。
 * bonds：[{ a, b, order, aromatic, inRing }]，a／b 是 atoms 的索引。
 * fragments：`.` 分開的每一片 { atoms:[索引], heavy, mw }；primaryFragment 是重原子最多的那一片的索引，其餘算對離子。
 * 認不得就回 { ok:false, why:{zh,en} }，不 throw。
 */
export function parseSmiles(text) {
  if (typeof text !== 'string') return bad(`SMILES 要是字串，收到 ${text === null ? 'null' : typeof text}`, `a SMILES string is required, received ${text === null ? 'null' : typeof text}`);
  const s = text.trim();
  if (s === '') return bad('SMILES 是空的', 'the SMILES string is empty');
  if (s.length > MAX_LEN) return bad(`SMILES 有 ${s.length} 個字，超過 ${MAX_LEN} 個字就不處理`, `the SMILES string is ${s.length} characters long, above the ${MAX_LEN} character limit`);

  const atoms = [], bonds = [];
  const pairSeen = new Set();
  const stack = [];                 // 分支：'(' 之前的那個原子
  const rings = new Map();          // 環閉合編號 → { atom, spec, pos }
  let prev = null, pendingBond = null, afterDot = true;
  let i = 0;

  const addBond = (a, b, spec) => {
    if (a === b) return bi(`第 ${i} 個字附近：一根鍵的兩頭是同一個原子`, `near character ${i}: a bond joins an atom to itself`);
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    if (pairSeen.has(key)) return bi(`第 ${i} 個字附近：同一對原子之間寫了兩根鍵`, `near character ${i}: two bonds are written between the same pair of atoms`);
    pairSeen.add(key);
    const aro = spec === ':' || (spec === null && atoms[a].aromatic && atoms[b].aromatic);
    bonds.push({ a, b, order: spec === null ? 1 : BOND_CHARS[spec], aromatic: aro });
    return null;
  };

  while (i < s.length) {
    const c = s[i];
    if (c === '(') {
      if (prev === null) return bad(`第 ${i + 1} 個字：分支的左括號前面沒有原子`, `character ${i + 1}: a branch opens before any atom`);
      stack.push(prev); i++; continue;
    }
    if (c === ')') {
      if (!stack.length) return bad(`第 ${i + 1} 個字：右括號比左括號多`, `character ${i + 1}: a closing bracket has no matching opening bracket`);
      prev = stack.pop(); i++; continue;
    }
    if (c === '.') { prev = null; afterDot = true; pendingBond = null; i++; continue; }
    if (BOND_CHARS[c] !== undefined) {
      if (pendingBond !== null) return bad(`第 ${i + 1} 個字：連著寫了兩個鍵符號`, `character ${i + 1}: two bond symbols in a row`);
      pendingBond = c; i++; continue;
    }
    if (c === '%' || /[0-9]/.test(c)) {                                // 環閉合編號
      let num;
      if (c === '%') {
        const two = s.slice(i + 1, i + 3);
        if (!/^[0-9]{2}$/.test(two)) return bad(`第 ${i + 1} 個字：%% 後面要接兩位數字`, `character ${i + 1}: %% must be followed by two digits`);
        num = Number(two); i += 3;
      } else { num = Number(c); i += 1; }
      if (prev === null) return bad(`第 ${i} 個字：環閉合編號前面沒有原子`, `character ${i}: a ring-closure number appears before any atom`);
      const open = rings.get(num);
      if (open === undefined) { rings.set(num, { atom: prev, spec: pendingBond, pos: i }); pendingBond = null; continue; }
      rings.delete(num);
      let spec = open.spec ?? pendingBond;
      if (open.spec !== null && pendingBond !== null && open.spec !== pendingBond) {
        return bad(`第 ${i} 個字：環閉合編號 ${num} 兩頭寫的鍵不一樣（${open.spec} 與 ${pendingBond}）`, `character ${i}: ring closure ${num} has different bond symbols at its two ends (${open.spec} and ${pendingBond})`);
      }
      const err = addBond(open.atom, prev, spec ?? null);
      if (err) return bad(err.zh, err.en);
      pendingBond = null; continue;
    }

    // 原子
    let atom = null;
    if (c === '[') {
      const r = bracketAtom(s, i);
      if (r.why) return bad(r.why.zh, r.why.en);
      atom = r.atom; i = r.next;
    } else if (c === '*') {
      atom = { el: '*', aromatic: false, charge: 0, hCount: 0, bracket: false }; i++;
    } else {
      const two = ORGANIC.find(e => e.length === 2 && s.startsWith(e, i));
      const one = two ?? ORGANIC.find(e => e.length === 1 && s[i] === e) ?? (AROMATIC_BARE.includes(c) ? c : null);
      if (one === null) return bad(`第 ${i + 1} 個字看不懂：「${c}」`, `character ${i + 1} is not recognised: "${c}"`);
      // 兩個字母的（Cl、Br）本來就是對的大小寫，不可以再 toUpperCase，否則 Cl 會變成 CL、查不到原子量
      atom = { el: one.length === 2 ? one : one.toUpperCase(), aromatic: AROMATIC_BARE.includes(one), charge: 0, hCount: 0, bracket: false };
      i += one.length;
    }
    if (atoms.length >= MAX_ATOMS) return bad(`原子超過 ${MAX_ATOMS} 個就不處理`, `more than ${MAX_ATOMS} atoms is beyond what this parser handles`);
    atoms.push(atom);
    const idx = atoms.length - 1;
    if (prev !== null && !afterDot) {
      const err = addBond(prev, idx, pendingBond);
      if (err) return bad(err.zh, err.en);
    } else if (pendingBond !== null && prev === null) {
      return bad(`第 ${i} 個字附近：鍵符號前面沒有原子`, `near character ${i}: a bond symbol appears before any atom`);
    }
    pendingBond = null; afterDot = false; prev = idx;
  }

  if (pendingBond !== null) return bad('字串結尾多了一個鍵符號', 'the string ends with a dangling bond symbol');
  if (stack.length) return bad(`有 ${stack.length} 個左括號沒有關起來`, `${stack.length} branch bracket(s) are never closed`);
  if (rings.size) return bad(`環閉合編號 ${[...rings.keys()].join('、')} 沒有關起來`, `ring-closure number(s) ${[...rings.keys()].join(', ')} are never closed`);
  if (!atoms.length) return bad('SMILES 裡一個原子都沒有', 'the SMILES string contains no atoms');

  // ── 隱含氫：方括號原子照寫的算，有機子集照正常價數補 ──
  const degree = atoms.map(() => 0);
  for (const b of bonds) { const w = b.aromatic ? 1 : b.order; degree[b.a] += w; degree[b.b] += w; }
  atoms.forEach((a, k) => {
    if (a.bracket) return;                                             // 方括號裡沒寫 H 就是 0 個，照 OpenSMILES
    const vs = VALENCE[a.el];
    if (!vs) { a.hCount = 0; return; }
    // 芳香原子：環上的 π 鍵在 SMILES 裡沒有寫出來，價數算的時候補 1，否則苯環的碳會被算成 2 個氫
    const used = degree[k] + (a.aromatic ? 1 : 0);
    const v = vs.find(x => x >= used) ?? vs[vs.length - 1];
    a.hCount = Math.max(0, v - used);
  });

  // ── 環：哪些鍵在環上，以及每個原子所在最小環的大小 ──
  const adj = atoms.map(() => []);
  bonds.forEach((b, k) => { adj[b.a].push({ to: b.b, bond: k }); adj[b.b].push({ to: b.a, bond: k }); });
  // 一根鍵在環上，等於把它拿掉之後兩頭還連得到；最短的那條路加這根鍵，就是含這根鍵的最小環
  const bondRing = bonds.map(() => null);
  bonds.forEach((b, k) => {
    const dist = new Array(atoms.length).fill(-1);
    dist[b.a] = 0;
    const q = [b.a];
    for (let h = 0; h < q.length; h++) {
      const u = q[h];
      if (u === b.b) break;
      for (const e of adj[u]) if (e.bond !== k && dist[e.to] < 0) { dist[e.to] = dist[u] + 1; q.push(e.to); }
    }
    bondRing[k] = dist[b.b] < 0 ? null : dist[b.b] + 1;
  });
  bonds.forEach((b, k) => { b.inRing = bondRing[k] !== null; b.ringSize = bondRing[k]; });
  // 含某個原子的最小環，一定含兩根它身上的環鍵，所以取它身上環鍵的最小環大小裡最小的那個
  atoms.forEach((a, k) => {
    const sizes = adj[k].map(e => bondRing[e.bond]).filter(x => x !== null);
    a.inRing = sizes.length > 0;
    a.ringSizes = sizes.length ? Math.min(...sizes) : null;
  });

  // ── 片段：`.` 分開的每一片 ──
  const comp = new Array(atoms.length).fill(-1);
  let nComp = 0;
  for (let k = 0; k < atoms.length; k++) {
    if (comp[k] >= 0) continue;
    const q = [k]; comp[k] = nComp;
    for (let h = 0; h < q.length; h++) for (const e of adj[q[h]]) if (comp[e.to] < 0) { comp[e.to] = nComp; q.push(e.to); }
    nComp++;
  }
  const massOf = ks => ks.reduce((sum, k) => sum + (WEIGHT[atoms[k].el] ?? 0) + atoms[k].hCount * WEIGHT.H, 0);
  const fragments = [];
  for (let g = 0; g < nComp; g++) {
    const ks = atoms.map((_, k) => k).filter(k => comp[k] === g);
    fragments.push({ atoms: ks, heavy: ks.length, mw: Math.round(massOf(ks) * 1000) / 1000 });
  }
  // 主體＝重原子最多的那一片；一樣多就取分子量大的，再一樣就取先出現的（這樣同一個字串每次都給一樣的答案）
  let primaryFragment = 0;
  fragments.forEach((f, g) => {
    const best = fragments[primaryFragment];
    if (f.heavy > best.heavy || (f.heavy === best.heavy && f.mw > best.mw)) primaryFragment = g;
  });

  return freeze({
    ok: true, why: bi('讀得懂', 'parsed'),
    atoms, bonds, fragments, primaryFragment,
    counterions: fragments.map((_, g) => g).filter(g => g !== primaryFragment),
    fragmentOf: comp,
    mw: fragments[primaryFragment].mw,
    heavy: fragments[primaryFragment].heavy,
    mwAll: Math.round(massOf(atoms.map((_, k) => k)) * 1000) / 1000,
  });
}

/** 方便 groups.js 與測試用：某個原子接到的（鄰居索引, 鍵索引） */
export function neighboursOf(mol, k) {
  const out = [];
  mol.bonds.forEach((b, j) => { if (b.a === k) out.push({ to: b.b, bond: j }); else if (b.b === k) out.push({ to: b.a, bond: j }); });
  return out;
}

/**
 * 這串字是結構（SMILES）還是藥名？
 *
 * 為什麼需要這一題：名稱查不到時會送到 PubChem 查，也就是送出這台機器。未上市的新分子
 * 不能這樣送。所以畫面在連外之前先問這一題，答「是結構」就整條路都留在本機。
 *
 * 判法要兩邊都成立，因為單看任一邊都會錯：
 *   ① parseSmiles 讀得懂——擋掉 'Humulin R' 這種一看就不是結構的字。
 *   ② 字串裡有結構符號（= # [ ] ( ) @ 或環閉合的數字）——擋掉藥名被當成芳香環的情形。
 *      SMILES 的小寫字母是芳香原子，所以 'ccc' 這種全小寫的藥名片段 parseSmiles 讀得懂，
 *      可是使用者想查的是名字。真正的藥物結構幾乎一定有支鏈或環，不會是一串純字母。
 * 代價：像 'CCCCCC'（正己烷）這種沒有分支也沒有環的結構會被當成名字送去查。那是實驗室
 * 溶劑不是藥，而且 PubChem 查得到，所以這個方向錯了不會傷到人。反過來錯——把新分子送出去
 * ——才會。
 */
export function looksLikeSmiles(text) {
  if (typeof text !== 'string') return false;
  const s = text.trim();
  if (!s || s.length > MAX_LEN) return false;
  if (!/[=#[\]()@1-9]/.test(s)) return false;
  return parseSmiles(s).ok === true;
}

/**
 * 分子式，照 Hill 系統排（有碳就 C、H 在前，其餘照字母序；沒有碳就全部照字母序）。
 * 算的是整顆分子（含反離子），跟 PubChem 的 MolecularFormula 同一個範圍，這樣兩條路
 * （查名字、貼結構）拿到的欄位才對得起來。
 */
export function formulaOf(mol) {
  if (!mol?.ok) return null;
  const n = new Map();
  const bump = (el, k) => { if (k > 0) n.set(el, (n.get(el) ?? 0) + k); };
  for (const a of mol.atoms) { bump(a.el, 1); bump('H', a.hCount ?? 0); }
  const keys = [...n.keys()];
  const rest = keys.filter(k => k !== 'C' && k !== 'H').sort();
  const order = n.has('C') ? ['C', ...(n.has('H') ? ['H'] : []), ...rest] : keys.sort();
  return order.map(el => `${el}${n.get(el) > 1 ? n.get(el) : ''}`).join('') || null;
}

export const SMILES_LIMITS = Object.freeze({ maxLength: MAX_LEN, maxAtoms: MAX_ATOMS, elements: Object.freeze(Object.keys(WEIGHT)) });

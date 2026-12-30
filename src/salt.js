// 鹽類解析（salt resolution）：把一個鹽當成它在水裡真正存在的那幾個離子來算，而且**每一次換化合物都講出來**。
//
// 為什麼要有這支：真實配方裡的成分幾乎都是鹽——左旋甲狀腺素鈉、昂丹司瓊鹽酸鹽、腎上腺素酒石酸氫鹽、氯化鈉、磷酸氫二鈉——
// 而 PubChem 對這五個全部不給 XLogP（2026-12-30 實查，存在 test/fixtures/salts.json）。八個描述符缺一個，src/find.js 就把整組 d 設成 null，
// src/koh.js 的類推引擎因此一個數字都推不出來。另一邊，名稱變體也對不上自己的實測值：data/koh.json 把腎上腺素寫成 Adrenaline、
// 把 EDTA 寫成 Ethylenediaminetetraacetate ion、把氯離子寫成 Chloride ion，照字面完全比對就全部落空。
//
// 核心原則：換化合物必須是「講出來的替換」。src/find.js 已經踩過一次雷（PubChem 的自動建議把 polysorbate 80 換成山梨酸鉀、
// 把 heparin 換成肝素鋰鹽），這支做的事在本質上類似——把鹽解析成它的游離型——所以：
//   ・回傳一律帶 substitution：問的是誰、實際算的是誰、憑哪一條規則、在化學上站不站得住。
//   ・kind 分成兩組，呼叫端一眼看得出有沒有換過：measured／readAcross＝沒換；measuredOnSubstitute／readAcrossOnSubstitute＝換過。
//   ・grade 只有「完全沒換、而且查到實測值」才給「文」。換過的一律「理」——數字是文獻量到的，但「把它當成這一味的值」是推論。
//   ・confidence 的 'measured' 這一級同理，換過就拿不到。
//
// 鹽解析成游離型在氫氧自由基反應上**通常**站得住：反應的是陰離子或分子本體，鈉離子不參與。但**不是永遠**——
// 帶電狀態會隨 pH 變，而速率常數對帶電狀態敏感。這句話不是感覺，data/koh.json 自己量得出來（PROTONATION_SPREAD，計算方式見下），
// 所以凡是解析出來的帶電狀態跟庫裡那一列對不上，回傳就一定帶 protonation 或 conjugateAcid 這條 caveat，把倍數講出來。
//
// 不做的事：模糊比對、編輯距離、靠相似度猜名字——那會把不同的藥配在一起。每一條規則都是列舉出來、可逐條對帳的（見 SALT_RULES）。
// 「chloride」「acetate」「phosphate」這類字尾一律要結構佐證才准拆，因為 data/koh.json 自己就有反例：
// Vinyl chloride（第 1262 列）、Ethyl acetate（第 640 列）、Diethyl succinate（第 540 列）、Adenosine triphosphate（第 289 列）
// 名字都以那些字結尾，卻是共價分子，不是鹽。只有「hydrochloride」這種不可能是酯類的字尾才准在沒有結構的情況下拆。
//
// 純計算：只 import src/koh.js（同樣純計算），不連網、不碰畫面。要游離型的描述符請呼叫端用 src/find.js 查好傳進來（opts.lookup），
// 這支不會自己去猜一個 CID 或一組描述符。查不到就是 null，不用 0 代替。
import { measured, estimateKOH, normaliseName as norm, DESCRIPTOR_KEYS, LIMITS as KOH_LIMITS } from './koh.js';

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`salt：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const words = s => String(s ?? '').trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
const quote = s => `\u300c${s}\u300d`;
const num = (x, n = 3) => x.toPrecision(n);   // 顯示用：4300000000 → 4.30e+9（Number() 包回去會變回一長串 0）
const fold = x => String(x >= 100 ? Math.round(x) : Number(x.toPrecision(2)));

// ── 帶電狀態值多少錢：拿 data/koh.json 自己算的 ──
// 算法（2026-12-30 跑的，test/salt.test.mjs 有一條會從 data/koh.json 重算一次，對不上就紅）：
//   conjugateAcid＝彙編裡同時有「X」與「X, conjugate acid」兩列的 37 對，兩列速率常數差幾倍。
//     這一組對應的情境是「酸加成鹽（鹽酸鹽等）在水裡是質子化的陽離子，而 PubChem 給的描述符是中性游離鹼」。
//   acidAnion＝同時有「X acid」與對應「X-ate／X-ite ion」兩列的 24 對。
//     對應的情境是「鈉鹽／鉀鹽在水裡是陰離子，而庫裡那一列是中性的酸」（例如檸檬酸鈉 → Citric acid）。
// 這兩組數字只拿來說明「換帶電狀態大概要付多少代價」，不是誤差上限，也不拿去修正數值——沒有人量過這一味，就是沒有量過。
const PROTONATION_SPREAD = {
  conjugateAcid: { pairs: 37, median: 1.50, p75: 2.27, p90: 5.64, max: 33.7, over3: 8, over10: 1, worst: 'Glycinamide' },
  acidAnion: { pairs: 24, median: 2.31, max: 24.6, over3: 9, over10: 2, worst: 'Formic acid／Formate ion' },
};

// ── 配對離子：陽離子 ──
// 只收「不可能被氫氧自由基氧化」的閉殼層金屬陽離子。這一類已經在最穩定的氧化態，彙編裡沒有它們的條目，
// 也不該給它們一個數字——scavenges: false 的意思是「不給數字，而且照實說它不參與競爭」，不是 k = 0。
// cid 與 smiles 是 2026-12-30 向 PubChem 實查的（test/fixtures/salts.json）。
// chelates: true＝這個陽離子會被有機配位基螯合住（鈣、鎂、鋅）。螯合物不是「解離成兩個離子」，是一個新的物種：
// 乙二胺四乙酸鈣鈉（Calcium Disodium Versenate）的鈣是被 EDTA 包在裡面的，不是游離的鈣離子，整個錯合物跟游離 EDTA 也不是同一個東西
// （彙編裡的金屬錯合物就差很多：Tris(glycinato)nickelate(II) 2×10⁸ 對 Tris(2,2'-bipyridine)chromium(III) 1×10¹⁰）。
// 光看名字分不出「鹽」跟「螯合物」，所以這一類碰到有機本體就拒絕解析（見 resolveSalt）。
// 鹼金屬（鈉、鉀、鋰）不會跟常見的藥用配位基形成穩定螯合物，名字裡出現就是解離的配對離子，可以只看名字拆。
const CATIONS = [
  { token: 'sodium', ion: 'Na⁺', smiles: '[Na+]', cid: 923, charge: 1, chelates: false, zh: '鈉離子', en: 'sodium ion' },
  { token: 'potassium', ion: 'K⁺', smiles: '[K+]', cid: 813, charge: 1, chelates: false, zh: '鉀離子', en: 'potassium ion' },
  { token: 'lithium', ion: 'Li⁺', smiles: '[Li+]', cid: 28486, charge: 1, chelates: false, zh: '鋰離子', en: 'lithium ion' },
  { token: 'calcium', ion: 'Ca²⁺', smiles: '[Ca+2]', cid: 271, charge: 2, chelates: true, zh: '鈣離子', en: 'calcium ion' },
  { token: 'magnesium', ion: 'Mg²⁺', smiles: '[Mg+2]', cid: 888, charge: 2, chelates: true, zh: '鎂離子', en: 'magnesium ion' },
  { token: 'zinc', ion: 'Zn²⁺', smiles: '[Zn+2]', cid: 32051, charge: 2, chelates: true, zh: '鋅離子', en: 'zinc ion' },
].map(c => ({ ...c, scavenges: false }));

// ── 刻意不收的配對離子 ──
// 這幾個自己就會跟氫氧自由基反應（有機胺、銨根），不能當成「不參與的配對離子」帶過去。碰到就拒絕解析，
// 並且告訴呼叫端：把它當成獨立的一味成分，自己去查它的速率常數。列在這裡是為了讓拒絕的理由講得出來，
// 也為了擋住以後有人手滑把它們加進 CATIONS。
const REACTIVE_COUNTERIONS = [
  { token: 'ammonium', zh: '銨根自己會跟氫氧自由基反應，不是旁觀者', en: 'ammonium itself reacts with hydroxyl radicals; it is not a spectator' },
  { token: 'meglumine', zh: '甲基葡萄糖胺是有機胺，分子比很多主成分還大', en: 'meglumine is an organic amine, larger than many active ingredients' },
  { token: 'tromethamine', zh: '三羥甲基胺基甲烷（Tris）是常用的自由基捕捉劑，彙編第 991 列就有它的實測值', en: 'tromethamine (Tris) is a common radical scavenger; the compilation has a measured value for it at entry 991' },
  { token: 'trometamol', zh: '同 tromethamine，只是歐洲的名字', en: 'the European name for tromethamine' },
  { token: 'choline', zh: '膽鹼是四級銨的有機陽離子，會反應', en: 'choline is an organic quaternary ammonium cation and does react' },
  { token: 'benzathine', zh: '苄星是雙苄基乙二胺，芳香環很好抽氫', en: 'benzathine is a dibenzylethylenediamine; its aromatic rings abstract readily' },
  { token: 'procaine', zh: '普魯卡因本身就是一個藥，不是配對離子', en: 'procaine is itself a drug, not a counterion' },
  { token: 'diethanolamine', zh: '二乙醇胺是有機胺，會反應', en: 'diethanolamine is an organic amine and does react' },
  { token: 'diolamine', zh: '同 diethanolamine', en: 'the same substance as diethanolamine' },
];

// ── 配對離子：陰離子 ──
// needsStructure: true＝這個字尾也可能是共價的酯／醚／磷酸酯，光看名字不准拆，要有結構佐證（SMILES 分成兩個以上的組成）。
// covalentExample 寫的是 data/koh.json 裡真的存在的反例，看得到就不是我在嚇人；null＝這份資料裡沒有反例，但化學上存在（例如酒石酸二乙酯）。
// libName＝data/koh.json 裡那一列的名字，照抄不改；null＝這份資料沒有這一味。
const ANIONS = [
  { token: 'hydrochloride', ion: 'Cl⁻', cid: 312, charge: -1, libName: 'Chloride ion', needsStructure: false, covalentExample: null,
    zh: '氯離子', en: 'chloride ion', why: bi('「鹽酸鹽」只有一個意思：一分子氫氯酸加成上去的鹽。沒有任何共價基團叫 hydrochloride，所以這個字尾不需要結構佐證。', 'A "hydrochloride" has only one meaning: a salt formed by addition of one molecule of hydrogen chloride. No covalent group is called a hydrochloride, so this suffix needs no structural confirmation.'), caveats: ['chlorideReversible'] },
  { token: 'hydrobromide', ion: 'Br⁻', cid: 259, charge: -1, libName: 'Bromide ion', needsStructure: false, covalentExample: null,
    zh: '溴離子', en: 'bromide ion', why: bi('同「鹽酸鹽」：hydrobromide 只會是氫溴酸加成鹽。', 'As with hydrochloride: a hydrobromide can only be a hydrogen bromide addition salt.'), caveats: ['bromidePh'] },
  { token: 'bitartrate', ion: 'HC₄H₄O₆⁻', cid: 3667129, charge: -1, libName: null, needsStructure: false, covalentExample: null,
    bracket: { low: 'Tartaric acid', high: 'Tartrate ion' },
    zh: '酒石酸氫根', en: 'hydrogen tartrate ion', why: bi('「bitartrate」專指酒石酸的單陰離子（bi-＝只解離一個質子），沒有同名的酯類。', '"Bitartrate" denotes specifically the mono-anion of tartaric acid (bi- = only one proton dissociated); there is no ester of the same name.'), caveats: ['bitartrateBracket'] },
  { token: 'chloride', ion: 'Cl⁻', cid: 312, charge: -1, libName: 'Chloride ion', needsStructure: true, covalentExample: 'Vinyl chloride（第 1262 列）',
    zh: '氯離子', en: 'chloride ion', why: bi('「氯化物」也可以是共價的氯——氯乙烯就叫 vinyl chloride，而且彙編裡就有它。要看到結構分成兩個以上的組成才准拆。', '"Chloride" can also name covalent chlorine — vinyl chloride is in the compilation itself. The structure must separate into two or more components before this is split.'), caveats: ['chlorideReversible'] },
  { token: 'bromide', ion: 'Br⁻', cid: 259, charge: -1, libName: 'Bromide ion', needsStructure: true, covalentExample: null,
    zh: '溴離子', en: 'bromide ion', why: bi('同氯化物：烷基溴（如溴甲烷）也叫 bromide。這份資料裡沒有現成的反例，但化學上存在，所以照樣要結構佐證。', 'As with chloride: alkyl bromides such as methyl bromide are also called bromides. This data has no ready counterexample, but they exist, so structural confirmation is still required.'), caveats: ['bromidePh'] },
  { token: 'sulfate', ion: 'SO₄²⁻', cid: 1117, charge: -2, libName: null, needsStructure: true, covalentExample: 'myo-Inositol hexasulfate（第 823 列）',
    zh: '硫酸根', en: 'sulfate ion', why: bi('硫酸酯也叫 sulfate——彙編第 823 列的肌醇六硫酸酯就是共價的。要結構佐證。', 'Sulfate esters are also called sulfates — myo-inositol hexasulfate at entry 823 is covalent. Structural confirmation is required.'), caveats: [] },
  { token: 'sulphate', ion: 'SO₄²⁻', cid: 1117, charge: -2, libName: null, needsStructure: true, covalentExample: null,
    zh: '硫酸根', en: 'sulfate ion', why: bi('sulfate 的英式拼法，同一個東西。', 'The British spelling of sulfate; the same substance.'), caveats: [] },
  { token: 'citrate', ion: 'C₆H₅O₇³⁻', cid: 31348, charge: -3, libName: null, needsStructure: true, covalentExample: null,
    zh: '檸檬酸根', en: 'citrate ion', why: bi('檸檬酸三乙酯這類酯類也叫 citrate。要結構佐證。', 'Esters such as triethyl citrate are also called citrates. Structural confirmation is required.'), caveats: [] },
  { token: 'acetate', ion: 'CH₃COO⁻', cid: 175, charge: -1, libName: 'Acetate ion', needsStructure: true, covalentExample: 'Ethyl acetate（第 640 列）',
    zh: '醋酸根', en: 'acetate ion', why: bi('乙酸乙酯就叫 ethyl acetate，彙編第 640 列有它的實測值 4×10⁸。只看名字拆會把一個酯類當成鹽。', 'Ethyl acetate is named exactly that, and entry 640 of the compilation has its measured value of 4×10⁸. Splitting on the name alone would treat an ester as a salt.'), caveats: [] },
  { token: 'tartrate', ion: 'C₄H₄O₆²⁻', cid: 119400, charge: -2, libName: 'Tartrate ion', needsStructure: true, covalentExample: null,
    zh: '酒石酸根', en: 'tartrate ion', why: bi('酒石酸二乙酯也叫 tartrate；這份資料裡沒有反例，但照樣要結構佐證。', 'Diethyl tartrate is also called a tartrate; this data has no counterexample, but structural confirmation is still required.'), caveats: [] },
  { token: 'maleate', ion: 'C₄H₂O₄²⁻', cid: 5288227, charge: -2, libName: null, needsStructure: true, covalentExample: null,
    zh: '馬來酸根', en: 'maleate ion', why: bi('馬來酸二酯也叫 maleate。要結構佐證。', 'Maleate diesters are also called maleates. Structural confirmation is required.'), caveats: [] },
  { token: 'fumarate', ion: 'C₄H₂O₄²⁻', cid: 5460307, charge: -2, libName: null, needsStructure: true, covalentExample: null,
    zh: '延胡索酸根', en: 'fumarate ion', why: bi('富馬酸二甲酯（一個上市的藥）也叫 fumarate。要結構佐證。', 'Dimethyl fumarate, itself a marketed drug, is also called a fumarate. Structural confirmation is required.'), caveats: [] },
  { token: 'succinate', ion: 'C₄H₄O₄²⁻', cid: 160419, charge: -2, libName: null, needsStructure: true, covalentExample: 'Diethyl succinate（第 540 列）',
    zh: '琥珀酸根', en: 'succinate ion', why: bi('彙編第 540 列的丁二酸二乙酯就是共價的 succinate。要結構佐證。', 'Diethyl succinate at entry 540 of the compilation is a covalent succinate. Structural confirmation is required.'), caveats: [] },
  { token: 'lactate', ion: 'C₃H₅O₃⁻', cid: 91435, charge: -1, libName: 'Lactate ion', needsStructure: true, covalentExample: null,
    zh: '乳酸根', en: 'lactate ion', why: bi('乳酸乙酯也叫 ethyl lactate。要結構佐證。', 'Ethyl lactate is also called a lactate. Structural confirmation is required.'), caveats: [] },
  { token: 'gluconate', ion: 'C₆H₁₁O₇⁻', cid: 6419706, charge: -1, libName: null, needsStructure: true, covalentExample: null,
    zh: '葡萄糖酸根', en: 'gluconate ion', why: bi('葡萄糖酸內酯／酯類也掛這個字。要結構佐證。', 'Gluconolactone and gluconate esters carry the same word. Structural confirmation is required.'), caveats: [] },
  { token: 'mesylate', ion: 'CH₃SO₃⁻', cid: 85257, charge: -1, libName: 'Methanesulfonate ion', needsStructure: true, covalentExample: null,
    zh: '甲磺酸根', en: 'methanesulfonate ion', why: bi('甲磺酸酯（一類烷化劑）也叫 mesylate，而且反應性完全不同。要結構佐證。', 'Mesylate esters, a class of alkylating agents, carry the same name and behave entirely differently. Structural confirmation is required.'), caveats: [] },
  { token: 'methanesulfonate', ion: 'CH₃SO₃⁻', cid: 85257, charge: -1, libName: 'Methanesulfonate ion', needsStructure: true, covalentExample: null,
    zh: '甲磺酸根', en: 'methanesulfonate ion', why: bi('mesylate 的全名，同一個東西。', 'The full name for mesylate; the same substance.'), caveats: [] },
  { token: 'nitrate', ion: 'NO₃⁻', cid: 943, charge: -1, libName: null, needsStructure: true, covalentExample: null,
    zh: '硝酸根', en: 'nitrate ion', why: bi('硝酸酯（硝化甘油那一類）也叫 nitrate，反應性完全不同。要結構佐證。', 'Nitrate esters such as nitroglycerin carry the same name and behave entirely differently. Structural confirmation is required.'), caveats: [] },
  { token: 'hydroxide', ion: 'OH⁻', cid: 961, charge: -1, libName: 'Hydroxide ion', needsStructure: true, covalentExample: null,
    zh: '氫氧根', en: 'hydroxide ion', why: bi('只有無機氫氧化物會叫 hydroxide，但含「hydroxide」的名字也可能是別的東西，保守起見照樣要結構佐證。', 'Only inorganic hydroxides are called hydroxides, but names containing the word may denote something else, so structural confirmation is required to be safe.'), caveats: [] },
];

// ── 磷酸鈉：一定要看鹼度 ──
// 「磷酸鈉」三個字對應三個不同的陰離子，在 data/koh.json 裡的實測值差 500 倍：
//   monobasic NaH₂PO₄ → H₂PO₄⁻（第 173 列，2×10⁴）｜dibasic Na₂HPO₄ → HPO₄²⁻（第 172 列，1.5×10⁵）｜tribasic Na₃PO₄ → PO₄³⁻（第 171 列，1×10⁷）
// 所以沒寫鹼度的「sodium phosphate」一律拒絕：猜錯一級就差 7.5 倍，猜錯兩級差 500 倍。
const PHOSPHATES = [
  { modifier: 'monobasic', ion: 'H₂PO₄⁻', cid: 1003, charge: -1, cations: 1, libName: 'Dihydrogen phosphate ion', zh: '磷酸二氫根', en: 'dihydrogen phosphate ion' },
  { modifier: 'dibasic', ion: 'HPO₄²⁻', cid: 3681305, charge: -2, cations: 2, libName: 'Hydrogen phosphate ion', zh: '磷酸氫根', en: 'hydrogen phosphate ion' },
  { modifier: 'tribasic', ion: 'PO₄³⁻', cid: 1061, charge: -3, cations: 3, libName: 'Phosphate ion', zh: '磷酸根', en: 'phosphate ion' },
];

// ── 同義名：列舉，不是猜的 ──
// 只收「同一個分子的兩個通用名」，每一條都要說得出憑什麼認為是同一個。不做模糊比對，不做編輯距離。
const SYNONYMS = [
  { from: 'epinephrine', to: 'adrenaline', cid: 5816,
    why: bi('同一個分子的兩個通用名：美國藥典寫 epinephrine，英制藥典與這份 1988 年的彙編寫 adrenaline。PubChem 兩個名字給同一個 CID 5816（2026-12-30 實查）。', 'Two generic names for the same molecule: the US Pharmacopeia writes epinephrine, the British pharmacopeias and this 1988 compilation write adrenaline. PubChem returns the same CID 5816 for both names (checked 2026-12-30).') },
  { from: 'edetate', to: 'ethylenediaminetetraacetate', cid: null,
    why: bi('edetate 是 EDTA 的 USAN 字根，展開就是 ethylenediaminetetraacetate——同一個螯合劑的陰離子，不是兩個東西。', 'Edetate is the USAN stem for EDTA; written out it is ethylenediaminetetraacetate — the anion of the same chelator, not two different substances.') },
  { from: 'paracetamol', to: 'acetaminophen', cid: 1983,
    why: bi('同一個分子的兩個通用名（英制 paracetamol／美制 acetaminophen），PubChem 兩個名字都給 CID 1983。', 'Two generic names for the same molecule (paracetamol in the UK, acetaminophen in the US); PubChem returns CID 1983 for both.') },
];

// ── 可以去掉的字尾 ──
// 每一條都要能用一句話講清楚為什麼安全。安全的理由一律是「這個字不改變溶在水裡的是什麼」。
const DROP_SUFFIX = [
  { words: ['ion', 'anion', 'cation'], rule: 'ion-notation',
    why: bi('「ion」是這份彙編的寫法習慣，不是化學身分的一部分：Chloride ion 跟 chloride 是同一個離子。這條雙向都走（有的加、沒有的減）。', '"Ion" is a notation convention of this compilation, not part of the chemical identity: "Chloride ion" and "chloride" are the same ion. This rule runs in both directions (added where absent, removed where present).') },
  { words: ['hydrate', 'monohydrate', 'dihydrate', 'trihydrate', 'anhydrous'], rule: 'hydrate',
    why: bi('結晶水溶進水裡就是水，溶解之後的物種一樣。（EDTA 二鈉的 PubChem 結構就帶兩個結晶水。）', 'Water of crystallisation becomes water on dissolution; the dissolved species is the same. PubChem\u2019s structure for edetate disodium carries two waters of crystallisation.') },
  { words: ['salt'], rule: 'salt-word',
    why: bi('「salt」是歸類詞不是化學式的一部分。', '"Salt" is a classifying word, not part of the formula.') },
];

// 單複數：只去掉最後一個 s，而且只在單數形在庫裡找得到、複數形找不到的時候。
// 安全的理由不是「看起來像」，是可以驗的：data/koh.json 903 列裡，沒有任何兩列的名字只差一個字尾 s（test/salt.test.mjs 有一條在驗），
// 所以這條規則在這份資料上不可能把兩個不同的化合物接在一起。資料換了就要重驗。
// 酸 ↔ 陰離子：-ate ↔ -ic acid、-ite ↔ -ous acid。這是 IUPAC 的命名對應（「X 酸」的陰離子就叫「X 酸根」），
// 不是模糊比對：字根原封不動，只換字尾。安全的理由可以驗——拿 data/koh.json 903 列跑一遍，這條規則接得起來 23 對，
// 每一對都是同一個分子體的兩個帶電狀態（Acetate ion／Acetic acid……），沒有一對接到不相干的化合物（test/salt.test.mjs 有一條在驗）。
// 不規則的（tartrate → tartaric acid）接不起來，那是漏接不是錯接，漏接是安全的。
// 但這條規則跨過了帶電狀態，所以用到它就一定掛 protonation 這條告誡：庫裡那 24 對酸／陰離子差中位 2.31 倍、最大 24.6 倍。
const ACID_ANION_RULE = { rule: 'acid-anion', why: bi('-ate ↔ -ic acid 是 IUPAC 的命名對應，字根不動只換字尾。在 data/koh.json 上接得起來的 23 對全部是同一個分子體的兩個帶電狀態，沒有錯接；不規則的會漏接，漏接是安全的。跨帶電狀態，所以一定附帶 protonation 的告誡。', 'The correspondence -ate ↔ -ic acid is IUPAC naming: the stem is untouched and only the ending changes. All 23 pairs this rule connects within data/koh.json are two charge states of the same molecular body, with no wrong matches; irregular names simply fail to match, and failing to match is safe. Because it crosses a charge state, it always carries the protonation caveat.') };

const PLURAL_RULE = { rule: 'plural', why: bi('只去掉最後一個 s；data/koh.json 裡沒有任何兩列只差一個字尾 s，所以這條在這份資料上不會撞到別的化合物。', 'Only a single trailing "s" is removed; no two rows in data/koh.json differ only by a trailing "s", so on this data the rule cannot collide with a different compound.') };

const MULTIPLIER = { mono: 1, hemi: 0.5, sesqui: 1.5, di: 2, tri: 3, tetra: 4, penta: 5, hexa: 6 };
const BASICITY = PHOSPHATES.map(p => p.modifier);
const AMBIGUOUS_BASICITY = 'phosphate';   // 這個字尾不寫鹼度就是三選一（見 PHOSPHATES），所以不准在沒寫的情況下拆
const HYDRATE_WORDS = DROP_SUFFIX.find(d => d.rule === 'hydrate').words;
const ION_WORDS = DROP_SUFFIX.find(d => d.rule === 'ion-notation').words;
const MAX_ALIAS_STEPS = 4;   // 名稱變體最多串幾條規則。串太多就不是「同一個名字的另一種寫法」了

// ── 一定要講出來的話 ──
// 每一條都有 id，讓呼叫端可以程式判斷，不必去剖析字串。數字一律從 PROTONATION_SPREAD 來，不另外編。
const P = PROTONATION_SPREAD;
const CAVEATS = {
  conjugateAcid: bi(
    `這是酸加成鹽：藥本體在水裡是質子化的陽離子，而這裡用的描述符／實測值是中性游離鹼的。彙編裡同時有中性型與共軛酸的 ${P.conjugateAcid.pairs} 對化合物，兩者差中位 ${P.conjugateAcid.median} 倍，第 90 百分位 ${P.conjugateAcid.p90} 倍，最大 ${P.conjugateAcid.max} 倍（${P.conjugateAcid.worst}）。配方的 pH 決定實際是哪一種。`,
    `This is an acid addition salt: in water the drug body is the protonated cation, whereas the descriptors and measured value used here are those of the neutral free base. Of the ${P.conjugateAcid.pairs} compounds for which the compilation lists both the neutral form and its conjugate acid, the two differ by a median factor of ${P.conjugateAcid.median}, a 90th-percentile factor of ${P.conjugateAcid.p90} and at most ${P.conjugateAcid.max} (${P.conjugateAcid.worst}). The pH of the formulation decides which form is actually present.`),
  protonation: bi(
    `解析出來的帶電狀態跟借用的那一列對不上。彙編裡同時有「酸」與「對應陰離子」的 ${P.acidAnion.pairs} 對化合物，兩者差中位 ${P.acidAnion.median} 倍，最大 ${P.acidAnion.max} 倍（${P.acidAnion.worst}）；${P.acidAnion.over3} 對差超過 3 倍。這個數字要當成「差不多這個量級」，而且 pH 一變就要重看。`,
    `The charge state resolved from the name does not match the row the value was borrowed from. Of the ${P.acidAnion.pairs} compounds for which the compilation lists both the acid and its corresponding anion, the two differ by a median factor of ${P.acidAnion.median} and at most ${P.acidAnion.max} (${P.acidAnion.worst}); ${P.acidAnion.over3} pairs differ by more than a factor of 3. Read the figure as an order of magnitude, and re-examine it whenever the pH changes.`),
  chlorideReversible: bi(
    '氯離子那一條是在 pH 約 2 量的（彙編第 31 列自己標了 pH ~2）。氫氧自由基加到氯離子上是個可逆的平衡，加成物要有酸才會往下走；注射劑那種接近中性的 pH 下，拿 4.3×10⁹ 去算會把氯離子搶走的自由基算得過多。要用這個值之前先確認配方的 pH。',
    'The chloride value was measured at about pH 2 (entry 31 of the compilation states pH ~2 itself). Addition of a hydroxyl radical to chloride is a reversible equilibrium whose adduct only proceeds in the presence of acid; at the near-neutral pH of an injection, using 4.3×10⁹ overstates how much of the radical budget chloride takes. Confirm the pH of the formulation before using this value.'),
  bromidePh: bi(
    '溴離子那一條是在 pH 約 1 量的（彙編第 10 列標的）。跟氯離子一樣要先確認配方的 pH。',
    'The bromide value was measured at about pH 1 (as stated at entry 10 of the compilation). As with chloride, confirm the pH of the formulation first.'),
  bitartrateBracket: bi(
    '酒石酸氫根（單陰離子）本身沒有實測值，但它的兩端都有：酒石酸 7×10⁸（第 1163 列，pH 2-2.2）與酒石酸根 6.8×10⁸（第 1164 列，pH 9）。兩端只差 1.03 倍，所以中間那一個落在這個區間裡，但這是夾出來的區間，不是量到的一個數。',
    'Hydrogen tartrate, the mono-anion, has no measured value of its own, but both ends of its protonation range do: tartaric acid at 7×10⁸ (entry 1163, pH 2–2.2) and tartrate at 6.8×10⁸ (entry 1164, pH 9). The two ends differ by only a factor of 1.03, so the intermediate form lies inside that interval — but this is a bracket, not a measurement.'),
  inertCounterion: bi(
    '閉殼層的金屬陽離子（鈉、鉀、鈣、鎂、鋰、鋅）沒有實測值，這裡也不給它一個數字。它們已經在最穩定的氧化態，彙編裡沒有這些條目。注意：在「按反應速率×濃度分配自由基」那段算式裡，「不參與競爭」跟「k＝0」算出來一樣——差別在於講法：這裡講的是沒有這個數字、而且不預期它參與，不是量到 0。要照實呈現就把它放進 noCompete 那一格（src/mix.js 對水就是這樣處理的），不要填 kOH＝0。',
    'Closed-shell metal cations (sodium, potassium, calcium, magnesium, lithium, zinc) have no measured value, and none is supplied here. They are already in their most stable oxidation state and the compilation has no entries for them. Note that in the arithmetic that divides radicals by rate × concentration, "does not compete" and "k = 0" give the same result — the difference is in what is claimed: the claim here is that there is no such number and that the ion is not expected to take part, not that zero was measured. To represent this honestly, place it in the noCompete field, as src/mix.js does for water, rather than entering a kOH of 0.'),
  counterionCompetes: bi(
    '配對離子不是旁觀者：它溶在同一瓶水裡，自己也會搶氫氧自由基，莫耳濃度還常常跟主成分一樣高。要算對整瓶的自由基分配，它要當成獨立的一味成分放進去，不能併進主成分的數字裡。',
    'The counterion is not a spectator: it is dissolved in the same solution, takes its own share of the hydroxyl radicals, and its molar concentration is often as high as the active ingredient\u2019s. To divide the radical budget correctly it must be entered as an ingredient in its own right, not folded into the active ingredient\u2019s figure.'),
  hydrateWater: bi(
    'PubChem 給的結構帶結晶水。結晶水溶進水裡就是溶劑，不另外算一味，但它會讓分子量比無水鹽大——用標示毫克數換算莫耳濃度時，要確認用的是哪一個分子量。',
    'The structure PubChem returns carries water of crystallisation. On dissolution that water becomes solvent and is not counted as an ingredient, but it makes the molecular weight larger than that of the anhydrous salt: when converting a labelled mass to a molar concentration, check which molecular weight is being used.'),
  siblingRows: bi(
    '同一個 CID 在彙編裡不只一列（中性型與共軛酸各一條，量的 pH 不同）。這裡挑了其中一條，挑哪一條由解析出來的帶電狀態決定，其他幾條一併列出來。',
    'The compilation has more than one row for this CID (the neutral form and its conjugate acid, measured at different pH). One row was taken here, chosen by the charge state resolved from the name, and the others are listed alongside.'),
  lookupMissing: bi(
    '這一味的游離型要另外向 PubChem 查描述符才推得動，呼叫端沒有提供（opts.lookup）。沒有描述符就沒有數字，不拿別的成分的值頂替。',
    'Resolving this part needs the descriptors of its free form from PubChem, and the caller supplied none (opts.lookup). Without descriptors there is no number, and no value from another ingredient is substituted for it.'),
};

const caveatList = ids => freeze([...new Set(ids)].filter(id => CAVEATS[id]).map(id => ({ id, ...CAVEATS[id] })));

// ── 名稱變體 ──

const cationFor = word => {
  for (const c of CATIONS) {
    if (word === c.token) return { cation: c, count: 1, explicit: false };   // 「sodium citrate」沒寫幾個，先記 1，有結構再由結構決定
    for (const [m, n] of Object.entries(MULTIPLIER)) if (word === m + c.token) return { cation: c, count: n, explicit: true };
  }
  return null;
};
const anionFor = word => ANIONS.find(a => a.token === word) ?? null;
const reactiveFor = word => REACTIVE_COUNTERIONS.find(r => word === r.token || Object.keys(MULTIPLIER).some(m => word === m + r.token)) ?? null;

/** 一個名字可以變出哪些候選寫法。回傳 [{ key, steps }]，steps 記下串了哪幾條規則。只做列舉的替換，不做模糊比對。 */
function variants(name) {
  const start = { text: String(name).trim().toLowerCase(), steps: [] };
  const seen = new Map([[norm(start.text), start]]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift();
    if (cur.steps.length >= MAX_ALIAS_STEPS) continue;
    for (const next of oneStep(cur)) {
      const key = norm(next.text);
      if (!key || seen.has(key)) continue;
      seen.set(key, next);
      queue.push(next);
    }
  }
  return [...seen.values()].map(v => ({ key: norm(v.text), text: v.text, steps: freeze(v.steps) }));
}

/** 一步可以變出來的寫法。規則的順序固定，所以同一個輸入永遠得到同一組候選。 */
function oneStep(cur) {
  const out = [], w = words(cur.text), used = new Set(cur.steps.map(s => s.rule));
  const add = (text, rule, note) => { if (isText(text) && !used.has(rule)) out.push({ text: text.trim(), steps: [...cur.steps, { rule, note }] }); };

  // 1. 同義名：整個字換掉，或名字裡的某一個字換掉
  for (const s of SYNONYMS) {
    if (w.includes(s.from)) add(w.map(x => (x === s.from ? s.to : x)).join(' '), 'synonym', `${s.from} → ${s.to}`);
    if (w.includes(s.to)) add(w.map(x => (x === s.to ? s.from : x)).join(' '), 'synonym', `${s.to} → ${s.from}`);
  }
  // 2. ion／anion／cation 字尾：去掉，或加上去
  if (w.length > 1 && ION_WORDS.includes(w[w.length - 1])) add(w.slice(0, -1).join(' '), 'ion-notation', `去掉字尾 ${quote(w[w.length - 1])}`);
  else add(`${cur.text} ion`, 'ion-notation', '加上字尾「ion」');
  // 3. 結晶水與「salt」
  if (w.length > 1 && HYDRATE_WORDS.includes(w[w.length - 1])) add(w.slice(0, -1).join(' '), 'hydrate', `去掉字尾 ${quote(w[w.length - 1])}`);
  if (w.length > 1 && w[w.length - 1] === 'salt') add(w.slice(0, -1).join(' '), 'salt-word', '去掉字尾「salt」');
  // 4. 單複數：只去掉最後一個 s
  const last = w[w.length - 1];
  if (last && last.length > 3 && last.endsWith('s') && !last.endsWith('ss')) add([...w.slice(0, -1), last.slice(0, -1)].join(' '), 'plural', `${last} → ${last.slice(0, -1)}`);
  // 4.5 酸 ↔ 陰離子（citrate ↔ citric acid）
  if (last) {
    if (/ate$/.test(last)) add([...w.slice(0, -1), last.replace(/ate$/, 'ic'), 'acid'].join(' '), 'acid-anion', `${last} → ${last.replace(/ate$/, 'ic')} acid`);
    if (/ite$/.test(last)) add([...w.slice(0, -1), last.replace(/ite$/, 'ous'), 'acid'].join(' '), 'acid-anion', `${last} → ${last.replace(/ite$/, 'ous')} acid`);
    if (last === 'acid' && w.length >= 2) {
      const stem = w[w.length - 2];
      if (/ic$/.test(stem)) add([...w.slice(0, -2), stem.replace(/ic$/, 'ate')].join(' '), 'acid-anion', `${stem} acid → ${stem.replace(/ic$/, 'ate')}`);
      if (/ous$/.test(stem)) add([...w.slice(0, -2), stem.replace(/ous$/, 'ite')].join(' '), 'acid-anion', `${stem} acid → ${stem.replace(/ous$/, 'ite')}`);
    }
  }
  // 5. 配對離子：陽離子在頭或在尾都可能（sodium chloride／levothyroxine sodium／edetate disodium）。
  //    沒有結構佐證時，陰離子字尾只准動 needsStructure: false 的那幾個（hydrochloride 這種不可能是酯類的）。
  if (w.length > 1) {
    const head = cationFor(w[0]), tail = cationFor(w[w.length - 1]);
    // 「sodium phosphate」沒寫鹼度就不准去掉陽離子：剩下的「phosphate」會對到磷酸根那一列，
    // 但這個名字也可能是磷酸二氫根或磷酸氫根，三者在彙編裡差 500 倍。拒絕要在這裡就擋住，不能只擋在 resolveSalt。
    // 注意「先加 ion 再去掉 sodium」也走得到，所以比對之前要先把 ion／結晶水／salt 這些字摘掉。
    const bare = rest => rest.filter(x => !ION_WORDS.includes(x) && !HYDRATE_WORDS.includes(x) && x !== 'salt');
    const ambiguous = rest => { const b = bare(rest); return b.length === 1 && b[0] === AMBIGUOUS_BASICITY && !rest.some(x => BASICITY.includes(x)); };
    // 會螯合的陽離子（鈣、鎂、鋅）不准只看名字就拆掉：螯合物不是解離成兩個離子，要走 resolveSalt 拿結構來看
    if (head && !head.cation.chelates && !ambiguous(w.slice(1))) add(w.slice(1).join(' '), 'counterion', `去掉陽離子 ${quote(w[0])}`);
    if (tail && !tail.cation.chelates && !ambiguous(w.slice(0, -1))) add(w.slice(0, -1).join(' '), 'counterion', `去掉陽離子 ${quote(w[w.length - 1])}`);
    const an = anionFor(w[w.length - 1]);
    if (an && !an.needsStructure) add(w.slice(0, -1).join(' '), 'counterion', `去掉陰離子 ${quote(w[w.length - 1])}`);
  }
  return out;
}

const SAMENESS = {
  exact: bi('名字一模一樣，沒有換。', 'The name is identical; nothing was substituted.'),
  'same-body-other-protonation': bi('同一個分子體，但帶電狀態不一樣（借的是酸、要的是陰離子，或反過來）——這一步要連著 pH 一起看。', 'The same molecular body in a different charge state (the acid was borrowed where the anion was wanted, or the reverse); this step has to be read together with the pH.'),
  'same-molecule': bi('同一個分子，只是寫法不同。', 'The same molecule, written differently.'),
  'same-ion': bi('鹽解離之後，溶在水裡的就是這個離子。', 'This is the ion that is present in water once the salt dissociates.'),
};
// 換得越少越優先。名字在庫裡就是庫裡那一列（exact），永遠勝過任何替換；
// 「只是寫法不同」勝過「換成解離出來的離子」，而「換掉帶電狀態」排最後——benzoate 要對到 Benzoate ion，不是 Benzoic acid。
const SAMENESS_RANK = ['exact', 'same-molecule', 'same-ion', 'same-body-other-protonation'];
const rankOf = steps => {
  const ids = steps.map(x => x.rule);
  if (!ids.length) return 0;
  if (ids.includes('acid-anion')) return 3;
  if (ids.includes('counterion')) return 2;
  return 1;
};

/**
 * 名稱變體對到 data/koh.json 裡哪一列，附「為什麼認為是同一個」。
 * 回傳 null＝這個名字的任何一種寫法都對不到庫裡；回傳 { ok: false }＝不只對到一列，不挑，照實說不知道是哪一個。
 * 回傳的 row 是 koh.js 的 measured() 給的那一列（含 siblings），steps 是串了哪幾條規則，rules 是那幾條規則各自的安全理由。
 */
export function aliasHit(lib, name) {
  need(isText(name), '要給一個名字');
  const cands = variants(name);
  const hits = [];
  for (const c of cands) {
    const row = measured(lib, { name: c.text });
    if (row) hits.push({ ...c, row });
  }
  if (!hits.length) return null;
  // 先照「換得多少」排（rankOf），再照步數排。所以同一個輸入永遠得到同一個結果，而且永遠挑換得最少的那一條路。
  hits.sort((a, b) => rankOf(a.steps) - rankOf(b.steps) || a.steps.length - b.steps.length);
  const distinct = [...new Map(hits.map(h => [h.row.name, h])).values()];
  const best = distinct[0];
  const tie = (x, y) => rankOf(x.steps) === rankOf(y.steps) && x.steps.length === y.steps.length;
  const others = distinct.slice(1).filter(o => tie(best, o));   // 只有「一樣好」的另一條路才算分不出來；比較差的那條不算
  const ruleIds = [...new Set(best.steps.map(s => s.rule))];
  const sameness = SAMENESS_RANK[rankOf(best.steps)];
  const rules = freeze(ruleIds.map(id => ({ id, why: ruleWhy(id) })));
  if (others.length) {
    return freeze({
      ok: false, asked: name, row: null, matchedName: null, steps: best.steps, rules, sameness: null, alternatives: [best, ...others].map(o => o.row.name),
      why: bi(`${quote(name)}可以用一樣少的改動對到彙編裡不同的列：${[best, ...others].map(d => d.row.name).join('、')}。分不出是哪一個就不挑，這一味回 null。`,
              `${quote(name)} reaches different rows of the compilation with equally few changes: ${[best, ...others].map(d => d.row.name).join(', ')}. Where they cannot be told apart, none is chosen and this ingredient returns null.`),
    });
  }
  const steps = best.steps.map(s => s.note).join('、');
  return freeze({
    ok: true, asked: name, row: best.row, matchedName: best.row.name, steps: best.steps, rules, sameness, alternatives: [],
    why: best.steps.length === 0
      ? bi(`${quote(name)}在彙編裡就是這個名字（${best.row.name}），沒有換化合物。`, `${quote(name)} is listed in the compilation under this very name (${best.row.name}); no compound was substituted.`)
      : bi(`${quote(name)}在彙編裡查不到，改用${quote(best.row.name)}那一列：${steps}。憑什麼認為是同一個——${rules.map(r => r.why.zh).join('')}${SAMENESS[sameness].zh}`,
           `${quote(name)} is not in the compilation, so the row for ${quote(best.row.name)} was used instead: ${steps}. Why these are taken to be the same: ${rules.map(r => r.why.en).join(' ')} ${SAMENESS[sameness].en}`),
  });
}

function ruleWhy(id) {
  const d = DROP_SUFFIX.find(x => x.rule === id);
  if (d) return d.why;
  if (id === 'plural') return PLURAL_RULE.why;
  if (id === 'acid-anion') return ACID_ANION_RULE.why;
  if (id === 'synonym') return bi('同義名是列舉出來的對照表，一條一條寫明憑什麼是同一個分子，沒有模糊比對。', 'The synonyms are an enumerated table in which each entry states why the two names denote the same molecule; no fuzzy matching is involved.');
  if (id === 'counterion') return bi('配對離子是列舉出來的對照表：去掉的是一個指名道姓的離子（鈉、鉀、氯……），剩下的才是溶在水裡真正會反應的那一半。', 'The counterions are an enumerated table: what is removed is a named ion (sodium, potassium, chloride, …), and what remains is the half that actually reacts in solution.');
  return bi('（這條規則沒有登記安全理由，不應該出現）', '(This rule has no recorded safety justification and should not appear.)');
}

// ── 結構佐證 ──

/** SMILES 拆成幾個組成，水有幾個，指定的陽離子有幾個。沒給 SMILES 就回 null（不是 0：沒看到結構跟看到單一分子是兩回事）。 */
function structure(smiles) {
  if (!isText(smiles)) return null;
  const comps = smiles.trim().split('.').filter(Boolean);
  const waters = comps.filter(c => c === 'O').length;
  return freeze({ components: comps.length, waters, bodies: comps.length - waters, counts: comps.reduce((m, c) => ({ ...m, [c]: (m[c] ?? 0) + 1 }), {}) });
}

// ── 鹽的解析 ──

/**
 * 名字（加上結構，如果有的話）→ 這個鹽在水裡解離成哪幾個東西。
 * opts: { smiles, formula, cid }——smiles 給了就拿來佐證：組成數、陽離子個數要跟名字對得上，對不上就拒絕解析。
 * 回傳 null＝這個名字不像鹽，或是表裡沒有的配對離子（不猜）。
 * 回傳的 parts 每一味都有 perMole：一莫耳這個鹽解離出幾莫耳這一味——拿標示毫克數換算濃度時要用到。
 */
export function resolveSalt(name, opts = {}) {
  need(isText(name), '要給一個名字');
  need(isObj(opts), 'opts 要是一個物件');
  const asked = String(name).trim();
  const st = structure(opts.smiles);
  const w = words(asked);
  if (w.length < 2) return null;  // 單一個字不可能是「本體＋配對離子」

  // 先摘掉鹼度與結晶水這些修飾字
  const mods = [];
  let rest = [...w];
  for (let i = rest.length - 1; i >= 0; i--) {
    if (BASICITY.includes(rest[i]) || HYDRATE_WORDS.includes(rest[i])) { mods.push(rest[i]); rest.splice(i, 1); }
  }
  const basicity = mods.find(m => BASICITY.includes(m)) ?? null;

  // 擋下有機／會反應的配對離子：不當成旁觀者帶過去
  for (const word of rest) {
    const bad = reactiveFor(word);
    if (bad) return refuse(asked, 'reactiveCounterion',
      bi(`${quote(asked)}的配對離子是${quote(word)}，它自己就會跟氫氧自由基反應（${bad.zh}），不能當成不參與的配對離子帶過去。把它當成獨立的一味成分，自己查它的速率常數。`,
         `The counterion in ${quote(asked)} is ${quote(word)}, which itself reacts with hydroxyl radicals (${bad.en}). It cannot be carried along as a non-participating counterion: enter it as an ingredient in its own right and look up its own rate constant.`));
  }

  // 陽離子可能在頭（sodium chloride）或在尾（levothyroxine sodium、edetate disodium）
  let cation = null, cationCount = 0, explicitCount = false;
  const head = cationFor(rest[0]), tail = rest.length > 1 ? cationFor(rest[rest.length - 1]) : null;
  if (head) { cation = head.cation; cationCount = head.count; explicitCount = head.explicit; rest = rest.slice(1); }
  else if (tail) { cation = tail.cation; cationCount = tail.count; explicitCount = tail.explicit; rest = rest.slice(0, -1); }
  if (!rest.length) return null;

  // 名字裡還有第二個陽離子（乙二胺四乙酸鈣鈉這種複鹽／螯合物）：光看名字分不出是複鹽還是螯合物，不猜
  const second = rest.map(cationFor).find(Boolean);
  if (cation && second) return refuse(asked, 'multipleCations',
    bi(`${quote(asked)}的名字裡有兩個陽離子（${cation.zh}與${second.cation.zh}）。這可能是複鹽，也可能是螯合物——乙二胺四乙酸鈣鈉的鈣就是被 EDTA 包在裡面的，整個錯合物跟游離的 EDTA 不是同一個東西。光看名字分不出來，不猜。`,
       `${quote(asked)} names two cations (${cation.en} and ${second.cation.en}). This may be a double salt or it may be a chelate — in calcium disodium edetate the calcium is held inside the EDTA, and the complex is not the same substance as free EDTA. The name alone cannot tell them apart, so no guess is made.`));
  // 會螯合的陽離子配上有機本體：同上，分不出鹽還是螯合物
  // （'phosphate' 刻意不在 ANIONS 表裡——它要先過下面的鹼度那一關——所以這裡要特別讓它過，才走得到那一關。）
  if (cation?.chelates && rest.length && !anionFor(rest[rest.length - 1]) && rest[0] !== 'phosphate') return refuse(asked, 'possibleChelate',
    bi(`${quote(asked)}的${cation.zh}可能是被本體螯合住的，不是解離出來的配對離子。螯合物是另一個物種，反應性跟游離的本體不一樣，光看名字分不出來，不猜。（配上氯離子、硫酸根這種單純的無機陰離子就沒有這個問題，那種拆得出來。）`,
       `The ${cation.en} in ${quote(asked)} may be held by the body as a chelate rather than released as a counterion. A chelate is a different species whose reactivity differs from the free body, and the name alone cannot tell them apart, so no guess is made. (Paired with a simple inorganic anion such as chloride or sulfate this problem does not arise, and such a name is resolved.)`));

  // 磷酸鈉：一定要看鹼度，沒寫就拒絕（三種差 500 倍）
  if (cation && rest.length === 1 && rest[0] === 'phosphate') {
    if (!basicity) return refuse(asked, 'ambiguousBasicity',
      bi(`${quote(asked)}沒有寫鹼度。${cation.zh}磷酸鹽有三種，解離出來的陰離子在彙編裡差 500 倍：monobasic → 磷酸二氫根 2×10⁴（第 173 列）、dibasic → 磷酸氫根 1.5×10⁵（第 172 列）、tribasic → 磷酸根 1×10⁷（第 171 列）。猜錯一級差 7.5 倍，不猜。`,
         `${quote(asked)} does not state the basicity. There are three ${cation.en} phosphates, and the anions they release span a factor of 500 in the compilation: monobasic gives dihydrogen phosphate at 2×10⁴ (entry 173), dibasic gives hydrogen phosphate at 1.5×10⁵ (entry 172), and tribasic gives phosphate at 1×10⁷ (entry 171). Getting the basicity wrong by one step is a factor of 7.5, so no guess is made.`));
    const ph = PHOSPHATES.find(p => p.modifier === basicity);
    if (cation.charge !== 1) return refuse(asked, 'chargeDoesNotBalance',
      bi(`${quote(asked)}：${PHOSPHATES.map(x => x.modifier).join('／')}這組對照表的陽離子個數（1／2／3 個）只有一價陽離子才成立。${cation.zh}是 ${cation.charge} 價，化學計量不一樣（磷酸鈣是 3:2 不是 3:1），這支拆不出來，不猜。`,
         `${quote(asked)}: the cation counts in the ${PHOSPHATES.map(x => x.modifier).join('/')} table (1, 2 and 3) hold only for a monovalent cation. ${cation.en} carries a charge of ${cation.charge} and the stoichiometry differs (calcium phosphate is 3:2, not 3:1); this module cannot resolve it and makes no guess.`));
    return salt(asked, st, { cation, cationCount: ph.cations, explicitCount: true, anion: { ...ph, token: 'phosphate', needsStructure: true, caveats: [], libName: ph.libName }, parentWords: [], basicity });
  }

  const anion = anionFor(rest[rest.length - 1]);
  const parentWords = anion ? rest.slice(0, -1) : rest;
  if (!cation && !anion) return null;                       // 名字裡根本沒有配對離子
  if (anion && !parentWords.length && !cation) return null; // 名字就是一個離子本身，不是鹽
  return salt(asked, st, { cation, cationCount, explicitCount, anion, parentWords, basicity });
}

const refuse = (asked, reason, why) => freeze({ asked, resolvedTo: null, parts: [], ok: false, reason, confidence: 'none', caveats: [], why, structure: null });

function salt(asked, st, { cation, cationCount, explicitCount, anion, parentWords, basicity }) {
  const parentName = parentWords.join(' ');
  const hasParent = parentWords.length > 0;
  const checks = [], problems = [];

  // 需要結構佐證的陰離子：沒有結構、或結構是單一一個共價分子，就不准拆
  if (anion?.needsStructure) {
    if (!st) problems.push(bi(`字尾${quote(anion.token)}也可能是共價基團${anion.covalentExample ? `（彙編裡就有 ${anion.covalentExample}）` : ''}，沒有結構可以佐證就不拆。把 PubChem 查到的 SMILES 傳進 opts.smiles 再試一次。`,
      `The suffix ${quote(anion.token)} can also name a covalent group${anion.covalentExample ? ` (the compilation contains ${anion.covalentExample})` : ''}, and without a structure to confirm it the name is not split. Pass the SMILES from PubChem as opts.smiles and try again.`));
    else if (st.bodies < 2) problems.push(bi(`${quote(asked)}的名字以${quote(anion.token)}結尾，但 PubChem 給的結構只有一個組成（SMILES 沒有分隔點），是一個共價分子不是鹽${anion.covalentExample ? `——${anion.covalentExample} 就是這種情形` : ''}。不拆。`,
      `${quote(asked)} ends in ${quote(anion.token)}, but the structure PubChem returns has a single component (no dot in the SMILES): it is a covalent molecule, not a salt${anion.covalentExample ? `, the situation of ${anion.covalentExample}` : ''}. It is not split.`));
  }
  // 陽離子個數：名字講的要跟結構數出來的一樣
  if (cation && st) {
    const seen = st.counts[cation.smiles] ?? 0;
    if (seen === 0) problems.push(bi(`名字裡有${cation.zh}，PubChem 給的結構裡卻找不到 ${cation.smiles}。名稱與結構對不上就不拆。`,
      `The name contains ${cation.en}, but the structure PubChem returns contains no ${cation.smiles}. Where name and structure disagree, the name is not split.`));
    else if (seen !== cationCount && explicitCount) problems.push(bi(`名字寫的是 ${cationCount} 個${cation.zh}，結構裡卻數到 ${seen} 個。名稱與結構各說各話就不拆。`,
      `The name states ${cationCount} ${cation.en}(s) while the structure contains ${seen}. Where name and structure contradict each other, the name is not split.`));
    else if (seen !== cationCount) {
      // 名字沒寫幾個（「sodium citrate」），結構寫了（PubChem CID 6224 是三鈉鹽）。結構是比較硬的證據，照結構算，並且講出來。
      checks.push(bi(`名字沒寫幾個${cation.zh}，結構裡數到 ${seen} 個 ${cation.smiles}，照結構算 ${seen} 個——這會決定本體在水裡帶幾價`,
        `The name does not say how many ${cation.en}s there are; the structure contains ${seen} ${cation.smiles}, so ${seen} is used — this decides the charge the body carries in water`));
      cationCount = seen;
    }
    else checks.push(bi(`結構佐證：SMILES 裡數到 ${seen} 個 ${cation.smiles}，跟名字講的 ${cationCount} 個一樣`, `Structural confirmation: the SMILES contains ${seen} ${cation.smiles}, matching the ${cationCount} implied by the name`));
  }
  if (st && st.bodies >= 2) checks.push(bi(`結構佐證：PubChem 的 SMILES 分成 ${st.bodies} 個組成${st.waters ? `（另有 ${st.waters} 個結晶水）` : ''}，確實是鹽不是單一共價分子`,
    `Structural confirmation: PubChem\u2019s SMILES separates into ${st.bodies} components${st.waters ? `, with ${st.waters} water(s) of crystallisation besides` : ''}, so it is indeed a salt and not a single covalent molecule`));
  if (problems.length) return refuse(asked, 'structureDisagrees', bi(problems.map(p => p.zh).join('　'), problems.map(p => p.en).join(' ')));

  // 本體在水裡的帶電狀態＝配對離子的電荷反過來算
  const cationCharge = cation ? cation.charge * cationCount : 0;
  const anionCharge = anion ? anion.charge : 0;
  const parentCharge = hasParent ? -(cationCharge + anionCharge) : null;
  // 沒有有機本體的純無機鹽：陰離子幾莫耳由電荷平衡決定，不是一律 1。
  // 氯化鈣一莫耳解離出 2 莫耳氯離子；拿標示毫克數換算濃度時這個倍數會直接乘進去。
  let anionPerMole = 1;
  if (anion && !hasParent && cation) {
    anionPerMole = cationCharge / Math.abs(anionCharge);
    if (!Number.isInteger(anionPerMole) || anionPerMole < 1) return refuse(asked, 'chargeDoesNotBalance',
      bi(`${quote(asked)}的電荷配不平：${cationCount} 個${cation.zh}（共 +${cationCharge} 價）配 ${anionCharge} 價的${anion.zh}，算出來要 ${Number(anionPerMole.toFixed(3))} 個陰離子。這個名字的化學計量不是一個陽離子配整數個陰離子（磷酸鈣那種 3:2 就是這樣），這支拆不出來，不猜。`,
         `The charges in ${quote(asked)} do not balance: ${cationCount} ${cation.en}(s), carrying +${cationCharge} in all, against an anion of charge ${anionCharge}, would need ${Number(anionPerMole.toFixed(3))} anions. The stoichiometry of this name is not a whole number of anions per cation group (calcium phosphate, at 3:2, is of this kind); this module cannot resolve it and makes no guess.`));
  }

  const parts = [];
  if (hasParent) parts.push(freeze({
    name: parentName, role: 'parent', lookupName: parentName, cid: null, ion: null, charge: parentCharge, perMole: 1,
    scavenges: true, libName: null, label: bi(`${parentName}（本體）`, `${parentName} (the body of the salt)`),
    why: bi(`${quote(asked)} 的本體。配對離子帶 ${cationCharge + anionCharge > 0 ? '+' : ''}${cationCharge + anionCharge} 價，所以本體在水裡帶 ${parentCharge > 0 ? '+' : ''}${parentCharge} 價。反應的是這一半。`,
            `The body of ${quote(asked)}. The counterions carry a charge of ${cationCharge + anionCharge}, so in water the body carries ${parentCharge}. This is the half that reacts.`),
  }));
  if (anion) parts.push(freeze({
    name: anion.libName ?? anion.en, role: 'counterion', lookupName: anion.libName ?? anion.token, cid: anion.cid, ion: anion.ion,
    charge: anion.charge, perMole: anionPerMole, scavenges: true, libName: anion.libName, bracket: anion.bracket ?? null, label: bi(`${anion.zh}（配對離子）`, `${anion.en} (counterion)`),
    why: anion.why ?? bi(`${quote(asked)} 的陰離子。`, `The anion of ${quote(asked)}.`),
  }));
  if (cation) parts.push(freeze({
    name: cation.en, role: 'counterion', lookupName: cation.en, cid: cation.cid, ion: cation.ion, charge: cation.charge,
    perMole: cationCount, scavenges: false, libName: null, label: bi(`${cation.zh}（配對離子）`, `${cation.en} (counterion)`),
    why: bi(`一莫耳${quote(asked)}解離出 ${cationCount} 莫耳${cation.zh}。它不參與搶自由基，也沒有實測值——這裡不給它數字。`,
            `One mole of ${quote(asked)} releases ${cationCount} mole(s) of ${cation.en}. It does not compete for radicals and has no measured value; no number is given for it here.`),
  }));

  const caveats = [...(anion?.caveats ?? []), 'counterionCompetes'];
  if (cation) caveats.push('inertCounterion');
  if (st?.waters) caveats.push('hydrateWater');
  const primary = parts.find(p => p.role === 'parent') ?? parts.find(p => p.scavenges) ?? null;
  const confidence = st ? 'good' : 'rough';
  const zh = [`${quote(asked)}是鹽：在水裡解離成 ${parts.map(p => `${p.perMole} 份${p.label.zh}`).join('＋')}。`];
  const en = [`${quote(asked)} is a salt: in water it dissociates into ${parts.map(p => `${p.perMole} part(s) ${p.label.en}`).join(' + ')}.`];
  if (checks.length) { zh.push(checks.map(c => c.zh).join('；') + '。'); en.push(checks.map(c => c.en).join('; ') + '.'); }
  else { zh.push('沒有拿到結構可以佐證，這是只看名字拆出來的，把握程度降一級。'); en.push('No structure was available to confirm this, so the split rests on the name alone and the confidence is lowered accordingly.'); }
  if (basicity) { zh.push(`鹼度照名字裡的${quote(basicity)}判定。`); en.push(`The basicity was read from ${quote(basicity)} in the name.`); }

  return freeze({
    asked, ok: true, reason: null, resolvedTo: primary ? primary.lookupName : null, parts, primary, confidence,
    caveats: caveatList(caveats), structure: st, cationCount: cation ? cationCount : 0,
    why: bi(zh.join(''), en.join(' ')),
  });
}

// ── 從幾列裡挑一列：照解析出來的帶電狀態挑，而且講出來 ──
// 彙編把同一個 CID 的中性型與共軛酸各列一條（Adrenaline／Adrenaline, conjugate acid），koh.js 的 byCid 後面蓋前面，
// 所以不挑就等於「隨這份資料的排列順序決定」。這裡照帶電狀態挑，並把沒挑的那幾條一起回去。
function pickByCharge(hit, expectedCharge) {
  const rows = [hit, ...hit.siblings];
  if (rows.length === 1 || expectedCharge == null) return { row: hit, picked: null, rows, matchedState: false };
  const isAcid = r => /,\s*conjugate acid$/i.test(r.name);
  const isBase = r => /,\s*conjugate base$/i.test(r.name);
  const want = expectedCharge > 0 ? rows.find(isAcid) : expectedCharge < 0 ? (rows.find(isBase) ?? rows.find(r => !isAcid(r))) : rows.find(r => !isAcid(r) && !isBase(r));
  const row = want ?? hit;
  return {
    row, rows, matchedState: want !== undefined,
    picked: bi(`同一個 CID ${hit.cid} 在彙編裡有 ${rows.length} 列（${rows.map(r => `${r.name} ${num(r.k, 2)}，pH ${r.ph ?? '原文未標'}`).join('；')}）。解析出來本體在水裡帶 ${expectedCharge > 0 ? '+' : ''}${expectedCharge} 價，所以取${quote(row.name)}那一列。`,
      `CID ${hit.cid} has ${rows.length} rows in the compilation (${rows.map(r => `${r.name} ${num(r.k, 2)} at pH ${r.ph ?? 'not stated'}`).join('; ')}). The body resolves to a charge of ${expectedCharge} in water, so the row for ${quote(row.name)} was taken.`),
  };
}

/** 一味（本體或配對離子）的速率常數。照順序試：編號查庫 → 表裡登記的庫內名稱 → 名稱變體 → 用呼叫端給的描述符類推。 */
function partKOH(lib, part, lookup) {
  if (!part.scavenges) return freeze({ k: null, kRange: null, kind: null, grade: '空', row: null, substituted: false, caveats: caveatList(['inertCounterion']), why: part.why,
    noCompete: { reason: CAVEATS.inertCounterion, kOHBelow: null } });

  // 1／2. 編號或表裡登記的名稱直接查庫（兩個都是列舉出來的對照，不是猜的）
  const direct = (part.cid != null ? measured(lib, { cid: part.cid }) : null) ?? (part.libName ? measured(lib, { name: part.libName }) : null);
  if (direct) {
    const pick = pickByCharge(direct, part.charge);
    const chargeOff = !pick.matchedState && isNum(part.charge) && isNum(pick.row.d?.[7]) && pick.row.d[7] !== part.charge;
    const ids = [];
    if (pick.rows.length > 1) ids.push('siblingRows');
    if (chargeOff) ids.push(part.charge > 0 ? 'conjugateAcid' : 'protonation');
    const zh = [`${quote(part.name)}：彙編第 ${pick.row.n} 列有實測值 ${num(pick.row.k)} L/(mol·s)（第 ${pick.row.page} 頁，pH ${pick.row.ph ?? '原文未標'}，抄寫對帳：${pick.row.chk}）。`];
    const en = [`${quote(part.name)}: entry ${pick.row.n} of the compilation has a measured value of ${num(pick.row.k)} L/(mol·s) (page ${pick.row.page}, pH ${pick.row.ph ?? 'not stated'}, transcription check: ${pick.row.chk}).`];
    if (pick.picked) { zh.push(pick.picked.zh); en.push(pick.picked.en); }
    if (chargeOff) { zh.push(`注意：解析出來這一味帶 ${part.charge > 0 ? '+' : ''}${part.charge} 價，借用的那一列的電荷描述符是 ${pick.row.d[7]}，不是同一個帶電狀態。`); en.push(`Note: this part resolves to a charge of ${part.charge}, while the charge descriptor of the row used is ${pick.row.d[7]} — not the same charge state.`); }
    return freeze({ k: pick.row.k, kRange: null, kind: 'measured', grade: '文', row: pick.row, substituted: false, caveats: caveatList(ids), why: bi(zh.join(''), en.join(' ')), noCompete: null });
  }

  // 3. 名稱變體
  const alias = aliasHit(lib, part.lookupName);
  if (alias && alias.ok) {
    const pick = pickByCharge(alias.row, part.charge);
    const chargeOff = !pick.matchedState && isNum(part.charge) && isNum(pick.row.d?.[7]) && pick.row.d[7] !== part.charge;
    const ids = [];
    if (pick.rows.length > 1) ids.push('siblingRows');
    if (chargeOff) ids.push(part.charge > 0 ? 'conjugateAcid' : 'protonation');
    const zh = [alias.why.zh, `那一列（第 ${pick.row.n} 列）的實測值是 ${num(pick.row.k)} L/(mol·s)（第 ${pick.row.page} 頁，pH ${pick.row.ph ?? '原文未標'}，抄寫對帳：${pick.row.chk}）——這是${quote(pick.row.name)}量到的數字，不是${quote(part.name)}量到的。`];
    const en = [alias.why.en, `That row (entry ${pick.row.n}) carries a measured value of ${num(pick.row.k)} L/(mol·s) (page ${pick.row.page}, pH ${pick.row.ph ?? 'not stated'}, transcription check: ${pick.row.chk}) — a number measured on ${quote(pick.row.name)}, not on ${quote(part.name)}.`];
    if (pick.picked) { zh.push(pick.picked.zh); en.push(pick.picked.en); }
    return freeze({ k: pick.row.k, kRange: null, kind: 'measuredOnSubstitute', grade: '理', row: pick.row, substituted: true, alias,
      caveats: caveatList(ids), why: bi(zh.join(''), en.join(' ')), noCompete: null });
  }
  if (alias && !alias.ok) return freeze({ k: null, kRange: null, kind: null, grade: '空', row: null, substituted: false, alias, caveats: caveatList([]), why: alias.why, noCompete: null });

  // 3.5 兩端都有實測值就夾出區間，不要拿類推蓋過去。
  //     酒石酸氫根就是這種情形：它自己沒有人量過，但它的兩端（酒石酸、酒石酸根）都量過，而且只差 1.03 倍。
  //     硬推一個數會比兩端高 4 倍——有量過的東西擺在旁邊，就不該用推的。
  if (part.bracket) {
    const low = measured(lib, { name: part.bracket.low }), high = measured(lib, { name: part.bracket.high });
    if (low && high) {
      const lo = Math.min(low.k, high.k), hi = Math.max(low.k, high.k);
      return freeze({
        k: null, kRange: [lo, hi], kind: 'bracketOnSubstitute', grade: '理', row: null, substituted: true, caveats: caveatList(part.bracket.caveat ? [part.bracket.caveat] : []),
        why: bi(`${quote(part.name)}：這個帶電狀態自己沒有實測值，但兩端都有——${low.name} ${num(low.k)}（第 ${low.n} 列，pH ${low.ph ?? '原文未標'}）與 ${high.name} ${num(high.k)}（第 ${high.n} 列，pH ${high.ph ?? '原文未標'}）。它落在 ${num(lo)} 到 ${num(hi)} 之間（差 ${fold(hi / lo)} 倍）。這是夾出來的區間，不是量到的一個數，所以 k 留 null、區間寫在 kRange。`,
                `${quote(part.name)}: this charge state has no measured value of its own, but both ends of its range do — ${low.name} at ${num(low.k)} (entry ${low.n}, pH ${low.ph ?? 'not stated'}) and ${high.name} at ${num(high.k)} (entry ${high.n}, pH ${high.ph ?? 'not stated'}). It lies between ${num(lo)} and ${num(hi)}, a factor of ${fold(hi / lo)} apart. This is a bracket, not a measurement, so k is left null and the interval is reported as kRange.`),
        noCompete: null,
      });
    }
  }

  // 4. 呼叫端給的描述符 → 類推
  const found = typeof lookup === 'function' ? lookup(part.lookupName) : null;
  if (!found || !Array.isArray(found.d) || found.d.length !== DESCRIPTOR_KEYS.length) {
    const zh = [`${quote(part.name)}：彙編裡查不到，`];
    const en = [`${quote(part.name)}: not in the compilation, and `];
    if (!found) { zh.push(CAVEATS.lookupMissing.zh); en.push(CAVEATS.lookupMissing.en); }
    else { zh.push(`而且向 PubChem 查到的描述符不全（缺 ${(found.missing ?? []).join('、') || '不明'}），八個缺一個就不能拿來找相像的化合物，不補零。`); en.push(`the descriptors returned by PubChem are incomplete (missing ${(found.missing ?? []).join(', ') || 'unknown'}); one missing value out of eight makes the set unusable for finding similar compounds, and none is padded with zeros.`); }
    return freeze({ k: null, kRange: null, kind: null, grade: '空', row: null, substituted: false, caveats: caveatList(['lookupMissing']), why: bi(zh.join(''), en.join('')), noCompete: null });
  }
  const est = estimateKOH(lib, { cid: found.cid ?? undefined, name: part.lookupName, descriptors: found.d });
  if (est.value === null) return freeze({ k: null, kRange: null, kind: null, grade: '空', row: null, substituted: true, est, caveats: caveatList([]),
    why: bi(`${quote(part.name)}：彙編裡查不到，改用游離型${quote(part.lookupName)}（CID ${found.cid ?? '不明'}）的描述符去類推，但${est.why.zh}`,
            `${quote(part.name)}: not in the compilation; the descriptors of the free form ${quote(part.lookupName)} (CID ${found.cid ?? 'unknown'}) were used to read across instead, but ${est.why.en}`), noCompete: null });
  const ids = [];
  if (isNum(part.charge) && part.charge !== 0 && isNum(found.d[7]) && found.d[7] !== part.charge) ids.push(part.charge > 0 ? 'conjugateAcid' : 'protonation');
  const kind = est.kind === 'measured' ? 'measuredOnSubstitute' : 'readAcrossOnSubstitute';
  return freeze({
    k: est.value, kRange: null, kind, grade: '理', row: est.row, substituted: true, est, caveats: caveatList(ids),
    why: bi(`${quote(part.name)}：彙編裡查不到這個鹽，改拿它的游離型${quote(part.lookupName)}（CID ${found.cid ?? '不明'}）的描述符去算——換掉的是化合物，不只是名字。${est.why.zh}`,
            `${quote(part.name)}: the salt is not in the compilation, so the descriptors of its free form ${quote(part.lookupName)} (CID ${found.cid ?? 'unknown'}) were used instead — the compound was substituted, not merely renamed. ${est.why.en}`),
    noCompete: null,
  });
}

// 把握程度要降一級的告誡。寫成名單而不是散在各處的 if，才看得出是哪幾條在降級。
const DOWNGRADE = ['chlorideReversible', 'bromidePh', 'protonation', 'conjugateAcid', 'lookupMissing'];
function confidenceOf(value, kind, caveatIds, resolveConfidence) {
  if (value === null) return 'none';
  if (resolveConfidence !== 'good') return 'rough';                       // 只看名字拆的，沒有結構佐證
  if (String(kind).startsWith('readAcross')) return 'rough';              // 類推來的
  if (caveatIds.some(id => DOWNGRADE.includes(id))) return 'rough';       // pH 或帶電狀態對不上
  return 'good';                                                         // 借到的是實測值，帶電狀態也對得上；但換過化合物就拿不到 'measured'
}

const STANDS_UP = {
  conditional: bi('通常站得住：跟氫氧自由基反應的是陰離子或分子本體，鈉、鉀這些配對離子不參與。但不是永遠——帶電狀態會隨 pH 變，而速率常數對帶電狀態敏感，所以這個替換要連著配方的 pH 一起看。',
    'It usually holds: what reacts with a hydroxyl radical is the anion or the body of the molecule, not counterions such as sodium or potassium. But not always — the charge state changes with pH and the rate constant is sensitive to it, so the substitution has to be read together with the pH of the formulation.'),
  yes: bi('站得住：這是同一個分子的另一種寫法，不是換了一個化合物。', 'It holds: this is the same molecule written differently, not a different compound.'),
};

/**
 * 端到端：一個化合物（src/find.js 查回來的那個形狀）→ 速率常數，替換全部講出來。
 * compound: { name, cid, mw, formula, smiles, d, missing }；opts.lookup: name => 同樣形狀（呼叫端用 find.js 查好傳進來，這支不連網）。
 * 回傳的 substitution 是 null 就代表完全沒有換化合物；不是 null 就一定要讀它。kind 也分得出來（…OnSubstitute 結尾＝換過）。
 */
export function saltKOH(lib, compound, opts = {}) {
  need(isObj(compound) && isText(compound.name), 'compound 要是一個物件，而且有名稱');
  need(isObj(opts), 'opts 要是一個物件');
  const asked = compound.name.trim();
  const lookup = opts.lookup ?? null;
  need(lookup === null || typeof lookup === 'function', 'opts.lookup 要是一個函式或 null');
  const d = Array.isArray(compound.d) && compound.d.length === DESCRIPTOR_KEYS.length && compound.d.every(isNum) ? compound.d : null;

  // 第一步：完全不換化合物，照原樣問引擎。問得出來就到此為止——查得到就不必替換，這是鐵律。
  const direct = estimateKOH(lib, { cid: compound.cid ?? undefined, name: asked, descriptors: d ?? undefined });
  if (direct.value !== null) return freeze({
    asked, k: direct.value, kRange: null, kind: direct.kind, grade: direct.grade, confidence: direct.kind === 'measured' ? 'measured' : 'good',
    substitution: null, parts: [], primary: null, caveats: direct.row?.siblings?.length ? caveatList(['siblingRows']) : caveatList([]), direct,
    why: bi(`${quote(asked)}不必換化合物：${direct.why.zh}`, `No compound had to be substituted for ${quote(asked)}: ${direct.why.en}`),
  });

  // 第二步：是鹽就解析成離子
  const res = resolveSalt(asked, { smiles: compound.smiles, formula: compound.formula, cid: compound.cid });
  if (res && res.ok) {
    const parts = res.parts.map(p => freeze({ ...p, koh: partKOH(lib, p, lookup) }));
    const primary = res.primary ? parts[res.parts.indexOf(res.primary)] ?? null : null;
    const k = primary?.koh.k ?? null;
    const kRange = primary?.koh.kRange ?? null;
    const ids = [...res.caveats.map(c => c.id), ...parts.flatMap(p => p.koh.caveats.map(c => c.id))];
    // 鹽解離本身就是一次替換：就算借到的那一列是實測值，算的也不是「這個鹽」，所以 kind 一律掛上 OnSubstitute 的字尾
    const kind = primary?.koh.kind === 'measured' ? 'measuredOnSubstitute' : primary?.koh.kind ?? null;
    const zh = [res.why.zh, ...parts.map(p => p.koh.why.zh)];
    const en = [res.why.en, ...parts.map(p => p.koh.why.en)];
    return freeze({
      asked, k, kRange, kind, grade: k === null && kRange === null ? '空' : '理', confidence: confidenceOf(k ?? kRange, kind, ids, res.confidence),
      substitution: freeze({
        asked, used: primary?.koh.row?.name ?? primary?.lookupName ?? null, basis: 'salt-dissociation',
        sameness: 'same-ion', standsUp: 'conditional', standsUpWhy: STANDS_UP.conditional,
        steps: primary?.koh.alias?.steps ?? [], rules: primary?.koh.alias?.rules ?? [],
        why: bi(`問的是${quote(asked)}，實際算的是${quote(primary?.koh.row?.name ?? primary?.lookupName ?? '（沒有算出來）')}：${res.why.zh}`,
                `The question was about ${quote(asked)}; what was actually computed is ${quote(primary?.koh.row?.name ?? primary?.lookupName ?? '(nothing was computed)')}: ${res.why.en}`),
      }),
      parts, primary, caveats: caveatList(ids), direct, why: bi(zh.join(' ').trim(), en.join(' ').trim()),
    });
  }

  // resolveSalt 明講「不拆」的時候，這裡就到此為止——拒絕是一個決定，不是「沒找到」。
  // 再往下用名稱變體湊一個答案，等於繞過自己剛剛下的判斷（「磷酸鈉」會因此被湊成磷酸根，差 500 倍）。
  if (res && !res.ok) return freeze({
    asked, k: null, kRange: null, kind: null, grade: '空', confidence: 'none', substitution: null, parts: [], primary: null,
    caveats: caveatList([]), direct,
    why: bi(`${quote(asked)}沒有數字：${res.why.zh}（彙編裡也查不到這個名字。）`,
            `There is no number for ${quote(asked)}: ${res.why.en} (The name is not in the compilation either.)`),
  });

  // 第三步：不是鹽，但名字可能只是寫法不同
  const alias = aliasHit(lib, asked);
  if (alias && alias.ok) {
    const row = alias.row;
    return freeze({
      asked, k: row.k, kRange: null, kind: 'measuredOnSubstitute', grade: '理',
      confidence: alias.sameness === 'same-body-other-protonation' ? 'rough' : 'good',
      substitution: freeze({ asked, used: row.name, basis: 'name-variant', sameness: alias.sameness, standsUp: alias.sameness === 'same-ion' ? 'conditional' : 'yes',
        standsUpWhy: alias.sameness === 'same-ion' ? STANDS_UP.conditional : STANDS_UP.yes, steps: alias.steps, rules: alias.rules, why: alias.why }),
      parts: [], primary: null, direct,
      caveats: caveatList([...(row.siblings.length ? ['siblingRows'] : []), ...(alias.sameness === 'same-body-other-protonation' ? ['protonation'] : [])]),
      why: bi(`${alias.why.zh}那一列（第 ${row.n} 列）的實測值是 ${num(row.k)} L/(mol·s)（第 ${row.page} 頁，pH ${row.ph ?? '原文未標'}）。這是${quote(row.name)}量到的數字。`,
              `${alias.why.en} That row (entry ${row.n}) carries a measured value of ${num(row.k)} L/(mol·s) (page ${row.page}, pH ${row.ph ?? 'not stated'}). It is a number measured on ${quote(row.name)}.`),
    });
  }

  // 什麼都對不上：照實說沒有，不給數字
  const zh = [`${quote(asked)}沒有數字：彙編裡查不到，名稱變體也對不到任何一列`];
  const en = [`There is no number for ${quote(asked)}: it is not in the compilation and no name variant reaches any row`];
  if (!d) { zh.push('，描述符也不全（PubChem 對鹽類多半不給 XLogP），所以連類推都推不動。'); en.push(', and its descriptors are incomplete (PubChem mostly gives no XLogP for salts), so not even a read-across can be made.'); }
  else { zh.push(`，${direct.why.zh}`); en.push(`. ${direct.why.en}`); }
  if (alias && !alias.ok) { zh.push(alias.why.zh); en.push(alias.why.en); }
  return freeze({ asked, k: null, kRange: null, kind: null, grade: '空', confidence: 'none', substitution: null, parts: [], primary: null,
    caveats: caveatList([]), direct, why: bi(zh.join(''), en.join('')) });
}

// ── 攤出來給人對帳 ──
export const SALT_RULES = freeze({
  what: bi('鹽類解析與名稱變體用到的所有對照表與規則。每一條都列舉在這裡，沒有模糊比對、沒有編輯距離、沒有相似度門檻。',
    'Every table and rule used by the salt resolver and the name-variant matcher. All of them are enumerated here: no fuzzy matching, no edit distance, no similarity threshold.'),
  cations: CATIONS.map(c => ({ ...c, why: bi(`${c.zh}已經在最穩定的氧化態，氫氧自由基氧化不動它；彙編裡沒有這個條目，所以不給數字，也不填 0。`, `${c.en} is already in its most stable oxidation state and a hydroxyl radical cannot oxidise it further; the compilation has no entry for it, so no number is given and none is set to zero.`) })),
  anions: ANIONS,
  reactiveCounterions: REACTIVE_COUNTERIONS,
  phosphates: PHOSPHATES,
  synonyms: SYNONYMS,
  dropSuffix: DROP_SUFFIX,
  plural: PLURAL_RULE,
  acidAnion: ACID_ANION_RULE,
  multipliers: MULTIPLIER,
  caveats: Object.entries(CAVEATS).map(([id, why]) => ({ id, why })),
  protonationSpread: PROTONATION_SPREAD,
  standsUp: STANDS_UP,
  chelateCheck: bi('會螯合的陽離子（鈣、鎂、鋅）碰到有機本體就拒絕解析：螯合物不是「解離成兩個離子」，而是另一個物種。名字裡有兩個陽離子（複鹽或螯合物）也一樣拒絕。配上氯離子、硫酸根這種單純無機陰離子的就沒有這個問題。',
    'A chelating cation (calcium, magnesium, zinc) alongside an organic body is refused: a chelate is not "dissociation into two ions" but a different species altogether. A name containing two cations (a double salt or a chelate) is likewise refused. Paired with a simple inorganic anion such as chloride or sulfate the problem does not arise.'),
  structuralCheck: bi('要結構佐證的字尾，判準是 PubChem 的 SMILES 有沒有分隔點：分成兩個以上的組成才是鹽，只有一個組成就是共價分子（乙酸乙酯、三磷酸腺苷），一律不拆。陽離子還要再對個數。',
    'For the suffixes that require structural confirmation, the test is whether PubChem\u2019s SMILES contains a dot: two or more components means a salt, a single component means a covalent molecule (ethyl acetate, adenosine triphosphate) and the name is never split. Cation counts are checked as well.'),
});
export const SALT_LIMITS = freeze({ maxAliasSteps: MAX_ALIAS_STEPS, descriptorCount: DESCRIPTOR_KEYS.length, maxDistance: KOH_LIMITS.maxDistance });
export const SALT_KINDS = freeze({
  unsubstituted: ['measured', 'readAcross'],
  substituted: ['measuredOnSubstitute', 'readAcrossOnSubstitute', 'bracketOnSubstitute'],
  why: bi('kind 以 OnSubstitute 結尾就代表算的不是你問的那個化合物。呼叫端只要看字尾就知道有沒有換過，不必去剖析說明文字。',
    'A kind ending in OnSubstitute means that what was computed is not the compound asked about. A caller can tell from the suffix alone whether a substitution occurred, without parsing the prose.'),
});

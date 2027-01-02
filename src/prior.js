// 類別先驗：使用者填不出某個藥自己的安定性數據時，退到「它屬於哪一類」的文獻範圍給一個數字，而不是把溫度那一軸留空。
// 純計算：不 import、不碰畫面，資料由呼叫端傳進來（data/prior.json）。
//
// 三條規矩，違反哪一條就不要出貨：
//   1. 退到先驗不等於編造。每一個數字都要在 members 裡掛一手出處；查不到就回 null，並且說得出是哪一格查不到。
//   2. 算得出來的欄位不准用手填。loadPriors 會從 members 把 eaKJ 的範圍、refRatePerMonth、logSd 全部重算一次，
//      跟資料檔裡存的對不起來就 throw——存的那一份只是給人看的，對帳以重算為準。
//   3. 分不出來就回「分不出來」。classify 寧可回 classId: null 並列出候選，也不要硬塞一類；
//      塞錯類比留空更糟，因為留空看得出來、塞錯看不出來。
//
// 為什麼 logSd 這麼重要：它是「同一類藥彼此差多少」（log10 尺度），後面算光譜座標 λ = 1 − 後驗變異／先驗變異 要用它當分母。
// 分母訂得太小，任何一點點自己的數據都會被算成「幾乎全是量出來的」，顏色就騙人。所以它只能從實際蒐集到的速率算，
// 不到 3 個就回 null——那代表「這一類散多開我們根本不知道」，不是 0。

const SCHEMA = 'prior/1';
const GRADES = ['文', '理', '空'];
const GAPS = ['unmeasured', 'notFound']; // 查不到的數字是哪一種空：unmeasured＝公開資料確定沒有人量過（要附出處）；notFound＝沒查到，沒把握一律用這個
const MIN_N_SPREAD = 3;      // 算離散程度至少要幾個樣本。2 個也算得出標準差，但那個數字沒有意義
const MIN_N_RANGE = 3;       // 「文獻寫的」這一級至少要幾個化合物才給
const R_GAS = 8.314;         // J/(mol·K)
const DAYS_PER_MONTH = 30.4375;
const EA_TOL = 0.02;         // 重算跟存檔的容差（kJ/mol）。存檔是四捨五入到小數兩位的，不能要求完全相等
const LOG_TOL = 0.0015;      // logSd 存到小數三位
const REL_TOL = 1e-9;        // kPerMonth 存的是完整精度，要求相對誤差夠小

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`prior：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = x => isText(x?.zh) && isText(x?.en);
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const sig = (x, n = 3) => String(Number(x.toPrecision(n)));

const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
const sampleSd = xs => { const m = mean(xs); return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)); };
const median = xs => { const s = [...xs].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

const loaded = new WeakSet();
let current = null; // 最後一次 loadPriors 的結果。classify/priorFor 照介面約定只收一個參數，就從這裡拿
const libOf = x => {
  if (loaded.has(x)) return x;
  need(current !== null, '還沒有 loadPriors()：先把 data/prior.json 載進來');
  return current;
};

// ── 載入與對帳 ──

/**
 * 載入 data/prior.json。除了檢查欄位，還會從 members 重算 eaKJ 的範圍、refRatePerMonth 與 logSd，
 * 跟資料檔裡存的對不起來就 throw（訊息說得出是哪一類、哪一格、差多少）。
 */
export function loadPriors(json) {
  need(isObj(json), '資料不是物件');
  need(json.schema === SCHEMA, `schema 要是 ${SCHEMA}，收到 ${json.schema}`);
  need(isBi(json.what) && isText(json.generatedBy), '缺 what 或 generatedBy');
  need(isObj(json.sources) && Object.keys(json.sources).length > 0, 'sources 是空的');
  for (const [k, s] of Object.entries(json.sources)) need(isText(s?.text), `出處「${k}」沒有寫文字（期刊、年、卷、頁或 DOI）`);
  for (const g of GRADES) need(isBi(json.grades?.[g]), `grades 缺「${g}」`);
  need(Array.isArray(json.classes) && json.classes.length > 0, 'classes 是空的');

  const lib = structuredClone(json);
  const seen = new Set();
  for (const c of lib.classes) {
    const at = `類別「${c.id}」`;
    need(isText(c.id) && !seen.has(c.id), `類別代號空白或重複：${c.id}`); seen.add(c.id);
    need(isBi(c.name) && isBi(c.mechanism), `${at}缺名稱或機轉`);
    need(typeof c.firstOrder === 'boolean', `${at}的 firstOrder 要是 true 或 false，收到 ${c.firstOrder}`);
    // 不是一級反應就一定要說清楚「照一級外推會往哪邊錯」。沒有這一句，畫面只會看到一個數字，
    // 看不到那個數字是偏高還是偏低——蛋白質聚集那一類正是因為少了這一句才算出 900 天剩 89% 這種不可能的數字
    need(!c.firstOrder ? isBi(c.firstOrderNote) : true, `${at}的 firstOrder 是 false，就一定要有 firstOrderNote 寫明照一級外推會高估還是低估`);
    need(GRADES.includes(c.grade), `${at}的等級要是 ${GRADES.join('／')}，收到 ${c.grade}`);
    need(Array.isArray(c.members) && c.members.length > 0, `${at}沒有任何成員`);
    need(Array.isArray(c.gaps), `${at}缺 gaps（查不到什麼要照實寫，沒有就放空陣列）`);
    c.gaps.forEach((g, i) => need(isBi(g), `${at}的第 ${i + 1} 條 gaps 缺中文或英文`));

    c.members.forEach((m, i) => {
      const where = `${at}第 ${i + 1} 個成員（${m.compound?.zh ?? '?'}）`;
      need(isBi(m.compound), `${where}缺名稱`);
      need(isNum(m.eaKJ) && m.eaKJ > 0, `${where}的活化能要是大於 0 的數字，收到 ${m.eaKJ}`);
      need(isText(m.eaReported), `${where}沒有寫原文是怎麼報的（例如「9.78 kcal/mol」）`);
      need(isBi(m.conditions), `${where}沒有寫量測條件`);
      // 這一條是本檔的底線：沒有出處的數字一律不收。「大概是這樣」不可以混進文獻值裡
      need(isText(m.source) && isObj(lib.sources[m.source]), `${where}的出處「${m.source}」不在 sources 裡——沒有一手出處的數字不收`);
      need(isBi(m.where), `${where}沒有寫數字在原文的哪裡（摘要還是全文、哪一張表）`);
      need(Array.isArray(m.flags), `${where}的 flags 要是陣列`);
      if (m.rate !== null) {
        need(isObj(m.rate), `${where}的 rate 要是物件或 null`);
        need(isNum(m.rate.tempC), `${where}的 rate 沒有溫度`);
        need(isNum(m.rate.kPerMonth) && m.rate.kPerMonth > 0, `${where}的 rate.kPerMonth 要是大於 0 的數字`);
        need(['published', 'arrhenius'].includes(m.rate.basis), `${where}的 rate.basis 要是 published 或 arrhenius`);
        need(typeof m.rate.usable === 'boolean' && isBi(m.rate.reported), `${where}的 rate 缺 usable 或 reported`);
        // 不採用的速率一定要說為什麼。默默丟掉一筆數字，等於偷偷把先驗調好看
        need(m.rate.usable || isText(m.rate.reported.zh), `${where}的 rate 標成不採用，就要在 reported 寫明為什麼`);
      }
    });

    recheck(c, at);
    const r = c.refRatePerMonth; // 參考溫度的速率查不到（null）時要說是哪一種空，寫法同 budget.js、iss.js；為什麼寫在 note
    if (r.value !== null) need(!('gapKind' in r), `${at}的 refRatePerMonth 有數字，不該有 gapKind`);
    else {
      need(GAPS.includes(r.gapKind), `${at}的 refRatePerMonth 是 null，gapKind 只能是 ${GAPS.join(' 或 ')}：${r.gapKind}`);
      need(r.gapKind !== 'unmeasured' || (Array.isArray(r.sourceIds) && r.sourceIds.length > 0 && r.sourceIds.every(i => isObj(lib.sources[i]))), `${at}的 refRatePerMonth 標 unmeasured（確認沒人量過）要附證據：sourceIds 要對得到 sources`);
    }
  }
  loaded.add(freeze(lib));
  current = lib;
  return lib;
}

/** 從 members 重算一次，跟存檔對帳。對不起來就 throw——存檔裡的彙總值只是給人看的，不是真相 */
function recheck(c, at) {
  const eas = c.members.map(m => m.eaKJ);
  const n = eas.length;
  const sd = n >= MIN_N_SPREAD ? sampleSd(eas) : null;
  const e = c.eaKJ;
  need(isObj(e), `${at}缺 eaKJ`);
  need(e.n === n, `${at}的 eaKJ.n 寫 ${e.n}，實際有 ${n} 個成員`);
  need(near(e.low, Math.min(...eas), EA_TOL), `${at}的 eaKJ.low 寫 ${e.low}，重算是 ${sig(Math.min(...eas), 4)}`);
  need(near(e.high, Math.max(...eas), EA_TOL), `${at}的 eaKJ.high 寫 ${e.high}，重算是 ${sig(Math.max(...eas), 4)}`);
  need(near(e.mid, median(eas), EA_TOL), `${at}的 eaKJ.mid 寫 ${e.mid}，重算是 ${sig(median(eas), 4)}`);
  need(sd === null ? e.sdKJ === null : isNum(e.sdKJ) && near(e.sdKJ, sd, EA_TOL),
    `${at}的 eaKJ.sdKJ 寫 ${e.sdKJ}，重算是 ${sd === null ? 'null（樣本不到 ' + MIN_N_SPREAD + ' 個）' : sig(sd, 4)}`);

  const ks = c.members.filter(m => m.rate?.usable).map(m => m.rate.kPerMonth);
  const temps = new Set(c.members.filter(m => m.rate?.usable).map(m => m.rate.tempC));
  const r = c.refRatePerMonth;
  need(isObj(r), `${at}缺 refRatePerMonth`);
  need(r.n === ks.length, `${at}的 refRatePerMonth.n 寫 ${r.n}，實際有 ${ks.length} 個可用速率`);
  need(isBi(r.note), `${at}的 refRatePerMonth 沒有寫這個數字是怎麼來的`);
  if (ks.length === 0) {
    need(r.value === null && r.kPerMonth === null, `${at}沒有任何可用速率，refRatePerMonth 就要是 null，不要填數字`);
  } else {
    // 每一個可用速率都必須已經換算到這一類的參考溫度，否則平均起來是在把不同溫度的數字混在一起
    need(temps.size === 1 && temps.has(r.tempC), `${at}的可用速率不是都在參考溫度 ${r.tempC} °C（看到 ${[...temps].join('、')} °C）`);
    const gm = 10 ** mean(ks.map(Math.log10));
    need(isNum(r.kPerMonth) && Math.abs(r.kPerMonth / gm - 1) < REL_TOL, `${at}的 refRatePerMonth.kPerMonth 寫 ${r.kPerMonth}，重算是 ${gm}`);
    const pct = 100 * (1 - Math.exp(-gm));
    need(isNum(r.value) && near(r.value, pct, 1e-3), `${at}的 refRatePerMonth.value 寫 ${r.value}，重算是 ${sig(pct, 6)}`);
  }

  const logSd = ks.length >= MIN_N_SPREAD ? sampleSd(ks.map(Math.log10)) : null;
  need(c.logSdN === ks.length, `${at}的 logSdN 寫 ${c.logSdN}，實際有 ${ks.length} 個可用速率`);
  need(isBi(c.logSdNote), `${at}缺 logSdNote`);
  need(logSd === null
    ? c.logSd === null
    : isNum(c.logSd) && near(c.logSd, logSd, LOG_TOL),
  `${at}的 logSd 寫 ${c.logSd}，重算是 ${logSd === null ? `null（只有 ${ks.length} 個可用速率，不到 ${MIN_N_SPREAD} 個）` : sig(logSd, 4)}`);

  const grade = n === 0 ? '空' : (n >= MIN_N_RANGE && ks.length >= MIN_N_SPREAD ? '文' : '理');
  need(c.grade === grade, `${at}的等級寫「${c.grade}」，照樣本數重算應該是「${grade}」（化合物 ${n} 個、可用速率 ${ks.length} 個）`);
}

// ── 分類 ──
// 只看看得到的特徵：名稱的字面、使用者填的劑型與官能基、分子量。
// 名稱比對中英文都比，寫得寬（寧可多命中也不要漏），但一律用「看起來是」的措辭，而且分不出來就回 null。

const re = (...parts) => new RegExp(parts.join('|'), 'i');
const PAT = {
  vaccine: re('vaccin', 'toxoid', 'bcg', 'attenuated', '疫苗', '類毒素', '活性減毒'),
  carrier: re('liposom', 'lipid nanoparticle', '\\blnp\\b', 'nanoparticle', 'nanocarrier', 'micelle', '脂質體', '微脂體', '奈米粒', '奈米載體', '微胞'),
  disperse: re('suspension', 'emulsion', 'emulsified', '懸液', '懸浮', '乳劑', '乳化', '脂肪乳'),
  protein: re('insulin', 'somatropin', 'growth hormone', 'mab\\b', 'cept\\b', 'glucagon', 'octreotide', 'teriparatide', 'oxytocin', 'vasopressin', 'albumin', 'factor viii', 'enzyme', 'peptide', 'protein',
    '胰島素', '生長激素', '抗體', '升糖素', '胜肽', '蛋白'),
  betalactam: re('penicillin', 'cillin\\b', '\\bcef', '\\bceph', 'penem\\b', 'aztreonam', 'beta-lactam', 'β-lactam', '青黴素', '盤尼西林', '頭孢', '培南', '內醯胺'),
  nucleoside: re('citabine\\b', 'cytarabine', 'vudine\\b', 'ciclovir\\b', 'cyclovir\\b', 'arabinoside', 'nucleoside', 'nucleotide', 'ribavirin', 'mrna\\b', '核苷', '核酸'),
  // 寡核苷酸：用世界衛生組織國際非專利藥名的字尾（反義寡核苷酸是 -rsen，小干擾 RNA 是 -siran），不是憑藥名猜機轉。
  // 注意 nucleoside 那一條本來就會命中 oligonucleotide 裡的 nucleotide、也會命中「寡核苷酸」裡的「核苷」，
  // 所以下面那條規則的 rank 必須比名稱規則小，否則同級打架會變成「分不出來」
  oligo: re('rsen\\b', 'siran\\b', 'antisense', 'oligonucleotide', 'oligodeoxynucleotide', '反義', '寡核苷酸', '小干擾'),
  oxidizable: re('epinephrine', 'adrenaline', 'noradrenaline', 'norepinephrine', 'dopamine', 'dobutamine', 'isoprenaline', 'isoproterenol', 'morphine', 'ascorb', 'catechol', 'phenol', 'captopril', 'lipoic', 'cannabidiol',
    '腎上腺素', '多巴胺', '嗎啡', '抗壞血酸', '維生素 ?c', '兒茶酚', '酚'),
  ester: re('aspirin', 'acetylsalicyl', 'procaine\\b', 'tetracaine', 'benzocaine', 'chloroprocaine', 'cocaine', 'atropine', 'pilocarpine', 'esmolol', 'remifentanil', 'succinate\\b', 'acetate\\b', 'ester',
    '阿斯匹靈', '乙醯水楊酸', '普魯卡因', '酯'),
  amide: re('lidocaine', 'lignocaine', 'bupivacaine', 'ropivacaine', 'mepivacaine', 'prilocaine', 'articaine', 'acetaminophen', 'paracetamol', 'chloramphenicol', 'florfenicol', 'metoclopramide', 'amide', 'carbamate',
    '利多卡因', '布比卡因', '乙醯胺酚', '普拿疼', '氯黴素', '醯胺'),
};
const GROUP_TO_CLASS = { ester: 'sm-ester', amide: 'sm-amide', peptide: 'sm-amide', oxidizable: 'sm-oxidizable', phenol: 'sm-oxidizable', catechol: 'sm-oxidizable', thiol: 'sm-oxidizable', betalactam: 'sm-betalactam', 'beta-lactam': 'sm-betalactam', nucleoside: 'sm-nucleoside' };
// groups.js 從 SMILES 認出來的官能基 → 類別。比 GROUP_TO_CLASS（使用者自己填的那一欄）多四個，
// 因為結構比對認得出來、但使用者不會自己打的幾種。每一個為什麼這樣對，見 docs/結構歸類.md：
//   enediol   抗壞血酸那一型，烯二醇就是被氧化的那一格      disulfide 硫辛酸那一型，雙硫鍵是氧化還原中心
//   lactone   內酯水解就是酯水解                            carbamate 胺甲酸酯屬醯胺那一族（既有的名稱規則 PAT.amide 本來就收 carbamate）
const STRUCTURE_TO_CLASS = { ...GROUP_TO_CLASS, enediol: 'sm-oxidizable', disulfide: 'sm-oxidizable', lactone: 'sm-ester', carbamate: 'sm-amide' };
// 給 why 用的短名。這裡刻意不 import groups.js：分類這條路要站得住腳，不該為了一句說明把 SMILES 解析器也拖進來
const GROUP_WORD = {
  betalactam: bi('β-內醯胺（四員環上的醯胺）', 'a beta-lactam (an amide in a four-membered ring)'), 'beta-lactam': bi('β-內醯胺', 'a beta-lactam'),
  nucleoside: bi('核苷的糖苷鍵', 'a nucleoside glycosidic bond'), catechol: bi('兒茶酚', 'a catechol'), enediol: bi('烯二醇', 'an ene-diol'),
  thiol: bi('巰基', 'a thiol'), disulfide: bi('雙硫鍵', 'a disulfide'), ester: bi('酯鍵', 'an ester bond'), lactone: bi('內酯', 'a lactone'),
  amide: bi('醯胺鍵', 'an amide bond'), carbamate: bi('胺甲酸酯', 'a carbamate'), peptide: bi('胜肽鍵', 'a peptide bond'),
  phenol: bi('酚羥基', 'a phenolic hydroxyl'), oxidizable: bi('容易氧化的結構', 'a readily oxidised group'),
};
const groupWord = (g, lang) => GROUP_WORD[g]?.[lang] ?? g;

/** 把各種形狀的 product 整理成分類看得懂的特徵。認得 data/insulin.json 那種、cands.js 的 spec，以及隨手寫的 { name, modality, dosageForm } */
function features(product) {
  need(isObj(product), 'classify 要給一個物件（可以是 data/insulin.json 那種 product、cands.js 的 spec，或是 { name, modality, dosageForm }）');
  const bits = [product.id, product.name?.zh, product.name?.en, typeof product.name === 'string' ? product.name : null,
    product.spec?.name, product.title, product.drugName, product.compound?.zh, product.compound?.en]
    .filter(isText).join(' | ');
  const mw = [product.mw, product.molecularWeight, product.molecularWeightDa].find(isNum) ?? null;
  const groups = (Array.isArray(product.functionalGroups) ? product.functionalGroups : [])
    .filter(isText).map(s => s.trim().toLowerCase());
  // groups.js 從 SMILES 認出來的官能基（[primary, ...also]）。沒有 SMILES 就是空陣列，走的路跟以前一模一樣
  const structureGroups = (Array.isArray(product.structureGroups) ? product.structureGroups : [])
    .filter(isText).map(s => s.trim().toLowerCase());
  const form = [product.dosageForm, product.form, product.container, product.spec?.container].filter(isText).join(' ').toLowerCase();
  const modality = isText(product.modality) ? product.modality.trim().toLowerCase() : null;
  // data/insulin.json 用 model.protein 記「有效成分是哪個蛋白」；cands.js 傳進來的 product 也有
  const proteinField = isText(product.model?.protein) ? product.model.protein : (isText(product.protein) ? product.protein : null);
  return freeze({
    text: bits, lower: bits.toLowerCase(), mw, groups, structureGroups, form, modality, proteinField,
    declaredClass: isText(product.priorClass) ? product.priorClass : (isText(product.classId) ? product.classId : null),
    aggregationProne: typeof product.aggregationProne === 'boolean' ? product.aggregationProne : null,
    hasOwnStability: isObj(product.stability) || isObj(product.spec?.stability) || isNum(product.model?.kRefPerMonth?.value),
    raw: product,
  });
}

/** 分類規則表。rank 小的比較決定性；同一個 rank 命中兩個不同類別就是分不出來 */
export const PRIOR_RULES = freeze([
  { id: 'declared', rank: 0, classId: f => f.declaredClass, test: f => isText(f.declaredClass),
    why: f => bi(`配方自己指定了類別「${f.declaredClass}」，就照它指定的，不再自己猜。`, `The formulation names the class "${f.declaredClass}" itself, so that is used and nothing is guessed.`) },
  { id: 'modality-vaccine', rank: 1, classId: () => 'bio-vaccine', test: f => ['vaccine', 'livevaccine', 'livebiologic'].includes(f.modality) || PAT.vaccine.test(f.text),
    why: () => bi('名稱或劑型看起來是疫苗或活性生物製劑：壞掉的定義是效價掉下來，不是含量掉下來。', 'The name or dosage form looks like a vaccine or live biologic: it fails when its potency falls, not when its content does.') },
  { id: 'form-carrier', rank: 1, classId: () => 'nano-carrier', test: f => ['liposome', 'lnp', 'nanoparticle'].includes(f.modality) || PAT.carrier.test(f.text) || PAT.carrier.test(f.form),
    why: () => bi('看起來是脂質體或奈米載體：載體本身（磷脂水解、粒徑長大、漏藥）會比藥先壞。', 'This looks like a liposome or nanocarrier: the carrier itself fails first - phospholipid hydrolysis, particle growth, leakage - before the drug does.') },
  { id: 'form-disperse', rank: 1, classId: () => 'phys-disperse', test: f => ['suspension', 'emulsion'].includes(f.modality) || PAT.disperse.test(f.form) || PAT.disperse.test(f.text),
    why: () => bi('看起來是懸液或乳劑：物理不穩定（乳析、聚結、結塊）常常比化學降解先到。', 'This looks like a suspension or emulsion: physical instability - creaming, coalescence, caking - usually arrives before chemical degradation.') },
  { id: 'protein-aggregation', rank: 2, classId: f => (f.aggregationProne === false ? 'bio-peptide' : 'bio-aggregation'),
    test: f => ['protein', 'peptide', 'biologic'].includes(f.modality) || isText(f.proteinField) || (isNum(f.mw) && f.mw >= 1000) || PAT.protein.test(f.text),
    also: f => (f.aggregationProne === false ? [] : ['bio-peptide']),
    why: f => bi(
      `看起來是胜肽或蛋白質（${isText(f.proteinField) ? `資料裡的有效成分是「${f.proteinField}」` : isNum(f.mw) && f.mw >= 1000 ? `分子量 ${sig(f.mw, 4)}，在 1000 以上` : '名稱比對到'}）。`
      + (f.aggregationProne === false
        ? '配方明講不會聚集，所以只歸到化學降解那一類。'
        : '水溶液裡的蛋白質，長期儲存先到的那一關通常是聚集與纖維化，不是共價鍵上的化學降解——所以主要類別給聚集那一類，化學那一類列在 alsoApplies，數字要從那裡拿。'),
      `This looks like a peptide or protein (${isText(f.proteinField) ? `the data names the active ingredient as "${f.proteinField}"` : isNum(f.mw) && f.mw >= 1000 ? `molecular weight ${sig(f.mw, 4)}, above 1000` : 'matched by name'}).`
      + (f.aggregationProne === false
        ? ' The formulation states it does not aggregate, so only the chemical degradation class applies.'
        : ' For a protein in aqueous solution the limit reached first over long storage is usually aggregation and fibrillation rather than covalent chemical degradation, so the primary class is the aggregation one and the chemical class is listed under alsoApplies, which is where a number has to come from.')) },
  { id: 'group', rank: 3, classId: f => GROUP_TO_CLASS[f.groups.find(g => GROUP_TO_CLASS[g])], test: f => f.groups.some(g => GROUP_TO_CLASS[g]),
    why: f => bi(`配方自己填了官能基「${f.groups.filter(g => GROUP_TO_CLASS[g]).join('、')}」。`, `The formulation states the functional group(s) "${f.groups.filter(g => GROUP_TO_CLASS[g]).join(', ')}".`) },
  // 從 SMILES 認出來的官能基。跟 group 同樣是 rank 3：兩邊指到不同類別時，classify 本來就會回「分不出來」並列候選，不替使用者挑。
  // 名稱規則（rank 4–6）原樣留著當備援：沒有 SMILES、讀不懂、或分子量 1000 以上時，走的還是名稱那條路
  { id: 'structure', rank: 3, classId: f => STRUCTURE_TO_CLASS[f.structureGroups.find(g => STRUCTURE_TO_CLASS[g])],
    test: f => f.structureGroups.some(g => STRUCTURE_TO_CLASS[g]),
    why: f => { const hit = f.structureGroups.filter(g => STRUCTURE_TO_CLASS[g]); return bi(
      `結構裡有${hit.map(g => groupWord(g, 'zh')).join('、')}（從 SMILES 比對出來的，指得出是哪幾個原子），不是只有名稱看起來像。`,
      `The structure contains ${hit.map(g => groupWord(g, 'en')).join(', ')}, matched against the SMILES so the atoms can be pointed at, rather than inferred from the name alone.`); } },
  // 寡核苷酸放 rank 3（比名稱規則決定性、比劑型與蛋白質那兩條不決定性）：
  // 比 name-nucleoside 的 rank 4 小，才不會被「小分子核苷」那一條接走；又不去碰 rank 0–2，
  // 所以既有的藥（胰島素、疫苗、脂質體、懸液、各種小分子）分到哪一類一個都沒變。
  // 脫醯胺那一類刻意沒有名稱規則：藥名看不出身上有沒有 Asn-Gly，只能由 priorClass 指定。
  { id: 'name-oligo', rank: 3, classId: () => 'na-oligo', test: f => PAT.oligo.test(f.text),
    why: () => bi('名稱看起來是寡核苷酸（反義寡核苷酸的 -rsen、小干擾 RNA 的 -siran 這類字尾）：壞的是序列上某一個位置——去嘌呤、骨架水解、硫代磷酸酯脫硫，不是整條分子一起掉。', 'The name looks like an oligonucleotide (stems such as -rsen for an antisense oligonucleotide or -siran for a small interfering RNA): what fails is one position along the sequence - depurination, backbone hydrolysis, phosphorothioate desulfurisation - rather than the whole molecule at once.') },
  { id: 'name-betalactam', rank: 4, classId: () => 'sm-betalactam', test: f => PAT.betalactam.test(f.text),
    why: () => bi('名稱看起來是 β-內醯胺（青黴素／頭孢／培南）：四員環一開藥效就沒了。', 'The name looks like a beta-lactam (a penicillin, cephalosporin or carbapenem): once the four-membered ring opens the activity is gone.') },
  { id: 'name-nucleoside', rank: 4, classId: () => 'sm-nucleoside', test: f => PAT.nucleoside.test(f.text),
    why: () => bi('名稱看起來是核苷類：糖苷鍵被酸催化斷掉、環外胺基脫氨。', 'The name looks like a nucleoside: acid-catalysed cleavage of the glycosidic bond and deamination of the exocyclic amino group.') },
  { id: 'name-oxidizable', rank: 5, classId: () => 'sm-oxidizable', test: f => PAT.oxidizable.test(f.text),
    why: () => bi('名稱看起來有酚、兒茶酚、烯二醇或巰基這類容易氧化的結構：速率由溶氧與微量金屬決定，降溫幫不了多少。', 'The name suggests a phenol, catechol, enediol or thiol, which oxidise readily: the rate is set by dissolved oxygen and trace metals, and cooling helps little.') },
  { id: 'name-ester', rank: 6, classId: () => 'sm-ester', test: f => PAT.ester.test(f.text),
    why: () => bi('名稱看起來有酯鍵。', 'The name suggests an ester bond.') },
  { id: 'name-amide', rank: 6, classId: () => 'sm-amide', test: f => PAT.amide.test(f.text),
    why: () => bi('名稱看起來有醯胺鍵。', 'The name suggests an amide bond.') },
]);

/**
 * 這個產品屬於哪一類，附判斷理由。
 * 回 { classId, name, why, matched, alsoApplies, confident }；分不出來時 classId 是 null，candidates 列出打平的候選。
 * 可以用 classify(product) 或 classify(lib, product)——照介面約定，一個參數的版本用最後一次 loadPriors 的資料。
 */
export function classify(a, b) {
  const lib = libOf(a);
  const product = loaded.has(a) ? b : a;
  const f = features(product);
  const hits = PRIOR_RULES
    .filter(r => { try { return r.test(f); } catch { return false; } })
    .map(r => ({ id: r.id, rank: r.rank, classId: r.classId(f), also: r.also?.(f) ?? [], why: r.why(f) }))
    .filter(h => isText(h.classId));

  const known = new Set(lib.classes.map(c => c.id));
  const bad = hits.find(h => !known.has(h.classId));
  need(!bad, `規則「${bad?.id}」指到不存在的類別「${bad?.classId}」`);

  if (!hits.length) {
    return freeze({
      classId: null, name: null, matched: [], alsoApplies: [], confident: false, candidates: [],
      why: bi(`分不出來：${f.text ? `從「${f.text}」` : '這個配方'}看不出官能基、劑型或分子大小，沒有任何一條規則命中。要退到類別先驗，請填劑型（suspension／emulsion／liposome）、官能基（functionalGroups: ['ester'] 之類），或直接指定 priorClass。`,
        `Cannot tell: ${f.text ? `nothing in "${f.text}"` : 'nothing in this formulation'} indicates a functional group, a dosage form or a molecular size, and no rule matched. To fall back on a class prior, state the dosage form (suspension, emulsion, liposome), the functional group (functionalGroups: ['ester'] and so on), or name priorClass directly.`),
    });
  }

  const best = Math.min(...hits.map(h => h.rank));
  const top = hits.filter(h => h.rank === best);
  const distinct = [...new Set(top.map(h => h.classId))];
  if (distinct.length > 1) {
    // 同樣決定性的兩條規則指到不同類別：寧可回「分不出來」，也不要挑一個看起來順眼的
    return freeze({
      classId: null, name: null, matched: top.map(h => h.id), alsoApplies: [], confident: false, candidates: distinct,
      why: bi(`分不出來：同樣決定性的規則同時指到 ${distinct.join(' 與 ')}（命中 ${top.map(h => h.id).join('、')}）。這種時候硬挑一類會錯得看不出來，所以不挑；請用 priorClass 指定，或把官能基填清楚。`,
        `Cannot tell: rules of equal weight point to ${distinct.join(' and ')} at once (matched ${top.map(h => h.id).join(', ')}). Picking one here would be an error that does not show, so none is picked; name priorClass or state the functional group.`),
    });
  }

  const classId = distinct[0];
  const cls = lib.classes.find(c => c.id === classId);
  const also = [...new Set(top.flatMap(h => h.also))].filter(x => x !== classId && known.has(x));
  const lower = hits.filter(h => h.rank > best && h.classId !== classId).map(h => h.classId);
  const whyList = top.map(h => h.why);
  if (lower.length) whyList.push(bi(`另外也命中了比較不決定性的 ${[...new Set(lower)].join('、')}，被這一條蓋過去。`, `Less decisive rules also matched ${[...new Set(lower)].join(', ')} and were overridden by this one.`));
  return freeze({
    classId, name: cls.name, matched: top.map(h => h.id), alsoApplies: also, candidates: [classId, ...also],
    confident: best <= 2,
    why: bi(whyList.map(w => w.zh).join(''), whyList.map(w => w.en).join(' ')),
  });
}

// ── 取先驗 ──

/**
 * 某一類的先驗：{ eaKJ, refRate, logSd, grade, why, sources }（另外附 firstOrder、mechanism、members、gaps）。
 * 可以用 priorFor(classId) 或 priorFor(lib, classId)。查不到這一類就 throw；類別裡查不到的數字一律是 null。
 */
export function priorFor(a, b) {
  const lib = libOf(a);
  const classId = loaded.has(a) ? b : a;
  need(isText(classId), 'priorFor 要給一個類別代號');
  const c = lib.classes.find(x => x.id === classId);
  need(c, `沒有「${classId}」這一類。現有的是：${lib.classes.map(x => x.id).join('、')}`);

  const srcKeys = [...new Set(c.members.map(m => m.source))];
  const why = [bi(`${c.name.zh}：活化能 ${c.eaKJ.low}–${c.eaKJ.high} kJ/mol（中位 ${c.eaKJ.mid}，${c.eaKJ.n} 個化合物`
    + `${c.eaKJ.sdKJ === null ? `，不到 ${MIN_N_SPREAD} 個所以算不出標準差` : `，標準差 ${c.eaKJ.sdKJ}`}）。`,
  `${c.name.en}: activation energy ${c.eaKJ.low}-${c.eaKJ.high} kJ/mol (median ${c.eaKJ.mid}, ${c.eaKJ.n} compound(s)`
    + `${c.eaKJ.sdKJ === null ? `, fewer than ${MIN_N_SPREAD} so no standard deviation can be computed` : `, standard deviation ${c.eaKJ.sdKJ}`}).`)];
  why.push(c.refRatePerMonth.value === null
    ? bi(`參考溫度下的速率查不到：${c.refRatePerMonth.note.zh}`, `No rate at the reference temperature was found: ${c.refRatePerMonth.note.en}`)
    : bi(`${c.refRatePerMonth.tempC} °C 每月掉 ${sig(c.refRatePerMonth.value)}%（${c.refRatePerMonth.n} 個化合物的幾何平均）。`,
      `A loss of ${sig(c.refRatePerMonth.value)}% per month at ${c.refRatePerMonth.tempC} °C (the geometric mean of ${c.refRatePerMonth.n} compound(s)).`));
  why.push(c.logSd === null
    ? bi(`類別內的離散程度算不出來：${c.logSdNote.zh}這代表「同類藥彼此差多少」我們不知道，不是 0；算光譜座標時不可以拿 0 當分母。`,
      `The spread within the class cannot be computed: ${c.logSdNote.en} This means the compound-to-compound spread is unknown, not zero; it must not be used as a denominator of zero when computing the spectrum coordinate.`)
    : bi(`類別內的離散程度 logSd＝${c.logSd}（${c.logSdBasis}，${c.logSdN} 個化合物），也就是同類藥彼此大約差 ${sig(10 ** c.logSd, 2)} 倍。`,
      `The spread within the class is logSd = ${c.logSd} (${c.logSdBasis}, ${c.logSdN} compounds), i.e. compounds of the same class differ by roughly a factor of ${sig(10 ** c.logSd, 2)}.`));
  if (!c.firstOrder) why.push(c.firstOrderNote);

  return freeze({
    classId: c.id, name: c.name, grade: c.grade,
    eaKJ: c.eaKJ,
    refRate: c.refRatePerMonth,
    logSd: c.logSd, logSdN: c.logSdN, logSdBasis: c.logSdBasis, logSdNote: c.logSdNote,
    firstOrder: c.firstOrder, firstOrderNote: c.firstOrderNote ?? null,
    mechanism: c.mechanism,
    members: c.members,
    gaps: c.gaps,
    why: bi(why.map(w => w.zh).join(''), why.map(w => w.en).join(' ')),
    sources: freeze(srcKeys.map(k => ({ key: k, ...lib.sources[k] }))),
  });
}

/**
 * 照這個先驗推「放 days 天之後還剩幾 %」。
 * 不是一級反應（蛋白質聚集、疫苗、懸液乳劑）就回 value: null——那不是算不出來，是不該用這個算式算，
 * 硬算會高估剩餘含量（理由在 firstOrderNote）。沒有參考速率也回 null。
 * tempC 不等於參考溫度時，照這一類活化能的中位數用阿瑞尼士換算，並且在 why 裡講明那是外推。
 */
export function projectRemaining(prior, { days, tempC } = {}) {
  need(isObj(prior) && isText(prior.classId) && isObj(prior.eaKJ), 'projectRemaining 的第一個參數要是 priorFor() 的回傳值');
  need(isNum(days) && days >= 0, `days 要是 0 或正數，收到 ${days}`);
  const at = isNum(tempC) ? tempC : prior.refRate.tempC;
  const none = (zh, en) => freeze({ value: null, kPerMonth: null, tempC: at, days, grade: '空', why: bi(zh, en) });
  if (!prior.firstOrder) {
    return none(`${prior.name.zh}不是一級反應，不給一級外推的數字。${prior.firstOrderNote?.zh ?? ''}`,
      `${prior.name.en} is not a first-order process, so no first-order extrapolation is given. ${prior.firstOrderNote?.en ?? ''}`);
  }
  if (prior.refRate.value === null) {
    return none(`${prior.name.zh}沒有參考溫度下的速率，推不出剩餘含量。${prior.refRate.note.zh}`,
      `${prior.name.en} has no rate at the reference temperature, so no remaining content can be projected. ${prior.refRate.note.en}`);
  }
  if (!isNum(at)) return none('這一類沒有參考溫度，又沒有指定溫度。', 'This class has no reference temperature and none was given.');
  const kRef = prior.refRate.kPerMonth;
  const k = at === prior.refRate.tempC
    ? kRef
    : kRef * Math.exp(-prior.eaKJ.mid * 1000 / R_GAS * (1 / (at + 273.15) - 1 / (prior.refRate.tempC + 273.15)));
  const months = days / DAYS_PER_MONTH;
  const value = 100 * Math.exp(-k * months);
  const why = [bi(`照 ${prior.name.zh}的類別先驗：${prior.refRate.tempC} °C 每月 k＝${sig(kRef)}`,
    `From the class prior for ${prior.name.en}: k = ${sig(kRef)} per month at ${prior.refRate.tempC} °C`)];
  if (at !== prior.refRate.tempC) why.push(bi(`，照類別活化能中位數 ${prior.eaKJ.mid} kJ/mol 外推到 ${at} °C 得 k＝${sig(k)}（是外推，不是量到的）`,
    `, extrapolated to ${at} °C with the class median activation energy of ${prior.eaKJ.mid} kJ/mol giving k = ${sig(k)} (an extrapolation, not a measurement)`));
  why.push(bi(`，放 ${days} 天（${sig(months, 4)} 個月）剩 ${sig(value, 4)}%。`, `; after ${days} days (${sig(months, 4)} months) ${sig(value, 4)}% remains.`));
  if (prior.logSd === null) why.push(bi(`這一類的離散程度算不出來（只有 ${prior.logSdN} 個可用速率），所以這個數字只能當量級看。`,
    `The spread of this class cannot be computed (only ${prior.logSdN} usable rate(s)), so this figure should be read as an order of magnitude only.`));
  else why.push(bi(`同類藥彼此差約 ${sig(10 ** prior.logSd, 2)} 倍，所以這個數字是類別的中間值，不是這一瓶的預測。`,
    `Compounds of the same class differ by roughly a factor of ${sig(10 ** prior.logSd, 2)}, so this is the middle of the class rather than a prediction for this particular vial.`));
  return freeze({ value, kPerMonth: k, tempC: at, days, grade: '理', why: bi(why.map(w => w.zh).join(''), why.map(w => w.en).join('')) });
}

export const LIMITS = freeze({ minNForSpread: MIN_N_SPREAD, minNForRange: MIN_N_RANGE, gasConstant: R_GAS, daysPerMonth: DAYS_PER_MONTH, grades: GRADES });

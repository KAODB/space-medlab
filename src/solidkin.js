// 固態反應動力學：一整組標準的 f(α) 形式（α 是轉化程度），補 src/solid.js 刻意留著的那個洞。
// 介面照 docs/非一級模型介面.md：匯出 KIND、SPEC、run(params, history, ctx)，回傳用 kinetics.js 的 result() 組。
// 純計算：只 import ./kinetics.js，不碰畫面、不連網、不讀檔；參數由呼叫端從 data/kin-solidkin.json 傳進來。
//
// 為什麼要有這一支：E1b 的地面回頭驗證量到了代價——只靠類別先驗時，36 組地面實測裡只有 4 組給得出數字，
// 那 4 組平均差 93 個百分點。原因是 data/prior.json 那十二個類別的參考速率**全部是水溶液的水解速率**，
// 而那批藥多半是錠劑與粉劑。固態降解不受「每公升幾莫耳」控制，受殘餘水分、結晶型與反應前緣的幾何控制，
// 所以它的速率定律長得不一樣：不是 dα/dt ＝ k(1−α)，而是 dα/dt ＝ k·f(α)，f(α) 有一整組標準形式。
// src/solid.js 做了輸入端（殘餘水分、玻璃轉移溫度、重構），但刻意不做先驗也不做降解模型；這一支補的就是那一塊。
//
// 六條規矩，違反哪一條就不要出貨：
//   1. **每一條 f(α) 與 g(α) 都回原文核對過，而且自己重算過 g′(α)＝1/f(α)**。理由不是謹慎，是印出來的表真的有錯：
//      同一組式子在三篇開放取用的論文裡印了三種 D3，兩篇的分母被排版吃掉（詳見 docs/模型-固態.md 的對帳表）。
//      所以本檔每一條都附「哪一篇、哪一張表」，而且 test/solidkin.test.mjs 用數值驗 g 跟 f 是不是同一對。
//   2. **室溫等溫外推要講出來**。這一整組模型絕大多數是在熱分析（等速升溫、幾百度）下建立與驗證的，
//      我們要用的是室溫等溫、幾百天。文獻明講不要這樣外推（Antibiotics 2026;15:540 的討論逐字寫在 NOTE_EXTRAPOLATION），
//      所以這一句**每一次都進 assumptions**，不管算得出來算不出來。
//   3. **分不出來就說分不出來**。不同的 f(α) 常常擬合得一樣好：尼氯沙胺一水合物的脫水有四個完全不同的模型 R² 都大於 0.99
//      （Cryst Growth Des 2023;23:5102-5111），是同步輻射繞射定的機制、不是靠擬合。所以 identify() 會回一整串並列的候選；
//      並列的那幾條在這一趟結束時差超過 spreadLimitPct 個百分點，run() 就回 grade:'空'，不硬選一條。
//   4. **不退到溶液的先驗**。這一支只吃 data/kin-solidkin.json（類別代號一律 solid- 開頭，沿用 src/solid.js 檔頭訂的規矩）
//      與使用者自己的固態試驗表。拿 prior.json 的水解速率來算固體，就是第一段那 93 個百分點。
//   5. 沒有數字的地方回 null，不用 0 頂替；算不出來回 grade:'空' 並在 missing 列出是哪一格，不 throw。
//   6. 不做別人的事：不算殘餘水分與玻璃轉移溫度（src/solid.js）、不算聚集（src/nucleation.js）、
//      不做等轉化率法（K2 那一支）、不訂規格上下限（終點那幾支）。
//
// 跟等轉化率法（K2）的分工：等轉化率法不必假設機制，算得出「活化能隨轉化度變不變」，診斷得出機制有沒有在換；
// 這一支反過來，提供具體的形狀。兩邊接法寫在 docs/模型-固態.md 的「跟等轉化率法怎麼接」。
// Khawam 與 Flanagan 2005 提的就是這個組合：用等轉化率法選模型，再用模型算速率與指前因子。

import { arrhenius, result } from './kinetics.js';

export const KIND = 'solidkin';

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`solidkin：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isText = x => typeof x === 'string' && x.trim() !== '';
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => (x === 0 ? '0' : String(Number(x.toPrecision(n))));

/** 擬合與反推的數值設定。改這幾個數字會改掉「分不分得出來」的判斷，所以它們是介面的一部分、不是藏在函式裡的常數 */
export const SOLIDKIN_DEFAULTS = freeze({
  tieWindowR2: 0.01,    // 跟最佳 R² 差在這個範圍內的模型算「並列」（尼氯沙胺那四條都大於 0.99，用 0.01 圈得進來）
  spreadLimitPct: 5,    // 並列的模型在這一趟結束時的剩餘含量差超過幾個百分點，就算「分不出來」
  minPoints: 4,         // 同一個溫度至少要幾個點才擬合（要估 1 個參數、還要留自由度看 R²）
  minAlpha: 0.02,       // 擬合只收這個轉化度以上的點（太小的時候每一條模型都長得一樣，見 docs/模型-固態.md）
  maxAlpha: 0.95,       // 以及這個以下的點（α 接近 1 時幾個模型會發散）
  minR2: 0,             // 過原點回歸的 R² 可以是負的（比一條水平線還差）；負的不算配得起來
  bisectSteps: 80,      // 沒有解析反函式的模型（D2、D4、Šesták–Berggren）用二分法反推幾次
  odeSteps: 400,        // Šesták–Berggren 照 dα/dG ＝ f(α) 用四階 Runge–Kutta 推進幾步
});

// ── 出處 ──
// 每一筆都自己對過帳：esummary 回來的標題、期刊、年、卷、頁跟這裡寫的一致（對帳表在 docs/模型-固態.md）。
// 式子是從三篇各自獨立印出同一組式子的開放取用論文抄的，抄完再自己重算 g′(α)＝1/f(α) 對一次。
export const SOLIDKIN_SOURCES = freeze({
  // 微分式與積分式同時印在一張表，而且是藥學的回顧（非晶固體分散系）
  asd2021: {
    text: 'Molecules 2021;26:238，doi 10.3390/molecules26010238（PMID 33466393，PMC7795217，全文）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7795217/',
    textEn: 'Molecules 2021;26:238, doi 10.3390/molecules26010238 (PMID 33466393, PMC7795217, full text)',
    where: bi('全文表 1「Set of various solid-state reaction models (differential and integral forms) for thermal transformations in solids」：f(α) 與 g(α) 兩欄並排',
      'Full text, Table 1 "Set of various solid-state reaction models (differential and integral forms) for thermal transformations in solids": the f(alpha) and g(alpha) columns side by side'),
    readLevel: 'fulltext',
  },
  // 積分式，而且是藥品固態動力學：三支 β-內醯胺抗生素，十五個模型各自的 R² 也在同一張表
  betalactam2026: {
    text: 'Antibiotics (Basel) 2026;15:540，doi 10.3390/antibiotics15060540（PMID 42353664，PMC13296285，全文）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC13296285/',
    textEn: 'Antibiotics (Basel) 2026;15:540, doi 10.3390/antibiotics15060540 (PMID 42353664, PMC13296285, full text)',
    where: bi('全文表 3「Kinetic model fitting results … The integral forms of the kinetic functions, g(α), are listed for each model」：g(α) 那一欄，以及每個模型的活化能與 R²',
      'Full text, Table 3 "Kinetic model fitting results ... The integral forms of the kinetic functions, g(alpha), are listed for each model": the g(alpha) column together with the activation energy and R-squared of every model'),
    readLevel: 'fulltext',
  },
  // 微分式，這一篇把 D3、D4 的分母印對了（另外兩篇被排版吃掉），Šesták–Berggren 也只有這一篇印出來
  netzsch2025: {
    text: 'Polymers (Basel) 2025;17:1375，doi 10.3390/polym17101375（PMID 40430670，PMC12115115，全文）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC12115115/',
    textEn: 'Polymers (Basel) 2025;17:1375, doi 10.3390/polym17101375 (PMID 40430670, PMC12115115, full text)',
    where: bi('全文表 1「Kinetic model functions (in differential form of analytical kinetic functions, f(α)) used in this work」：D3 印成 (3/2)(1−α)^(2/3)/[1−(1−α)^(1/3)]、D4 印成 (3/2)/[(1−α)^(−1/3)−1]、Šesták–Berggren 印成 (1−α)^n·α^m·[−ln(1−α)]^q',
      'Full text, Table 1 "Kinetic model functions (in differential form of analytical kinetic functions, f(alpha)) used in this work": D3 is printed as (3/2)(1-alpha)^(2/3)/[1-(1-alpha)^(1/3)], D4 as (3/2)/[(1-alpha)^(-1/3)-1] and Sestak-Berggren as (1-alpha)^n alpha^m [-ln(1-alpha)]^q'),
    readLevel: 'fulltext',
  },
  // Prout–Tompkins 的積分式：這一篇印 ln[α/(1−α)]，沒有多出來的項
  prout2026: {
    text: 'ACS Omega 2026;11:19171-19179，doi 10.1021/acsomega.5c10335（PMID 41939415，PMC13044827，全文）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC13044827/',
    textEn: 'ACS Omega 2026;11:19171-19179, doi 10.1021/acsomega.5c10335 (PMID 41939415, PMC13044827, full text)',
    where: bi('全文十個固態模型那張表，Prout–Tompkins (B1) 那一列的積分式印「ln [α/(1 – α)]」，同一欄還有每個模型的 R²（B1 0.99442、A2 0.99285、R3 0.98941）',
      'Full text, the table of ten solid-state models: the integral expression on the Prout-Tompkins (B1) row is printed as "ln [alpha/(1 - alpha)]", and the same table carries the R-squared of every model (B1 0.99442, A2 0.99285, R3 0.98941)'),
    readLevel: 'fulltext',
  },
  // 分不出來那一條的證據，而且是藥品：四個完全不同的模型 R² 都大於 0.99，機制是同步輻射繞射定的
  niclosamide2023: {
    text: 'Cryst Growth Des 2023;23:5102-5111，doi 10.1021/acs.cgd.3c00322（PMID 38510268，PMC10950297，全文）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC10950297/',
    textEn: 'Cryst Growth Des 2023;23:5102-5111, doi 10.1021/acs.cgd.3c00322 (PMID 38510268, PMC10950297, full text)',
    where: bi('全文 H_A Dehydration Kinetics and Mechanism 一節：「the H A data fit equally well ( R 2 values > 0.99) to four very different models: A2 (1D nucleation), R2 and R3 (2D and 3D geometrical contraction), and D1 (1D diffusion)」，下一句說熱重數據自己下不了結論、是同步輻射粉末繞射定的',
      'Full text, section "H_A Dehydration Kinetics and Mechanism": "the H A data fit equally well ( R 2 values > 0.99) to four very different models: A2 (1D nucleation), R2 and R3 (2D and 3D geometrical contraction), and D1 (1D diffusion)", and the next sentence says the thermogravimetric data on their own were inconclusive and that synchrotron powder diffraction settled it'),
    readLevel: 'fulltext',
  },
  // 模型選不唯一這件事的正式說法，以及「用等轉化率法選模型」那個組合
  khawam2005: {
    text: 'J Phys Chem B 2005;109:10073-80，doi 10.1021/jp050589u（PMID 16852219，摘要）',
    url: 'https://pubmed.ncbi.nlm.nih.gov/16852219/',
    textEn: 'J Phys Chem B 2005;109:10073-80, doi 10.1021/jp050589u (PMID 16852219, abstract)',
    where: bi('摘要：「these methods suffer from several problems among which is their inability to uniquely determine the reaction model」，以及提出「using isoconversional methods instead of traditional statistical fitting methods to select the reaction model」（全文要訂閱，只讀到摘要）',
      'Abstract: "these methods suffer from several problems among which is their inability to uniquely determine the reaction model", and the proposal of "using isoconversional methods instead of traditional statistical fitting methods to select the reaction model" (the full text is behind a subscription; only the abstract was read)'),
    readLevel: 'abstract',
  },
  // 分類架構（成核、幾何收縮、擴散、反應級數）與「固態的速率定律比均相複雜」這件事
  khawam2006pharm: {
    text: 'J Pharm Sci 2006;95:472-98，doi 10.1002/jps.20559（PMID 16447181，摘要）',
    url: 'https://pubmed.ncbi.nlm.nih.gov/16447181/',
    textEn: 'J Pharm Sci 2006;95:472-98, doi 10.1002/jps.20559 (PMID 16447181, abstract)',
    where: bi('摘要：「Rate laws describing solid-state degradation are more complex than those in homogenous phases」、「Solid-state kinetic reactions can be mechanistically classified as nucleation, geometrical contraction, diffusion, and reaction order models」（全文要訂閱，只讀到摘要）',
      'Abstract: "Rate laws describing solid-state degradation are more complex than those in homogenous phases" and "Solid-state kinetic reactions can be mechanistically classified as nucleation, geometrical contraction, diffusion, and reaction order models" (the full text is behind a subscription; only the abstract was read)'),
    readLevel: 'abstract',
  },
  // 外推那一條：藥學界自己的結論是「不要外推，用跨過規格的那一點去夾」
  waterman2014: {
    text: 'J Pharm Sci 2014;103:3000-6，doi 10.1002/jps.24075（PMID 25043838，摘要）',
    url: 'https://pubmed.ncbi.nlm.nih.gov/25043838/',
    textEn: 'J Pharm Sci 2014;103:3000-6, doi 10.1002/jps.24075 (PMID 25043838, abstract)',
    where: bi('摘要：「bracketing the specification limit at each condition produced the best estimates and was considerably more accurate than when extrapolation was required」（全文要訂閱，只讀到摘要）',
      'Abstract: "bracketing the specification limit at each condition produced the best estimates and was considerably more accurate than when extrapolation was required" (the full text is behind a subscription; only the abstract was read)'),
    readLevel: 'abstract',
  },
  // 外推那一條的第二個獨立證據，而且就是固態胰島素：高溫的行為跟室溫不是同一回事
  insulin2025: {
    text: 'J Pharm Sci 2025;114:1368-1375，doi 10.1016/j.xphs.2024.11.032（PMID 39725225，摘要）',
    url: 'https://pubmed.ncbi.nlm.nih.gov/39725225/',
    textEn: 'J Pharm Sci 2025;114:1368-1375, doi 10.1016/j.xphs.2024.11.032 (PMID 39725225, abstract)',
    where: bi('摘要：固態人類胰島素放 25、40、6 °C 與 1%、33%、75% 相對濕度六個月，「Moisture induced degradation was minimal at 25 °C and 40 °C, but an important factor at 60 °C」（全文要訂閱，只讀到摘要，摘要沒有數字）',
      'Abstract: solid-state human insulin stored at 25, 40 and 6 degC and 1%, 33% and 75% relative humidity for six months, where "Moisture induced degradation was minimal at 25 \u00B0C and 40 \u00B0C, but an important factor at 60 \u00B0C" (the full text is behind a subscription; only the abstract was read, and it carries no numbers)'),
    readLevel: 'abstract',
  },
});

// ── 每一次都要講的三句話 ──

/** 規矩 2：室溫等溫外推。不管算不算得出來都進 assumptions */
export const NOTE_EXTRAPOLATION = freeze(bi(
  '這一整組 f(α) 絕大多數是在熱分析（等速升溫、幾百度）下建立與驗證的，這裡拿來算的是室溫等溫、幾百天。'
  + `文獻明講不要這樣外推：「Since the experiments were performed under non-isothermal conditions and at elevated temperatures, direct extrapolation to room-temperature stability may not accurately reflect real-time degradation behavior」（${SOLIDKIN_SOURCES.betalactam2026.text} 的討論）。`
  + `固態胰島素也量到同一件事：水分造成的降解在 25 °C 與 40 °C 很小、到 60 °C 才變成主要因素（${SOLIDKIN_SOURCES.insulin2025.text}），所以高溫量到的行為不能當成室溫的行為。`
  + '算得出來的曲線是「照這個模型往下推會長什麼樣」，不是量到的壽命。',
  'Almost all of these f(alpha) forms were established and validated by thermal analysis, at constant heating rates and several hundred degrees, whereas what is computed here is isothermal storage at room temperature over hundreds of days. '
  + `The literature says plainly that this extrapolation should not be made: "Since the experiments were performed under non-isothermal conditions and at elevated temperatures, direct extrapolation to room-temperature stability may not accurately reflect real-time degradation behavior" (discussion of ${SOLIDKIN_SOURCES.betalactam2026.textEn}). `
  + `Solid-state insulin shows the same thing: moisture-induced degradation was minor at 25 and 40 degC and became an important factor only at 60 degC (${SOLIDKIN_SOURCES.insulin2025.textEn}), so behaviour measured hot is not behaviour at room temperature. `
  + 'A curve that can be computed shows what this model projects, not a measured lifetime.'));

/** 規矩 3：模型選不唯一 */
export const NOTE_AMBIGUITY = freeze(bi(
  '不同的 f(α) 常常擬合得一樣好，所以「R² 最高的那一條」不等於機制。'
  + `同一批尼氯沙胺一水合物的脫水數據，A2（一維成核）、R2 與 R3（二維與三維幾何收縮）、D1（一維擴散）四條完全不同的模型 R² 都大於 0.99，最後是靠同步輻射粉末繞射定出機制的（${SOLIDKIN_SOURCES.niclosamide2023.text}）。`
  + `正式的說法是「these methods suffer from several problems among which is their inability to uniquely determine the reaction model」（${SOLIDKIN_SOURCES.khawam2005.text}）。`,
  'Different f(alpha) forms often fit equally well, so the highest R-squared is not the mechanism. '
  + `On one set of niclosamide monohydrate dehydration data, four very different models - A2 (one-dimensional nucleation), R2 and R3 (two- and three-dimensional geometrical contraction) and D1 (one-dimensional diffusion) - all gave an R-squared above 0.99, and the mechanism was finally settled by synchrotron powder diffraction (${SOLIDKIN_SOURCES.niclosamide2023.textEn}). `
  + `The formal statement is that "these methods suffer from several problems among which is their inability to uniquely determine the reaction model" (${SOLIDKIN_SOURCES.khawam2005.textEn}).`));

/** 為什麼不拿 prior.json 來頂：跟 src/solid.js 第 1 條同一件事 */
export const NOTE_NO_SOLUTION_PRIOR = freeze(bi(
  '沒有這個固體自己的數據時這一支整條留空，不退到 data/prior.json：那十二個類別全部是水溶液的水解速率，'
  + '固態降解受殘餘水分、結晶型與反應前緣的幾何控制，不受濃度控制。拿溶液的速率算固體就是地面回頭驗證量到的那 93 個百分點。',
  'Without data for this solid itself the whole curve is left empty rather than falling back on data/prior.json: all twelve classes there are hydrolysis rates for aqueous solutions, '
  + 'while degradation in the solid state is governed by residual moisture, crystal form and the geometry of the reaction front rather than by concentration. Using a solution rate for a solid is what produced the 93 percentage points seen in the ground validation.'));

// ── 模型登記表 ──
//
// 每一條都有：f(α)（微分形式）、g(α)（積分形式，等溫時 g(α) ＝ k·t）、inv(G)（g 的反函式）。
// inv 沒有解析解的（D2、D4）用二分法；Šesták–Berggren 沒有解析的 g，改照 dα/dG ＝ f(α) 推進。
// **f 與 g 是同一對**這件事由 test/solidkin.test.mjs 用數值驗（g′(α) 要等於 1/f(α)）——
// 這不是多此一舉：印出來的表真的有把 D3 的分母排版掉（對帳寫在 docs/模型-固態.md）。

const ln1m = a => -Math.log1p(-a);              // −ln(1−α)，α 很小時用 log1p 才不會掉精度
const pow = Math.pow;
const clamp01 = a => Math.min(1, Math.max(0, a));

/** 沒有解析反函式時：在 [0,1) 上對單調遞增的 g 做二分法 */
function bisect(g, G, steps) {
  if (!(G > 0)) return 0;
  let lo = 0, hi = 1 - 1e-12;
  if (g(hi) <= G) return 1;
  for (let i = 0; i < steps; i++) {
    const mid = (lo + hi) / 2;
    if (g(mid) < G) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

const M = (id, family, zh, en, spec) => [id, freeze({ id, family, name: bi(zh, en), ...spec })];

/**
 * 反應級數族的通式：f(α) ＝ (1−α)^n，g(α) ＝ [(1−α)^(1−n) − 1]/(n−1)（n ≠ 1），n ＝ 1 是 −ln(1−α)。
 * 這一條通式自己推的，但推出來的 n ＝ 0、2、3 跟三篇印的 F0（α）、F2（(1−α)^(−1)−1）、F3（[(1−α)^(−2)−1]/2）對得起來，
 * 測試逐點比對過。
 */
function orderFamily(n) {
  if (n === 1) return { f: a => 1 - a, g: a => ln1m(a), inv: G => 1 - Math.exp(-G) };
  return {
    f: a => pow(1 - a, n),
    g: a => (pow(1 - a, 1 - n) - 1) / (n - 1),
    inv: G => {
      const base = 1 + (n - 1) * G;
      if (base <= 0) return 1;
      const v = 1 - pow(base, 1 / (1 - n));
      return clamp01(v);
    },
  };
}

/** Avrami–Erofeev 族：f(α) ＝ n(1−α)[−ln(1−α)]^((n−1)/n)、g(α) ＝ [−ln(1−α)]^(1/n) */
function avramiFamily(n) {
  return {
    f: a => n * (1 - a) * pow(ln1m(a), (n - 1) / n),
    g: a => pow(ln1m(a), 1 / n),
    inv: G => clamp01(1 - Math.exp(-pow(G, n))),
  };
}

/** 幾何收縮族：f(α) ＝ n(1−α)^((n−1)/n)、g(α) ＝ 1 − (1−α)^(1/n)（n ＝ 2 收縮圓柱、n ＝ 3 收縮球） */
function contractFamily(n) {
  return {
    f: a => n * pow(1 - a, (n - 1) / n),
    g: a => 1 - pow(1 - a, 1 / n),
    inv: G => (G >= 1 ? 1 : clamp01(1 - pow(1 - G, n))),
  };
}

/** 冪次族：f(α) ＝ n·α^((n−1)/n)、g(α) ＝ α^(1/n) */
function powerFamily(n) {
  return {
    f: a => n * pow(a, (n - 1) / n),
    g: a => pow(a, 1 / n),
    inv: G => clamp01(pow(Math.min(1, G), n)),
  };
}

export const MODELS = freeze(Object.fromEntries([
  // ── 反應級數 ──
  M('F0', 'order', '零級反應（也寫成 R1，收縮薄片）', 'Zero-order reaction (also written R1, a contracting disk)', {
    ...orderFamily(0),
    fText: 'f(α) = 1',
    gText: 'g(α) = α',
    gTextEn: 'g(alpha) = alpha',
    meaning: bi('速率跟還剩多少完全無關：反應只發生在一個面積不變的界面上。',
      'The rate does not depend on how much is left: the reaction happens only at an interface whose area does not change.'),
    sourceIds: ['asd2021', 'netzsch2025'],
  }),
  M('F1', 'order', '一級反應', 'First-order reaction', {
    ...orderFamily(1),
    fText: 'f(α) = 1 − α',
    gText: 'g(α) = −ln(1 − α)',
    gTextEn: 'g(alpha) = -ln(1 - alpha)',
    meaning: bi('每一個還沒反應的分子機率都一樣（隨機成核、單分子衰變）。這是主引擎唯一算的那一條，放進來是為了比得出「固態到底像不像一級」。',
      'Every molecule that has not yet reacted has the same probability (random nucleation, a unimolecular decay law). This is the only form the main engine computes, and it is included here so that it can be compared against the others.'),
    sourceIds: ['asd2021', 'betalactam2026', 'netzsch2025'],
  }),
  M('F2', 'order', '二級反應', 'Second-order reaction', {
    ...orderFamily(2),
    fText: 'f(α) = (1 − α)²',
    gText: 'g(α) = (1 − α)^(−1) − 1',
    gTextEn: 'g(alpha) = (1 - alpha)^(-1) - 1',
    meaning: bi('要兩個還沒反應的單位碰在一起。',
      'Two unreacted units have to meet.'),
    sourceIds: ['asd2021', 'betalactam2026', 'netzsch2025'],
  }),
  M('F3', 'order', '三級反應', 'Third-order reaction', {
    ...orderFamily(3),
    fText: 'f(α) = (1 − α)³',
    gText: 'g(α) = [(1 − α)^(−2) − 1] / 2',
    gTextEn: 'g(alpha) = [(1 - alpha)^(-2) - 1] / 2',
    meaning: bi('形式上的三級。β-內醯胺那三支的熱重數據 R² 最高落在這一條，但同一張表的活化能隨模型差 17 倍，所以「最高」不代表機制。',
      'A formally third-order law. It gave the highest R-squared on the thermogravimetric data of the three beta-lactams, but the activation energy in the same table varies seventeen-fold across models, so the highest R-squared does not establish the mechanism.'),
    sourceIds: ['betalactam2026'],
  }),
  // ── 成核與生長 ──
  M('A1_5', 'nucleation', 'Avrami–Erofeev，n ＝ 1.5', 'Avrami-Erofeev, n = 1.5', {
    ...avramiFamily(1.5),
    fText: 'f(α) = 1.5(1 − α)[−ln(1 − α)]^(1/3)',
    gText: 'g(α) = [−ln(1 − α)]^(2/3)',
    gTextEn: 'g(alpha) = [-ln(1 - alpha)]^(2/3)',
    meaning: bi('晶核長大，指數 1.5（成核已經飽和、一維往前長那一類）。',
      'Growth of nuclei with an exponent of 1.5, the case of saturated nucleation growing in one dimension.'),
    sourceIds: ['netzsch2025'],
  }),
  M('A2', 'nucleation', 'Avrami–Erofeev，n ＝ 2（二維成核）', 'Avrami-Erofeev, n = 2 (two-dimensional nucleation)', {
    ...avramiFamily(2),
    fText: 'f(α) = 2(1 − α)[−ln(1 − α)]^(1/2)',
    gText: 'g(α) = [−ln(1 − α)]^(1/2)',
    gTextEn: 'g(alpha) = [-ln(1 - alpha)]^(1/2)',
    meaning: bi('晶核長大，二維。',
      'Growth of nuclei in two dimensions.'),
    sourceIds: ['asd2021', 'betalactam2026', 'netzsch2025'],
  }),
  M('A3', 'nucleation', 'Avrami–Erofeev，n ＝ 3（三維成核）', 'Avrami-Erofeev, n = 3 (three-dimensional nucleation)', {
    ...avramiFamily(3),
    fText: 'f(α) = 3(1 − α)[−ln(1 − α)]^(2/3)',
    gText: 'g(α) = [−ln(1 − α)]^(1/3)',
    gTextEn: 'g(alpha) = [-ln(1 - alpha)]^(1/3)',
    meaning: bi('晶核長大，三維。',
      'Growth of nuclei in three dimensions.'),
    sourceIds: ['asd2021', 'betalactam2026', 'netzsch2025'],
  }),
  M('A4', 'nucleation', 'Avrami–Erofeev，n ＝ 4', 'Avrami-Erofeev, n = 4', {
    ...avramiFamily(4),
    fText: 'f(α) = 4(1 − α)[−ln(1 − α)]^(3/4)',
    gText: 'g(α) = [−ln(1 − α)]^(1/4)',
    gTextEn: 'g(alpha) = [-ln(1 - alpha)]^(1/4)',
    meaning: bi('晶核長大，指數 4（成核持續發生、三維往外長）。',
      'Growth of nuclei with an exponent of 4, with nucleation continuing throughout and growth in three dimensions.'),
    sourceIds: ['asd2021', 'betalactam2026'],
  }),
  M('B1', 'nucleation', 'Prout–Tompkins（自催化）', 'Prout-Tompkins (autocatalytic)', {
    f: a => a * (1 - a),
    g: a => Math.log(a / (1 - a)),
    inv: null, // 要 α₀ 才定得下來，見 solveB1
    needs: ['alpha0'],
    fText: 'f(α) = α(1 − α)',
    gText: 'g(α) = ln[α/(1 − α)] ＋ c（c 是積分常數，由起點 α₀ 定）',
    gTextEn: 'g(alpha) = ln[alpha/(1 - alpha)] + c, where c is the constant of integration fixed by the starting point alpha-zero',
    meaning: bi('產物本身催化反應：一開始慢、中間最快、最後慢下來，典型的 S 形。'
      + '**積分形式在 α ＝ 0 發散**，所以一定要有一個非零的起點 α₀；沒有 α₀ 這一條就算不動，不會用預設值頂替。',
      'The product itself catalyses the reaction: slow at first, fastest in the middle and slowing at the end, the classic sigmoidal shape. '
      + 'The integral form diverges at alpha = 0, so a non-zero starting point alpha-zero is required; without it this model is not computed and no default is substituted.'),
    sourceIds: ['prout2026', 'netzsch2025'],
  }),
  M('P2', 'nucleation', '冪次律，n ＝ 2', 'Power law, n = 2', {
    ...powerFamily(2),
    fText: 'f(α) = 2α^(1/2)',
    gText: 'g(α) = α^(1/2)',
    gTextEn: 'g(alpha) = alpha^(1/2)',
    meaning: bi('成核控制、晶核數目隨時間照冪次長。',
      'Nucleation-controlled growth in which the number of nuclei follows a power of time.'),
    sourceIds: ['asd2021', 'betalactam2026'],
  }),
  M('P3', 'nucleation', '冪次律，n ＝ 3', 'Power law, n = 3', {
    ...powerFamily(3),
    fText: 'f(α) = 3α^(2/3)',
    gText: 'g(α) = α^(1/3)',
    gTextEn: 'g(alpha) = alpha^(1/3)',
    meaning: bi('同上，指數 3。',
      'As above, with an exponent of 3.'),
    sourceIds: ['asd2021', 'betalactam2026'],
  }),
  M('P4', 'nucleation', '冪次律，n ＝ 4', 'Power law, n = 4', {
    ...powerFamily(4),
    fText: 'f(α) = 4α^(3/4)',
    gText: 'g(α) = α^(1/4)',
    gTextEn: 'g(alpha) = alpha^(1/4)',
    meaning: bi('同上，指數 4。',
      'As above, with an exponent of 4.'),
    sourceIds: ['asd2021', 'betalactam2026'],
  }),
  // ── 幾何收縮 ──
  M('R2', 'contract', '收縮圓柱（二維界面）', 'Contracting cylinder (a two-dimensional interface)', {
    ...contractFamily(2),
    fText: 'f(α) = 2(1 − α)^(1/2)',
    gText: 'g(α) = 1 − (1 − α)^(1/2)',
    gTextEn: 'g(alpha) = 1 - (1 - alpha)^(1/2)',
    meaning: bi('反應從表面往內推，界面當成圓柱面。',
      'The reaction advances inwards from the surface, with the interface taken as the surface of a cylinder.'),
    sourceIds: ['asd2021', 'betalactam2026', 'netzsch2025'],
  }),
  M('R3', 'contract', '收縮球（三維界面）', 'Contracting sphere (a three-dimensional interface)', {
    ...contractFamily(3),
    fText: 'f(α) = 3(1 − α)^(2/3)',
    gText: 'g(α) = 1 − (1 − α)^(1/3)',
    gTextEn: 'g(alpha) = 1 - (1 - alpha)^(1/3)',
    meaning: bi('同上，界面當成球面。尼氯沙胺一水合物 B 型的脫水配到的就是這一條。',
      'As above, with the interface taken as the surface of a sphere. This is the form fitted to the dehydration of niclosamide monohydrate form B.'),
    sourceIds: ['asd2021', 'betalactam2026', 'netzsch2025'],
  }),
  // ── 擴散控制 ──
  M('D1', 'diffusion', '一維擴散（拋物線律）', 'One-dimensional diffusion (the parabolic law)', {
    f: a => 1 / (2 * a),
    g: a => a * a,
    inv: G => clamp01(Math.sqrt(Math.max(0, Math.min(1, G)))),
    fText: 'f(α) = 1 / (2α)',
    gText: 'g(α) = α²',
    gTextEn: 'g(alpha) = alpha^2',
    meaning: bi('產物層擋在中間，反應物要穿過去；厚度照時間的平方根長。'
      + '尼氯沙胺一水合物 A 型的脫水最後定的就是這一條（是繞射定的，不是擬合定的）。',
      'A product layer sits in the way and the reactant has to cross it; its thickness grows as the square root of time. '
      + 'This is the form finally assigned to the dehydration of niclosamide monohydrate form A, settled by diffraction rather than by fitting.'),
    sourceIds: ['asd2021', 'betalactam2026', 'netzsch2025'],
  }),
  M('D2', 'diffusion', '二維擴散（Valensi）', 'Two-dimensional diffusion (Valensi)', {
    f: a => 1 / ln1m(a),
    g: a => (1 - a) * Math.log(1 - a) + a,
    inv: null, // 沒有解析反函式，用二分法
    fText: 'f(α) = 1 / [−ln(1 − α)]',
    gText: 'g(α) = (1 − α)ln(1 − α) ＋ α',
    gTextEn: 'g(alpha) = (1 - alpha)ln(1 - alpha) + alpha',
    meaning: bi('同上，擴散往圓柱的軸心收。',
      'As above, with diffusion converging on the axis of a cylinder.'),
    sourceIds: ['asd2021', 'betalactam2026', 'netzsch2025'],
  }),
  M('D3', 'diffusion', '三維擴散（Jander）', 'Three-dimensional diffusion (Jander)', {
    f: a => 1.5 * pow(1 - a, 2 / 3) / (1 - pow(1 - a, 1 / 3)),
    g: a => pow(1 - pow(1 - a, 1 / 3), 2),
    inv: G => { const s = Math.sqrt(Math.max(0, Math.min(1, G))); return clamp01(1 - pow(1 - s, 3)); },
    fText: 'f(α) = (3/2)(1 − α)^(2/3) / [1 − (1 − α)^(1/3)]',
    gText: 'g(α) = [1 − (1 − α)^(1/3)]²',
    gTextEn: 'g(alpha) = [1 - (1 - alpha)^(1/3)]^2',
    meaning: bi('同上，擴散往球心收。**f(α) 的分母是三篇裡兩篇被排版吃掉的那一格**：'
      + '只有 Polymers 2025;17:1375 那一張表印成分式，另外兩篇印成乘式。對帳與重算寫在 docs/模型-固態.md。',
      'As above, with diffusion converging on the centre of a sphere. The denominator of f(alpha) is the cell that two of the three printed tables lose: '
      + 'only the table in Polymers 2025;17:1375 prints it as a quotient, while the other two print it as a product. The reconciliation and the recomputation are written up in the solid-state model note under docs/.'),
    sourceIds: ['netzsch2025', 'asd2021', 'betalactam2026'],
  }),
  M('D4', 'diffusion', '三維擴散（Ginstling–Brounshtein）', 'Three-dimensional diffusion (Ginstling-Brounshtein)', {
    f: a => 1.5 / (pow(1 - a, -1 / 3) - 1),
    g: a => 1 - 2 * a / 3 - pow(1 - a, 2 / 3),
    inv: null, // 沒有解析反函式，用二分法
    fText: 'f(α) = (3/2) / [(1 − α)^(−1/3) − 1]',
    gText: 'g(α) = 1 − 2α/3 − (1 − α)^(2/3)',
    gTextEn: 'g(alpha) = 1 - 2alpha/3 - (1 - alpha)^(2/3)',
    meaning: bi('同上，但解的是球內徑向擴散的穩態解，不像 Jander 那樣把球面當平板近似。'
      + 'g(α) 的上限是 1/3（α ＝ 1 時），所以 k·t 超過 1/3 就代表這個模型已經走完、不是算錯。',
      'As above, but solving the steady-state radial diffusion inside a sphere rather than approximating the shell as a slab the way Jander does. '
      + 'Its g(alpha) has an upper bound of one third, reached at alpha = 1, so a k t above one third means the model has run to completion rather than that something went wrong.'),
    sourceIds: ['netzsch2025', 'asd2021', 'betalactam2026'],
  }),
  // ── 通用 ──
  M('SB', 'general', 'Šesták–Berggren（三個指數的通式）', 'Sestak-Berggren (the general form with three exponents)', {
    f: null,  // 要 m、n、p，見 sbF
    g: null,  // 沒有解析的積分形式
    inv: null,
    needs: ['sb.m', 'sb.n', 'sb.p'],
    fText: 'f(α) = α^m · (1 − α)^n · [−ln(1 − α)]^p',
    gText: '沒有解析的積分形式：照 dα/dG ＝ f(α) 從 α₀ 推進（G ＝ k·t）',
    gTextEn: 'no closed integral form: advanced from alpha-zero along d(alpha)/dG = f(alpha), with G = k t',
    meaning: bi('三個指數可以涵蓋上面多數形式，所以它**一定**配得比別人好——'
      + '這也是為什麼它不參加 identify() 的排名：它把其他模型包在裡面，比 R² 等於沒比。'
      + '只有在呼叫端明講 m、n、p 的時候才算。',
      'Its three exponents can reproduce most of the forms above, so it will always fit better than any of them. '
      + 'That is why it takes no part in the ranking in identify(): it nests the other models, so comparing R-squared against them means nothing. '
      + 'It is computed only when the caller supplies m, n and p.'),
    sourceIds: ['netzsch2025'],
  }),
]));

/**
 * 排名用的候選。
 *
 * 固定形狀那幾條（F、A、P、R、D）各自只要配一個斜率 k，過原點回歸，`freeParams` 是 1。
 * **Prout–Tompkins 也在裡面，但它的 `freeParams` 是 2**：它的積分形式有一個積分常數，
 * 所以配的是「有截距的回歸」，而截距剛好就給出起始轉化度 α₀（ln[α₀/(1−α₀)] ＝ 截距）——
 * 資料夠的時候 α₀ 不必另外查。代價是多一個自由參數一定會把 R² 配得比別人高一點，
 * 所以它跟別人的 R² 不能直接比，這件事寫在 identify() 的回傳文字與 docs/模型-固態.md 裡。
 *
 * Šesták–Berggren 不在裡面：三個指數把上面多數形式都包在裡面了，比 R² 等於沒比。
 */
export const CANDIDATE_IDS = freeze(Object.values(MODELS).filter(m => m.id !== 'SB').map(m => m.id));
/** 每一條模型在擬合時要配幾個參數（B1 多一個積分常數） */
export const FREE_PARAMS = freeze(Object.fromEntries(Object.keys(MODELS).map(id => [id, id === 'B1' ? 2 : 1])));
export const MODEL_IDS = freeze(Object.keys(MODELS));

/** 某個模型在某個 α 的 f(α)。shape 給 Šesták–Berggren 的三個指數 */
export function fOf(id, alpha, shape = {}) {
  const m = MODELS[id];
  need(m, `fOf：沒有「${id}」這個模型。現有的是：${MODEL_IDS.join('、')}`);
  need(isNum(alpha) && alpha >= 0 && alpha <= 1, `fOf：α 要在 0 到 1 之間，收到 ${alpha}`);
  if (id === 'SB') return sbF(alpha, shape);
  return m.f(alpha);
}

/** 某個模型在某個 α 的 g(α)。B1 回的是 ln[α/(1−α)]，常數由呼叫端扣掉（見 solveB1） */
export function gOf(id, alpha, shape = {}) {
  const m = MODELS[id];
  need(m, `gOf：沒有「${id}」這個模型。現有的是：${MODEL_IDS.join('、')}`);
  need(isNum(alpha) && alpha > 0 && alpha < 1, `gOf：α 要大於 0 小於 1，收到 ${alpha}`);
  if (id === 'SB') fail('gOf：Šesták–Berggren 沒有解析的積分形式，用 alphaAt 算');
  return m.g(alpha);
}

function sbF(alpha, shape) {
  const { m, n, p } = shape.sb ?? {};
  need(isNum(m) && isNum(n) && isNum(p), `Šesták–Berggren 要三個指數 { m, n, p }，收到 ${JSON.stringify(shape.sb ?? null)}`);
  if (alpha <= 0) return m > 0 ? 0 : (p > 0 ? 0 : pow(1, n));
  if (alpha >= 1) return 0;
  return pow(alpha, m) * pow(1 - alpha, n) * pow(ln1m(alpha), p);
}

/** Prout–Tompkins：g(α) − g(α₀) ＝ k·t 解出來就是邏輯斯曲線 */
function solveB1(G, alpha0) {
  need(isNum(alpha0) && alpha0 > 0 && alpha0 < 1, `Prout–Tompkins 要 0 到 1 之間的起始轉化度 α₀，收到 ${alpha0}`);
  const odds = alpha0 / (1 - alpha0);
  const e = Math.exp(G) * odds;
  return e === Infinity ? 1 : clamp01(e / (1 + e));
}

/** Šesták–Berggren：照 dα/dG ＝ f(α) 用四階 Runge–Kutta 從 α₀ 推到 G */
function solveSB(G, shape, steps) {
  const alpha0 = shape.alpha0;
  need(isNum(alpha0) && alpha0 > 0 && alpha0 < 1, `Šesták–Berggren 要 0 到 1 之間的起始轉化度 α₀，收到 ${alpha0}`);
  if (!(G > 0)) return alpha0;
  const h = G / steps;
  let a = alpha0;
  const d = v => (v <= 0 || v >= 1 ? 0 : sbF(v, shape));
  for (let i = 0; i < steps; i++) {
    const k1 = d(a), k2 = d(a + h / 2 * k1), k3 = d(a + h / 2 * k2), k4 = d(a + h * k3);
    a = clamp01(a + h / 6 * (k1 + 2 * k2 + 2 * k3 + k4));
    if (a >= 1) return 1;
  }
  return a;
}

/**
 * 某個模型走了 G ＝ k·t 之後的轉化度。
 * 解析反函式有就用，沒有就二分法；B1 與 Šesták–Berggren 各自有自己的解法。
 */
export function alphaAt(id, G, shape = {}, opts = {}) {
  const m = MODELS[id];
  need(m, `alphaAt：沒有「${id}」這個模型。現有的是：${MODEL_IDS.join('、')}`);
  need(isNum(G) && G >= 0, `alphaAt：k·t 要是 0 或正數，收到 ${G}`);
  const { bisectSteps = SOLIDKIN_DEFAULTS.bisectSteps, odeSteps = SOLIDKIN_DEFAULTS.odeSteps } = opts;
  if (id === 'B1') return solveB1(G, shape.alpha0);
  if (id === 'SB') return solveSB(G, shape, odeSteps);
  if (typeof m.inv === 'function') return m.inv(G);
  return bisect(m.g, G, bisectSteps);
}

export const SPEC = {
  kind: KIND,
  params: [
    { name: 'kRefPerDay', unit: '每天', positive: true },   // g(α) ＝ k·t 裡的 k，在 refTempC
    { name: 'eaKJ', unit: 'kJ/mol', positive: true },       // 換溫度要用
    { name: 'avramiN', unit: '無單位', positive: true },     // An 的指數（A1_5／A2／A3／A4 以外的 n）
    { name: 'orderN', unit: '無單位', positive: true },      // Fn 的級數（F0–F3 以外的 n）
    { name: 'alpha0', unit: '轉化度', positive: true },      // Prout–Tompkins 與 Šesták–Berggren 的非零起點
  ],
};

// ── 擬合：一批固態實測點是哪一條 f(α) ──

const r2Of = (y, yhat) => {
  const n = y.length, mean = y.reduce((s, v) => s + v, 0) / n;
  const ss = y.reduce((s, v) => s + (v - mean) ** 2, 0);
  const res = y.reduce((s, v, i) => s + (v - yhat[i]) ** 2, 0);
  return ss === 0 ? null : 1 - res / ss;
};

/** 把 { tempC, days, alpha } 或 { tempC, days, remainingPct } 整理成 { tempC, days, alpha }，壞點丟掉 */
export function toAlphaPoints(points) {
  need(Array.isArray(points), `toAlphaPoints：要給一串量測點，收到 ${JSON.stringify(points)?.slice(0, 60)}`);
  const out = [];
  points.forEach(p => {
    if (!isObj(p) || !isNum(p.tempC) || !isNum(p.days) || p.days < 0) return;
    const a = isNum(p.alpha) ? p.alpha
      : isNum(p.remainingPct) ? 1 - p.remainingPct / 100
        : null;
    if (a === null || !(a >= 0) || !(a <= 1)) return;
    out.push({ tempC: p.tempC, days: p.days, alpha: a });
  });
  return freeze(out);
}

/**
 * 一條模型在各個溫度的 k 與 R²。
 * 過原點回歸（g(α_i) ＝ k·t_i）；B1 例外，它的積分形式帶一個積分常數，所以配有截距的回歸，
 * 截距再反推回起始轉化度 α₀。配不出正的斜率就回 r2: null，由呼叫端濾掉。
 */
function fitOne(id, groups, minR2 = SOLIDKIN_DEFAULTS.minR2) {
  const m = MODELS[id], withIntercept = FREE_PARAMS[id] === 2;
  const perTemp = [];
  for (const g of groups) {
    const t = g.rows.map(r => r.days), y = g.rows.map(r => m.g(r.alpha));
    if (!y.every(isNum)) return noFit(id, m, bi('這一條在某一個點上算不出 g(α)。', 'This form cannot evaluate g(alpha) at one of the points.'));
    let k, intercept = 0;
    if (withIntercept) {
      if (t.length < 3) return noFit(id, m, bi(`${id} 要配斜率與截距兩個參數，一個溫度至少要 3 個點。`, `${id} fits a slope and an intercept, so it needs at least three points at one temperature.`));
      const n = t.length, mt = t.reduce((a, v) => a + v, 0) / n, my = y.reduce((a, v) => a + v, 0) / n;
      const stt = t.reduce((a, v) => a + (v - mt) ** 2, 0);
      if (!(stt > 0)) return noFit(id, m, bi('同一個溫度的天數全部一樣，配不出斜率。', 'Every point at one temperature is at the same number of days, so no slope can be fitted.'));
      k = t.reduce((a, v, i) => a + (v - mt) * (y[i] - my), 0) / stt;
      intercept = my - k * mt;
    } else {
      const st2 = t.reduce((a, v) => a + v * v, 0);
      if (!(st2 > 0)) return noFit(id, m, bi('同一個溫度的天數全部是 0，配不出斜率。', 'Every point at one temperature is at day zero, so no slope can be fitted.'));
      k = t.reduce((a, v, i) => a + v * y[i], 0) / st2;
    }
    if (!(k > 0)) return noFit(id, m, bi('這一條在這批點上配不出正的斜率。', 'This form gives no positive slope on these points.'));
    const r2 = r2Of(y, t.map(v => k * v + intercept));
    if (r2 === null) return noFit(id, m, bi('同一個溫度的 g(α) 全部一樣，算不出 R²。', 'Every g(alpha) at one temperature is the same, so no R-squared can be computed.'));
    // 過原點回歸的 R² 可以是負的：那代表這條直線比「一條穿過平均值的水平線」還差。
    // 轉化度隨時間往回走的時候（量錯、或 α 根本不是在量這件事）每一條都會落在這裡，
    // 不擋的話會挑出一條 R² ＝ −1.3 的「最佳模型」並標成「算」
    if (!(r2 > minR2)) return noFit(id, m, bi(`這一條配出來的 R² 是 ${sig(r2, 4)}，沒有比一條水平線好（門檻 ${minR2}）。轉化度沒有隨時間增加的時候會這樣。`,
      `This form fits with an R-squared of ${sig(r2, 4)}, no better than a flat line through the mean (the floor is ${minR2}). That happens when the conversion does not increase with time.`));
    // B1 的截距 ln[α₀/(1−α₀)] 反推回 α₀；別條模型沒有這一格
    const a0 = withIntercept ? 1 / (1 + Math.exp(-intercept)) : null;
    perTemp.push({ tempC: g.tempC, n: g.n, kPerDay: k, r2, intercept: withIntercept ? intercept : null, alpha0: a0 });
  }
  const nAll = perTemp.reduce((a, p) => a + p.n, 0);
  // 整體 R²：各溫度的加權平均（權重是點數），跟各篇論文報單一 R² 的作法一致
  const r2 = perTemp.reduce((a, p) => a + p.r2 * p.n, 0) / nAll;
  return { id, family: m.family, name: m.name, freeParams: FREE_PARAMS[id], perTemp, r2, kPerDay: perTemp[0].kPerDay, alpha0: perTemp[0].alpha0, whyNot: null };
}

const noFit = (id, m, why) => ({ id, family: m.family, name: m.name, freeParams: FREE_PARAMS[id], perTemp: [], r2: null, kPerDay: null, alpha0: null, whyNot: why });

/**
 * 一批等溫的固態實測點最像哪一條 f(α)。
 *
 * 做法跟文獻一樣：每一條模型把 g(α_i) 對 t_i 過原點回歸，斜率就是 k，用 g 空間的 R² 排名
 *（Cryst Growth Des 2023 與 ACS Omega 2026 都是這樣做的，兩篇也都把各模型的 R² 印出來）。
 *
 * 回傳 `{ groups, candidates, best, tied, why }`：
 *   · `candidates`：每一條模型在每一個溫度的 k 與整體 R²，照 R² 由大到小
 *   · `tied`：跟最佳 R² 差在 tieWindowR2 以內的那幾條——**並列就是並列，這裡不替使用者選**
 *   · `rejected`：配不起來的那幾條與各自的理由（轉化度往回走、R² 比水平線還差、點數不夠）
 */
export function identify(points, opts = {}) {
  const o = { ...SOLIDKIN_DEFAULTS, ...opts };
  const pts = toAlphaPoints(points);
  const used = pts.filter(p => p.alpha >= o.minAlpha && p.alpha <= o.maxAlpha && p.days > 0);
  const byTemp = new Map();
  used.forEach(p => { const k = p.tempC; if (!byTemp.has(k)) byTemp.set(k, []); byTemp.get(k).push(p); });
  const groups = [...byTemp.entries()].map(([tempC, rows]) => ({ tempC, n: rows.length, rows })).sort((a, b) => a.tempC - b.tempC);
  const enough = groups.filter(g => g.n >= o.minPoints);

  if (enough.length === 0) {
    return freeze({
      groups: groups.map(g => ({ tempC: g.tempC, n: g.n })),
      candidates: [], rejected: freeze([]), best: null, tied: [],
      why: bi(`擬合不了：把 α 在 ${o.minAlpha} 到 ${o.maxAlpha} 之間、天數大於 0 的點照溫度分組之後，沒有任何一個溫度有 ${o.minPoints} 個以上的點（收到 ${pts.length} 個點、分成 ${groups.length} 個溫度）。`
        + `α 小於 ${o.minAlpha} 的點故意不收：轉化度很低的時候每一條模型都接近直線，收進來會讓「分得出來」變成假的。`,
      `Nothing to fit: after keeping the points with alpha between ${o.minAlpha} and ${o.maxAlpha} and more than zero days and grouping them by temperature, no temperature has ${o.minPoints} points or more (${pts.length} points in ${groups.length} temperature groups). `
        + `Points below alpha = ${o.minAlpha} are left out on purpose: at low conversion every model is close to a straight line, and including them would make the models look distinguishable when they are not.`),
    });
  }

  // 先看一件跟模型無關的事：同一個溫度裡轉化度有沒有往回走。往回走就是資料有問題，不是模型選錯
  const backwards = enough.filter(g => {
    const rows = [...g.rows].sort((a, b) => a.days - b.days);
    return rows.at(-1).alpha < rows[0].alpha;
  }).map(g => g.tempC);
  const all = CANDIDATE_IDS.map(id => fitOne(id, enough, o.minR2));
  const candidates = all.filter(c => c.r2 !== null).sort((a, b) => b.r2 - a.r2);
  // 配不起來的那幾條連理由一起留著，放在另一格——candidates 只放配得起來的，
  // 不然呼叫端拿 candidates.find() 會撈到一個沒有速率的空殼
  const rejected = freeze(all.filter(c => c.r2 === null).map(c => freeze({ id: c.id, whyNot: c.whyNot })));

  if (candidates.length === 0) {
    return freeze({
      groups: groups.map(g => ({ tempC: g.tempC, n: g.n })), candidates: [], rejected, best: null, tied: [],
      why: bi(`擬合不了：每一條模型在這批點上都配不出正的斜率，或配出來的 R² 沒有比一條水平線好。`
        + (backwards.length ? `${backwards.join('、')} °C 的轉化度最後一點比第一點低——轉化度不會往回走，那批點要先查過。` : '轉化度可能沒有隨時間增加。')
        + `每一條各自配不起來的理由都留在 rejected 裡。`,
      `Nothing to fit: no model gives a positive slope on these points, or the fits are no better than a flat line through the mean. `
        + (backwards.length ? `At ${backwards.join(', ')} degC the last conversion is lower than the first, and conversion does not run backwards, so those points need checking first. ` : 'It can mean the conversion does not increase with time. ')
        + `The reason each form failed is kept in the rejected list.`),
    });
  }

  const best = candidates[0];
  const tied = candidates.filter(c => c.r2 >= best.r2 - o.tieWindowR2).map(c => c.id);
  return freeze({
    groups: groups.map(g => ({ tempC: g.tempC, n: g.n })),
    candidates, rejected, best, tied,
    why: tied.length > 1
      ? bi(`${tied.length} 條模型並列（R² 都在 ${sig(best.r2, 5)} 的 ${o.tieWindowR2} 以內）：${tied.join('、')}。`
        + (tied.includes('B1') ? '其中 Prout–Tompkins 多配一個積分常數，多一個自由參數一定會把 R² 配高一點，所以它跟其他幾條的 R² 不能直接比。' : '')
        + NOTE_AMBIGUITY.zh,
        `${tied.length} models are tied, with every R-squared within ${o.tieWindowR2} of ${sig(best.r2, 5)}: ${tied.join(', ')}. `
        + (tied.includes('B1') ? 'Prout-Tompkins among them fits one extra constant of integration, and an extra free parameter always raises R-squared a little, so its R-squared is not directly comparable with the others. ' : '')
        + NOTE_AMBIGUITY.en)
      : bi(`只有 ${best.id}：${MODELS[best.id].name.zh}，配得起來，R² ＝ ${sig(best.r2, 5)}，第二名是 ${candidates[1]?.id ?? '沒有第二名'}（R² ＝ ${candidates[1] ? sig(candidates[1].r2, 5) : '—'}）。`,
        `Only ${best.id}, ${MODELS[best.id].name.en}, fits, with an R-squared of ${sig(best.r2, 5)}; the runner-up is ${candidates[1]?.id ?? 'none'} (R-squared ${candidates[1] ? sig(candidates[1].r2, 5) : 'n/a'}).`),
  });
}

// ── 往前推 ──

/** 沿著歷程把 k·dt 累加起來。第 i 格（t[i] 到 t[i+1]）用 tempC[i+1]，照 kinetics.js 檔頭的時間軸約定 */
function accumulate(history, kRef, refTempC, eaKJ) {
  const { tDays, tempC } = history;
  const G = [0], extrapolated = [];
  let g = 0;
  for (let i = 0; i + 1 < tDays.length; i++) {
    const T = tempC[i + 1];
    const k = T === refTempC ? kRef : arrhenius(kRef, eaKJ, refTempC, T);
    if (T !== refTempC) extrapolated.push(T);
    g += k * (tDays[i + 1] - tDays[i]);
    G.push(g);
  }
  return { G, extrapolated };
}

function checkHistory(history, who) {
  need(isObj(history), `${who}：history 要是 kinetics.js 的 historyOf() 或 constantHistory() 回傳值`);
  for (const name of ['tDays', 'tempC']) {
    need(Array.isArray(history[name]) && history[name].length >= 2 && history[name].every(isNum),
      `${who}：history.${name} 要是至少 2 點的數字陣列，收到 ${JSON.stringify(history[name])?.slice(0, 60)}`);
    need(history[name].length === history.tDays.length, `${who}：history.${name} 有 ${history[name].length} 點，tDays 有 ${history.tDays.length} 點，要等長`);
  }
  for (let i = 1; i < history.tDays.length; i++) need(history.tDays[i] > history.tDays[i - 1], `${who}：history.tDays 要嚴格遞增，第 ${i} 點 ${history.tDays[i - 1]} 之後是 ${history.tDays[i]}`);
}

/** 一條模型沿著歷程走出來的剩餘含量（%）。算不出來回 null 的陣列 */
export function projectModel(id, history, { kRefPerDay, refTempC, eaKJ = null, shape = {}, opts = {} } = {}) {
  checkHistory(history, 'projectModel');
  need(MODELS[id], `projectModel：沒有「${id}」這個模型。現有的是：${MODEL_IDS.join('、')}`);
  need(isNum(kRefPerDay) && kRefPerDay > 0, `projectModel：kRefPerDay 要是大於 0 的數字，收到 ${kRefPerDay}`);
  need(isNum(refTempC), `projectModel：refTempC 要是數字，收到 ${refTempC}`);
  const needsEa = history.tempC.some(T => T !== refTempC);
  need(!needsEa || (isNum(eaKJ) && eaKJ > 0), `projectModel：這一趟走過參考溫度 ${refTempC} °C 以外的溫度，要有大於 0 的活化能才換得過去，收到 ${eaKJ}`);
  const { G, extrapolated } = accumulate(history, kRefPerDay, refTempC, eaKJ);
  const alpha = G.map(g => alphaAt(id, g, shape, opts));
  return freeze({ alpha: freeze(alpha), remainingPct: freeze(alpha.map(a => 100 * (1 - a))), G: freeze(G), extrapolated: freeze(extrapolated) });
}

/** 「這一類的 α 是什麼轉化了幾成」那一句。沒給就是空字串——不替呼叫端猜 */
function alphaLine(ctx) {
  const a = ctx.alphaMeans;
  if (!isObj(a) || !isText(a.zh) || !isText(a.en)) return { zh: '', en: '' };
  const zh = a.zh.replace(/[。\s]+$/, ''), en = a.en.replace(/[.\s]+$/, '');
  return { zh: `這裡的轉化度 α 是${zh}。`, en: ` Here the conversion alpha is ${en}.` };
}

/** B1 的起始轉化度優先用擬合出來的截距（ctx.alpha0 還是蓋得過去）；別條模型原樣傳回 */
function shapeFor(id, shape, candidate) {
  if (id !== 'B1') return shape;
  const fitted = candidate?.perTemp?.[0]?.alpha0 ?? null;
  return isNum(shape.alpha0) ? shape : { ...shape, alpha0: fitted };
}

const blankEndpoint = (history, why, gapKind = 'notFound') => ({
  t: [...history.tDays], y: history.tDays.map(() => null), grade: '空', gapKind, limit: null, limitSource: null, why, sources: [],
});

/**
 * 固態反應動力學的剩餘含量。回 `kinetics.js` 的 `result()` 組出來的標準結果。
 *
 *   params  ＝ `paramsFor(kin, classId).values`（kRefPerDay、eaKJ、avramiN、orderN、alpha0）
 *   history ＝ `historyOf()` 或 `constantHistory()` 的回傳值
 *   ctx（全部選填）：
 *     · `table`：使用者自己的固態實測點 `[{ tempC, days, alpha }]` 或 `[{ tempC, days, remainingPct }]`。
 *       有這個就用它擬合、等級是「算」；沒有就退到資料檔的類別參數、等級是「理」。
 *     · `model`：指定走哪一條 f(α)（`MODEL_IDS` 之一）。有 `table` 時這一格會蓋過擬合出來的結果，
 *       而且會在 assumptions 裡寫明是呼叫端指定的。
 *     · `refTempC`：`paramsFor` 給的參考溫度（`project()` 會自動帶進來）。
 *     · `sb`：Šesták–Berggren 的三個指數 `{ m, n, p }`。
 *     · `alpha0`：Prout–Tompkins 與 Šesták–Berggren 的非零起點，蓋過 `params.alpha0`。
 *     · `alphaMeans`：這一類的 α 是「什麼東西轉化了幾成」（`{ zh, en }`，資料檔每一類的 `alphaMeans` 就是這一格）。
 *       **有給就會原樣接在 why 後面**：α 不一定是有效成分流失——`solid-hydrate-dehydration` 的 α 是失去的結晶水的比例，
 *       接到剩餘含量那一格是看錯，所以這一句要讓使用者看得到。
 *     · `limitPct`、`limitSource`：剩餘含量的規格下限（使用者自己填的；這一支不替他訂）。
 *     · `tieWindowR2`、`spreadLimitPct`、`minPoints`、`minAlpha`、`maxAlpha`：蓋過 `SOLIDKIN_DEFAULTS`。
 */
export function run(params, history, ctx = {}) {
  need(isObj(params), `run：params 要是參數物件，收到 ${JSON.stringify(params)}`);
  need(isObj(ctx), 'run：ctx 要是物件');
  checkHistory(history, 'run');
  const o = { ...SOLIDKIN_DEFAULTS, ...Object.fromEntries(Object.entries(ctx).filter(([k]) => k in SOLIDKIN_DEFAULTS)) };
  const p = Object.fromEntries(SPEC.params.map(s => [s.name, isNum(params[s.name]) ? params[s.name] : null]));
  const alpha0 = isNum(ctx.alpha0) ? ctx.alpha0 : p.alpha0;
  const shape = { alpha0, sb: isObj(ctx.sb) ? ctx.sb : undefined };
  const assumptions = [NOTE_EXTRAPOLATION];
  const missing = [];
  const lastDay = history.tDays.at(-1);

  if (ctx.model !== undefined && ctx.model !== null) {
    need(MODELS[ctx.model], `run：ctx.model 要是 ${MODEL_IDS.join('、')} 之一，收到 ${JSON.stringify(ctx.model)}`);
  }

  // ── 一、使用者自己的固態試驗表 ──
  const table = ctx.table ?? null;
  let diag = null;
  if (table !== null) {
    diag = identify(table, o);
    if (diag.best === null) {
      assumptions.push(NOTE_NO_SOLUTION_PRIOR);
      return freeze({
        ...result(KIND, { assay: blankEndpoint(history, bi(`${diag.why.zh}${NOTE_NO_SOLUTION_PRIOR.zh}`, `${diag.why.en} ${NOTE_NO_SOLUTION_PRIOR.en}`)) }, { assumptions, missing: ['solid.stability.points'] }),
        extra: freeze({ source: 'table', diagnosis: diag, model: null, tied: [], spreadPct: null, candidates: diag.candidates }),
      });
    }

    const pick = ctx.model ?? diag.best.id;
    const refTempC = diag.best.perTemp[0].tempC;
    const eaFromTable = activationFrom(diag, pick);

    // 並列的那幾條各自推到底，看彼此差多少
    const runs = diag.tied.map(id => {
      const c = diag.candidates.find(x => x.id === id);
      const ea = activationFrom(diag, id);
      const needsEa = history.tempC.some(T => T !== c.perTemp[0].tempC);
      if (needsEa && !(isNum(ea) && ea > 0)) return { id, finalPct: null, ea };
      const out = projectModel(id, history, { kRefPerDay: c.perTemp[0].kPerDay, refTempC: c.perTemp[0].tempC, eaKJ: ea, shape: shapeFor(id, shape, c), opts: o });
      return { id, finalPct: out.remainingPct.at(-1), ea, remainingPct: out.remainingPct };
    });
    const finals = runs.map(r => r.finalPct).filter(isNum);
    const spreadPct = finals.length > 1 ? Math.max(...finals) - Math.min(...finals) : 0;

    const chosen = diag.candidates.find(x => x.id === pick) ?? null;
    if (chosen === null) {
      // 呼叫端指定了一條在這批點上配不出來的模型（例如 Šesták–Berggren，它不參加排名）。
      // 這是「算不出來」，不是呼叫端傳錯型別，所以回「空」並說清楚，不 throw
      missing.push(`ctx.model＝${pick} 在這批點上的速率常數`);
      assumptions.push(NOTE_NO_SOLUTION_PRIOR);
      return freeze({
        ...result(KIND, { assay: blankEndpoint(history, bi(
          `呼叫端指定走 ${pick}：${MODELS[pick].name.zh}，但這一條在你的固態試驗表上配不出正的斜率`
          + (CANDIDATE_IDS.includes(pick) ? '' : `，而且它不參加擬合排名（${MODELS[pick].meaning.zh}）`)
          + `，所以這一條留空。配得起來的是 ${diag.candidates.map(c => c.id).join('、')}。`,
          `The caller asked for ${pick}, ${MODELS[pick].name.en}, but that form gives no positive slope on your table for the solid`
          + (CANDIDATE_IDS.includes(pick) ? '' : ', and it takes no part in the ranking of fits')
          + `, so this row is left empty. The forms that do fit are ${diag.candidates.map(c => c.id).join(', ')}.`)) },
        { assumptions, missing }),
        extra: freeze({ source: 'table', diagnosis: diag, model: null, tied: diag.tied, spreadPct: null, candidates: diag.candidates }),
      });
    }
    const needsEa = history.tempC.some(T => T !== chosen.perTemp[0].tempC);
    if (needsEa && !(isNum(eaFromTable) && eaFromTable > 0)) {
      missing.push('固態試驗表的第二個溫度（活化能估不出來）');
      assumptions.push(NOTE_NO_SOLUTION_PRIOR);
      return freeze({
        ...result(KIND, { assay: blankEndpoint(history, bi(
          `這一趟走過 ${sig(Math.min(...history.tempC), 4)} 到 ${sig(Math.max(...history.tempC), 4)} °C，你的固態試驗表只有 ${chosen.perTemp.length} 個溫度（${chosen.perTemp.map(x => sig(x.tempC, 4)).join('、')} °C），活化能估不出來，所以換不到這一趟的溫度。不借溶液那一邊的活化能：那是水溶液的數字。`,
          `This run spans ${sig(Math.min(...history.tempC), 4)} to ${sig(Math.max(...history.tempC), 4)} degC while your table for the solid holds only ${chosen.perTemp.length} temperature(s) (${chosen.perTemp.map(x => sig(x.tempC, 4)).join(', ')} degC), so no activation energy can be estimated and the rate cannot be carried to the temperatures of this run. The activation energy from the solution side is not borrowed: that is a figure for an aqueous solution.`)) },
        { assumptions, missing }),
        extra: freeze({ source: 'table', diagnosis: diag, model: pick, tied: diag.tied, spreadPct: null, candidates: diag.candidates }),
      });
    }

    const out = projectModel(pick, history, { kRefPerDay: chosen.perTemp[0].kPerDay, refTempC: chosen.perTemp[0].tempC, eaKJ: eaFromTable, shape: shapeFor(pick, shape, chosen), opts: o });
    if (diag.tied.length > 1) assumptions.push(NOTE_AMBIGUITY);
    if (ctx.model) {
      assumptions.push(bi(`模型是呼叫端指定的 ${pick}：${MODELS[pick].name.zh}，不是擬合選出來的（擬合選的是 ${diag.best.id}）。`,
        `The model is ${pick}, ${MODELS[pick].name.en}, as specified by the caller rather than chosen by the fit, which selected ${diag.best.id}.`));
    }
    if (out.extrapolated.length) {
      assumptions.push(bi(`速率是 ${sig(chosen.perTemp[0].tempC, 4)} °C 量到的，這一趟走過 ${sig(Math.min(...history.tempC), 4)} 到 ${sig(Math.max(...history.tempC), 4)} °C；不在那個溫度的每一格都是用活化能 ${sig(eaFromTable, 4)} kJ/mol 外推的，不是量到的。`,
        `The rate was measured at ${sig(chosen.perTemp[0].tempC, 4)} degC and this run spans ${sig(Math.min(...history.tempC), 4)} to ${sig(Math.max(...history.tempC), 4)} degC; every interval away from that temperature is extrapolated with an activation energy of ${sig(eaFromTable, 4)} kJ/mol rather than measured.`));
    }

    // 分不出來：並列的幾條在這一趟結束時差太多，就不給數字
    if (diag.tied.length > 1 && spreadPct > o.spreadLimitPct) {
      const rows = runs.filter(r => isNum(r.finalPct)).sort((a, b) => b.finalPct - a.finalPct);
      return freeze({
        ...result(KIND, { assay: blankEndpoint(history, bi(
          `分不出來，所以這一條留空：${diag.tied.length} 條模型在你量到的那一段並列（R² 都在 ${sig(diag.best.r2, 5)} 的 ${o.tieWindowR2} 以內），`
          + `但推到第 ${sig(lastDay, 4)} 天各自給 ${rows.map(r => `${r.id} ${sig(r.finalPct, 4)}%`).join('、')}，差了 ${sig(spreadPct, 3)} 個百分點，超過 ${o.spreadLimitPct} 個百分點。`
          + `挑一條填進去會讓看的人以為那是量出來的。${NOTE_AMBIGUITY.zh}`
          + `要把它們分開只有兩條路：量到更高的轉化度（各條模型在 α 大的時候才分得開），或者用獨立的證據定機制——`
          + `尼氯沙胺那一篇就是靠同步輻射粉末繞射，不是靠擬合。`,
          `This row is left empty because the models cannot be told apart: ${diag.tied.length} of them are tied over the range you measured, with every R-squared within ${o.tieWindowR2} of ${sig(diag.best.r2, 5)}, `
          + `yet carried to day ${sig(lastDay, 4)} they give ${rows.map(r => `${r.id} ${sig(r.finalPct, 4)}%`).join(', ')}, a spread of ${sig(spreadPct, 3)} percentage points against a limit of ${o.spreadLimitPct}. `
          + `Filling in one of them would read as a measurement. ${NOTE_AMBIGUITY.en} `
          + `There are only two ways to separate them: measure to a higher conversion, where the forms do diverge, or settle the mechanism with independent evidence, as the niclosamide paper did with synchrotron powder diffraction rather than with fitting.`)) },
        { assumptions, missing }),
        extra: freeze({ source: 'table', diagnosis: diag, model: null, tied: diag.tied, spreadPct, candidates: diag.candidates, runs: runs.map(r => ({ id: r.id, finalPct: r.finalPct, eaKJ: r.ea })) }),
      });
    }

    const limit = isNum(ctx.limitPct) ? ctx.limitPct : null;
    return freeze({
      ...result(KIND, {
        assay: {
          t: [...history.tDays], y: [...out.remainingPct], grade: '算',
          limit, limitSource: limit === null ? null : (isText(ctx.limitSource) ? ctx.limitSource : '使用者自己填的規格下限'),
          why: bi(
            `照 ${pick}：${MODELS[pick].name.zh}，算出來的——${MODELS[pick].gText}，等溫時 g(α) ＝ k·t。`
            + `速率是你自己的固態試驗表擬合出來的（${chosen.perTemp.reduce((s, x) => s + x.n, 0)} 個量測點、${chosen.perTemp.length} 個溫度）：`
            + `${sig(chosen.perTemp[0].tempC, 4)} °C 下每天 ${sig(chosen.perTemp[0].kPerDay, 3)}，R² ＝ ${sig(chosen.r2, 5)}。`
            + `到第 ${sig(lastDay, 4)} 天剩 ${sig(out.remainingPct.at(-1), 4)}%。`
            + (diag.tied.length > 1 ? `並列的還有 ${diag.tied.filter(x => x !== pick).join('、')}，推到底只差 ${sig(spreadPct, 3)} 個百分點（在 ${o.spreadLimitPct} 以內），所以照最佳那一條給數字，但機制沒有因此定下來。` : '')
            + alphaLine(ctx).zh,
            `Computed with ${pick}, ${MODELS[pick].name.en}: ${MODELS[pick].gTextEn}, where g(alpha) = k t under isothermal conditions. `
            + `The rate is fitted to your own table for the solid (${chosen.perTemp.reduce((s, x) => s + x.n, 0)} measured points at ${chosen.perTemp.length} temperature(s)): `
            + `${sig(chosen.perTemp[0].kPerDay, 3)} per day at ${sig(chosen.perTemp[0].tempC, 4)} degC, with an R-squared of ${sig(chosen.r2, 5)}. `
            + `That leaves ${sig(out.remainingPct.at(-1), 4)}% at day ${sig(lastDay, 4)}.`
            + (diag.tied.length > 1 ? ` ${diag.tied.filter(x => x !== pick).join(', ')} are tied with it, but carried to the end they differ by only ${sig(spreadPct, 3)} percentage points, within the limit of ${o.spreadLimitPct}, so the best-fitting form is used for the figures without the mechanism being settled.` : '')
            + alphaLine(ctx).en,
          ),
          sources: ['使用者自己填的固態安定性試驗表（不是文獻值）'],
        },
      }, { assumptions, missing }),
      extra: freeze({ source: 'table', diagnosis: diag, model: pick, tied: diag.tied, spreadPct, candidates: diag.candidates, alpha: out.alpha }),
    });
  }

  // ── 二、退到資料檔的類別參數 ──
  const refTempC = isNum(ctx.refTempC) ? ctx.refTempC : null;
  const pick = ctx.model ?? null;
  const sources = (Array.isArray(ctx.prior?.sources) ? ctx.prior.sources : []).map(s => (typeof s === 'string' ? s : s?.text)).filter(isText);
  // 缺什麼：id 進 missing（機器讀的），zh／en 進 why（人讀的）。
  // 這裡不可以把中文塞進英文那一句——result() 會擋，而且擋得對
  const short = [];
  const lack = (id, zh, en) => short.push({ id, zh, en });
  if (pick === null) lack('ctx.model', 'ctx.model（要算哪一條 f(α)）', 'ctx.model, which says which f(alpha) to use');
  if (p.kRefPerDay === null) lack('kRefPerDay', 'kRefPerDay（參考溫度下的速率常數）', 'kRefPerDay, the rate constant at the reference temperature');
  if (refTempC === null) lack('refTempC', 'refTempC（速率常數是在幾度量的）', 'refTempC, the temperature the rate constant was measured at');
  if (pick !== null && MODELS[pick]?.needs) MODELS[pick].needs.forEach(k => {
    if (k === 'alpha0' && !isNum(alpha0)) lack('alpha0', 'alpha0（起始轉化度）', 'alpha0, the starting conversion');
    if (k.startsWith('sb.') && !isNum(shape.sb?.[k.slice(3)])) lack(`ctx.sb.${k.slice(3)}`, `ctx.sb.${k.slice(3)}（Šesták–Berggren 的指數）`, `ctx.sb.${k.slice(3)}, one of the Sestak-Berggren exponents`);
  });
  const needsEa = refTempC !== null && history.tempC.some(T => T !== refTempC);
  if (needsEa && p.eaKJ === null) lack('eaKJ', 'eaKJ（換溫度要用的活化能）', 'eaKJ, the activation energy needed to move between temperatures');

  assumptions.push(NOTE_NO_SOLUTION_PRIOR);
  if (short.length) {
    missing.push(...short.map(x => x.id));
    return freeze({
      ...result(KIND, { assay: blankEndpoint(history, bi(
        `固態的剩餘含量沒有算：沒有這個固體自己的試驗表（ctx.table），退到類別參數又缺 ${short.map(x => x.zh).join('、')}。`
        + `公開文獻裡查不到任何一個藥在 25 °C 固態、用 g(α) ＝ k·t 形式報出來的參考速率常數（查過哪裡寫在 dev/補數/K4-findings.json），`
        + `所以這幾格是 null、不是 0。${NOTE_NO_SOLUTION_PRIOR.zh}`,
        `No remaining content is projected for the solid: there is no table for this solid itself (ctx.table), and the fallback to class parameters is missing ${short.map(x => x.en).join('; ')}. `
        + `No reference rate constant for any drug in the solid state at 25 degC, reported in the g(alpha) = k t form, was found in the public literature (the searches are recorded in this round's findings file under dev/), `
        + `so these cells are null rather than zero. ${NOTE_NO_SOLUTION_PRIOR.en}`)) },
      { assumptions, missing }),
      extra: freeze({ source: 'prior', diagnosis: null, model: pick, tied: [], spreadPct: null, candidates: [] }),
    });
  }

  const out = projectModel(pick, history, { kRefPerDay: p.kRefPerDay, refTempC, eaKJ: p.eaKJ, shape, opts: o });
  if (out.extrapolated.length) {
    assumptions.push(bi(`類別參數是 ${sig(refTempC, 4)} °C 的，這一趟走過 ${sig(Math.min(...history.tempC), 4)} 到 ${sig(Math.max(...history.tempC), 4)} °C；不在那個溫度的每一格都是用活化能 ${sig(p.eaKJ, 4)} kJ/mol 外推的。`,
      `The class parameters are for ${sig(refTempC, 4)} degC and this run spans ${sig(Math.min(...history.tempC), 4)} to ${sig(Math.max(...history.tempC), 4)} degC; every interval away from that temperature is extrapolated with an activation energy of ${sig(p.eaKJ, 4)} kJ/mol.`));
  }
  const limit = isNum(ctx.limitPct) ? ctx.limitPct : null;
  return freeze({
    ...result(KIND, {
      assay: {
        t: [...history.tDays], y: [...out.remainingPct], grade: '理',
        limit, limitSource: limit === null ? null : (isText(ctx.limitSource) ? ctx.limitSource : '使用者自己填的規格下限'),
        why: bi(
          `照 ${pick}：${MODELS[pick].name.zh}，與類別參數算——${MODELS[pick].gText}，等溫時 g(α) ＝ k·t，`
          + `${sig(refTempC, 4)} °C 下每天 ${sig(p.kRefPerDay, 3)}，到第 ${sig(lastDay, 4)} 天剩 ${sig(out.remainingPct.at(-1), 4)}%。`
          + `這是類別文獻值推的，不是這個固體量到的。`
          + alphaLine(ctx).zh,
          `Computed with ${pick}, ${MODELS[pick].name.en}, and the class parameters: ${MODELS[pick].gTextEn}, where g(alpha) = k t under isothermal conditions. `
          + `${sig(p.kRefPerDay, 3)} per day at ${sig(refTempC, 4)} degC, leaving ${sig(out.remainingPct.at(-1), 4)}% at day ${sig(lastDay, 4)}. `
          + `This is projected from published figures for the class, not measured on this solid.`
          + alphaLine(ctx).en),
        sources,
      },
    }, { assumptions, missing: [] }),
    extra: freeze({ source: 'prior', diagnosis: null, model: pick, tied: [], spreadPct: null, candidates: [], alpha: out.alpha }),
  });
}

/** 從擬合結果估活化能：同一條模型在兩個以上的溫度都有 k 時，ln k 對 1/T 回歸。只有一個溫度就回 null */
export function activationFrom(diag, id) {
  need(isObj(diag) && Array.isArray(diag.candidates), 'activationFrom：第一個參數要是 identify() 的回傳值');
  const c = diag.candidates.find(x => x.id === id);
  if (!c || c.perTemp.length < 2) return null;
  const xs = c.perTemp.map(p => 1 / (p.tempC + 273.15)), ys = c.perTemp.map(p => Math.log(p.kPerDay));
  const n = xs.length, mx = xs.reduce((s, v) => s + v, 0) / n, my = ys.reduce((s, v) => s + v, 0) / n;
  const sxx = xs.reduce((s, v) => s + (v - mx) ** 2, 0);
  if (!(sxx > 0)) return null;
  const slope = xs.reduce((s, v, i) => s + (v - mx) * (ys[i] - my), 0) / sxx;
  const ea = -slope * 8.314 / 1000; // kJ/mol
  return ea > 0 ? ea : null;
}

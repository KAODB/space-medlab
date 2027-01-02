// 可見與次可見微粒這個終點：注射劑的報告多一列「次可見微粒」——藥典上限、這一趟經過幾次結凍解凍、有沒有經過
// 發射與落地的振動、配方裡有哪些已知的微粒來源。**顆數本身多半是空的**，除非使用者填了自己量的基準值。
// 介面照 docs/非一級模型介面.md，回傳用 kinetics.js 的 result() 組。
// 純計算：只 import ./kinetics.js，不碰畫面、不連網、不讀檔；歷程、計畫結果與使用者自己量的數字都由呼叫端傳進來。
//
// 為什麼顆數算不出來：沒有公開的通用方法能從配方推出「每容器幾顆」。顆數取決於容器內壁與封蓋、矽油、灌裝與
// 滅菌製程、蛋白質本身、甚至那一批的環境，每一個產品都不一樣；藥典給的是「上限」與「怎麼量」，不是「怎麼推」。
// 所以這一支預設兩個終點都回「空」，只有使用者填了自己做的應力試驗數據（基準顆數＋每次事件變幾倍）才算得出曲線。
//
// **這一支不准做的事（寫在最前面，因為這幾件最容易被「順手補上」）**：
//   1. **不准訂任何「每次結凍微粒變幾倍」或「振動一次變幾倍」的預設值。** 那種係數只能由使用者從自己的應力試驗
//      填進來（perEvent）。編一個「看起來合理」的倍數，算出來的曲線會長得像算過的，但它只是把一個憑空的數字
//      乘了幾次方——比留空更糟，因為留空看得出來。查不到就是查不到：見 USP788_RULES.gaps 的第一條。
//   2. **不准把聚集體百分比換算成顆數。** 兩者沒有公開的換算關係。src/aggregate.js 只送一個風險旗標過來
//      （extra.riskToParticles），那是旗標不是數字。
//   3. **不准把兩種方法的數字互相換算。** 藥典原文寫明兩種方法量的是不同的特性、不可互換
//      （USP788_RULES.notInterchangeable 有逐字原文）。
//   4. 不改 src/kinetics.js、src/plan.js、src/assay.js、src/aggregate.js、src/disperse.js，也不改其他 D 組的檔。
//
// 結凍那一段為什麼不照 src/disperse.js（A4）的分法：A4 整趟第一格就在 0 °C 以下時回等級「—」（不適用），因為
// 結凍會直接破壞乳劑、後面的油滴大小不能再用那兩條式子推——**結凍是讓它的模型失效的原因**。這一支相反：結凍
// 解凍正是它要數的事件本身，結了冰不會讓這一支不適用（微粒是解凍之後量的）。所以這裡沒有「—」，只有「空」
// （沒有使用者自己的應力試驗數據）與「算」（有）。理由另外寫在 docs/終點-微粒.md。

import { result } from './kinetics.js';

export const KIND = 'particles';

/** 算結凍解凍次數用的冰點（°C）。真的藥水因為溶質會降低凝固點，冰點比 0 °C 低一些，低多少沒有通用數字，見 assumptions */
export const FREEZE_C = 0;

/** 兩種藥典方法的代號。光阻法＝Method 1、顯微鏡法＝Method 2 */
export const METHODS = Object.freeze(['lightObscuration', 'microscopic']);

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`particles：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isText = x => typeof x === 'string' && x.trim() !== '';
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => String(Number(x.toPrecision(n)));

// ── 出處 ──
// 全部是官方文件（藥典調和文件、藥局方、ICH 指引），沒有 PMID：驗的是文件編號、年份與網址，readLevel 是 document。
// 兩篇期刊論文（風險旗標用的）另外掛在 RISK_FLAGS 的 sourceIds 上，那兩筆有 PMID 與 PMC 編號。
//
// 為什麼不是引美國藥典〈788〉的正文：USP–NF 的正文要訂閱，而且 usp.org 擋自動抓取（robots.txt 與 PDF 都回 403）。
// 公開核得回去的是同一套數字的調和正本：三個藥局方（歐洲、日本、美國）把 PDG 的 Q-09 調和文件各自收進
// Ph. Eur. 2.9.19／JP 6.07／USP〈788〉，而 PDG 的調和文件與日本藥局方英文版都由 PMDA 免費公開逐字登載。
export const PARTICLE_SOURCES = freeze({
  pdgQ09: {
    text: '藥局方調和國際會議（PDG）調和文件 Q-09「Particulate Contamination: Sub-visible Particles」'
      + 'Revision 2 – Correction 1，Stage 3B ver. 4，2026 年 11 月（Revision 2 各局簽署日 2025-05-02）；'
      + '日本醫藥品醫療機器綜合機構（PMDA）網站逐字登載',
    url: 'https://www.pmda.go.jp/files/000283856.pdf',
    readLevel: 'document',
  },
  pdgQ09Rev2: {
    text: 'PDG 調和文件 Q-09「Particulate Contamination」Revision 2 簽署本，2025 年 4 月；PMDA 網站逐字登載',
    url: 'https://www.pmda.go.jp/files/000275260.pdf',
    readLevel: 'document',
  },
  jp17: {
    text: '第十七改正日本薬局方（JP XVII）英文版，一般試驗法 6.07「Insoluble Particulate Matter Test for Injections」'
      + '第 151–154 頁；厚生勞働省告示第 64 號，2016-03-07',
    url: 'https://www.pmda.go.jp/files/000217651.pdf',
    readLevel: 'document',
  },
  jp17Visible: {
    text: '第十七改正日本薬局方（JP XVII）英文版，一般試驗法 6.06「Foreign Insoluble Matter Test for Injections」'
      + '第 151 頁；厚生勞働省告示第 64 號，2016-03-07',
    url: 'https://www.pmda.go.jp/files/000217651.pdf',
    readLevel: 'document',
  },
  q4bAnnex3: {
    text: 'ICH Q4B Annex 3「Evaluation and recommendation of pharmacopoeial texts for use in the ICH regions on test '
      + 'for particulate contamination: sub-visible particles general chapter」Step 5，'
      + 'EMA/CHMP/ICH/561176/2007，2008 年 12 月生效（歐洲藥品管理局 2017-06-21 版）',
    url: 'https://www.ema.europa.eu/en/documents/scientific-guideline/ich-guideline-q4b-annex-3-evaluation-and-recommendation-pharmacopoeial-texts-use-ich-regions-test-particulate-contamination-sub-visible-particles-general-chapter-step-5_en.pdf',
    readLevel: 'document',
  },
  jpNotice607: {
    text: 'PMDA 審查管理部「一般試験法「6.07 注射剤の不溶性微粒子試験法」の改正案について」2025 年 6 月',
    url: 'https://www.pmda.go.jp/files/000275289.pdf',
    readLevel: 'document',
  },
  aapsj2010: {
    text: 'AAPS J 2010;12:708-15，doi 10.1208/s12248-010-9233-x（PMID 20953747，PMC2977008，全文）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC2977008/',
    readLevel: 'fulltext',
  },
  pharmres2015: {
    text: 'Pharm Res 2015;32:2877-88，doi 10.1007/s11095-015-1670-x（PMID 25773722，PMC4526581，全文）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC4526581/',
    readLevel: 'fulltext',
  },
});

// ── 藥典上限 ──

/**
 * 注射劑次可見微粒的上限。**這四格的數字不是本模組訂的**，每一格附原文逐字與出處。
 *
 * 代號叫 USP788_RULES 是因為呼叫端照美國藥典的章號找它，但這四個數字是**三個藥局方調和過的同一套**：
 * 歐洲藥典 2.9.19、日本藥局方 6.07、美國藥典〈788〉（見 interchangeability）。
 *
 * 一格的形狀：
 *   testId        藥典裡的試驗代號（1.A／1.B／2.A／2.B）
 *   method        光阻法（lightObscuration，Method 1）或顯微鏡法（microscopic，Method 2）
 *   basis         上限是「每毫升」（perMl）還是「每容器」（perContainer）
 *   ge10／ge25    ≥10 微米與 ≥25 微米的上限；核對不到的格子是 null（現在四格八個數字都核對到了）
 *   reported      調和正本（PDG Q-09 Rev. 2 Corr. 1）逐字怎麼寫的
 *   reportedInForce  現行已收載的藥局方正文（JP XVII 6.07 英文版）逐字怎麼寫的
 *   sourceIds     出處代號，對得上 PARTICLE_SOURCES
 */
const T = (testId, method, basis, ge10, ge25, scope, reported, reportedInForce) => [testId, freeze({
  testId, method, basis, ge10, ge25, scope, reported, reportedInForce,
  sourceIds: ['pdgQ09', 'jp17'], readLevel: 'document',
})];

export const USP788_RULES = freeze({
  what: bi(
    '注射劑次可見微粒的藥典上限，分「光阻法／顯微鏡法」與「標示容量超過／不到 100 毫升」四格。'
    + '數字來自三個藥局方調和過的正本，每一格附原文逐字與出處；本模組沒有訂任何數字。',
    'The pharmacopoeial limits on sub-visible particles in injections, in four cells: light obscuration or microscopic '
    + 'count, against a nominal volume above or below 100 mL. The figures come from the text harmonised between the '
    + 'three pharmacopoeias, each cell carrying the wording it was taken from and its source; none originates here.'),
  methods: [...METHODS],
  boundaryMl: 100,
  tests: freeze(Object.fromEntries([
    T('1.A', 'lightObscuration', 'perMl', 25, 3,
      bi('光阻法；標示容量超過 100 毫升的輸注液或注射液。',
        'Light obscuration; preparations for infusion or injection in units with a nominal volume of more than 100 mL.'),
      'The preparation complies with the test if , in each unit tested, the number of particles present per unit that '
      + 'are 10 µm or larger in size does not exceed 25 per millilitre and the number of particles that are 25 µm or '
      + 'larger in size does not exceed 3 per millilitre.',
      'The preparation complies with the test if the average number of particles present in the units tested does not '
      + 'exceed 25 per milliliter equal to or greater than 10 µm and does not exceed 3 per milliliter equal to or '
      + 'greater than 25 µm.'),
    T('1.B', 'lightObscuration', 'perContainer', 6000, 600,
      bi('光阻法；標示容量不到 100 毫升的輸注液或注射液。',
        'Light obscuration; preparations for infusion or injection in units with a nominal volume of less than 100 mL.'),
      'The preparation complies with the test if, in each unit tested, the number of particles present per unit that '
      + 'are10 µm or larger in size does not exceed 6000 per container and the number of particles that are 25 µm or '
      + 'larger in size and does not exceed 600 per container.',
      'The preparation complies with the test if the average number of particles present in the units tested does not '
      + 'exceed 6000 per container equal to or greater than 10 µm and does not exceed 600 per container equal to or '
      + 'greater than 25 µm.'),
    T('2.A', 'microscopic', 'perMl', 12, 2,
      bi('顯微鏡法；標示容量超過 100 毫升的輸注液或注射液。',
        'Microscopic count; preparations for infusion or injection in units with a nominal volume of more than 100 mL.'),
      'The preparation complies with the test if, in each unit tested, the number of particles present per unit that '
      + 'are10 µm or larger in size does not exceed 12 per millilitre and the number of particles that are 25 µm or '
      + 'larger in size does not exceed 2 per millilitre.',
      'The preparation complies with the test if the average number of particles present in the units tested does not '
      + 'exceed 12 per milliliter equal to or greater than 10 µm and does not exceed 2 per milliliter equal to or '
      + 'greater than 25 µm.'),
    T('2.B', 'microscopic', 'perContainer', 3000, 300,
      bi('顯微鏡法；標示容量不到 100 毫升的輸注液或注射液。',
        'Microscopic count; preparations for infusion or injection in units with a nominal volume of less than 100 mL.'),
      'The preparation complies with the test if, in each unit tested, the number of particles present per unit that '
      + 'are10 µm or larger does not exceed 3000 per container and the number of particles that are 25 µm or larger '
      + 'in size does not exceed 300 per container.',
      'The preparation complies with the test if the average number of particles present in the units tested does not '
      + 'exceed 3000 per container equal to or greater than 10 µm and does not exceed 300 per container equal to or '
      + 'greater than 25 µm.'),
  ])),

  /** 剛好 100 毫升：三個藥局方在這一個容量上沒有調和，而且官方文件明寫「在這個容量不可互換」 */
  atExactly100Ml: freeze({
    pharmEurUsp: '1.B', jp: '1.A',
    reported: 'For preparations supplied in units that contain a nominal volume of 100 mL, apply the criteria of test '
      + '1.A (JP requirements) or those of test 1.B (Ph. Eur. and USP requirements).',
    alsoReported: 'Except for nominal 100-milliliter (mL) parenteral products, the acceptance criteria are '
      + 'interchangeable. At the 100-mL nominal volume, the criteria specified in JP are more stringent than those in '
      + 'the other two pharmacopoeias; therefore, the criteria are not interchangeable at that volume.',
    sourceIds: ['pdgQ09', 'q4bAnnex3'],
    note: bi(
      '剛好 100 毫升的時候，歐洲藥典與美國藥典走「每容器」那一檔（1.B／2.B），日本藥局方走「每毫升」那一檔'
      + '（1.A／2.A，換算成每容器是 2500 與 300 顆，比較嚴）。本模組在這個容量回歐洲藥典與美國藥典那一檔，'
      + '並且把旗標 pharmacopoeiaSplit 設成 true、把日本藥局方那一檔一起放在 extra.limits.alsoApplies——'
      + '不是因為哪一邊比較對，是因為這個終點的單位是「每容器顆數」，而且這裡算的是規格線不是合格判定。',
      'At exactly 100 mL the European and United States pharmacopoeias apply the per-container criterion (1.B/2.B) '
      + 'while the Japanese Pharmacopoeia applies the per-millilitre one (1.A/2.A, which works out at 2500 and 300 per '
      + 'container and is the stricter of the two). This module returns the European and US cell at that volume, sets '
      + 'the pharmacopoeiaSplit flag and carries the Japanese cell alongside it in extra.limits.alsoApplies. That is '
      + 'not a judgement that one is right: it follows from this endpoint being counted per container, and from this '
      + 'being a specification line rather than a compliance decision.'),
  }),

  /** 兩種方法不可互換：**不准**拿一種方法的數字去比另一種方法的上限，也不准互相換算 */
  notInterchangeable: freeze({
    reported: 'Because the procedures measure different characteristics, the results of the Light Obscuration Particle '
      + 'Count Test are not equivalent to those of the Microscopic Particle Count Test and the Method 1 and Method 2 '
      + 'cannot be considered interchangeable.',
    sourceIds: ['pdgQ09'],
  }),

  /** 沒指定方法的時候用光阻法：這不是本模組的偏好，是藥典原文寫的 */
  preferredMethod: freeze({
    method: 'lightObscuration',
    reported: 'It is preferable to use Method 1 when examining the parenteral preparation for sub-visible particles.',
    alsoReported: 'When examining injections and parenteral infusions for sub-visible particles, Method 1 is '
      + 'preferably applied.',
    sourceIds: ['pdgQ09', 'jp17'],
  }),

  /** 三個藥局方收的是同一套數字 */
  interchangeability: freeze({
    chapters: freeze({ phEur: '2.9.19', jp: '6.07', usp: '<788>' }),
    reported: 'Ph.Eur. 20919 Particulate Contamination: Sub-visible Particles, JP 6.07 Insoluble Particulate Matter '
      + 'Test for Injections, and USP <788> Particulate Matter in Injections General Chapter can be used as '
      + 'interchangeable in the ICH regions',
    sourceIds: ['q4bAnnex3'],
  }),

  /** 氣泡：藥典的定義把氣泡排除在「微粒」之外，但光阻法會把氣泡數進去。失重那一段要用到這兩句 */
  bubbles: freeze({
    reportedDefinition: 'Unintended particulate matter in parenteral preparations consists of mobile undissolved '
      + 'substances, other than gas bubbles, that may originate from various sources such as contamination .',
    reportedInterference: 'Similarly, specific precautions during sample preparation and/or the use of the microscopic '
      + 'particle count method may also be required for preparations that produce air or other gas bubbles when drawn '
      + 'into the sensor.',
    reportedUsp: 'light obscuration methods may also count gas bubbles as artifacts, see <1788> Methods for the '
      + 'Determination of Subvisible Particulate Matter',
    sourceIds: ['pdgQ09'],
  }),

  /** 可見異物：藥典的要求是定性的，所以這一支不設數字終點（第 4 步） */
  visible: freeze({
    requirement: bi(
      '可見異物沒有數字終點：藥典的要求是定性的——肉眼在規定的照度與黑白背景下看，注射液必須沒有容易看得出來的'
      + '異物。本模組不替它設一個顆數上限，也不從次可見微粒的顆數推可見異物。',
      'Visible particles carry no numeric endpoint: the pharmacopoeial requirement is qualitative. An injection is '
      + 'inspected by eye against a white and a black background at a specified illuminance and must be free from '
      + 'readily detectable foreign matter. This module attaches no count limit to it and does not project visible '
      + 'particles from the sub-visible count.'),
    reported: 'Injections or vehicles must be free from readily detectable foreign insoluble matters.',
    sourceIds: ['jp17Visible'],
  }),

  /** 本模組自己的解讀，不混進原文 */
  interpretations: [
    bi('把「每毫升」那兩檔換算成「每容器」，是因為終點登記表把 particles10／particles25 的單位訂成「每容器顆數」。'
      + '換算就是乘上標示容量，算式放在 extra.limits.conversion 給人對帳；藥典原文寫的是每毫升，沒有寫每容器。',
      'The two per-millilitre cells are converted to a per-container figure because the endpoint registry fixes the '
      + 'unit of particles10 and particles25 as particles per container. The conversion is a multiplication by the '
      + 'nominal volume and the arithmetic is shown in extra.limits.conversion; the pharmacopoeial text states the '
      + 'criterion per millilitre and not per container.'),
    bi('上限是「批次合格判定」的界線，不是「這一瓶會不會出事」的界線：藥典原文要求統計上站得住的抽樣計畫，'
      + '而且明寫單一批或單一瓶的結果不能外推到沒測過的瓶子。所以這條線在報告上只能當參考線。',
      'The limit is a boundary for a batch compliance decision rather than for whether one vial will be in trouble: '
      + 'the text calls for a statistically sound sampling plan and states that results from one unit or group of '
      + 'units cannot be extrapolated with certainty to untested units. The line is therefore a reference line only.'),
    bi('美國藥典另外寫明可以收得更嚴（依批次數據、臨床安全數據與給藥途徑），也另外列了幾種豁免'
      + '（放射性藥品、沖洗用注射液、標示使用終端過濾器者）。本模組一律回調和那一套上限，不替產品判斷豁免。',
      'The United States Pharmacopeia separately states that more stringent limits may be appropriate for an '
      + 'individual product on the basis of lot data, clinical safety data and route of administration, and lists '
      + 'exemptions (radiopharmaceuticals, irrigating solutions, products labelled for use with a final filter). This '
      + 'module always returns the harmonised limits and does not decide whether a product is exempt.'),
    bi('蛋白質藥品另有專屬章節（美國藥典〈787〉與〈1788〉、日本藥局方原本的 6.17），取樣量與判讀方式不一樣。'
      + '本模組回的是〈788〉那一套，不替蛋白質藥品換一套上限。',
      'Therapeutic protein products have their own chapters (USP <787> and <1788>, and what was JP 6.17), which differ '
      + 'in sample volume and in how the result is read. This module returns the <788> limits and does not substitute '
      + 'a different set for protein products.'),
  ],

  /** 查不到的那幾項。第一條就是整支模組的主旨 */
  gaps: [
    freeze({
      what: bi('「每結凍解凍一次，每容器微粒變幾倍」沒有通用數字。',
        'There is no general figure for how many times the particle count per container rises per freeze-thaw cycle.'),
      gapKind: 'notFound',
      why: bi(
        '公開文獻有的是一個一個產品在特定配方、特定容器、特定降溫速率下量到的結果，沒有可以套到別的配方的係數；'
        + '藥典給的是上限與量法，不是預測法。所以 perEvent 只能由使用者從自己的應力試驗填進來，'
        + '本模組不內建任何倍數。',
        'What the public literature holds is measurements on individual products at a particular formulation, '
        + 'container and cooling rate, not a coefficient that transfers to another formulation; and the pharmacopoeia '
        + 'gives a limit and a method of measurement, not a method of prediction. perEvent therefore has to come from '
        + 'the user\u2019s own stress testing and this module builds in no factor at all.'),
      evidence: [],
    }),
    freeze({
      what: bi('發射與落地的振動讓每容器微粒變幾倍，沒有通用數字。',
        'There is no general figure for how many times launch and landing vibration raise the particle count.'),
      gapKind: 'notFound',
      why: bi('跟結凍那一條同一個理由。振動的量級（振動譜、持續多久）每一種載具不一樣，'
        + '跟配方的交互作用也沒有公開的通用關係。',
        'For the same reason as the freeze-thaw entry. The magnitude of the vibration (its spectrum and duration) '
        + 'differs by launch vehicle, and no general public relationship between it and a formulation was found.'),
      evidence: [],
    }),
    freeze({
      what: bi('在軌量到的次可見微粒顆數，沒有查到。',
        'No sub-visible particle counts measured in orbit were found.'),
      gapKind: 'notFound',
      why: bi('沒有查到在太空站上照藥典方法量注射劑微粒顆數的公開數據，所以失重對顆數的影響在這裡只寫成假設，'
        + '不寫成定論。沒把握公開資料是不是真的沒有，所以標 notFound 不標 unmeasured。',
        'No public data were found for sub-visible particle counts measured on a space station by a pharmacopoeial '
        + 'method, so the effect of weightlessness on the count is recorded here as an assumption and not as a '
        + 'conclusion. Whether the public record truly holds none was not established, so this is marked notFound '
        + 'rather than unmeasured.'),
      evidence: [],
    }),
  ],

  /** 核對到的是哪一版，以及沒有核對到什麼 */
  asOf: bi(
    '四格八個數字核對到兩個版本的調和正本（PDG Q-09 Revision 2，2025-05-02 各局簽署；Revision 2 – Correction 1，'
    + '2026 年 11 月）與一版已經收載的藥局方正文（第十七改正日本薬局方 6.07 英文版，2016-03-07 告示），'
    + '三者的八個數字一字不差；Correction 1 列出的修正項目在判定那一段只有把 content 改成 volume，沒有動數字。'
    + '**沒有核對到的是美國藥典〈788〉與歐洲藥典 2.9.19 的正文本身**：USP–NF 與歐洲藥典的正文要付費，'
    + '而且 usp.org 擋自動抓取。所以「現行版的美國藥典這一格是不是還是這個數字」這一題，'
    + '這裡是靠 ICH Q4B Annex 3 宣告三本可互換、加上調和正本推的，不是直接看到的。',
    'The eight figures in the four cells were checked against two generations of the harmonised text (PDG Q-09 '
    + 'Revision 2, signed by each pharmacopoeia on 2 May 2025, and Revision 2 - Correction 1 of November 2026) and '
    + 'against one pharmacopoeial text as published (the English Japanese Pharmacopoeia XVII, chapter 6.07, notified '
    + '7 March 2016); all three carry the same eight figures word for word, and the corrections listed in Correction 1 '
    + 'touch the evaluation sections only to replace "content" with "volume", leaving the figures alone. What was not '
    + 'checked is the text of USP <788> and Ph. Eur. 2.9.19 themselves: both are behind a paywall and usp.org refuses '
    + 'automated requests. Whether the current United States Pharmacopeia still carries these figures is therefore '
    + 'inferred from the ICH Q4B Annex 3 declaration of interchangeability together with the harmonised text, rather '
    + 'than seen directly.'),
});

// ── 已知的微粒來源（風險旗標） ──

/**
 * 呼叫端可以傳進來的旗標。每一條只說「這是什麼、公開文獻量到什麼」，**不附任何「會多幾顆」的數字**——
 * 那種通用換算不存在（見 USP788_RULES.gaps）。旗標就是旗標。
 *
 * 認不得的旗標代號不會被擋掉：原樣留在 extra.riskFlags 並標 known: false，呼叫端自己知道那是什麼。
 */
export const RISK_FLAGS = freeze({
  siliconeOil: {
    id: 'siliconeOil',
    name: bi('矽油', 'Silicone oil'),
    what: bi('預充填針筒內壁的潤滑矽油會剝落成油滴，被光阻法數成微粒。',
      'The silicone oil lubricating the barrel of a prefilled syringe sheds as droplets that a light obscuration '
      + 'counter registers as particles.'),
    reported: 'Silicon oil was demonstrated to contribute significantly to the particle counts observed in pre-filled syringes.',
    sourceIds: ['aapsj2010'],
    readLevel: 'fulltext',
  },
  polysorbate: {
    id: 'polysorbate',
    name: bi('聚山梨醇酯', 'Polysorbate'),
    what: bi('聚山梨醇酯水解出來的脂肪酸會析出成不溶性微粒，放得越久越明顯。',
      'The fatty acids released when polysorbate hydrolyses come out of solution as insoluble particles, and the '
      + 'longer the storage the more of them there are.'),
    reported: 'Most of the subvisible particles identified were comprised of mixtures of fatty acids with no '
      + 'observable signal from fatty acid esters consistent with hydrolysis being the predominant degradation '
      + 'mechanism leading to particulate formation under these storage conditions.',
    sourceIds: ['pharmres2015'],
    readLevel: 'fulltext',
  },
  aggregate: {
    id: 'aggregate',
    name: bi('聚集體偏高', 'High aggregate content'),
    what: bi('聚集體那一支（src/aggregate.js）的 extra.riskToParticles 是 true，也就是整趟最高的聚集體百分比'
      + '超過它的規格上限一半。**這只說明輸入長什麼樣，不是在說顆數會變多少**：聚集體百分比與每容器顆數'
      + '沒有公開的換算關係。',
      'The aggregate endpoint (src/aggregate.js) reported extra.riskToParticles as true, meaning the peak aggregate '
      + 'percentage over the run exceeded half of its specification limit. That states what the input looks like and '
      + 'not by how much the count will rise: no public conversion exists between aggregate percentage and particles '
      + 'per container.'),
    reported: 'This chapter addresses subvisible particles, including extrinsic (e.g., foreign material like '
      + 'cellulose), intrinsic (e.g., manufacturing residues or instability-related particles), and inherent (e.g., '
      + 'API or formulation components).',
    sourceIds: ['pdgQ09'],
    readLevel: 'document',
  },
});

// ── 哪一格上限適用 ──

/**
 * 這個容量與這個方法落在藥典的哪一格。
 *
 * @param containerMl 標示容量（毫升），大於 0；null ＝ 沒填，回 null（分不出是哪一檔，不是沒有上限）
 * @param method      METHODS 之一
 * @returns null 或 { testId, method, basis, ge10, ge25, perContainer, conversion, pharmacopoeiaSplit, alsoApplies, source }
 *          perContainer 的兩格是換算成「每容器顆數」之後的上限（basis 是 perMl 時乘上標示容量）。
 */
export function limitsFor({ containerMl = null, method = 'lightObscuration' } = {}) {
  need(METHODS.includes(method), `limitsFor：method 只能是 ${METHODS.join(' 或 ')}，收到 ${JSON.stringify(method)}`);
  need(containerMl === null || (isNum(containerMl) && containerMl > 0),
    `limitsFor：containerMl 要是大於 0 的數字（毫升）或 null，收到 ${containerMl}`);
  if (containerMl === null) return null;

  const { boundaryMl, tests, atExactly100Ml } = USP788_RULES;
  const big = method === 'lightObscuration' ? '1.A' : '2.A';   // 每毫升那一檔
  const small = method === 'lightObscuration' ? '1.B' : '2.B'; // 每容器那一檔
  const split = containerMl === boundaryMl;
  const pick = containerMl > boundaryMl ? big : small;         // 剛好 100 毫升：歐洲藥典與美國藥典那一檔（見 atExactly100Ml）
  const rule = tests[pick];

  const per = g => (g === null ? null : (rule.basis === 'perMl' ? g * containerMl : g));
  const conversion = rule.basis !== 'perMl' ? null : bi(
    `藥典這一檔寫的是每毫升，終點的單位是每容器，所以乘上標示容量：`
    + `≥10 微米 ${rule.ge10} × ${sig(containerMl)} ＝ ${sig(per(rule.ge10))} 顆、`
    + `≥25 微米 ${rule.ge25} × ${sig(containerMl)} ＝ ${sig(per(rule.ge25))} 顆。`,
    `This cell of the pharmacopoeia is written per millilitre and the endpoint is counted per container, so it is `
    + `multiplied by the nominal volume: at 10 µm and above, ${rule.ge10} × ${sig(containerMl)} = ${sig(per(rule.ge10))} `
    + `particles; at 25 µm and above, ${rule.ge25} × ${sig(containerMl)} = ${sig(per(rule.ge25))} particles.`);

  const other = split ? tests[big] : null;
  return freeze({
    testId: rule.testId, method, basis: rule.basis, containerMl,
    ge10: rule.ge10, ge25: rule.ge25,
    perContainer: { ge10: per(rule.ge10), ge25: per(rule.ge25) },
    conversion,
    pharmacopoeiaSplit: split,
    alsoApplies: other === null ? null : {
      testId: other.testId, whose: bi('日本藥局方', 'Japanese Pharmacopoeia'), basis: other.basis,
      perContainer: { ge10: other.ge10 * containerMl, ge25: other.ge25 * containerMl },
      note: USP788_RULES.atExactly100Ml.note,
    },
    source: PARTICLE_SOURCES[rule.sourceIds[0]].text,
    scope: rule.scope,
  });
}

// ── 這一趟經過了什麼 ──

/**
 * 歷程與計畫結果裡跟微粒有關的事件。**只數事件，不估顆數。**
 *
 * @param history `historyOf()` 或 `constantHistory()` 的回傳值
 * @param sim     `plan.js` 的 `simulate()` 回傳值；null ＝ 沒給計畫，跟計畫有關的那幾格回 null（不是 false）
 *
 * `freezeThawCycles` 數的是「溫度由上往下穿過冰點、再回到冰點之上」完成幾次。整趟一開始就在冰點以下的話，
 * 那一次往下穿沒有被看到，不算進次數，但 `startedFrozen` 會是 true。
 *
 * 跟計畫有關的那三格為什麼是 null 不是 false：false 等於在說「這一趟沒有發射振動」，沒給計畫的時候我們不知道。
 * 跟 src/aggregate.js 的 riskToParticles 同一個規矩。
 */
export function eventsOf(history, sim = null) {
  need(isObj(history) && Array.isArray(history.tDays) && history.tDays.length >= 1,
    'eventsOf：history 要是 historyOf() 或 constantHistory() 的回傳值');
  need(sim === null || isObj(sim), `eventsOf：sim 要是 simulate() 的回傳值或 null，收到 ${JSON.stringify(sim)}`);
  const { tDays } = history;
  const usedMin = Array.isArray(history.minC) && history.minC.length === tDays.length;
  const temps = usedMin ? history.minC : history.tempC;
  need(Array.isArray(temps) && temps.length === tDays.length && temps.every(isNum),
    `eventsOf：history 的溫度有 ${temps?.length} 點、tDays 有 ${tDays.length} 點，要等長而且都是數字`);

  // 結凍解凍：一次＝往下穿過冰點、再回到冰點之上
  const frozen = temps.map(c => c < FREEZE_C);
  const thawDays = [];
  let armed = false;
  for (let i = 1; i < frozen.length; i++) {
    if (!frozen[i - 1] && frozen[i]) armed = true;            // 往下穿過去
    else if (frozen[i - 1] && !frozen[i] && armed) { thawDays.push(tDays[i]); armed = false; } // 回到冰點之上，算一次
  }

  // 在冰點以下幾天：第 i 格（tDays[i] 到 tDays[i+1]）用結束在第 i+1 點的溫度，照 kinetics.js 檔頭的時間軸約定
  let daysFrozen = 0;
  for (let i = 0; i < tDays.length - 1; i++) if (frozen[i + 1]) daysFrozen += tDays[i + 1] - tDays[i];

  const has = k => (sim === null ? null : Object.hasOwn(sim, k) && isObj(sim[k]));
  const dayOf = (k, field) => (sim !== null && isObj(sim[k]) && isNum(sim[k][field]) ? sim[k][field] : null);
  const launchVibration = has('uplink');
  const returnLanding = has('returnTrip');
  const vibrationEvents = launchVibration === null || returnLanding === null
    ? null : (launchVibration ? 1 : 0) + (returnLanding ? 1 : 0);

  return freeze({
    freezeThawCycles: thawDays.length,
    thawDays: [...thawDays],
    daysFrozen,
    startedFrozen: frozen[0],
    stillFrozenAtEnd: frozen.at(-1),
    minTempC: Math.min(...temps),
    usedMinC: usedMin,
    launchVibration,
    launchDays: dayOf('uplink', 'launchDays'),
    returnLanding,
    landingDays: dayOf('returnTrip', 'landingDays'),
    vibrationEvents,
  });
}

// ── 主函式 ──

const NOTE_FREEZE_POINT = bi(
  `結凍解凍的次數是用 ${FREEZE_C} °C 當冰點數出來的。真的藥水裡有溶質，凝固點比純水低一些（低多少看配方，`
  + '這裡沒有查到可以一體適用的數字），所以在 0 °C 附近來回的歷程，實際結凍次數可能比這裡數的少。',
  `Freeze-thaw cycles are counted against a freezing point of ${FREEZE_C} °C. A real drug solution carries solutes and `
  + 'freezes somewhat below that, by an amount that depends on the formulation and for which no figure applicable to '
  + 'everything was found, so a history that moves back and forth around 0 °C may in fact freeze fewer times than is '
  + 'counted here.');

const NOTE_MKT = bi(
  '歷程沒有逐格最低溫（minC），所以結凍次數是用平均動力學溫度數的。平均動力學溫度是反應速率的等效溫度，'
  + '不是那一格真的碰到的最低溫度，所以會少數到短暫的結凍。',
  'The history carries no per-cell minimum (minC), so the cycles are counted against the mean kinetic temperature. '
  + 'That is an equivalent temperature for a reaction rate and not the lowest temperature actually reached in the '
  + 'cell, so brief excursions below freezing are missed.');

const NOTE_STARTED_FROZEN = bi(
  '整趟第一點就在冰點以下：那一次往下穿過冰點發生在這份歷程開始之前，沒有被數進 freezeThawCycles。'
  + '（這一支不像懸液乳劑那一支會因為結凍而變成「不適用」——結凍解凍正是這裡要數的事件。）',
  'The first point of the run is already below freezing: that descent through the freezing point happened before this '
  + 'history begins and is not counted in freezeThawCycles. Unlike the suspension and emulsion model, this endpoint '
  + 'does not become inapplicable because of freezing: freeze-thaw is the very event it counts.');

const NOTE_METHOD_ASSUMED = bi(
  '沒有指定用哪一種方法量，所以照藥典原文的偏好用光阻法（Method 1）。改成顯微鏡法（Method 2）的話上限會變：'
  + '同一個容量下顯微鏡法的上限比較低，而且兩種方法量的是不同的特性、數字不可互換。',
  'No measurement method was given, so the light obscuration test (Method 1) is used, following the preference stated '
  + 'in the pharmacopoeial text. Switching to the microscopic count (Method 2) changes the limit: at the same volume '
  + 'its limit is lower, and the two methods measure different characteristics so their figures are not interchangeable.');

const NOTE_NO_VOLUME = bi(
  '標示容量（containerMl）沒填，所以沒有上限：藥典的上限分成「超過 100 毫升」與「不到 100 毫升」兩檔，'
  + '而且一檔是每毫升、一檔是每容器，不知道容量就分不出是哪一檔。填一個容量進來就有上限。',
  'The nominal volume (containerMl) was not entered, so there is no limit: the pharmacopoeial limits split at 100 mL '
  + 'and the two sides are written per millilitre and per container respectively, so without the volume neither cell '
  + 'can be selected. Entering a volume is enough to get the limit.');

const NOTE_SPLIT_100 = bi(
  '標示容量剛好 100 毫升：三個藥局方在這一個容量上沒有調和。這裡用的是歐洲藥典與美國藥典那一檔，'
  + '日本藥局方那一檔（比較嚴）放在 extra.limits.alsoApplies。',
  'The nominal volume is exactly 100 mL, the one volume at which the three pharmacopoeias are not harmonised. The '
  + 'European and United States cell is used here and the Japanese one, which is stricter, is carried alongside it in '
  + 'extra.limits.alsoApplies.');

const NOTE_BATCH = bi(
  '藥典的上限是批次合格判定的界線，不是「這一瓶會不會出事」的界線：原文要求統計上站得住的抽樣計畫，'
  + '而且明寫單一批或單一瓶的結果不能外推到沒測過的瓶子。報告上這條線只能當參考線。',
  'The pharmacopoeial limit bounds a batch compliance decision rather than whether one vial will be in trouble: the '
  + 'text calls for a statistically sound sampling plan and states that results from one unit or group of units cannot '
  + 'be extrapolated with certainty to untested units. On a report the line is a reference only.');

const NOTE_MICROGRAVITY = bi(
  '失重的三件事都只寫成假設，沒有當成定論：①微粒不沉降、②氣泡不上浮，這兩條是從史托克斯沉降速度跟重力加速度'
  + '成正比推的（同一條式子在 src/disperse.js 算乳析位移，艙內約 1e-6 g，所以沉降與浮升幾乎停住），'
  + '不是在軌量到的顆數；③氣泡會被光阻法數成微粒——這一條有藥典原文：藥典的「微粒」定義把氣泡排除在外，'
  + '但原文同時寫明會產生氣泡的製劑要改用顯微鏡法或加取樣前處理。在軌照藥典方法量到的顆數，這裡沒有查到。',
  'The three consequences of weightlessness are recorded as assumptions and not as conclusions. That particles do not '
  + 'settle and bubbles do not rise follows from Stokes settling being proportional to the gravitational acceleration '
  + '(the same relation src/disperse.js uses for creaming; in the cabin it is about 1e-6 g, so settling and rise all '
  + 'but stop), and not from any count measured in orbit. That a light obscuration counter registers bubbles as '
  + 'particles does rest on the text: the pharmacopoeial definition of particulate matter excludes gas bubbles, while '
  + 'the same text requires preparations that produce bubbles to be handled by the microscopic method or with extra '
  + 'precautions before sampling. No count measured in orbit by a pharmacopoeial method was found.');

const NOTE_NO_FLAGS = bi(
  '呼叫端沒有傳任何微粒來源旗標。那是「沒有標」，不是「沒有微粒來源」：矽油、聚山梨醇酯這些要呼叫端從配方'
  + '看出來傳進來，這一支不看配方。',
  'The caller passed no particle-source flags. That means none was flagged and not that there is no particle source: '
  + 'silicone oil, polysorbate and the rest have to be read off the formulation by the caller and passed in, as this '
  + 'module does not look at the formulation.');

const NOTE_LANDING_SAME_FACTOR = bi(
  '落地的振動跟發射用同一個 vibrationFactor 乘一次，因為使用者只給一個倍數。兩者的實際差別'
  + '（振動譜與持續時間都不一樣）沒有查到公開數字，所以這裡不替它們分開訂係數——'
  + '要分開的話填兩次、或把落地那一段另外跑一趟。',
  'Landing vibration is multiplied by the same vibrationFactor as launch, because the user supplies a single factor. '
  + 'No public figure was found for how the two actually differ (their spectra and durations are not the same), so no '
  + 'separate coefficient is invented for them here; to separate them, run the landing leg as its own case.');

const NOTE_EVENT_OUTSIDE = bi(
  '有事件發生在這份歷程的最後一點之後，所以曲線上沒有乘到它。計畫結果與歷程是同一次 simulate 算出來的時候'
  + '不會這樣，出現這一句表示呼叫端把對不起來的兩份東西傳進來了：extra.factors 是曲線上真的乘到的次數，'
  + 'extra.events 是這一趟的事件數，兩者不一樣就以 extra.factors 為準。',
  'An event falls after the last point of this history and so is not multiplied into the curve. That does not happen '
  + 'when the mission result and the history come from the same simulate call, so this note means the caller passed in '
  + 'two that do not match: extra.factors holds what the curve actually multiplied and extra.events holds the event '
  + 'count for the run, and where they differ extra.factors is the one that matches the curve.');

const WHY_BLANK = bi(
  '沒有公開的通用方法能從配方推出顆數；要這個產品自己的應力試驗數據。',
  'No generally applicable public method derives a particle count from a formulation; this needs stress-test data for '
  + 'the product itself.');

/**
 * 次可見微粒這兩個終點。
 *
 * @param history     `historyOf()` 或 `constantHistory()` 的回傳值
 * @param sim         `plan.js` 的 `simulate()` 回傳值，用來看有沒有上行與回程；null ＝ 沒給
 * @param containerMl 標示容量（毫升）。沒填就沒有上限，見 NOTE_NO_VOLUME
 * @param method      `'lightObscuration'`（光阻法，預設，藥典原文的偏好）或 `'microscopic'`（顯微鏡法）
 * @param baseline    使用者自己量的每容器顆數 `{ ge10, ge25 }`（0 以上）
 * @param perEvent    使用者自己做的應力試驗得到的倍數 `{ freezeThawFactor, vibrationFactor }`（大於 0）
 * @param riskFlags   呼叫端傳進來的微粒來源旗標（`RISK_FLAGS` 的代號，或任何字串）
 *
 * 回傳標準結果（`particles10`、`particles25` 兩個終點）再多一格 `extra`。
 *
 * **`y` 只有在 `baseline` 與 `perEvent` 都填了、而且事件數都數得出來的時候才算**：
 * 顆數 ＝ 基準 × freezeThawFactor^（到那一天為止完成幾次結凍解凍） × vibrationFactor^（到那一天為止經過幾次振動）。
 * 少任何一項就兩個終點都回 `grade:'空'`、`gapKind:'notFound'`，但 `limit` 照樣有數字——
 * 畫面可以畫那條規格線並說明為什麼沒有曲線。
 */
export function particles({ history, sim = null, containerMl = null, method = null, baseline = null, perEvent = null, riskFlags = [] } = {}) {
  need(isObj(history) && Array.isArray(history.tDays) && history.tDays.length >= 1,
    'particles：history 要是 historyOf() 或 constantHistory() 的回傳值');
  need(method === null || METHODS.includes(method),
    `particles：method 只能是 ${METHODS.join('、')}或 null，收到 ${JSON.stringify(method)}`);
  need(containerMl === null || (isNum(containerMl) && containerMl > 0),
    `particles：containerMl 要是大於 0 的數字（毫升）或 null，收到 ${containerMl}`);
  need(Array.isArray(riskFlags) && riskFlags.every(isText),
    `particles：riskFlags 要是一串旗標代號，收到 ${JSON.stringify(riskFlags)}`);
  checkPair(baseline, 'baseline', ['ge10', 'ge25'], v => v >= 0, '0 以上');
  checkPair(perEvent, 'perEvent', ['freezeThawFactor', 'vibrationFactor'], v => v > 0, '大於 0');

  const t = [...history.tDays];
  const events = eventsOf(history, sim);
  const usedMethod = method ?? USP788_RULES.preferredMethod.method;
  const limits = limitsFor({ containerMl, method: usedMethod });
  const flags = riskFlags.map(id => {
    const known = Object.hasOwn(RISK_FLAGS, id);
    return known ? { ...RISK_FLAGS[id], known: true } : { id, known: false };
  });

  // ── 假設 ──
  const assumptions = [];
  if (method === null) assumptions.push(NOTE_METHOD_ASSUMED);
  if (!events.usedMinC) assumptions.push(NOTE_MKT);
  assumptions.push(NOTE_FREEZE_POINT);
  if (events.startedFrozen) assumptions.push(NOTE_STARTED_FROZEN);
  if (limits === null) assumptions.push(NOTE_NO_VOLUME);
  else {
    if (limits.pharmacopoeiaSplit) assumptions.push(NOTE_SPLIT_100);
    assumptions.push(NOTE_BATCH);
  }
  if (events.returnLanding === true && perEvent !== null) assumptions.push(NOTE_LANDING_SAME_FACTOR);
  if (flags.length === 0) assumptions.push(NOTE_NO_FLAGS);
  assumptions.push(NOTE_MICROGRAVITY);

  // ── 曲線算不算得出來 ──
  const missing = [];
  if (baseline === null) missing.push('baseline');
  if (perEvent === null) missing.push('perEvent');
  if (events.vibrationEvents === null) missing.push('sim');
  const canCompute = missing.length === 0;

  // 每一點乘了幾次：結凍解凍照完成那一刻（解凍回到冰點之上那一點）往後算，振動照發射與落地那一刻往後算
  const ftUpTo = t.map(d => events.thawDays.filter(x => x <= d).length);
  const vibDays = canCompute
    ? [...(events.launchVibration ? [events.launchDays ?? t[0]] : []), ...(events.returnLanding ? [events.landingDays ?? t[0]] : [])]
    : [];
  const vibUpTo = t.map(d => vibDays.filter(x => x <= d).length);
  const mult = i => (perEvent.freezeThawFactor ** ftUpTo[i]) * (perEvent.vibrationFactor ** vibUpTo[i]);
  const curve = key => (canCompute ? t.map((_, i) => baseline[key] * mult(i)) : t.map(() => null));
  // 曲線上真的乘到了幾次。事件落在歷程最後一點之後（計畫與歷程對不起來時會發生）就乘不到，
  // why 要照真的乘到的次數寫，不然說明文字會跟曲線對不上
  const applied = { freezeThaw: ftUpTo.at(-1), vibration: vibUpTo.at(-1) };
  const outside = canCompute && (vibDays.some(d => d > t.at(-1)) || events.thawDays.some(d => d > t.at(-1)));
  if (outside) assumptions.push(NOTE_EVENT_OUTSIDE);

  const sources = [
    ...(limits === null ? [PARTICLE_SOURCES.pdgQ09.text] : [limits.source]),
    ...flags.filter(f => f.known).flatMap(f => f.sourceIds.map(s => PARTICLE_SOURCES[s].text)),
  ].filter((s, i, a) => a.indexOf(s) === i);

  const endpoints = {};
  for (const [id, key] of [['particles10', 'ge10'], ['particles25', 'ge25']]) {
    const limit = limits === null ? null : limits.perContainer[key];
    endpoints[id] = {
      t: [...t], y: curve(key),
      grade: canCompute ? '算' : '空',
      ...(canCompute ? {} : { gapKind: 'notFound' }),
      limit, limitSource: limit === null ? null : limits.source,
      why: whyOf({ id, key, canCompute, baseline, perEvent, events, limits, limit, missing, flags, t, applied }),
      sources: [...sources],
    };
  }

  return freeze({
    ...result(KIND, endpoints, { assumptions, missing }),
    extra: freeze({
      method: usedMethod,
      methodAssumed: method === null,
      containerMl,
      limits,
      events,
      riskFlags: flags,
      baseline: baseline === null ? null : { ...baseline },
      perEvent: perEvent === null ? null : { ...perEvent },
      // 每一格到底乘了什麼：不透明地乘幾次方，等於把使用者的數字變成我們的數字
      factors: canCompute ? {
        freezeThawExponent: applied.freezeThaw,
        vibrationExponent: applied.vibration,
        multiplierAtEnd: mult(t.length - 1),
        eventsOutsideHistory: outside,
      } : null,
      visible: USP788_RULES.visible,
    }),
  });
}

/** baseline 與 perEvent 的形狀：要嘛 null，要嘛兩格都是合格的數字（一格有一格沒有是填錯了，不是沒填） */
function checkPair(v, name, keys, ok, what) {
  if (v === null) return;
  need(isObj(v), `particles：${name} 要是 { ${keys.join(', ')} } 或 null，收到 ${JSON.stringify(v)}`);
  for (const k of keys) need(isNum(v[k]) && ok(v[k]), `particles：${name}.${k} 要是${what}的數字，收到 ${v[k]}`);
  for (const k of Object.keys(v)) need(keys.includes(k), `particles：${name} 沒有 ${k} 這一格，只有 ${keys.join('、')}`);
}

/** 每個終點的 why：算得出來就說清楚乘了什麼（照曲線上真的乘到的次數），算不出來就說清楚缺什麼、規格線是哪一條 */
function whyOf({ id, key, canCompute, baseline, perEvent, events, limits, limit, missing, flags, t, applied }) {
  const um = id === 'particles10' ? 10 : 25;
  const days = sig(t.at(-1), 4);
  const cyc = events.freezeThawCycles;
  const vib = events.vibrationEvents;
  const stress = {
    zh: `這一趟結凍解凍 ${cyc} 次（在冰點以下共 ${sig(events.daysFrozen, 3)} 天）、`
      + `振動 ${vib === null ? '幾次不知道（沒有給計畫結果）' : `${vib} 次`}`
      + `${events.launchVibration === true ? '（含發射）' : ''}${events.returnLanding === true ? '（含落地）' : ''}。`,
    en: ` The run goes through ${cyc} freeze-thaw ${cyc === 1 ? 'cycle' : 'cycles'} (${sig(events.daysFrozen, 3)} days `
      + `below freezing in total) and ${vib === null ? 'an unknown number of vibration events, the mission plan not having been given' : `${vib} vibration ${vib === 1 ? 'event' : 'events'}`}`
      + `${events.launchVibration === true ? ', launch included' : ''}${events.returnLanding === true ? ', landing included' : ''}.`,
  };
  const limitLine = limit === null
    ? { zh: '標示容量沒填，所以沒有藥典上限。', en: ' The nominal volume was not entered, so there is no pharmacopoeial limit.' }
    : {
      zh: `藥典上限（試驗 ${limits.testId}，${limits.method === 'lightObscuration' ? '光阻法' : '顯微鏡法'}）`
        + `是每容器 ${sig(limit)} 顆${limits.basis === 'perMl' ? `（原文寫每毫升 ${limits[key]} 顆，乘上 ${sig(limits.containerMl)} 毫升）` : ''}。`,
      en: ` The pharmacopoeial limit (test ${limits.testId}, ${limits.method === 'lightObscuration' ? 'light obscuration' : 'microscopic count'}) `
        + `is ${sig(limit)} particles per container${limits.basis === 'perMl' ? `, the text stating ${limits[key]} per millilitre and the volume being ${sig(limits.containerMl)} mL` : ''}.`,
    };
  // 認不得的旗標代號是呼叫端自己取的字串，可能有中文：不可以放進 en（why.en 裡不准有中文字），只報個數
  const unknown = flags.filter(f => !f.known).length;
  const knownNames = flags.filter(f => f.known);
  const flagLine = flags.length === 0
    ? { zh: '', en: '' }
    : {
      zh: `配方裡標出來的微粒來源：${flags.map(f => (f.known ? f.name.zh : f.id)).join('、')}（只是旗標，沒有換算成顆數）。`,
      en: ` Particle sources flagged in the formulation: `
        + `${[...knownNames.map(f => f.name.en), ...(unknown ? [`${unknown} this module does not recognise`] : [])].join(', ')}; `
        + 'these are flags only and are not converted into a count.',
    };

  if (!canCompute) {
    return bi(
      `每容器 ≥${um} 微米的顆數算不出來：${WHY_BLANK.zh}`
      + `還缺 ${missing.join('、')}（基準顆數是使用者自己量的，倍數是使用者自己做的應力試驗得到的）。`
      + `${stress.zh}${limitLine.zh}${flagLine.zh}`
      + '這一支不會替倍數填預設值：沒有公開數字能說「結凍一次變幾倍」，填一個就等於把憑空的數字當成量過的。',
      `The number of particles ${um} µm and larger per container cannot be computed: ${WHY_BLANK.en} `
      + `What is still needed: ${missing.join(', ')} (the baseline count is measured by the user and the factors come `
      + `from the user\u2019s own stress testing).${stress.en}${limitLine.en}${flagLine.en}`
      + ' No default factor is supplied here: no public figure says how many times a count rises per freeze-thaw '
      + 'cycle, and supplying one would pass an invented number off as a measured one.');
  }
  const base = baseline[key];
  const final = base * (perEvent.freezeThawFactor ** applied.freezeThaw) * (perEvent.vibrationFactor ** applied.vibration);
  return bi(
    `使用者自己量的基準是每容器 ≥${um} 微米 ${sig(base)} 顆，乘上自己做的應力試驗倍數：`
    + `結凍解凍 ${sig(perEvent.freezeThawFactor, 3)} 倍的 ${applied.freezeThaw} 次方、`
    + `振動 ${sig(perEvent.vibrationFactor, 3)} 倍的 ${applied.vibration} 次方，第 ${days} 天是 ${sig(final)} 顆。`
    + `${stress.zh}${limitLine.zh}${flagLine.zh}`
    + '倍數全部是使用者填的，本模組沒有加任何係數；曲線在每一次事件那一刻往上跳一階，事件之間是平的。',
    `The user\u2019s own baseline is ${sig(base)} particles ${um} µm and larger per container, multiplied by the factors `
    + `from their own stress testing: ${sig(perEvent.freezeThawFactor, 3)} raised to the power of `
    + `${applied.freezeThaw} freeze-thaw cycles and ${sig(perEvent.vibrationFactor, 3)} raised to the power of `
    + `${applied.vibration} vibration events, giving ${sig(final)} at day ${days}.${stress.en}${limitLine.en}${flagLine.en}`
    + ' Every factor was entered by the user and this module adds no coefficient of its own; the curve steps up at each '
    + 'event and is flat between them.');
}

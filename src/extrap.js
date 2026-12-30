// 外推能走多遠：兩點阿瑞尼士擬合出來的數字，到哪裡就不該相信了。
// 純計算：不 import、不碰畫面。只回答「推了多遠、法規允許到哪裡、這個藥的失效機轉是不是一級反應」，不自己改動推估結果。
//
// 為什麼要有這一支：溫度那一軸是拿兩個溫度點擬合一級反應 + 阿瑞尼士方程，外推到任意溫度與任意時間。
// 算術上永遠給得出數字，但模型不知道自己在外推多遠，也不知道外推到哪裡就不該相信了。
// 端到端驗證 23 個真藥時，胰島素放 900 天被算成還剩 89%——算術沒錯，藥學上不可能（原廠仿單寫的是一個月上下）。
//
// 門檻一律照法規原文，不是這裡訂的。出處與原文片語攤在 EXTRAP_RULES 裡給人對帳：
//   ICH Q1A(R2)《Stability Testing of New Drug Substances and Products》Step 4，2003-02-06
//   ICH Q1E《Evaluation for Stability Data》Step 4，2003-02-06
//   ICH Q5C《Stability Testing of Biotechnological/Biological Products》Step 4，1995-11-30
// 查不到明文的地方（例如「溫度可以外插幾度」）就照實說查不到，不編一個好看的數字；
// 本模組自己的解讀另外列在 EXTRAP_RULES.interpretations，不混進原文。

const KINDS = ['protein', 'peptide', 'suspension', 'emulsion', 'liposome', 'smallMolecule', 'unknown'];
const BIOLOGIC = ['protein', 'peptide'];                 // ICH Q1A(R2) §1.2 把這兩類指去 Q5C
const PHYSICAL = ['suspension', 'emulsion', 'liposome']; // 失效在物理相態，含量分析看不到
const DAYS_PER_MONTH = 365.25 / 12;                      // ＝30.4375，跟 data/insulin.json 的 model.daysPerMonth 同一個值
const SIG_CHANGE_PCT = 5;                                // ICH Q1A(R2) §2.2.7.1 第 1 條
const FRIDGE_MAX_C = 8;                                  // ICH Q1A(R2) §2.1.7.2 冷藏＝5 °C ± 3 °C → 上緣 8 °C
const FREEZER_MAX_C = -15;                               // ICH Q1A(R2) §2.1.7.3 冷凍＝−20 °C ± 5 °C → 上緣 −15 °C
const DEEP_FREEZE_C = -20;                               // ICH Q1E §2.5.3「below −20 °C」另案處理
const ICH_MIN_LONG_TERM_MONTHS = 12;                     // ICH Q1A(R2) §2.1.7.1／§2.2.7.1：長期條件送件時至少 12 個月的數據

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`extrap：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const joinBi = (list, zh, en) => bi(list.map(x => x.zh).join(zh), list.map(x => x.en).join(en));
const sig3 = x => String(Number(x.toPrecision(3)));

const Q1A = 'ICH Q1A(R2)，Stability Testing of New Drug Substances and Products，Step 4，2003-02-06';
const Q1E = 'ICH Q1E，Evaluation for Stability Data，Step 4，2003-02-06';
const Q5C = 'ICH Q5C，Stability Testing of Biotechnological/Biological Products，Step 4，1995-11-30';

// 一級反應：每月掉 lossPct% → 月速率常數 → 放 months 個月累積掉多少 %
const kPerMonth = lossPct => -Math.log(1 - lossPct / 100);
const lossAfter = (lossPct, months) => 100 * (1 - Math.exp(-kPerMonth(lossPct) * months));

// ── 法規門檻：一條一條攤開，每條帶原文條號與片語 ──
// factor=null → 上限就是 X + capMonths；否則上限 = min(factor × X, X + capMonths)。X＝長期數據涵蓋的期間。
const LADDER = [
  { id: 'roomTemp.noSigChange.littleChange', factor: 2, capMonths: 12, reachable: false,
    clause: 'ICH Q1E §2.4.1.1',
    quote: 'up to twice, but should not be more than 12 months beyond, the period covered by long-term data',
    when: bi('室溫保存、加速條件沒有顯著變化，而且長期與加速數據都「變化很小、變異很小」',
             'Room-temperature storage, no significant change at the accelerated condition, and both long-term and accelerated data show little or no change and little or no variability'),
    unreachable: bi('這一檔要求「變異很小」。兩個溫度點、一個來源，根本量不到批間變異，所以本模組不發這一檔；最寬只發 §2.4.1.2 那一檔。',
                    'This rung requires little or no variability. Two temperature points from a single source carry no information about batch-to-batch variability, so this module never awards it; the most generous rung it awards is §2.4.1.2.') },
  { id: 'roomTemp.noSigChange', factor: 1.5, capMonths: 6, reachable: true,
    clause: 'ICH Q1E §2.4.1.2',
    quote: 'up to one-and-a-half times, but should not be more than 6 months beyond, the period covered by long-term data',
    when: bi('室溫保存、加速條件沒有顯著變化，但數據有隨時間變化或有變異，而且沒有做統計分析',
             'Room-temperature storage, no significant change at the accelerated condition, but the data show change over time and/or variability and no statistical analysis was performed') },
  { id: 'roomTemp.sigChange.intermediateOk', factor: null, capMonths: 3, reachable: true,
    clause: 'ICH Q1E §2.4.2.1',
    quote: 'up to 3 months beyond the period covered by long-term data',
    when: bi('室溫保存、加速條件有顯著變化，但有做中間條件試驗而且中間條件沒有顯著變化',
             'Room-temperature storage, significant change at the accelerated condition, but intermediate-condition testing was done and showed no significant change') },
  { id: 'sigChange.noIntermediate', factor: 1, capMonths: 0, reachable: true,
    clause: 'ICH Q1E §2.4.2.2（配合 ICH Q1A(R2) §2.2.7.1 要求做中間條件試驗）',
    quote: 'the proposed retest period or shelf life should not exceed the period covered by long-term data',
    when: bi('加速條件有顯著變化，但沒有中間條件的數據。Q1A(R2) §2.2.7.1 規定這時候「應該」做中間條件試驗；沒做就沒有走到 §2.4.2.1 的資格，只能照 §2.4.2.2 不外推。',
             'Significant change at the accelerated condition with no intermediate-condition data. Q1A(R2) §2.2.7.1 requires intermediate testing in this situation; without it the §2.4.2.1 branch is not available, leaving §2.4.2.2: no extrapolation.') },
  { id: 'refrigerated.noSigChange.littleChange', factor: 1.5, capMonths: 6, reachable: false,
    clause: 'ICH Q1E §2.5.1.1',
    quote: 'up to one-and-a-half times, but should not be more than 6 months beyond, the period covered by long-term data normally without the support of statistical analysis',
    when: bi('冷藏保存、加速條件沒有顯著變化，而且長期與加速數據都「變化很小、變異很小」',
             'Refrigerated storage, no significant change at the accelerated condition, and both long-term and accelerated data show little change over time and little variability'),
    unreachable: bi('同 §2.4.1.1：兩個點量不到變異，不發這一檔。', 'As with §2.4.1.1: two points carry no variability information, so this rung is not awarded.') },
  { id: 'refrigerated.noSigChange', factor: null, capMonths: 3, reachable: true,
    clause: 'ICH Q1E §2.5.1.1',
    quote: 'up to 3 months beyond the period covered by long-term data',
    when: bi('冷藏保存、加速條件沒有顯著變化，但數據有隨時間變化或有變異，而且沒有做統計分析',
             'Refrigerated storage, no significant change at the accelerated condition, but the data show change over time and/or variability and no statistical analysis was performed') },
  { id: 'refrigerated.sigChange', factor: 1, capMonths: 0, reachable: true,
    clause: 'ICH Q1E §2.5.1.2',
    quote: 'Extrapolation is not considered appropriate',
    when: bi('冷藏保存，而且加速條件有顯著變化', 'Refrigerated storage with significant change at the accelerated condition') },
  { id: 'freezer', factor: 1, capMonths: 0, reachable: true,
    clause: 'ICH Q1E §2.5.2',
    quote: 'the retest period or shelf life should be based on long-term data',
    when: bi('冷凍保存（−20 °C ± 5 °C 一帶）', 'Freezer storage (around −20 °C ± 5 °C)') },
  { id: 'belowFreezer', factor: 1, capMonths: 0, reachable: true,
    clause: 'ICH Q1E §2.5.3',
    quote: 'should be based on long-term data and should be assessed on a case-by-case basis',
    when: bi('保存溫度低於 −20 °C', 'Storage below −20 °C') },
  // Q1E 整套梯子是寫給「送件時長期數據至少 12 個月」的情境的（Q1A(R2) §2.1.7.1／§2.2.7.1 的表）。
  // X 比 12 個月短的時候，那幾檔加法式的上限（X+3、X+6）會變得不成比例：X＝1 個月時 X+3 等於 4X。
  // 連 ICH 要求的最低數據量都還沒到，就引用不了它的外推寬限，所以這時候一律壓回 X 本身。
  { id: 'belowMinimumData', factor: 1, capMonths: 0, reachable: true,
    clause: 'ICH Q1A(R2) §2.1.7.1 與 §2.2.7.1（儲存條件表）',
    quote: 'Minimum time period covered by data at submission',
    when: bi('長期數據涵蓋的期間不到 12 個月。那張表規定長期條件送件時至少要 12 個月的數據，Q1E 的上限梯子是架在這個前提上的；數據比這還短，就還沒到可以引用那套寬限的門口。',
             'The long-term data cover less than 12 months. That table sets 12 months of long-term data at submission as the minimum, and the Q1E ceiling ladder is built on that premise; data shorter than this have not yet reached the point where those allowances can be invoked.') },
  { id: 'biologic', factor: 1, capMonths: 0, reachable: true,
    clause: 'ICH Q5C §6.3',
    quote: 'the expiration dating should be based on real-time/real-temperature data',
    when: bi('蛋白質或胜肽類。ICH Q1A(R2) §1.2 把這一類指去 Q5C；Q5C §6.3 寫明有效期間要以實時實溫數據為準，加速數據只是支持性資料（useful support data），不能拿來定有效期間。',
             'Proteins and polypeptides. ICH Q1A(R2) §1.2 refers this class to Q5C, and Q5C §6.3 states that the expiration dating is to be based on real-time/real-temperature data; accelerated data are useful support data only and cannot establish the dating period.') },
];

const RULE = Object.fromEntries(LADDER.map(r => [r.id, r]));
const ceilingOf = (rule, x) => (rule.factor === null ? x + rule.capMonths : Math.min(rule.factor * x, x + rule.capMonths));

// ── 失效機轉：這個藥的失效有沒有可能不是一級反應 ──
const MECHANISM = {
  biologic: {
    level: 'high', firstOrderLikely: false, direction: 'optimistic',
    mechanisms: [bi('聚集（aggregation）', 'aggregation'), bi('去醯胺化（deamidation）', 'deamidation'),
                 bi('氧化（oxidation）', 'oxidation'), bi('蛋白水解（proteolysis）', 'proteolysis')],
    clause: 'ICH Q5C 詞彙表「Degradation Product」與 §7.2（Frequency of Testing）',
    quote: 'degradation of biotechnological/biological products may not be governed by the same factors during different intervals of a long storage period',
    why: bi('蛋白質與胜肽的失效不只有化學降解。Q5C 詞彙表把聚集、去醯胺化、氧化、蛋白水解並列為降解途徑，§7.2 又寫明長期保存的不同時段「可能不是由同一組因素主導」——這正好推翻 Q1E §2.3 外推所依賴的前提（同一個變化型態會延續下去）。聚集這一類有誘導期：在擬合用的那段時間幾乎不貢獻流失，之後才加速，所以只拿前段擬合出來的一級反應，必然低估後段的流失、把剩餘含量算得偏高。另外聚集對機械擾動敏感，微重力下的對流行為跟地面不同，這一層模型裡完全沒有。',
            'Proteins and polypeptides do not fail by chemical degradation alone. The Q5C glossary lists aggregation, deamidation, oxidation and proteolysis side by side as degradation routes, and §7.2 states that different intervals of a long storage period may not be governed by the same factors — which is exactly the premise Q1E §2.3 extrapolation rests on (that the same change pattern continues). Aggregation has an induction period: it contributes almost nothing during the window used for the fit and accelerates later, so a first-order law fitted to the early window must under-predict the later loss and over-state the remaining content. Aggregation is also sensitive to mechanical disturbance, and convection under microgravity differs from that on the ground; none of that is in the model.'),
  },
  physical: {
    level: 'high', firstOrderLikely: false, direction: 'optimistic',
    mechanisms: [bi('相分離（phase separation）', 'phase separation'), bi('再懸浮性變差（resuspendibility）', 'loss of resuspendibility'),
                 bi('結塊（caking）', 'caking')],
    clause: 'ICH Q1A(R2) §2.2.7.1 第 3 條與 ICH Q1E §2.4.2 的註',
    quote: 'if phase separation of a semi-solid dosage form occurs at the accelerated condition, testing at the intermediate condition should be performed',
    why: bi('懸液、乳劑、脂質體的失效在物理相態，不在分子含量：Q1A(R2) §2.2.7.1 把相分離、再懸浮性、結塊列成跟含量並列的顯著變化判準，Q1E §2.4.2 更明文規定相分離就要做中間條件試驗。含量分析量不到這些，所以兩點擬合算出來的剩餘含量就算是對的，也不代表這瓶藥還能用，方向同樣偏樂觀。',
            'Suspensions, emulsions and liposomes fail in their physical state, not in molecular content: Q1A(R2) §2.2.7.1 lists phase separation, resuspendibility and caking as significant-change criteria alongside assay, and Q1E §2.4.2 explicitly calls for intermediate-condition testing once phase separation occurs. An assay cannot see any of this, so even a correct remaining-content figure from the two-point fit does not mean the vial is still usable; the error again runs optimistic.'),
  },
  smallMolecule: {
    level: 'low', firstOrderLikely: true, direction: null, mechanisms: [],
    clause: 'ICH Q1E §2.1',
    quote: 'can be assumed to follow zero-order kinetics during long-term storage',
    why: bi('小分子的含量這類量化化學性質，Q1E §2.1 說可以假設在長期保存期間照零級動力學走，所以用一級反應擬合、照阿瑞尼士外推，前提大致站得住。這只是說「動力學形式大致合理」，不是說外推多遠都可信——能走多遠仍然由上面的時間上限決定。',
            'For quantitative chemical attributes such as assay of a small molecule, Q1E §2.1 says zero-order kinetics may be assumed during long-term storage, so fitting a first-order law and extrapolating through the Arrhenius equation rests on a broadly defensible premise. That speaks only to the form of the kinetics, not to how far the extrapolation may run: the reach is still governed by the time ceiling above.'),
  },
  unknown: {
    level: 'unknown', firstOrderLikely: null, direction: null, mechanisms: [],
    clause: 'ICH Q1A(R2) §2.2.9',
    quote: 'This justification should be based on what is known about the mechanisms of degradation',
    why: bi('沒有告訴這一支劑型是哪一類，所以這一題回答不知道，不是回答「風險低」。Q1A(R2) §2.2.9 把「對降解機轉的了解」列成外推的正當性依據之一，這一項現在是空的。',
            'The dosage-form class was not supplied, so this question is answered as unknown, not as low risk. Q1A(R2) §2.2.9 lists knowledge of the degradation mechanism as one of the grounds that justify extrapolation, and that ground is currently empty.'),
  },
};

const mechanismFor = kind => (BIOLOGIC.includes(kind) ? MECHANISM.biologic
  : PHYSICAL.includes(kind) ? MECHANISM.physical
  : kind === 'smallMolecule' ? MECHANISM.smallMolecule : MECHANISM.unknown);

export const EXTRAP_RULES = freeze({
  what: bi('兩點外推能走多遠的門檻與出處。每一條都附條號與原文片語，數字不是本模組訂的。',
           'The thresholds that bound a two-point extrapolation, with their sources. Every entry carries a clause number and the wording it comes from; none of the numbers originates here.'),
  kinds: [...KINDS],
  daysPerMonth: { value: DAYS_PER_MONTH, note: bi('365.25 ÷ 12，跟 data/insulin.json 的 model.daysPerMonth 同一個值', '365.25 ÷ 12, the same value as model.daysPerMonth in data/insulin.json') },
  significantChange: { pct: SIG_CHANGE_PCT, clause: 'ICH Q1A(R2) §2.2.7.1 第 1 條', quote: 'A 5% change in assay from its initial value',
    note: bi('藥品的顯著變化判準。原文還有退化產物超標、外觀與功能性試驗不合格、pH、溶離度等四項，含量以外的那幾項兩點安定性數據看不到。',
             'The significant-change criterion for a drug product. The clause also lists degradation products exceeding their criterion, failure of appearance/physical/functionality tests, pH and dissolution; two-point stability data cannot see any of those.') },
  substanceSignificantChange: { clause: 'ICH Q1A(R2) §2.1.7.1', quote: 'failure to meet its specification',
    note: bi('原料藥的顯著變化判準沒有 5% 這個數字，是「不符合規格」。本模組算的是製劑的那一條。', 'For a drug substance the criterion is not a 5% figure but failure to meet specification. This module applies the drug-product criterion.') },
  intermediateTesting: { clause: 'ICH Q1A(R2) §2.2.7.1', quote: 'additional testing at the intermediate storage condition should be conducted and evaluated against significant change criteria',
    note: bi('長期放 25 °C／60% RH、加速六個月內出現顯著變化，就要加做中間條件（30 °C／65% RH）試驗，送件至少要有 12 個月試驗中的 6 個月數據。', 'If long-term studies run at 25 °C/60% RH and significant change occurs within six months at the accelerated condition, intermediate testing at 30 °C/65% RH is called for, with at least 6 months of a 12-month study at submission.') },
  storageConditions: { clause: 'ICH Q1A(R2) §2.1.7.1–§2.1.7.3',
    quote: 'Long term 25°C \u00b1 2°C/60% RH \u00b1 5% RH ... Intermediate 30°C \u00b1 2°C/65% RH \u00b1 5% RH ... Accelerated 40°C \u00b1 2°C/75% RH \u00b1 5% RH',
    minLongTermMonths: ICH_MIN_LONG_TERM_MONTHS,
    longTermC: 25, intermediateC: 30, acceleratedC: 40, refrigeratedC: 5, freezerC: -20,
    refrigeratedMaxC: FRIDGE_MAX_C, freezerMaxC: FREEZER_MAX_C, deepFreezeC: DEEP_FREEZE_C,
    note: bi('長期 25 °C ± 2、中間 30 °C ± 2、加速 40 °C ± 2；冷藏 5 °C ± 3、冷凍 −20 °C ± 5。本模組拿各自的容許帶上緣（8 °C、−15 °C）當分界。',
             'Long term 25 °C ± 2, intermediate 30 °C ± 2, accelerated 40 °C ± 2; refrigerated 5 °C ± 3, freezer −20 °C ± 5. This module takes the upper edge of each tolerance band (8 °C, −15 °C) as the boundary.') },
  temperatureReach: { degreesAllowed: null, clause: 'ICH Q1A(R2) §2.1.9 與 §2.2.9', quote: 'Limited extrapolation of the real time data from the long term storage condition beyond the observed range',
    note: bi('查不到明文：ICH Q1A(R2)、Q1E 都沒有給「溫度可以外插幾度」的數字。Q1E 整套上限管的是時間（X＝長期數據涵蓋的期間），有效期間本來就是在已測過的保存條件上核給的；往沒測過的溫度推，Q1A(R2) §2.1.9／§2.2.9 只說「有限度的外推、要有正當理由」，並把降解機轉、加速試驗結果、數學模型的適配度列成理由，是定性的，沒有數字。所以本模組照實回報外插了幾度，不編一個度數門檻。',
            'Not found in the text: neither ICH Q1A(R2) nor Q1E gives a number of degrees for temperature extrapolation. The whole Q1E ladder bounds time (X = the period covered by long-term data), and a shelf life is granted at a storage condition that was actually tested. For an untested temperature, Q1A(R2) §2.1.9/§2.2.9 says only that limited extrapolation may be undertaken if justified, and lists the degradation mechanism, accelerated results and goodness of fit as grounds — qualitative, with no figure. This module therefore reports how many degrees were extrapolated and invents no degree threshold.') },
  changePattern: { clause: 'ICH Q1E §2.3', quote: 'An extrapolation of stability data assumes that the same change pattern will continue to apply beyond the period covered by long-term data',
    note: bi('同一條還寫明：超出長期數據涵蓋的期間之後，就沒有辦法再做內部檢核（No such internal check is possible）。這就是失效機轉那一題的意義——機轉會變，變化型態就不會延續。',
             'The same clause adds that beyond the period covered by long-term data no internal check is possible. That is what the mechanism question is for: if the mechanism changes, the change pattern does not continue.') },
  ladder: LADDER,
  interpretations: [
    bi('「變化很小、變異很小」那兩檔（§2.4.1.1、§2.5.1.1 的上檔）本模組不發：兩個溫度點、一個來源，量不到批間變異，發不出這個判斷。最寬只發 1.5X／X+6。這是本模組的解讀，ICH 原文沒有說兩點不算。',
       'The two "little or no change and little or no variability" rungs (the upper branches of §2.4.1.1 and §2.5.1.1) are never awarded here: two temperature points from one source carry no batch-to-batch variability information, so the judgement cannot be made. The most generous rung awarded is 1.5X / X+6. This is this module\u2019s reading; the ICH text does not say that two points are disqualifying.'),
    bi('Q1E 沒有替「變化很小」給數字，本模組拿 Q1A(R2) §2.2.7.1 的 5% 當界：那是 ICH 唯一替含量變化給過的數字。這是本模組的解讀。',
       'Q1E attaches no figure to "little or no change"; this module uses the 5% of Q1A(R2) §2.2.7.1 as the boundary, that being the only figure ICH gives for a change in assay. This is this module\u2019s reading.'),
    bi('兩點擬合不算 Q1E 所說的統計分析（那需要三批以上、批間可併性檢定與 95% 信賴界限），所以一律走「沒有做統計分析」那一支。',
       'A two-point fit is not the statistical analysis Q1E means (which needs at least three batches, poolability testing and 95% confidence limits), so the "no statistical analysis performed" branch always applies.'),
    bi('長期數據不到 12 個月時，本模組一律把上限壓回 X 本身。理由：Q1A(R2) 的儲存條件表要求送件時長期數據至少 12 個月，Q1E 的上限梯子是架在這個前提上寫的，而它那幾檔加法式的寬限（X+3、X+6）在 X 很短的時候會變得不成比例——X＝1 個月時 X+3 等於 4X。ICH 原文沒有寫「X 不到 12 個月就不准外推」，這一條是本模組的解讀。',
       'When the long-term data cover less than 12 months, this module clamps the ceiling back to X itself. The reason: the Q1A(R2) storage-condition table requires at least 12 months of long-term data at submission, the Q1E ceiling ladder is written on that premise, and its additive allowances (X+3, X+6) become disproportionate at small X — at X = 1 month, X+3 is 4X. The ICH text does not say that an X below 12 months forbids extrapolation; this is this module\u2019s reading.'),
    bi('顯著變化照一級反應累積到該臂涵蓋的期間來判斷，用的是引擎外推時同一組動力學，不另外換算。',
       'Significant change is judged from the first-order cumulative loss over the period that arm covers, using the same kinetics the engine extrapolates with, with no separate conversion.'),
    bi('機轉偏誤的方向（偏樂觀）是從「有誘導期的機轉在擬合窗內幾乎不貢獻流失」推出來的結構性結論，不是量到的誤差大小；ICH 那邊只提供「機轉可能改變」這個法規依據。',
       'The direction of the mechanism bias (optimistic) is a structural consequence of an induction-period mechanism contributing almost nothing inside the fitting window, not a measured error magnitude; the ICH text supplies only the regulatory ground that the mechanism may change.'),
  ],
  sources: [Q1A, Q1E, Q5C],
});

/**
 * 外推推了多遠、到哪裡就不該相信。
 *
 * stability：跟 src/mix.js 同一個形狀 { lowC, lowLossPct, highC, highLossPct }（每月掉多少 %），
 *   可再加三個選填欄位：lowMonths／highMonths＝兩臂各自實際量到幾個月；midC／midLossPct／midMonths＝中間條件那一點。
 *   ⚠️ mix.js 與 cands.js 會擋掉多出來的欄位，所以要加這些欄位時傳一份自己的副本，不要把同一個物件餵回那兩支。
 *   沒填月數時只能確定「每臂至少量到一個月」，X 就取 1 個月，並在 why 裡講明白——不假設它量了六個月。
 *   stability 傳 null＝沒有安定性數據，照實回 ceilingDays: null、timeFold: null、beyond: 'unsupported'。
 * targetC／targetDays：要推估的溫度與時間。
 * productKind：EXTRAP_RULES.kinds 之一；不給（undefined／null）＝不知道，回 mechanismRisk.level 'unknown'。
 *
 * 回傳 beyond：'within'＝溫度與時間都在數據範圍內，沒有外推；'stretched'＝外推了但還在法規上限內；
 *   'unsupported'＝這個時間長度這組數據撐不住，應該回答不知道（不是打個折）。
 */
export function extrapolationReach({ stability, targetC, targetDays, productKind } = {}) {
  need(isNum(targetC), `targetC 要是數字，收到 ${targetC}`);
  need(isNum(targetDays) && targetDays >= 0, `targetDays 要是 0 或正數，收到 ${targetDays}`);
  const kind = productKind === undefined || productKind === null ? 'unknown' : productKind;
  need(KINDS.includes(kind), `productKind 只能是 ${KINDS.join('、')} 或不給，收到 ${productKind}`);
  const mech = mechanismFor(kind);
  const mechanismRisk = freeze({ kind, level: mech.level, firstOrderLikely: mech.firstOrderLikely, direction: mech.direction,
    mechanisms: mech.mechanisms.map(m => ({ ...m })), why: mech.why, clause: mech.clause, quote: mech.quote, sources: [kind === 'smallMolecule' ? Q1E : BIOLOGIC.includes(kind) ? Q5C : Q1A] });

  if (stability === null || stability === undefined) {
    return freeze({
      tempReachC: null, tempDirection: null, timeFold: null, beyond: 'unsupported', ceilingDays: null, ceiling: null,
      data: null, significantChange: null, regime: regimeOf(targetC), mechanismRisk,
      why: bi('沒有安定性數據，就沒有「數據範圍」可以比，外推了多遠這一題無從回答。溫度那一軸應該留空，不是給一個數字。',
              'With no stability data there is no data range to measure against, so how far the extrapolation reaches cannot be answered. The temperature axis should be left empty rather than given a number.'),
      sources: [], issues: [],
    });
  }
  const issues = checkStability(stability);
  if (issues.length) fail(issues.map(m => m.zh).join('；'));

  const { lowC, lowLossPct, highC, highLossPct } = stability;
  const stated = isNum(stability.lowMonths) && isNum(stability.highMonths);
  const longTermMonths = stated ? stability.lowMonths : 1;
  const acceleratedMonths = stated ? stability.highMonths : 1;
  const monthsBasis = stated ? 'stated' : 'rateOnly';

  // 顯著變化：照一級反應累積到該臂涵蓋的期間
  const lossLong = lossAfter(lowLossPct, longTermMonths);
  const lossAccel = lossAfter(highLossPct, acceleratedMonths);
  const sigAtAccel = lossAccel >= SIG_CHANGE_PCT;
  const littleChange = lossLong < SIG_CHANGE_PCT && lossAccel < SIG_CHANGE_PCT;

  // 中間條件那一點：有填而且沒有顯著變化，才打得開 §2.4.2.1 那一檔
  const hasMid = isNum(stability.midC) && isNum(stability.midLossPct) && isNum(stability.midMonths);
  const lossMid = hasMid ? lossAfter(stability.midLossPct, stability.midMonths) : null;
  const midOk = hasMid && lossMid < SIG_CHANGE_PCT;

  const regime = regimeOf(targetC);
  const picked = pickRules({ regime, sigAtAccel, midOk, kind, X: longTermMonths });
  const X = longTermMonths;
  const ceilingMonths = Math.min(...picked.map(r => ceilingOf(r, X)));
  const binding = picked.filter(r => ceilingOf(r, X) === ceilingMonths);
  const ceilingDays = ceilingMonths * DAYS_PER_MONTH;
  const dataDays = X * DAYS_PER_MONTH;

  const tempDirection = targetC > highC ? 'above' : targetC < lowC ? 'below' : 'within';
  const tempReachC = tempDirection === 'above' ? targetC - highC : tempDirection === 'below' ? targetC - lowC : 0;
  const timeFold = targetDays / dataDays;
  const beyond = targetDays > ceilingDays ? 'unsupported'
    : targetDays <= dataDays && tempDirection === 'within' ? 'within' : 'stretched';

  return freeze({
    tempReachC, tempDirection, timeFold, beyond, ceilingDays,
    ceiling: { months: ceilingMonths, days: ceilingDays, longTermMonths: X, monthsBasis,
      rules: picked.map(r => r.id), binding: binding.map(r => r.id),
      clauses: binding.map(r => r.clause), quotes: binding.map(r => r.quote),
      mostGenerousDays: Math.min(2 * X, X + 12) * DAYS_PER_MONTH },
    data: { lowC, highC, lowLossPct, highLossPct, longTermMonths: X, acceleratedMonths, monthsBasis,
      dataDays, lossAtLongTermPct: lossLong, lossAtAcceleratedPct: lossAccel, littleChange,
      midC: hasMid ? stability.midC : null, lossAtIntermediatePct: lossMid },
    significantChange: { atAccelerated: sigAtAccel, atIntermediate: hasMid ? !midOk : null,
      pct: lossAccel, criterionPct: SIG_CHANGE_PCT,
      clause: EXTRAP_RULES.significantChange.clause, quote: EXTRAP_RULES.significantChange.quote,
      intermediateTestingCalledFor: sigAtAccel, intermediateDataGiven: hasMid },
    regime, mechanismRisk,
    why: explain({ regime, monthsBasis, X, acceleratedMonths, lossLong, lossAccel, lossMid, sigAtAccel, hasMid, midOk,
      binding, ceilingMonths, ceilingDays, dataDays, targetC, targetDays, tempDirection, tempReachC, timeFold, beyond, mech }),
    sources: [...new Set([Q1A, Q1E, ...(BIOLOGIC.includes(kind) ? [Q5C] : [])])],
    issues: [],
  });
}

function regimeOf(targetC) {
  if (targetC < DEEP_FREEZE_C) return 'belowFreezer';
  if (targetC <= FREEZER_MAX_C) return 'freezer';
  if (targetC <= FRIDGE_MAX_C) return 'refrigerated';
  return 'roomTemp';
}

/**
 * 適用的檔位（可能不只一條，取其中最嚴的）。
 * 「變化很小、變異很小」那兩檔（§2.4.1.1、§2.5.1.1 上檔）標 reachable:false，永遠不發：
 * 兩個溫度點量不到批間變異，發不出那個判斷。所以 littleChange 只算出來放進 data 給人看，不參與選檔。
 */
function pickRules({ regime, sigAtAccel, midOk, kind, X }) {
  const out = [];
  if (regime === 'belowFreezer') out.push(RULE.belowFreezer);
  else if (regime === 'freezer') out.push(RULE.freezer);
  else if (regime === 'refrigerated') out.push(sigAtAccel ? RULE['refrigerated.sigChange'] : RULE['refrigerated.noSigChange']);
  else if (sigAtAccel) out.push(midOk ? RULE['roomTemp.sigChange.intermediateOk'] : RULE['sigChange.noIntermediate']);
  else out.push(RULE['roomTemp.noSigChange']);
  if (X < ICH_MIN_LONG_TERM_MONTHS) out.push(RULE.belowMinimumData);
  if (BIOLOGIC.includes(kind)) out.push(RULE.biologic);
  return out;
}

function checkStability(st) {
  const out = [];
  const add = (zh, en) => out.push(bi(zh, en));
  if (!isObj(st)) { add('安定性數據要是一個物件，或是 null（表示沒有數據）', 'The stability data must be an object, or null to mean there is none'); return out; }
  const miss = ['lowC', 'lowLossPct', 'highC', 'highLossPct'].filter(k => !isNum(st[k]));
  if (miss.length) { add(`安定性數據的 ${miss.join('、')} 要是數字`, `The stability data's ${miss.join(', ')} must be numbers`); return out; }
  if (st.lowC >= st.highC) add(`低溫那一格（${st.lowC} °C）要比高溫那一格（${st.highC} °C）低`, `The low temperature (${st.lowC} °C) must be below the high temperature (${st.highC} °C)`);
  for (const k of ['lowLossPct', 'highLossPct']) if (st[k] <= 0 || st[k] >= 100) add(`${k} 要在 0 和 100 之間，收到 ${st[k]}`, `${k} must be between 0 and 100, received ${st[k]}`);
  if (st.highLossPct <= st.lowLossPct) add(`高溫掉的要比低溫多，收到 ${st.highLossPct}% 與 ${st.lowLossPct}%`, `The high temperature must lose more than the low, received ${st.highLossPct}% and ${st.lowLossPct}%`);
  for (const k of ['lowMonths', 'highMonths', 'midMonths']) if (st[k] !== undefined && !(isNum(st[k]) && st[k] > 0)) add(`${k} 有填就要大於 0，收到 ${st[k]}`, `${k}, when given, must be greater than 0, received ${st[k]}`);
  if ((isNum(st.lowMonths) ? 1 : 0) + (isNum(st.highMonths) ? 1 : 0) === 1) add('lowMonths 與 highMonths 要嘛都填要嘛都不填：只填一邊算不出長期數據涵蓋多久', 'lowMonths and highMonths must be given together or not at all: with only one of them the period covered by long-term data cannot be established');
  if (st.midLossPct !== undefined && !(isNum(st.midLossPct) && st.midLossPct > 0 && st.midLossPct < 100)) add(`midLossPct 有填就要在 0 和 100 之間，收到 ${st.midLossPct}`, `midLossPct, when given, must be between 0 and 100, received ${st.midLossPct}`);
  return out;
}

function explain(c) {
  const list = [];
  const days = x => sig3(x);

  list.push(c.monthsBasis === 'stated'
    ? bi(`低溫那一臂（當成長期條件）實際量到 ${c.X} 個月，高溫那一臂（當成加速條件）量到 ${c.acceleratedMonths} 個月。ICH Q1E 的 X 就是長期數據涵蓋的期間＝${c.X} 個月（${days(c.dataDays)} 天）。`,
         `The low-temperature arm, read as the long-term condition, covers ${c.X} months, and the high-temperature arm, read as the accelerated condition, covers ${c.acceleratedMonths} months. X in ICH Q1E is the period covered by long-term data = ${c.X} months (${days(c.dataDays)} days).`)
    : bi(`沒有填兩臂各量到幾個月。安定性數據填的是「每月掉多少 %」，所以只能確定每臂至少量到一個月，X 就取 1 個月（${days(c.dataDays)} 天）——這是下限，不是真的試驗長度。實際試驗更長的話，把 lowMonths／highMonths 填進來，上限才會跟著放寬。`,
         `The length of each arm was not supplied. The stability figures are losses per month, so only one month is demonstrably covered by each arm and X is taken as 1 month (${days(c.dataDays)} days) — a floor, not the real study length. If the study ran longer, supply lowMonths and highMonths and the ceiling widens accordingly.`));

  list.push(bi(`照一級反應累積：長期臂 ${c.X} 個月掉 ${sig3(c.lossLong)}%，加速臂 ${c.acceleratedMonths} 個月掉 ${sig3(c.lossAccel)}%。`,
               `First-order cumulative loss: ${sig3(c.lossLong)}% over ${c.X} months on the long-term arm and ${sig3(c.lossAccel)}% over ${c.acceleratedMonths} months on the accelerated arm.`));

  list.push(c.sigAtAccel
    ? bi(`加速臂掉的 ${sig3(c.lossAccel)}% 達到 ICH Q1A(R2) §2.2.7.1 的顯著變化判準（含量較初始值變化 5%），所以要加做中間條件（30 °C／65% RH）試驗。`,
         `The ${sig3(c.lossAccel)}% lost on the accelerated arm meets the significant-change criterion of ICH Q1A(R2) §2.2.7.1 (a 5% change in assay from its initial value), so intermediate-condition testing at 30 °C/65% RH is called for.`)
    : bi(`加速臂掉的 ${sig3(c.lossAccel)}% 沒有達到 ICH Q1A(R2) §2.2.7.1 的 5% 顯著變化判準，不必加做中間條件試驗。`,
         `The ${sig3(c.lossAccel)}% lost on the accelerated arm does not meet the 5% significant-change criterion of ICH Q1A(R2) §2.2.7.1, so intermediate-condition testing is not called for.`));

  if (c.sigAtAccel && !c.hasMid) list.push(bi('沒有中間條件的數據，就走不到 Q1E §2.4.2.1；只剩 §2.4.2.2：有效期間不得超過長期數據涵蓋的期間，不外推。',
    'With no intermediate-condition data the §2.4.2.1 branch of Q1E is unavailable, leaving §2.4.2.2: the shelf life may not exceed the period covered by long-term data, with no extrapolation.'));
  if (c.hasMid) list.push(c.midOk
    ? bi(`中間條件那一點掉 ${sig3(c.lossMid)}%，沒有顯著變化，照 Q1E §2.4.2.1 可以再往外 3 個月。`, `The intermediate point loses ${sig3(c.lossMid)}% with no significant change, so Q1E §2.4.2.1 allows a further 3 months.`)
    : bi('中間條件也出現顯著變化：照 Q1E §2.4.2.2，有效期間不得超過長期數據涵蓋的期間。', 'Significant change occurs at the intermediate condition too: by Q1E §2.4.2.2 the shelf life may not exceed the period covered by long-term data.'));

  if (c.X < ICH_MIN_LONG_TERM_MONTHS) list.push(bi(`長期數據只涵蓋 ${c.X} 個月，不到 ICH Q1A(R2) 儲存條件表要求的 12 個月；Q1E 的上限梯子是架在那個前提上的，所以上限壓回長期數據本身，不給任何外推寬限。`,
    `The long-term data cover only ${c.X} months, short of the 12 months the ICH Q1A(R2) storage-condition table requires. The Q1E ceiling ladder is built on that premise, so the ceiling is clamped back to the long-term data itself with no extrapolation allowance.`));

  const reg = { roomTemp: bi('室溫', 'room temperature'), refrigerated: bi('冷藏', 'refrigerated'), freezer: bi('冷凍', 'freezer'), belowFreezer: bi('低於 −20 °C', 'below −20 °C') }[c.regime];
  list.push(bi(`要推估的 ${c.targetC} °C 落在${reg.zh}帶，適用 ${c.binding.map(r => r.clause).join('、')}：上限 ${c.ceilingMonths} 個月＝${days(c.ceilingDays)} 天。`,
               `The target of ${c.targetC} °C falls in the ${reg.en} band, so ${c.binding.map(r => r.clause).join(' and ')} applies: a ceiling of ${c.ceilingMonths} months = ${days(c.ceilingDays)} days.`));

  if (c.tempDirection === 'within') list.push(bi(`${c.targetC} °C 在兩個溫度點之間，溫度上是內插不是外推。`, `${c.targetC} °C lies between the two temperature points, so the temperature is interpolated, not extrapolated.`));
  else list.push(bi(`溫度上往${c.tempDirection === 'above' ? '高' : '低'}外插了 ${sig3(Math.abs(c.tempReachC))} °C。ICH 沒有給「可以外插幾度」的數字（見 EXTRAP_RULES.temperatureReach），所以這裡只照實報幾度，不拿它判定可不可信。`,
                    `The temperature is extrapolated ${sig3(Math.abs(c.tempReachC))} °C ${c.tempDirection === 'above' ? 'above' : 'below'} the bracket. ICH gives no figure for how many degrees may be extrapolated (see EXTRAP_RULES.temperatureReach), so the figure is reported as measured and is not used to decide whether the result is credible.`));

  list.push(bi(`時間上推了 ${sig3(c.timeFold)} 倍（${days(c.targetDays)} 天 ÷ ${days(c.dataDays)} 天）。`,
               `The time is extrapolated ${sig3(c.timeFold)}-fold (${days(c.targetDays)} days ÷ ${days(c.dataDays)} days).`));

  if (c.beyond === 'unsupported') list.push(bi(`${days(c.targetDays)} 天超過上限 ${days(c.ceilingDays)} 天：這個時間長度這組數據撐不住，應該回答不知道，不是把數字打個折。${c.targetDays > c.X * 2 * DAYS_PER_MONTH && c.targetDays > (c.X + 12) * DAYS_PER_MONTH ? `就算套 ICH 最寬的那一檔（2X 且不超過 X+12 個月，＝${days(Math.min(2 * c.X, c.X + 12) * DAYS_PER_MONTH)} 天）也還是超過。` : ''}`,
    `${days(c.targetDays)} days exceeds the ceiling of ${days(c.ceilingDays)} days: this duration is not supported by this data set, and the answer should be that it is unknown rather than a discounted number.${c.targetDays > c.X * 2 * DAYS_PER_MONTH && c.targetDays > (c.X + 12) * DAYS_PER_MONTH ? ` It still exceeds even the most generous ICH rung (twice X, capped at X+12 months = ${days(Math.min(2 * c.X, c.X + 12) * DAYS_PER_MONTH)} days).` : ''}`));
  else if (c.beyond === 'stretched') list.push(bi(`${days(c.targetDays)} 天在上限 ${days(c.ceilingDays)} 天以內，但已經是外推：Q1E §2.3 寫明外推的前提是「同一個變化型態會延續下去」，而超出長期數據之後沒有辦法再做內部檢核。`,
    `${days(c.targetDays)} days lies within the ceiling of ${days(c.ceilingDays)} days but is already an extrapolation: Q1E §2.3 states that extrapolation assumes the same change pattern continues, and beyond the long-term data no internal check is possible.`));
  else list.push(bi(`${days(c.targetDays)} 天在數據涵蓋的 ${days(c.dataDays)} 天以內，沒有外推。`, `${days(c.targetDays)} days lies within the ${days(c.dataDays)} days the data cover, so nothing is extrapolated.`));

  list.push(c.mech.why);
  return joinBi(list, '', ' ');
}

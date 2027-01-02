// 有效期的法規統計：ICH Q1E 規定的那一整套程序。純計算：不 import 畫面、不連網、不讀檔，資料由呼叫端傳進來，回傳的物件一律凍結。
//
// 法規算有效期不是「擬合一條線、看它什麼時候碰到下限」。Q1E §2.6 規定的是：
// **平均值的 95% 信賴界限**與允收標準的交點，而且界限是單側還是雙側，由「這個屬性會往哪邊走」決定；
// 多批次要先做可合併性檢定（ANCOVA），合併不了就取最短的那一個估計值。本模組把那一套照原文做出來。
//
// 門檻與顯著水準一律照原文，不是這裡訂的。逐條攤在 Q1E_RULES 裡給人對帳，每條帶條號與原文片語：
//   ICH Q1E《Evaluation for Stability Data》Step 4，2003-02-06
//   ICH Q1A(R2)《Stability Testing of New Drug Substances and Products》Step 4，2003-02-06（Q1E §1.2 稱它 parent guideline）
// 原文是 PDF，沒有 PMID／DOI，所以 readLevel 標 document，出處寫文件編號、年份與網址。
//
// 四條規矩，違反哪一條就不要出貨：
//   1. **界限不是平均曲線。** 有效期是 95% 信賴界限碰到允收標準的那一天，不是回歸線碰到的那一天。
//      而且那是**平均值的**信賴界限，不是單一未來批次的預測區間——Q1E 附錄 B.1 自己寫明它保證的是「平均值」
//      留在允收範圍內。把它當成「任何一瓶都還合格」是過度解讀。
//   2. **批次可合併性的顯著水準是 0.25，不是 0.05，而且只有批次相關的項是 0.25。** Q1E 附錄 B.3.2.2.1 明文把
//      非批次相關的項（含量規格、容器大小那些）訂在 0.05。兩個數字不可以互換，也不可以統一成一個。
//   3. **合併不了不是「重算最差那一批」。** Q1E 附錄 B.2.2.1 規定各批用自己的截距與斜率，但**均方誤差要用全部批次
//      併出來的那一個**，再取最短的估計值。只拿最差那一批自己重跑一次回歸，自由度與 s 都會不一樣，答案也不一樣。
//   4. **原文沒有的轉換不要加。** Q1E §2.6 只說「算術尺度或對數尺度上的線性或非線性函數」，Q1A(R2) §2.1.9／§2.2.9
//      只說「算術尺度或對數尺度上的線性、二次或三次函數」。兩份原文**都沒有提倒數轉換**，也都沒有說「哪個比較直就用哪個」——
//      它們說的是「由降解關係的性質決定要不要轉換」。所以本模組不提供自動選轉換，只回報原文允許的選項與那句話。
//
// 跟 src/interval.js 差在哪（兩者不是同一層，不要混）：
//   interval.js 算的是**模型本身會錯多少**——拿 E1 地面回頭驗證逐筆量到的誤差當模型誤差，加寬的是「這條外推線整條歪掉多少」，
//   針對的是一條往未測過的溫度與時間外推的曲線。本模組算的是**法規那一套**：單一儲存條件下、拿這個試驗自己的量測點做
//   時間迴歸，自由度來自這個試驗自己的點數，回答「平均值的 95% 信賴界限什麼時候碰到規格」。
//   本模組**完全沒有**模型形狀錯掉那一層，Q1E 也沒有要求要有——它用 §2.3 的「超出長期數據就沒有內部檢核可做」與
//   §2.4／§2.5 的外推上限（做在 src/extrap.js）來擋，不是用更寬的區間來擋。
//   所以：要回答「這條線可不可信」看 interval.js；要回答「法規會核給幾個月」看這一支。兩個數字不可以互相取代。

import { tQuantile, fCdf } from './fit.js';

export const SHELFLIFE_VERSION = 'shelflife/1';

/** 批次相關項的可合併性檢定顯著水準（Q1E 附錄 B.2.2.1、B.3.2.2.1、§1.2） */
export const POOL_ALPHA_BATCH = 0.25;
/** 非批次相關項（含量規格、容器大小／充填量等）的顯著水準（Q1E 附錄 B.3.2.2.1） */
export const POOL_ALPHA_NONBATCH = 0.05;
/** 信賴水準（Q1E §2.6） */
export const CONFIDENCE = 0.95;
/** Q1E §2.1：一個註冊用的有效期至少要三批 */
export const MIN_BATCHES = 3;
/** 往後找交點找到第幾個月為止。不是法規數字，是數值求解的上界 */
const DEF_MAX_MONTHS = 600;
/** 掃描交點的步長（月）。回歸線減掉雙曲線不一定單調，所以先掃出第一個跨越區間再二分 */
const SCAN_STEP = 0.125;

export const DIRECTIONS = ['down', 'up', 'unknown'];
export const MODELS = ['common', 'commonSlope', 'individual'];
/** 屬性分類，照 Q1E §2.1 分：前兩類適用這套統計，後兩類原文明文不適用 */
export const ATTRIBUTE_KINDS = ['quantitativeChemical', 'quantitativeOther', 'qualitative', 'microbiological'];
/** 保存條件，照 Q1E §2.4／§2.5 分 */
export const STORAGES = ['roomTemperature', 'refrigerated', 'freezer', 'belowMinus20'];

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`shelflife：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isText = x => typeof x === 'string' && x.trim() !== '';
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sum = a => a.reduce((x, y) => x + y, 0);
const sig = (x, n = 4) => (isNum(x) ? String(Number(x.toPrecision(n))) : '—');

// ── 出處 ──

const Q1E_SOURCE = {
  text: 'ICH Q1E，Evaluation for Stability Data，ICH Harmonised Tripartite Guideline，Step 4，2003-02-06',
  url: 'https://database.ich.org/sites/default/files/Q1E%20Guideline.pdf',
  readLevel: 'document',
};
const Q1A_SOURCE = {
  text: 'ICH Q1A(R2)，Stability Testing of New Drug Substances and Products，ICH Harmonised Tripartite Guideline，Step 4，2003-02-06',
  url: 'https://database.ich.org/sites/default/files/Q1A%28R2%29%20Guideline.pdf',
  readLevel: 'document',
};
const citeQ1E = `${Q1E_SOURCE.text}（${Q1E_SOURCE.url}）`;
const citeQ1A = `${Q1A_SOURCE.text}（${Q1A_SOURCE.url}）`;

// ── 法規條文：逐條抄，每條帶條號與原文片語 ──

const rule = (clause, quote, zh, en) => ({ clause, quote, note: bi(zh, en) });

export const Q1E_RULES = freeze({
  what: bi('ICH Q1E 規定的有效期統計程序，逐條附條號與原文片語。數字不是本模組訂的。',
           'The statistical procedure for shelf life estimation as set out in ICH Q1E, clause by clause with the wording each figure comes from. None of the numbers originates here.'),
  sources: [citeQ1E, citeQ1A],
  documents: { q1e: Q1E_SOURCE, q1a: Q1A_SOURCE },

  // 交點怎麼定
  intersection: rule('ICH Q1E §2.6',
    'determining the earliest time at which the 95 percent confidence limit for the mean intersects the proposed acceptance criterion',
    '有效期＝平均值的 95% 信賴界限與允收標準的**最早**交點，不是回歸線本身的交點。原文寫的是 earliest time，所以有兩條規格線時取先碰到的那一條。',
    'The shelf life is the earliest time at which the 95 percent confidence limit for the mean intersects the acceptance criterion, not the time at which the regression line itself does. The word is earliest, so with two criteria the one reached first governs.'),
  sidedness: rule('ICH Q1E §2.6',
    'For an attribute known to decrease with time, the lower one-sided 95 percent confidence limit should be compared to the acceptance criterion. For an attribute known to increase with time, the upper one-sided 95 percent confidence limit should be compared to the acceptance criterion. For an attribute that can either increase or decrease, or whose direction of change is not known, two-sided 95 percent confidence limits should be calculated and compared to the upper and lower acceptance criteria.',
    '會掉的屬性比下側單側界限、會升的比上側單側界限、方向不知道或兩邊都可能的算雙側界限並同時比上下兩條規格。三種情況的 t 分位數不一樣（單側取 0.95、雙側取 0.975），挑錯會差好幾個月。',
    'A decreasing attribute is compared against the lower one-sided limit, an increasing one against the upper one-sided limit, and one whose direction is unknown or can go either way against two-sided limits and both criteria. The three cases take different t quantiles (0.95 one-sided, 0.975 two-sided), and picking the wrong one shifts the answer by months.'),
  meanNotBatch: rule('ICH Q1E 附錄 B.1',
    'the mean value of the quantitative attribute (e.g., assay, degradation products) can be expected to remain within the acceptance criteria through the end of the retest period or shelf life at a confidence level of 95 percent',
    '保證的對象是**平均值**，不是單一未來批次。Q1E 替未來批次留的保險是 §2.1 的「至少三批」與 §2.3 的「外推要對放行結果接近放行標準的未來批次也成立」，不是把區間加寬。',
    'What the limit covers is the mean value, not an individual future batch. Q1E covers future batches through the minimum of three batches in §2.1 and the requirement in §2.3 that an extrapolation hold for a future batch released close to the release acceptance criteria, not by widening the interval.'),

  // 可合併性
  poolAlphaBatch: rule('ICH Q1E 附錄 B.2.2.1',
    'Each of these tests should be conducted using a significance level of 0.25 to compensate for the expected low power of the design due to the relatively limited sample size in a typical formal stability study',
    '批次可合併性檢定的顯著水準是 0.25，原文講明理由：典型安定性試驗樣本數少、檢定力低，所以把門檻放寬。Q1E §1.2 在回顧 parent guideline 時也寫同一個數字。',
    'The significance level for batch poolability testing is 0.25, and the text gives the reason: a typical formal stability study has a limited sample size and therefore low power, so the threshold is relaxed. Q1E §1.2 cites the same figure when summarising the parent guideline.'),
  poolAlphaSplit: rule('ICH Q1E 附錄 B.3.2.2.1',
    'It is recommended that a significance level of 0.25 be used for batch-related terms, and a significance level of 0.05 be used for non-batch-related terms',
    '0.25 只給批次相關的項。含量規格、容器大小／充填量這些非批次因子的項，原文訂的是 0.05。把全部都用 0.25 會太容易合併，全部用 0.05 會太難合併，兩個方向都不照原文。',
    'The 0.25 applies to batch-related terms only. For non-batch factors such as strength and container size or fill the text sets 0.05. Using 0.25 throughout pools too readily and using 0.05 throughout pools too seldom; neither follows the text.'),
  poolOrder: rule('ICH Q1E 附錄 B.2.2.1',
    'The pooling tests described above should be performed in a proper order such that the slope terms are tested before the intercept terms',
    '先測斜率、後測截距，順序不能顛倒。斜率不同就停在「各批各自一條線」，不必再測截距。',
    'Slope terms are tested before intercept terms, and the order is not interchangeable. If the slopes differ the procedure stops at individual lines and the intercepts are not tested.'),
  slopesDiffer: rule('ICH Q1E 附錄 B.2.2.1',
    'The retest periods or shelf lives for individual batches in the stability study can be estimated by applying the approach described in Section B.1 using individual intercepts and individual slopes and the pooled mean square error calculated from all batches. The shortest estimate among the batches should be chosen as the retest period or shelf life for all batches.',
    '斜率顯著不同就不准合併：各批用自己的截距與斜率，但**均方誤差取全部批次併出來的那一個**，然後取最短的估計值當全部批次的有效期。不是把最差那一批單獨重跑一次回歸。',
    'If the slopes differ significantly the data may not be combined: each batch keeps its own intercept and slope, but the mean square error is the one pooled across all batches, and the shortest of the resulting estimates becomes the shelf life for all batches. This is not the same as refitting the worst batch on its own.'),
  interceptsDiffer: rule('ICH Q1E 附錄 B.2.2.1',
    'the data can be combined for the purpose of estimating the common slope. The retest periods or shelf lives for individual batches in the stability study should be estimated by applying the approach described in Section B.1, using the common slope and individual intercepts. The shortest estimate among the batches should be chosen as the retest period or shelf life for all batches.',
    '截距顯著不同但斜率相同：斜率可以合併估一條共同斜率，截距各批各自一個，一樣取最短的估計值。',
    'If the intercepts differ but the slopes do not, the data may be combined to estimate a common slope while each batch keeps its own intercept, and again the shortest estimate governs.'),
  poolable: rule('ICH Q1E 附錄 B.2.2.1',
    'If the tests for equality of slopes and equality of intercepts do not result in rejection at a level of significance of 0.25 ... the data from all batches can be combined',
    '兩個檢定都沒有被拒絕才可以全部合併成一條線。原文同時提醒：合併以後估出來的有效期通常比較長，因為點數變多、信賴界限變窄。',
    'Only when neither test rejects at the 0.25 level may all batches be combined into a single line. The text also notes that the combined estimate is usually longer, because the confidence limits narrow as the amount of data grows.'),
  minBatches: rule('ICH Q1E §2.1',
    'The purpose of a stability study is to establish, based on testing a minimum of three batches of the drug substance or product, a retest period or shelf life and label storage instructions applicable to all future batches',
    '註冊用的有效期至少要三批。附錄 B.1 的單一批次分析是這套程序的零件，本身不是一個核得下來的有效期。',
    'A registration shelf life rests on a minimum of three batches. The single-batch analysis in Appendix B.1 is a component of the procedure, not by itself a grantable shelf life.'),

  // 轉換
  transform: rule('ICH Q1E §2.6',
    'The nature of the relationship between an attribute and time will determine whether data should be transformed for linear regression analysis. The relationship can be represented by a linear or non-linear function on an arithmetic or logarithmic scale.',
    '要不要轉換由「屬性與時間的關係的性質」決定，不是由哪一條比較直決定。原文給的尺度只有算術與對數兩種。',
    'Whether to transform is determined by the nature of the relationship between the attribute and time, not by which transform looks straightest. The only scales the text names are arithmetic and logarithmic.'),
  transformParent: rule('ICH Q1A(R2) §2.1.9 與 §2.2.9',
    'The nature of any degradation relationship will determine whether the data should be transformed for linear regression analysis. Usually the relationship can be represented by a linear, quadratic, or cubic function on an arithmetic or logarithmic scale. Statistical methods should be employed to test the goodness of fit of the data on all batches and combined batches (where appropriate) to the assumed degradation line or curve.',
    'parent guideline 把函數形式寫得更細（線性、二次、三次），尺度一樣只有算術與對數，而且要求檢定適配度。**兩份原文都沒有提倒數轉換。**',
    'The parent guideline is more specific about the functional form (linear, quadratic or cubic) on the same two scales, and requires a goodness-of-fit test. Neither document mentions a reciprocal transformation.'),
  zeroOrder: rule('ICH Q1E §2.1',
    'certain quantitative chemical attributes (e.g., assay, degradation products, preservative content) for a drug substance or product can be assumed to follow zero-order kinetics during long-term storage',
    '含量、降解產物、防腐劑含量這幾個量化化學屬性，長期保存期間可以假設照零級動力學走，所以直接對時間做線性迴歸站得住。注意是**零級**：這一套是「對時間的線性迴歸」，不是一級反應的對數線性迴歸。',
    'Quantitative chemical attributes such as assay, degradation products and preservative content may be assumed to follow zero-order kinetics during long-term storage, which is what justifies regressing the attribute on time directly. Note that it is zero order: this procedure is a linear regression on time, not a log-linear first-order fit.'),

  // 不會變的屬性
  littleChange: rule('ICH Q1E §2.4.1.1',
    'it might be apparent that the drug substance or product will remain well within the acceptance criteria for that attribute during the proposed retest period or shelf life. In these circumstances, a statistical analysis is normally considered unnecessary but justification for the omission should be provided.',
    '長期與加速數據都「變化很小、變異很小」時，原文說的是**統計分析通常沒有必要，但要說明為什麼省略**——不是說統計會算錯。同一條還給了這種情況的外推上限：最多 2X，且不超過 X+12 個月。',
    'Where both long-term and accelerated data show little or no change and little or no variability, the text says a statistical analysis is normally unnecessary provided the omission is justified; it does not say the statistics would be wrong. The same clause sets the reach for this case: up to twice, but not more than 12 months beyond, the period covered by long-term data.'),

  // 明文不適用
  notAmenable: rule('ICH Q1E §2.1',
    'Qualitative attributes and microbiological attributes are not amenable to this kind of statistical analysis',
    '定性屬性（外觀、澄清度那一類）與微生物屬性，原文明文寫不適用這種統計分析。這兩類不是「留空」，是這套程序管不到。',
    'Qualitative attributes and microbiological attributes are stated in the text to be outside this kind of statistical analysis. They are not a gap to be filled in; the procedure simply does not reach them.'),
  unknownKinetics: rule('ICH Q1E §2.1',
    'Although the kinetics of other quantitative attributes (e.g., pH, dissolution) is generally not known, the same statistical analysis can be applied, if appropriate',
    'pH、溶離度這類量化屬性的動力學一般不知道，原文說「若適當」仍可套用同一套統計。所以不是禁止，是要自己說得出為什麼適當。',
    'For other quantitative attributes such as pH and dissolution the kinetics is generally not known, and the text permits the same analysis if appropriate. It is not forbidden, but the appropriateness has to be argued.'),
  eachAttribute: rule('ICH Q1E §2.1',
    'Each attribute should be assessed separately ... The retest period or shelf life proposed should not exceed that predicted for any single attribute',
    '每個屬性各自算，最後取全部屬性裡最短的那一個。這跟 src/kinetics.js 的 firstToFail 是同一件事：哪個終點先出事，整支就到那裡。',
    'Each attribute is assessed separately and the proposal may not exceed the shortest prediction among them. This is the same rule as firstToFail in src/kinetics.js: whichever endpoint fails first bounds the whole product.'),
  releaseAssay: rule('ICH Q1E §2.1',
    'If the assay values of the batches used to support the registration application are higher than 100 percent of label claim at the time of batch release, after taking into account manufacturing and analytical variations, the shelf life proposed in the application can be overestimated',
    '放行時含量高於標示量 100% 的批次會把有效期算長。這一條是對輸入資料的警告，不是算式：截距明顯高於 100 就要在報告裡講。',
    'Batches released above 100 percent of label claim inflate the estimated shelf life. This is a caution about the input data rather than a formula: an intercept clearly above 100 belongs in the report.'),
  noInternalCheck: rule('ICH Q1E §2.3',
    'When estimating a regression line or curve to fit the long-term data, the data themselves provide a check on the correctness of the assumed change pattern ... No such internal check is possible beyond the period covered by long-term data',
    '長期數據涵蓋的期間之內，數據自己會檢核假設的變化型態；超出去就沒有任何內部檢核。所以回歸算出來的交點不等於可以核給的有效期——能走多遠另外由 §2.4／§2.5 的上限管（做在 src/extrap.js）。',
    'Inside the period covered by long-term data the data themselves check the assumed change pattern; beyond it no internal check is possible. The crossing produced by the regression is therefore not by itself a grantable shelf life: how far it may run is bounded separately by the ceilings in §2.4 and §2.5, implemented in src/extrap.js.'),
  frozen: rule('ICH Q1E §2.5.2 與 §2.5.3（附錄 A 標題寫明 excluding Frozen Products）',
    'For drug substances or products intended for storage in a freezer, the retest period or shelf life should be based on long-term data ... For drug substances or products intended for storage below -20\u00b0C, the retest period or shelf life should be based on long-term data and should be assessed on a case-by-case basis',
    '冷凍與 −20 °C 以下，有效期一律以長期數據為準、逐案審查，附錄 A 的決策樹標題也寫明不含冷凍品。迴歸本身照樣做得下去，但不准拿它外推。',
    'For freezer storage and for storage below -20 °C the shelf life rests on long-term data and is assessed case by case, and the Appendix A decision tree is headed as excluding frozen products. The regression itself still runs, but it may not be used to extrapolate.'),
  scope: rule('ICH Q1E §1.3',
    'The guideline provides recommendations on establishing retest periods and shelf lives for drug substances and drug products intended for storage at or below "room temperature"',
    '適用範圍是新分子實體與其製劑、儲存在室溫或室溫以下。原文還註明 room temperature 指一般習慣環境，不是標示上的保存條件。',
    'The scope is new molecular entities and their drug products stored at or below room temperature. The text also notes that room temperature means the general customary environment and is not to be read as the labelled storage statement.'),

  // 本模組自己的解讀，不混進原文
  interpretations: [
    bi('ANCOVA 兩個檢定各用哪一個誤差項，Q1E 沒有寫。本模組照巢狀模型的順序做：測斜率時用「各批各自斜率與截距」那個完整模型的均方誤差，測截距時用「共同斜率、各批截距」那個模型的均方誤差。這是本模組的解讀。',
       'Q1E does not say which error term each of the two ANCOVA tests uses. This module follows the nesting: the slope test is referred to the mean square error of the full model with individual slopes and intercepts, and the intercept test to that of the common-slope model. This is this module\u2019s reading.'),
    bi('交點用掃描加二分求解，不用解析解。理由：信賴界限是一條直線加減一條雙曲線，斜率為正時下側界限不一定單調，假設單調會漏掉第一個交點。',
       'The crossing is solved by scanning and then bisecting rather than in closed form. The reason: a confidence limit is a straight line plus or minus a hyperbola, and with a positive slope the lower limit need not be monotone, so assuming monotonicity can miss the first crossing.'),
    bi('Q1E 沒有說交點要不要取整。本模組同時回未取整的月數與無條件捨去到整月的月數；附錄 B.1 的兩個實例印的是整月（30 與 31 個月）。',
       'Q1E does not say whether the crossing should be rounded. This module returns both the unrounded figure and the value truncated to whole months; the two worked examples in Appendix B.1 are printed in whole months (30 and 31).'),
    bi('資料幾乎是平的時候，交點會落到很遠或根本不存在，而信賴帶的寬度變成由分析雜訊決定、不是由降解決定。Q1E 對這種情況的規定是 §2.4.1.1「統計分析通常沒有必要、但要說明為什麼省略」，沒有給數字門檻，所以本模組只發警告，不自己訂一個「太平了」的界線。',
       'When the data are nearly flat the crossing lands very far out or does not exist at all, and the width of the confidence band is then set by analytical noise rather than by degradation. What Q1E provides for this case is §2.4.1.1, that a statistical analysis is normally unnecessary provided the omission is justified; it gives no numeric threshold, so this module raises a warning and does not invent a flatness cut-off of its own.'),
    bi('模擬出來的曲線不是安定性試驗。本模組吃的是量測點：一條沒有量測誤差的模擬曲線餵進來，殘差會接近 0、信賴帶會接近一條線，算出來的有效期會假得離譜。要用模擬結果回答「能放多久」請看 src/plan.js 與 src/interval.js。',
       'A simulated curve is not a stability study. This module consumes measurements: feed it a noiseless simulated curve and the residuals collapse towards zero, the band collapses onto the line, and the resulting shelf life is spuriously long. For how long a simulated product lasts, use src/plan.js with src/interval.js.'),
  ],
});

// ── 最小平方法：一條線的摘要 ──

const seriesCheck = (t, y, where) => {
  need(Array.isArray(t) && Array.isArray(y), `${where}：t 與 y 都要是陣列，收到 ${typeof t}／${typeof y}`);
  need(t.length === y.length, `${where}：t 有 ${t.length} 個、y 有 ${y.length} 個，長度要一樣`);
  t.forEach((v, i) => need(isNum(v) && v >= 0, `${where}：t 第 ${i + 1} 格要是 0 或正數（單位是月），收到 ${v}`));
  y.forEach((v, i) => need(isNum(v), `${where}：y 第 ${i + 1} 格要是數字，收到 ${v}`));
};

/**
 * 單一批次的時間迴歸摘要。t 的單位是月。
 * 回 { n, meanT, sxx, intercept, slope, sse, df, s }；只有一個相異時間點就算不出斜率，回 null。
 */
export function regress(t, y) {
  seriesCheck(t, y, 'regress');
  const n = t.length;
  need(n >= 2, `regress：至少要兩個點，收到 ${n} 個`);
  const meanT = sum(t) / n, meanY = sum(y) / n;
  const sxx = sum(t.map(v => (v - meanT) ** 2));
  if (!(sxx > 0)) return null; // 所有點都在同一個時間：斜率不存在
  const slope = sum(t.map((v, i) => (v - meanT) * (y[i] - meanY))) / sxx;
  const intercept = meanY - slope * meanT;
  const sse = sum(t.map((v, i) => (y[i] - (intercept + slope * v)) ** 2));
  const df = n - 2;
  return freeze({ n, meanT, sxx, intercept, slope, sse, df, s: df > 0 ? Math.sqrt(sse / df) : null });
}

// ── ANCOVA：三個巢狀模型 ──

/** 共同斜率、各批各自截距：斜率＝各批組內離差的合計比 */
function commonSlopeFit(rows) {
  const sxxW = sum(rows.map(r => r.sxx));
  if (!(sxxW > 0)) return null;
  const slope = sum(rows.map(r => r.slope * r.sxx)) / sxxW;
  const intercepts = rows.map(r => r.meanY - slope * r.meanT);
  const sse = sum(rows.map((r, i) => sum(r.t.map((v, j) => (r.y[j] - (intercepts[i] + slope * v)) ** 2))));
  return { slope, intercepts, sse, sxxW };
}

/**
 * 三個巢狀模型的殘差平方和與自由度。
 * full＝各批各自斜率與截距、commonSlope＝共同斜率各自截距、common＝全部合併成一條線。
 */
export function ancova(batches) {
  const rows = batches.map(b => {
    const n = b.t.length, meanT = sum(b.t) / n, meanY = sum(b.y) / n;
    const sxx = sum(b.t.map(v => (v - meanT) ** 2));
    const slope = sxx > 0 ? sum(b.t.map((v, i) => (v - meanT) * (b.y[i] - meanY))) / sxx : null;
    return { id: b.id, t: b.t, y: b.y, n, meanT, meanY, sxx, slope, intercept: slope === null ? null : meanY - slope * meanT };
  });
  const k = rows.length, N = sum(rows.map(r => r.n));
  const usable = rows.every(r => r.slope !== null);
  const sseFull = usable ? sum(rows.map(r => sum(r.t.map((v, j) => (r.y[j] - (r.intercept + r.slope * v)) ** 2)))) : null;
  const cs = usable ? commonSlopeFit(rows) : null;
  const allT = rows.flatMap(r => r.t), allY = rows.flatMap(r => r.y);
  const one = regress(allT, allY);
  return freeze({
    rows, k, N,
    full: { sse: sseFull, df: N - 2 * k, params: 2 * k },
    commonSlope: cs ? { sse: cs.sse, df: N - k - 1, params: k + 1, slope: cs.slope, intercepts: cs.intercepts, sxxWithin: cs.sxxW } : null,
    common: one ? { sse: one.sse, df: one.df, params: 2, slope: one.slope, intercept: one.intercept, n: one.n, meanT: one.meanT, sxx: one.sxx } : null,
  });
}

const fTest = (sseBig, dfBig, sseSmall, dfSmall) => {
  // sseBig／dfBig＝比較寬鬆（參數多）的模型；sseSmall／dfSmall＝被檢定的那個縮減模型
  const dfNum = dfSmall - dfBig;
  if (!(dfNum > 0) || !(dfBig > 0) || !isNum(sseBig) || !isNum(sseSmall)) return null;
  if (!(sseBig > 0)) return null; // 殘差是 0：F 無定義（點太少或資料完全落在線上）
  const f = ((sseSmall - sseBig) / dfNum) / (sseBig / dfBig);
  if (!isNum(f) || f < 0) return null;
  return { f, df1: dfNum, df2: dfBig, p: 1 - fCdf(f, dfNum, dfBig) };
};

/**
 * 批次可合併性檢定（Q1E 附錄 B.2.2.1）：先測斜率、後測截距，兩個都用 0.25。
 * 回 { model, slopeTest, interceptTest, alpha }；model 是 'individual'|'commonSlope'|'common'。
 * 只有一批就回 model 'common'（沒有可合併性問題），兩個檢定都是 null。
 */
export function poolability(batches, { alpha = POOL_ALPHA_BATCH } = {}) {
  const bs = checkBatches(batches, 'poolability');
  need(isNum(alpha) && alpha > 0 && alpha < 1, `poolability：alpha 要在 0 與 1 之間，收到 ${alpha}`);
  const a = ancova(bs);
  if (a.k < 2) return freeze({ model: 'common', slopeTest: null, interceptTest: null, alpha, ancova: a, reason: bi('只有一批，沒有可合併性的問題。', 'A single batch raises no poolability question.') });
  const slopeTest = fTest(a.full.sse, a.full.df, a.commonSlope?.sse, a.commonSlope?.df);
  if (slopeTest === null) {
    return freeze({ model: 'individual', slopeTest: null, interceptTest: null, alpha, ancova: a,
      reason: bi('斜率的檢定算不出來（點太少、或某一批的殘差是 0），所以不敢合併，退回各批各自一條線。',
                 'The slope test could not be computed (too few points, or a batch with zero residual), so the data are not pooled and each batch keeps its own line.') });
  }
  if (slopeTest.p < alpha) {
    return freeze({ model: 'individual', slopeTest, interceptTest: null, alpha, ancova: a,
      reason: bi(`各批斜率顯著不同（p = ${sig(slopeTest.p, 3)} < ${alpha}），照 Q1E 附錄 B.2.2.1 不合併，而且不再測截距。`,
                 `The slopes differ significantly (p = ${sig(slopeTest.p, 3)} < ${alpha}); under Q1E Appendix B.2.2.1 the data are not combined and the intercepts are not tested.`) });
  }
  const interceptTest = fTest(a.commonSlope.sse, a.commonSlope.df, a.common?.sse, a.common?.df);
  if (interceptTest === null || interceptTest.p < alpha) {
    return freeze({ model: 'commonSlope', slopeTest, interceptTest, alpha, ancova: a,
      reason: interceptTest === null
        ? bi('斜率可以合併，但截距的檢定算不出來，所以停在「共同斜率、各批各自截距」。',
             'The slopes pool, but the intercept test could not be computed, so the procedure stops at a common slope with individual intercepts.')
        : bi(`斜率可以合併（p = ${sig(slopeTest.p, 3)} ≥ ${alpha}），截距顯著不同（p = ${sig(interceptTest.p, 3)} < ${alpha}）：共同斜率、各批各自截距。`,
             `The slopes pool (p = ${sig(slopeTest.p, 3)} ≥ ${alpha}) but the intercepts differ (p = ${sig(interceptTest.p, 3)} < ${alpha}): a common slope with individual intercepts.`) });
  }
  return freeze({ model: 'common', slopeTest, interceptTest, alpha, ancova: a,
    reason: bi(`斜率與截距都沒有被拒絕（p = ${sig(slopeTest.p, 3)}、${sig(interceptTest.p, 3)}，門檻 ${alpha}），全部批次合併成一條線。`,
               `Neither test rejects (p = ${sig(slopeTest.p, 3)} and ${sig(interceptTest.p, 3)} against ${alpha}), so all batches are combined into a single line.`) });
}

// ── 信賴界限與交點 ──

/** 平均值在第 t 個月的標準誤乘數：sqrt(1/n + (t − t̄)²／Sxx) */
const gOf = (t, n, meanT, sxx) => Math.sqrt(1 / n + (t - meanT) ** 2 / sxx);

/** 單側取 0.95 分位數、雙側取 0.975（Q1E §2.6）。掃交點時算一次就好，不要在迴圈裡一直重算 */
const tCritFor = (sided, df) => tQuantile(sided === 'two' ? 1 - (1 - CONFIDENCE) / 2 : CONFIDENCE, df);

/**
 * 一條線在第 t 個月的信賴界限。
 * line = { n, meanT, sxx, intercept, slope }；s 與 df 由呼叫端給（可能是併出來的均方誤差）。
 * side：'lower'|'upper'；sided：'one'|'two'（決定取 t 分布的 0.95 還是 0.975 分位數）。
 */
export function confidenceLimitAt(line, t, { s, df, side, sided, tCrit = null }) {
  need(isObj(line), `confidenceLimitAt：line 要是一個物件，收到 ${line}`);
  need(['lower', 'upper'].includes(side), `confidenceLimitAt：side 要是 'lower' 或 'upper'，收到 ${side}`);
  need(['one', 'two'].includes(sided), `confidenceLimitAt：sided 要是 'one' 或 'two'，收到 ${sided}`);
  need(isNum(t), `confidenceLimitAt：t 要是數字，收到 ${t}`);
  need(isNum(line.intercept) && isNum(line.slope), `confidenceLimitAt：line 的 intercept 與 slope 要是數字，收到 ${line.intercept}／${line.slope}`);
  const mean = line.intercept + line.slope * t;
  if (!isNum(s) || !isNum(df) || df <= 0) return { mean, limit: null, half: null };
  const tc = tCrit ?? tCritFor(sided, df);
  const half = tc * s * gOf(t, line.n, line.meanT, line.sxx);
  return { mean, limit: side === 'lower' ? mean - half : mean + half, half, tCrit: tc };
}

/**
 * 界限第一次碰到 limit 的月數。沒有碰到就回 null。
 * side 'lower' 配 limit 是下限（界限掉到 limit 以下算碰到）；side 'upper' 配上限。
 */
export function crossingMonths(line, { s, df, side, sided, limit, maxMonths = DEF_MAX_MONTHS }) {
  if (!isNum(limit)) return null;
  need(isNum(maxMonths) && maxMonths > 0, `crossingMonths：maxMonths 要大於 0，收到 ${maxMonths}`);
  const tCrit = isNum(s) && isNum(df) && df > 0 ? tCritFor(sided, df) : null;
  const at = t => confidenceLimitAt(line, t, { s, df, side, sided, tCrit }).limit;
  if (at(0) === null) return null;
  const out = v => (side === 'lower' ? v <= limit : v >= limit);
  if (out(at(0))) return 0;
  let prev = 0;
  for (let t = SCAN_STEP; t <= maxMonths + 1e-9; t += SCAN_STEP) {
    if (out(at(t))) {
      let lo = prev, hi = t;
      for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (out(at(mid))) hi = mid; else lo = mid; }
      return (lo + hi) / 2;
    }
    prev = t;
  }
  return null;
}

// ── 輸入檢查 ──

function checkBatches(batches, where) {
  need(Array.isArray(batches) && batches.length > 0, `${where}：batches 要是至少一批的陣列，收到 ${Array.isArray(batches) ? '空陣列' : typeof batches}`);
  return batches.map((b, i) => {
    const tag = `${where}：第 ${i + 1} 批`;
    need(isObj(b), `${tag}要是一個物件，收到 ${Array.isArray(b) ? '一個陣列' : b}`);
    seriesCheck(b.t, b.y, tag);
    need(b.t.length >= 2, `${tag}至少要兩個點，收到 ${b.t.length} 個`);
    need(new Set(b.t).size >= 2, `${tag}的時間點全部一樣（都是第 ${b.t[0]} 個月）：沒有時間跨度就沒有斜率`);
    return { id: isText(b.id) ? b.id : `batch${i + 1}`, t: [...b.t], y: [...b.y] };
  });
}

const sidesFor = (direction, limits) => {
  if (direction === 'down') return [{ side: 'lower', limit: limits.lower, which: 'lower' }];
  if (direction === 'up') return [{ side: 'upper', limit: limits.upper, which: 'upper' }];
  return [{ side: 'lower', limit: limits.lower, which: 'lower' },
          { side: 'upper', limit: limits.upper, which: 'upper' }];
};

/**
 * 單側還是雙側。Q1E §2.6 照方向訂（會掉＝下側單側、會升＝上側單側、方向不明＝雙側比上下兩條規格），
 * 附錄 B.1 另外寫「只有一條規格時用對應的那一條單側界限」。方向不明但只有一條規格時兩句話沒有交集，
 * 本模組照附錄 B.1 走（一條規格就單側），並在 notes 裡講明這是解讀。
 */
const sidedFor = (direction, lo, hi) => (direction === 'unknown' && lo !== null && hi !== null ? 'two' : 'one');

// ── 主函式 ──

/**
 * 照 Q1E §2.6 與附錄 B.1／B.2 算有效期。
 *
 * batches：[{ id, t:[月], y:[量測值] }]。t 的單位是**月**，y 是這個屬性量到的值（含量 %、降解產物 % 之類）。
 * limits：{ lower, upper }，沒有那一邊就給 null。
 * direction：'down'（會掉）、'up'（會升）、'unknown'（方向不知道或兩邊都可能）。
 * proposedMonths：想核的有效期；給了就回報撐不撐得住。
 * attributeKind：'quantitativeChemical'|'quantitativeOther'|'qualitative'|'microbiological'，用來發 §2.1 的不適用警告。
 * storage：'roomTemperature'|'refrigerated'|'freezer'|'belowMinus20'，用來發 §2.5 的警告。
 *
 * 回傳的物件已凍結；算不出來的地方一律 null，不用 0 頂替。
 */
export function shelfLife({
  batches, limits = {}, direction = 'unknown', proposedMonths = null,
  alphaBatch = POOL_ALPHA_BATCH, maxMonths = DEF_MAX_MONTHS,
  attributeKind = null, storage = null, longTermMonths = null,
} = {}) {
  const bs = checkBatches(batches, 'shelfLife');
  need(DIRECTIONS.includes(direction), `shelfLife：direction 要是 ${DIRECTIONS.join('、')} 其中之一，收到 ${direction}`);
  need(isObj(limits), `shelfLife：limits 要是 { lower, upper } 的物件，收到 ${limits}`);
  const lo = limits.lower ?? null, hi = limits.upper ?? null;
  need(lo === null || isNum(lo), `shelfLife：limits.lower 要是數字或 null，收到 ${lo}`);
  need(hi === null || isNum(hi), `shelfLife：limits.upper 要是數字或 null，收到 ${hi}`);
  need(lo !== null || hi !== null, 'shelfLife：limits 至少要有一邊有數字，兩邊都沒有就沒有東西可以碰');
  if (lo !== null && hi !== null) need(hi > lo, `shelfLife：limits.upper（${hi}）要大於 limits.lower（${lo}）`);
  if (direction === 'down') need(lo !== null, 'shelfLife：direction 是 down 就要有 limits.lower（Q1E §2.6 比的是下側界限對下限）');
  if (direction === 'up') need(hi !== null, 'shelfLife：direction 是 up 就要有 limits.upper（Q1E §2.6 比的是上側界限對上限）');
  need(proposedMonths === null || (isNum(proposedMonths) && proposedMonths > 0), `shelfLife：proposedMonths 要是正數或 null，收到 ${proposedMonths}`);
  need(longTermMonths === null || (isNum(longTermMonths) && longTermMonths > 0), `shelfLife：longTermMonths 要是正數或 null，收到 ${longTermMonths}`);
  // 這兩格打錯字會把 §2.1「定性與微生物屬性不適用」那道關靜悄悄地繞過去，所以不准默默放行
  need(attributeKind === null || ATTRIBUTE_KINDS.includes(attributeKind), `shelfLife：attributeKind 要是 ${ATTRIBUTE_KINDS.join('、')} 其中之一或 null，收到 ${attributeKind}`);
  need(storage === null || STORAGES.includes(storage), `shelfLife：storage 要是 ${STORAGES.join('、')} 其中之一或 null，收到 ${storage}`);

  const warnings = [], notes = [], clauses = [];
  const warn = (zh, en, clause) => { warnings.push(bi(zh, en)); if (clause) clauses.push(clause); };
  const note = (zh, en, clause) => { notes.push(bi(zh, en)); if (clause) clauses.push(clause); };

  // §2.1：明文不適用的屬性
  if (attributeKind === 'qualitative' || attributeKind === 'microbiological') {
    return freeze({
      version: SHELFLIFE_VERSION, applicable: false, direction, sided: null, model: null,
      poolability: null, perBatch: [], s: null, df: null,
      crossMonths: null, crossMonthsWhole: null, governedBy: null, limitHit: null,
      dataMonths: Math.max(...bs.flatMap(b => b.t)), beyondData: null,
      proposedMonths, supportsProposed: null,
      warnings: [bi(`${attributeKind === 'qualitative' ? '定性' : '微生物'}屬性：ICH Q1E §2.1 明文寫這一類不適用這種統計分析，所以這一支不給數字。`,
                    `${attributeKind === 'qualitative' ? 'A qualitative' : 'A microbiological'} attribute: ICH Q1E §2.1 states that this kind of attribute is not amenable to this statistical analysis, so no figure is produced here.`)],
      notes: [], clauses: [Q1E_RULES.notAmenable.clause], sources: [citeQ1E],
    });
  }
  if (attributeKind === 'quantitativeOther') {
    note('這個屬性的動力學一般不知道（pH、溶離度那一類）。Q1E §2.1 允許套用同一套統計，但「若適當」那三個字要自己說得出理由。',
         'The kinetics of this attribute is generally not known (pH, dissolution and the like). Q1E §2.1 permits the same analysis, but the words "if appropriate" have to be argued.',
         Q1E_RULES.unknownKinetics.clause);
  }
  if (storage === 'freezer' || storage === 'belowMinus20') {
    warn('冷凍（或 −20 °C 以下）保存：Q1E §2.5.2／§2.5.3 規定有效期以長期數據為準、逐案審查，附錄 A 的決策樹也不含冷凍品。下面的迴歸照樣算得出來，但不准拿它往長期數據以外外推。',
         'Freezer storage (or below -20 °C): Q1E §2.5.2/§2.5.3 base the shelf life on long-term data assessed case by case, and the Appendix A decision tree excludes frozen products. The regression below still runs, but it may not be extrapolated beyond the long-term data.',
         Q1E_RULES.frozen.clause);
  }
  if (bs.length < MIN_BATCHES) {
    warn(`只有 ${bs.length} 批。Q1E §2.1 要求註冊用的有效期至少三批，所以下面算出來的是附錄 B.1 的單一批次估計值，不是一個核得下來的有效期。`,
         `Only ${bs.length} batch(es). Q1E §2.1 requires a minimum of three batches for a registration shelf life, so what follows is the single-batch estimate of Appendix B.1 rather than a grantable shelf life.`,
         Q1E_RULES.minBatches.clause);
  }

  // 可合併性
  const pool = poolability(bs, { alpha: alphaBatch });
  const a = pool.ancova;
  let lines, s, df;
  if (pool.model === 'common') {
    const c = a.common;
    need(c !== null, 'shelfLife：合併以後的資料算不出一條線（所有點都落在同一個時間？）');
    lines = [{ id: null, n: c.n, meanT: c.meanT, sxx: c.sxx, intercept: c.intercept, slope: c.slope }];
    s = c.df > 0 ? Math.sqrt(c.sse / c.df) : null; df = c.df;
  } else if (pool.model === 'commonSlope') {
    const cs = a.commonSlope;
    lines = a.rows.map((r, i) => ({ id: r.id, n: r.n, meanT: r.meanT, sxx: cs.sxxWithin, intercept: cs.intercepts[i], slope: cs.slope }));
    s = cs.df > 0 ? Math.sqrt(cs.sse / cs.df) : null; df = cs.df;
    note('共同斜率、各批各自截距：平均值的標準誤用組內離差合計（Sxx within）當分母，各批用自己的 n 與 t̄。',
         'Common slope with individual intercepts: the standard error of the mean uses the within-batch sum of squares as its denominator, with each batch contributing its own n and mean time.');
  } else {
    lines = a.rows.map(r => ({ id: r.id, n: r.n, meanT: r.meanT, sxx: r.sxx, intercept: r.intercept, slope: r.slope }));
    s = a.full.df > 0 && isNum(a.full.sse) ? Math.sqrt(a.full.sse / a.full.df) : null; df = a.full.df;
    if (a.k > 1) note('各批各自斜率與截距，但均方誤差取全部批次併出來的那一個（Q1E 附錄 B.2.2.1），不是各批自己的。',
                      'Individual slopes and intercepts, but with the mean square error pooled across all batches as Q1E Appendix B.2.2.1 requires, not each batch\u2019s own.', Q1E_RULES.slopesDiffer.clause);
  }
  if (s === 0) {
    warn('殘差剛好是 0：量測點完全落在一條直線上，信賴帶會塌成那條線，算出來的有效期等於「回歸線碰到規格」，就是本模組規矩 1 要擋的那種答案。真實的安定性數據不會長這樣，先確認餵進來的是量測值而不是模型算出來的曲線。',
         'The residuals are exactly zero: the measurements lie perfectly on a straight line, so the confidence band collapses onto that line and the resulting shelf life is simply where the regression line meets the criterion, which is the answer rule 1 of this module exists to prevent. Real stability data does not look like this; check that what was passed in are measurements and not a curve produced by a model.');
  }
  if (s === null) {
    warn('自由度是 0（點數剛好等於參數個數），算不出殘差標準差，所以給不出信賴界限。Q1E 附錄 B.1 的程序在這裡停住，不是回一個看起來很長的有效期。',
         'The degrees of freedom are zero (as many points as parameters), so the residual standard deviation cannot be estimated and no confidence limit exists. The Appendix B.1 procedure stops here rather than returning a deceptively long shelf life.');
  }

  const sides = sidesFor(direction, { lower: lo, upper: hi }).filter(x => isNum(x.limit));
  const sided = sidedFor(direction, lo, hi);
  if (direction === 'unknown' && sided === 'one') {
    note('方向不知道，但只有一條允收標準。Q1E §2.6 對方向不明的情況說算雙側界限並比上下兩條規格，附錄 B.1 則說只有一條規格時用對應的那一條單側界限。兩句話在這一格沒有交集，本模組照附錄 B.1 走，用單側。這是本模組的解讀。',
         'The direction is unknown but only one acceptance criterion exists. Q1E §2.6 prescribes two-sided limits against both criteria when the direction is unknown, while Appendix B.1 prescribes the corresponding one-sided limit when only one criterion applies. The two sentences do not meet in this case; this module follows Appendix B.1 and uses a one-sided limit. This is this module\u2019s reading.',
         'ICH Q1E §2.6 與附錄 B.1');
  }

  const perBatch = lines.map(line => {
    const hits = sides.map(x => ({ which: x.which, months: crossingMonths(line, { s, df, side: x.side, sided, limit: x.limit, maxMonths }) }))
      .filter(h => h.months !== null);
    hits.sort((p, q) => p.months - q.months);
    const first = hits[0] ?? null;
    return freeze({
      id: line.id, n: line.n, intercept: line.intercept, slope: line.slope, meanT: line.meanT, sxx: line.sxx,
      crossMonths: first ? first.months : null, limitHit: first ? first.which : null,
      allHits: freeze(hits.map(h => freeze(h))),
    });
  });

  const withCross = perBatch.filter(b => b.crossMonths !== null);
  const governing = withCross.length ? withCross.reduce((p, q) => (q.crossMonths < p.crossMonths ? q : p)) : null;
  const crossMonths = governing ? governing.crossMonths : null;

  if (crossMonths === null && s !== null) {
    warn(`在 ${maxMonths} 個月以內，信賴界限都沒有碰到規格。資料幾乎是平的時候會這樣，而那時候帶寬是由分析雜訊決定、不是由降解決定。Q1E §2.4.1.1 對這種情況的規定是「統計分析通常沒有必要，但要說明為什麼省略」，沒有給數字門檻。`,
         `Within ${maxMonths} months the confidence limit never reaches the criterion. This is what nearly flat data look like, and in that case the band width is set by analytical noise rather than by degradation. Q1E §2.4.1.1 answers this case by saying that a statistical analysis is normally unnecessary provided the omission is justified; it sets no numeric threshold.`,
         Q1E_RULES.littleChange.clause);
  }
  if (crossMonths === 0) {
    warn('零時的信賴界限已經在允收標準之外：這組數據一開始就不合格，算出來的有效期是 0，不是「很短」。',
         'The confidence limit is already outside the acceptance criterion at time zero: this data set starts out of specification, and the shelf life is zero rather than merely short.');
  }
  const dataMonths = Math.max(...bs.flatMap(b => b.t));
  const x = longTermMonths ?? dataMonths;
  if (crossMonths !== null && crossMonths > x) {
    note(`交點（${sig(crossMonths)} 個月）超出長期數據涵蓋的 ${sig(x)} 個月。Q1E §2.3：超出去就沒有任何內部檢核可做，所以這個數字還要再過 §2.4／§2.5 的外推上限（src/extrap.js）才是可以核的有效期。`,
         `The crossing (${sig(crossMonths)} months) runs beyond the ${sig(x)} months covered by long-term data. Per Q1E §2.3 no internal check is possible beyond that point, so the figure must still pass the §2.4/§2.5 extrapolation ceilings (src/extrap.js) before it is a grantable shelf life.`,
         Q1E_RULES.noInternalCheck.clause);
  }
  // Q1E §2.1 的那一條講的是「扣掉製造與分析變異之後仍然高於標示量 100%」，所以比的是零時平均值的下側信賴界限，
  // 不是光禿禿的截距。拿 s 當變異的量度是本模組的做法，原文沒有給判準。
  if (lo !== null && hi !== null && lo < 100 && hi > 100 && s !== null) {
    const above = lines.filter(l => {
      const c = confidenceLimitAt(l, 0, { s, df, side: 'lower', sided });
      return isNum(c.limit) && c.limit > 100;
    });
    if (above.length) {
      note(`有 ${above.length} 批的零時平均值扣掉變異之後仍然高於標示量 100%。Q1E §2.1 提醒這會把有效期算長，報告裡要講。`,
           `${above.length} batch(es) sit above 100 percent of label claim at time zero even after allowing for variation. Q1E §2.1 warns that this inflates the estimated shelf life, and it belongs in the report.`,
           Q1E_RULES.releaseAssay.clause);
    }
  }

  return freeze({
    version: SHELFLIFE_VERSION, applicable: true, direction, sided,
    model: pool.model, poolability: pool, perBatch,
    s, df, limits: freeze({ lower: lo, upper: hi }),
    crossMonths, crossMonthsWhole: crossMonths === null ? null : Math.floor(crossMonths),
    governedBy: governing ? governing.id : null, limitHit: governing ? governing.limitHit : null,
    dataMonths, longTermMonths: x, beyondData: crossMonths === null ? null : crossMonths > x,
    proposedMonths, supportsProposed: proposedMonths === null || crossMonths === null ? null : crossMonths >= proposedMonths,
    warnings: freeze(warnings), notes: freeze(notes), clauses: freeze([...new Set(clauses)]), sources: [citeQ1E, citeQ1A],
  });
}

// ── 轉換：原文允許什麼，不替它補 ──

/**
 * Q1E §2.6 與 Q1A(R2) §2.1.9／§2.2.9 允許的轉換，以及原文怎麼說要怎麼挑。
 * 本模組不提供自動選轉換：原文說的是「由降解關係的性質決定」，不是「哪一條比較直就用哪一條」。
 */
export function transformOptions() {
  return freeze({
    scales: [
      { id: 'arithmetic', name: bi('算術尺度', 'arithmetic scale'), clause: 'ICH Q1E §2.6' },
      { id: 'logarithmic', name: bi('對數尺度', 'logarithmic scale'), clause: 'ICH Q1E §2.6' },
    ],
    forms: [
      { id: 'linear', name: bi('線性', 'linear'), clause: 'ICH Q1A(R2) §2.1.9／§2.2.9' },
      { id: 'quadratic', name: bi('二次', 'quadratic'), clause: 'ICH Q1A(R2) §2.1.9／§2.2.9' },
      { id: 'cubic', name: bi('三次', 'cubic'), clause: 'ICH Q1A(R2) §2.1.9／§2.2.9' },
      { id: 'nonLinear', name: bi('非線性（Q1E 只寫「非線性」，沒有再細分）', 'non-linear (Q1E says only "non-linear" and does not subdivide)'), clause: 'ICH Q1E §2.6' },
    ],
    notInText: freeze([
      bi('倒數轉換：Q1E 與 Q1A(R2) 全文都沒有提過。要用就是超出原文，要自己說明並且照 Q1A(R2) §2.1.9 檢定適配度。',
         'A reciprocal transformation appears nowhere in Q1E or Q1A(R2). Using one goes beyond the text and has to be justified, with the goodness of fit tested as Q1A(R2) §2.1.9 requires.'),
      bi('「哪一條比較直就用哪一條」：原文沒有這條規則。兩份文件講的都是「由降解關係的性質決定要不要轉換」，也就是先講機轉，不是先比線性度。',
         'Picking whichever transform looks straightest is not a rule the text contains. Both documents say that the nature of the degradation relationship determines whether to transform; the mechanism comes first, not the linearity.'),
    ]),
    howToChoose: Q1E_RULES.transform,
    parent: Q1E_RULES.transformParent,
    goodnessOfFit: bi('Q1A(R2) §2.1.9／§2.2.9 要求檢定假設的降解線或曲線的適配度。本專案的適配度檢定在 src/fit.js（純誤差檢定，lack-of-fit）。',
                      'Q1A(R2) §2.1.9/§2.2.9 requires the goodness of fit to the assumed degradation line or curve to be tested. The lack-of-fit test for this project lives in src/fit.js.'),
  });
}

// ── 跟 src/fit.js 接起來 ──

/**
 * src/fit.js 的 points（[{ tempC, days, remainingPct, batch }]）→ 本模組吃的 batches。
 * 只取某一個儲存溫度的點：Q1E 的迴歸是單一儲存條件下對時間做的，把好幾個溫度混進同一條迴歸是錯的。
 * 沒有 batch 標記的點全部算同一批（id 'batch1'）。湊不出任一批兩個點就回 null，不硬給。
 */
export function batchesFromPoints(points, { tempC, daysPerMonth = 30.4375, tol = 1e-9 } = {}) {
  need(Array.isArray(points), `batchesFromPoints：points 要是陣列，收到 ${typeof points}`);
  need(isNum(tempC), `batchesFromPoints：tempC 要是數字，收到 ${tempC}`);
  need(isNum(daysPerMonth) && daysPerMonth > 0, `batchesFromPoints：daysPerMonth 要大於 0，收到 ${daysPerMonth}`);
  const at = points.filter(p => isObj(p) && isNum(p.tempC) && Math.abs(p.tempC - tempC) <= tol && isNum(p.days) && isNum(p.remainingPct));
  if (!at.length) return null;
  const byBatch = new Map();
  at.forEach(p => {
    const id = isText(p.batch) ? p.batch : 'batch1';
    if (!byBatch.has(id)) byBatch.set(id, { id, t: [], y: [] });
    const b = byBatch.get(id);
    b.t.push(p.days / daysPerMonth); b.y.push(p.remainingPct);
  });
  const out = [...byBatch.values()].filter(b => b.t.length >= 2 && new Set(b.t).size >= 2);
  return out.length ? freeze(out.map(b => freeze({ id: b.id, t: freeze(b.t), y: freeze(b.y) }))) : null;
}

export const SHELFLIFE_DEFAULTS = freeze({
  confidence: CONFIDENCE, alphaBatch: POOL_ALPHA_BATCH, alphaNonBatch: POOL_ALPHA_NONBATCH,
  minBatches: MIN_BATCHES, maxMonths: DEF_MAX_MONTHS, scanStepMonths: SCAN_STEP,
});

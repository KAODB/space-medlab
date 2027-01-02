// 效價這個終點：把 src/weibull.js（A2）算出來的效價曲線配上合格線，另外算一列「瓶上的溫度監測標籤走了幾成」。
// 介面照 docs/非一級模型介面.md，回傳用 kinetics.js 的 result() 組。
// 純計算：只 import ./kinetics.js，不碰畫面、不連網、不讀檔；A2 的結果、分級表與使用者填的數字都由呼叫端傳進來。
//
// 為什麼分成三支，而且三支算的不是同一件事：
//   1. potencyEndpoint  ——  A2 的效價曲線 ＋ 使用者填的合格線。曲線是模型算的，線是規格那一邊的事。
//   2. vvmUsed          ——  疫苗瓶溫度監測標籤（VVM）走了幾成。這一列就算沒有這支疫苗的動力學參數也算得出來，
//                           因為它算的是標籤、不是疫苗。
//   3. potencyFromAssay ——  不是疫苗的蛋白質藥：沒有生物活性數據時，把剩餘含量當成效價的上限。
//
// 界線與速率的差別（整支的關鍵，寫清楚免得有人把它讀成預測）：
//   分級表給的是「那一型標籤在某個溫度要多久走到終點」。世衛原文把標籤定義成配合疫苗耐熱曲線、而且留安全邊際
//   （WHO/IVB/06.10 印刷頁碼第 4 頁：VVMs are designed to meet the vaccine's heat stability curve, allowing a margin of safety），
//   所以「貼 VVM30 的疫苗至少跟 VVM30 標籤一樣耐熱」是界線，不是量到的衰減速率。A2 刻意沒有把它接進 potencyLog：
//   接進去會長出一條看起來合理、意思完全錯的曲線。這裡把它接在它自己的終點 vvmUsedPct 上，
//   而且只說「至少撐得住多久」，不說「會掉多少」。
//
// 界線往哪一邊取（這是 D3 的判斷，不是原文寫的）：
//   原文 +5 °C 那一欄寫的是「> 4 years」「> 3 years」「> 2 years」，只有 VVM2 寫確定的 225 days。
//   這裡照字面取 4、3、2 年（×365.25 天），也就是**把界線取在最緊的那一邊**。τ 在分母，τ 取小 → 算出來的成數偏高
//   → 碰到 100 ％ 的那一天偏早。所以這一列報的每一個數字都是「至少撐得住」那個方向的，不會把耐熱講得比原文好。
//   這一條在 NOTE_BOUND 裡會跟著結果走到畫面上。
//
// 溫度怎麼換（照標籤自己被定義的形式）：
//   Table 1 的註腳寫「VVM (Arrhenius) reaction rates determined at two temperature points」，標籤的速率本來就是
//   阿瑞尼士式、在兩個溫度點上定出來的。所以 τ(T) 在 1/T 對 ln τ 上做**分段**直線內插，表上的溫度剛好還原表上的天數。
//   為什麼是分段、不是一條：同一張表 +25↔+37 那一段三型都得出 119 kJ/mol，+5↔+25 那一段只有 70–96 kJ/mol，
//   因為 +5 °C 那一格是界線、不是標籤真正的反應速率（拿 +25↔+37 那條線外推到 +5 °C，VVM30 會變成 16.8 年）。
//   硬配一條直線等於把那個落差抹平。歷程只要有一點超出表的溫度範圍就回 null，不外插。
//
// 不准做的事：不改 Weibull 模型與它的資料檔（src/weibull.js、data/kin-weibull.json 是 A2 的）、
// 不替任何疫苗內建合格線（每一支不一樣，要使用者填）、不改 kinetics.js／prior.js／assay.js／plan.js。

import { result, integrate } from './kinetics.js';

export const KIND = 'potency';                    // potencyEndpoint 回傳的 kind
export const VVM_KIND = 'vvm';                    // vvmUsed 回傳的 kind（跟效價分開，firstToFail 才看得出是標籤那一列）
export const FROM_ASSAY_KIND = 'potencyFromAssay';

const SCHEMA = 'potency/1';
const GAPS = ['unmeasured', 'notFound'];
const READ_LEVELS = ['fulltext', 'abstract', 'document'];
const BOUNDS = ['exact', 'atLeast'];
const K0 = 273.15;
export const DAYS_PER_YEAR = 365.25;              // 跟 kinetics.js 的 DAYS_PER_MONTH ＝ 365.25 ÷ 12 同一個年長

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`potency：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isText = x => typeof x === 'string' && x.trim() !== '';
const isBi = x => isText(x?.zh) && isText(x?.en);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => String(Number(x.toPrecision(n)));

// 從 A2 的終點只接這兩格過來。其他的要嘛 result() 自己照登記表與曲線填（id、name、unit、direction、final、
// daysToLimit，手填會被擋下來），要嘛這一支自己重寫（why、sources、limit、limitSource）。
const PICK = ['grade', 'gapKind'];

/** 從上一支的終點只留下 result() 願意收的那幾格 */
function strip(e) {
  return Object.fromEntries(PICK.filter(k => k in e && !(k === 'gapKind' && e.gapKind == null)).map(k => [k, e[k]]));
}

// ── 公開的效價判準：攤開給人對帳，一條都不會被自動套用 ──
//
// 指令裡那句「不得低於標示量的幾成」在原文裡找不到。查到的是四條各自不同的判準，而且：
//   (a) 每一條都綁在一個**加速試驗**上（在 +37 °C 放 7 天或 14 天），不是放在儲存條件下的規格；
//   (b) 口服小兒麻痺疫苗那一條是 0.5 log10，不是 1 log10。
// 所以「掉一個 log10 算不合格」不是一體適用的線。這幾條只當使用者填線時的參考，程式不替任何疫苗套用。

const WHO_IVB0610 = freeze({
  text: 'WHO/IVB/06.10，Temperature sensitivity of vaccines，World Health Organization，2006',
  url: 'https://iris.who.int/items/565e3c0b-df09-42f6-ade2-694fb7c01640',
});

export const POTENCY_RULES = freeze({
  what: bi(
    '公開查得到的效價判準，一條一條附條號、原文片語與出處。這幾條都是加速試驗的允收標準，不是儲存條件下的規格，'
    + '而且每一支疫苗的線不一樣——放在這裡是給填線的人對帳用的。',
    'The publicly verifiable potency criteria, each with its clause, the wording it comes from and its source. Every one of them '
    + 'is an acceptance criterion for an accelerated test rather than a specification under storage conditions, and the line '
    + 'differs from vaccine to vaccine; they are here for whoever fills the line in to check against.'),
  notApplied: bi(
    '這幾條沒有任何一條會被自動套用。合格線一律由呼叫端傳進來（minPotencyPct／maxLogLoss）；沒有填就是沒有線，'
    + 'limit 與第幾天碰到規格都是 null。',
    'Not one of these is applied automatically. The line always comes in from the caller, through minPotencyPct or maxLogLoss; '
    + 'with nothing entered there is no line, and both the limit and the day of crossing it are null.'),
  rules: [
    {
      id: 'measles',
      name: bi('凍乾麻疹疫苗與含麻疹成分疫苗的耐熱要求', 'The heat-stability requirement for freeze-dried measles and measles-containing vaccines'),
      clause: 'WHO/IVB/06.10 §10.1，印刷頁碼第 27 頁（PDF 第 37 頁）',
      quote: 'Freeze-dried vaccine should retain at least 1000 live virus particles in each human dose at the end of incubation at 37°C for seven days',
      quote2: 'If, during incubation, the virus titer has been decreased, then it shall have done so by not more than 1 log10',
      source: WHO_IVB0610,
      where: bi('印刷頁碼第 27 頁（PDF 第 37 頁）第 10.1 節，原文列成兩個 indices of stability，引文 (162)',
        'Printed page 27 (PDF page 37), section 10.1, where the source sets it out as two indices of stability, its reference (162)'),
      readLevel: 'document',
      note: bi(
        '兩條要同時成立：剩下的活病毒量要夠，而且掉的幅度不超過 1 log10。兩條都綁在「+37 °C 放 7 天」這個加速試驗上，'
        + '不是「放在 2–8 °C 多久之內效價不得低於多少」。',
        'Both conditions hold at once: enough live virus has to remain and the drop must not exceed 1 log10. Both are tied to '
        + 'an accelerated test of seven days at +37 °C rather than to how long potency must hold at 2-8 °C.'),
    },
    {
      id: 'mmr',
      name: bi('腮腺炎、德國麻疹與其混合疫苗的耐熱要求', 'The heat-stability requirement for mumps and rubella vaccines and their combinations'),
      clause: 'WHO/IVB/06.10 §10.2，印刷頁碼第 27 頁（PDF 第 37 頁）',
      quote: 'the geometric mean virus titer must not have decreased by more than 1 log10 infective units during incubation',
      quote2: null,
      source: WHO_IVB0610,
      where: bi('印刷頁碼第 27 頁（PDF 第 37 頁）第 10.2 節，引文 (163)', 'Printed page 27 (PDF page 37), section 10.2, its reference (163)'),
      readLevel: 'document',
      note: bi(
        '同一段還要求幾何平均感染力價不低於每人用量所需的最低感染單位（3 log10）。試驗條件是至少三個容器、+37 °C 放 7 天。',
        'The same passage also requires the geometric mean infectious titre to stay at or above the minimum infective units per '
        + 'human dose, 3 log10. The test is run on at least three containers over seven days at +37 °C.'),
    },
    {
      id: 'yellowFever',
      name: bi('黃熱病疫苗的耐熱要求', 'The heat-stability requirement for yellow fever vaccine'),
      clause: 'WHO/IVB/06.10 第 11 節，印刷頁碼第 30 頁（PDF 第 40 頁）',
      quote: 'the mean titer loss should be less than 1 log10 after two weeks\u2019 incubation at 37°C',
      quote2: 'the vaccine should retain 1000 mouse LD50 or the equivalent in plaque-forming units (PFUs) per human dose',
      source: WHO_IVB0610,
      where: bi('印刷頁碼第 30 頁（PDF 第 40 頁），Figure 7 上方那一段，原文標成判準 (A) 與 (B)，引文 (167)',
        'Printed page 30 (PDF page 40), the paragraph above Figure 7, where the source labels them criteria (A) and (B), its reference (167)'),
      readLevel: 'document',
      note: bi('這一條的加速試驗是兩週，不是七天。所以連「幾天的 1 log10」都不是跨疫苗一致的。',
        'The accelerated test here runs for two weeks rather than seven days, so not even the number of days behind the one-log figure is the same from vaccine to vaccine.'),
    },
    {
      id: 'opv',
      name: bi('口服小兒麻痺疫苗的耐熱要求', 'The heat-stability requirement for oral poliovirus vaccine'),
      clause: 'WHO/IVB/06.10 §12.4，印刷頁碼第 37 頁（PDF 第 47 頁）',
      quote: 'they did not lose more than 0.5 log10 CCID50',
      quote2: null,
      source: WHO_IVB0610,
      where: bi('印刷頁碼第 37 頁（PDF 第 47 頁），重水安定化那一段，原文寫成 within the limit of requirements，引文 (189)',
        'Printed page 37 (PDF page 47), the passage on stabilisation with heavy water, where the source phrases it as being within the limit of requirements, its reference (189)'),
      readLevel: 'document',
      note: bi(
        '這一條是 0.5 log10，不是 1 log10：「掉一個 log10 算不合格」套到口服小兒麻痺疫苗身上會鬆一倍。'
        + '試驗條件是 +37 °C 放 7 天。',
        'This line is 0.5 log10 rather than 1: applying a one-log criterion to oral poliovirus vaccine would be twice as '
        + 'permissive as its own. The test runs for seven days at +37 °C.'),
    },
  ],
});

// ── 會跟著結果走的幾句話 ──

const NOTE_USER_LIMIT = bi(
  '合格線是使用者自己填的，不是藥典或原廠的公開規格。',
  'The acceptance line was entered by the user and is not a published pharmacopoeial or manufacturer specification.');

const NOTE_NO_LIMIT_SIMPLE = bi(
  '沒有填合格線，所以算不出第幾天不合格。這個終點是上限不是量到的效價，線要填多少是規格那一邊的事：'
  + '填 minPotencyPct（效價不得低於百分之幾）就算得出「最晚不會更晚」的那一天。',
  'No acceptance line was entered, so no day of failing it can be computed. This endpoint is an upper bound rather than a measured '
  + 'potency and where the line sits belongs to the specification side: entering minPotencyPct, the lowest acceptable potency in '
  + 'per cent, is enough to get the latest day on which it can be crossed.');

const NOTE_NO_LIMIT = bi(
  '沒有填合格線，所以算不出第幾天不合格。每一支疫苗的線不一樣，程式不替任何疫苗內建一條：'
  + '公開查得到的那幾條（麻疹、腮腺炎與德國麻疹、黃熱病各是 1 log10，口服小兒麻痺疫苗是 0.5 log10）都綁在 +37 °C 放 7 到 14 天的加速試驗上，'
  + '不是儲存條件下的規格，拿來當這一趟的線會錯。要線就填 minPotencyPct（效價不得低於百分之幾）或 maxLogLoss（最多掉幾個 log10）。',
  'No acceptance line was entered, so no day of failing it can be computed. The line differs from vaccine to vaccine and none is '
  + 'built in for any of them: the publicly verifiable ones - 1 log10 for measles, for mumps and rubella and for yellow fever, '
  + '0.5 log10 for oral poliovirus vaccine - are all tied to an accelerated test of seven to fourteen days at +37 °C rather than '
  + 'to storage conditions, and using one as the line for this run would be wrong. To get a line, enter minPotencyPct, the lowest '
  + 'acceptable potency in per cent, or maxLogLoss, the largest acceptable loss in log10.');

const NOTE_TWO_LINES = (pct, logLoss, equivPct) => bi(
  `兩條線都填了，而且指的不是同一個位置：效價不得低於 ${sig(pct, 3)} ％，換算是掉 ${sig(Math.log10(100 / pct), 3)} 個 log10；`
  + `另外填的最多掉 ${sig(logLoss, 3)} 個 log10，換算是效價 ${sig(equivPct, 3)} ％。兩條各自算各自的，沒有替誰調整。`,
  `Both lines were entered and they do not sit in the same place: a potency floor of ${sig(pct, 3)} per cent amounts to a loss of `
  + `${sig(Math.log10(100 / pct), 3)} log10, while the loss ceiling of ${sig(logLoss, 3)} log10 amounts to a potency of `
  + `${sig(equivPct, 3)} per cent. Each line is applied to its own curve and neither was adjusted to match the other.`);

const NOTE_BOUND = bi(
  '這一列的每一個數字都是界線，不是預測。分級表 +5 °C 那一欄原文寫的是「> 4 years」「> 3 years」「> 2 years」'
  + '（只有 VVM2 寫確定的 225 days），這裡照字面取 4、3、2 年，也就是把界線取在最緊的那一邊：'
  + '到終點的天數取小，算出來的成數就偏高、碰到 100 ％ 的那一天就偏早。所以這一列只能讀成「這支疫苗至少撐得住多久」，'
  + '不能讀成「它會掉多少效價」。',
  'Every figure in this row is a bound rather than a prediction. The +5 °C column of the grading table reads as more than four, '
  + 'three and two years in the source, with only VVM2 carrying a definite 225 days, and those are taken here at face value as '
  + '4, 3 and 2 years, which is the tight side of the bound: a shorter time to end point makes the share read high and the day of '
  + 'reaching 100 per cent read early. The row can therefore be read as how long the vaccine at least keeps, and not as how much '
  + 'potency it loses.');

const NOTE_LABEL_NOT_POTENCY = bi(
  '標籤不是效價。世衛原文把標籤定義成「配合疫苗的耐熱曲線、而且留了安全邊際」（VVMs are designed to meet the vaccine\u2019s '
  + 'heat stability curve, allowing a margin of safety，印刷頁碼第 4 頁），所以標籤走完的時候效價還沒有掉到不能用；'
  + '反過來不成立——標籤沒走完只代表還沒掉到該丟的程度，不代表沒掉。兩者之間的換算查不到：'
  + '原文只說口服小兒麻痺疫苗試過、相關性良好，沒有給換算式，也沒有給別的疫苗的相關性。',
  'The label is not the potency. The source defines it as designed to meet the vaccine\u2019s heat stability curve, allowing a '
  + 'margin of safety, on printed page 4, so when the label has run out the potency has not yet fallen to the point of being '
  + 'unusable. The converse does not follow: a label that has not run out means only that the fall has not reached the point of '
  + 'discarding, not that there has been none. No conversion between the two was found - the source says the correlation was '
  + 'tested with oral poliovirus vaccine and found good, and gives neither a conversion nor a correlation for any other vaccine.');

const NOTE_TYPE_IS_PER_PRODUCT = bi(
  '哪一支疫苗貼哪一型標籤，要看那一批產品本身，程式不替任何疫苗猜。原文明講同一種疫苗、不同廠牌可能被分到不同型'
  + '（Manufacturer X\u2019s BCG might use a VVM30 while manufacturer Y\u2019s BCG needs a VVM14，印刷頁碼第 5 頁）。',
  'Which label category a vaccine carries is a property of the product itself and is never guessed here. The source states that '
  + 'the same vaccine from different manufacturers may fall into different categories: one manufacturer\u2019s BCG might use a '
  + 'VVM30 while another\u2019s BCG needs a VVM14, on printed page 5.');

const NOTE_SEGMENTS = bi(
  '中間溫度是在 1/T 對 ln（到終點的天數）上做分段直線內插的——標籤自己的速率就是阿瑞尼士式、在兩個溫度點上定出來的'
  + '（Table 1 註腳）。刻意不配成一條直線：同一張表 +25 到 +37 °C 那一段，三型都折合 119 kJ/mol；'
  + '+5 到 +25 °C 那一段只有 70 到 96 kJ/mol，因為 +5 °C 那一格是界線、不是標籤真正的反應速率'
  + '（拿 +25↔+37 那條線外推到 +5 °C，VVM30 會變成 16.8 年，表上只寫 > 4 年）。配成一條會把這個落差抹平。',
  'Temperatures in between come from a piecewise straight line in the reciprocal of absolute temperature against the logarithm of '
  + 'the days to end point, the Arrhenius form on which the label\u2019s own rate is defined from two temperature points, as the '
  + 'footnote to Table 1 states. Fitting a single line was deliberately avoided: across the same table the +25 to +37 °C segment '
  + 'works out at 119 kJ/mol for all three categories that have it, while the +5 to +25 °C segment gives only 70 to 96 kJ/mol, '
  + 'because the +5 °C cell is a bound rather than the label\u2019s real reaction rate - carrying the +25 to +37 °C line down to '
  + '+5 °C would put VVM30 at 16.8 years where the table says more than four. A single line would flatten that gap away.');

const NOTE_FREEZE = minC => bi(
  `這一趟有降到 0 °C 以下的時候（最低 ${sig(minC, 3)} °C），標籤看不到結凍造成的損失：它是累積熱暴露的指示器`
  + '（原文第 2 節第一句 Heat impact on vaccines is cumulative），同一份文件把監測結凍列成別的工具。'
  + '所以這一列算出來的成數與結凍無關，不能拿來說那一趟的疫苗沒事。',
  `This run spends time below 0 °C (down to ${sig(minC, 3)} °C), and the label does not show losses caused by freezing: it is a `
  + 'cumulative indicator of heat exposure - the opening sentence of section 2 reads that heat impact on vaccines is cumulative - '
  + 'and the same document lists separate tools for monitoring freezing. The share computed in this row therefore says nothing '
  + 'about the freezing, and cannot be used to say the vaccine came through it.');

const NOTE_UPPER_BOUND = bi(
  '分子還在不代表活性還在：含量分析看得到的是分子有沒有被拆掉，看不到摺疊、聚集、去醯胺化之後分子還在但活性沒了的那些。'
  + '沒有這個藥自己的生物活性數據，含量只能當成效價的**上限**——真正的效價只會比這一條低，不會比它高。',
  'A molecule still being there does not mean the activity is: a content assay sees whether the molecule has been taken apart and '
  + 'not the cases where misfolding, aggregation or deamidation leave the molecule in place and the activity gone. Without biological '
  + 'activity data for the product itself, content can only stand as an upper bound on potency: the real potency can be below this '
  + 'curve and not above it.');

const NOTE_UPPER_BOUND_LIMIT = pct => bi(
  `合格線 ${sig(pct, 3)} ％ 掛在上限那一條曲線上，所以碰到線的那一天是「最晚」不會比它更晚：`
  + '真正的效價只會比這一條早碰到線。這一天不是預測，是一個不會更樂觀的界線。',
  `The line of ${sig(pct, 3)} per cent is attached to the upper-bound curve, so the day it is crossed is the latest it can be `
  + 'crossed: the real potency can only reach the line sooner. That day is a bound that cannot be more optimistic, not a prediction.');

// ── 分級表 ──

const tables = new WeakSet();

/** 載入並對帳 data/potency.json。規矩跟 kinetics.js 的 loadKin 同一套：null 要說得出是哪一種空，每一格數字都要核得回去 */
export function loadPotency(json) {
  need(isObj(json), 'loadPotency：資料不是物件');
  need(json.schema === SCHEMA, `loadPotency：schema 要是 ${SCHEMA}，收到 ${json.schema}`);
  need(isBi(json.what) && isText(json.generatedBy), 'loadPotency：缺 what（中英文各一句）或 generatedBy');
  need(isObj(json.sources) && Object.keys(json.sources).length > 0, 'loadPotency：sources 是空的');
  need(Array.isArray(json.gaps), 'loadPotency：缺 gaps（查不到什麼要照實寫，沒有就放空陣列）');

  const lib = structuredClone(json);
  for (const [k, s] of Object.entries(lib.sources)) {
    const at = `loadPotency：出處「${k}」`;
    need(isObj(s) && isText(s.text), `${at}沒有寫文字（文件編號、版本或年份）`);
    need(isText(s.url) && /^https:\/\//.test(s.url), `${at}的 url 要是 https 網址，收到 ${s.url}`);
    // 這一份全部是官方文件（世界衛生組織），沒有 PMID：照共同段落第 2 條驗文件編號或年份＋網址
    need(/\d{4}/.test(s.text) || /[A-Z]{2,}[- ]?\d/.test(s.text), `${at}的文字要有文件編號或年份：${s.text}`);
  }
  lib.gaps.forEach((g, i) => need(isBi(g), `loadPotency：第 ${i + 1} 條 gaps 缺中文或英文`));

  const v = lib.vvm;
  need(isObj(v) && isBi(v.what), 'loadPotency：缺 vvm.what');
  need(isNum(v.limitPct) && v.limitPct > 0, `loadPotency：vvm.limitPct 要是大於 0 的數字，收到 ${v.limitPct}`);
  need(isBi(v.limitNote), 'loadPotency：缺 vvm.limitNote（100 ％ 是什麼意思）');
  for (const key of ['endPoint', 'marginOfSafety', 'arrheniusFootnote']) {
    const q = v[key], at = `loadPotency：vvm.${key}`;
    need(isObj(q) && isText(q.clause) && isText(q.quote), `${at}要有條號與原文片語`);
    need(isText(q.source) && isObj(lib.sources[q.source]), `${at}的出處「${q?.source}」不在 sources 裡`);
    need(isBi(q.where), `${at}沒有寫在原文的哪裡`);
    need(!('note' in q) || isBi(q.note), `${at}的 note 要中英文都有`);
  }

  need(isObj(v.types) && Object.keys(v.types).length > 0, 'loadPotency：vvm.types 是空的');
  for (const [type, ty] of Object.entries(v.types)) {
    const at = `loadPotency：標籤型別「${type}」`;
    need(isBi(ty.name) && isText(ty.category), `${at}缺名稱或 category`);
    need(Array.isArray(ty.cells) && ty.cells.length > 0, `${at}缺 cells`);
    const temps = new Set();
    ty.cells.forEach((c, i) => {
      const where = `${at}第 ${i + 1} 格（${c?.tempC} °C）`;
      need(isObj(c), `${where}要是物件`);
      need(isNum(c.tempC), `${where}的 tempC 要是數字`);
      need(!temps.has(c.tempC), `${where}的溫度重複了`);
      temps.add(c.tempC);
      need(c.days === null || (isNum(c.days) && c.days > 0), `${where}的 days 要是大於 0 的數字或 null，收到 ${c.days}`);
      need(isText(c.reported), `${where}沒有寫原文逐字怎麼報的`);
      need(c.conversion === null || isText(c.conversion), `${where}的 conversion 要是換算的算式或 null`);
      need(isText(c.source) && isObj(lib.sources[c.source]), `${where}的出處「${c.source}」不在 sources 裡——沒有一手出處的數字不收`);
      need(isBi(c.where), `${where}沒有寫數字在原文的哪裡`);
      need(READ_LEVELS.includes(c.readLevel), `${where}的 readLevel 只能是 ${READ_LEVELS.join('／')}，收到 ${c.readLevel}`);
      need(!('note' in c) || isBi(c.note), `${where}的 note 要中英文都有`);
      if (c.days === null) {
        need(GAPS.includes(c.gapKind), `${where}是 null，gapKind 只能是 ${GAPS.join(' 或 ')}：${c.gapKind}`);
        need(c.bound === null, `${where}沒有數字，bound 就要是 null`);
      } else {
        need((c.gapKind ?? null) === null, `${where}有數字，不該有 gapKind`);
        need(BOUNDS.includes(c.bound), `${where}的 bound 只能是 ${BOUNDS.join(' 或 ')}（exact＝原文就是這個數字、atLeast＝原文寫「>」），收到 ${c.bound}`);
      }
    });
    ty.cells.sort((a, b) => a.tempC - b.tempC);
  }
  tables.add(freeze(lib));
  return lib;
}

/** 表上有哪幾型標籤 */
export function vvmTypes(table) {
  need(tables.has(table), 'vvmTypes 的參數要是 loadPotency() 的回傳值');
  return Object.keys(table.vvm.types);
}

/** 某一型標籤有數字的那幾格（照溫度由低到高） */
function cellsOf(table, type) {
  const ty = table.vvm.types[type];
  need(isObj(ty), `potency：分級表裡沒有「${type}」這一型，表上有的是 ${Object.keys(table.vvm.types).join('、')}`);
  return ty.cells.filter(c => isNum(c.days));
}

/**
 * 那一型標籤在溫度 tempC 要幾天走到終點。表上的溫度剛好還原表上的天數；
 * 中間的溫度在 1/T 對 ln τ 上分段直線內插；超出表的溫度範圍回 null（不外插）。
 */
export function vvmTau(table, type, tempC) {
  need(tables.has(table), 'vvmTau 的第一個參數要是 loadPotency() 的回傳值');
  need(isText(type), `vvmTau：type 要是字串，收到 ${JSON.stringify(type)}`);
  need(isNum(tempC), `vvmTau：tempC 要是數字，收到 ${tempC}`);
  const cells = cellsOf(table, type);
  if (cells.length === 0) return null;
  const exact = cells.find(c => c.tempC === tempC);
  if (exact) return exact.days;                                   // 表上的溫度一字不差地還原
  if (tempC < cells[0].tempC || tempC > cells.at(-1).tempC) return null;
  const hi = cells.findIndex(c => c.tempC > tempC);               // 內插的那一段
  const a = cells[hi - 1], b = cells[hi];
  const xa = 1 / (a.tempC + K0), xb = 1 / (b.tempC + K0), x = 1 / (tempC + K0);
  return Math.exp(Math.log(a.days) + (Math.log(b.days) - Math.log(a.days)) * (x - xa) / (xb - xa));
}

/** 那一型標籤的溫度範圍（有數字的格子的上下緣）。一格都沒有回 null */
export function vvmRange(table, type) {
  need(tables.has(table), 'vvmRange 的第一個參數要是 loadPotency() 的回傳值');
  need(isText(type), `vvmRange：type 要是字串，收到 ${JSON.stringify(type)}`);
  const cells = cellsOf(table, type);
  return cells.length === 0 ? null : freeze({ loC: cells[0].tempC, hiC: cells.at(-1).tempC });
}

/**
 * 瓶上的溫度監測標籤走了幾成。
 *
 * @param type     標籤型別（'VVM30' 等），由使用者填——程式不替任何疫苗猜是哪一型。
 * @param history  kinetics.js 的 historyOf() 或 constantHistory() 回傳值。
 * @param ctx      { table: loadPotency() 的回傳值（必要）, grade: 蓋過等級 }。
 *
 * 回標準結果（只有 vvmUsedPct 一個終點，limit 是 100）再多一格 extra：
 *   { type, bound: true, tempRangeC, outOfRangeC }
 * 歷程有任何一點超出表的溫度範圍 → 整列回 grade:'空'、gapKind:'notFound'，不外插。
 */
export function vvmUsed(type, history, ctx = {}) {
  need(isText(type), `vvmUsed：type 要是字串（標籤型別），收到 ${JSON.stringify(type)}`);
  need(isObj(ctx), 'vvmUsed：ctx 要是物件');
  const table = ctx.table ?? null;
  need(tables.has(table), 'vvmUsed：要把 data/potency.json 載入後的表從 ctx.table 傳進來（loadPotency() 的回傳值）');
  const { tDays, tempC, minC } = history ?? {};
  need(Array.isArray(tDays) && Array.isArray(tempC) && Array.isArray(minC),
    'vvmUsed：history 要是 kinetics.js 的 historyOf() 或 constantHistory() 回傳值');
  // 出界檢查在積分之前，所以這裡要先把形狀擋住：非數字漏過去會被當成「超出範圍」默默回 null
  need(tempC.length === tDays.length && minC.length === tDays.length,
    `vvmUsed：history 的 tDays 有 ${tDays.length} 點、tempC 有 ${tempC.length} 點、minC 有 ${minC.length} 點，要等長`);
  need(tDays.every(isNum) && tempC.every(isNum), 'vvmUsed：history 的 tDays 與 tempC 有不是數字的點');
  const ty = table.vvm.types[type];
  need(isObj(ty), `vvmUsed：分級表裡沒有「${type}」這一型，表上有的是 ${Object.keys(table.vvm.types).join('、')}`);

  const t = [...tDays];
  const range = vvmRange(table, type);
  const limit = table.vvm.limitPct;
  const limitSource = `${table.vvm.endPoint.quote}（${table.vvm.endPoint.clause}，${table.sources[table.vvm.endPoint.source].text}）`;
  const cells = cellsOf(table, type);
  const cite = [...new Set(cells.map(c => table.sources[c.source].text))];
  const frozen = minC.some(v => isNum(v) && v < 0);

  const assumptions = [NOTE_BOUND, NOTE_LABEL_NOT_POTENCY, NOTE_TYPE_IS_PER_PRODUCT];
  if (cells.length > 2) assumptions.push(NOTE_SEGMENTS);
  if (frozen) assumptions.push(NOTE_FREEZE(Math.min(...minC.filter(isNum))));
  const gapsOf = ty.cells.filter(c => c.days === null);
  if (gapsOf.length) {
    assumptions.push(bi(
      `${type} 在 ${gapsOf.map(c => `${c.tempC} °C`).join('、')} 原文沒有數字（${gapsOf.map(c => c.reported).join('；')}），`
      + `所以這一型只靠 ${cells.map(c => `${c.tempC} °C`).join('、')} 這 ${cells.length} 個點，中間整段由那條線撐著。`,
      `${type} has no figure in the source at ${gapsOf.map(c => `${c.tempC} °C`).join(' and ')}, so this category rests on `
      + `${cells.length} points, at ${cells.map(c => `${c.tempC} °C`).join(' and ')}, with the whole span between them carried by that line.`));
  }

  const blank = (why, gapKind = 'notFound') => freeze({
    ...result(VVM_KIND, { vvmUsedPct: { t, y: t.map(() => null), grade: '空', gapKind, limit, limitSource, why, sources: cite } },
      { assumptions, missing: [] }),
    extra: freeze({ type, bound: true, tempRangeC: range, outOfRangeC: null }),
  });

  if (range === null) {
    return blank(bi(
      `分級表裡 ${type} 一格數字都沒有，所以算不出走了幾成。`,
      `The grading table carries no figure at all for ${type}, so no share of it can be computed.`), 'notFound');
  }

  // 超出表的溫度範圍就不算：標籤的速率只在表上那兩三個點上定出來，外推出去的數字沒有根據
  const badAt = tempC.findIndex(T => !isNum(T) || T < range.loC || T > range.hiC);
  if (badAt >= 0) {
    const bad = tempC[badAt];
    const out = blank(bi(
      `這一趟在第 ${sig(t[badAt], 4)} 天走到 ${sig(bad, 4)} °C，超出 ${type} 分級表的 ${range.loC} 到 ${range.hiC} °C，`
      + `所以整列不算：標籤的反應速率只在表上那 ${cells.length} 個溫度點上定出來，往外推出去的數字沒有根據。`
      + `${bad < range.loC ? '比表還冷的那一段尤其不能推：標籤是累積熱暴露的指示器，結凍造成的損失它本來就看不到。' : '比表還熱的那一段不能推：那已經不是標籤被校過的範圍。'}`,
      `On day ${sig(t[badAt], 4)} this run reaches ${sig(bad, 4)} °C, outside the ${range.loC} to ${range.hiC} °C of the grading `
      + `table for ${type}, so the row is not computed: the label\u2019s reaction rate is defined only at the ${cells.length} `
      + 'temperature points of the table and a figure carried beyond them has nothing behind it.'
      + (bad < range.loC
        ? ' Colder than the table is the worst direction to extrapolate in: the label is a cumulative indicator of heat exposure and does not show losses caused by freezing in the first place.'
        : ' Hotter than the table cannot be carried either, being outside the range the label was calibrated over.')), 'notFound');
    return freeze({ ...out, extra: freeze({ type, bound: true, tempRangeC: range, outOfRangeC: bad }) });
  }

  // 沿溫度歷程積分 ∫ dt / τ(T)。上面已經擋過範圍，所以這裡的 null 只可能是程式出錯，不是資料缺
  const used = integrate((_y, T) => {
    const tau = vvmTau(table, type, T);
    need(isNum(tau) && tau > 0, `vvmUsed：${type} 在 ${T} °C 算不出到終點要幾天（範圍明明是 ${range.loC} 到 ${range.hiC} °C）`);
    return [1 / tau];
  }, [0], history).map(v => v[0] * 100);
  const grade = isText(ctx.grade) ? ctx.grade : '理';
  const lo = Math.min(...tempC), hi = Math.max(...tempC);
  const days = sig(t.at(-1), 4);
  const cellText = cells.map(c => `${c.tempC} °C ${sig(c.days, 4)} 天${c.bound === 'atLeast' ? '以上' : ''}`).join('、');
  const cellTextEn = cells.map(c => `${c.bound === 'atLeast' ? 'over ' : ''}${sig(c.days, 4)} days at ${c.tempC} °C`).join(', ');
  const span = lo === hi ? `整趟恆溫 ${sig(lo, 4)} °C` : `這一趟走過 ${sig(lo, 4)} 到 ${sig(hi, 4)} °C`;
  const spanEn = lo === hi ? `held at a constant ${sig(lo, 4)} °C` : `over a run spanning ${sig(lo, 4)} to ${sig(hi, 4)} °C`;
  const over = used.at(-1) >= limit;

  return freeze({
    ...result(VVM_KIND, {
      vvmUsedPct: {
        t, y: used, grade, limit, limitSource, sources: cite,
        why: bi(
          `這一列算的是瓶上那張 ${type} 溫度監測標籤走了幾成，不是效價掉多少。照分級表（${cellText}到終點），`
          + `${span}，把每一格的 1 ÷（那個溫度到終點要幾天）沿著時間累加起來：${days} 天走了 ${sig(used.at(-1), 3)} ％`
          + `${over ? '，已經過了該丟掉的那個顏色' : `，還沒走到 100 ％（走到 100 ％ 就是該丟掉的顏色）`}。`
          + '標籤被設計成配合疫苗的耐熱曲線、而且留了安全邊際，所以這一列說的是「這支疫苗至少撐得住多久」，不是「它會掉多少效價」。',
          `This row is the share of the ${type} vaccine vial monitor on the vial that has been used up, not the potency that has `
          + `been lost. From the grading table (${cellTextEn} to end point), ${spanEn}, the reciprocal of the days to end point at `
          + `each interval\u2019s temperature is accumulated over time: ${sig(used.at(-1), 3)} per cent is gone after ${days} days`
          + `${over ? ', past the colour at which the vial is to be discarded' : ', short of the 100 per cent at which the vial is to be discarded'}. `
          + 'The label is designed to match the vaccine\u2019s heat-stability curve with a margin of safety, so the row says how '
          + 'long the vaccine at least keeps rather than how much potency it loses.'),
      },
    }, { assumptions, missing: [] }),
    extra: freeze({ type, bound: true, tempRangeC: range, outOfRangeC: null }),
  });
}

// ── 效價終點 ──

/**
 * 把 A2（src/weibull.js）的效價曲線配上合格線。
 *
 * @param weibullResult src/weibull.js 的 run() 回傳值（或任何帶 potency／potencyLog 終點的標準結果）。
 * @param minPotencyPct 效價不得低於百分之幾（大於 0、100 以下）。沒填就 null。
 * @param maxLogLoss    最多掉幾個 log10（大於 0）。沒填就 null。
 *
 * 兩條線都是使用者填的：這一支不替任何疫苗內建合格線。A2 的 assumptions 一律接在前面、一條都不丟——
 * 那裡面有「整個疫苗類別只有兩支活性減毒液態疫苗撐著、mRNA 完全蓋不到」這種非講不可的話。
 * A2 算不出來（等級是「空」或「—」）時等級、gapKind 與整串 null 都照舊傳下去，合格線照樣帶著，
 * 畫面可以畫那條線並說明為什麼沒有曲線。
 */
export function potencyEndpoint(weibullResult, { minPotencyPct = null, maxLogLoss = null } = {}) {
  const src = weibullResult;
  need(isObj(src) && isObj(src.endpoints), 'potencyEndpoint：第一個參數要是 result() 組出來的標準結果');
  need(minPotencyPct === null || (isNum(minPotencyPct) && minPotencyPct > 0 && minPotencyPct <= 100),
    `potencyEndpoint：minPotencyPct 要是大於 0、100 以下的數字或 null，收到 ${minPotencyPct}`);
  need(maxLogLoss === null || (isNum(maxLogLoss) && maxLogLoss > 0),
    `potencyEndpoint：maxLogLoss 要是大於 0 的數字或 null，收到 ${maxLogLoss}`);
  const pot = src.endpoints.potency, log = src.endpoints.potencyLog;
  need(isObj(pot) && isObj(log),
    `potencyEndpoint：那一份結果裡要有 potency 與 potencyLog 兩個終點，現在有的是 ${Object.keys(src.endpoints).join('、') || '（空的）'}`);
  for (const [id, e] of [['potency', pot], ['potencyLog', log]]) {
    need(Array.isArray(e.t) && Array.isArray(e.y) && e.t.length === e.y.length && e.t.length >= 1,
      `potencyEndpoint：${id} 終點的 t 有 ${e.t?.length} 點、y 有 ${e.y?.length} 點，要等長而且至少 1 點`);
  }

  const assumptions = [...(Array.isArray(src.assumptions) ? src.assumptions : [])];
  const hasLine = isNum(minPotencyPct) || isNum(maxLogLoss);
  if (hasLine) {
    assumptions.push(NOTE_USER_LIMIT);
    if (isNum(minPotencyPct) && isNum(maxLogLoss)) {
      const equiv = 100 * 10 ** (-maxLogLoss);
      if (Math.abs(Math.log10(100 / minPotencyPct) - maxLogLoss) > 1e-9) assumptions.push(NOTE_TWO_LINES(minPotencyPct, maxLogLoss, equiv));
    }
  } else {
    assumptions.push(NOTE_NO_LIMIT);
  }

  const lineText = bi(
    isNum(minPotencyPct) && isNum(maxLogLoss)
      ? `合格線：效價不得低於 ${sig(minPotencyPct, 3)} ％，而且最多掉 ${sig(maxLogLoss, 3)} 個 log10（兩條都是使用者填的）。`
      : isNum(minPotencyPct) ? `合格線：效價不得低於 ${sig(minPotencyPct, 3)} ％（使用者填的）。`
        : isNum(maxLogLoss) ? `合格線：最多掉 ${sig(maxLogLoss, 3)} 個 log10（使用者填的）。`
          : '沒有填合格線，所以沒有算第幾天不合格。',
    isNum(minPotencyPct) && isNum(maxLogLoss)
      ? ` The acceptance line: potency not below ${sig(minPotencyPct, 3)} per cent and a loss of at most ${sig(maxLogLoss, 3)} log10, both entered by the user.`
      : isNum(minPotencyPct) ? ` The acceptance line: potency not below ${sig(minPotencyPct, 3)} per cent, entered by the user.`
        : isNum(maxLogLoss) ? ` The acceptance line: a loss of at most ${sig(maxLogLoss, 3)} log10, entered by the user.`
          : ' No acceptance line was entered, so no day of failing one was computed.');
  const userSource = `${NOTE_USER_LIMIT.zh} / ${NOTE_USER_LIMIT.en}`;
  const cell = (e, limit) => ({
    ...strip(e), t: [...e.t], y: [...e.y],
    limit: isNum(limit) ? limit : null,
    limitSource: isNum(limit) ? userSource : null,
    sources: [...(Array.isArray(e.sources) ? e.sources : [])],
    why: bi(`${e.why?.zh ?? ''}${lineText.zh}`, `${e.why?.en ?? ''}${lineText.en}`),
  });

  return freeze({
    ...result(KIND, { potencyLog: cell(log, maxLogLoss), potency: cell(pot, minPotencyPct) },
      { assumptions, missing: [...(Array.isArray(src.missing) ? src.missing : [])] }),
    extra: freeze({
      ...(isObj(src.extra) ? src.extra : {}),
      minPotencyPct: isNum(minPotencyPct) ? minPotencyPct : null,
      maxLogLoss: isNum(maxLogLoss) ? maxLogLoss : null,
      limitFrom: hasLine ? 'user' : null,
    }),
  });
}

/**
 * 不是疫苗的蛋白質藥：沒有這個藥自己的生物活性數據時，把剩餘含量當成效價的上限。
 *
 * @param assayEndpoint 任何標準結果裡的 assay 終點（endpoints.assay）。
 * @param minPotencyPct 使用者填的合格線（大於 0、100 以下）；沒填就 null。
 *
 * 回標準結果（只有 potency 一個終點）再多一格 extra: { upperBound: true, minPotencyPct, limitFrom }。
 * 等級一律是「理」：含量那一條就算是使用者自己量的（「算」），把它讀成效價仍然是推論，不是量到的效價。
 */
export function potencyFromAssay(assayEndpoint, { minPotencyPct = null } = {}) {
  const e = assayEndpoint;
  need(isObj(e), 'potencyFromAssay：第一個參數要是標準結果裡的 assay 終點');
  need(Array.isArray(e.t) && Array.isArray(e.y) && e.t.length === e.y.length && e.t.length >= 1,
    `potencyFromAssay：assay 終點的 t 有 ${e.t?.length} 點、y 有 ${e.y?.length} 點，要等長而且至少 1 點`);
  need(minPotencyPct === null || (isNum(minPotencyPct) && minPotencyPct > 0 && minPotencyPct <= 100),
    `potencyFromAssay：minPotencyPct 要是大於 0、100 以下的數字或 null，收到 ${minPotencyPct}`);

  const t = [...e.t];
  const hasNums = e.y.some(isNum);
  const grade = hasNums ? '理' : (e.grade === '—' ? '—' : '空');
  const limit = isNum(minPotencyPct) ? minPotencyPct : null;
  const assumptions = [NOTE_UPPER_BOUND];
  if (limit !== null) assumptions.push(NOTE_USER_LIMIT, ...(hasNums ? [NOTE_UPPER_BOUND_LIMIT(limit)] : []));
  else assumptions.push(NOTE_NO_LIMIT_SIMPLE);

  const tail = hasNums
    ? bi(`含量那一條第 ${sig(t.at(-1), 4)} 天剩 ${sig(e.y.at(-1), 4)} ％，所以效價最多也就是這個數字。`,
      ` The content curve leaves ${sig(e.y.at(-1), 4)} per cent after ${sig(t.at(-1), 4)} days, so the potency is at most that figure.`)
    : bi('含量那一條本身就沒有數字，所以這個上限也算不出來。', ' The content curve itself carries no value, so the bound cannot be computed either.');
  const why = bi(
    `這一列不是量到的效價，是從剩餘含量推出來的**上限**：分子還在不代表活性還在；沒有這個藥的生物活性數據，`
    + `含量只能當成效價的上限，真正的效價只會比這一條低。${tail.zh}`
    + `${limit === null ? '' : `合格線 ${sig(limit, 3)} ％ 是使用者填的，掛在上限那一條上，所以碰到線的那一天是最晚不會更晚的那一天。`}`,
    'This row is not a measured potency but an upper bound inferred from the remaining content: a molecule still being there does '
    + 'not mean the activity is, and without biological activity data for this product the content can only stand as an upper '
    + `bound, with the real potency lying below it.${tail.en}`
    + `${limit === null ? '' : ` The line of ${sig(limit, 3)} per cent was entered by the user and is attached to the upper-bound curve, so the day it is crossed is the latest it can be.`}`);

  return freeze({
    ...result(FROM_ASSAY_KIND, {
      potency: {
        t, y: [...e.y], grade,
        ...(grade === '空' ? { gapKind: GAPS.includes(e.gapKind) ? e.gapKind : 'notFound' } : {}),
        limit, limitSource: limit === null ? null : `${NOTE_USER_LIMIT.zh} / ${NOTE_USER_LIMIT.en}`,
        why, sources: [...(Array.isArray(e.sources) ? e.sources : [])],
      },
    }, { assumptions, missing: [] }),
    extra: freeze({ upperBound: true, minPotencyPct: limit, limitFrom: limit === null ? null : 'user' }),
  });
}

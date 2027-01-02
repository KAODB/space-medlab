// 聚集體百分比這個終點：把 src/nucleation.js（A1）算出的「從 0 開始長出來的聚集比例」加上出廠時就有的量，
// 配上規格上限，算出第幾天碰到。介面照 docs/非一級模型介面.md，回傳用 kinetics.js 的 result() 組。
// 純計算：只 import ./kinetics.js，不碰畫面、不連網、不讀檔；A1 的結果與使用者填的數字都由呼叫端傳進來。
//
// 為什麼要分成兩支：成核模型算的是「增量」（B 從 0 開始），出廠含量與允收標準是產品與法規的事，
// 不是動力學的事。混在一支裡，換一個產品就要動模型。
//
// 規格上限沒有一體適用的數字：不同劑型、不同產品的允收標準不一樣，所以預設是使用者自己填（maxPct）。
// AGG_RULES 只收「查得到公開出處、而且核得回去」的那幾型產品當例子，而且只在 productKind 對得上時才用。
// 現在只有一條（靜脈注射用人類免疫球蛋白）。
//
// 不准做的事：不改成核模型與它的資料檔（src/nucleation.js、data/kin-nucleation.json 是 A1 的）、
// 不算次可見微粒顆數（D4 的事，這裡只出一個風險旗標）、不改 kinetics.js／prior.js／assay.js／plan.js。

import { result } from './kinetics.js';

export const KIND = 'aggregate';

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`aggregate：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isText = x => typeof x === 'string' && x.trim() !== '';
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => String(Number(x.toPrecision(n)));

// 從 A1 的終點只接這兩格過來。其他的要嘛 result() 自己照登記表與曲線填（id、name、unit、direction、final、
// daysToLimit，手填會被擋下來），要嘛這一支自己重寫（why、sources、limit、limitSource）。
const PICK = ['grade', 'gapKind'];

/**
 * 內建的規格上限例子。每一條只放「公開查得到、出處核得回去」的藥典或法規數字，**不是**預設值：
 * 只有呼叫端明講 productKind 是這一型產品的時候才會用到，其他一律等使用者自己填 maxPct。
 *
 * 一條的形狀：
 *   limitPct   上限（聚集體百分比）
 *   covers     這個上限到底在管哪些分子（跟模型算的是不是同一件事，見 NOTE_WHAT_COUNTS）
 *   reported   原文逐字怎麼寫的
 *   source     出處：官方文件，readLevel 是 document，驗的是文件編號、年份與網址
 *   alsoSee    同一個數字的第二個獨立出處（同行評審的論文，有 PMID）
 *   scope      適用範圍與不適用的情況
 *   asOf       查到的是哪一版；更新的版本有沒有改，這裡沒有查到
 */
export const AGG_RULES = freeze({
  ivig: {
    id: 'ivig',
    name: bi('人類免疫球蛋白，靜脈注射用', 'Human normal immunoglobulin for intravenous administration'),
    limitPct: 3,
    covers: bi(
      '層析圖上比雙體更早沖出來的全部波峰（歐洲藥典叫「聚合物與聚集體」）。雙體本身不算在這 3% 裡，'
      + '但單體加雙體另外要求不少於 90%。',
      'Every peak eluting earlier than the dimer, which the European Pharmacopoeia calls polymers and aggregates. '
      + 'The dimer itself is not counted in the 3%, but monomer plus dimer is separately required to be not less than 90%.'),
    reported: 'the sum of the peak areas of polymers and aggregates represents not more than 3 per cent of the total area of the chromatogram',
    source: {
      text: '歐洲藥典專論 01/2012:0918「Human normal immunoglobulin for intravenous administration」，'
        + '分子大小分布（排阻層析 2.2.30）一節；瑞典藥品管理局公告 LVFS 2011:17 附件 1 逐字收錄，2012-01-01 生效',
      url: 'https://lagen.nu/lvfs/2011:17',
      readLevel: 'document',
    },
    alsoSee: {
      text: 'PLoS One 2017;12(7):e0181251，doi 10.1371/journal.pone.0181251（PMID 28759653，PMC5536303，全文）',
      url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC5536303/',
      reported: 'The specifications for IVIg in the European Pharmacopoeia require that at least 90% of the gamma globulins in IVIg be monomeric or dimeric and that no more than 3% be larger aggregates',
      readLevel: 'fulltext',
    },
    scope: bi(
      '只適用於靜脈注射用的人類免疫球蛋白。加了白蛋白當安定劑的產品，專論明寫這一條不適用'
      + '（改成在加安定劑之前、製造過程中驗）。肌肉注射用（專論 0338）與皮下注射用（專論 2788）是另外的專論，沒有查。',
      'It applies only to human normal immunoglobulin for intravenous administration. The monograph states explicitly that the '
      + 'requirement does not apply to a product with albumin added as a stabiliser, where the test is instead carried out during '
      + 'manufacture before the stabiliser goes in. The intramuscular monograph (0338) and the subcutaneous one (2788) are separate '
      + 'monographs and were not checked.'),
    asOf: bi(
      '核對到的是 01/2012 那一版（歐洲藥典第七版期）。歐洲藥典現行版的這一格是不是還是 3%，沒有查到——'
      + '歐洲藥典的正文要付費才看得到，公開查得到的是這一份國家主管機關逐字收錄的版本。'
      + '取代 LVFS 2011:17 的 LVFS 2012:18 是第 7.5 號增補的生效公告，沒有動到 0918。',
      'The version checked is 01/2012, from the seventh edition period. Whether the current edition of the European Pharmacopoeia '
      + 'still carries 3% in this place was not established: its text is behind a paywall and what is publicly available is this '
      + 'verbatim reproduction by a national authority. LVFS 2012:18, which supersedes LVFS 2011:17, is the commencement notice for '
      + 'supplement 7.5 and does not touch monograph 0918.'),
  },
});

/** productKind 對得上哪一條內建規格。對不上（含沒填）回 null；大小寫與前後空白不計較 */
export function ruleFor(productKind) {
  if (!isText(productKind)) return null;
  return AGG_RULES[productKind.trim().toLowerCase()] ?? null;
}

// ── 會跟著結果走的幾句話 ──

const NOTE_NO_INITIAL = bi(
  '出廠時就有的聚集體含量沒有填，當成 0 算。實際上放行的批次本來就帶著一點聚集體，'
  + '所以這一條曲線是偏低的：填進去之後整條會往上平移。',
  'The aggregate content present at release was not entered and is treated as zero. A released batch in fact already carries some '
  + 'aggregate, so this curve reads low; entering the figure shifts the whole curve up.');

const NOTE_INITIAL = pct => bi(
  `出廠時就有 ${sig(pct, 3)}% 的聚集體，曲線從那裡往上加：總量 ＝ ${sig(pct, 3)} ＋ (100 − ${sig(pct, 3)})·B，`
  + 'B 是成核模型算出來的增量比例。這個量在這裡只當成不會再變的底數，沒有當成晶種——'
  + '加晶種會讓誘導期縮短甚至消失，那要改從成核模型的 ctx.seedFraction 進去（src/nucleation.js），不是從這裡。',
  `${sig(pct, 3)}% aggregate is present at release and the curve is added on top of it: total = ${sig(pct, 3)} + (100 - ${sig(pct, 3)})·B, `
  + 'where B is the fraction computed by the nucleation model. That content is treated here as an inert baseline rather than as seed: '
  + 'seeding shortens the induction period and can remove it altogether, and it goes in through ctx.seedFraction of the nucleation '
  + 'model (src/nucleation.js), not through here.');

const NOTE_DOUBLE_COUNT = bi(
  '成核模型的曲線起點不是 0，表示呼叫端已經給過它晶種（ctx.seedFraction）。出廠含量在這裡又加了一次，'
  + '同一批聚集體被算了兩遍，算出來的總量偏高。兩個地方只能填一個。',
  'The nucleation curve does not start at zero, which means the caller already gave it a seed through ctx.seedFraction. The release '
  + 'content is then added again here, so the same aggregate is counted twice and the total reads high. Only one of the two places '
  + 'should carry the figure.');

const NOTE_USER_LIMIT = bi(
  '規格上限是使用者自己填的，不是藥典或原廠的公開規格。',
  'The specification limit was entered by the user and is not a published pharmacopoeial or manufacturer specification.');

const NOTE_NO_LIMIT = bi(
  '沒有規格上限，所以算不出第幾天碰到規格：聚集體百分比沒有一體適用的藥典上限，不同劑型與產品的允收標準不一樣。'
  + '填一個上限進來（maxPct）就算得出來。',
  'No specification limit was given, so no day of crossing it can be computed: there is no pharmacopoeial aggregate limit that '
  + 'applies to everything, and the acceptance criterion differs by dosage form and by product. Entering a limit (maxPct) is enough '
  + 'to get the day.');

const NOTE_RULE = rule => bi(
  `規格上限 ${sig(rule.limitPct, 3)}% 是「${rule.name.zh}」這一型產品的藥典規格，因為呼叫端把 productKind 指成這一型才用。`
  + `${rule.scope.zh}${rule.asOf.zh}`,
  `The limit of ${sig(rule.limitPct, 3)}% is the pharmacopoeial specification for ${rule.name.en}, used here only because the caller `
  + `declared productKind to be that product type. ${rule.scope.en} ${rule.asOf.en}`);

const NOTE_WHAT_COUNTS = rule => bi(
  `這個上限管的是：${rule.covers.zh}`,
  `What the limit covers: ${rule.covers.en}`);

/**
 * 有規格線就一定要講的一句，不管那條線是使用者填的還是內建那一條來的。
 * 規格線指名的是某一批波峰（例如「比雙體更早沖出來的」），模型參數算的是那一篇自己定義的聚集體；
 * 兩邊不是同一批波峰的話，比出來的「第幾天碰到規格」只是同一個量級的參考，不是允收判定。
 * 這裡**不寫死現在的資料檔是哪一種量法**（補數撤數都會變），只指得出去哪裡看。
 */
const NOTE_SAME_ASSAY = bi(
  '規格線與模型參數要算同一批波峰才比得下去：規格通常指名某一批（例如「比雙體更早沖出來的」），'
  + '而模型參數的聚集體是各篇原文自己定義的，常見的就有高分子量物種、高分子量＋低分子量物種總和'
  + '（後者把片段也算進去，分母比較寬）、排阻層析聚集體總和這幾種。每一筆參數是哪一種，寫在 '
  + 'data/kin-nucleation.json 每個成員的 conditions；整類混了幾種、後果是什麼，寫在同一個檔的 gaps。'
  + '對不上的時候這條線只能當參考，不能當允收判定，填進來的出廠含量也要是同一種量法量的。',
  'The limit and the model parameters have to count the same peaks before they can be compared. A specification usually names a '
  + 'particular set of peaks, such as those eluting earlier than the dimer, whereas the aggregate behind a model parameter is '
  + 'whatever the source paper defined it to be; high molecular weight species, the sum of high and low molecular weight species '
  + '(which counts fragments too and so takes a wider numerator) and the size-exclusion total are all in common use. Which one '
  + 'each parameter rests on is recorded in the conditions of every member in data/kin-nucleation.json, and how many definitions '
  + 'the class mixes, with what consequence, is recorded in the gaps of that same file. Where they do not match, this line is a '
  + 'reference only and not an acceptance decision, and the release content entered here has to come from the same kind of assay.');

const NOTE_OVER_AT_START = limit => bi(
  `第 0 天的聚集體就已經在規格上限 ${sig(limit, 3)}% 之上，所以「第幾天碰到規格」回的是歷程的第一天，不是算出來的。`,
  `Aggregate is already above the limit of ${sig(limit, 3)}% on day zero, so the day of crossing is the first day of the run rather `
  + 'than a computed value.');

const NOTE_RISK = (peak, limit) => bi(
  `最高的時候 ${sig(peak, 3)}%，超過規格上限 ${sig(limit, 3)}% 的一半，所以 extra.riskToParticles 是 true：`
  + '聚集體多到這個程度，次可見微粒通常跟著變多。這只是一個旗標，顆數要另外算（不在這一支裡）。',
  `The peak is ${sig(peak, 3)}%, above half of the ${sig(limit, 3)}% limit, so extra.riskToParticles is true: at this much aggregate the `
  + 'subvisible particle count usually rises with it. The flag is only a flag; the count itself is computed elsewhere, not here.');

// ── 主函式 ──

/**
 * 把成核模型的結果變成「聚集體百分比」這個終點。
 *
 * @param nucleationResult src/nucleation.js 的 run() 回傳值（或任何帶 endpoints.aggregate 的標準結果）。
 * @param initialPct  出廠時就有的聚集體百分比（0 以上、小於 100）；沒填（null）就當 0 算，並在 assumptions 寫明。
 * @param maxPct      使用者填的規格上限（大於 0、100 以下）。沒填就看 productKind 對不對得上 AGG_RULES，
 *                    都沒有就 limit／daysToLimit 都是 null。使用者填的優先於內建那一條。
 * @param productKind 產品型別代號，對得上 AGG_RULES 的 key 才會用那一條內建規格。
 *
 * 回傳標準結果（只有 aggregate 一個終點）再多一格 extra：
 *   { initialPct, initialAssumedZero, limitFrom, ruleId, limit, peakPct, halfLimitPct, daysToHalfLimit, riskToParticles }
 *   limitFrom 是 'user'、規格那一條的 id，或 null。riskToParticles 在算不出來時是 null，不是 false。
 *
 * A1 的結果是「空」或「—」時原樣傳下去（等級、gapKind、整串 null 都照舊），不會變成 0；規格上限照樣帶著，
 * 畫面可以畫那條線並說明為什麼沒有曲線。A1 的 assumptions 一律接在前面，不丟掉。
 */
export function aggregateEndpoint(nucleationResult, { initialPct = null, maxPct = null, productKind = null } = {}) {
  const src = nucleationResult;
  need(isObj(src) && isObj(src.endpoints), 'aggregateEndpoint：第一個參數要是 result() 組出來的標準結果');
  const from = src.endpoints.aggregate;
  need(isObj(from), `aggregateEndpoint：那一份結果裡沒有 aggregate 終點，只有 ${Object.keys(src.endpoints).join('、') || '（空的）'}`);
  need(Array.isArray(from.t) && Array.isArray(from.y) && from.t.length === from.y.length && from.t.length >= 1,
    `aggregateEndpoint：aggregate 終點的 t 有 ${from.t?.length} 點、y 有 ${from.y?.length} 點，要等長而且至少 1 點`);
  need(initialPct === null || (isNum(initialPct) && initialPct >= 0 && initialPct < 100),
    `aggregateEndpoint：initialPct 要是 0 以上、小於 100 的數字或 null，收到 ${initialPct}`);
  need(maxPct === null || (isNum(maxPct) && maxPct > 0 && maxPct <= 100),
    `aggregateEndpoint：maxPct 要是大於 0、100 以下的數字或 null，收到 ${maxPct}`);
  need(productKind === null || isText(productKind), `aggregateEndpoint：productKind 要是字串或 null，收到 ${JSON.stringify(productKind)}`);

  const base = initialPct ?? 0;
  const rule = isNum(maxPct) ? null : ruleFor(productKind);
  const limit = isNum(maxPct) ? maxPct : (rule ? rule.limitPct : null);
  const limitFrom = isNum(maxPct) ? 'user' : (rule ? rule.id : null);
  const limitSource = limitFrom === null ? null
    : limitFrom === 'user' ? `${NOTE_USER_LIMIT.zh} / ${NOTE_USER_LIMIT.en}`
      : rule.source.text;

  // 總量 ＝ 出廠含量 ＋ (100 − 出廠含量)·B。A1 的 y 已經是百分比（100·B），所以先除回 B
  const t = [...from.t];
  const y = from.y.map(v => (isNum(v) ? base + (100 - base) * (v / 100) : null));
  const nums = y.filter(isNum);
  const peakPct = nums.length ? Math.max(...nums) : null;
  const halfLimitPct = isNum(limit) ? limit / 2 : null;
  const riskToParticles = peakPct === null || halfLimitPct === null ? null : peakPct >= halfLimitPct;

  // 成核模型那邊的警告一句都不丟，排在最前面；規格是誰給的、適用範圍，兩條路都要講
  // NOTE_SAME_ASSAY 只要有規格線就要講，不分那條線是誰給的——量法對不對得上是模型參數的性質，
  // 不是規格來源的性質。只掛在內建那一條上的話，使用者自己填 maxPct（最常走的那一條路）就看不到了
  const limitNotes = limitFrom === 'user' ? [NOTE_USER_LIMIT, NOTE_SAME_ASSAY]
    : rule ? [NOTE_RULE(rule), NOTE_WHAT_COUNTS(rule), NOTE_SAME_ASSAY]
      : [NOTE_NO_LIMIT];
  const assumptions = [...(Array.isArray(src.assumptions) ? src.assumptions : [])];

  const sources = [...(Array.isArray(from.sources) ? from.sources : [])];
  if (rule) for (const s of [rule.source.text, rule.alsoSee.text]) if (!sources.includes(s)) sources.push(s);

  // A1 算不出來：原樣傳下去。規格線照樣帶著，曲線整串還是 null
  const blank = from.grade === '空' || from.grade === '—';
  if (blank) {
    const why = bi(
      `聚集體百分比算不出來：成核模型這一趟沒有算出增量。${from.why?.zh ?? ''}`,
      `The aggregate percentage cannot be computed: the nucleation model produced no increment on this run. ${from.why?.en ?? ''}`);
    return freeze({
      ...result(KIND, { aggregate: { ...strip(from), t, y: t.map(() => null), why, sources, limit, limitSource } },
        { assumptions: [...assumptions, ...limitNotes], missing: [...(Array.isArray(src.missing) ? src.missing : [])] }),
      extra: freeze({ initialPct: initialPct ?? null, initialAssumedZero: initialPct === null, limitFrom, ruleId: rule ? rule.id : null, limit, peakPct: null, halfLimitPct, daysToHalfLimit: null, riskToParticles: null }),
    });
  }

  // 出廠含量那一句只在真的有曲線的時候才講：曲線是空的時候說「整條往上平移」會讓人以為有東西可以平移
  assumptions.push(initialPct === null ? NOTE_NO_INITIAL : NOTE_INITIAL(base));
  if (base > 0 && isNum(from.y[0]) && from.y[0] > 0) assumptions.push(NOTE_DOUBLE_COUNT);
  assumptions.push(...limitNotes);
  if (isNum(limit) && isNum(y[0]) && y[0] >= limit) assumptions.push(NOTE_OVER_AT_START(limit));
  if (riskToParticles === true) assumptions.push(NOTE_RISK(peakPct, limit));

  const days = sig(t.at(-1), 4);
  const lastTotal = y.at(-1), lastInc = from.y.at(-1);
  const howMuch = isNum(lastTotal)
    ? { zh: `第 ${days} 天總共 ${sig(lastTotal, 3)}%（其中成核模型算出的增量 ${sig(lastInc, 3)} 個百分點）。`,
      en: ` At day ${days} the total is ${sig(lastTotal, 3)}%, of which ${sig(lastInc, 3)} percentage points are the increment computed by the nucleation model.` }
    : { zh: `第 ${days} 天算不出數字。`, en: ` At day ${days} there is no value.` };
  const limitLine = !isNum(limit)
    ? { zh: '沒有規格上限，所以算不出第幾天碰到規格：填一個上限進來（maxPct）就算得出來。',
      en: ' No specification limit was given, so no day of crossing it can be computed; entering a limit (maxPct) is enough to get the day.' }
    : peakPct < limit
      ? { zh: `規格上限 ${sig(limit, 3)}%，整趟都沒有碰到（最高 ${sig(peakPct, 3)}%）。`,
        en: ` The limit is ${sig(limit, 3)}% and the run never reaches it; the peak is ${sig(peakPct, 3)}%.` }
      : { zh: `規格上限 ${sig(limit, 3)}%。`, en: ` The limit is ${sig(limit, 3)}%.` };

  const why = bi(
    `出廠時就有的 ${sig(base, 3)}% 加上成核模型算出的增量：總量 ＝ ${sig(base, 3)} ＋ (100 − ${sig(base, 3)})·B。`
    + `${howMuch.zh}${limitLine.zh}成核模型怎麼算的：${from.why?.zh ?? ''}`,
    `The ${sig(base, 3)}% present at release plus the increment computed by the nucleation model: total = ${sig(base, 3)} + (100 - ${sig(base, 3)})·B.`
    + `${howMuch.en}${limitLine.en} How the nucleation model computed the increment: ${from.why?.en ?? ''}`);

  return freeze({
    ...result(KIND, { aggregate: { ...strip(from), t, y, why, sources, limit, limitSource } }, { assumptions, missing: [] }),
    extra: freeze({
      initialPct: initialPct ?? null,
      initialAssumedZero: initialPct === null,
      limitFrom,
      ruleId: rule ? rule.id : null,
      limit,
      peakPct,
      halfLimitPct,
      daysToHalfLimit: halfLimitPct === null ? null : dayAt(t, y, halfLimitPct),
      riskToParticles,
    }),
  });
}

/** 從 A1 的終點只留下 result() 願意收的那幾格（id、name、unit、direction、final、daysToLimit 由 result() 自己填） */
function strip(e) {
  return Object.fromEntries(PICK.filter(k => k in e && !(k === 'gapKind' && e.gapKind == null)).map(k => [k, e[k]]));
}

/** 第幾天升到 v（線性內插）。沒有碰到回 null；第一點就在上面回第一點的天數。跟 kinetics.js 的 dayAtLimit 同一套做法 */
function dayAt(t, y, v) {
  let prev = -1;
  for (let i = 0; i < y.length; i++) {
    if (!isNum(y[i])) continue;
    if (y[i] >= v) {
      if (prev < 0) return t[i];
      const a = y[prev], b = y[i];
      return a === b ? t[i] : t[prev] + (t[i] - t[prev]) * (v - a) / (b - a);
    }
    prev = i;
  }
  return null;
}

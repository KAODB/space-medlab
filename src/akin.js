// 把推估的來歷講給使用者聽：這個速率常數是查到的還是推的、借了誰、那幾個有多像、它們之間差幾倍、哪些話一定要照實講。
// 純函式：不 import、不碰畫面、不產 HTML。輸入是 src/mix.js 的 buildMix 回傳的 provenance（或其中一項），輸出是畫面可以直接列的結構。
// 沒有數字一律回 null，不用 0 或「大約值」頂替。誠實性的判斷寫成程式裡的常數與旗標，不散在字串裡。
//
// 註1（本檔所有門檻的來源）：2026-12-30 拿 data/koh.json 903 筆跑留一驗證——每一列把自己從資料裡藏起來，
// 用剩下的推它，再跟實測值比。跟 test/koh.test.mjs 裡那條測試同一個算法。量到的：
//   ・最近鄰距離：中位 0.24、第 75 百分位 0.48、第 90 百分位 0.75
//   ・隨機抓兩個化合物的距離：第 5 百分位 0.93、第 25 百分位 1.84、中位 2.60
//   ・按鄰居之間差幾倍分箱：≤3 倍 → 中位 1.3 倍、92% 落在 3 倍內｜3–10 倍 → 1.7 倍、80%｜10–30 倍 → 2.2 倍、64%｜>30 倍 → 3.7 倍、41%
//   ・按最近鄰距離分箱：到 1.5 之前都差不多（中位 1.7–2.0 倍），1.5 以上才明顯變差（中位 3.2–3.6 倍）
//   ・分類：小無機物與小離子 中位 5.5 倍（最差 245 倍）｜四級銨與鏻鹽 3.8 倍（最差 548 倍）｜多元羧酸 2.8 倍（最差 1028 倍，草酸）
// 這組分類數字只寫在註解裡給人對帳，不進使用者看得到的字；使用者那邊只引用 VALIDATION 裡那一組（見下）。

const GRADES = ['文', '理', '空'];   // provenance 只會出現這三個：文＝實測、理＝類推、空＝沒有
// 這兩個是 src/koh.js 的規矩，本檔只是照著講，不自己訂：距離超過上限就不算像；湊不到兩個就不推估。
// 兩邊要一起改，test/akin.test.mjs 有一條在對 koh.js 的 LIMITS.maxDistance。
const MAX_DISTANCE = 3.0;
const MIN_NEIGHBOURS = 2;
const K_UNIT = 'L/(mol·s)';

// 留一驗證的真實數字。只有這一組可以寫進使用者看得到的字，不四捨五入成更好看的數字、不另外編。
const VALIDATION = {
  drugLike: { median: 1.6, within3: 82, within10: 95 },  // 像藥的分子（分子量 150 以上、碳數 6 以上、複雜度 50 以上）
  all: { n: 890, median: 1.9, within3: 70 },             // 903 筆裡推得出數字的 890 筆
};
const DRUGLIKE_MW = 150;  // 上面那批「像藥的分子」的分子量下限。比這小的成分，要引用的是 all 那一組，不是 drugLike

// ── 距離翻成人話 ──
// distance＝8 個描述符各自標準化之後的歐氏距離（算法在 src/koh.js），引擎的上限是 3.0。
// 刻度照「跟隨便抓一個化合物比起來近多少」訂，不是憑感覺（數字見註1）：
const LIKENESS = [
  // 0.25：約一半的最近鄰落在這裡（實測中位 0.24）＝描述符幾乎重疊
  { max: 0.25, zh: '非常像', en: 'very close', zhWhy: '8 個描述符幾乎重疊', enWhy: 'the eight descriptors nearly coincide' },
  // 1.00：比「隨機抓兩個」的第 5 百分位（0.93）還近＝明顯比隨便抓一個近
  { max: 1.00, zh: '像', en: 'close', zhWhy: '比隨便抓一個化合物近得多', enWhy: 'much closer than an arbitrary compound' },
  // 1.80：還在「隨機抓兩個」的第 25 百分位（1.84）以內＝對得上幾個描述符，但不是同一型
  { max: 1.80, zh: '有點像', en: 'loosely similar', zhWhy: '對得上幾個描述符，但不是同一型', enWhy: 'several descriptors match, but it is not the same kind of molecule' },
  // 2.60：「隨機抓兩個」的中位數＝到這裡為止還勉強說得上比隨機近
  { max: 2.60, zh: '勉強算像', en: 'barely similar', zhWhy: '已經接近「隨便抓一個」的距離', enWhy: 'nearly as far as an arbitrary compound' },
  // 2.60 以上＝比隨便抓一個還遠。引擎借不到這麼遠的（上限 3.0），只有被判定太遠、沒有借的才會出現
  { max: Infinity, zh: '其實不像', en: 'not similar', zhWhy: '比隨便抓一個化合物還遠', enWhy: 'farther than an arbitrary compound' },
];

// ── 把握程度的判準 ──
// 鄰居之間差幾倍（foldSpread）比距離更能預測準度（註1）：10 倍是斷點，過了命中率從八成掉到六成以下。
// 距離要到 1.5 以上才明顯變差，取 1.0 當安全線（也剛好是「明顯比隨便抓一個近」那一格的邊界）。
const GOOD_FOLD = 10;       // 鄰居之間差幾倍，超過就不算好
const GOOD_DISTANCE = 1.0;  // 最近的鄰居要有多近
const SPREAD_TIGHT = 3;     // 差 3 倍以內＝借來的那幾個算一致（92% 落在 3 倍內）
const SPREAD_WIDE = 30;     // 差 30 倍以上＝借來的那幾個自己就差了好幾個數量級（只剩 41% 落在 3 倍內）
const CONFIDENCE_RANK = { none: 0, rough: 1, good: 2, measured: 3 };  // 整個配方取最差的那一味

// ── 已知的失敗模式 ──
// 共同點：描述符看起來像個會跟氫氧自由基反應的有機分子，實際上沒有好抽的氫，或根本是別的反應機制，類推就會推得太高或太低。
// 三類都拿 data/koh.json 驗過（註1），確實比整體差很多，所以碰到就一定要講，而且把握程度一律降到 rough。
// 名稱比對只看字面，中英文都比；寧可多提醒也不要漏，所以寫得寬，但措辭一律是「看起來是」，不說死。
const ION_MW = 250;  // 無機鹽與常見的小離子幾乎都在這以下（氯化鈉 58、磷酸氫鈉 142、焦亞硫酸鈉 190）；
                     // 再大的多半是有機物只是名字裡有「硫酸」「磷酸」（月桂硫酸鈉 288），不該一律當成小離子
// 「這個名稱從頭到尾都是無機字彙嗎」。拿名稱裡每一個英文字去比，全部都是才算——
// 這樣 Sodium chloride、Hydrogen phosphate ion、Sodium metabisulfite 會中，
// 而 Deoxyribose 5-phosphate、Sodium lauryl sulfate 這種「有機骨架 + 無機字尾」不會被誤當成無機鹽。
// 前綴（mono/di/bi/meta/pyro/per/hypo/peroxo…）可以疊，才吃得下 metabisulfite、peroxodisulfate、pyrophosphate。
const ION_WORD = /^(?:mono|di|tri|tetra|penta|hexa|hepta|bi|meta|pyro|per|hypo|ortho|poly|thio|peroxo|hydro)*(?:sodium|potassium|calcium|magnesium|zinc|lithium|ammonium|aluminium|aluminum|iron|ferric|ferrous|copper|cupric|cuprous|manganese|manganous|barium|strontium|silver|nickel|cobalt|chromium|caesium|cesium|rubidium|hydrogen|deuterium|oxygen|nitrogen|chlorine|bromine|iodine|fluorine|sulfur|sulphur|phosphorus|carbon|silicon|boron|selenium|arsenic|water|halide|ammonia|ozone|hydrazine|hydroxylamine|chlorid|bromid|iodid|fluorid|hydroxid|oxid|peroxid|nitrat|nitrit|sulfat|sulphat|sulfit|sulphit|sulfid|sulphid|thiosulfat|phosphat|phosphit|phosphid|carbonat|borat|silicat|cyanid|cyanat|thiocyanat|azid|chlorat|chlorit|perchlorat|hypochlorit|bromat|bromit|iodat|periodat|permanganat|chromat|dichromat|molybdat|tungstat|vanadat|arsenat|arsenit|selenat|selenit|sulfamat|dithionit|ferricyanid|ferrocyanid|nitroprussid)e?s?$|^(?:ion|ions|acid|salt|anhydrous|hydrate|monohydrate|dihydrate|trihydrate|heptahydrate|conjugate|base|radical|aqueous|solution)$/i;
const looksIon = name => { const w = String(name).toLowerCase().split(/[^a-z]+/).filter(Boolean); return w.length > 0 && w.every(x => ION_WORD.test(x)); };

const RE = {
  // 無機陰離子與小分子的字根。不要求左邊的字界，才抓得到 pyrophosphate、peroxodisulfate、bisulfite 這種加了前綴的
  // 中文的無機鹽字樣。中文不分詞，所以另外擋掉帶有機字根的（去氧核糖磷酸有「核」「糖」，就不是無機鹽）
  ionCn: /(氯化|溴化|碘化|氟化|氫氧化|氧化|過氧化|硝酸|亞硝酸|硫酸|亞硫酸|焦亞硫酸|硫化|硫代硫酸|磷酸|亞磷酸|焦磷酸|碳酸|硼酸|矽酸|氰化|氰酸|硫氰酸|疊氮|氯酸|亞氯酸|過氯酸|次氯酸|溴酸|碘酸|過錳酸|鉻酸|鉬酸|鎢酸|釩酸|砷酸|亞砷酸|硒酸|亞硒酸|過硫酸|連二亞硫酸|胺磺酸|鐵氰化|亞鐵氰化|亞硝醯|聯胺|羥胺|臭氧)/,
  organicCn: /(糖|核|苷|苯|萘|酯|醇|酚|醚|酮|醛|烷|烯|炔|胺基酸|蛋白|肽|纖維|澱粉|脂肪|甘油|維生素)/,
  // 四級銨與鏻鹽。-onium 抓得到 ammonium／phosphonium／benzalkonium／cetrimonium 與 -onium 結尾的肌鬆劑；
  // 其餘永久帶正電、名字裡沒有 onium 的（膽鹼、甜菜鹼、肉鹼、硫胺、異丙托溴銨）另外列。這份名單不求完備，
  // 真正的判準是「氮或磷上四個取代基、永久帶正電、α 位沒有好抽的氫」，看到可疑的就提醒。
  quaternary: /(onium|curium\b|tropium\b|ospium\b|cholin|betain|carnitin|thiamin|quaternium|pyridinium|imidazolium|thiazolium|piperidinium|pyrrolidinium|morpholinium|guanidinium|季銨|季鏻|四級銨|膽鹼|甜菜鹼|肉鹼|硫胺|苯二甲烴銨|吡啶鎓|咪唑鎓|銨鹽|鏻鹽)/i,
  // 多元羧酸與以羧酸為主的螯合劑。-dioic／-dioate 抓得到系統命名的二元酸（hexanedioic acid）。
  // 刻意不收天門冬胺酸、麩胺酸這類胺基二酸：它們的 α 位有好抽的氫，反應得很快，不屬於這個失敗模式。
  polyacid: /(citric|citrat|tartar|tartrat|succinic|succinat|malic\b|malat|maleic|maleat|fumaric|fumarat|oxalic|oxalat|malonic|malonat|glutaric|glutarat|adipic|adipat|phthalic|phthalat|pimelat|suberat|sebacat|azelaic|azelat|aconitat|isocitrat|edetat|\bedta\b|\bdtpa\b|pentetat|nitrilotriacet|iminodiacet|dioic\b|dioat|dicarboxyl|tricarboxyl|檸檬酸|枸櫞酸|酒石酸|琥珀酸|丁二酸|蘋果酸|馬來酸|順丁烯二酸|反丁烯二酸|富馬酸|草酸|丙二酸|戊二酸|己二酸|壬二酸|辛二酸|庚二酸|癸二酸|鄰苯二甲酸|烏頭酸|依地酸|乙二胺四乙酸|二乙烯三胺五乙酸|次氮基三乙酸|亞胺基二乙酸|二羧酸|三羧酸|多元羧酸)/i,
};

const CLASSES = [
  {
    id: 'ion',
    name: { zh: '無機鹽或帶電小離子', en: 'inorganic salt or small charged ion' },
    // 磷酸鹽、碳酸氫鹽、亞硫酸氫鹽這些最常見的緩衝劑與抗氧化劑都在這一類，而它們的速率常數低得離譜
    // （磷酸氫根 1.5×10⁵、碳酸氫根 8.5×10⁶），描述符卻看不出來
    test: e => (looksIon(e.name) || (RE.ionCn.test(e.name) && !RE.organicCn.test(e.name))) && (!Number.isFinite(e.mw) || e.mw < ION_MW),
    zh: '這一味的名稱看起來是無機鹽或帶電小離子。這一類的描述符跟有機分子不在同一個尺度上，類推在這一類身上最不準：磷酸鹽、碳酸氫鹽這些常見的緩衝劑，實際的反應速率常數比看起來低好幾個數量級。',
    en: 'The name suggests an inorganic salt or a small charged ion. Descriptors for this class are not on the same scale as those of organic molecules, and read-across is at its least reliable here: common buffers such as phosphate and bicarbonate react several orders of magnitude more slowly than their descriptors suggest.',
  },
  {
    id: 'quaternary',
    name: { zh: '四級銨鹽或鏻鹽', en: 'quaternary ammonium or phosphonium salt' },
    // 氮或磷上四個取代基、永久帶正電，α 位沒有好抽的氫；苯二甲烴銨（benzalkonium）這類防腐劑就在這一類
    test: e => RE.quaternary.test(e.name),
    zh: '這一味的名稱看起來是四級銨鹽或鏻鹽。這一類永久帶正電、旁邊沒有好抽的氫，描述符卻看起來像一般的有機胺，類推容易推得太高。',
    en: 'The name suggests a quaternary ammonium or phosphonium salt. This class carries a permanent positive charge and has no readily abstractable neighbouring hydrogen, yet its descriptors resemble those of an ordinary organic amine, so read-across tends to overestimate it.',
  },
  {
    id: 'polyacid',
    name: { zh: '多元羧酸', en: 'polycarboxylic acid' },
    // 檸檬酸、草酸、酒石酸、EDTA 這些緩衝劑與螯合劑：羧基旁邊的氫被兩邊的羰基拉走，不好抽
    test: e => RE.polyacid.test(e.name),
    zh: '這一味的名稱看起來是多元羧酸。這一類的羧基旁邊往往沒有好抽的氫，描述符卻看起來像個會反應的有機分子。同一類裡有的推得準（己二酸、壬二酸），有的差了好幾個數量級（草酸、檸檬酸、EDTA），所以這個數字要特別當心。',
    en: 'The name suggests a polycarboxylic acid. In this class the carboxyl groups often leave no readily abstractable hydrogen, while the descriptors still look like those of a reactive organic molecule. Some members read across well (adipic and azelaic acid), others are off by several orders of magnitude (oxalic acid, citric acid, EDTA), so treat this figure with particular care.',
  },
];

// 抄寫對帳的結果，翻成人話。值由 data/koh.json 的 chk 欄來：ok、單一來源、人工確認（後面可能還跟著括號）
const CHECKED = {
  ok: { zh: '兩個獨立來源抄出來一樣', en: 'two independent reads of the source agree' },
  single: { zh: '只辨識過一次，沒有第二個來源對帳', en: 'recognised only once, with no second source to check it against' },
  manual: { zh: '抄寫有疑義，放大原頁人工核過', en: 'the transcription was in doubt and was checked by eye against the magnified original page' },
};
const chkKind = chk => (chk === 'ok' ? 'ok' : chk === '單一來源' ? 'single' : String(chk).startsWith('人工確認') ? 'manual' : null);

// mix.js 的 ROLE_NAME 的副本（那邊沒有匯出）。認不得的角色就照原字回去，不自己補一個名字
const ROLE_NAME = {
  active: { zh: '有效成分', en: 'active ingredient' }, buffer: { zh: '緩衝劑', en: 'buffer' }, preservative: { zh: '防腐劑', en: 'preservative' },
  stabiliser: { zh: '安定劑', en: 'stabiliser' }, other: { zh: '其他成分', en: 'other' },
};

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`akin：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const isBi = x => isText(x?.zh) && isText(x?.en);
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };

const SUP = ['⁰', '¹', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];
const sup = n => String(n).split('').map(c => (c === '-' ? '⁻' : SUP[+c])).join('');
/** 速率常數寫成好讀的指數：6000000000 → 6 × 10⁹ */
function sci(k, digits = 2) {
  let e = Math.floor(Math.log10(k));
  let m = Number((k / 10 ** e).toPrecision(digits));
  if (m >= 10) { m = Number((m / 10).toPrecision(digits)); e += 1; }   // 9.99 進位成 10 時要把指數帶上去
  return `${m} × 10${sup(e)}`;
}
const fold = x => String(x >= 100 ? Math.round(x) : Number(x.toPrecision(2)));  // 100 以上取整數，免得 136 倍被寫成 140 倍

/** 等級、來源與數字必須對得上。對不上就是上游組錯了，寧可當掉也不要生出一句講錯的話 */
function checkEntry(entry) {
  need(isObj(entry), 'entry 要是一個物件（src/mix.js 的 provenance 其中一項）');
  need(isText(entry.name), 'entry 沒有名稱');
  const { name, grade } = entry, kind = entry.kind ?? null, k = entry.kOH ?? null, from = entry.from ?? [];
  need(GRADES.includes(grade), `${name} 的等級是「${grade}」：provenance 只會是 ${GRADES.join('、')}`);
  need(k === null || (Number.isFinite(k) && k > 0), `${name} 的 kOH 要是正數或 null，收到 ${k}`);
  need(Array.isArray(from), `${name} 的 from 要是陣列`);
  need(entry.foldSpread == null || (Number.isFinite(entry.foldSpread) && entry.foldSpread > 0), `${name} 的 foldSpread 要是正數或 null`);
  need(entry.why == null || isBi(entry.why), `${name} 的 why 要有中文與英文`);
  if (grade === '文') need(kind === 'measured' && k !== null, `${name} 標成實測（文），卻沒有實測值或來源寫成 ${kind}`);
  if (grade === '理') need(kind === 'readAcross' && k !== null && from.length >= 2, `${name} 標成類推（理），卻沒有推估值、來源寫成 ${kind}，或沒列出借了哪幾個`);
  if (grade === '空') need(k === null, `${name} 標成沒有數字（空），卻帶著一個數字 ${k}`);
  return entry;
}

/** 一個鄰居：mix.js 攤平過的 { name, k, distance, chk }，也吃得下 koh.js 原本的 { row, distance } */
function neighbour(f, where) {
  need(isObj(f), `${where}的鄰居不是物件`);
  const name = f.name ?? f.row?.name, k = f.k ?? f.row?.k, chk = f.chk ?? f.row?.chk, d = f.distance;
  need(isText(name) && Number.isFinite(k) && k > 0, `${where}的鄰居沒有名稱或速率常數`);
  need(Number.isFinite(d) && d >= 0, `${where}的鄰居沒有距離`);
  need(isText(chk), `${where}的鄰居（${name}）沒有對帳結果`);
  const band = LIKENESS.find(b => d <= b.max), ck = chkKind(chk);
  return {
    name, k, distance: d, chk,
    likeness: bi(`${band.zh}：${band.zhWhy}（描述符距離 ${Number(d.toPrecision(2))}，上限 ${MAX_DISTANCE}）`,
                 `${band.en}: ${band.enWhy} (descriptor distance ${Number(d.toPrecision(2))}, limit ${MAX_DISTANCE})`),
    checked: ck ? bi(CHECKED[ck].zh, CHECKED[ck].en) : bi(`對帳結果照原樣是「${chk}」`, `the transcription check reads "${chk}" as recorded`),
    value: bi(`${sci(k)} ${K_UNIT}`, `${sci(k)} ${K_UNIT}`),
  };
}

const nearest = list => (list.length ? Math.min(...list.map(x => x.distance)) : null);
const farthest = list => (list.length ? Math.max(...list.map(x => x.distance)) : null);

/** 這一味落在哪幾個已知的失敗模式裡。只看名稱與分子量，所以是「看起來像」，不是斷定 */
export function failureModes(entry) {
  checkEntry(entry);
  return freeze(CLASSES.filter(c => c.test({ name: entry.name, mw: entry.mw })).map(c => ({ id: c.id, name: bi(c.name.zh, c.name.en), zh: c.zh, en: c.en })));
}

/** 這一味的把握程度。判準是上面那幾個常數，不是憑感覺 */
export function confidence(entry) {
  checkEntry(entry);
  const k = entry.kOH ?? null, from = (entry.from ?? []).map((f, i) => neighbour(f, `${entry.name} 第 ${i + 1} 個`));
  if (k === null) return freeze({ level: 'none', text: bi('這一味沒有數字。不要拿別的成分的值頂替。', 'There is no number for this ingredient. Do not substitute a value from another ingredient.') });
  if (entry.kind === 'measured') return freeze({ level: 'measured', text: bi('有實測值，這一味不靠推估。', 'A measured value exists; this ingredient does not rely on an estimate.') });
  const modes = failureModes(entry), d0 = nearest(from), spread = entry.foldSpread ?? null;
  const why = [];
  if (modes.length) why.push(bi(`它看起來是${modes.map(m => m.name.zh).join('、')}，這幾類的類推最不準`, `it looks like ${modes.map(m => m.name.en).join(' / ')}, the classes where read-across is least reliable`));
  if (spread === null || d0 === null) why.push(bi('借來的那幾個差幾倍、有多近，上游沒有記下來', 'how far apart and how close the borrowed compounds are was not recorded upstream'));
  else {
    if (spread > GOOD_FOLD) why.push(bi(`借來的那幾個自己就差 ${fold(spread)} 倍`, `the compounds borrowed from differ among themselves by a factor of ${fold(spread)}`));
    if (d0 > GOOD_DISTANCE) why.push(bi(`最像的那一個也只到距離 ${Number(d0.toPrecision(2))}`, `even the closest match is at a distance of ${Number(d0.toPrecision(2))}`));
  }
  if (!why.length) return freeze({ level: 'good', text: bi(`借到的化合物夠像（最近的距離 ${Number(d0.toPrecision(2))}），彼此也一致（差 ${fold(spread)} 倍），可以當成同一個量級的估計。`,
    `The compounds borrowed from are close enough (nearest distance ${Number(d0.toPrecision(2))}) and consistent with one another (a factor of ${fold(spread)}), so this can be read as an order-of-magnitude estimate.`) });
  return freeze({ level: 'rough', text: bi(`只能當成粗估：${why.map(w => w.zh).join('；')}。`, `Treat this as a rough figure only: ${why.map(w => w.en).join('; ')}.`) });
}

function headline(entry, borrowed) {
  if (entry.grade === '文') return bi('查到實測值，不是推的。', 'A measured value was found; this is not an estimate.');
  if (entry.grade === '理') return bi(`沒有實測值，借了描述符最像的 ${borrowed.length} 個化合物推出來的。`,
    `No measured value; estimated by reading across the ${borrowed.length} compounds closest in descriptor space.`);
  return (entry.from ?? []).length
    ? bi('查不到實測值，看過最接近的幾個化合物但都不夠像，沒有借，這一味沒有數字。', 'No measured value was found; the closest compounds were examined, none was similar enough, nothing was borrowed, and there is no number for this ingredient.')
    : bi('查不到實測值，也沒有可以拿來類推的描述符，這一味沒有數字。', 'No measured value was found and there are no descriptors to read across from, so there is no number for this ingredient.');
}

function valueOf(entry) {
  const k = entry.kOH ?? null;
  if (k === null) return { k: null, text: bi('沒有數字。', 'No number.') };
  if (entry.grade === '文') return { k, text: bi(`${sci(k)} ${K_UNIT}（實測值）`, `${sci(k)} ${K_UNIT} (measured)`) };
  return { k, text: bi(`約 ${sci(k)} ${K_UNIT}（類推值，當成同一個量級的估計，不是精確值）`, `about ${sci(k)} ${K_UNIT} (read across; an order-of-magnitude estimate, not an exact value)`) };
}

function spreadOf(entry, borrowed) {
  const s = entry.foldSpread ?? null;
  if (s === null || entry.grade !== '理') return null;
  const n = borrowed.length, f = fold(s);
  if (s <= SPREAD_TIGHT) return { fold: s, text: bi(`借來的 ${n} 個化合物彼此只差 ${f} 倍，算是一致。`, `The ${n} compounds borrowed from differ among themselves by a factor of only ${f}, which is consistent.`) };
  if (s <= GOOD_FOLD) return { fold: s, text: bi(`借來的 ${n} 個化合物彼此差 ${f} 倍，還算接近，但推估值本身就有這麼寬。`, `The ${n} compounds borrowed from differ among themselves by a factor of ${f}; that is still close, but the estimate is itself that wide.`) };
  if (s <= SPREAD_WIDE) return { fold: s, text: bi(`借來的 ${n} 個化合物彼此差 ${f} 倍，借來的這幾個本身就不一致，推估值跟著不確定。`, `The ${n} compounds borrowed from differ among themselves by a factor of ${f}; they do not agree with one another, and the estimate is correspondingly uncertain.`) };
  return { fold: s, text: bi(`借來的 ${n} 個化合物彼此差 ${f} 倍，自己就差了好幾個數量級，這個推估值只能當成「大概在這一帶」。`, `The ${n} compounds borrowed from differ among themselves by a factor of ${f}, several orders of magnitude apart, so the estimate means no more than "somewhere in this region".`) };
}

function caveatsFor(entry, borrowed, rejected) {
  const out = [], add = (zh, en) => out.push(bi(zh, en));
  const modes = failureModes(entry);

  if (entry.grade === '空') {
    add('這一味沒有速率常數，輻射那一軸就分不到它頭上的自由基。照實留空，不要拿別的成分或別的化合物的值頂替。',
        'This ingredient has no rate constant, so the radiation axis cannot apportion radicals to it. Leave it blank as it stands; do not substitute a value from another ingredient or another compound.');
    const same0 = rejected.filter(f => f.distance === 0);
    if (same0.length) add(`庫裡有 ${same0.length} 個化合物的 8 個描述符跟這一味完全一樣（${same0.map(f => f.name).join('、')}），很可能就是同一個分子只是名字不同。如果是，應該改用它的實測值，而不是停在「沒有數字」。`,
      `${same0.length} compound(s) in the library have exactly the same eight descriptors as this ingredient (${same0.map(f => f.name).join(', ')}) and may well be the same molecule under another name. If so, its measured value should be used rather than leaving this at "no number".`);
    if (rejected.length) {
      const inside = rejected.filter(f => f.distance <= MAX_DISTANCE).length;
      add(`引擎看過最接近的 ${rejected.length} 個化合物，其中${inside ? `只有 ${inside} 個` : '沒有一個'}在距離上限 ${MAX_DISTANCE} 以內——要湊滿 ${MIN_NEIGHBOURS} 個才推估，所以一個都沒有借。下面列出來只是給人看引擎看過什麼，那些值沒有被用到。`,
          `The engine examined the ${rejected.length} closest compounds; ${inside ? `only ${inside} of them fall` : 'none of them falls'} within the distance limit of ${MAX_DISTANCE}. At least ${MIN_NEIGHBOURS} are needed before an estimate is made, so nothing was borrowed. They are listed only to show what was examined; none of their values was used.`);
    }
    for (const m of modes) add(m.zh, m.en);
    return freeze(out);
  }
  if (entry.grade === '文') return freeze(out);  // 實測值不受類推的失敗模式影響；沒話可講就不要湊話，caveats 是空的本身就代表「這是量出來的」

  for (const m of modes) add(m.zh, m.en);

  const s = entry.foldSpread ?? null;
  if (s !== null && s > GOOD_FOLD) add(`借來的這幾個化合物彼此差 ${fold(s)} 倍，比這個推估值寫出來的位數還寬。只看前一、兩位數字就好，不要照單引用。`,
    `The compounds borrowed from differ among themselves by a factor of ${fold(s)}, wider than the digits this estimate is written to. Read only the first digit or two; do not quote it as it stands.`);

  const d0 = nearest(borrowed), dMax = farthest(borrowed);
  if (d0 !== null && d0 > GOOD_DISTANCE) add(`最像的那一個化合物也只到距離 ${Number(d0.toPrecision(2))}（上限 3），不算近。`, `Even the closest compound is at a distance of ${Number(d0.toPrecision(2))} (limit 3), which is not close.`);
  if (dMax !== null && dMax > 2.60) add(`借來的化合物裡最遠的到距離 ${Number(dMax.toPrecision(2))}，比隨便抓一個化合物還遠，它對這個推估值的貢獻要當成沒有根據。`,
    `The farthest compound borrowed from is at a distance of ${Number(dMax.toPrecision(2))}, farther than an arbitrary compound would be; its contribution to the estimate should be treated as unfounded.`);

  const same0 = borrowed.filter(f => f.distance === 0);
  if (same0.length) add(`借來的化合物裡有 ${same0.length} 個的 8 個描述符跟這一味完全一樣（${same0.map(f => f.name).join('、')}），很可能就是同一個分子只是名字不同。如果是，應該直接用它的實測值，這一味就不必類推。`,
    `${same0.length} of the compounds borrowed from have exactly the same eight descriptors as this ingredient (${same0.map(f => f.name).join(', ')}) and may well be the same molecule under another name. If so, its measured value should be used directly and this ingredient need not be read across at all.`);

  const single = borrowed.filter(f => chkKind(f.chk) === 'single'), manual = borrowed.filter(f => chkKind(f.chk) === 'manual');
  if (single.length) add(`借來的 ${borrowed.length} 個化合物裡，有 ${single.length} 個的速率常數只辨識過一次，沒有第二個來源對帳（${single.map(f => f.name).join('、')}）。抄錯一位數就是差十倍，而這個推估值就是從這些數字平均出來的。`,
    `Of the ${borrowed.length} compounds borrowed from, ${single.length} had their rate constant recognised only once, with no second source to check it against (${single.map(f => f.name).join(', ')}). A single misread digit is a factor of ten, and this estimate is an average of exactly these numbers.`);
  if (manual.length) add(`借來的化合物裡有 ${manual.length} 個當初抄寫有疑義，是放大原頁人工核過的（${manual.map(f => f.name).join('、')}）。`,
    `${manual.length} of the compounds borrowed from had a doubtful transcription that was checked by eye against the magnified original page (${manual.map(f => f.name).join(', ')}).`);

  // 借來的鄰居落在失敗模式裡、但這一味自己不是那一類：等於拿不同種的東西在推
  const mine = new Set(modes.map(m => m.id));
  for (const c of CLASSES) {
    if (mine.has(c.id)) continue;
    const bad = borrowed.filter(f => c.test({ name: f.name, mw: NaN }));
    if (bad.length) add(`借來的 ${borrowed.length} 個化合物裡，有 ${bad.length} 個看起來是${c.name.zh}（${bad.map(f => f.name).join('、')}），跟這一味不是同一類。這一類的值本身就不好推，拿來當根據要打折。`,
      `Of the ${borrowed.length} compounds borrowed from, ${bad.length} look like a ${c.name.en} (${bad.map(f => f.name).join(', ')}), which is not what this ingredient is. Values for that class are themselves hard to predict, so they are weak ground to stand on.`);
  }

  const v = VALIDATION, dl = Number.isFinite(entry.mw) && entry.mw >= DRUGLIKE_MW;
  if (dl) add(`這是類推值。留一驗證下，像藥的分子中位誤差 ${v.drugLike.median} 倍、${v.drugLike.within3}% 落在 3 倍內、${v.drugLike.within10}% 落在 10 倍內。`,
    `This is a read-across value. In leave-one-out validation on drug-like molecules the median error is a factor of ${v.drugLike.median}, with ${v.drugLike.within3}% within a factor of 3 and ${v.drugLike.within10}% within a factor of 10.`);
  else add(`這是類推值。留一驗證下，像藥的分子中位誤差 ${v.drugLike.median} 倍、${v.drugLike.within3}% 落在 3 倍內；但這一味${Number.isFinite(entry.mw) ? `的分子量 ${Number(entry.mw.toPrecision(4))}，` : ''}不在那批像藥的分子裡（${DRUGLIKE_MW} 以上），對得上的是全部 ${v.all.n} 筆那一組：中位 ${v.all.median} 倍、${v.all.within3}% 落在 3 倍內。`,
    `This is a read-across value. In leave-one-out validation on drug-like molecules the median error is a factor of ${v.drugLike.median}, with ${v.drugLike.within3}% within a factor of 3; but this ingredient${Number.isFinite(entry.mw) ? `, at a molecular weight of ${Number(entry.mw.toPrecision(4))},` : ''} is not among those drug-like molecules (${DRUGLIKE_MW} and above), so the applicable figures are those for all ${v.all.n} compounds: a median factor of ${v.all.median}, with ${v.all.within3}% within a factor of 3.`);
  add('借來的值不一定是在同一個 pH 量的，而羧酸、胺這類會隨 pH 改變帶電狀態的成分，速率常數也跟著變。',
      'A borrowed value was not necessarily measured at the same pH, and for groups such as carboxylic acids and amines, whose charge state changes with pH, the rate constant changes with it.');
  return freeze(out);
}

/**
 * 一味成分 → 一段看得懂的說明。entry＝src/mix.js 的 provenance 其中一項。
 * borrowed＝真的借來算的鄰居；rejected＝引擎看過但判定太遠、一個都沒借的（只有 grade 空才會有），兩者不會同時非空。
 */
export function explainOne(entry) {
  checkEntry(entry);
  const all = (entry.from ?? []).map((f, i) => neighbour(f, `${entry.name} 第 ${i + 1} 個`));
  const borrowed = entry.grade === '理' ? all : [];
  const rejected = entry.grade === '空' ? all : [];
  const role = entry.role ?? null, rn = role && ROLE_NAME[role];
  return freeze({
    name: entry.name, role, roleName: rn ? bi(rn.zh, rn.en) : (isText(role) ? bi(role, role) : null),
    grade: entry.grade, kind: entry.kind ?? null, mw: Number.isFinite(entry.mw) ? entry.mw : null,
    headline: headline(entry, borrowed),
    value: valueOf(entry),
    borrowed, rejected,
    spread: spreadOf(entry, borrowed),
    confidence: confidence(entry),
    classes: failureModes(entry),
    caveats: caveatsFor(entry, borrowed, rejected),
    why: entry.why ?? null,   // koh.js 自己那句話，照抄不改
  });
}

/** 整個配方 → 總結 + 每一味。provenance＝buildMix 回傳的那個陣列 */
export function explainMix(provenance) {
  need(Array.isArray(provenance), 'provenance 要是一個陣列（src/mix.js 的 buildMix 回傳的那個）');
  const items = provenance.map(explainOne);
  const counts = { measured: 0, readAcross: 0, none: 0 };
  for (const it of items) counts[it.grade === '文' ? 'measured' : it.grade === '理' ? 'readAcross' : 'none'] += 1;
  const level = items.length ? items.map(it => it.confidence.level).reduce((a, b) => (CONFIDENCE_RANK[b] < CONFIDENCE_RANK[a] ? b : a)) : 'none';

  const parts = [], partsEn = [];
  if (counts.measured) { parts.push(`${counts.measured} 味查到實測值`); partsEn.push(`${counts.measured} have a measured value`); }
  if (counts.readAcross) { parts.push(`${counts.readAcross} 味是類推的`); partsEn.push(`${counts.readAcross} are read across`); }
  if (counts.none) { parts.push(`${counts.none} 味沒有數字`); partsEn.push(`${counts.none} have no number at all`); }
  const head = items.length
    ? bi(`這個配方 ${items.length} 味成分裡，${parts.join('、')}。`, `Of the ${items.length} ingredients in this formulation, ${partsEn.join(', ')}.`)
    : bi('這個配方沒有列出任何成分。', 'This formulation lists no ingredients.');

  const out = [], add = (zh, en) => out.push(bi(zh, en));
  const noneOnes = items.filter(it => it.grade === '空'), readAcrossOnes = items.filter(it => it.grade === '理');
  if (noneOnes.length) add(`這 ${noneOnes.length} 味沒有速率常數：${noneOnes.map(it => it.name).join('、')}。輻射那一軸分不到它們頭上的自由基，整瓶的結果是上限，不是實際含量。`,
    `No rate constant for ${noneOnes.length} ingredient(s): ${noneOnes.map(it => it.name).join(', ')}. The radiation axis cannot apportion radicals to them, so the figure for the whole solution is an upper bound, not an actual content.`);
  if (readAcrossOnes.length) add(`這 ${readAcrossOnes.length} 味的速率常數是類推的，不是量出來的：${readAcrossOnes.map(it => it.name).join('、')}。留一驗證下，像藥的分子中位誤差 ${VALIDATION.drugLike.median} 倍、${VALIDATION.drugLike.within3}% 落在 3 倍內、${VALIDATION.drugLike.within10}% 落在 10 倍內；全部 ${VALIDATION.all.n} 筆則是中位 ${VALIDATION.all.median} 倍、${VALIDATION.all.within3}% 落在 3 倍內。`,
    `The rate constants for ${readAcrossOnes.length} ingredient(s) are read across, not measured: ${readAcrossOnes.map(it => it.name).join(', ')}. In leave-one-out validation on drug-like molecules the median error is a factor of ${VALIDATION.drugLike.median}, with ${VALIDATION.drugLike.within3}% within a factor of 3 and ${VALIDATION.drugLike.within10}% within a factor of 10; across all ${VALIDATION.all.n} compounds the median is a factor of ${VALIDATION.all.median}, with ${VALIDATION.all.within3}% within a factor of 3.`);
  const flagged = items.filter(it => it.classes.length && it.grade === '理');
  if (flagged.length) add(`這 ${flagged.length} 味落在已知推不準的類別裡：${flagged.map(it => `${it.name}（${it.classes.map(c => c.name.zh).join('、')}）`).join('、')}。這幾味的數字要當心。`,
    `${flagged.length} ingredient(s) fall into classes known to read across badly: ${flagged.map(it => `${it.name} (${it.classes.map(c => c.name.en).join(' / ')})`).join(', ')}. Treat their figures with care.`);
  const singles = items.filter(it => it.borrowed.some(f => chkKind(f.chk) === 'single'));
  if (singles.length) add(`這 ${singles.length} 味借到了只辨識過一次、沒有第二個來源對帳的速率常數：${singles.map(it => it.name).join('、')}。`,
    `${singles.length} ingredient(s) borrowed from rate constants that were recognised only once, with no second source to check them against: ${singles.map(it => it.name).join(', ')}.`);
  if (items.length && counts.readAcross === 0 && counts.none === 0) add('每一味都查到實測值，這個配方的速率常數沒有一個是推的。',
    'Every ingredient has a measured value; not one of this formulation\u2019s rate constants is an estimate.');

  return freeze({ total: items.length, counts, headline: head, confidence: { level, text: confidenceText(level) }, caveats: out, items });
}

function confidenceText(level) {
  if (level === 'measured') return bi('每一味都有實測值。', 'Every ingredient has a measured value.');
  if (level === 'good') return bi('沒有實測值的那幾味，借到的化合物夠像也夠一致，整體可以當成同一個量級的估計。', 'For the ingredients without a measured value, the compounds borrowed from are close enough and consistent enough that the whole can be read as an order-of-magnitude estimate.');
  if (level === 'rough') return bi('裡面有成分只能當成粗估，整個配方的結果就跟著只能當成粗估。', 'Some ingredient is no better than a rough figure, so the result for the whole formulation is no better than a rough figure either.');
  return bi('裡面有成分完全沒有數字，整瓶的結果是上限，不是實際含量。', 'Some ingredient has no number at all, so the figure for the whole solution is an upper bound, not an actual content.');
}

export const AKIN_LIMITS = freeze({ maxDistance: MAX_DISTANCE, minNeighbours: MIN_NEIGHBOURS, goodFold: GOOD_FOLD, goodDistance: GOOD_DISTANCE, spreadTight: SPREAD_TIGHT, spreadWide: SPREAD_WIDE, drugLikeMw: DRUGLIKE_MW, ionMw: ION_MW, likeness: LIKENESS.map(b => b.max), confidenceRank: { ...CONFIDENCE_RANK } });
export const AKIN_VALIDATION = freeze(structuredClone(VALIDATION));
export const AKIN_CLASSES = freeze(CLASSES.map(c => c.id));

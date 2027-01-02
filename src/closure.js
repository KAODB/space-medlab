// 容器封蓋完整性：艙壓跟地面不一樣、溫度又會變，封蓋與針筒推桿承受多少。
// 純計算：不 import 畫面、不連網、不讀檔，資料由呼叫端傳進來；回傳的物件一律凍結。
//
// 為什麼這一項值得算：一瓶在地面（約 101 千帕）封好的藥帶上太空站，艙壓本身就跟地面不同，
// 出艙活動前的減壓程序還會再低一截（10.2 磅力每平方英寸絕對壓，約 70 千帕）。瓶子是硬的，裡面的壓力不會跟著降，
// 所以封蓋從那一刻起一直承受內外壓差；預充填針筒的推桿沒有東西擋，氣泡脹大就把它往外推。
// 這三件事客戶動得了：選容器、選封蓋、留多少頂空。
//
// 這一支回答的是「封蓋承受多少壓力」，**不是**「會不會漏、還是不是無菌」。後者只能實測
// （氦氣檢漏、頂空分析這一類，美國藥典第 1207 章那一系列寫的就是怎麼選與怎麼驗）。這句話固定放進每一個終點的 why，
// 因為算得出一個壓差很容易被讀成「所以會漏／不會漏」，那是這一支最可能被誤用的地方。
//
// 四件事這一支刻意不做：
//   1. 不預測漏率、不預測無菌（上一段）。
//   2. 不算真空下的蒸發與昇華（那是真空那一軸的事，不在這裡）。
//   3. 不改 src/pack.js、data/pack.json——容器幾何與阻隔性質是那一支的事，這裡只收呼叫端傳進來的那幾個數字。
//   4. 不自己訂任何一個「封蓋撐得住多少」的預設值。holdKPa 沒填就是沒有規格（limit 是 null），
//      不拿業界常見值頂替——那會讓畫面上出現一條沒有人量過的紅線。
//
// 方向性（看的人一定要知道是偏哪一邊）：
//   - 推桿位移算的是「完全沒有摩擦」的上限。真的針筒有起動摩擦力與滑動摩擦力，實際會少於這個數字；
//     有填 breakLooseN 才擋得住，沒填就是上限。
//   - 頂空當成被水蒸氣飽和（容器裡有藥水）。乾粉與凍乾劑型沒有自由水，這一支不適用，那是 C4 那一支。
//   - 0 °C 以下仍用「水面上」的飽和蒸氣壓，沒有換成「冰面上」的。冰面上比較低，所以算出來的瓶內壓力偏高、
//     壓差偏大——偏嚴格的那一邊。

import { result } from './kinetics.js';

export const KIND = 'closure';

/**
 * 收得下的容器種類。vial＝管瓶／西林瓶（沒有推桿），syringe＝預充填針筒，cartridge＝卡式瓶（筆芯）。
 * 這一格分的是**給藥形式**（有沒有會動的推桿），跟 C3 的 `mix.formulation.container.materialId` 分的**材質**是兩回事，
 * 兩個要一起看：材質決定阻隔（那是 pack.js 的事），給藥形式決定壓差由封蓋扛還是由推桿讓掉（這一支的事）。
 */
export const CONTAINER_TYPES = Object.freeze(['vial', 'syringe', 'cartridge']);
const PLUNGER_TYPES = Object.freeze(['syringe', 'cartridge']);

/**
 * data/pack.json 的容器代號 → 這一支的 type。null＝這一支不適用（泡殼與鋁箔袋裝的是固體劑型，沒有頂空壓差這回事）。
 * 只看 pack.json 自己寫的容器名稱就分得出來，沒有多加任何判斷；新增或改名的容器會讓 test/closure.test.mjs 紅掉。
 * 放在這裡而不是 pack.json，是因為「有沒有推桿」是這一支的軸，不是包裝阻隔性質的一部分（也不動 pack.js）。
 * 呼叫端要覆寫就直接傳自己的 container.type，這張表只是預設對照。
 *
 * 安瓿的一點保留：聚乙烯安瓿是吹灌封一體成形，封的是塑料本身不是膠塞，所以「封蓋撐得住多少」對它是另一件事
 * （要問的是熔封處的強度）。這裡仍歸 vial，因為氣體那一邊的算法一樣；holdKPa 要填什麼由使用者自己決定。
 */
export const PACK_CONTAINER_TYPE = Object.freeze({
  'glass-type1-vial': 'vial',
  'glass-type3-vial': 'vial',
  'pp-bottle': 'vial',
  'pe-ampoule': 'vial',
  'pvc-pvdc-blister': null,
  'alu-foil-pouch': null,
  'pfs-glass-syringe': 'syringe',
});

const K0 = 273.15;
const P_STD_PA = 101325;            // 標準大氣壓：定義值（第十屆國際度量衡大會 1954），不是量出來的，所以不掛出處
const PSI_PA = 6894.757293168361;   // 1 磅力每平方英寸 ＝ 4.4482216152605 牛頓 ÷ (0.0254 公尺)²：兩個都是定義值，所以不掛出處
const DEFAULT_FILL_PRESSURE_PA = P_STD_PA;
const DEFAULT_FILL_TEMP_C = 20;
// 輸入的合理範圍：只用來擋單位傳錯（例如把千帕當成帕、把公分當成毫米），不是物理上的界線
const RANGE = { tempC: [-250, 250], pressurePa: [0, 1e8], ml: [0, 1e5], mm: [0, 1e4], kPa: [0, 1e6], newton: [0, 1e6] };

const bi = (zh, en) => ({ zh, en });
const fail = msg => { throw new Error(`closure：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const blankish = x => x === null || x === undefined;
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 4) => (x === 0 ? '0' : String(Number(x.toPrecision(n))));

// 標準形狀之外多一格 extra：瓶內壓力、氣泡體積、用到的封口狀態。驗收與畫面的那一句話要看這裡
const out = (endpoints, meta, extra) => Object.freeze({ ...result(KIND, endpoints, meta), extra: freeze(extra) });

// ── 有出處的東西 ──
// 每一個都帶雙語說明、出處與「在原文的哪裡讀到的」。查不到可核對的出處的情境就不內建（見 PRESSURE_SCENARIOS 的註解）。

/** 美國藥典對封蓋完整性試驗的章節。這一支不做那些試驗，放在這裡是為了讓 why 指得出「要實測的話去看哪一章」 */
export const PHARMACOPOEIA = freeze({
  name: bi('美國藥典第 1207 章〈無菌產品的包裝完整性評估〉，底下三個子章節分別講試驗方法怎麼選與怎麼驗證（1207.1）、檢漏技術（1207.2）、封口品質試驗技術（1207.3）',
    'United States Pharmacopeia General Chapter 1207, Package Integrity Evaluation-Sterile Products, with three subchapters on test method selection and validation (1207.1), leak test technologies (1207.2) and seal quality test technologies (1207.3)'),
  source: 'United States Pharmacopeia. General Chapter 〈1207〉 Package Integrity Evaluation—Sterile Products. USP-NF 2017;M99926_01_01，doi 10.31003/USPNF_M99926_01_01',
  url: 'https://doi.org/10.31003/USPNF_M99926_01_01',
  where: bi('出版社的官方摘要頁，第 1 節 INTRODUCTION 全文與三個子章節的標題；章節本文要訂閱才看得到，沒有打開',
    'The publisher official abstract page, the full text of section 1 INTRODUCTION and the titles of the three subchapters; the body of the chapter is behind a subscription and was not opened'),
  readLevel: 'document',
});

/** 水的飽和蒸氣壓公式的出處。本專案 data/pack.json 已經收了同一條，src/pack.js 的 es() 在用，這裡沿用同一條、不另立 */
export const WATER_VAPOUR = freeze({
  formula: 'es(T) = 6.1094 exp[17.625 T / (T + 243.04)]，T 用攝氏、結果是百帕',
  note: bi('改良後的 Magnus 式。本模組把它乘 100 換成帕。頂空裡的水蒸氣分壓就取這個值，也就是假設頂空被水蒸氣飽和（容器裡有藥水）。'
    + '這是氣象用的式子，適用範圍約 −40 到 50 °C——本專案的儲存溫度都在裡面；拿去 100 °C 會差約 3%，所以不要拿它算沸點附近的事。',
    'The improved Magnus form. This module multiplies it by 100 to convert to pascals. The water vapour partial pressure in the headspace is taken to be this value, i.e. the headspace is assumed to be saturated with water vapour because there is solution in the container. It is a meteorological formula good over roughly -40 to 50 C, which covers every storage temperature in this project; at 100 C it is about 3% off, so it should not be used for anything near the boiling point.'),
  source: 'Alduchov OA, Eskridge RE. Improved Magnus form approximation of saturation vapor pressure. J Appl Meteorol 1996;35(4):601-609，doi 10.1175/1520-0450(1996)035<0601:IMFAOS>2.0.CO;2',
  url: 'https://doi.org/10.1175/1520-0450(1996)035<0601:IMFAOS>2.0.CO;2',
  where: bi('式子與三個係數沿用本專案 data/pack.json 的出處 alduchov1996（該檔收的原文引文就是上面那一行，pack.js 的 es() 已經在用）；期刊、年、卷、期、頁與 DOI 對過 Crossref 全部一致；原文與摘要本身這一趟沒有打開，出版社擋自動抓取（HTTP 403）。',
    'The formula and its three coefficients are carried over from this project own source entry alduchov1996 in data/pack.json, whose recorded verbatim quote is the line above and which the es() helper in pack.js already uses. The journal, year, volume, issue, pages and DOI were all checked against Crossref and agree. The article itself and its abstract were not opened on this pass: the publisher refuses automated fetches (HTTP 403).'),
  readLevel: 'document',
});

/**
 * 內建的壓力情境。規矩：**查不到對得回去的出處的情境就不內建**，只收使用者自己填的數字——
 * 內建一個沒有出處的艙壓，等於把一個沒有人量過的數字印在每一份報告上。
 *
 * 這裡只有一個：出艙活動前的減壓。正常艙壓與艙外真空由呼叫端從 data/env.json 傳進來（見 scenariosWith），
 * 本模組不複製那兩個數字——複製就會有一天跟 env.json 對不起來。
 */
export const PRESSURE_SCENARIOS = freeze({
  evaPrebreathe: {
    id: 'evaPrebreathe',
    pressurePa: 10.2 * PSI_PA,
    name: bi('出艙活動前的減壓艙壓（10.2 磅力每平方英寸絕對壓）', 'Cabin pressure during the pre-EVA decompression stage (10.2 psia)'),
    note: bi('出艙前為了把體內的氮排掉，艙壓會降到 10.2 磅力每平方英寸絕對壓、氧提高到 26.5%。太空梭時代是全員待在這個壓力至少 12 小時；'
      + '國際太空站改成在氣密艙「露營」過夜，因為作業上的理由把時間壓在 8 小時 40 分以內。'
      + '10.2 磅力每平方英寸換算成 70326.5 帕（兩份文件自己印的換算值都寫 70.2 千帕，是它們的進位）。',
      'Before an EVA the cabin is taken down to 10.2 psia with the oxygen raised to 26.5% so that nitrogen can be washed out of the body. In the shuttle era the whole crew stayed at that pressure for at least 12 hours; on the International Space Station this became an overnight campout in the airlock, held to 8 hours and 40 minutes for operational reasons. Converting 10.2 psia gives 70326.5 Pa; both documents print their own rounded conversion of 70.2 kPa.'),
    sources: [
      {
        text: 'Gernhardt ML, Dervay JP, Waligora JM, Fitzpatrick DT, Conkin J. Extravehicular Activities (Chap. 5.4). In: Risin D, Stepaniak PC, eds. Biomedical Results of the Space Shuttle Program. NASA/SP-2013-607, 2013;315-26',
        url: 'https://www.nasa.gov/wp-content/uploads/2023/03/gernhardt-eva-ops-chp-5.4-2013.pdf',
        where: bi('全文第 2 頁左欄〈Preventing the Development of Decompression Sickness〉：「the crew members "prebreathe" oxygen for 1 hour before the cabin is depressurized to 70.2 kPa (10.2 psia) with 26.5% oxygen」，下一句是全員在這個壓力至少 12 小時',
          'Full text, page 2 left column, Preventing the Development of Decompression Sickness: "the crew members \'prebreathe\' oxygen for 1 hour before the cabin is depressurized to 70.2 kPa (10.2 psia) with 26.5% oxygen", with the next sentence giving the minimum of 12 hours for the whole crew at that pressure'),
        readLevel: 'fulltext',
      },
      {
        text: 'NASA Office of the Chief Health & Medical Officer. Decompression Sickness (DCS) Risk Mitigation. NASA-STD-3001 Technical Brief, Rev B, 2022;01-06',
        url: 'https://www.nasa.gov/wp-content/uploads/2023/03/dcs-technical-brief-ochmo.pdf',
        where: bi('全文第 5 頁〈Past NASA Decompression Protocols for Prevention of DCS〉的 Campout Protocol：在國際太空站氣密艙 10.2 磅力每平方英寸絕對壓、26.5% 氧過夜，時間限制 8 小時 40 分',
          'Full text, page 5, Past NASA Decompression Protocols for Prevention of DCS, Campout Protocol: an overnight stay in the International Space Station airlock at 10.2 psia with 26.5% oxygen, limited to 8 hours and 40 minutes'),
        readLevel: 'fulltext',
      },
    ],
    // 美國航太總署的素材使用規範：這兩份是該機構的公開文件，引用時要標明素材來源是該機構，
    // 不得使用它的識別標誌（Insignia／Logotype／Seal 都不在公眾領域），也不得讓人以為它背書了這支工具。
    // 本模組因此只印文件本身的題名、編號、年份與網址，讓讀的人自己核；畫面上不放任何該機構的標誌。
    usageNote: bi('素材來源是美國航太總署的公開技術文件；引用不代表該機構審查或背書本工具，畫面上不使用該機構的任何識別標誌。',
      'The source material is public technical documentation of the United States National Aeronautics and Space Administration. Citing it does not mean that the agency reviewed or endorsed this tool, and none of its identifiers or logos are used anywhere in the interface.'),
  },
});

// ── 小工具（匯出是為了讓測試與文件各自驗得到）──

/** 水的飽和蒸氣壓（帕），T 用攝氏。0 °C 以下仍是「水面上」的值，見檔頭的方向性 */
export function waterVapourPa(tempC) {
  need(isNum(tempC), `waterVapourPa：溫度要是數字，收到 ${tempC}`);
  return 100 * 6.1094 * Math.exp(17.625 * tempC / (tempC + 243.04));
}

/**
 * 封口在 (fillPressurePa, fillTempC) 的硬容器，到了 tempC 時瓶內的總壓（帕）。
 * 頂空的乾空氣照理想氣體等容升壓，水蒸氣那一份另外加（頂空當成飽和）：
 *   P內(T) ＝ (P封 − P水氣(T封))·T/T封 ＋ P水氣(T)，溫度用絕對溫標。
 */
export function insidePa(tempC, { fillPressurePa = DEFAULT_FILL_PRESSURE_PA, fillTempC = DEFAULT_FILL_TEMP_C } = {}) {
  need(isNum(tempC), `insidePa：溫度要是數字，收到 ${tempC}`);
  need(isNum(fillPressurePa) && fillPressurePa > 0, `insidePa：fillPressurePa 要是大於 0 的數字，收到 ${fillPressurePa}`);
  need(isNum(fillTempC), `insidePa：fillTempC 要是數字，收到 ${fillTempC}`);
  const esFill = waterVapourPa(fillTempC), dry = fillPressurePa - esFill;
  need(dry > 0, `insidePa：封口壓力 ${sig(fillPressurePa)} 帕低於 ${fillTempC} °C 時水的飽和蒸氣壓 ${sig(esFill)} 帕，那個狀態下水會沸騰，這一支算不了`);
  return dry * (tempC + K0) / (fillTempC + K0) + waterVapourPa(tempC);
}

/** 圓柱推桿的截面積（平方毫米）。內徑不是正數就回 null */
export function plungerAreaMm2(innerDiameterMm) {
  if (!isNum(innerDiameterMm) || innerDiameterMm <= 0) return null;
  return Math.PI * innerDiameterMm * innerDiameterMm / 4;
}

/**
 * 內建情境 ＋ 呼叫端傳進來的環境資料（loadEnv() 的回傳值）組成的完整情境表。
 * 正常艙壓與艙外真空的數字與出處都在 data/env.json，本模組只把它們轉成同一個形狀，不複製數字。
 * env 沒給（或缺那幾格）就只回內建的那一個。
 */
export function scenariosWith(env) {
  const cite = cell => (Array.isArray(cell?.sourceIds) ? cell.sourceIds : [])
    .map(id => (Array.isArray(env?.sources) ? env.sources : []).find(s => s?.id === id) ?? null)
    .filter(Boolean)
    .map(s => ({ text: [s.org, s.title, s.coverage].filter(x => typeof x === 'string' && x.trim() !== '').join('. '), url: s.url ?? null, where: bi('見 data/env.json 的 sources', 'See the sources list in data/env.json'), readLevel: 'document' }));
  const fromEnv = (id, key, zh, en) => {
    const cell = env?.[key]?.pressurePa;
    if (!isNum(cell?.value)) return [];
    return [{ id, pressurePa: cell.value, name: bi(zh, en), note: cell.note ?? bi('出處見 data/env.json。', 'See data/env.json for the source.'), sources: cite(cell), envCell: `${key}.pressurePa` }];
  };
  // 排序照「離地面多遠」：艙內正常 → 出艙前減壓 → 艙外真空
  return freeze([
    ...fromEnv('cabin', 'cabin', '艙內正常氣壓', 'Nominal cabin pressure'),
    { ...PRESSURE_SCENARIOS.evaPrebreathe },
    ...fromEnv('outside', 'outside', '艙外（真空）', 'Outside the station (vacuum)'),
  ]);
}

// ── 讀輸入 ──

const NUMERIC_FIELDS = Object.freeze([
  ['headspaceMl', 'ml'], ['fillMl', 'ml'], ['fillTempC', 'tempC'], ['fillPressurePa', 'pressurePa'],
  ['innerDiameterMm', 'mm'], ['holdKPa', 'kPa'], ['breakLooseN', 'newton'],
]);

/**
 * 讀並檢查 container。欄位名刻意跟 A3 的 ctx.o2 同一套（headspaceMl、fillMl、innerDiameterMm），不另立一套。
 * 形狀不對就 throw（那是呼叫端寫錯）；數字沒填就回到 missing，由終點回「空」（那是使用者還沒填）。
 */
function readContainer(container) {
  need(isObj(container), `container 要是 { type, headspaceMl, … }，收到 ${JSON.stringify(container ?? null)}`);
  need(CONTAINER_TYPES.includes(container.type), `container.type 只能是 ${CONTAINER_TYPES.join('／')}，收到 ${JSON.stringify(container.type)}`);
  const c = { type: container.type };
  for (const [name, range] of NUMERIC_FIELDS) {
    const v = container[name];
    if (blankish(v)) { c[name] = null; continue; }
    const [lo, hi] = RANGE[range];
    need(isNum(v), `container.${name} 要是數字或 null，收到 ${JSON.stringify(v)}`);
    need(v >= lo && v <= hi, `container.${name} 的 ${v} 不在 ${lo} 到 ${hi} 之間，單位是不是傳錯了`);
    c[name] = v;
  }
  // barrelInnerDiameterMm：分工方案的 D5 那一節當初是這樣寫的，但頂空那一組欄位名以 A3 的 ctx.o2 為準（innerDiameterMm）。
  // 舊名還收得下，兩個都給而且不一樣就擋下來——不然會有人改了一個、以為兩個都改到了
  if (!blankish(container.barrelInnerDiameterMm)) {
    const old = container.barrelInnerDiameterMm;
    need(isNum(old) && old > 0 && old <= RANGE.mm[1], `container.barrelInnerDiameterMm 要是大於 0 的數字或 null，收到 ${JSON.stringify(old)}`);
    need(c.innerDiameterMm === null || c.innerDiameterMm === old, `container 同時給了 innerDiameterMm（${c.innerDiameterMm}）與舊名 barrelInnerDiameterMm（${old}），兩個不一樣；留一個就好，以 innerDiameterMm 為準`);
    c.innerDiameterMm = old;
  }
  return c;
}

/** 歷程的檢查（kinetics.js 沒有把它的那一份匯出來，這裡自己做一份最小的） */
function readHistory(history) {
  need(isObj(history) && Array.isArray(history.tDays) && Array.isArray(history.tempC), 'history 要是 historyOf() 或 constantHistory() 的回傳值');
  const { tDays, tempC } = history;
  need(tDays.length >= 2 && tempC.length === tDays.length, `history.tDays 有 ${tDays.length} 點、tempC 有 ${tempC.length} 點，要等長而且至少 2 點`);
  tDays.forEach((v, i) => need(isNum(v), `history.tDays 第 ${i + 1} 點不是數字，收到 ${v}`));
  tempC.forEach((v, i) => {
    need(isNum(v), `history.tempC 第 ${i + 1} 點不是數字，收到 ${v}`);
    need(v >= RANGE.tempC[0] && v <= RANGE.tempC[1], `history.tempC 第 ${i + 1} 點的 ${v} 不在 ${RANGE.tempC[0]} 到 ${RANGE.tempC[1]} °C 之間，單位是不是傳錯了`);
  });
  for (let i = 1; i < tDays.length; i++) need(tDays[i] > tDays[i - 1], `history.tDays 要嚴格遞增，第 ${i} 點 ${tDays[i - 1]} 之後是 ${tDays[i]}`);
  return { tDays, tempC };
}

/** 艙壓：一個數字或跟歷程等長的陣列 → 等長陣列。沒給就回 null */
function readAmbient(pressurePa, n) {
  if (blankish(pressurePa)) return null;
  const [lo, hi] = RANGE.pressurePa;
  const one = v => {
    need(isNum(v), `pressurePa 要是數字或一串數字，收到 ${JSON.stringify(v)}`);
    need(v >= lo && v <= hi, `pressurePa 的 ${v} 不在 ${lo} 到 ${hi} 帕之間，單位是不是傳錯了（千帕要乘 1000）`);
    return v;
  };
  if (!Array.isArray(pressurePa)) { const v = one(pressurePa); return Array.from({ length: n }, () => v); }
  need(pressurePa.length === n, `pressurePa 是陣列就要跟歷程等長：收到 ${pressurePa.length} 點，歷程有 ${n} 點`);
  return pressurePa.map(one);
}

// ── 主函式 ──

// 每一個終點的 why 都要掛這一句，見檔頭
const CAVEAT = bi('這一格算的是封蓋承受多少壓力，不是會不會漏、也不是還是不是無菌——那兩件事只能實測（氦氣檢漏、頂空分析這一類）。',
  'This figure is the pressure the closure has to withstand. It is not whether the package leaks and not whether it is still sterile: those two can only be established by testing, such as helium leak testing or headspace analysis.');
const withCaveat = (zh, en) => bi(`${zh}${CAVEAT.zh}`, `${en} ${CAVEAT.en}`);

/**
 * 封蓋內外壓差與針筒推桿位移。
 *
 *   history      historyOf() 或 constantHistory() 的回傳值（溫度歷程）
 *   pressurePa   容器外面的壓力（帕）：一個數字，或跟歷程等長的陣列。注意這是**艙壓**，
 *                封口當下瓶子裡的壓力是 container.fillPressurePa，兩個不是同一格
 *   container    { type, headspaceMl, fillMl, fillTempC, fillPressurePa, innerDiameterMm, holdKPa, breakLooseN }
 *                headspaceMl／fillMl／innerDiameterMm 的欄位名跟 A3 的 ctx.o2 同一套，不要改名
 *
 * 回標準結果：closureDeltaKPa（千帕，up）與 plungerMm（毫米，up）。管瓶沒有推桿，plungerMm 回「—」。
 */
export function closure({ history, pressurePa, container } = {}) {
  const { tDays, tempC } = readHistory(history);
  const t = [...tDays], nulls = t.map(() => null);
  const c = readContainer(container);
  const ambient = readAmbient(pressurePa, t.length);
  const hasPlunger = PLUNGER_TYPES.includes(c.type);

  const assumptions = [], missing = [];
  const sealed = {
    fillPressurePa: c.fillPressurePa ?? DEFAULT_FILL_PRESSURE_PA,
    fillTempC: c.fillTempC ?? DEFAULT_FILL_TEMP_C,
    assumed: c.fillPressurePa === null || c.fillTempC === null,
    assumedFields: [c.fillPressurePa === null ? 'fillPressurePa' : null, c.fillTempC === null ? 'fillTempC' : null].filter(Boolean),
  };
  if (sealed.assumed) {
    assumptions.push(bi(`沒有填${sealed.assumedFields.includes('fillPressurePa') ? `封口壓力（當成 ${P_STD_PA} 帕，也就是地面海平面）` : ''}`
      + `${sealed.assumedFields.length === 2 ? '與' : ''}${sealed.assumedFields.includes('fillTempC') ? `封口溫度（當成 ${DEFAULT_FILL_TEMP_C} °C）` : ''}`
      + '，這一格是假設的、不是哪一條產線量到的；真的在高原分裝或冷房分裝就要自己填。',
      `The ${sealed.assumedFields.includes('fillPressurePa') ? `sealing pressure (taken as ${P_STD_PA} Pa, i.e. sea level on the ground)` : ''}`
      + `${sealed.assumedFields.length === 2 ? ' and the ' : ''}${sealed.assumedFields.includes('fillTempC') ? `sealing temperature (taken as ${DEFAULT_FILL_TEMP_C} C)` : ''}`
      + ' was not entered, so that cell is an assumption rather than a figure measured on any line. Fill it in for a line that actually seals at altitude or in a cold room.'));
  }
  assumptions.push(bi('頂空當成被水蒸氣飽和，也就是容器裡有藥水。乾粉與凍乾劑型沒有自由水，這一支不適用。',
    'The headspace is taken to be saturated with water vapour, i.e. there is solution in the container. A dry powder or a freeze-dried product has no free water and this module does not apply to it.'));

  const blank = (why, gapKind = 'notFound') => ({ t, y: [...nulls], grade: '空', gapKind, limit: null, limitSource: null, sources: [], why });
  const notApplicable = why => ({ t, y: [...nulls], grade: '—', limit: null, limitSource: null, sources: [], why });

  if (ambient === null) {
    missing.push('pressurePa');
    const why = withCaveat('算不出來：沒有給容器外面的壓力（pressurePa）。', 'Not computable: the pressure outside the container (pressurePa) was not given.');
    return out({ closureDeltaKPa: blank(why), plungerMm: blank(why) }, { assumptions, missing },
      { insidePa: null, ambientPa: null, bubbleMl: null, sealed, areaMm2: plungerAreaMm2(c.innerDiameterMm), scenario: null, boiling: false });
  }

  // ── 封蓋內外壓差 ──
  const inside = tempC.map(T => insidePa(T, sealed));
  const deltaKPa = inside.map((p, i) => (p - ambient[i]) / 1000);
  const esAt = tempC.map(waterVapourPa);
  // 外面的壓力低過那個溫度下水的飽和蒸氣壓：封蓋一旦沒擋住，水就會沸騰蒸發，氣泡那一段算出來沒有意義
  const boiling = ambient.some((p, i) => p <= esAt[i]);

  const scenario = Object.values(PRESSURE_SCENARIOS).find(s => ambient.every(p => p === s.pressurePa)) ?? null;
  const scenarioSources = scenario ? scenario.sources.map(s => s.text) : [];
  const deltaSources = [...scenarioSources, WATER_VAPOUR.source, PHARMACOPOEIA.source];

  const lo = Math.min(...deltaKPa), hi = Math.max(...deltaKPa);
  const spread = Math.abs(hi - lo) < 5e-4
    ? bi(`整趟都是 ${sig(hi, 3)} 千帕`, `${sig(hi, 3)} kPa throughout`)
    : bi(`${sig(lo, 3)} 到 ${sig(hi, 3)} 千帕之間走，最後是 ${sig(deltaKPa.at(-1), 3)} 千帕`, `between ${sig(lo, 3)} and ${sig(hi, 3)} kPa, ending at ${sig(deltaKPa.at(-1), 3)} kPa`);
  const whyDelta = withCaveat(
    `封口時瓶內 ${sig(sealed.fillPressurePa, 6)} 帕、${sig(sealed.fillTempC, 3)} °C${sealed.assumed ? '（假設值）' : ''}，`
    + `頂空的乾空氣照理想氣體等容升壓、水蒸氣那一份照飽和蒸氣壓另外加，外面 ${ambient.every(p => p === ambient[0]) ? `${sig(ambient[0], 6)} 帕` : `${sig(Math.min(...ambient), 6)} 到 ${sig(Math.max(...ambient), 6)} 帕`}，`
    + `壓差${spread.zh}。正的代表瓶內比外面高，封蓋被往外頂。`
    + (boiling ? '外面的壓力低過這個溫度下水的飽和蒸氣壓，封蓋只要沒擋住，裡面的水就會沸騰蒸發。' : ''),
    `Sealed at ${sig(sealed.fillPressurePa, 6)} Pa and ${sig(sealed.fillTempC, 3)} C${sealed.assumed ? ' (assumed)' : ''}. `
    + `The dry air in the headspace is taken through a constant-volume ideal-gas step and the water vapour is added separately at its saturation pressure. Outside is ${ambient.every(p => p === ambient[0]) ? `${sig(ambient[0], 6)} Pa` : `${sig(Math.min(...ambient), 6)} to ${sig(Math.max(...ambient), 6)} Pa`}, `
    + `giving ${spread.en}. A positive figure means the inside is at the higher pressure and the closure is pushed outwards.`
    + (boiling ? ' The outside pressure is below the saturation vapour pressure of water at this temperature, so the moment the closure stops holding, the water inside will boil off.' : ''));

  const endpoints = {
    closureDeltaKPa: {
      t, y: deltaKPa, grade: '理', sources: deltaSources,
      limit: c.holdKPa, limitSource: c.holdKPa === null ? null : `使用者填的封蓋耐壓 ${sig(c.holdKPa, 4)} 千帕（container.holdKPa）／Closure hold pressure of ${sig(c.holdKPa, 4)} kPa entered by the user (container.holdKPa)`,
      why: whyDelta,
    },
  };

  // ── 針筒推桿 ──
  let bubbleMl = null;
  if (!hasPlunger) {
    endpoints.plungerMm = notApplicable(withCaveat(
      `${c.type === 'vial' ? '管瓶' : '這種容器'}沒有會動的推桿，壓差由封蓋本身承受，所以這一格不適用。`,
      `${c.type === 'vial' ? 'A vial' : 'This container'} has no moving plunger: the closure itself takes the whole pressure difference, so this figure does not apply.`));
  } else if (boiling) {
    endpoints.plungerMm = notApplicable(withCaveat(
      '這一趟容器外面的壓力低過水的飽和蒸氣壓（放在艙外就是這樣）。那個壓力下水會沸騰蒸發，氣泡脹到多大由蒸發決定、不是由理想氣體決定，所以推桿位移這一格不算數字。',
      'On this run the pressure outside the container falls below the saturation vapour pressure of water, which is what happens outside the station. At that pressure the water boils off, so how far the bubble expands is set by evaporation rather than by the ideal gas law and no figure is given for the plunger displacement here.'));
  } else {
    const gaps = [c.headspaceMl === null ? 'headspaceMl' : null, c.innerDiameterMm === null ? 'innerDiameterMm' : null].filter(Boolean);
    if (gaps.length) {
      missing.push(...gaps);
      endpoints.plungerMm = blank(withCaveat(
        `推桿位移算不出來：${gaps.map(g => (g === 'headspaceMl' ? '針筒裡氣泡的體積（headspaceMl）' : '針筒內徑（innerDiameterMm）')).join('與')}沒有給。`,
        `The plunger displacement cannot be computed: ${gaps.map(g => (g === 'headspaceMl' ? 'the volume of the bubble in the barrel (headspaceMl)' : 'the inner diameter of the barrel (innerDiameterMm)')).join(' and ')} was not given.`));
    } else {
      const areaMm2 = plungerAreaMm2(c.innerDiameterMm);
      const areaM2 = areaMm2 / 1e6;
      // 沒有摩擦的上限：氣泡照波以耳定律脹到外面的壓力，推桿就讓出那麼多體積
      bubbleMl = inside.map((p, i) => c.headspaceMl * p / ambient[i]);
      // 壓差乘截面積小於起動摩擦力就不動。逐點判斷，不做「動過就一直動」那種跟歷程有關的摩擦模型
      const moved = deltaKPa.map(d => (c.breakLooseN === null ? true : Math.abs(d) * 1000 * areaM2 >= c.breakLooseN));
      const y = bubbleMl.map((v, i) => (moved[i] ? (v - c.headspaceMl) * 1000 / areaMm2 : 0));
      const stuck = moved.some(m => !m);
      endpoints.plungerMm = {
        t, y, grade: '理', limit: null, limitSource: null, sources: [...scenarioSources, WATER_VAPOUR.source, PHARMACOPOEIA.source],
        why: withCaveat(
          `針筒裡 ${sig(c.headspaceMl, 3)} 毫升的氣泡，照波以耳定律脹到 ${sig(bubbleMl.at(-1), 4)} 毫升；`
          + `內徑 ${sig(c.innerDiameterMm, 4)} 毫米（截面積 ${sig(areaMm2, 4)} 平方毫米）除下去，推桿最多被推出 ${sig(y.at(-1), 3)} 毫米。`
          + '這是**完全沒有摩擦**的上限：真的針筒有起動與滑動摩擦力，實際會少於這個數字。'
          + (c.breakLooseN === null ? '沒有填起動摩擦力（breakLooseN），所以整趟都當成推得動。'
            : `起動摩擦力 ${sig(c.breakLooseN, 3)} 牛頓，壓差乘截面積${stuck ? '有幾格推不動，那幾格是 0' : '整趟都推得過它'}。`)
          + '負的代表外面比較高、推桿反而被吸進去。'
          + '氣泡那一步用的是總壓比，沒有把水蒸氣那一份拆開算；拆開算會再多一點點（20 °C、101325 帕封口、外面 70326.5 帕這一組差約 1%）。',
          `A bubble of ${sig(c.headspaceMl, 3)} mL in the barrel expands to ${sig(bubbleMl.at(-1), 4)} mL under Boyle's law. Dividing by the barrel cross-section for an inner diameter of ${sig(c.innerDiameterMm, 4)} mm (${sig(areaMm2, 4)} mm2) puts the plunger at most ${sig(y.at(-1), 3)} mm further out. `
          + 'This is the upper bound for a completely frictionless plunger: a real syringe has break-loose and glide forces, so the real displacement is smaller. '
          + (c.breakLooseN === null ? 'No break-loose force (breakLooseN) was entered, so the plunger is treated as free to move throughout. '
            : `With a break-loose force of ${sig(c.breakLooseN, 3)} N, the pressure difference times the cross-section ${stuck ? 'fails to shift it at some points, which are reported as zero' : 'exceeds it throughout'}. `)
          + 'A negative figure means the outside is at the higher pressure and the plunger is drawn inwards instead. '
          + "The expansion step uses the ratio of total pressures and does not separate out the water vapour; separating it gives slightly more (about 1% more for sealing at 20 C and 101325 Pa with 70326.5 Pa outside)."),
      };
    }
  }

  return out(endpoints, { assumptions, missing }, {
    insidePa: inside, ambientPa: ambient, bubbleMl, sealed,
    areaMm2: plungerAreaMm2(c.innerDiameterMm), scenario: scenario?.id ?? null, boiling,
  });
}

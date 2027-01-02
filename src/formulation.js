// 製劑條件：使用者在配方表上多填的 pH、緩衝、離子強度、界面活性劑、螯合劑、抗氧化劑、頂空氧、容器材質與封蓋。
// 純計算：不 import 畫面、不連網、不讀檔；pack（容器資料）與 prior（類別先驗）由呼叫端傳進來。
// 沒填的地方一律 null，不用 0 頂替——0 代表「量到的就是 0」，跟「沒填」是兩件事。
//
// 這個模組刻意不做的四件事（每一件都是因為沒有通用數字，不是因為懶）：
//   1. 不內建任何通用的 pH 修正係數。水解速率對 pH 的依賴逐藥不同，同一類裡就能差好幾個數量級
//      （data/prior.json 的成員裡，同一篇原文在 pH 2.0／4.8／7.4 給的活化能彼此就不一樣）。
//      所以 phFactor 只認使用者自己量的 pH–速率曲線；沒量就回 null 加 gapKind，不猜。
//   2. 不算離子強度、螯合劑、抗氧化劑對速率的修正：一樣沒有通用數字。這幾格只用來出旗標。
//   3. 不算氧化動力學（那是 src/oxygen.js 的事）。這裡只把頂空那幾格整理成它約好的 ctx.o2 形狀。
//   4. 不驗證也不改既有的安定性數據路徑：formulation 沒填時，buildMix 組出來的 product 逐字不變。
//
// 欄位名是跟別的模組約好的，改名會拆掉接線：
//   · o2Context() 回傳的 headspaceMl／o2Fraction／pressurePa／fillMl／ingressMolPerDay（＋選填 innerDiameterMm）
//     跟 src/oxygen.js 的 ctx.o2 同名（見 docs/模型-氧化.md）。
//   · mix.formulation.container = { materialId, closure }：materialId 是 data/pack.json 的容器代號；
//     closure 刻意留成自由字串，容器封蓋那一組詞由用得到它的模組自己定，這裡只檢查型別。
import { packEffect } from './pack.js';

const GASES = ['air', 'nitrogen', 'argon'];
const LEVELS = ['info', 'warn'];
const PH_NEAR = 1;            // 旗標的門檻：使用者的 pH 跟最接近的類別成員差超過這麼多個單位就提醒
const MAX_TEXT = 120;         // 名稱那幾格（緩衝、界面活性劑…）最多幾個字：再長就不是名稱了
const MAX_PROFILE = 60;       // pH–速率曲線最多幾個點
const PCT_PER_FRACTION = 100;

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isText = x => typeof x === 'string' && x.trim() !== '';
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = msg => { throw new Error(`formulation：${msg}`); };
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sig = (x, n = 3) => (x === 0 ? '0' : String(Number(x.toPrecision(n))));
const text = x => (isText(x) ? x.trim() : null);
const numOrNull = x => (isNum(x) ? x : null);
const norm = s => String(s ?? '').replace(/\u3000/g, ' ').trim().toLowerCase();

// ── 出處 ──
// 每一筆都自己對過帳（esummary 的標題、期刊、年、卷、頁跟這裡寫的一致）。
// 旗標只講方向與機轉，不給這裡沒有的數字；引用到的數字逐字照原文寫，並註明在原文哪裡讀到的。
export const FORMULATION_SOURCES = freeze({
  airO2: {
    text: 'Somerville GA, Proctor RA. BMC Microbiol 2013;13:9，doi 10.1186/1471-2180-13-9（PMID 23324109）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC3551634/',
    where: bi('全文 Background：「most biological experiments rely on an oxygen concentration of 20.946%; specifically, the concentration of oxygen in dry air at sea level」',
      'Full text, Background: "most biological experiments rely on an oxygen concentration of 20.946%; specifically, the concentration of oxygen in dry air at sea level"'),
    readLevel: 'fulltext',
  },
  polysorbate: {
    text: 'Aryal B 等. Pharm Res 2024;41:1217-1232，doi 10.1007/s11095-024-03700-7（PMID 38740663，PMC11196320）',
    url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC11196320/',
    where: bi('摘要 Purpose：「Polysorbates can undergo oxidative or enzyme-mediated hydrolytic degradation to produce free fatty acids (FFAs) and subvisible particles in formulations」；Results 另寫釋出量與微粒的多寡跟聚山梨醇酯的等級、酵素種類、溫度與 pH 有關',
      'Abstract, Purpose: "Polysorbates can undergo oxidative or enzyme-mediated hydrolytic degradation to produce free fatty acids (FFAs) and subvisible particles in formulations"; the Results add that the amount released and the particle counts depend on the grade of polysorbate, the enzyme, the temperature and the pH'),
    readLevel: 'abstract',
  },
  phosphateFreeze: {
    text: 'Pikal-Cleland KA 等. J Pharm Sci 2002;91:1969-79，doi 10.1002/jps.10184（PMID 12210044）',
    url: 'https://pubmed.ncbi.nlm.nih.gov/12210044/',
    where: bi('摘要：「During freezing of sodium phosphate solutions, crystallization of the disodium salt can produce a pH decrease as great as 3 pH units which can dramatically affect protein stability」',
      'Abstract: "During freezing of sodium phosphate solutions, crystallization of the disodium salt can produce a pH decrease as great as 3 pH units which can dramatically affect protein stability"'),
    readLevel: 'abstract',
  },
  siliconeOil: {
    text: 'Wong B 等. Mol Pharm 2023;20:4268-4276，doi 10.1021/acs.molpharmaceut.3c00391（PMID 37382286）',
    url: 'https://pubmed.ncbi.nlm.nih.gov/37382286/',
    where: bi('摘要：預充填針筒管身裡形成的微粒「most particles can be classified as protein-silicone oil aggregates」',
      'Abstract: of the particles formed in the prefilled syringe barrel, "most particles can be classified as protein-silicone oil aggregates"'),
    readLevel: 'abstract',
  },
});

/**
 * 乾燥空氣裡氧的百分比。只在「填了 gas: 'air'、沒填 o2Pct」時替使用者補上，而且一定標 assumed: true。
 * 原文寫 20.946%，這裡照本專案的規格取 20.95%；src/oxygen.js 的 OXY_CONSTANTS.airO2Fraction 留 0.20946 不動
 * （那是「空氣飽和」那個參考狀態的定義值）。兩者差 0.02%，對任何一條結果都看不出來。
 */
export const AIR_O2_PCT = freeze({
  value: 20.95, unit: '%',
  note: bi('乾燥空氣（海平面）裡氧的莫耳百分比，原文 20.946% 進位到 20.95%。只有「頂空填空氣、沒填氧比例」時才用，並且標成假設值。',
    'Mole percent of oxygen in dry air at sea level, the source\u2019s 20.946% rounded to 20.95%. It is only filled in when the headspace is entered as air with no oxygen fraction, and is always marked as an assumption.'),
  source: FORMULATION_SOURCES.airO2,
});

// ── 欄位清單 ──
// C3 只管這幾格。粉劑與凍乾那幾格（C4）、容器封蓋完整性要的那幾格，各自另外加：
// normalise() 只挑這幾個鍵出來，不認得的鍵原樣略過、不報錯，所以別的模組往 mix.formulation 上加東西不會被這裡擋住。
export const FORMULATION_FIELDS = freeze(['pH', 'buffer', 'ionicStrengthM', 'surfactant', 'chelator', 'antioxidant', 'headspace', 'fillMl', 'container', 'phProfile']);

const NAMED_MM = ['buffer', 'chelator', 'antioxidant'];   // { name, mM }
const WORDS = {
  polysorbate: ['polysorbate', 'tween', '聚山梨醇酯', '吐溫', 'ps20', 'ps80', 'ps 20', 'ps 80'],
  phosphate: ['phosphate', 'sodium phosphate', 'potassium phosphate', '磷酸', '磷酸鹽', '磷酸鈉', '磷酸鉀', 'pbs'],
  syringe: ['syringe', 'pfs', '針筒', '注射器', '預充填'],
  plunger: ['plunger', 'plunger-stopper', '推桿', '活塞'],
};
const hasWord = (value, list) => { const v = norm(value); return v !== '' && list.some(w => v.includes(w)); };

// ── 檢查 ──

/** 容器的滿口容量（毫升）。pack.json 沒有「容量」這一格，所以由幾何推：內徑與內高算成直圓柱。 */
export function containerCapacityMl(materialId, pack) {
  const g = geometryOf(materialId, pack);
  if (g === null || g.innerDiameterMm === null || g.innerHeightMm === null) return null;
  const rCm = g.innerDiameterMm / 20, hCm = g.innerHeightMm / 10;
  return {
    value: Math.PI * rCm * rCm * hCm, unit: 'mL', basis: 'derived',
    note: bi(`由 data/pack.json 的外徑 ${sig(g.outerDiameterMm)} 毫米、總高 ${sig(g.heightMm)} 毫米與管壁 ${sig(g.wallThicknessUm)} 微米推的：扣掉兩邊管壁當成直圓柱。瓶頸比瓶身細，所以這是高估，拿來擋「填進去的量明顯裝不下」夠用，不是標示容量。`,
      `Derived from the outer diameter of ${sig(g.outerDiameterMm)} mm, the overall height of ${sig(g.heightMm)} mm and the wall of ${sig(g.wallThicknessUm)} um in data/pack.json: the walls are subtracted and the rest taken as a plain cylinder. The neck is narrower than the body, so this overstates the capacity; it is good enough to catch a fill that plainly does not fit, and is not a labelled capacity.`),
  };
}

/** 容器的幾何：外徑、總高、管壁 → 內徑與內高。pack 或那一格查不到就回 null */
function geometryOf(materialId, pack) {
  if (!isText(materialId) || !isObj(pack) || !Array.isArray(pack.containers)) return null;
  const c = pack.containers.find(x => x.id === materialId);
  const g = c?.geometry;
  if (!isObj(g)) return null;
  const v = k => numOrNull(g[k]?.value);
  const outerDiameterMm = v('outerDiameterMm'), heightMm = v('heightMm'), wallThicknessUm = v('wallThicknessUm');
  const wallMm = wallThicknessUm === null ? null : wallThicknessUm / 1000;
  const inner = (x, ends) => (x === null || wallMm === null || x - ends * wallMm <= 0 ? null : x - ends * wallMm);
  return {
    outerDiameterMm, heightMm, wallThicknessUm,
    innerDiameterMm: inner(outerDiameterMm, 2),
    innerHeightMm: inner(heightMm, 2),
    fillMl: v('fillMl'), surfaceAreaCm2: v('surfaceAreaCm2'),
  };
}

const known = pack => (isObj(pack) && Array.isArray(pack.containers) ? pack.containers.map(c => c.id) : null);

/**
 * 製劑條件填得對不對。只擋範圍與型別；「填了但這一類用不上」不是錯，那是旗標的事。
 * pack 有給才檢查容器代號與「裝不裝得下」——查不到容量就不檢查，不替它編一個。
 */
export function formulationErrors(f, { pack = null } = {}) {
  const out = [], add = (zh, en) => { out.push(bi(zh, en)); };
  if (f === null || f === undefined) return freeze(out);
  if (!isObj(f)) { add('製劑條件要是一個物件', 'The formulation conditions must be an object'); return freeze(out); }

  const numField = (value, path, zhWhat, enWhat, { min = 0, max = Infinity, allowZero = true } = {}) => {
    if (value === null || value === undefined) return;
    if (!isNum(value)) return add(`${zhWhat}（${path}）要是數字或留空，收到 ${JSON.stringify(value)}`, `${enWhat} (${path}) must be a number or left empty, received ${JSON.stringify(value)}`);
    if (value < min || value > max) add(`${zhWhat}（${path}）要在 ${min} 到 ${max === Infinity ? '無上限' : max} 之間，收到 ${value}`, `${enWhat} (${path}) must be between ${min} and ${max === Infinity ? 'no upper bound' : max}, received ${value}`);
    else if (!allowZero && value === 0) add(`${zhWhat}（${path}）不可以是 0`, `${enWhat} (${path}) must not be zero`);
  };
  const nameField = (value, path, zhWhat, enWhat) => {
    if (value === null || value === undefined || value === '') return;
    if (typeof value !== 'string') add(`${zhWhat}（${path}）要是文字或留空，收到 ${JSON.stringify(value)}`, `${enWhat} (${path}) must be text or left empty, received ${JSON.stringify(value)}`);
    else if (value.trim().length > MAX_TEXT) add(`${zhWhat}（${path}）最多 ${MAX_TEXT} 個字，收到 ${value.trim().length} 個`, `${enWhat} (${path}) takes at most ${MAX_TEXT} characters, received ${value.trim().length}`);
  };
  const objField = (value, path, zhWhat, enWhat) => {
    if (value === null || value === undefined) return false;
    if (!isObj(value)) { add(`${zhWhat}（${path}）要是一個物件或留空`, `${enWhat} (${path}) must be an object or left empty`); return false; }
    return true;
  };

  numField(f.pH, 'pH', '酸鹼值', 'The pH', { min: 0, max: 14 });
  numField(f.ionicStrengthM, 'ionicStrengthM', '離子強度', 'The ionic strength');
  numField(f.fillMl, 'fillMl', '裝多少藥水', 'The fill volume', { allowZero: false });

  for (const k of NAMED_MM) {
    const zh = { buffer: '緩衝劑', chelator: '螯合劑', antioxidant: '抗氧化劑' }[k];
    const en = { buffer: 'The buffer', chelator: 'The chelator', antioxidant: 'The antioxidant' }[k];
    if (!objField(f[k], k, zh, en)) continue;
    nameField(f[k].name, `${k}.name`, `${zh}的名稱`, `${en}'s name`);
    numField(f[k].mM, `${k}.mM`, `${zh}的毫莫耳濃度`, `${en}'s concentration in mM`);
  }
  if (objField(f.surfactant, 'surfactant', '界面活性劑', 'The surfactant')) {
    nameField(f.surfactant.name, 'surfactant.name', '界面活性劑的名稱', "The surfactant's name");
    numField(f.surfactant.pctWv, 'surfactant.pctWv', '界面活性劑的重量體積百分比', "The surfactant's % w/v", { max: 100 });
  }

  if (objField(f.headspace, 'headspace', '頂空', 'The headspace')) {
    numField(f.headspace.ml, 'headspace.ml', '頂空體積', 'The headspace volume', { allowZero: false });
    numField(f.headspace.o2Pct, 'headspace.o2Pct', '頂空含氧百分比', 'The headspace oxygen percentage', { max: 100 });
    const gas = f.headspace.gas;
    if (gas !== null && gas !== undefined && gas !== '' && !GASES.includes(gas)) {
      add(`頂空的氣體只能是 ${GASES.join('、')}，收到 ${JSON.stringify(gas)}`, `The headspace gas must be one of ${GASES.join(', ')}, received ${JSON.stringify(gas)}`);
    }
  }

  if (objField(f.container, 'container', '容器', 'The container')) {
    nameField(f.container.closure, 'container.closure', '封蓋', 'The closure');
    const id = f.container.materialId;
    if (id !== null && id !== undefined && id !== '') {
      if (typeof id !== 'string') add(`容器代號（container.materialId）要是文字，收到 ${JSON.stringify(id)}`, `The container id (container.materialId) must be text, received ${JSON.stringify(id)}`);
      else {
        const ids = known(pack);
        if (ids !== null && !ids.includes(id)) add(`不認得的容器代號：${id}。data/pack.json 裡有的是 ${ids.join('、')}`, `Unknown container id: ${id}. data/pack.json holds ${ids.join(', ')}`);
      }
    }
  }

  if (f.phProfile !== null && f.phProfile !== undefined) {
    if (!Array.isArray(f.phProfile)) add('pH–速率曲線（phProfile）要是一個陣列或留空', 'The pH-rate curve (phProfile) must be an array or left empty');
    else if (f.phProfile.length > MAX_PROFILE) add(`pH–速率曲線最多 ${MAX_PROFILE} 個點，收到 ${f.phProfile.length} 個`, `The pH-rate curve takes at most ${MAX_PROFILE} points, received ${f.phProfile.length}`);
    else {
      const seen = new Set();
      f.phProfile.forEach((q, i) => {
        const zh = `pH–速率曲線第 ${i + 1} 個點`, en = `point ${i + 1} of the pH-rate curve`;
        if (!isObj(q)) return add(`${zh}要是一個物件`, `${en} must be an object`);
        if (!isNum(q.pH) || q.pH < 0 || q.pH > 14) add(`${zh}的 pH 要在 0 到 14 之間，收到 ${JSON.stringify(q.pH)}`, `The pH of ${en} must be between 0 and 14, received ${JSON.stringify(q.pH)}`);
        else if (seen.has(q.pH)) add(`${zh}的 pH ${q.pH} 跟前面某一個點一樣，同一個 pH 不可以有兩個速率`, `The pH ${q.pH} of ${en} repeats an earlier point; one pH cannot carry two rates`);
        else seen.add(q.pH);
        if (!isNum(q.kRelative) || q.kRelative <= 0) add(`${zh}的相對速率要大於 0（要取對數），收到 ${JSON.stringify(q.kRelative)}`, `The relative rate of ${en} must be above zero (its logarithm is taken), received ${JSON.stringify(q.kRelative)}`);
      });
    }
  }

  // 裝不裝得下：容量查得到才檢查。用的是高估的容量，所以擋下來的一定是真的裝不下
  if (out.length === 0 && isObj(f.container) && isNum(f.headspace?.ml) && isNum(f.fillMl)) {
    const cap = containerCapacityMl(f.container.materialId, pack);
    if (cap !== null && f.headspace.ml + f.fillMl > cap.value) {
      add(`裝 ${f.fillMl} 毫升藥水加上 ${f.headspace.ml} 毫升頂空，比這個容器裝得下的 ${sig(cap.value)} 毫升還多`,
        `A fill of ${f.fillMl} mL plus a headspace of ${f.headspace.ml} mL is more than the ${sig(cap.value)} mL this container holds`);
    }
  }
  return freeze(out);
}

// ── 整理 ──

const pick = (o, keys) => { const out = {}; let any = false; for (const k of keys) { const v = o[k]; out[k] = v; if (v !== null) any = true; } return any ? out : null; };

/**
 * 整理成固定形狀：每一格不是數字／文字就是 null，沒填的整塊是 null。不補預設值。
 * 唯一的例外：頂空填了空氣而沒填含氧百分比，補 20.95%，並且標 assumed: true、附出處。
 * 不認得的鍵原樣略過（別的模組可以往 mix.formulation 上加自己的區塊，這裡不會擋也不會吞）。
 */
export function normalise(f) {
  if (f === null || f === undefined) return null;
  if (!isObj(f)) fail(`normalise：製劑條件要是物件或 null，收到 ${JSON.stringify(f)}`);

  const namedMM = k => (isObj(f[k]) ? pick({ name: text(f[k].name), mM: numOrNull(f[k].mM) }, ['name', 'mM']) : null);
  const surfactant = isObj(f.surfactant) ? pick({ name: text(f.surfactant.name), pctWv: numOrNull(f.surfactant.pctWv) }, ['name', 'pctWv']) : null;

  let headspace = null;
  if (isObj(f.headspace)) {
    const gas = GASES.includes(f.headspace.gas) ? f.headspace.gas : null;
    const given = numOrNull(f.headspace.o2Pct);
    // assumed 要撐得過第二次整理：整理過的物件再餵進來，那個 20.95 仍然是假設的，不可以變成「使用者填的」
    const again = f.headspace.assumed === true && gas === 'air' && given === AIR_O2_PCT.value;
    const assumed = gas === 'air' && (given === null || again);
    const core = pick({ ml: numOrNull(f.headspace.ml), o2Pct: assumed ? AIR_O2_PCT.value : given, gas }, ['ml', 'o2Pct', 'gas']);
    headspace = core === null ? null : { ...core, assumed, source: assumed ? AIR_O2_PCT.source.text : null };
  }

  const container = isObj(f.container)
    ? pick({ materialId: text(f.container.materialId), closure: text(f.container.closure) }, ['materialId', 'closure'])
    : null;

  const profile = Array.isArray(f.phProfile)
    ? f.phProfile.filter(q => isObj(q) && isNum(q.pH) && isNum(q.kRelative) && q.kRelative > 0)
      .map(q => ({ pH: q.pH, kRelative: q.kRelative })).sort((a, b) => a.pH - b.pH)
    : [];

  const out = {
    pH: numOrNull(f.pH),
    buffer: namedMM('buffer'),
    ionicStrengthM: numOrNull(f.ionicStrengthM),
    surfactant,
    chelator: namedMM('chelator'),
    antioxidant: namedMM('antioxidant'),
    headspace,
    fillMl: numOrNull(f.fillMl),
    container,
    phProfile: profile.length ? profile : null,
  };
  return FORMULATION_FIELDS.every(k => out[k] === null) ? null : freeze(out);
}

// ── 頂空的氧：整理成 src/oxygen.js 的 ctx.o2 ──

/**
 * 回 src/oxygen.js 要的 { headspaceMl, o2Fraction, pressurePa, fillMl, ingressMolPerDay, drugMolPerL }，
 * 外加它選填的 innerDiameterMm，與一組 assumed／sources／missing 給報告用（多的鍵 oxygen.js 不看）。
 * 頂空整塊沒填就回 null——不是回 0，0 代表「這一瓶沒有氧」，是另一件事。
 *
 * ingressMolPerDay 由 src/pack.js 的 packEffect 換算，要湊齊：容器代號、pack、product（取氣體常數換莫耳體積）、
 * 天數，以及容器外面的氧分壓（ambient.pressurePa 與 ambient.o2Fraction）。少一樣就回 null 並在 missing 說少了哪一樣。
 * data/pack.json 現在只有聚丙烯瓶、聚氯乙烯泡殼與鋁箔袋有透氧量，只有第一型玻璃管瓶有幾何，兩樣湊不到同一個容器上，
 * 所以目前每一種容器算出來都是 null。呼叫端知道自己那一支的表面積時，用 geometry 傳進來（原樣交給 packEffect）就算得出來。
 */
export function o2Context(f, { pressurePa = null, drugMolPerL = null, days = null, tempC = null, pack = null, product = null, ambient = null, geometry = null } = {}) {
  const form = normalise(f);
  if (form === null || form.headspace === null) return null;
  const missing = [], note = (zh, en) => { missing.push(bi(zh, en)); };
  const sources = [];
  const h = form.headspace;

  if (h.ml === null) note('頂空的體積（headspace.ml）沒填', 'The headspace volume (headspace.ml) was not entered');
  if (h.o2Pct === null) {
    note(h.gas === null ? '頂空的含氧百分比（headspace.o2Pct）沒填，氣體種類也沒填' : `頂空填的是${h.gas === 'nitrogen' ? '氮氣' : '氬氣'}，但殘留的含氧百分比（headspace.o2Pct）沒填：排氧不會排得乾淨，殘氧多少沒查到通用數字，所以這裡留空`,
      h.gas === null ? 'The headspace oxygen percentage (headspace.o2Pct) was not entered, nor was the gas' : `The headspace was entered as ${h.gas}, but the residual oxygen percentage (headspace.o2Pct) was not: purging is never complete and no general figure for the residual was found, so it is left empty`);
  } else if (h.assumed) sources.push(h.source);
  if (form.fillMl === null) note('裝多少藥水（fillMl）沒填', 'The fill volume (fillMl) was not entered');
  if (pressurePa === null) note('瓶內壓力（pressurePa）沒給', 'The pressure inside the container (pressurePa) was not given');
  if (drugMolPerL === null) note('藥的莫耳濃度（drugMolPerL）沒給', 'The molar concentration of the drug (drugMolPerL) was not given');

  const geo = geometryOf(form.container?.materialId ?? null, pack);
  const ingress = ingressMolPerDay(form, { days, pack, product, ambient, tempC, geometry });
  ingress.missing.forEach(m => missing.push(m));
  ingress.sources.forEach(s => sources.push(s));

  return freeze({
    headspaceMl: h.ml,
    o2Fraction: h.o2Pct === null ? null : h.o2Pct / PCT_PER_FRACTION,
    pressurePa: numOrNull(pressurePa),
    fillMl: form.fillMl,
    ingressMolPerDay: ingress.value,
    drugMolPerL: numOrNull(drugMolPerL),
    innerDiameterMm: geo?.innerDiameterMm ?? null,
    assumed: { o2Fraction: h.assumed },
    sources: [...new Set(sources)],
    missing,
  });
}

/** 容器每天透進幾莫耳氧。湊不齊就 value: null，並說少了哪一樣 */
function ingressMolPerDay(form, { days, pack, product, ambient, tempC, geometry }) {
  const missing = [], sources = [], note = (zh, en) => { missing.push(bi(zh, en)); };
  const id = form.container?.materialId ?? null;
  const ids = known(pack);
  const lacks = [
    [id === null, '容器材質（container.materialId）', 'the container material (container.materialId)'],
    [ids === null, '容器資料（pack）', 'the container data (pack)'],
    [!isObj(product), '產品（product，用它的氣體常數換莫耳體積）', 'the product (its gas constant converts the molar volume)'],
    [!isNum(days) || days <= 0, '放多少天（days）', 'the number of days (days)'],
    [!isNum(ambient?.pressurePa), '容器外面的壓力（ambient.pressurePa）', 'the pressure outside the container (ambient.pressurePa)'],
    [!isNum(ambient?.o2Fraction), '容器外面的氧比例（ambient.o2Fraction）', 'the oxygen fraction outside the container (ambient.o2Fraction)'],
  ].filter(x => x[0]);
  if (lacks.length) {
    note(`少了${lacks.map(x => x[1]).join('、')}，容器每天透進多少氧算不出來。`, `Without ${lacks.map(x => x[2]).join(', ')}, the oxygen ingress per day cannot be computed.`);
    return { value: null, missing, sources };
  }
  if (!ids.includes(id)) {
    note(`不認得的容器代號「${id}」，容器每天透進多少氧算不出來。`, `The container id "${id}" is not known, so the oxygen ingress per day cannot be computed.`);
    return { value: null, missing, sources };
  }
  const eff = packEffect(id, {
    days, product, pack,
    env: { pressurePa: ambient.pressurePa, o2Fraction: ambient.o2Fraction, tempC: numOrNull(ambient.tempC ?? tempC), humidityPct: numOrNull(ambient.humidityPct) },
    geometry: { ...(isObj(geometry) ? geometry : {}), ...(form.fillMl === null ? {} : { fillMl: form.fillMl }) },
  });
  if (eff.o2IngressMol === null) {
    note(`${eff.container.name.zh}的透氧量算不出來，所以容器每天透進多少氧留空。`, `The oxygen transmission of the ${eff.container.name.en} could not be computed, so the oxygen ingress per day is left empty.`);
    return { value: null, missing, sources };
  }
  eff.sources.forEach(s => sources.push(s));
  return { value: eff.o2IngressMol / days, missing, sources };
}

// ── pH ──

/**
 * 使用者自己量的 pH–速率曲線，在對數尺度上內插出相對速率。
 * refPH 有給就除以那個 pH 的速率（也就是「相對於參考 pH 快幾倍」）；沒給就直接回曲線上的值。
 * 沒有曲線、pH 沒填、或 pH 落在曲線的兩端之外（不外插）就回 factor: null 加 gapKind。
 * 本模組不內建任何通用的 pH 修正係數：沒有一條曲線套得了所有藥。
 */
export function phFactor(f, { refPH = null } = {}) {
  const form = normalise(f);
  const profile = form?.phProfile ?? null;
  const pH = form?.pH ?? null;
  const blank = (zh, en) => freeze({ factor: null, source: null, gapKind: 'notFound', pH, refPH: numOrNull(refPH), profileRange: profile === null ? null : [profile[0].pH, profile.at(-1).pH], why: bi(zh, en) });

  if (profile === null) {
    return blank('沒有自己量的 pH–速率曲線（phProfile），所以 pH 對速率的影響沒算。通用的 pH 修正係數沒查到——水解速率對 pH 的依賴逐藥不同，同一類裡就能差好幾個數量級，所以這裡不替它套一條。',
      'No measured pH-rate curve (phProfile) was entered, so the effect of pH on the rate is not computed. No general pH correction was found: the dependence of the hydrolysis rate on pH differs from drug to drug, by orders of magnitude even within one class, so none is applied here.');
  }
  if (pH === null) return blank('填了 pH–速率曲線，但沒填這個配方的 pH，沒有東西可以內插。', 'A pH-rate curve was entered but not the pH of this formulation, so there is nothing to interpolate at.');

  const at = target => {
    const lo = [...profile].reverse().find(q => q.pH <= target), hi = profile.find(q => q.pH >= target);
    if (!lo || !hi) return null;                                   // 曲線的兩端之外不外插
    if (lo.pH === hi.pH) return lo.kRelative;
    const w = (target - lo.pH) / (hi.pH - lo.pH);
    return 10 ** (Math.log10(lo.kRelative) * (1 - w) + Math.log10(hi.kRelative) * w);
  };
  const [lowPH, highPH] = [profile[0].pH, profile.at(-1).pH];
  const here = at(pH);
  if (here === null) {
    return blank(`配方的 pH ${pH} 落在你量的曲線（pH ${lowPH} 到 ${highPH}）之外，這裡不往外推：pH–速率曲線在端點外常常轉彎，外推出來的倍數沒有根據。`,
      `The formulation's pH of ${pH} falls outside the curve you measured (pH ${lowPH} to ${highPH}) and is not extrapolated: pH-rate curves often turn beyond their ends, so a factor extrapolated from one has nothing behind it.`);
  }
  let denom = 1, against = null;
  if (isNum(refPH)) {
    const there = at(refPH);
    if (there === null) {
      return blank(`參考 pH ${refPH} 落在你量的曲線（pH ${lowPH} 到 ${highPH}）之外，算不出「相對於參考 pH 快幾倍」。`,
        `The reference pH of ${refPH} falls outside the curve you measured (pH ${lowPH} to ${highPH}), so the factor relative to it cannot be computed.`);
    }
    denom = there; against = refPH;
  }
  const factor = here / denom;
  return freeze({
    factor, source: 'user', pH, refPH: numOrNull(refPH), profileRange: [lowPH, highPH],
    why: bi(`照你自己量的 pH–速率曲線（${profile.length} 個點，pH ${lowPH} 到 ${highPH}），在對數尺度上內插到 pH ${pH}：`
      + (against === null ? `相對速率 ${sig(factor)}。` : `相對於 pH ${against} 是 ${sig(factor)} 倍。`)
      + '對數尺度是因為速率常數跨了好幾個數量級，直接線性內插會被大的那一端吃掉。',
      `Interpolated on a logarithmic scale to pH ${pH} from the pH-rate curve you measured (${profile.length} points, pH ${lowPH} to ${highPH}): `
      + (against === null ? `a relative rate of ${sig(factor)}. ` : `a factor of ${sig(factor)} relative to pH ${against}. `)
      + 'The scale is logarithmic because rate constants span orders of magnitude and a linear interpolation would be swallowed by the larger end.'),
  });
}

/** 類別成員的量測條件裡寫到的 pH。conditions 是文字，只抓得到「pH 7.4」「pH 7–8」這種寫法 */
export function measuredPH(prior) {
  if (!isObj(prior) || !Array.isArray(prior.members)) return [];
  const cite = key => prior.sources?.find(s => s.key === key)?.text ?? null;
  const out = [];
  for (const m of prior.members) {
    const conditions = m.conditions?.zh ?? '';
    const values = [];
    for (const hit of conditions.matchAll(/pH\s*(\d+(?:\.\d+)?)(?:\s*[–\-~－—至到]\s*(\d+(?:\.\d+)?))?/gi)) {
      values.push(Number(hit[1]));
      if (hit[2] !== undefined) values.push(Number(hit[2]));
    }
    if (values.length) out.push({ compound: m.compound, conditions: m.conditions, values, source: cite(m.source) });
  }
  return freeze(out);
}

// ── 旗標 ──

/**
 * 報告上要提醒的話。每一條要嘛掛一個對過帳的出處，要嘛是原理（source: null，文字以「原理上」起頭）。
 * 這裡不給數字：製劑條件對速率的影響沒有通用數字，給了就是編的。
 * affects 裡的代號是 src/kinetics.js 的 ENDPOINTS 的鍵（test/formulation.test.mjs 會對）。
 */
export function flags(f, { classId = null, prior = null } = {}) {
  const form = normalise(f);
  const out = [];
  if (form === null) return freeze(out);
  const push = (id, level, affects, zh, en, source = null) => {
    if (!LEVELS.includes(level)) fail(`flags：level 只能是 ${LEVELS.join('、')}，收到 ${level}`);
    out.push({ id, level, affects: freeze([...affects]), text: bi(zh, en), source });
  };

  // 一、使用者的 pH 跟這一類速率的量測條件差太多
  if (form.pH !== null && prior !== null) {
    const measured = measuredPH(prior).filter(m => m.values.length);
    if (measured.length) {
      const distance = m => Math.min(...m.values.map(v => Math.abs(v - form.pH)));
      const inside = m => m.values.length >= 2 && form.pH >= Math.min(...m.values) && form.pH <= Math.max(...m.values);
      const nearest = measured.reduce((a, b) => (distance(a) <= distance(b) ? a : b));
      if (!measured.some(inside) && distance(nearest) > PH_NEAR) {
        const where = measured.map(m => `${m.compound.zh}（${m.conditions.zh}）`).join('、');
        const whereEn = measured.map(m => `${m.compound.en} (${m.conditions.en})`).join('; ');
        push('ph-vs-class-conditions', 'warn', ['assay'],
          `這一類的速率是在這些條件下量的：${where}。你的配方是 pH ${form.pH}，跟最接近的那一筆差 ${sig(distance(nearest))} 個 pH 單位，這裡沒有換算——沒有通用的 pH 修正係數可以套，要換算請自己填一條 pH–速率曲線（phProfile）。`,
          `The class's rates were measured under these conditions: ${whereEn}. This formulation is at pH ${form.pH}, ${sig(distance(nearest))} pH units from the closest of them, and no conversion is applied: there is no general pH correction to apply. To convert, enter a measured pH-rate curve (phProfile).`,
          measured.map(m => m.source).filter(isText).join('；') || null);
      }
    }
  }

  // 二、易氧化的藥，卻沒有螯合劑、沒有抗氧化劑、也沒有排氧
  if (classId === 'sm-oxidizable') {
    const o2Pct = form.headspace?.o2Pct ?? null;
    const purged = o2Pct !== null && o2Pct < AIR_O2_PCT.value;
    const lacking = [
      [form.chelator === null, '螯合劑', 'a chelator'],
      [form.antioxidant === null, '抗氧化劑', 'an antioxidant'],
      [!purged, '排氧（頂空還是空氣，或是沒填含氧百分比）', 'oxygen removal (the headspace is still air, or no oxygen percentage was entered)'],
    ].filter(x => x[0]);
    if (lacking.length === 3) {
      push('oxidizable-unprotected', 'warn', ['assay', 'headspaceO2'],
        '原理上，這一類的降解要氧才走得下去，業界擋它的三種做法是排氧、加抗氧化劑、加螯合劑（綁住會催化的金屬離子）。這個配方三種都沒填，所以算出來的是「氧氣供應不受限」那一種情況，也就是損失的上限。各做法擋掉多少沒有通用數字，所以這裡不替它打折。',
        'In principle the degradation of this class needs oxygen to proceed, and the three standard countermeasures are removing the oxygen, adding an antioxidant and adding a chelator to bind the metal ions that catalyse it. None of the three is entered here, so the computed result is the unlimited-oxygen case, i.e. an upper bound on the loss. There is no general figure for how much each countermeasure removes, so none is discounted here.',
        null);
    } else if (lacking.length) {
      push('oxidizable-partly-protected', 'info', ['assay'],
        `原理上，這一類的降解要氧才走得下去。這個配方少了${lacking.map(x => x[1]).join('、')}；填了的那幾項，擋掉多少沒有通用數字，所以算出來的數字沒有替它們打折，是損失的上限。`,
        `In principle the degradation of this class needs oxygen to proceed. This formulation is missing ${lacking.map(x => x[2]).join(', ')}. For the ones that are present there is no general figure for how much they remove, so the computed number does not discount them and remains an upper bound on the loss.`,
        null);
    }
  }

  // 三、聚山梨醇酯
  if (hasWord(form.surfactant?.name, WORDS.polysorbate)) {
    push('polysorbate-present', 'warn', ['particles10', 'particles25', 'aggregate'],
      `配方裡的界面活性劑是${form.surfactant.name}。聚山梨醇酯自己會氧化、也會被水解，放出游離脂肪酸與次可見微粒；放出多少跟它的等級、有沒有酯解酵素、溫度與 pH 有關，沒有一個通用的速率，所以微粒那幾個終點這裡算不出來。`,
      `The surfactant in this formulation is ${form.surfactant.name}. Polysorbates themselves oxidise and hydrolyse, releasing free fatty acids and subvisible particles; how much depends on the grade, on whether esterases are present, on temperature and on pH, with no general rate, so the particle endpoints are not computed here.`,
      FORMULATION_SOURCES.polysorbate.text);
  }

  // 四、磷酸鹽緩衝遇到結凍
  if (hasWord(form.buffer?.name, WORDS.phosphate)) {
    push('phosphate-freezing', 'warn', ['assay', 'aggregate'],
      `緩衝劑是${form.buffer.name}。如果這一趟會結凍，結凍時磷酸氫二鈉會先析出，剩下的濃縮液 pH 會往下掉——原文寫「a pH decrease as great as 3 pH units」——蛋白質在那個 pH 下可能撐不住。這個位移跟濃度、降溫速率、有沒有甘胺酸這類填充劑都有關，沒有通用數字，所以這裡只提醒、不改任何一軸的數字。`,
      `The buffer is ${form.buffer.name}. If this trip freezes, the disodium salt crystallises out first and the pH of the remaining freeze concentrate falls - the source reports "a pH decrease as great as 3 pH units" - which a protein may not survive. The shift depends on the concentration, the cooling rate and on bulking agents such as glycine, with no general figure, so this is a note only and no axis is changed.`,
      FORMULATION_SOURCES.phosphateFreeze.text);
  }

  // 五、預充填針筒的矽油
  if (hasWord(form.container?.materialId, WORDS.syringe) || hasWord(form.container?.closure, WORDS.syringe) || hasWord(form.container?.closure, WORDS.plunger)) {
    push('syringe-silicone-oil', 'warn', ['aggregate', 'particles10', 'particles25'],
      '容器是預充填針筒。針筒管身與推桿上的矽油會掉進藥液裡，原文用受激拉曼影像看管身裡的微粒，多數可以歸成蛋白質與矽油的聚集物。掉多少、聚多少跟上油量、推桿材質與運送過程有關，沒有通用數字，所以微粒與聚集體那幾個終點這裡算不出來。',
      'The container is a prefilled syringe. Silicone oil from the barrel and the plunger gets into the solution; using stimulated Raman imaging of the barrel, the source classifies most of the particles there as protein-silicone oil aggregates. How much comes off and how much aggregates depends on the siliconisation, the plunger material and the journey, with no general figure, so the particle and aggregate endpoints are not computed here.',
      FORMULATION_SOURCES.siliconeOil.text);
  }

  // 六、填了惰性氣體卻沒填殘氧：結果會差很多，值得說一句
  if (form.headspace !== null && (form.headspace.gas === 'nitrogen' || form.headspace.gas === 'argon') && form.headspace.o2Pct === null) {
    push('inert-gas-no-residual-o2', 'info', ['assay', 'headspaceO2'],
      `原理上，用${form.headspace.gas === 'nitrogen' ? '氮氣' : '氬氣'}置換頂空不會把氧排得一乾二淨，殘多少跟置換幾次、設備與封蓋有關。殘氧的百分比（headspace.o2Pct）沒填，這裡不替它填一個，所以氧化那一條仍然當成「氧氣供應不受限」在算，也就是損失的上限。量得到殘氧就填進來，曲線會在氧用完的地方變平。`,
      `In principle, purging the headspace with ${form.headspace.gas} never removes the oxygen completely, and how much is left depends on the number of cycles, the equipment and the closure. The residual oxygen percentage (headspace.o2Pct) was not entered and is not filled in here, so the oxidation route is still computed as unlimited oxygen, i.e. an upper bound on the loss. Enter the residual once it is measured and the curve will flatten where the oxygen runs out.`,
      null);
  }

  return freeze(out);
}

export const FORMULATION_LIMITS = freeze({
  gases: [...GASES], levels: [...LEVELS], fields: [...FORMULATION_FIELDS],
  phNearUnits: PH_NEAR, maxProfilePoints: MAX_PROFILE, maxNameChars: MAX_TEXT, airO2Pct: AIR_O2_PCT.value,
});

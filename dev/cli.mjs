#!/usr/bin/env node
// 機器入口：stdin 吃一份 JSON、stdout 回一份 JSON。整支不連網，只讀 repo 裡的 data/*.json。
// 給誰用：想把這個引擎接進自己流程的程式或 AI 代理——跟網頁用的是同一條計算鏈，數字一致。
//
// 用法：
//   echo '{"plan":{"where":"cabin","days":180}}' | node dev/cli.mjs            # 原廠範例（人類胰島素藥水）
//   cat my-mix.json | node dev/cli.mjs                                         # 自己的配方
//
// 輸入（四個欄位都選填）：
//   plan  { where: "cabin"|"cold"|"outside", days: 數字, finish?: 艙外表面處理, startUnixS?: 起算秒 }
//   mix   跟網頁表單同一個形狀（src/mix.js 的 validateMix 管）：
//         { name, limitPct, container: "vial"|"pen", active: { name, mw, mgPerMl, cid?, d?, smiles? },
//           others: [], stability?: {lowC,lowLossPct,highC,highLossPct} 或 {points:[...]},
//           ownRate?: { halfLifeDays, tempC?, source? }, priorClass?, formulation?, solid? }
//   specs { maxDailyDoseMg?, totalDegradantPct? }：每日最大劑量（毫克）給了，單一降解產物照 ICH Q3B(R2) 附件一的門檻比；
//         降解產物總量規格（%）給了，總量照它比。跟畫面終點表上面那兩格同一件事
//   brief true＝不要逐點的時間序列（result 的 firstDay、t、remainingPct、tempC、axes），輸出小很多；
//         拿掉了哪幾欄寫在 briefDropped。最後的數字（final）、區間、終點表都照給
//
// 輸出：{ version, engine, gradeNote, interval, endpoints, evidence, plan, built?, result }。built 是配方的判斷（分到哪一類、速率哪來的、每一條 issue），
// result 是 simulate 的完整結果（六軸、剩餘含量、取樣時間表、說明、出處）。
// endpoints 是含量以外的終點（聚集體、降解產物、微粒……），欄位跟畫面下載的終點 CSV 一樣；evidence 是畫面上那條虛實光譜（幾成建立在實際量測上）。
// 配方不合法、或有不認得／拼錯的欄位：stdout 回 { error, issues }、離開碼 1——錯誤也走 stdout，機器只要讀一條流。
import { readFileSync } from 'node:fs';
import { loadProduct } from '../src/assay.js';
import { loadEnv } from '../src/env.js';
import { loadFinishes, simulate } from '../src/plan.js';
import { loadKoh } from '../src/koh.js';
import { loadPriors } from '../src/prior.js';
import { buildMix, validateMix } from '../src/mix.js';
import { FORMULATION_FIELDS } from '../src/formulation.js';
import { SOLID_FIELDS } from '../src/solid.js';
import { BORROWED_WHY, honestGrade } from '../src/grade.js';
import { rangeFor, verdictFor } from '../src/range.js';
import { DATA_FILES, MODEL_SPECS } from '../src/endpoints.js';
import { loadKin } from '../src/kinetics.js';
import { loadPotency } from '../src/potency.js';
import { loadPack } from '../src/pack.js';
import { endsOfRun } from '../src/ends-run.js';
import { endpointRows } from '../src/lab.js';
import { lambdaOfResult, spectrum } from '../src/lambda.js';

const json = f => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));
const out = x => process.stdout.write(`${JSON.stringify(x, null, 1)}\n`);
const bail = (error, issues = null) => { out(issues ? { error, issues } : { error }); process.exit(1); };

let raw = '';
for await (const c of process.stdin) raw += c;
let req;
try { req = JSON.parse(raw); } catch (e) { bail(`stdin 不是 JSON：${e.message}`); }
if (req === null || typeof req !== 'object' || Array.isArray(req)) bail('最外層要是一個物件');

// 拼錯的欄位不可以默默當成沒填（驗收 D5：ownrate 拼錯照樣 exit 0，算出來的是另一個數字）。
// 這裡是機器輸入的信任邊界：每一層只收認得的鍵，大小寫拼錯的順便告訴對方正確的拼法。
// formulation 與 solid 的鍵表直接拿引擎那兩份（FORMULATION_FIELDS、SOLID_FIELDS），不在這裡抄一份。
const ING = ['name', 'cid', 'mw', 'd', 'mgPerMl', 'role', 'smiles', 'formula'];
const SHAPE = {
  '': ['brief', 'mix', 'plan', 'specs'],
  specs: ['maxDailyDoseMg', 'totalDegradantPct'],
  plan: ['container', 'days', 'finish', 'insulationMm', 'parts', 'returnTrip', 'sealed', 'startUnixS', 'tempProfile', 'uplink', 'where'],
  mix: ['name', 'limitPct', 'container', 'active', 'others', 'stability', 'ownRate', 'formulation', 'solid', 'priorClass'],
  'mix.active': ING, 'mix.others[]': ING,
  'mix.ownRate': ['halfLifeDays', 'tempC', 'source'],
  'mix.stability': ['lowC', 'lowLossPct', 'highC', 'highLossPct', 'points'],
  'mix.formulation': FORMULATION_FIELDS, 'mix.solid': SOLID_FIELDS,
};
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
// 差一個字（多一個、少一個、換一個）：day→days、halflifeday→halfLifeDays 這種
const oneEdit = (a, b) => {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
};
const strays = [];
const look = (obj, where) => {
  if (!isObj(obj)) return;
  for (const k of Object.keys(obj)) {
    if (SHAPE[where].includes(k)) continue;
    const low = k.toLowerCase(), near = SHAPE[where].find(a => a.toLowerCase() === low) ?? SHAPE[where].find(a => oneEdit(a.toLowerCase(), low))
      ?? (low.length >= 6 ? SHAPE[where].find(a => a.toLowerCase().startsWith(low)) : undefined); // 少打了單位字尾（maxDailyDose → maxDailyDoseMg）
    strays.push({ zh: `${where ? `${where}.` : ''}${k}：不認得這個欄位${near ? `，是不是 ${near}？` : ''}（拼錯的欄位引擎會當成沒填）`,
      en: `${where ? `${where}.` : ''}${k}: unknown field${near ? `; did you mean ${near}?` : ''} (a misspelt field would be treated as not entered)` });
  }
};
look(req, ''); look(req.plan, 'plan'); look(req.mix, 'mix'); look(req.specs, 'specs');
if (isObj(req.mix)) {
  look(req.mix.active, 'mix.active'); look(req.mix.ownRate, 'mix.ownRate'); look(req.mix.stability, 'mix.stability');
  look(req.mix.formulation, 'mix.formulation'); look(req.mix.solid, 'mix.solid');
  if (Array.isArray(req.mix.others)) req.mix.others.forEach(o => look(o, 'mix.others[]'));
}
if (strays.length) bail('有不認得的欄位', strays);
{ // 規格的值：不合法就報錯，不默默當成沒填
  const sp = req.specs, bad = [];
  if (sp !== undefined && !isObj(sp)) bad.push({ zh: 'specs 要是一個物件', en: 'specs must be an object' });
  if (isObj(sp) && sp.maxDailyDoseMg !== undefined && sp.maxDailyDoseMg !== null && !(typeof sp.maxDailyDoseMg === 'number' && Number.isFinite(sp.maxDailyDoseMg) && sp.maxDailyDoseMg > 0))
    bad.push({ zh: `specs.maxDailyDoseMg：收到 ${JSON.stringify(sp.maxDailyDoseMg)}，要是大於 0 的毫克數`, en: `specs.maxDailyDoseMg: got ${JSON.stringify(sp.maxDailyDoseMg)}; must be a number of milligrams above 0` });
  if (isObj(sp) && sp.totalDegradantPct !== undefined && sp.totalDegradantPct !== null && !(typeof sp.totalDegradantPct === 'number' && Number.isFinite(sp.totalDegradantPct) && sp.totalDegradantPct > 0 && sp.totalDegradantPct <= 100))
    bad.push({ zh: `specs.totalDegradantPct：收到 ${JSON.stringify(sp.totalDegradantPct)}，要是大於 0、不超過 100 的百分比`, en: `specs.totalDegradantPct: got ${JSON.stringify(sp.totalDegradantPct)}; must be a percentage above 0 and at most 100` });
  if (bad.length) bail('規格的值不合法', bad);
}
if (req.brief !== undefined && typeof req.brief !== 'boolean') bail('brief 要是 true 或 false', [{ zh: `brief：收到 ${JSON.stringify(req.brief)}，要是 true 或 false`, en: `brief: got ${JSON.stringify(req.brief)}; must be true or false` }]);

const template = json('insulin');
const env = loadEnv(json('env')), finishes = loadFinishes(json('finishes'));
const plan = { container: 'vial', startUnixS: Math.floor(Date.now() / 1000), where: 'cabin', days: 180, ...(req.plan ?? {}) };

const priors = loadPriors(json('prior'));
let product, parts, built = null;
if (req.mix != null) {
  // 機器入口的寬容層：validateMix 要求 cid 與 d「明確是 null」，省略的就補上。引擎那一層保持嚴格。
  const soft = ing => (ing && typeof ing === 'object' && !Array.isArray(ing) ? { cid: null, d: null, ...ing } : ing);
  req.mix = { stability: null, others: [], ...req.mix, active: soft(req.mix.active),
    others: Array.isArray(req.mix.others) ? req.mix.others.map(soft) : req.mix.others };
  const issues = validateMix(req.mix, {});
  if (issues.length) bail('配方沒過驗證', issues);
  try { built = buildMix(req.mix, loadKoh(json('koh')), template, { priors }); }
  catch (e) { bail(`配方組不起來：${e.message}`, e.issues ?? null); }
  product = built.product; parts = built.parts; plan.container = req.mix.container ?? plan.container;
} else {
  product = loadProduct(template); parts = ['solution'];
}

let result;
try { result = simulate({ product, env, finishes, plan: { ...plan, parts } }); }
catch (e) { bail(`模擬跑不動：${e.message}`); }

// 含量以外的終點：跟畫面第 4 節同一份規則（src/ends-run.js）。原廠那一份跟畫面一樣拿整個 product 去分類。
// 終點的資料檔讀不到或算不出來不擋主結果：endpoints 給 { error }，其餘照給
let endpoints, ends = null;
try {
  const kin = Object.fromEntries(Object.entries(DATA_FILES).map(([kind, file]) => [kind, kind === 'potency' ? loadPotency(json(file)) : loadKin(json(file), MODEL_SPECS[kind])]));
  const e = ends = endsOfRun({ cand: built ?? { product }, sim: result, product, env, priors, pack: loadPack(json('pack')), kin, plan, priorClass: req.mix?.priorClass ?? null, specs: req.specs ?? {} });
  endpoints = e === null ? null : { first: e.first ? { endpoint: e.first.endpointId, day: e.first.day } : null, rows: endpointRows(e), problems: e.problems ?? [] };
} catch (err) { endpoints = { error: err.message }; }

// 證據強度：畫面「這些數字怎麼來的」那一條光譜，measuredPct＝這個結果有幾成建立在實際量測上（0＝全是推的）。
// 原廠那一份不走自由配方那條路，畫面不畫這一條，這裡也給 null
const lam = built?.provenance ? lambdaOfResult({ limitingAxis: result.limitingAxis ?? null, provenance: built.provenance, built }) : null;
const evidence = lam === null ? null : {
  lambda: lam.lambda, measuredPct: spectrum(lam.lambda).pct, from: lam.from,
  mix: lam.mix, stability: lam.stability, stabilityBasis: lam.stabilityBasis, stabilityWhy: lam.stabilityWhy ?? null,
};

// 證據等級跟畫面同一套（src/grade.js）：速率或活化能借同類的，溫度那一軸從「算」降成「理」，理由寫在 gradeNote。
// result 是引擎原樣的輸出；只改 final.axes.temperature.grade 這一格，其他一個字都不動
const out0 = structuredClone(result), tAxis = out0.final?.axes?.temperature;
const gradeNote = tAxis && honestGrade(built, 'temperature', tAxis.grade) !== tAxis.grade ? BORROWED_WHY : null;
if (gradeNote) tAxis.grade = honestGrade(built, 'temperature', tAxis.grade);
result = out0;

// 含模型誤差的區間（跟畫面同一套規則，src/range.js）：給不出的時候 iv 是 null、skip 或 iv.why 講為什麼。
// low＝點估計在下限以上、區間下緣在下限以下：這時候不能說會過關
const rg = rangeFor({ result: out0, built, calib: json('calib'), product, limitPct: product.limitPct });
const interval = rg === null ? null : {
  lo: rg.iv?.lo ?? null, hi: rg.iv?.hi ?? null, level: rg.iv?.level ?? null, low: rg.low,
  skip: rg.skip, why: rg.iv?.why ?? null, gaps: rg.iv?.gaps ?? [], cell: rg.iv?.cell ?? null, version: rg.iv?.version ?? null,
};

// brief：區間、判定、終點表都算完了才拿掉逐點的時間序列，拿掉的欄位不會影響任何一個數字
const BRIEF_DROP = ['firstDay', 't', 'remainingPct', 'tempC', 'axes']; // final 裡的最終值與每一軸的結果不在這裡
if (req.brief) for (const k of BRIEF_DROP) delete result[k];

out({
  version: 'space-medlab-cli/1',
  // 引擎是哪一版：dev/pages.sh 發佈時寫 data/version.json（build＝那一次的 commit、date＝commit 的日期）；本機開發沒有這個檔，給 null
  engine: (() => { try { return json('version'); } catch { return null; } })(),
  gradeNote,
  // 判定，跟畫面同一套（src/range.js 的 verdictFor）：within＝會過關；out＝超出允許範圍；unknown＝算不出來；
  // partial＝核心三軸有一軸沒有數字；thin＝點估計過關，但溫度那一軸借同類文獻、那一類可用速率不到 3 筆；
  // low＝點估計過關，但含模型誤差的區間下緣在下限以下；endOver＝含量沒事，但 endpoints.first 那一個終點在這一趟裡先碰到規格。
  // thin、low、endOver 都是「還不能說會過關」
  verdict: verdictFor(out0, built, () => rg, () => ends),
  interval,
  endpoints,
  evidence,
  ...(req.brief ? { briefDropped: BRIEF_DROP.map(k => `result.${k}`) } : {}),
  plan,
  built: built === null ? null : {
    parts: built.parts, hasStability: built.hasStability, stabilityFrom: built.stabilityFrom,
    ownRate: built.ownRate ?? null, prior: built.prior, model: built.model,
    issues: built.issues, provenance: built.provenance,
  },
  result,
});

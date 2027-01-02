// 一次模擬配一張終點表（含量以外的終點：聚集體、降解產物、微粒……）。
// 畫面（main.js 的 computeEndpoints）與 CLI（dev/cli.mjs）共用，規則只寫一份：以前只有畫面算，CLI 拿不到終點表（驗收 B11）。
import { classify, priorFor } from './prior.js';
import { packEffect } from './pack.js';
import { endpointsFor } from './endpoints.js';

/**
 * @param {object} o
 * @param {object|null} o.cand     候選配方：buildMix 或 cands.js 的 buildCandidate 回傳值
 * @param {object} o.sim           plan.js 的 simulate() 回傳值
 * @param {object} o.product       沒有候選時用的產品
 * @param {object} o.env, o.priors, o.pack, o.kin  data/ 載進來的東西（kin 缺就回 null）
 * @param {object} o.plan          { days, container }
 * @param {string|null} [o.priorClass] 表單上使用者選的類別
 * @param {object} [o.specs]       使用者填的規格：{ maxDailyDoseMg?, totalDegradantPct? }。
 *                                 每日最大劑量給了，單一降解產物照 ICH Q3B(R2) 附件一的門檻比；總量規格給了，降解產物總量照它比
 */
export function endsOfRun({ cand, sim, product, env, priors, pack, kin, plan, priorClass = null, specs = {} }) {
  if (!sim || !kin) return null;
  let prior = null;
  try {
    // 自配的配方（有 provenance）：用 buildMix 自己分到的那一類（分類規則指到的那一類，不是借速率那一類），
    // 分不出來就是 null、類別模型那幾列留空。絕不拿它的 product 去分：product 是從胰島素範本長出來的，
    // 分下去一律是蛋白質，小分子會被算出聚集體、降解產物被判成生物製劑不適用。
    // 原廠那一份與它的變體（cands.js）本來就是胰島素：整個 product 丟給 classify，它吃 data/insulin.json 的形狀
    const id = cand?.provenance ? cand.classId ?? null
      : cand?.product ? classify(priors, { ...cand.product, dosageForm: plan.container ?? null, priorClass: priorClass || null }).classId : null;
    if (id) prior = priorFor(priors, id);
  } catch { prior = null; } // 分不出類別：類別自己的模型那幾列留空，其餘照算
  const f = cand?.formulation ?? null;
  let packResult = null;
  try {
    const id = f?.container?.materialId ?? null;
    if (id && pack) packResult = packEffect(id, { days: sim.t?.at(-1) ?? plan.days, env, product, pack }); // 藥跟容器接觸的天數＝整趟（有上行與回程時比 plan.days 長）
  } catch { packResult = null; } // 容器那一格查不到幾何：水分不算隨時間變（solid.js 自己會講）
  // 候選自己的 product：下限（limitPct）是使用者在表單上填的，拿原廠那一份的 90% 去套別人的配方是錯的
  return endpointsFor({ built: cand, prior, sim, product: cand?.product ?? product, formulation: f, solid: cand?.solid ?? null,
    pack, packResult, data: kin,
    specs: { containerType: plan.container === 'pen' ? 'cartridge' : 'vial', containerMl: f?.fillMl ?? null,
      maxDailyDoseMg: specs?.maxDailyDoseMg ?? null, totalDegradantPct: specs?.totalDegradantPct ?? null } });
}

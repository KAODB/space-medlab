// 實驗室的主程式：狀態、計算的排程、右邊的分析欄。立體畫面在 stage.js，圖在 vector.js 與 charts.js，介面的字在 text.js。
import { kAt, loadProduct, radicalShares, radLossPct, startRun } from './assay.js';
import { loadEnv, orbitAt, lighting, spaceWeather, spaceWeatherNow, refresh, utcMs } from './env.js';
import { loadFinishes, loadRide, loadTrip, normalizePlan, simulate } from './plan.js';
import * as TL from './timeline.js';
import { LEG_NAMES, missionLegs, worstLeg } from './mission.js';
import { P } from './params.js';
import { TIER_COLORS } from './tiers.js';
import { createVector } from './vector.js';
import { timeChart, nice, stackChart } from './charts.js';
import { schedule, dateOf } from './pulls.js';
import { drilldown } from './report.js';
import { buildCandidate, EXCIPIENT_IDS, stockSpec } from './cands.js';
import { buildMix, validateMix } from './mix.js';
import { parseIntake, toIntakeJson, INTAKE_TEMPLATE } from './intake.js';
import { parseStability, STABILITY_TEMPLATE } from './stabin.js';
import { fitStability, toExtrapStability } from './fit.js';
import { parseTempLog, outsideRange, TLOG_TEMPLATE } from './tlog.js';
import { mcScript, readMc, sdFromLambda, toJaspCsv } from './jasp.js';
import { DESCRIPTOR_KEYS, loadKoh, measured } from './koh.js';
import { formulaOf, looksLikeSmiles, parseSmiles } from './smiles.js';
import { explainMix } from './akin.js';
import { lambdaOfIngredient, lambdaOfResult, spectrum } from './lambda.js';
import { loadPriors } from './prior.js';
import { BORROWED_WHY, borrowedGrade, honestGrade } from './grade.js';
import { CORE, pointVerdict, rangeFor, thinPrior, verdictFor } from './range.js';
import { byWindow } from './interval.js';
import { endsOfRun } from './ends-run.js';
import { batchesFromPoints, shelfLife } from './shelflife.js';
import { createPool } from './pool.js';
import { isoconversionalEa } from './isoconv.js';
import { identify as solidkinIdentify, MODELS as SOLIDKIN_MODELS, NOTE_AMBIGUITY as SK_AMBIGUITY } from './solidkin.js';
import { loadPack } from './pack.js';
import { DATA_FILES, MODEL_SPECS } from './endpoints.js';
import { SOLID_FORMS, SOLID_FORM_NAME } from './solid.js';
import { loadKin } from './kinetics.js';
import { ENDPOINT_COLS, endpointRows, toCsv } from './lab.js';
import { loadPotency } from './potency.js';
import { createWorld } from './world.js';
import { UI, SHORT, AXS, GRADE, EN, ZH } from './text.js';

const DAY = 86400, K0 = 273.15, FREEZE = P.freeze.v, $ = id => document.getElementById(id);
// OPEN：這一頁直接連得到外面（本機、GitHub Pages 這類一般網站），由訪客的瀏覽器自己抓資料。claude.ai 的連結裡有 window.claude，而且擋對外連線，只能讀它自己的資料庫
const OPEN = !window.claude, CALM = matchMedia('(prefers-reduced-motion: reduce)').matches, DESK = matchMedia('(min-width: 941px)'); // DESK：左右兩欄的版面（跟 index.html 的 941px 同一個數字）
const QUIET = new URLSearchParams(location.search).has('snapshot'); // 網址加 ?snapshot：只用隨附的快照，不連線（截圖檢查用）
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const COL = { cur: '#257de0', base: '#f47230', rad: '#008a17', heat: '#ee7fac', ice: '#5b9bd5', crit: '#dc3c3d' };
const PRESETS = { all: null, sol: ['solution'], prot: ['chains'], mix: ['water', 'm-cresol', 'glycerol', 'zinc', 'chains'] };
const ALTS = [{ where: 'cabin' }, { where: 'cold' }, { where: 'outside', finish: 'white', insulationMm: 0 }, { where: 'outside', finish: 'black', insulationMm: 10 }, { where: 'outside', finish: 'aluminum', insulationMm: 0 }];
const SUPERSEDED = new Set(['自由基全部算在胰島素頭上，沒有扣掉被間甲酚和甘油搶走的，所以是上限。']); // 現在看選了哪些成分，寫在輻射那一軸

const PLACES = ALTS.slice(0, 3); // 篩選表的三個地方：艙內、冷藏、艙外不包白色塑膠
const BLANK_MIX = () => ({ name: '', active: null, others: [], limitPct: 95, stability: null, ownRate: null, formulation: null, solid: null, stabFit: null, seeking: null, msg: null, picks: null, priorClass: '' }); // 使用者正在配的那一份。formulation＝製劑條件、solid＝粉劑與凍乾，兩格沒填都是 null
const S = { specsBy: {}, calib: null, tlog: null, range: null, step: 0, pulls: null, drill: 0, cands: [], pick: 0, mix: BLANK_MIX(), koh: null, pack: null, kin: null, ends: null, pid: null, screen: new Map(), lang: 'zh', tab: 'left', speed: 600, cursor: 0, playing: false, plan: null, base: null, result: null, alts: [], cell: ['solution', 'temperature'], token: 0, busy: false, msg: null, t0: 0, now: true, long: null, view: 'mission' }; // view：第一屏是「任務與結果」（mission）還是「太空站艙內（3D）」（3d）
let findMod = null; const getFind = async () => (findMod ??= await import('./find.js'));
let product, env, finishes, trip, ride, raw, tiers, stage = null, board = null, vec = null, chart = null, world = null, T = UI.zh; // trip、ride：回程與上行的資料（data/trip.json、ride.json），開頁就載，主計算與看板共用

// ── 字與數字的寫法 ──
const L = x => (x && typeof x === 'object' ? x[S.lang] ?? x.zh : S.lang === 'en' ? EN[x] ?? x : ZH[x] ?? x); // 資料裡的中英對照；只有中文的句子查 text.js
const sup = e => String(e).replace(/[-0-9]/g, c => '⁻⁰¹²³⁴⁵⁶⁷⁸⁹'['-0123456789'.indexOf(c)]);
const minus = s => String(s).replace('-', '−');
const sig = (v, n = 3) => { if (!v) return '0'; const a = Math.abs(v); if (a >= 1e-4 && a < 1e6) return minus(+v.toPrecision(n)); const e = Math.floor(Math.log10(a)); return `${minus(+(v / 10 ** e).toPrecision(n))}×10${sup(e)}`; };
const fix = (v, d = 1) => minus(v.toFixed(d));
const big = (v, n = 4) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : sig(v, n));
const qv = q => (q.value === null ? L(product.grades['—'].name) : `${big(q.value, q.kind === 'assumed' ? 3 : 4)} ${unit(q.unit)}`); // 一個帶單位的量；沒有值就寫「不適用」，假設值少寫一位
const pct = f => (f >= .1 ? `${+(f * 100).toFixed(1)}%` : `${sig(f * 100, 2)}%`);
const dur = s => (s < 5400 ? `${Math.round(s / 60)} ${T.min}` : s < 2 * DAY ? `${+(s / 3600).toFixed(1)} ${T.hr}` : `${+(s / DAY).toFixed(s < 20 * DAY ? 1 : 0)} ${T.dayU}`);
const utc = (s, sec) => `${new Date(s * 1000).toISOString().slice(0, sec ? 19 : 16).replace('T', ' ')} UTC`, hm = iso => `${iso.slice(5, 10)} ${iso.slice(11, 16)} UTC`;
const unit = u => String(u ?? '').replace(/\^2/g, '²').replace('mGy/day', T.mGyDay);
const ago = s => T.wx.ago(dur(Math.max(60, s))), href = u => (/^https:\/\//.test(u) ? esc(u) : '#'), wall = t => new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const flare = v => { const e = Math.min(4, Math.max(0, Math.floor(Math.log10(v)) + 8)); return `${'ABCMX'[e]}${(v / 10 ** (e - 8)).toFixed(1)}`; }; // NOAA 的閃焰等級：A 從 10⁻⁸ W/m² 起，每級十倍
// 沒有數字的地方分兩種，資料檔裡每一個空都寫了是哪一種（gap.gapKind）：unmeasured＝公開資料確定沒有人量過（附出處）、notFound＝我沒查到。
// 記號與顏色見 index.html 的 .gap，不用白、粉、紅：那是虛實光譜的顏色
const GAP_KINDS = ['unmeasured', 'notFound'];
const gapTag = (k, cls = '') => `<span class="gap ${k}${cls}">${esc(T.gapName[k])}</span>`;
const gapKey = () => `<p class="why">${GAP_KINDS.map(k => `${gapTag(k)}${esc(T.colon + T.gapKey[k])}`).join(esc(T.semi))}</p>`; // 一行圖例
// 微重力與光：公開資料沒有這兩軸的數字。使用者需要的話可以到 GitHub 開一則需求（題目只帶軸的名字：自己組的配方名稱可能是商業機密，不放進網址）
const ASK_AXES = ['microgravity', 'light'], ASK_URL = 'https://github.com/KAODB/space-medlab/issues/new';
const askUrl = id => `${ASK_URL}?title=${encodeURIComponent(T.askTitle(L(product.axes.find(a => a.id === id)?.name ?? { zh: id, en: id })))}`;
const askIds = f => ASK_AXES.filter(id => f.axes[id] && f.axes[id].used === null && f.axes[id].grade !== '—'); // 這一次真的沒有數字的那幾軸
const askHtml = (ids, lead = '') => (ids.length ? `<p class="note ask">${lead ? `${esc(lead)}${esc(T.gap)}` : ''}${T.askLine(ids.map(id => `<a href="${esc(askUrl(id))}" target="_blank" rel="noopener">${esc(L(product.axes.find(a => a.id === id).name))}</a>`).join(esc(T.sep)))}</p>` : '');
const leftGap = f => (f.loss.heatPct === null ? f.axes.temperature : f.axes.radiation).gap.gapKind; // 剩餘含量算不出來：跟著算不出來的那一軸（先看溫度）
const axesGap = (f, ids) => ids.filter(a => f.axes[a].grade !== '—').map(a => `${axisShort(a)}${T.paren(T.gapName[f.axes[a].gap.gapKind])}`).join(T.sep); // 「微重力（◆ 沒人量過）、光（◇ 我沒查到）」；不適用的軸不算空
const latlon = (lat, lon) => `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;

// ── 成分與設計 ──
const part = id => product.parts.find(p => p.id === id), short = id => L(SHORT[id]), tierOf = id => tiers.indexOf(part(id).layer.zh);
const axisShort = id => AXS[S.lang][product.axes.findIndex(a => a.id === id)];
const canon = p => ({ ...p, startUnixS: S.t0, ...(p.where === 'outside' ? {} : { finish: 'white', insulationMm: 0 }) }); // 開始時間都用同一個；艙內與冷藏用不到外表材質與隔熱
// 回程與上行都要算進去：不同的運法結果不同，不能當成同一個。
// 2026-12-31 修：原本只有回程，所以帶了上行的實驗會拿到「沒有上行」那一份的快取結果，上行四段整個不見
const keyOf = p => { const c = canon(p); const r = c.returnTrip, u = c.uplink; return [c.parts.join(','), c.where, c.container, c.finish, c.insulationMm, c.days, c.sealed, c.startUnixS, r ? `${r.mode}:${r.flightHours ?? ''}:${r.deliveryHours ?? ''}` : '', u ? `${u.mode}:${u.groundHours ?? ''}:${u.padHours ?? ''}:${u.ascentHours ?? ''}:${u.stowHours ?? ''}` : ''].join('|'); };
const baseDiffers = () => !!S.base && keyOf({ ...S.base.plan, days: S.plan.days }) !== keyOf(S.plan); // 基準是一種設計（放哪裡、外表、隔熱、成分），天數跟著現在的設計：同樣的天數才比得起來，圖上的基準線也才畫得到最後一天
const startS = () => S.t0;
const srcLink = label => { const s = product.sources.find(x => x.text === label); return s ? `<a href="${href(s.url)}" target="_blank" rel="noopener">${esc(L(label))}</a>` : esc(L(label)); };
const shortPlan = p => (p.where !== 'outside' ? T.wh[p.where] : `${T.wh.outside} ${L(finishes.finishes[p.finish].name).split(/[（(，,]/)[0].trim()}${p.insulationMm ? `${T.plus}${p.insulationMm} ${T.mm}` : ''}`); // 圖上用的短名
const invK = k => { const m = product.model; return 1 / (1 / (m.refTempC.value + K0) - m.gasConstant.value / m.activationEnergy.value * Math.log(k / m.kRefPerMonth.value)) - K0; }; // 反應速率 → 溫度
function cumMkt(r) { // 從開始到每個時間點的等效溫度（把反應速率平均，再換回溫度）。拿它當向量圖的高度，路徑碰到界線面就等於熱那一半的允許量用完
  // 只在軌：格子等距，每一格一樣重。有上行或回程：那幾段的格子短很多（上行一格 0.03 到 0.09 天，在軌 180 天一格 0.75 天），要照每一格的長度加權，不然上行那 96 格會被當成跟在軌一樣長
  let sum = 0; if (!r.uplink && !r.returnTrip) return r.tempC.mkt.map((c, i) => (i === 0 ? c : invK((sum += kAt(product, c)) / i)));
  const t = r.t; return r.tempC.mkt.map((c, i) => (i === 0 ? c : invK((sum += kAt(product, c) * (t[i] - t[i - 1])) / (t[i] - t[0]))));
}
function mktAt(r, cm, days) { // 到第幾天為止的等效溫度。在軌第一天之內用每分鐘一筆的溫度算：頭幾個小時就出事的設計，粗格子內插會差很多
  const o = TL.orbitStart(r); if (days > o + 1 || (o > 0 && days <= o)) return TL.at(r.t, cm, days); // 上行那幾段與在軌第一天之後：粗格子（不等距）內插
  const d = r.firstDay, n = Math.max(1, Math.min(d.tS.length - 1, Math.round((days - o) * 1440))); let sum = 0; for (let i = 1; i <= n; i++) sum += kAt(product, d.tempC[i]);
  if (!o) return invK(sum / n);
  return invK((kAt(product, TL.at(r.t, cm, o)) * o + sum / 1440) / (o + n / 1440)); // 上行那幾天的平均速率乘天數，加上在軌每一分鐘的速率（一分鐘＝1/1440 天）
}
// 從第 0 天到第 d 天的劑量（Gy）。只在軌：照天數平均分（跟以前一樣）。有上行或回程：地面那幾段沒有劑量，照輻射那一軸用掉的比例換算（流失與劑量成正比，assay.js 的 radPct）；那一軸算不出來才退回照天數平均分
function doseAt(x, d) {
  const rad = x.axes.radiation.used, end = rad.at(-1);
  return (x.uplink || x.returnTrip) && end > 0 ? x.final.doseGy * TL.at(x.t, rad, d) / end : x.final.doseGy * d / TL.endDay(x);
}
// ── 一趟的每一段（任務表與報告共用）：多久、幾度、掉幾個百分點、這一段結束時剩多少 ──
const legTemp = (r, g) => { // 上行、回程每一段的溫度整段不變（ride.json、trip.json）；在軌放艙內、冷藏是固定的環境溫度，艙外與升降溫程序寫這一段的最低到最高
  if (g.tempC !== null && g.tempC !== undefined) return `${fix(g.tempC, 1)} °C`;
  const inLeg = r.t.map((d, i) => i).filter(i => r.t[i] > g.fromDays + 1e-9 && r.t[i] <= g.toDays + 1e-9), lo = Math.min(...inLeg.map(i => r.tempC.min[i]), ...(g.kind === 'orbit' ? r.firstDay.tempC : [])), hi = Math.max(...inLeg.map(i => r.tempC.max[i]), ...(g.kind === 'orbit' ? r.firstDay.tempC : []));
  return Number.isFinite(lo) && Number.isFinite(hi) ? `${fix(lo, 1)}${T.to}${fix(hi, 1)} °C` : '—';
};
const legLive = r => r.remainingPct[0] !== null; // 剩餘含量整欄算不出來時，每一段掉多少也算不出來（mission.js 會把 null 當 0，不能照抄）
const legLost = (r, g) => (legLive(r) ? fix(g.lostPct, 2) : null), legLeft = (r, g) => (legLive(r) ? `${TL.at(r.t, r.remainingPct, g.toDays).toFixed(2)}%` : null);
function planName(p) {
  if (p.where !== 'outside') return `${T.wh[p.where]} ${fix(p.where === 'cold' ? env.cold.tempC.value : env.cabin.tempC.value, 1)} °C`;
  return `${T.wh.outside}${T.dot}${L(finishes.finishes[p.finish].name).replace(/\s*[（(].*?[）)]/g, '')}${p.insulationMm ? `${T.plus}${T.insul} ${p.insulationMm} ${T.mm}` : ''}`;
}
function partsName(ids) { const hit = Object.entries(PRESETS).find(([, v]) => (v ?? product.parts.map(q => q.id)).join() === ids.join()); return hit ? T.presets[hit[0]] : ids.map(short).join(T.sep); }
// ── 一趟的時間軸 ──
// 有上行時第 0 天是交到發射場那一刻，在軌從 TL.orbitStart 開始；有回程時最後一點是交到手上那一刻。格子不等距（上行、回程那幾段比較密），
// 內插、找最近的格子、在軌第一天每分鐘一筆的細資料，一律用 timeline.js，不自己假設等距。
// S.cursor 是從第 0 天算起的秒數；S.t0（打開這一頁的那一分鐘）是進到在軌的那一刻，也是引擎算日照用的開始時間（plan.startUnixS）
const oS = r => TL.orbitStart(r) * DAY; // 在軌那一刻是第幾秒
const nowCursor = r => oS(r) + Date.now() / 1000 - S.t0; // 「現在」在時間軸上的哪裡：打開這一頁的那一分鐘剛進到在軌
const viewT = () => (S.now ? Date.now() / 1000 : S.t0 + S.cursor - (S.result ? oS(S.result) : 0)); // 畫面上的時間。「現在」就照真實的時鐘走：樣品放滿了，時鐘、位置與地圖也不停
const since = (r, s) => (r.uplink ? T.afterUp : T.after)(dur(s)); // 從第 0 天算起過了多久：有上行時第 0 天是交到發射場，不是進到在軌
function spanOf(r) { // 「放 180 天」那一句：有上行或回程時寫成「上行 7.4 天、在軌 180 天、回程 2.8 天（共 190.2 天）」；只在軌時跟以前逐字一樣
  const o = TL.orbitStart(r), R = r.returnTrip;
  return T.span(r.plan.days, o ? fix(o, 1) : null, R ? fix(TL.endDay(r) - R.startDays, 1) : null, fix(TL.endDay(r), 1));
}
function iceSay(r) { // 結冰是什麼時候：在軌時從進到在軌算起（跟以前一樣寫「出艙後」），上行或回程途中結冰就照實講是哪一段
  const d = iceAt(r), o = TL.orbitStart(r), R = r.returnTrip;
  if (d < o) return { where: 'up', text: T.iceUp(dur(d * DAY)), screen: T.screenIceUp(dur(d * DAY)) };
  if (R && d > R.startDays) return { where: 'back', text: T.iceBack(dur((d - R.startDays) * DAY)), screen: T.screenIceBack(dur((d - R.startDays) * DAY)) };
  return { where: 'orbit', rel: d - o, text: T.freezeIn(dur((d - o) * DAY)), screen: T.screenIce(dur((d - o) * DAY)) };
}
const tripBands = r => [r.uplink ? [0, TL.orbitStart(r)] : null, r.returnTrip ? [r.returnTrip.startDays, TL.endDay(r)] : null].filter(Boolean); // 圖上灰底的兩段：上行、回程
const runs = flags => { const out = []; let from = -1; flags.forEach((f, i) => { if (f && from < 0) from = i; if ((!f || i === flags.length - 1) && from >= 0) { out.push([from, f ? i : i - 1]); from = -1; } }); return out; };

// ── 計算：丟給背景執行緒，一次算一份；現在這份設計排最前面 ──
const cache = new Map(), queue = []; let flyN = 0; const flyKeys = new Set();
const others = new Map(); // 候選配方：代號 → load 過的 product（原廠那一份不放這裡，它就是 product）
const productOf = pid => (pid ? others.get(pid)?.product ?? product : product);
let pool = null; // 主設計這一條的背景執行緒池（跟實驗室批跑同一個 createPool）：核心數－1、上限 8，由訪客的裝置決定
function addProduct(id, json, loaded) { others.set(id, { json, product: loaded }); if (pool && !pool.dead) pool.tell({ addProduct: { id, json } }); }
const local = (plan, pid) => new Promise(r => setTimeout(r, 40)).then(() => simulate({ product: productOf(pid), env, finishes, plan, trip, ride })); // 背景執行緒開不了時在這裡算：上行與回程的資料也要給，不然有上行的計畫會丟錯
function startWorker() {
  try {
    pool = createPool(() => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }),
      [{ init: raw }, ...[...others].map(([id, p]) => ({ addProduct: { id, json: p.json } }))]); // 重開時候選配方要再送一次
  } catch { pool = null; } // 背景執行緒開不了（老瀏覽器、file://）：改在主執行緒算，一次一個
}
const alive = () => pool !== null && !pool.dead;
function pump() {
  const cap = alive() ? pool.size : 1; // 沒有池就回主執行緒：同時只算一個，畫面才不會整個凍住
  while (queue.length && flyN < cap) {
    const j = queue.shift(); flyN++; flyKeys.add(j.key);
    const p = alive()
      ? pool.run({ plan: j.plan, productId: j.pid ?? null }).catch(err => { if (pool?.dead) { pool = null; return local(j.plan, j.pid); } throw err; })
      : local(j.plan, j.pid);
    p.then(j.resolve, j.reject).finally(() => { flyN--; flyKeys.delete(j.key); pump(); });
  }
}
function run(plan, first = false, pid = null) {
  const key = `${pid ?? ''}|${keyOf(plan)}`; let p = cache.get(key); // 同一份設計、不同配方是不同的計算
  if (!p) { p = new Promise((resolve, reject) => queue[first ? 'unshift' : 'push']({ key, plan: canon(plan), pid, resolve, reject, first })); cache.set(key, p); p.catch(() => cache.delete(key)); pump(); }
  else if (first) { const i = queue.findIndex(j => j.key === key); if (i > 0) queue.unshift(...queue.splice(i, 1)); }
  return p;
}
function restart() { if (!alive()) return; const left = pool.handover(); startWorker(); for (const j of left) j.reject(new Error('cancelled')); } // 背景執行緒不能中途喊停：整池換掉。正在算的當成失敗（cache 跟著清掉），外層排隊的照常往下算
function dropWaiting() { for (let i = queue.length - 1; i >= 0; i--) if (!queue[i].first) cache.delete(queue.splice(i, 1)[0].key); } // 設計改了：還沒開始算的「其他放法」不用算了

// 畫面更新時，正在看的地方不能跳走（例如在第 5 節按「套用」，上面幾節變高變矮，那張表會跟著跳一截）。
// 瀏覽器自己的捲動定錨在這一頁幫不上忙：Safari 沒有；Chrome、Firefox 有，但這一頁是整塊換內容，它認的那個東西會被換掉（實測 Chrome 按「套用」會跳 13 到 63 像素）。
// 所以自己來：畫之前記住一個東西的位置，畫完捲回去。
// 使用者剛碰過的那一塊（20 秒內、還在畫面上）：留在螢幕上的同一個位置，手指或游標還在那裡。
// 沒有人碰的時候認畫面最上面那一塊，留在這一欄裡的同一個位置：上面標題那一條變高，整欄會一起往下移，這時候不能捲。還在最上面就完全不捲（剛開啟時結果是一塊一塊長出來的，跟著捲會把第 1 節的標題捲到看不見）。
// 鍵盤焦點也一樣：焦點所在的按鈕如果被整塊換掉，焦點會掉回整頁的開頭，下一次按 Tab 要從頭走起。
// 畫完之後把焦點放回同一顆（認 id 或 data-*）；那一顆沒有了或不能按了（按了「套用」的那一列不再有按鈕），就放到那一塊裡標了 data-here 的地方，再沒有就放在那一塊自己身上。
function holdFocus() {
  const a = document.activeElement, host = a && a !== document.body ? fixed(a) : null; if (!host || host === a) return () => {};
  const sel = a.id ? `#${CSS.escape(a.id)}` : [...a.attributes].filter(x => x.name.startsWith('data-')).map(x => `[${x.name}="${CSS.escape(x.value)}"]`).join('');
  return () => { const now = document.activeElement; if (now === a ? a.isConnected : now && now !== document.body) return; // 還在原來那一顆上，或畫的時候焦點已經被移到別處：不動
    const b = (sel && [...host.querySelectorAll(sel)].find(x => !x.disabled)) || host.querySelector('[data-here]') || host; if (b.tabIndex < 0 && !b.hasAttribute('tabindex')) b.setAttribute('tabindex', '-1'); b.focus({ preventScroll: true }); };
}
const FIXED = new WeakSet(document.querySelectorAll('body *')), fixed = el => { while (el && !FIXED.has(el)) el = el.parentElement; return el ?? null; }; // index.html 本來就有的元素：只會換內容，自己不會被換掉，所以拿來認位置
let touched = null, touchedAt = -1e9; const touch = el => { touched = fixed(el); touchedAt = performance.now(); };
addEventListener('pointerdown', e => touch(e.target), true); addEventListener('keydown', () => touch(document.activeElement), true); // 用鍵盤按的也算碰過：焦點所在的那一塊一樣要留在原地
function steady(fn) { const back = holdFocus(); try { return still(fn); } finally { back(); } }
function still(fn) {
  const box = $('panel'), inner = box.scrollHeight > box.clientHeight + 1, lim = inner ? box.getBoundingClientRect() : { top: 0, bottom: innerHeight, left: 0, right: innerWidth }; // 桌機捲的是右邊那一欄，手機捲的是整頁
  const ok = el => { if (!el || el.contains(box) || (inner && !box.contains(el))) return false; const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom > lim.top && r.top < lim.bottom; }; // 包住整欄的大容器不能拿來認位置：它自己不會動
  const mine = performance.now() - touchedAt < 20000 && ok(touched) ? touched : null; if (!mine && (inner ? box.scrollTop : scrollY) < 1) return fn();
  const el = mine ?? [fixed(document.elementFromPoint((lim.left + lim.right) / 2, lim.top + 12)), ...document.querySelectorAll('#head, #view, #panel section')].find(ok); if (!el) return fn();
  const at = () => el.getBoundingClientRect().top - (mine || !inner ? 0 : box.getBoundingClientRect().top), y = at(); fn(); const d = at() - y; if (Math.abs(d) >= 1) (inner ? box : window).scrollBy(0, d);
}
async function recompute() {
  const my = ++S.token, plan = { ...S.plan }; dropWaiting(); S.busy = true; $('sum').style.opacity = .45; $('sum').setAttribute('aria-busy', 'true'); $('mission').classList.add('busy');
  { const keep = [`${S.pid ?? ''}|${keyOf(plan)}`, S.base && `${S.pid ?? ''}|${keyOf({ ...S.base.plan, days: plan.days })}`]; if (alive() && [...flyKeys].some(k => !keep.includes(k))) restart(); } // 設計改了，正在算的有用不到的舊計畫（三年的計畫要算幾秒到十幾秒）：不等它
  try {
    const r = await run(plan, true, S.pid); if (my !== S.token) return;
    S.base ??= { plan, result: null };
    for (let pass = 0, base; pass < 3 && (base = S.base).result?.plan.days !== plan.days; pass++) { // 基準照現在的天數算。等的時候使用者可能按了「設成基準」，所以算完要再看一次（最多三次，不會卡在這裡）
      const bp = { ...base.plan, days: plan.days }; let b = null; try { b = keyOf(bp) === keyOf(plan) ? r : await run(bp, true, S.pid); } catch { /* 算不出來：下面改用現在的設計當基準 */ }
      if (my !== S.token) return; if (S.base !== base) continue; if (b) base.result = b; else S.base = { plan, result: r };
    }
    S.result = r; S.long = plan.days >= 1095 ? r : null; // 兩個都算好才換上去：中間不會出現新結果配舊天數的基準
    computeEndpoints(r); // 含量以外的終點：吃算好的溫度歷程事後再算一遍，便宜，不用進 worker
    S.cursor = Math.min(S.cursor, endS(r)); steady(() => { renderResults(); moved(true); }); // 時間軸的終點：有回程時是交到手上那一刻，比 plan.days 晚
    if (!S.long && r.daysToLimit === null) run({ ...plan, days: 1095 }, false, S.pid).then(x => { if (my !== S.token) return; S.long = x; steady(() => { renderSummary(); renderVector(); }); }, () => {});
    S.alts = ALTS.map(a => ({ plan: canon({ ...plan, ...a }), result: null })); steady(renderAlts);
    for (const a of S.alts) run(a.plan, false, S.pid).then(x => { if (my !== S.token) return; a.result = x; steady(() => { renderAlts(); renderVector(); }); }, () => {});
    runScreen(my);
  } catch (err) { if (my === S.token) $('sumnote').textContent = `${T.calcFail}${err.message}`; }
  finally { if (my === S.token) { S.busy = false; $('sum').style.opacity = 1; $('sum').removeAttribute('aria-busy'); $('mission').classList.remove('busy'); } }
}
function setPlan(patch) {
  const prev = S.plan, next = { ...prev, ...patch }; S.plan = next; steady(syncForm);
  if (next.where !== prev.where) showWhere(); else if (next.finish !== prev.finish) stage?.show(next.where, next.finish).catch(() => {}); // 換外表材質：樣品座與標籤跟著換。艙外載不起來的訊息由 showWhere() 那邊出
  if (keyOf(next) !== keyOf(prev)) recompute();
}
function setParts(ids) {
  const list = product.parts.map(p => p.id).filter(id => ids.includes(id));
  $('partsNote').textContent = list.length ? '' : T.keepOne; if (list.length) setPlan({ parts: list }); else syncForm();
}

// ── 時間游標 ──
const endS = r => TL.endDay(r) * DAY; // 時間軸的終點：有上行或回程時比 plan.days 多幾天
const iceDay = r => r.events.find(e => e.type === 'freeze')?.tDays ?? Infinity; // 第一次結冰是第幾天（沒結冰就是無限大）。標示寫結冰過就不能用，這一刻之後的剩餘含量只是照液態的算法往下算，畫面上不當成結果
// 結冰是熱模型算出來的，缺安定性數據（溫度那一軸留空）照樣看得出來，所以 limitingAxis 不會寫結冰：凡是「這一份結不結冰」都用 iced，不然同一格在篩選表寫結冰、點進去卻一個字都沒提
const iced = r => r.limitingAxis === 'freezing' || iceDay(r) < Infinity;
const iceAt = r => (iceDay(r) === Infinity ? r.daysToLimit : iceDay(r)); // 結冰是第幾天：limitingAxis 不是結冰的時候 daysToLimit 是 null，要改讀結冰那個事件
let slow = 0;
const chartX = () => (S.tab === 'day1' ? (S.cursor - oS(S.result)) / 3600 : S.cursor / DAY); // 圖上的游標：第一天那張的橫軸是進到在軌之後幾小時，其他是從第 0 天算起幾天
function moved(jump = false) {
  const r = S.result; if (!r) return; const t = viewT();
  stage?.setTime(t, { jump }); stage?.setFrost(TL.frostAt(r, S.cursor, FREEZE));
  const due = performance.now(); if (!jump && due - slow < (S.now ? 250 : 50)) return; slow = due; // 讀數、地圖、圖上的游標不用每一格都重畫
  chart?.cursor(chartX()); vec?.cursor(S.cursor / DAY / product.model.daysPerMonth.value); if (S.view === '3d') { world?.set(t); renderTele(); } tickWx(); // 讀數與地圖在 3D 那一頁：任務那一頁不畫
}
function syncClock() { $('play').textContent = S.playing ? T.pause : T.play; $('play').setAttribute('aria-pressed', S.playing); $('now').setAttribute('aria-pressed', S.now); }
function goNow() { S.playing = false; S.now = true; syncClock(); S.cursor = S.result ? Math.min(endS(S.result), Math.max(0, nowCursor(S.result))) : Math.max(0, Date.now() / 1000 - S.t0); moved(true); } // 回到現在：時間照真實的時鐘走
function scrub(s) { S.playing = false; S.now = false; syncClock(); S.cursor = Math.min(endS(S.result), Math.max(0, s)); moved(true); }
function setPlaying(on) { if (on && S.result && S.cursor >= endS(S.result)) S.cursor = 0; S.playing = on; S.now = false; syncClock(); slow = 0; moved(); } // 按暫停時讀數補畫一次，不然文字會停在前一次更新，跟畫面差最多半分鐘
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame); const dt = Math.min(.1, (now - last) / 1000); last = now; if (!S.result) return; const end = endS(S.result);
  if (S.now) { S.cursor = Math.min(end, Math.max(0, nowCursor(S.result))); moved(); }
  else if (S.playing) { S.cursor = Math.min(end, S.cursor + dt * S.speed); const done = S.cursor >= end; if (done) setPlaying(false); moved(done); }
}
// 接下來 100 分鐘內，日照與異常區各在什麼時候換狀態（算一次，用到下一次換狀態為止）
let ahead = { from: 0, until: 0 };
function upcoming(t) {
  if (t >= ahead.from && t < ahead.until) return ahead;
  const st = x => { const l = lighting(env, x); return [l.sunlit > .5, l.inSAA]; }, was = st(t);
  const find = k => { let a = t, b = null; for (let x = t + 20; x <= t + 6000; x += 20) { if (st(x)[k] !== was[k]) { b = x; break; } a = x; } if (b === null) return null; for (let i = 0; i < 20; i++) { const mid = (a + b) / 2; if (st(mid)[k] !== was[k]) b = mid; else a = mid; } return b; }; // 要切到毫秒以下：切得粗，交界那半秒會寫成「有日照，1 分鐘後進影子」
  const lit = find(0), saa = find(1); return ahead = { from: t, until: Math.min(lit ?? Infinity, saa ?? Infinity, t + 600), lit, saa };
}
let tele = '', posH = '';
function renderTele() {
  const r = S.result; if (!r) return; const t = viewT(), li = lighting(env, t), o = orbitAt(env, t), temp = TL.tempAt(r, S.cursor), f = TL.fineSeries(r), left = TL.at(f.t, f.left, S.cursor / DAY), lit = li.sunlit > .5, inn = x => dur(Math.max(60, x - t));
  const when = S.now ? `<div class="t"><b>${esc(T.nowIs)}</b>${utc(t, true)}</div><div>${esc(T.yourTime(wall(t)))}</div>` : `<div class="t sim"><b>${esc(t > Date.now() / 1000 + 30 ? T.predicted : T.shown)}</b>${utc(t)}</div><div>${esc(since(r, S.cursor))}</div>`;
  let where; // 離軌道資料超過 14 天：那一刻太空站在哪裡已經無法預測，不寫座標與倒數，只說是示意
  if (o.stale) where = `<div class="hot">${esc(T.chips.stale(Math.round(Math.abs(o.elementsAgeDays))))}</div>`;
  else { const up = upcoming(t);
    where = `<div>${esc(T.chips.iss)} ${latlon(li.latDeg, li.lonDeg)} · ${Math.round(li.altKm)} ${esc(T.km)}</div><div class="dot${lit ? ' on' : ''}">${esc(lit ? T.chips.sun : T.chips.shade)}${up.lit ? esc(T.chips.then(inn(up.lit), lit ? T.chips.toShade : T.chips.toSun)) : ''}</div><div${li.inSAA ? ' class="hot"' : ''}>${esc(li.inSAA ? T.chips.saa : T.chips.noSaa)}${up.saa ? esc(T.chips.then(inn(up.saa), li.inSAA ? T.chips.leave : T.chips.enter)) : ''}</div>`; }
  const pos = `${when}${where}<div class="tag">${esc(T.simtag)}</div>`; if (pos !== posH) steady(() => { $('pos').innerHTML = posH = pos; }); // 手機上這塊排在頁面裡：字換行多一行少一行，下面的內容不能跟著跳
  const over = S.now && nowCursor(r) > endS(r) + 1, frost = TL.frostAt(r, S.cursor, FREEZE) > 0, wasIce = S.cursor / DAY >= iceDay(r); // 樣品已經放滿：讀數停在最後一刻，時鐘繼續走。結冰過之後不寫剩餘含量
  const legs = r.uplink || r.returnTrip ? missionLegs(r) : null, leg = legs && (legs.find(l => S.cursor / DAY < l.toDays) ?? legs.at(-1)); // 游標落在哪一段：上行、回程途中不在太空站上
  const here = leg && leg.kind !== 'orbit' ? `${T.chips[leg.kind]}${T.colon}${L(leg.name)}` : T.chips.at[r.plan.where];
  const html = `<span><b>${esc(here)}</b> ${esc(T.predicted)}${esc(T.colon)}${esc(T.teleTemp)} ${fix(temp, 1)} °C${frost ? ` · ${esc(T.frozen)}` : wasIce ? ` · ${esc(T.wasFrozen)}` : ''}${left === null || frost || wasIce ? '' : ` · ${esc(T.left)} ${left.toFixed(2)}%`}${over ? ` · ${esc(r.returnTrip ? T.chips.handed(fix(TL.endDay(r), 1)) : T.chips.done(r.plan.days))}` : ''}</span>`;
  if (html !== tele) steady(() => { $('tele').innerHTML = tele = html; });
}

// ── 左邊：世界地圖與今天的太空天氣 ──
let WX = null, wxAge = '', aurOn = null, wxCharts = [], wxDrawn = 0, wxDrawnT = 0;
function renderWx() {
  const w = spaceWeather(env), n = w.now, h = w.history, fc = w.forecast, sec = iso => utcMs(iso) / 1000, H3 = 10800, num = (q, f) => (q.value === null ? '—' : f(q.value)), tk = (...a) => a.map(([v, label]) => ({ v, label }));
  const latest = Math.max(0, ...['kp', 'protons', 'xray', 'windSpeed'].map(k => (n[k].dataTime ? sec(n[k].dataTime) : 0))), lastKp = h.kp.t.at(-1) ?? latest;
  const keep = fc ? fc.kp.t.map((_, i) => i).filter(i => fc.kp.t[i] > lastKp) : [], ghost = { t: keep.map(i => fc.kp.t[i]), v: keep.map(i => fc.kp.v[i]) }; // 預報裡比最後一筆觀測早的不畫
  const t0 = latest - 72 * 3600, t1 = Math.max(latest + 3 * 3600, (ghost.t.at(-1) ?? -Infinity) + H3), G = n.scales.G.value ?? 0, Rb = n.scales.R.value ?? 0, St = n.scales.S.value ?? 0;
  const days = (f, v) => (fc ? fc.days.filter(d => f(d) !== null && f(d) !== undefined).map(d => ({ t0: sec(d.date), t1: sec(d.date) + DAY, v, text: `${f(d)}%` })) : []); // 預報那幾天的機率，寫在圖上那條虛線（v）下面
  const kp = num(n.kp, v => fix(v, 2)), pr = num(n.protons, v => sig(v, 2)), ws = num(n.windSpeed, v => String(Math.round(v))), kpAt = n.kp.dataTime ? `${T.dot}${T.wx.kpBin(`${n.kp.dataTime.slice(11, 16)} UTC`)}` : ''; // Kp 是三小時一格，寫明是哪一格
  const panels = [ // 順序跟 NOAA 自己的總覽圖一樣：X 光、質子、Kp，再加太陽風。tag 是鏡頭畫面上小面板用的短說法（列名已經說了是哪一種），完整的寫在提示與太空天氣分頁
    { short: T.wx.short[0], title: T.wx.xray, now: n.xray.flareClass ?? '—', state: T.wx.r(Rb), tag: T.wx.rS(Rb), ev: Rb >= 1, value: n.xray.value === null ? '—' : `${n.xray.flareClass}${T.dot}${sig(n.xray.value, 2)} W/m²${T.dot}${T.wx.r(Rb)}`, brief: n.xray.value === null ? '—' : `${n.xray.flareClass}${T.dot}${T.wx.r(Rb)}`, tiny: n.xray.value === null ? '—' : `${n.xray.flareClass}${T.dot}${T.wx.rS(Rb)}`, fc: days(d => d.rMinorPct, 1e-5),
      log: true, min: 1e-8, max: 1e-3, ticks: tk([1e-7, ''], [1e-6, 'C'], [1e-5, ''], [1e-4, 'X']), series: h.xray, refs: [{ v: 1e-5, label: T.wx.ref.r, short: T.wx.refS.r }], fmt: v => `${flare(v)}${T.dot}${sig(v, 2)} W/m²` },
    { short: T.wx.short[1], title: T.wx.protons, now: n.protons.value === null ? pr : `${pr} ${T.wx.pfu}`, state: T.wx.s(St), tag: T.wx.sS(St), ev: St >= 1, value: `${pr} ${T.wx.pfu}${T.dot}${T.wx.s(St)}`, tiny: `${pr} ${T.wx.pfu}${T.dot}${T.wx.sS(St)}`, fc: days(d => d.sPct, 10),
      log: true, min: .1, max: 1000, ticks: tk([1, '1'], [10, ''], [100, '100']), series: h.protons, refs: [{ v: 10, label: T.wx.ref.s, short: T.wx.refS.s }], fmt: v => `${sig(v, 2)} ${T.wx.pfu}` },
    { short: T.wx.short[2], title: T.wx.kp, now: kp, state: T.wx.g(G), tag: T.wx.gS(G), ev: G >= 1, value: `${kp}${T.wx.kpOf}${kpAt}${T.dot}${T.wx.g(G)}`, brief: `${kp}${T.wx.kpOf}${T.dot}${T.wx.g(G)}`, tiny: `${kp}${T.dot}${T.wx.gS(G)}`,
      min: 0, max: 9, ticks: tk([0, '0'], [3, '3'], [6, '6'], [9, '9']), series: h.kp, ghost, fc: ghost.t[0] - lastKp > 2 * H3 ? [{ t0: lastKp + H3, t1: ghost.t[0], v: 5, text: T.wx.kpGap(new Date((lastKp + H3) * 1000).toISOString().slice(5, 10)), gap: true }] : [], bars: H3, // NOAA 有時候沒有給當天的 Kp 預報（12-28 02:43 UTC 抓的那一份就沒有）：中間空著的那一段寫明，才不會看成壞掉
      hot: 5, refs: [{ v: 5, label: T.wx.ref.g, short: T.wx.refS.g }], fmt: v => fix(v, 2) },
    { short: T.wx.short[3], title: T.wx.wind, now: ws, state: T.wx.kms, ev: false, brief: `${ws} ${T.wx.kms}`, value: `${ws} ${T.wx.kms}${n.bz.value === null ? '' : `${T.dot}${T.wx.bz(fix(n.bz.value, 1), n.bz.value < 0, n.windDensity.value === null ? '—' : sig(n.windDensity.value, 2))}`}`,
      min: 200, max: Math.max(800, Math.ceil(Math.max(0, ...h.windSpeed.v) / 100) * 100), ticks: tk([300, '300'], [500, '500'], [700, '700']), series: h.windSpeed, fmt: v => `${Math.round(v)} ${T.wx.kms}` },
  ];
  const ticks = []; for (let d = Math.ceil(t0 / DAY) * DAY; d < t1; d += DAY) ticks.push({ t: d, label: new Date(d * 1000).toISOString().slice(5, 10) });
  WX = { latest, t0, t1, panels, ticks, fc: fc ?? null, fcFrom: fc ? Math.min(ghost.t[0] ?? Infinity, Math.max(sec(fc.days[0].date), latest)) : null, auroraT: w.aurora ? sec(w.aurora.forecastTime) : null };
  const p = v => (v === null ? '—' : `${v}%`);
  const table = fc ? `<table id="fc"><caption>${esc(T.wx.fcCap(hm(fc.issuedTime)))}</caption><thead><tr><th>${esc(T.wx.fcDate)}</th><th class="num">${esc(T.wx.fcR12)}</th><th class="num">${esc(T.wx.fcR3)}</th><th class="num">${esc(T.wx.fcS1)}</th><th class="num">${esc(T.wx.fcG)}</th></tr></thead><tbody>${fc.days.map(d =>
    `<tr data-d="${esc(d.date)}"><td class="num">${esc(d.date.slice(5))}</td><td class="num">${p(d.rMinorPct)}</td><td class="num">${p(d.rMajorPct)}</td><td class="num">${p(d.sPct)}</td><td class="num">${d.gScale ? `G${d.gScale}` : esc(T.wx.none)}</td></tr>`).join('')}</tbody></table>` : '';
  $('wxs').innerHTML = latest ? `<div class="h"><b id="wxH"></b><span id="wxAge"></span></div>${panels.map(x => `<span class="k">${esc(x.short)}</span><span class="n">${esc(x.now)}</span><span class="s${x.ev ? ' ev' : ''}" title="${esc(x.state)}">${esc(x.tag ?? x.state)}</span>`).join('')}` : `<div class="h"><b>${esc(T.wx.noData)}</b></div>`;
  $('wx').innerHTML = latest ? `<div class="wxgrid"><div id="wxPlot" class="plot"></div><div id="wxPlot2" class="plot"></div><div class="wxside"><div class="fcbox">${table}</div><p class="why" id="wxFx"></p><p class="why wxmore">${esc(T.wx.fxNote)}${esc(T.gap)}${esc(T.wx.pfuIs)}</p></div></div>` : `<p class="why">${esc(T.wx.noData)}</p>`; // 標題與「最新一筆是幾點」寫在圖例那一列（wxKeys）
  world?.setAurora(w.aurora); world?.setLabels({ iss: T.chips.iss, saa: T.wx.saa, approx: T.chips.approx }); renderFx(); $('mapBtn').setAttribute('aria-label', `${T.wx.mapBtn}${T.colon}${T.wx.mapKey}`); $('mapBtn').title = T.wx.mapBtn; $('mapKey').textContent = T.wx.mapKey; wxAge = ''; aurOn = null; wxCharts = []; if (S.result && S.tab === 'wx') renderChart(); else tickWx(); // 正在看這一頁：圖例那一列與圖都要重畫
}
function renderFx() { // 「對樣品」那一句：劑量率跟著樣品放在哪裡走（艙外比艙內高）
  const el = $('wxFx'); if (!el) return; const St = spaceWeather(env).now.scales.S.value ?? 0, r = S.result, q = r ? r.environment.doseRatePerDay : env.cabin.dosePerDay;
  el.textContent = St >= 1 ? T.wx.fxStorm(St) : T.wx.fxQuiet(T.wx.fxWhere[r ? r.plan.where : 'cabin'], sig(q.value, 3));
}
const wxKeys = () => (WX?.latest ? `<span id="wxAt">${esc(T.wx.at(hm(new Date(WX.latest * 1000).toISOString()), ago(Date.now() / 1000 - WX.latest)))}</span><span class="key"><i class="tri"></i>${esc(T.wx.keyNow)}</span>${WX.fcFrom === null ? '' : `<span class="key"><i class="shade"></i>${esc(T.wx.keyFc)}</span>`}` : ''); // 太空天氣那一頁寫在圖例那一列的東西
function drawWx() { // 太空天氣那一頁的圖：那一頁顯示出來才畫。左右兩欄的版面排成兩組、各兩張，跟其他分頁的圖一樣高；手機一組四張
  const host = $('wxPlot'), host2 = $('wxPlot2'); if (!host || !WX?.latest || $('wx').hidden) return;
  const two = getComputedStyle(host2).display !== 'none', pc = v => (v === null || v === undefined ? '—' : `${v}%`);
  const near = (q, t, half) => { let b = -1, bd = Infinity; q?.t.forEach((x, i) => { const d = Math.abs(x + half - t); if (d < bd) { bd = d; b = i; } }); return b < 0 ? null : { d: bd, v: q.v[b], t: q.t[b] }; };
  const note = (p, q, fcst) => { const a = new Date(q.t * 1000).getUTCHours(), s = [p.bars ? T.wx.kpSpan(a, a + p.bars / 3600) : '', fcst ? T.wx.fcTag : ''].filter(Boolean).join(T.comma); return s && esc(T.paren(s)); }; // Kp 是哪三個小時、是不是預報
  const fcDay = t => (WX.fc && WX.fcFrom !== null && t >= WX.fcFrom ? WX.fc.days.find(d => { const s = utcMs(d.date) / 1000; return t >= s && t < s + DAY; }) : null);
  const tip = t => { const d = fcDay(t); return `${esc(hm(new Date(t * 1000).toISOString()))}${WX.panels.map(p => { const half = (p.bars ?? 0) / 2, a = near(p.series, t, half), g = near(p.ghost, t, half), fcst = !!g && (!a || g.d < a.d), q = fcst ? g : a;
      return `<br>${esc(p.short)} ${q && q.d <= Math.max(1800, half) ? `<b>${esc(p.fmt(q.v))}</b>${note(p, q, fcst)}` : esc(p.fc?.find(d => d.gap && t >= d.t0 && t < d.t1)?.text ?? '—')}`; }).join('')}${d ? T.wx.fcTip(d.date.slice(5), pc(d.rMinorPct), pc(d.rMajorPct), pc(d.sPct), d.gScale ? `G${d.gScale}` : T.wx.none).map((x, i) => `<br>${i ? '' : '<br>'}${esc(x)}`).join('') : ''}`; };
  const make = (el, panels, aria) => stackChart(el, { t0: WX.t0, t1: WX.t1, ticks: WX.ticks, panels, fcFrom: WX.fcFrom, avoid: viewT(), r: T.wx.refW, aria, tip, room: $('time'), ph: two ? 38 : 44 });
  if (!two) host2.innerHTML = '';
  wxCharts = two ? [make(host, WX.panels.slice(0, 2), T.wx.aria), make(host2, WX.panels.slice(2), WX.panels.slice(2).map(p => p.title).join(T.dot))] : [make(host, WX.panels, T.wx.aria)];
  for (const c of wxCharts) c.cursor(viewT()); wxDrawn = Date.now(); wxDrawnT = viewT();
}
function tickWx() { // 跟著時間走的部分：資料多舊、圖上的游標、預報表是哪一天、極光畫不畫
  if (!WX?.latest || !S.t0) return; const t = viewT(), age = Date.now() / 1000 - WX.latest, old = age > DAY, iso = x => new Date(x * 1000).toISOString();
  const txt = `${old ? T.wx.hOld(Math.floor(age / DAY)) : T.wx.h}|${T.wx.noaa(ago(age))}|${T.wx.at(hm(iso(WX.latest)), ago(age))}`;
  if (txt !== wxAge) { wxAge = txt; const [a, b, c] = txt.split('|'); $('wxH').textContent = a; $('wxAge').textContent = b; $('wxAge').className = old ? 'old' : ''; const at = $('wxAt'); if (at) at.textContent = c; } // wxAt 在圖例那一列，只有在看太空天氣那一頁時才有
  const idle = Date.now() - wxDrawn, inR = x => x >= WX.t0 && x <= WX.t1, far = (inR(t) || inR(wxDrawnT)) && Math.abs(t - wxDrawnT) > (WX.t1 - WX.t0) / 80; // 圖裡的字（機率、虛線的說明）是照畫的那一刻的游標位置排的：游標走遠了（圖寬的 1/80）就重畫，字才會繼續讓開。正在看提示的時候不重畫；開著不動半小時也重畫一次
  if (wxCharts.length && !$('wx').hidden && (idle > 18e5 || (far && idle > 500 && !$('wx').querySelector('.tip:not([hidden])')))) drawWx();
  for (const c of wxCharts) c.cursor(t);
  const day = iso(t).slice(0, 10); for (const tr of $('wx').querySelectorAll('#fc tbody tr')) tr.classList.toggle('now', tr.dataset.d === day);
  const on = WX.auroraT !== null && Math.abs(t - WX.auroraT) <= 5400; if (on !== aurOn) { aurOn = on; $('mapKey').textContent = `${T.wx.mapKey}${WX.auroraT === null ? '' : (on ? T.wx.auroraOn : T.wx.auroraOff)(hm(iso(WX.auroraT)))}`; }
}
// 換上比較新的環境資料：地圖、天氣、畫面馬上換；太空站的軌道根數變了才需要重算
function adoptEnv(next) {
  const orbit = next.orbit.epoch.value !== env.orbit.epoch.value;
  env = next; raw = { ...raw, env: JSON.parse(JSON.stringify(next)) }; board?.reset(raw); ahead = { from: 0, until: 0 }; stage?.setEnv(env); world?.setEnv(env); steady(() => { renderWx(); moved(true); if (!orbit && S.result) renderEnv(); });
  if (!orbit) return null;
  cache.clear(); queue.length = 0;
  if (alive()) { pool.tell({ init: raw }); for (const [id, p] of others) pool.tell({ addProduct: { id, json: p.json } }); } // init 會把候選配方清掉：一起重送，不然之後算出來的其實是原廠的
  if (S.base) S.base.result = null; return recompute();
}
const msgText = () => (S.msg ? { wait: () => T.refreshing, ok: n => T.refreshOk(n), some: (n, m) => T.refreshSome(n, m), no: () => T.refreshNo, same: () => T.refreshSame }[S.msg[0]](...S.msg.slice(1)) : ''); // 存的是代號，換語言時跟著換
let pulling = false;
async function pull() { // 直接跟 NOAA、CelesTrak 拿最新的：訪客的瀏覽器自己去抓（本機與一般網站都可以；claude.ai 的連結裡連不到）
  if (pulling) return; pulling = true;
  try {
    const got = await refresh(env, url => fetch(url, { signal: AbortSignal.timeout(20000) })), n = Object.values(got.live).filter(Boolean).length, bad = got.errors.length;
    S.msg = got.env !== env ? (bad ? ['some', n, bad] : ['ok', n]) : bad ? ['no'] : ['same'];
    if (got.env !== env) await adoptEnv(got.env); if (S.result) renderEnv();
  } finally { pulling = false; }
}
async function fromDb() { // 線上版連不到外面：改讀這一頁自己的資料庫，裡面是擁有者那邊寫進來的 NOAA 最新資料（live/env 的 json 欄位是整份環境資料的 JSON 字串）
  let db = null; try { db = await window.claude?.use?.('db'); } catch { /* 沒有就用隨附的快照 */ } if (!db) return;
  db.doc('live/env').onSnapshot(snap => {
    try { const d = snap.exists ? snap.data() : null; if (typeof d?.json !== 'string') return; const next = loadEnv(JSON.parse(d.json)); if (utcMs(next.fetchedAt) > utcMs(env.fetchedAt)) adoptEnv(next); }
    catch (err) { console.warn('資料庫裡的環境資料不合格式，沒有採用', err); }
  }, () => {});
}

// ── 左邊：畫面 ──
let whereTok = 0;
let whereGo = null; // 正在切去哪裡（還沒到）。拿它比，不然遮罩那 260 毫秒之間再點一次會被當成「已經在那裡了」
async function showWhere() {
  if (!stage) return; const want = S.plan.where === 'outside' ? 'outside' : 'inside'; if ((whereGo ?? stage.mode) === want) return;
  const my = ++whereTok; whereGo = want; const veil = $('veil'); veil.classList.add('on'); await new Promise(r => setTimeout(r, CALM ? 0 : 260));
  if (my !== whereTok) return; // 這段期間又換了一次：那一次會接手（遮罩留著給它）
  try { await stage.show(want, S.plan.finish); } finally { if (my === whereTok) { whereGo = null; veil.classList.remove('on'); } }
}
const vialTags = () => S.cands.map((c, i) => ({ text: (c.label.en || `CANDIDATE ${i + 1}`).toUpperCase(), sub: c.spec.unitsPerMl === null ? `${sig(c.spec.mgPerMl, 3)} mg/mL` : `${sig(c.spec.unitsPerMl, 3)} U/mL` })); // 瓶子上的標籤：候選配方的名字與濃度（實物標籤是英文的）
function tipVial(i, x, y) {
  const el = $('vtip'), c = i == null ? null : S.cands[i]; if (!c) { el.hidden = true; return; }
  const b = $('stage').getBoundingClientRect(); el.innerHTML = `<b>${esc(L(c.label))}</b><br>${esc(i === S.pick ? T.candNow : T.clickCand)}`;
  el.hidden = false; el.style.left = `${Math.max(4, Math.min(x - b.left + 14, b.width - el.offsetWidth - 4))}px`; el.style.top = `${Math.min(y - b.top + 16, b.height - el.offsetHeight - 4)}px`;
}
const PLACE_DATA = ['iss', 'modules', 'field', 'budget', 'trip', 'ops', 'ride', 'power', 'safety']; // 實驗室看板要的資料
const getJson = async n => { const res = await fetch(new URL(`../data/${n}.json`, import.meta.url)); if (!res.ok) throw new Error(`${n}.json ${res.status}`); return res.json(); };
async function bootStage() {
  const box = $('busy'); box.hidden = false; box.textContent = T.loadingStation;
  try {
    const [{ createStage }, { placesOf }, modules, iss] = await Promise.all([import('./stage.js'), import('./places.js'), getJson('modules'), getJson('iss')]);
    const racks = placesOf(iss, modules).map(p => ({ module: p.module, id: p.id, code: p.code, point: p.point, normal: p.normal, width: p.width, height: p.height })); // 每一格機架位的靶面：沒有它，模型裡一整片的機架面點不出是哪一格
    stage = await createStage($('gl'), { env, modules, racks, onHover: tipVial, onState: s => { box.hidden = !s.loading; box.textContent = T.loading; },
      onPick: i => { if (i !== S.pick) useCand(i); }, onInsidePick: h => board?.pick(h), onInsideHover: (h, x, y) => board?.hover(h, x, y) });
    box.hidden = true; stage.setSamples(vialTags()); stage.run(S.view === '3d'); reframe(); moved(true); await showWhere(); moved(true); // 載的時候使用者可能已經切回任務那一頁：那就先不畫
    bootBoard(modules, iss).then(() => { if (S.view === '3d') aimWatch(true); }).catch(err => console.error('實驗室的看板開不起來', err));
    if (!matchMedia('(pointer: coarse)').matches) setTimeout(() => stage.preload().catch(() => {}), 1200); // 桌機：先在背景把艙外載好
  } catch (err) { console.error(err); box.hidden = false; box.textContent = T.noGl; }
}

// 實驗室的看板：太空站裡點到的地方都可以放實驗，很多個一起算（board.js）
async function bootBoard(modules, iss) {
  const [{ createBoard }, { loadField }, fj, budget, opsJson, powerJson, safetyJson, priorartJson] = await Promise.all([import('./board.js'), import('./field.js'), getJson('field'), getJson('budget'), getJson('ops'), getJson('power'), getJson('safety'), getJson('priorart')]);
  // 上行與回程的資料開頁就載了（start），背景執行緒建起來時就有。以前在這裡才補進 raw、再送一次 init：init 會把 worker 裡的候選配方清掉，之後算候選配方 B、C 會丟「沒有這個配方」
  board = createBoard({ stage, raw, field: loadField(fj), iss, modules, budget, trip, ride, ops: opsJson, power: powerJson, safety: safetyJson, priorart: priorartJson, ctx: { T: () => T, L, esc, badge: mark, gapTag, gapKey, leftGap,
          tint: (c, r) => { const b = c?.cand ?? c, prov = b?.provenance; if (!prov) return null; const sp = spectrum(lambdaOfResult({ limitingAxis: r?.limitingAxis ?? null, provenance: prov, built: b }).lambda); return sp.pct === null ? null : sp; }, // 每一列的顏色：越靠實際量測越紅
    seen, judge: e => judge(e.result, e.cand?.cand ?? null), verdictText, cands: () => S.cands, pick: () => S.pick, plan: () => S.plan, canon, keyOf,
    setWhere: w => { if ((w === 'outside') !== (S.plan.where === 'outside')) setPlan({ where: w }); } } });
  if (new URLSearchParams(location.search).has('debug')) window.__lab = { stage, board }; // 測試用：網址加 ?debug 才掛出來
}

// 艙外的樣品座要讓開疊在畫面上的面板（左上角的時間與位置、右上角的地圖與天氣），落在剩下那一塊的中央
function reframe() {
  if (!stage) return; const c = $('gl').getBoundingClientRect(), side = $('side').getBoundingClientRect(), pos = $('pos').getBoundingClientRect(), y1 = c.height - 34; // 34：樣品座離畫面底邊至少這麼遠
  const x1 = side.left - c.left - 8, over = getComputedStyle($('ovs')).position === 'absolute' && x1 > 160; // 手機上面板排在畫面下面（左邊剩不到 160 像素時也一樣）
  stage.setFrame(over ? { x0: 0, x1, y0: pos.bottom - c.top, y1, sideBottom: side.bottom - c.top, posRight: pos.right - c.left } : { lift: true, y1 });
}

// ── 時間軸上的圖 ──
function chartOf(tab) { // 某一個分頁的圖要畫什麼、圖例寫什麼（還沒畫上去）
  const r = S.result, b = baseDiffers() ? S.base.result : null, keys = [];
  const key = (c, label, cls = '') => keys.push(`<span class="key"><i class="${cls}" style="--c:${c}"></i>${esc(label)}</span>`);
  const yLin = (lo, hi, u = '') => { const [a, z, st] = nice(lo, hi, 4), ticks = []; for (let v = a; v <= z + st * 1e-6; v += st) ticks.push({ v, label: minus(+v.toFixed(4)) + u }); return { min: a, max: z, ticks }; };
  const end = Math.max(TL.endDay(r), b ? TL.endDay(b) : 0), dayTicks = []; for (let st = nice(0, end, 6)[2], v = 0; v <= end + 1e-9; v += st) dayTicks.push({ v, label: String(+v.toFixed(2)) }); // 橫軸到最後一點：有回程時是交到手上那一刻
  const xDays = { min: 0, max: end, ticks: dayTicks, title: r.uplink ? T.daysUpT : T.daysT }, at = (x, d) => TL.nearest(x.t, d), bands = tripBands(r); // 格子不等距：找最近的那一格要二分找，不能拿第一格的寬度去除
  const tripKey = () => { if (bands.length) key('#191919', T.tripKey(!!r.uplink, !!r.returnTrip), 'box'); }; // 灰底那兩段是什麼
  const who = (x, label, v) => (v === null || v === undefined ? '' : `<b>${v}</b> ${esc(label)}<br>`);
  let cfg = null, note = null;
  if (tab === 'day1') {
    const hours = x => x.firstDay.tS.map(s => s / 3600), all = [...r.firstDay.tempC, ...(b ? b.firstDay.tempC : []), FREEZE], out = r.plan.where === 'outside';
    const bands = out ? runs(r.firstDay.sunlit.map(v => v < .5)).map(([i, j]) => [r.firstDay.tS[i] / 3600, r.firstDay.tS[j] / 3600]) : [], marks = runs(r.firstDay.inSAA).map(([i]) => r.firstDay.tS[i] / 3600);
    key(COL.cur, `${T.cur}${T.colon}${T.drugTemp}`); if (b) key(COL.base, T.base); if (bands.length) key('#191919', T.eclipse, 'box'); if (marks.length) key('', T.saaPass, 'tick'); key(COL.ice, `${T.freezeLine} ${fix(FREEZE, 2)} °C`, 'dash');
    cfg = { x: { min: 0, max: 24, ticks: [0, 3, 6, 9, 12, 15, 18, 21, 24].map(v => ({ v, label: String(v) })), title: r.uplink ? T.hoursOrbitT : T.hoursT }, y: { ...yLin(Math.min(...all) - 1, Math.max(...all) + 1), title: '°C' }, bands, marks,
      series: [...(b ? [{ color: COL.base, xs: hours(b), ys: b.firstDay.tempC, width: 1.6 }] : []), { color: COL.cur, xs: hours(r), ys: r.firstDay.tempC }],
      refs: [{ y: FREEZE, color: COL.ice }], onPick: x => scrub(oS(r) + x * 3600), // 這張的橫軸是進到在軌之後幾小時
      tip: x => { const i = Math.min(r.firstDay.tS.length - 1, Math.round(x * 60)); return `${who(r, T.cur, `${fix(r.firstDay.tempC[i], 1)} °C`)}${b ? who(b, T.base, `${fix(b.firstDay.tempC[i], 1)} °C`) : ''}${esc((r.uplink ? T.afterOrbit : T.after)(dur(x * 3600)))}${out ? ` · ${esc(r.firstDay.sunlit[i] > .5 ? T.chips.sun : T.chips.shade)}` : ''}`; } };
  } else if (tab === 'temp') {
    const all = [...r.tempC.min, ...r.tempC.max, ...(b ? b.tempC.mean : []), FREEZE];
    key(COL.cur, `${T.cur}${T.colon}${T.meanLine}`); key(COL.cur, T.meanBand, 'box'); if (b) key(COL.base, T.base); key(COL.ice, `${T.freezeLine} ${fix(FREEZE, 2)} °C`, 'dash'); tripKey();
    cfg = { x: xDays, y: { ...yLin(Math.min(...all) - 1, Math.max(...all) + 1), title: '°C' }, bands, onPick: x => scrub(x * DAY),
      series: [{ color: COL.cur, xs: r.t, ys: r.tempC.max, fillTo: r.tempC.min }, ...(b ? [{ color: COL.base, xs: b.t, ys: b.tempC.mean, width: 1.6 }] : []), { color: COL.cur, xs: r.t, ys: r.tempC.mean }],
      refs: [{ y: FREEZE, color: COL.ice }],
      tip: x => { const i = at(r, x); return `${who(r, T.cur, `${fix(r.tempC.mean[i], 1)} °C`)}${esc(`${fix(r.tempC.min[i], 1)}${T.to}${fix(r.tempC.max[i], 1)} °C`)}<br>${b ? who(b, T.base, x <= TL.endDay(b) ? `${fix(b.tempC.mean[at(b, x)], 1)} °C` : null) : ''}${esc(T.dayN(+x.toFixed(1)))}`; } };
  } else if (tab === 'left') {
    const fr = TL.fineSeries(r), fb = b ? TL.fineSeries(b) : null, all = [...fr.left, ...(fb ? fb.left : [])].filter(v => v !== null);
    if (fr.left.some(v => v !== null)) {
      const ice = iceDay(r), bIce = b ? iceDay(b) : Infinity; // 結冰過就不能用，所以結冰的設計整張圖換成一句話：結冰幾乎都發生在第一天，線短到看不見，看起來像圖壞了。基準結冰的時候不畫基準那條線：它會貼在 100%，看起來反而比較好
      if (ice < Infinity) { const s = iceSay(r); note = `<b style="color:var(--ink)">${esc(s.text)}</b>${T.gap}${esc(T.iceNoChart(T.tabs[s.where === 'orbit' && s.rel < 1 ? 'day1' : 'temp']))}`; } // 在軌第一天結冰才叫人看第一天那張
      else {
        key(COL.cur, T.cur); if (bIce < Infinity) keys.push(`<span class="key">${esc(`${T.base}${T.colon}${T.frozen}`)}</span>`); else if (fb && fb.left.some(v => v !== null)) key(COL.base, T.base); key(COL.crit, T.limitLine(product.limitPct), 'dash'); tripKey();
        cfg = { x: xDays, y: { ...yLin(Math.max(0, Math.min(...all, product.limitPct) - .5), 100, '%'), title: T.leftAxis }, bands, onPick: x => scrub(x * DAY),
          series: [...(fb && bIce === Infinity ? [{ color: COL.base, xs: fb.t, ys: fb.left, width: 1.6 }] : []), { color: COL.cur, xs: fr.t, ys: fr.left }], refs: [{ y: product.limitPct, color: COL.crit }],
          tip: x => { const v = TL.at(fr.t, fr.left, x), w = fb && x <= TL.endDay(b) ? TL.at(fb.t, fb.left, x) : null; return `${who(r, T.cur, v === null ? null : `${v.toFixed(2)}%`)}${who(b, T.base, x >= bIce ? T.frozen : w === null ? null : `${w.toFixed(2)}%`)}${esc(T.dayN(+x.toFixed(1)))}`; } };
      }
    } else note = `${esc(T.cLeft + T.colon)}${gapTag(leftGap(r.final))}`;
  } else {
    const fr = TL.fineSeries(r), fb = b ? TL.fineSeries(b) : null, ser = { radiation: 'rad', temperature: 'heat' }, lines = [['radiation', COL.rad], ['temperature', COL.heat]].filter(([a]) => fr[ser[a]].some(v => v !== null));
    if (lines.length) {
      const top = Math.max(...lines.flatMap(([a]) => [...fr[ser[a]], ...(fb ? fb[ser[a]] : [])]).filter(v => v !== null)) > 1 ? 10 : 1, ice = r.events.filter(e => e.type === 'freeze').map(e => e.tDays);
      for (const [a, c] of lines) key(c, axisShort(a)); key(COL.crit, T.fullLine, 'dash'); if (b) keys.push(`<span class="key">${esc(T.dashBase)}</span>`); if (ice.length) key('', `${T.frozen}`, 'tick'); tripKey();
      const gaps = axesGap(r.final, r.final.unknownAxes); if (gaps) keys.push(`<span class="key">${esc(T.unknownAx(gaps))}</span>`);
      cfg = { x: xDays, y: { min: 1e-6, max: top, log: true, title: T.pctAllow, ticks: [1e-6, 1e-4, 1e-2, 1, ...(top > 1 ? [10] : [])].map(v => ({ v, label: `${sig(v * 100, 1)}%` })) }, marks: ice, bands, onPick: x => scrub(x * DAY),
        series: lines.flatMap(([a, c]) => [...(fb && fb[ser[a]].some(v => v !== null) ? [{ color: c, xs: fb.t, ys: fb[ser[a]], width: 1.4, dash: '4 3' }] : []), { color: c, xs: fr.t, ys: fr[ser[a]], label: axisShort(a) }]),
        refs: [{ y: 1, color: COL.crit }],
        tip: x => `${lines.map(([a]) => { const v = TL.at(fr.t, fr[ser[a]], x); return who(r, axisShort(a), v === null ? null : pct(v)); }).join('')}${esc(T.dayN(+x.toFixed(1)))}` };
    }
  }
  return { cfg, keys: keys.join(''), note };
}
function renderChart() {
  const r = S.result; if (!r) return; const host = $('chart'), leg = $('legend'), wx = S.tab === 'wx';
  $('wx').hidden = !wx; host.hidden = wx; const desk = DESK.matches;
  const all = Object.keys(T.tabs).map(k => [k, k === 'wx' ? { cfg: null, keys: wxKeys(), note: null } : chartOf(k)]), { cfg, keys, note } = all.find(([k]) => k === S.tab)[1];
  leg.style.minHeight = ''; let tall = 0; for (const [k, c] of all) { if (k === 'wx' && !desk) continue; leg.innerHTML = c.keys; tall = Math.max(tall, leg.offsetHeight); } leg.innerHTML = keys; leg.style.minHeight = `${tall}px`; // 圖例先留好這幾個分頁裡最高的那個高度：不然切分頁時圖例從一行變兩行，分頁那一列會被推上推下
  if (wx) { chart = null; wxAge = ''; drawWx(); tickWx(); return; } // 一般的圖留在原地（桌機藏起來照樣佔位置：整塊高度不變）
  if (!cfg) { chart = null; host.innerHTML = `<p class="why" style="padding:18px 4px;font-size:13.5px">${note ?? esc(T.noSeries)}</p>`; return; }
  cfg.h = desk ? 166 : 150; cfg.aria = `${T.tabs[S.tab]}${T.colon}${planName(r.plan)}`; chart = timeChart(host, cfg); chart.cursor(chartX());
}

// ── 三步流程 ──
// 右欄一次只露一個步驟（第 0 步是開場）。左邊的實驗室畫面一直都在，但播放條與圖表只在看報告時出現：
// 前兩步要先好上手，畫面上能按的東西越少越好。
const stepBlocks = () => [...$('panel').children].filter(el => el.dataset.step !== undefined);
function renderSteps() {
  $('steps').setAttribute('aria-label', T.stepsAria);
  $('steps').firstElementChild.innerHTML = T.stepNames.map((name, i) => {
    const n = i + 1, cls = n === S.step ? 'on' : n < S.step ? 'done' : '';
    return `${i ? '<li class="sep" aria-hidden="true"></li>' : ''}<li class="${cls}"${n === S.step ? ' aria-current="step"' : ''}><button type="button" data-go="${n}"><b>${n < S.step ? '✓' : n}</b>${esc(name)}</button></li>`;
  }).join('');
}
function setStep(n, focus = true) {
  S.step = Math.min(3, Math.max(0, n));
  document.body.dataset.step = S.step;
  for (const el of stepBlocks()) el.hidden = el.dataset.step !== String(S.step) || el.dataset.empty === '1'; // 沒有內容的區塊（data-empty）到了它那一步也不開
  $('time').hidden = S.step !== 3; $('more').hidden = true; requestAnimationFrame(moreNow);
  renderSteps();
  if (S.step === 3) { renderChart(); reframe(); }
  $('panel').scrollTop = 0;
  const head = stepBlocks().find(el => !el.hidden)?.querySelector('h2');
  if (focus && head) { head.tabIndex = -1; head.focus({ preventScroll: true }); } // 鍵盤與螢幕報讀：換步驟時焦點跟著走到這一步的標題
}

// ── 第一屏：這一趟的每一段（可以直接改）＋結果表 ──
// 預設是不控溫的上行與回程（每一段用規格範圍的上限，最壞情況），使用者在表裡改運法與時數。3D 收在另一個分頁，第一次打開才載
const UP_LEGS = [['ground', 'groundHours'], ['pad', 'padHours'], ['ascent', 'ascentHours'], ['stow', 'stowHours']], BACK_LEGS = [['flight', 'flightHours'], ['ground', 'deliveryHours']];
const UP_MAX = { groundHours: 720, padHours: 720, ascentHours: 240, stowHours: 720 }, BACK_MAX = { flightHours: 240, deliveryHours: 720 }; // 跟 plan.js 的 UP_HOURS、HOURS 同一組（plan.js 沒有匯出；test/timeline.test.mjs 釘住上限收、上限＋1 擋）
const upDefault = (mode = 'ambient') => ({ mode, ...Object.fromEntries(UP_LEGS.map(([, k]) => [k, ride[k].value])) }); // ride.json 四段的預設時數
const backDefault = (mode = 'ambient') => ({ mode, ...Object.fromEntries(BACK_LEGS.map(([, k]) => [k, trip[k].value])) }); // trip.json 兩段的預設時數
let upKeep = null, backKeep = null; // 選「不算」之前填的時數：再選回來時照用
function legTempOf(r, g) { // 這一段的溫度：艙外與自己量的溫度紀錄整段會變，寫最低到最高；其餘照運法或環境的固定溫度
  return g.kind === 'orbit' && (r.plan.where === 'outside' || r.plan.tempProfile) ? legTemp(r, { ...g, tempC: null }) : legTemp(r, g);
}
function renderMission() {
  const box = $('legs'); if (!box || !ride || !trip || !S.plan) return;
  const p = S.plan, r = S.result, legs = new Map(r ? missionLegs(r).map(g => [g.id, g]) : []), live = !!r && legLive(r), gap = () => gapTag(leftGap(r.final)); // leftGap 只在算不出剩餘含量時才有東西可讀
  const ice = r && iced(r) ? iceAt(r) ?? Infinity : Infinity; // 結冰那一刻之後的剩餘含量只是照液態的算法往下算，不當成結果（跟摘要一樣）：那一段寫「結冰」，之後每一段寫「結冰過」
  const calc = id => { const g = legs.get(id); if (!g) return '<td class="num c">…</td>'.repeat(3); // 這一段還在算（剛改成有這一段）
    const t = `<td class="num c">${esc(legTempOf(r, g))}</td>`;
    if (ice <= g.toDays) { const w = ice >= g.fromDays ? T.frozen : T.wasFrozen; return `${t}<td class="num c">—</td><td class="num c"><b>${esc(w)}</b></td>`; }
    return `${t}<td class="num c">${live ? esc(fix(g.lostPct, 2)) : gap()}</td><td class="num c">${live ? esc(legLeft(r, g)) : gap()}</td>`; };
  const num = (k, v, max, u, name, step = 'any') => `<input type="number" data-k="${k}" min="1" max="${max}" step="${step}" value="${+v}" aria-label="${esc(`${name}${T.colon}${T.cHow}${T.paren(u)}`)}"> ${esc(u)}`; // 讀螢幕的人聽得到是哪一段
  const sel = (k, opts, v, label) => `<select data-k="${k}" aria-label="${esc(label)}">${opts.map(([x, t]) => `<option value="${x}"${x === v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const grp = (name, control) => `<tr class="grp"><th colspan="5">${esc(name)}${control}</th></tr>`;
  const modes = m => [['', T.legNone], ...Object.keys(m).map(k => [k, L(m[k].name)])], U = p.uplink, B = p.returnTrip, rows = [];
  rows.push(grp(T.legUp, sel('up', modes(ride.modes), U?.mode ?? '', T.cardUplink)));
  if (U) for (const [leg, k] of UP_LEGS) rows.push(`<tr><td>${esc(L(LEG_NAMES.up[leg]))}</td><td class="how">${num(k, U[k] ?? ride[k].value, UP_MAX[k], T.hourU, L(LEG_NAMES.up[leg]))}</td>${calc(`up-${leg}`)}</tr>`);
  else rows.push(`<tr class="off"><td colspan="5">${esc(T.upNone)}</td></tr>`);
  rows.push(grp(T.legOrbit, sel('where', ['cabin', 'cold', 'outside'].map(w => [w, T.wh[w]]), p.where, T.where)));
  rows.push(`<tr><td>${esc(L(LEG_NAMES.orbit))}</td><td class="how">${num('days', p.days, 1095, T.dayU, L(LEG_NAMES.orbit), '1')}</td>${calc('orbit')}</tr>`);
  rows.push(grp(T.legBack, sel('back', modes(trip.modes), B?.mode ?? '', T.cardReturn)));
  if (B) for (const [leg, k] of BACK_LEGS) rows.push(`<tr><td>${esc(L(LEG_NAMES.back[leg]))}</td><td class="how">${num(k, B[k] ?? trip[k].value, BACK_MAX[k], T.hourU, L(LEG_NAMES.back[leg]))}</td>${calc(`back-${leg}`)}</tr>`);
  else rows.push(`<tr class="off"><td colspan="5">${esc(T.retNone)}</td></tr>`);
  box.innerHTML = `<table><thead><tr><th>${esc(T.cLeg)}</th><th>${esc(T.cHow)}</th><th class="num">${esc(T.cLegT)}</th><th class="num">${esc(T.cLegLost)}</th><th class="num">${esc(T.cLegLeft)}</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  const w = live && (U || B) && ice === Infinity ? worstLeg(r) : null, el = $('legsWorst'); // 結冰時主結論是結冰（哪一段、什麼時候），不是哪一段化學流失最多
  el.hidden = !(ice < Infinity || (w && w.lostPct > 0)); el.textContent = ice < Infinity ? iceSay(r).text : el.hidden ? '' : T.legWorst(L(w.name), w.lostPct.toFixed(2), w.sharePct === null ? '—' : Math.round(w.sharePct));
  renderMissionSrc(); renderMres();
}
function renderMissionSrc() { // 摺疊區：每一段的時數與溫度從哪來（ride.json、trip.json 的說明），上行沒查到的照 gapTag 標
  const p = S.plan, U = p.uplink, B = p.returnTrip, out = [], li = x => `<li>${x}</li>`;
  const leg = (name, hours, tempObj) => li(`<b>${esc(name)}</b>${esc(T.colon)}${esc(T.legDefault(sig(hours.value, 3), L(hours.note)))}${tempObj ? `${T.gap}${esc(T.legTempSrc(fix(tempObj.value, 1), L(tempObj.note)))}` : ''}`);
  if (U) {
    const m = ride.modes[U.mode]; out.push(`<p class="why">${esc(T.legDay0)}</p>`, `<h3 class="sub" style="margin-top:6px">${esc(`${T.legUp}${T.colon}${L(m.name)}`)}</h3>`, `<ul>${UP_LEGS.map(([g, k]) => leg(L(LEG_NAMES.up[g]), ride[k], m[g])).join('')}</ul>`);
    if (ride.gaps?.length) out.push(`<p class="why">${esc(T.upGaps)}</p><ul>${ride.gaps.map(g => li(`${gapTag(g.gapKind)} ${esc(L(g.why))}`)).join('')}</ul>`);
  }
  out.push(`<h3 class="sub" style="margin-top:6px">${esc(T.legOrbit)}</h3><p class="why">${esc(T.legOrbitSrc(T.hEnv))}</p>`);
  if (B) { const m = trip.modes[B.mode]; out.push(`<h3 class="sub" style="margin-top:6px">${esc(`${T.legBack}${T.colon}${L(m.name)}`)}</h3>`, `<ul>${leg(L(LEG_NAMES.back.flight), trip.flightHours, m.flight)}${leg(L(LEG_NAMES.back.ground), trip.deliveryHours, m.ground)}</ul>`); }
  $('legsSrc').innerHTML = out.join('');
}
function renderMres() { // 結果表：每一個終點最後一天的值、區間（含量那一列）、規格、第幾天碰到、根據（跟第 3 步的終點表同一份 S.ends）
  const box = $('mres'), head = $('mresFirst'), r = S.result, e = S.ends; if (!box) return;
  if (!r) { box.innerHTML = ''; head.textContent = ''; return; }
  if (!e || !e.table.length) { box.innerHTML = ''; head.textContent = T.mresNone; return; }
  const nameOf = id => { const x = e.table.find(y => y.endpointId === id); return x ? L(x.name) : id; };
  head.textContent = e.first ? T.endsFirst(nameOf(e.first.endpointId), sig(e.first.day, 4)) : T.endsNoFirst;
  const got = rangeNow(r), iv = got?.iv, range = iv && iv.lo !== null ? T.rangeCell(fix(Math.max(0, iv.lo), 1), fix(Math.min(110, iv.hi), 1), Math.round(iv.level * 100)) : '';
  const rows = e.table.map(x => {
    const u = unit(x.unit) ? ` ${unit(x.unit)}` : '';
    const val = x.final === null ? (x.grade === '—' ? esc(L(product.grades['—'].name)) : gapTag(x.gap.gapKind)) : esc(`${big(x.final, 4)}${u}`);
    const lim = x.limit === null ? `<span class="why">${esc(T.endsNoLimit)}</span>` : esc(`${x.direction === 'down' ? '≥' : '≤'} ${big(x.limit, 4)}${u}`);
    const g = `<span class="g ${GRADE[x.grade].cls}" title="${esc(L(product.grades[x.grade].text))}">${esc(L(product.grades[x.grade].name))}</span>`;
    return `<tr><td><b>${esc(L(x.name))}</b></td><td class="num">${val}</td><td class="num">${x.endpointId === 'assay' && range ? esc(range) : ''}</td><td class="num">${lim}</td><td class="num">${x.daysToLimit === null ? '' : esc(sig(x.daysToLimit, 4))}</td><td>${g}</td></tr>`;
  });
  box.innerHTML = `<table><thead><tr><th>${esc(T.cEnd)}</th><th class="num">${esc(T.cLast)}</th><th class="num">${esc(T.cRange)}</th><th class="num">${esc(T.cSpec)}</th><th class="num">${esc(T.cWhen)}</th><th>${esc(T.cGrade)}</th></tr></thead><tbody>${rows.join('')}</tbody></table>${e.table.some(x => x.grade === '空') ? gapKey() : ''}${askHtml(askIds(r.final), (g => (g ? T.unknownAx(g) : ''))(axesGap(r.final, r.final.unknownAxes)))}`; // 第一屏也講哪幾軸沒有數字、需要的話去哪裡提
}
function onLegChange(e) { // 任務表裡改了一格：跟第 2 步的控制項走同一個 setPlan，兩邊同步
  const el = e.target, k = el.dataset?.k; if (!k) return;
  const p = S.plan, v = el.value, n = +v, keep = () => steady(renderMission); // 不合法的值：畫回原來的數字
  if (k === 'up') { if (p.uplink) upKeep = p.uplink; setPlan({ uplink: v ? { ...(upKeep ?? upDefault(v)), mode: v } : null }); return; }
  if (k === 'back') { if (p.returnTrip) backKeep = p.returnTrip; setPlan({ returnTrip: v ? { ...(backKeep ?? backDefault(v)), mode: v } : null }); return; }
  if (k === 'where') { setPlan({ where: v }); return; }
  if (v.trim() === '' || !Number.isFinite(n)) { keep(); return; }
  if (k === 'days') { setPlan({ days: Math.min(1095, Math.max(1, Math.round(n))) }); keep(); return; }
  if (k in UP_MAX && p.uplink) { setPlan({ uplink: { ...p.uplink, [k]: Math.min(UP_MAX[k], Math.max(1, n)) } }); keep(); return; }
  if (k in BACK_MAX && p.returnTrip) { setPlan({ returnTrip: { ...p.returnTrip, [k]: Math.min(BACK_MAX[k], Math.max(1, n)) } }); keep(); }
}
// 「▼ 圖表在下面」：第 3 步、圖有一半以上不在左欄的畫面裡。捲動時由 IntersectionObserver 更新；換步驟、換分頁時圖可能一直在畫面外（任務表很長），
// 觀察器看不到「從沒顯示變成顯示但在畫面外」這種變化（前後都是 0），所以這兩個時候自己量一次
function moreNow() {
  const box = $('view').getBoundingClientRect(), vis = el => { const r = el.getBoundingClientRect(); return r.height ? Math.max(0, Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top)) / r.height : 0; };
  $('more').hidden = S.step !== 3 || Math.max(vis($('chart')), vis($('wx'))) >= .5;
}
// 存成 PDF：用瀏覽器的列印（目的地選「另存為 PDF」），要印哪些寫在 index.html 的 @media print。按按鈕或按 Ctrl／⌘＋P 都會先觸發 beforeprint：
// 畫面上的圖只在第 3 步畫、寬度跟著左欄，所以這裡照 A4 內文的寬度另外畫一張剩餘含量的圖；報告全文抄一份；每一段的出處展開一起印
let printOpened = null; // 列印前展開的摺疊區，印完摺回去
function beforePrint() {
  const r = S.result; if (!r) return;
  $('printOnly').hidden = false; const { cfg, keys, note } = chartOf('left');
  $('printLegend').innerHTML = cfg ? keys : '';
  if (cfg) { const host = $('printChart'); cfg.h = 210; cfg.aria = `${T.tabs.left}${T.colon}${planName(r.plan)}`; host.style.width = '182mm'; timeChart(host, cfg); host.style.width = ''; } // 寬度直接給 A4 內文寬（210 − 2×14 mm）：有的瀏覽器觸發 beforeprint 時已經換成列印的版面、寬度還是視窗寬，量出來會不對
  else $('printChart').innerHTML = `<p class="why">${note ?? esc(T.noSeries)}</p>`;
  $('printReport').textContent = $('reportText').textContent;
  printOpened ??= [...document.querySelectorAll('#sum details:not([open]), #mission details:not([open])')]; // 紙上沒辦法點開：摺起來的說明（每一段的出處、區間怎麼來的）展開一起印
  for (const d of printOpened) d.open = true;
}
function afterPrint() { $('printOnly').hidden = true; if (printOpened) { for (const d of printOpened) d.open = false; printOpened = null; } }
let stageBoot = null; // 3D 第一次打開才載（three.js、太空站模型、艙內貼圖加起來很重，任務那一頁用不到）
function setView(v) {
  S.view = v === '3d' ? '3d' : 'mission'; document.body.dataset.view = S.view;
  for (const b of $('views').children) b.setAttribute('aria-selected', b.dataset.view === S.view);
  if (S.view === '3d') { if (!stageBoot) stageBoot = bootStage(); else { stage?.run(true); if (board) aimWatch(true); reframe(); } moved(true); }
  else { stage?.run(false); aimWatch(false); }
  requestAnimationFrame(moreNow);
}

// ── 取樣時間表 ──
const pullList = () => S.pulls ?? [...schedule(S.plan.days).days];
function renderPulls() {
  const sch = schedule(S.plan.days), list = pullList();
  $('pulls').innerHTML = `<p class="why" style="margin-bottom:8px">${esc(T.pullsRule[sch.rule])}${esc(T.pullsMonth(sch.monthDays))}</p>
    <div class="row2"><input id="pullDays" type="text" inputmode="numeric" value="${esc(list.join(T.sep))}" aria-label="${esc(T.cPullDay)}" style="flex:1 1 190px;width:auto"><button id="pullReset" class="btn" type="button"${S.pulls ? '' : ' disabled'}>${esc(T.pullsBack)}</button></div>
    <p class="why" id="pullsNote" role="status">${esc(T.pullsLine(list.join(T.sep), list.length))}</p>`;
}
function setPulls(text) {
  const nums = [...new Set(String(text).split(/[^0-9]+/).filter(Boolean).map(Number))].sort((a, b) => a - b);
  const ok = nums.length >= 2 && nums.length <= 14 && nums.every(d => Number.isInteger(d) && d >= 0 && d <= S.plan.days);
  if (!ok) { $('pullsNote').textContent = T.pullsBad; return false; }
  const want = JSON.stringify(nums) === JSON.stringify([...schedule(S.plan.days).days]) ? null : nums; // 跟建議的一樣就當成沒改
  S.pulls = want; steady(() => { renderPulls(); if (S.result) renderPullTable(); });
  return true;
}
// 報告最前面那一節的結論句（候選 × 地方的篩選表接在後面，由候選模組提供）
function renderVerdictLine() { // 現在這一格（選中的配方 × 地方）的一句話結論
  const r = S.result, f = r.final, left = f.remainingPct;
  const say = iced(r) ? iceSay(r).screen
    : left === null ? T.screenNone(haveOf(f), T.gapName[leftGap(f)])
    : T.screenLeft(spanOf(r), left.toFixed(2), { low: T.verdictLow, thin: T.verdictThin, endOver: T.verdictEndOver }[judge(r)] ?? verdictText(f));
  $('verdictLine').textContent = T.pScreen(say);
}

// 取樣日那幾天的預測值：從引擎算好的點內插，不另外再算一次。取樣日是在軌的第幾天（ICH 的取樣表從放上去那一刻算起）：
// 有上行時第 0 天是進到在軌那一刻，那時已經被上行吃掉一點，不寫死 100%；有回程時最後加一列「交到手上」
function renderPullTable() {
  const r = S.result, list = pullList().filter(d => d <= r.plan.days), rad = r.axes.radiation.used, live = r.remainingPct[0] !== null, o = TL.orbitStart(r), f = TL.fineSeries(r); // live：這一欄的剩餘含量算不算得出來（算不出來時引擎整欄都是 null，第 0 天也不能寫死 100%，不然整欄對不起來）
  const doseEnd = rad[rad.length - 1], dose = x => (doseEnd ? r.final.doseGy * TL.at(r.t, rad, x) / doseEnd : 0); // 流失與劑量成正比（assay.js 的 radPct），所以用比例換算；總劑量是 0 就每天都是 0。x 是從第 0 天算起的天數
  const hasDose = doseEnd > 0 || r.final.doseGy === 0; // ponytail: 這張表的劑量是從輻射那一軸換算的；選的成分算不出輻射（或流失是 0、換算不了）時整欄不畫，劑量本身照樣有
  const td = h => `<td class="num">${h}</td>`, cellOf = left => td(left === null ? gapTag(leftGap(r.final)) : esc(`${left.toFixed(2)}%`));
  const rows = list.map(d => {
    const left = d === 0 && !o ? (live ? 100 : null) : TL.at(f.t, f.left, o + d); // 在軌第一天那幾個取樣日用每分鐘一筆的細資料
    return `<tr><td>${esc(T.dayN(d))}</td><td class="num">${esc(dateOf(startS(), d))}</td>${cellOf(left)}${hasDose ? td(esc(`${fix(dose(o + d) * 1000, 1)} ${T.mGy}`)) : ''}</tr>`;
  });
  if (r.returnTrip) { const e = TL.endDay(r); rows.push(`<tr><td>${esc(T.pullHanded)}</td><td class="num">${esc(dateOf(startS(), e - o))}</td>${cellOf(r.remainingPct.at(-1))}${hasDose ? td(esc(`${fix(r.final.doseGy * 1000, 1)} ${T.mGy}`)) : ''}</tr>`); }
  $('pullTable').innerHTML = `<table><caption class="why" style="caption-side:bottom;text-align:left;padding-top:4px">${esc(T.pullsLine(list.join(T.sep), list.length))}${o ? esc(`${T.gap}${T.pullsOrbit}`) : ''}</caption>
    <thead><tr><th>${esc(T.cPullDay)}</th><th>${esc(T.cPullDate)}</th><th class="num">${esc(T.cPullLeft)}</th>${hasDose ? `<th class="num">${esc(T.cPullDose)}</th>` : ''}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

// ── 候選配方 ──
// 架上十個位置本來放的是同一瓶藥水的十個放大倍率：自由度太低。
// 現在這一步選的是「要測哪幾個配方」：原廠、改過的、自己填安定性數據的虛擬配方。
const CAND_DEFS = [{ key: 'a' }, { key: 'b', dropBiggest: true }, { key: 'c', stability: { lowC: 25, lowLossPct: 1, highC: 40, highLossPct: 6 } }];
const exName = (lang, id) => SHORT[id]?.[lang] ?? id; // 使用者自己配的成分不在短名表裡，就用他填的名字
function makeCand(spec, label, note) {
  const cand = buildCandidate(raw.product, spec), id = cand.isStock ? null : cand.product.id;
  if (id && !others.has(id)) addProduct(id, cand.product, cand.product); // 背景執行緒也要有這一份
  return { spec, cand, id, label, note };
}
function initCands() {
  const s = stockSpec(raw.product), exIds = Object.keys(s.excipients ?? {});
  S.cands = CAND_DEFS.flatMap(d => {
    const gone = d.dropBiggest ? [...exIds].sort((a, b) => s.excipients[b] - s.excipients[a])[0] : null; // 拿掉配方裡佔最多的那一味，哪一味由這個藥自己的成分決定，不寫死甘油
    if (d.dropBiggest && !gone) return []; // 這個藥沒有可拿掉的成分，就不給這個候選
    const pick = (grp, lang) => { const v = UI[lang][grp][d.key]; return typeof v === 'function' ? v(grp === 'candName' ? exName(lang, gone) : s.unitsPerMl) : v; };
    const spec = { ...s, name: pick('candName', 'zh') };
    if (gone) spec.excipients = Object.fromEntries(Object.entries(s.excipients).filter(([id]) => id !== gone));
    if (d.stability) spec.stability = d.stability;
    return [makeCand(spec, { zh: pick('candName', 'zh'), en: pick('candName', 'en') }, { zh: pick('candNote', 'zh'), en: pick('candNote', 'en') })];
  });
  S.pick = Math.min(S.pick, S.cands.length - 1); useCand(S.pick, false); stage?.setSamples(vialTags());
}
function useCand(i, recalc = true) { // 換配方：主執行緒與背景執行緒用的 product 一起換
  const c = S.cands[i]; if (!c) return;
  S.pick = i; S.pid = c.id; product = c.cand.product;
  const before = S.token; if (recalc) { setParts(c.cand.parts); if (S.token === before) recompute(); }
  steady(() => { $('sub').textContent = T.sub(L(product.name)); renderPartsBoxes(); syncForm(); renderCands(); renderLimitNote(); renderMixForm(); renderAkin(); renderSpectrum(); syncSpecs(); S.specBad = []; renderSpecMsg(); }); // 抬頭、下限與成分數都是跟著配方的，換配方就要重畫
}
// 自配配方：buildMix 講的每一句（哪幾味是類推的、退到哪一類、試驗表擬合的問題）摺起來放在卡片上；
// 填了半衰期卻沒有用上的那一句放在摺疊區外面——使用者以為自己的數字有算進去，摺起來等於沒講
const mixIssues = cand => (!cand.provenance ? '' : `${cand.ownRateDropped ? `<p class="note">${esc(L(cand.ownRateDropped))}</p>` : ''}${
  cand.issues?.length ? `<details class="why"><summary>${esc(T.mixHowBuilt(cand.issues.length))}</summary><div>${cand.issues.map(i => `<p class="why">${esc(L(i))}</p>`).join('')}</div></details>` : ''}`);
// 「還沒填」只給真的什麼都沒填的；填了半衰期卻沒用上的另外講（卡片上那一句 note 講原因）
const fromLabel = cand => (cand.dataSource === 'none' && cand.ownRateDropped ? T.candDropped : T.candFrom[cand.dataSource]);
function renderCands() {
  stage?.setSamples(vialTags()); board?.draw(true);
  $('cands').innerHTML = S.cands.map((c, i) => {
    const s = c.spec, ex = Object.entries(s.excipients), from = c.cand.dataSource;
    const chips = c.cand.provenance
      ? [T.cMixAct(s.activeName), T.cMixConc(sig(s.mgPerMl, 3)), T.cMixN(c.cand.provenance.length), kohChip(c.cand.provenance), T.cLimitChip(sig(s.limitPct, 3))]
      : [T.cUnits(sig(s.unitsPerMl, 3)), ...(ex.length ? ex.map(([id, mg]) => `${short(id)} ${sig(mg, 3)}`) : [T.cNoExcip]), T.cLimitChip(sig(s.limitPct, 3))];
    return `<div class="cand${i === S.pick ? ' on' : ''}"><div><h3>${esc(L(c.label))}</h3><span class="kind ${from === 'none' || from === 'prior' ? 'n' : 'm'}">${esc(T.cData)}${T.colon}${esc(fromLabel(c.cand))}</span></div>
      <div class="act">${i === S.pick ? `<span class="kind m">${esc(T.candNow)}</span>` : `<button type="button" class="btn" data-pick="${i}">${esc(T.candUse)}</button>`}</div>
      <p class="why">${esc(L(c.note))}</p><div class="chips">${chips.map(x => `<i>${esc(x)}</i>`).join('')}</div>${mixIssues(c.cand)}</div>`;
  }).join('');
}
// ── 自由配方：任何藥 ──
// 使用者填藥名 → PubChem 查結構與描述符 → mix.js 組成產品。查不到實測速率常數的成分，koh.js 會向最像的化合物類推。
// 也可以把一整張配方表（CSV 或 JSON）帶進來：檔案只在自己的瀏覽器裡解析，不上傳任何地方。
const kohChip = prov => { const k = prov.map(x => x.kind); return `${T.cData}${T.colon}${k.includes('readAcross') ? T.mixKoh.readAcross : k.every(x => x === 'measured') ? T.mixKoh.measured : T.gapName.notFound}`; };

function makeMixCand(mix) {
  // pack 要傳進去，validateMix 才查得到容器代號、擋得住「填進去的量裝不下」：
  // 不傳的話那兩個檢查從畫面這條路永遠不會觸發（只有測試走得到）
  const built = buildMix(mix, S.koh, raw.product, { priors: S.priors, pack: S.pack });
  const id = built.product.id;
  if (!others.has(id)) addProduct(id, built.product, built.product);
  const spec = { name: mix.name, unitsPerMl: null, mgPerMl: mix.active.mgPerMl, activeName: mix.active.name,
    excipients: {}, container: mix.container ?? 'vial', limitPct: mix.limitPct, stability: mix.stability };
  const can = { radiation: true, temperature: built.hasStability, freezing: built.hasStability };
  // 借同類文獻不是「自己填的」（驗收 D4）：溫度那一軸算得出來，但數字不是這個藥的
  const from = built.stabilityFrom, dataSource = from === 'own' || from === 'ownRate' ? 'user' : from === 'prior' ? 'prior' : 'none';
  const cand = { ...built, dataSource, isStock: false, can, spec };
  const n = built.provenance.length, how = from === 'own' ? (built.stabilityShape === 'table' ? 'table' : 'two') : from;
  return { spec, cand, id, label: { zh: mix.name, en: mix.name },
    note: { zh: `${n} 味成分；${UI.zh.candHow[how]}`, en: `${n} ingredients; ${UI.en.candHow[how]}` } };
}

const mixNum = id => { const v = $(`m-${id}`)?.value.trim(); return v === '' || v === undefined ? null : Number(v); };
const FORM_FIELDS = ['ph', 'buffer', 'bufferMM', 'headMl', 'headO2', 'fillMl', 'material'];
// 粉劑與凍乾那幾格（C4）。stability 與 reconstitution 是多列的資料，一張表一列填不下：只從匯入進來
const SOLID_CELLS = ['scForm', 'scMoisture', 'scTg', 'scTgDry', 'scGT', 'scCake'];
const MIX_FIELDS = ['seek', 'conc', 'limitPct', 'oseek', 'oconc', 'orole', 'lowC', 'lowLossPct', 'highC', 'highLossPct', 'ownHalf', 'ownSrc', 'name', 'priorClass', ...FORM_FIELDS, ...SOLID_CELLS];
function renderMixForm() {
  const m = S.mix, keep = Object.fromEntries(MIX_FIELDS.map(id => [id, $(`m-${id}`)?.value]));
  const f = m.formulation ?? {}; // 匯入帶進來的製劑條件：表單那幾格照它填，沒有就留白
  const sd = m.solid ?? {}; // 匯入帶進來的粉劑與凍乾那幾格，同上
  const formOpen = $('advForm')?.open ?? false; const solidOpen = $('advSolid')?.open ?? false; // 驗證失敗要重畫表單：剛展開的那一塊不要被收回去
  const keepSeek = keep.seek ?? '', keepOther = keep.oseek ?? '';
  const inp = (id, label, type, val = '') => `<div><label for="m-${id}">${esc(label)}</label><input id="m-${id}" type="${type}" value="${esc(String(val ?? ''))}"${type === 'number' ? ' step="any" inputmode="decimal"' : ''}></div>`;
  const got = a => `<div class="got"><b>${esc(a.matchedName ?? a.name)}</b> · ${esc(a.formula ?? '—')} · ${esc(sig(a.mw, 5))} g/mol${a.cid ? ` · ${esc(T.mixCid(a.cid))}` : ''}${a.matchedName && a.matchedName !== a.name ? `<br><span class="why">${esc(T.mixSwapped(a.name, a.matchedName))}</span>` : ''}${a.fromStructure ? `<br><span class="why">${esc(T.mixFromStructure)}</span>` : ''}${a.d ? '' : `<br><span class="why">${esc(T.mixNoDesc((a.missing ?? []).join(T.sep) || '—', T.gapName.notFound))}</span>`}</div>`;
  const picks = w => (S.mix.picks?.which === w && S.mix.picks.list.length
    ? `<div class="got"><span class="why">${esc(T.mixPickOne)}</span><div class="row2" style="margin-top:5px;gap:4px">${S.mix.picks.list.map(n => `<button class="btn" type="button" data-pick="${esc(n)}" data-which="${w}">${esc(n)}</button>`).join('')}</div></div>`
    : '');
  $('mixForm').innerHTML = `
    <p class="why" style="margin:0 0 6px">${esc(T.intakeLead)}</p>
    <div class="row2" style="gap:6px;flex-wrap:wrap;margin-bottom:10px">
      <button type="button" class="btn" id="intakeOpen">${esc(T.intakeFile)}</button>
      <button type="button" class="btn" id="intakeTpl">${esc(T.intakeTemplate)}</button>
      <button type="button" class="btn" id="intakeSave"${m.active ? '' : ' disabled'}>${esc(T.intakeSave)}</button>
      <input id="m-file" type="file" accept=".csv,.tsv,.json,.txt,text/csv,application/json" hidden>
    </div>
    <h4>${esc(T.mixActive)}</h4>
    <p class="why" style="margin:0 0 6px">${esc(T.mixPrivacy)}</p>
    <div class="seek"><input id="m-seek" type="text" placeholder="${esc(T.mixFind)}" value="${esc(keepSeek)}" autocomplete="off"><button type="button" class="btn" id="mixSeek">${esc(T.mixGo)}</button></div>
    ${m.active ? got(m.active) : ''}${picks('active')}
    ${m.active ? `<div class="pair">${inp('conc', T.mixConc, 'number', m.active.mgPerMl ?? '')}${inp('limitPct', T.fLimit, 'number', m.limitPct)}</div>` : ''}
    <h4>${esc(T.mixOthers)}</h4><p class="why" style="margin:0">${esc(T.mixOthersN)}</p>
    <ul class="ings">${m.others.length ? m.others.map((o, i) => `<li><div><b>${esc(o.name)}</b> · ${esc(sig(o.mgPerMl, 3))} ${esc(T.mixConc.replace(/（.*|\(.*/, '').trim())}<div class="why">${esc(T.mixRole[o.role])}${o.d ? '' : ` · ${esc(T.gapName.notFound)}`}</div></div><button type="button" class="btn" data-drop="${i}">${esc(T.mixDrop)}</button></li>`).join('') : `<li><span class="why">${esc(T.mixEmpty)}</span></li>`}</ul>
    <div class="seek"><input id="m-oseek" type="text" placeholder="${esc(T.mixFind)}" value="${esc(keepOther)}" autocomplete="off"><button type="button" class="btn" id="mixSeekO">${esc(T.mixGo)}</button></div>
    <div class="pair">${inp('oconc', T.mixConc, 'number')}<div><label for="m-orole">${esc(T.mixOthers)}</label><select id="m-orole">${Object.entries(T.mixRole).filter(([k]) => k !== 'active').map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div></div>
    <button type="button" class="btn" id="mixAddOther"${m.pending ? '' : ' disabled'}>${esc(T.mixAddOther)}</button>
    ${m.pending ? got(m.pending) : ''}${picks('other')}
    <h4>${esc(T.fStab)}</h4><p class="why" style="margin:0">${esc(T.fStabHint)}</p>
    <div class="row2" style="gap:6px;flex-wrap:wrap;margin:7px 0 4px">
      <button type="button" class="btn" id="stabOpen">${esc(T.stabFile)}</button>
      <button type="button" class="btn" id="stabTpl">${esc(T.stabTpl)}</button>
      <input id="m-stab" type="file" accept=".csv,.tsv,.txt,text/csv" hidden>
    </div>
    ${stabSays(m.stabFit, m.limitPct ?? 95)}
    <div class="pair">${inp('lowC', T.fLowC, 'number', m.stability?.lowC ?? '')}${inp('lowLossPct', T.fLowLoss, 'number', m.stability?.lowLossPct ?? '')}</div>
    <div class="pair">${inp('highC', T.fHighC, 'number', m.stability?.highC ?? '')}${inp('highLossPct', T.fHighLoss, 'number', m.stability?.highLossPct ?? '')}</div>
    <p class="why" style="margin:6px 0 0">${esc(T.ownRateLead)}</p>
    <div class="pair">${inp('ownHalf', T.ownRateHalf, 'number', m.ownRate?.halfLifeDays ?? '')}${inp('ownSrc', T.ownRateSrc, 'text', m.ownRate?.source ?? '')}</div>
    <p class="why" style="margin:0 0 4px">${esc(T.ownRateEpi1)}<a href="https://episuite.dev" target="_blank" rel="noopener">episuite.dev</a>${esc(T.ownRateEpi2)}</p>
    <details class="adv" id="advForm"${formOpen ? ' open' : ''}><summary><b>${esc(T.fcLabel)}</b><span>${esc(T.fcN)}</span></summary>
      <div style="padding:2px 11px 12px">
        <p class="why" style="margin:0 0 8px">${esc(T.fcLead)}</p>
        <div class="pair">${inp('ph', T.fcPH, 'number', f.pH ?? '')}${inp('buffer', T.fcBuffer, 'text', f.buffer?.name ?? '')}</div>
        <div class="pair">${inp('bufferMM', T.fcBufferMM, 'number', f.buffer?.mM ?? '')}${inp('fillMl', T.fcFillMl, 'number', f.fillMl ?? '')}</div>
        <div class="pair">${inp('headMl', T.fcHeadMl, 'number', f.headspace?.ml ?? '')}${inp('headO2', T.fcHeadO2, 'number', f.headspace?.o2Pct ?? '')}</div>
        <div><label for="m-material">${esc(T.fcMaterial)}</label><select id="m-material"><option value="">${esc(T.fcMaterialNone)}</option>${(S.pack?.containers ?? []).map(c => `<option value="${esc(c.id)}"${f.container?.materialId === c.id ? ' selected' : ''}>${esc(L(c.name))}</option>`).join('')}</select></div>
      </div></details>
    <details class="adv" id="advSolid"${solidOpen ? ' open' : ''}><summary><b>${esc(T.scLabel)}</b><span>${esc(T.scN)}</span></summary>
      <div style="padding:2px 11px 12px">
        <p class="why" style="margin:0 0 8px">${esc(T.scLead)}</p>
        <div><label for="m-scForm">${esc(T.scForm)}</label><select id="m-scForm"><option value="">${esc(T.scFormNone)}</option>${SOLID_FORMS.map(k => `<option value="${k}"${sd.form === k ? ' selected' : ''}>${esc(L(SOLID_FORM_NAME[k]))}</option>`).join('')}</select></div>
        <div class="pair">${inp('scMoisture', T.scMoisture, 'number', sd.residualMoisturePct ?? '')}${inp('scCake', T.scCake, 'number', sd.cakeMg ?? '')}</div>
        <div class="pair">${inp('scTg', T.scTg, 'number', sd.tgC ?? '')}${inp('scTgDry', T.scTgDry, 'number', sd.tgDryC ?? '')}</div>
        ${inp('scGT', T.scGT, 'number', sd.gordonTaylorK ?? '')}
        <p class="why" style="margin:8px 0 0">${esc(T.scTgPair)}</p>
      </div></details>
    ${inp('name', T.fName, 'text', m.name)}
    <div style="display:flex;gap:9px;align-items:center;flex-wrap:wrap"><button type="button" class="btn solid" id="mixMake">${esc(T.mixMake)}</button><span id="mixErr" class="why" role="status">${esc(m.msg ? L(m.msg) : '')}</span></div>
    <p class="why" style="margin:7px 0 4px">${esc(T.mixClassLead)}</p>
    <select id="m-priorClass"><option value="">${esc(T.mixClassNone(T.gapName.notFound))}</option>${(S.priors?.classes ?? []).map(c => `<option value="${esc(c.id)}"${m.priorClass === c.id ? ' selected' : ''}>${esc(L(c.name))}${c.refRatePerMonth?.value === null ? esc(T.mixClassNoRate(T.gapName[c.refRatePerMonth.gapKind])) : ''}</option>`).join('')}</select>
    <p class="why" style="margin:0">${esc(T.mixHowGood)}</p>`;
  for (const id of MIX_FIELDS) { const el = $(`m-${id}`); if (el && keep[id] !== undefined && keep[id] !== '') el.value = keep[id]; }
}

// 查一個名字。先查本機那 903 筆（有實測速率常數的那一批，瞬間就有、斷網也能用），查不到才連 PubChem
function seekLocal(q) {
  const r = measured(S.koh, { name: q });
  return r ? { cid: r.cid, name: r.name, matchedName: r.name, mw: r.mw, formula: r.f, smiles: r.smiles, d: r.d, missing: [], local: true } : null;
}
// 使用者直接貼結構（SMILES）：從讀結構到分類到算速率，整條路都在這台機器上，一個位元都不送出去。
//
// 這一條存在的理由只有一個：名稱查不到時會送到 PubChem，也就是送出這台機器。還沒公開的
// 新分子不能這樣送，而這正是「預測還不存在的藥」要用的路。所以結構要在連外之前就攔下來。
//
// 代價寫在回傳值裡、畫面上看得到：PubChem 的八個描述符一個都算不出來（XLogP、極性表面積、
// 複雜度這三個沒有公開的標準實作），所以 d 是 null、missing 是全部八個。引擎因此走不了
// 「找描述符相近的化合物來類推」那條路，只走得了「看官能基分到哪一類、用那一類的先驗」。
// 這不是偷工：koh.js 的留一驗證量過，類推的 λ＝0.00，本來就跟猜類別平均一樣好而已。
function seekStructure(q) {
  if (!looksLikeSmiles(q)) return null;
  const mol = parseSmiles(q);
  if (!mol.ok) return null;
  return { cid: null, name: q, matchedName: null, mw: mol.mwAll, formula: formulaOf(mol),
    smiles: q, d: null, missing: [...DESCRIPTOR_KEYS], local: true, fromStructure: true };
}

// 換有效成分：上一個藥自己的數據不可以掛到新的藥上（驗收 D2：換藥後半衰期與出處還留著，
// 做出一份用利多卡因的半衰期算的乙醯胺酚報告——數據完整性的問題，稽核直接出局）。
// 清掉的是屬於「那一個藥」的：濃度、兩點安定性、整張試驗表、單點速率與它的出處、名稱。
// 屬於配方的（其他成分、製劑條件、固體那幾格）留著：它們都還看得到，不會被當成新藥自己的數據。
const sameDrug = (a, b) => (Number.isInteger(a?.cid) && Number.isInteger(b?.cid) ? a.cid === b.cid
  : String(a?.name ?? '').trim().toLowerCase() === String(b?.name ?? '').trim().toLowerCase());
const DRUG_FIELDS = ['conc', 'lowC', 'lowLossPct', 'highC', 'highLossPct', 'ownHalf', 'ownSrc', 'name'];
// renderMixForm 會把畫面上的值抄回去（MIX_FIELDS 的 keep）：清狀態一定要連畫面一起清，不然下一次重畫又回來
const clearMixDom = ids => { for (const id of ids) { const el = $(`m-${id}`); if (el) el.value = ''; } };
function setActive(hit) {
  const m = S.mix, prev = m.active, switched = prev !== null && !sameDrug(prev, hit);
  m.active = { ...hit, mgPerMl: switched ? null : prev?.mgPerMl ?? null };
  if (switched) {
    m.stability = null; m.ownRate = null; m.stabFit = null; m.name = '';
    clearMixDom(DRUG_FIELDS);
    m.msg = { zh: UI.zh.mixSwitched(prev.name, hit.name), en: UI.en.mixSwitched(prev.name, hit.name) };
  }
  if (!m.name) m.name = hit.name;
}

async function seekDrug(which) {
  const box = $(which === 'active' ? 'm-seek' : 'm-oseek'), q = box.value.trim();
  if (!q) return;
  S.mix.picks = null;
  // 順序是有意的：先本機那 903 筆，再看是不是結構，最後才連外。
  // 任何一步命中就不會連外，所以貼結構的人永遠不會把結構送出去。
  const near = seekLocal(q) ?? seekStructure(q);
  if (near) { S.mix.msg = null; if (which === 'active') setActive(near); else S.mix.pending = near; return steady(renderMixForm); }
  S.mix.msg = { zh: T.mixFinding, en: UI.en.mixFinding }; steady(renderMixForm);
  try {
    const { findCompound, suggest } = await getFind();
    // suggestFallback: false —— PubChem 的自動建議會把藥換成完全不同的東西
    // （polysorbate 80 → 山梨酸鉀，分子量 150 對 1310；heparin → 肝素鋰鹽，623 對 15,000）。
    // 寧可查不到，也不要安靜地換掉使用者要的藥。查不到就把候選名稱列出來讓人自己挑。
    const hit = await findCompound(q, { suggestFallback: false });
    if (!hit) {
      S.mix.msg = { zh: UI.zh.mixNone, en: UI.en.mixNone };
      S.mix.picks = await suggest(q).then(xs => ({ which, list: xs.slice(0, 8) }), () => null);
    }
    else {
      S.mix.msg = null;
      if (which === 'active') setActive(hit);
      else S.mix.pending = hit;
    }
  } catch (err) { S.mix.msg = { zh: `${UI.zh.mixOffline}${err.message}`, en: `${UI.en.mixOffline}${err.message}` }; }
  steady(renderMixForm);
}

function addMixOther() {
  const hit = S.mix.pending, mg = mixNum('oconc');
  if (!hit || !(mg > 0)) { S.mix.msg = { zh: UI.zh.mixConc, en: UI.en.mixConc }; return steady(renderMixForm); }
  S.mix.others.push({ ...hit, mgPerMl: mg, role: $('m-orole').value });
  S.mix.pending = null; S.mix.msg = null; $('m-oseek').value = '';
  steady(renderMixForm);
}

// ── 帶自己的樣品進來：一張配方表進來、配好的存回去 ──
// 檔案在使用者自己的瀏覽器裡讀，沒有上傳；要查的只有成分名稱（本機 903 筆，查不到才問 PubChem）。
function saveFile(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` })); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ── 安定性試驗表（C2 的 stabin.js）──
// 客戶手上最值錢的那張表就是 ICH 安定性試驗的原始表（幾個溫度 × 幾個時間點）。
// 要他們先壓成四個數字才填得進來，等於叫他們把自己的資料丟掉：這裡讓整張表直接進來，
// parseStability 解析 → fitStability 擬合 → toExtrapStability 換成引擎吃的那四個數字，
// 擬合出來的東西（活化能、殘差、哪幾列讀不懂、比較像零級）一併寫在表單上，不摺起來。
function stabSays(f, limitPct = 95) {
  if (!f) return '';
  const lines = [];
  lines.push(`<p class="says">${esc(T.stabGot(f.n, f.temps.map(c => sig(c, 4)).join(T.sep)))}</p>`);
  if (f.skipped) lines.push(`<p class="why">${esc(T.stabSkip(f.skipped))}</p>`);
  // 擬合不出活化能就不要偷填那四格：寧可空著叫人補量一個溫度，也不要掛一個算不出來的數字上去
  if (f.eaKJ === null) lines.push(`<p class="note">${esc(T.stabNoEa)}</p>`);
  else lines.push(`<p class="why">${esc(T.stabFit(sig(f.eaKJ, 4), sig(f.rmsePct, 3)))}</p>`);
  if (f.prefersZero) lines.push(`<p class="note">${esc(T.stabOrder)}</p>`);
  if (f.lackOfFit) lines.push(`<p class="note">${esc(T.stabLof)}</p>`);
  for (const i of f.issues) lines.push(`<p class="why">${esc(L(i))}</p>`);
  // ── 同一張表的兩個額外判讀：都只是匯入表的診斷，不改任何一格引擎輸入 ──
  // ICH Q1E：長期條件（表裡最低的那個溫度）的點，回歸後算「批平均的 95% 單側信賴界限」
  // 哪個月碰到規格下限。管的是平均值，不是每一瓶——這句話一定要跟著數字出現。
  if (Array.isArray(f.points) && f.points.length) {
    try {
      const minT = Math.min(...f.points.filter(p => Number.isFinite(p?.tempC)).map(p => p.tempC));
      const batches = batchesFromPoints(f.points, { tempC: minT });
      const q = batches ? shelfLife({ batches, limits: { lower: limitPct }, direction: 'down', attributeKind: 'quantitativeChemical' }) : null;
      if (q?.applicable) {
        lines.push(`<p class="says">${esc(q.crossMonths === null ? T.q1eNone(sig(minT, 4), limitPct, sig(q.dataMonths, 3)) : T.q1eCross(sig(minT, 4), sig(q.crossMonths, 3), limitPct))}</p>`);
        lines.push(`<details class="why"><summary>${esc(T.q1eWhy)}</summary><div>${[T.q1eMean, ...q.warnings.map(L), ...q.notes.map(L)].map(x => `<p class="why">${esc(x)}</p>`).join('')}</div></details>`);
      }
    } catch (err) { console.error('q1e', err); }
    // 等轉化率（model-free）：每個轉化程度各自配 Ea，看活化能有沒有隨轉化度在變（機轉有沒有換檔）。
    // 橫軸是轉化度不是天數，所以這只是診斷，不是終點，也不改溫度那一軸用的 Ea。
    try {
      const iso = isoconversionalEa(f.points);
      lines.push(`<p class="says">${esc(T.isoGot(iso.nPoints, iso.nTemps))}</p>`);
      lines.push(`<details class="why"><summary>${esc(T.isoWhy)}</summary><div>${[L(iso.why), ...iso.issues.map(L), T.isoCaveat].map(x => `<p class="why">${esc(x)}</p>`).join('')}</div></details>`);
    } catch { /* 溫度或點不夠：這一塊就不出現，上面的擬合訊息已經把表講完了 */ }
  }
  return lines.join('');
}

async function runStability(file) {
  const m = S.mix;
  let got, fit;
  try {
    got = parseStability(await file.text());
    fit = fitStability(got.points);
  } catch (err) {
    const list = err.issues ?? [{ zh: err.message, en: err.message }];
    S.mix = { ...m, stabFit: null, msg: { zh: `${UI.zh.intakeBad}${list.map(x => x.zh).join(T.semi)}`, en: `${UI.en.intakeBad}${list.map(x => x.en).join('; ')}` } };
    return steady(renderMixForm);
  }
  const st = toExtrapStability(fit, got.points); // 擬合不出活化能時是 null：四格就不動
  S.mix = { ...m, msg: null,
    // 擬合出來的損失百分比收到 6 位有效數字再放進格子裡：安定性試驗本身量不到第 16 位，
    // 把 0.2965568889859882 原樣擺在使用者看得到、改得到的格子裡是假裝有那個精度（差 1e-7 個百分點）
    stability: st ? { lowC: st.lowC, lowLossPct: +st.lowLossPct.toPrecision(6), highC: st.highC, highLossPct: +st.highLossPct.toPrecision(6) } : m.stability,
    stabFit: {
      n: got.n, skipped: got.skipped, temps: got.temps, points: got.points,
      eaKJ: fit.eaJPerMol === null ? null : fit.eaJPerMol / 1000,
      rmsePct: fit.rmsePct, prefersZero: fit.orderCheck.prefers === 'zero', lackOfFit: !!fit.lackOfFit?.significant,
      issues: [...got.issues, ...fit.issues],
    } };
  steady(renderMixForm);
}

async function runIntake(file) {
  let got;
  try { got = parseIntake(await file.text()); }
  catch (err) {
    const list = err.issues ?? [{ zh: err.message, en: err.message }];
    S.mix = { ...S.mix, msg: { zh: `${UI.zh.intakeBad}${list.map(x => x.zh).join(T.semi)}`, en: `${UI.en.intakeBad}${list.map(x => x.en).join('; ')}` } };
    return steady(renderMixForm);
  }
  const m = BLANK_MIX(), missed = [];
  m.name = got.name; m.container = got.container ?? 'vial'; m.stability = got.stability;
  // 條件列（製劑條件與固體欄位）也要搬過來：parseIntake 讀得出來，不搬的話使用者填了卻一格都沒進表單狀態，匯出時又整塊不見
  m.formulation = got.formulation; m.solid = got.solid;
  if (got.limitPct !== null) m.limitPct = got.limitPct;
  for (const [i, row] of got.rows.entries()) {
    S.mix = { ...m, msg: { zh: UI.zh.intakeLooking(i + 1, got.rows.length, row.name), en: UI.en.intakeLooking(i + 1, got.rows.length, row.name) } };
    steady(renderMixForm);
    let hit = seekLocal(row.name);
    if (!hit) {
      try { const { findCompound } = await getFind(); hit = await findCompound(row.name, { suggestFallback: false }); } catch { hit = null; }
      await new Promise(r => setTimeout(r, 220)); // PubChem 每秒最多 5 個請求：一味一味慢慢問
    }
    if (!hit) { missed.push(row.name); continue; } // 查不到的不要安靜跳過：最後一次說清楚是哪幾味
    if (row.role === 'active') m.active = { ...hit, mgPerMl: row.mgPerMl };
    else m.others.push({ ...hit, mgPerMl: row.mgPerMl, role: row.role });
  }
  const n = (m.active ? 1 : 0) + m.others.length;
  S.mix = { ...m, msg: missed.length
    ? { zh: `${UI.zh.intakeDone(n)}${T.semi}${UI.zh.intakeMissed(missed.join(T.sep))}`, en: `${UI.en.intakeDone(n)}; ${UI.en.intakeMissed(missed.join(', '))}` }
    : { zh: UI.zh.intakeDone(n), en: UI.en.intakeDone(n) } };
  steady(renderMixForm);
}

// ── 自己量到的溫度紀錄 ──
// 紀錄變成升降溫程序（plan.tempProfile），這一趟就照它走，不再用固定的艙溫。
function tlogLimit(id) { const v = $(id)?.value.trim(); return v === '' || v === undefined ? null : (Number.isFinite(+v) ? +v : null); }

function renderTlogNote() {
  const g = S.tlog, el = $('tlogNote'); if (!el) return;
  $('tlogClear').hidden = !g;
  if (!g) { el.textContent = ''; return; }
  const bits = [T.tlogDone(g.n, sig(g.days, 3), sig(g.minC, 3), sig(g.maxC, 3)), T.tlogFit(g.points.length, sig(g.maxErrorC, 2))];
  if (g.days < S.plan.days) bits.push(T.tlogShort(sig(g.days, 3)));
  const lowC = tlogLimit('t-low'), highC = tlogLimit('t-high');
  if (lowC !== null || highC !== null) {
    const r = outsideRange(g.raw, { lowC, highC });
    bits.push(r.hours > 0 ? T.tlogOut(sig(r.hours, 3), sig(r.pct, 2), sig(r.worstC, 2)) : T.tlogIn);
  }
  if (g.movedToCabin) bits.push(T.tlogToCabin);
  el.textContent = bits.join(T.semi);
}

// 第一人稱的準心：每 150 毫秒看一次畫面正中央瞄到什麼，在準心下面寫一行。
// 按 E 就等於在那個點按一下滑鼠——艙內本來就處處可放，有準心才看得出來。
let aimTimer = null, sayUntil = 0;
function say(text) { // 接上、拆掉之類的回話：借準心下面那一行，撐三秒
  const t = $('aimTip'); if (!t) return;
  sayUntil = Date.now() + 3000; t.innerHTML = `<b>${esc(text)}</b>`; t.hidden = false;
}
function aimTick() {
  if (Date.now() < sayUntil) return; // 正在說話，先不要被準心蓋掉
  const on = stage?.mode === 'inside' && stage.inside && board;
  const dot = $('aim'), tip = $('aimTip');
  if (!dot || !tip) return;
  dot.hidden = !on;
  if (!on) { tip.hidden = true; return; }
  let h = null;
  try { h = stage.inside.aimAt($('gl')); } catch { h = null; }
  if (!h) { tip.hidden = true; return; }
  const name = board.labelOf(h);
  const free = h.kind === 'hatch' && !h.to; // 空著的艙口：可以接一個艙上去
  const mine = stage.inside.defs?.get(h.module)?.addedFrom; // 自己接上去的艙：可以拆掉
  const key = free ? T.addKey : h.kind === 'hatch' ? T.aimHatch : h.kind === 'mark' ? T.aimMark : mine ? `${T.aimKey}${T.sep}${T.rmKey}` : T.aimKey;
  tip.innerHTML = `${name ? `<b>${esc(name)}</b>` : ''}<kbd>${esc(key)}</kbd>`;
  tip.hidden = false;
}
function openAdd(h) { // 看著一個空艙口按 E：挑一個艙接上去
  const box = $('addBox'), list = $('addList');
  const protos = [...stage.inside.defs].filter(([, d]) => !d.addedFrom && (d.ports ?? []).length);
  $('addH').textContent = T.addH; $('addNo').textContent = T.addNo;
  list.innerHTML = protos.map(([id, d]) => `<button type="button" data-proto="${esc(id)}">${esc(L(d.name ?? { zh: id, en: id }))}</button>`).join('');
  list.onclick = e => {
    const proto = e.target.closest('button')?.dataset.proto; if (!proto) return;
    box.hidden = true;
    const def = stage.inside.addModule({ host: h.module, face: h.face, proto });
    say(def ? T.addDone(L(def.name)) : T.addFail);
  };
  $('addNo').onclick = () => { box.hidden = true; };
  box.hidden = false;
}

function aimWatch(on) {
  clearInterval(aimTimer); aimTimer = null;
  if (on) aimTimer = setInterval(aimTick, 150);
  else { const d = $('aim'), t = $('aimTip'); if (d) d.hidden = true; if (t) t.hidden = true; }
}

// R 按一下才載：整個 R 約 11 MB，不能拖慢開頁。載一次就留著，第二次按是秒回。
// 跑在訪客自己的瀏覽器裡（webR，R 編譯成 WebAssembly），沒有伺服器，資料不出這台機器。
let rBoot = null;
const getR = () => (rBoot ??= import('https://webr.r-wasm.org/latest/webr.mjs').then(async ({ WebR }) => { const r = new WebR({ interactive: false }); await r.init(); return r; }));

function rInputs() { // 這一次的結果換成 R 要的四個數字：兩個點估計、兩個散佈
  const res = S.result;
  if (!res?.final?.loss || res.final.loss.heatPct === null) return null;
  const c = S.cands[S.pick]?.cand ?? null;
  const m = lambdaOfResult({ limitingAxis: res.final.limitingAxis ?? null, provenance: c?.provenance ?? null, built: c });
  // 原廠配方不走自由配方那條路，lambdaOfResult 兩項都給不出 λ。但它的兩項證據強度是知道的：
  // 熱安定性就是這個藥自己量到的兩個溫度點（25 與 37 °C，見 data/insulin.json 的 activationEnergy）→ λ=1；
  // 輻射靠氫氧自由基速率常數，而整個分子的實測值沒查到（proteinKOH.measured 是 null）→ 全靠類推，λ=0。
  const maker = c?.dataSource === 'maker';
  const stab = m.stability ?? (maker ? 1 : null);
  const mix = m.mix ?? (maker ? (product.model.proteinKOH?.measured == null ? 0 : 1) : null);
  return { heatPct: res.final.loss.heatPct, radPct: res.final.loss.radPct ?? 0, sdHeat: sdFromLambda(stab), sdRad: sdFromLambda(mix), lambda: m.lambda ?? (maker ? Math.min(stab ?? 1, mix ?? 1) : null) };
}

async function runRange() {
  const inp = rInputs(), note = $('rNote'), box = $('rOut');
  box.innerHTML = '';
  if (!inp) { note.textContent = T.rNoResult; return; }
  note.textContent = T.rLoading;
  try {
    const webR = await getR(), t0 = performance.now();
    note.textContent = T.rRunning;
    const g = readMc(await webR.evalRString(mcScript(inp)));
    S.range = g;
    const fold = x => Math.exp(x).toFixed(1); // 對數標準差換成「幾倍」，看得懂的單位
    box.innerHTML = `<p class="note" style="margin:0 0 4px"><b>${esc(T.rDone(fix(g.mid, 2), fix(g.lo, 2), fix(g.hi, 2)))}</b></p>
      <p class="why" style="margin:0">${esc(g.shareHeat === null ? T.rShareNone : T.rShare(Math.round(g.shareHeat * 100), Math.round(g.shareRad * 100)))}</p>
      <p class="why" style="margin:0">${esc(T.rSd(fold(inp.sdHeat), fold(inp.sdRad)))}</p>`;
    note.textContent = T.rWhere(Math.round(performance.now() - t0));
  } catch (e) { note.textContent = T.rFail(e?.message ?? String(e)); }
}

function saveJaspCsv() {
  const res = S.result, inp = rInputs();
  if (!res) { $('rNote').textContent = T.rNoResult; return; }
  const g = S.range, name = `space-medlab-${res.plan.where}-${res.plan.days}d.csv`;
  saveFile(name, toJaspCsv([{
    formulation: L(S.cands[S.pick]?.label ?? { zh: '', en: '' }), place: res.plan.where, days: res.plan.days,
    tempC: fix(res.tempC.mkt.at(-1), 2), doseGy: res.final.doseGy === null ? '' : res.final.doseGy.toPrecision(4),
    predicted_remaining_pct: res.final.remainingPct === null ? '' : fix(res.final.remainingPct, 3),
    ci_low_pct: g ? fix(g.lo, 3) : '', ci_high_pct: g ? fix(g.hi, 3) : '',
    evidence_lambda: inp?.lambda ?? '', source: 'model, not measured',
  }]), 'text/csv');
  $('rNote').textContent = T.rCsvDone(name);
}

async function runTempLog(file) {
  let g;
  try { g = parseTempLog(await file.text()); }
  catch (err) {
    const list = err.issues ?? [{ zh: err.message, en: err.message }];
    $('tlogNote').textContent = `${T.tlogBad}${list.map(x => L(x)).join(T.semi)}`;
    return;
  }
  g.movedToCabin = S.plan.where === 'outside'; // 艙外的溫度由熱模型算，程序只用在艙內或冷藏
  S.tlog = g;
  setPlan({ ...(g.movedToCabin ? { where: 'cabin' } : {}), tempProfile: g.points });
  steady(() => { syncForm(); renderTlogNote(); });
}

// 表單那幾格 → mix.formulation。沒填的一律不放進去，放進去的才會被算到
function mixForm(base) {
  const txt = id => { const v = $(`m-${id}`)?.value.trim(); return v === '' || v === undefined ? null : v; };
  const out = { ...(base ?? {}) };
  const put = (path, v) => { if (v === null) return; let o = out; for (const k of path.slice(0, -1)) o = (o[k] = { ...(o[k] ?? {}) }); o[path.at(-1)] = v; };
  put(['pH'], mixNum('ph')); put(['buffer', 'name'], txt('buffer')); put(['buffer', 'mM'], mixNum('bufferMM'));
  put(['fillMl'], mixNum('fillMl')); put(['headspace', 'ml'], mixNum('headMl')); put(['headspace', 'o2Pct'], mixNum('headO2'));
  put(['container', 'materialId'], txt('material'));
  return Object.keys(out).length ? out : null;
}

// 粉劑與凍乾那幾格：表單蓋在匯入帶進來的那一份上面，一格都沒填就整塊是 null（不是空物件）
function mixSolid(base) {
  const txt = id => { const v = $(`m-${id}`)?.value.trim(); return v === '' || v === undefined ? null : v; };
  const out = { ...(base ?? {}) };
  const put = (k, v) => { if (v !== null) out[k] = v; };
  put('form', txt('scForm')); put('residualMoisturePct', mixNum('scMoisture'));
  put('tgC', mixNum('scTg')); put('tgDryC', mixNum('scTgDry'));
  put('gordonTaylorK', mixNum('scGT')); put('cakeMg', mixNum('scCake'));
  return Object.keys(out).length ? out : null;
}

function addMixCand() {
  const m = S.mix;
  if (!m.active) { m.msg = { zh: UI.zh.mixNeedActive, en: UI.en.mixNeedActive }; return steady(renderMixForm); }
  const st = { lowC: mixNum('lowC'), lowLossPct: mixNum('lowLossPct'), highC: mixNum('highC'), highLossPct: mixNum('highLossPct') };
  const some = Object.values(st).some(x => x !== null);
  const mix = { name: $('m-name').value.trim() || m.active.name, limitPct: mixNum('limitPct') ?? 95, container: 'vial',
    priorClass: $('m-priorClass')?.value || null,
    active: { ...m.active, mgPerMl: mixNum('conc') }, others: m.others, stability: some ? st : null,
    // 分子自己的 25 °C 速率（選填）：半衰期沒填就整塊是 null。出處只是跟著顯示的文字，引擎不讀它
    ownRate: mixNum('ownHalf') !== null ? { halfLifeDays: mixNum('ownHalf'), tempC: 25, source: $('m-ownSrc')?.value.trim() || null } : null,
    // 製劑條件：表單那幾格蓋在匯入帶進來的那一份上面。一格都沒填就整塊是 null（不是空物件）——
    // 空物件會讓 normaliseFormulation 以為「填了但每一格都沒填」，跟「整塊沒填」是兩件事
    formulation: mixForm(m.formulation),
    // 固體那一塊：表單那幾格蓋在匯入帶進來的那一份上面。重構之後那一段與多點安定性是多列的資料，
    // 一張表一列填不下（見 src/intake.js 的 CONDITION），那兩塊仍然只從匯入進來，這裡原樣留著
    solid: mixSolid(m.solid) };
  const bad = validateMix(mix, { pack: S.pack });
  if (bad.length) { m.msg = { zh: bad.map(x => x.zh).join(T.semi), en: bad.map(x => x.en).join('; ') }; return steady(renderMixForm); }
  try {
    const c = makeMixCand(mix);
    if (S.cands.some(x => x.cand.product.id === c.cand.product.id)) { m.msg = { zh: UI.zh.fDup, en: UI.en.fDup }; return steady(renderMixForm); }
    // 加進候選之後表單是一份新的空白配方：畫面也要清，不然上一份的名稱被抄回來，下一份的代號就撞在一起（「已經在候選裡了」）
    S.cands.push(c); S.mix = BLANK_MIX(); clearMixDom(MIX_FIELDS); $('advMix').open = false;
    useCand(S.cands.length - 1);
  } catch (err) { m.msg = { zh: err.issues ? err.issues.map(x => x.zh).join(T.semi) : err.message, en: err.issues ? err.issues.map(x => x.en).join('; ') : err.message }; steady(renderMixForm); }
}

function renderSpectrum() {
  const prov = S.cands[S.pick]?.cand?.provenance, box = $('spec');
  if (!box) return;
  if (!prov) { box.innerHTML = ''; return; }
  // 綁住結果的是哪一軸要看算好的結果。以前讀的 S.runs／S.run 從來沒有人設，永遠退成「兩軸取低」，跟看板、測試報告、CLI 用的不是同一軸
  const c = S.cands[S.pick]?.cand, run = S.result ?? null;
  const m = lambdaOfResult({ limitingAxis: run?.limitingAxis ?? null, provenance: prov, built: c });
  const sp = spectrum(m.lambda);
  box.innerHTML = sp.pct === null
    ? `<p class="says why">${gapTag('notFound')} ${esc(T.specNone)}</p>`
    : `<div class="bar"><span class="pin" style="left:calc(${sp.pct}% - 1px)"></span></div>
       <div class="ends"><span>${esc(T.specPred)}</span><span>${esc(T.specReal)}</span></div>
       <p class="says why">${esc(T.specSays(sp.pct, m.from === 'worst' ? null : axisShort(m.from)))}</p>
       ${sp.worseThanGuessing ? `<p class="says why">${esc(T.specWorse)}</p>` : ''}
       ${m.stabilityWhy ? `<p class="says why">${esc(L(m.stabilityWhy))}</p>` : ''}`;
}

function renderAkin() {
  const prov = S.cands[S.pick]?.cand?.provenance, blk = $('akinBlk');
  if (!prov) { blk.dataset.empty = '1'; blk.hidden = true; $('akin').innerHTML = ''; return; }
  blk.dataset.empty = ''; blk.hidden = S.step !== 3; // 有內容也只在第 3 步開（以前寫死 false：第 0 步的最下面會冒出這一塊）
  const ex = explainMix(prov);
  const chk = c => T.aChk[c] ?? c;
  $('akin').innerHTML = `<p class="note" style="margin:0">${esc(L(ex.headline))}${T.gap}${esc(L(ex.confidence.text))}</p>` + ex.items.map((it, i) => { const sp = spectrum(lambdaOfIngredient(prov[i]).lambda); return `
    <div class="ing" style="box-shadow:inset 5px 0 0 ${sp.css}"><span class="frac">${sp.pct === null ? gapTag('notFound') : esc(T.specFrac(sp.pct))}</span><h3>${esc(it.name)}</h3><span class="kind ${it.grade === '文' ? 'm' : it.grade === '空' ? 'n' : ''}">${esc(L(it.roleName))}</span>
      <p>${esc(L(it.headline))}</p>
      <div class="val">${esc(L(it.value.text))}</div>
      ${it.borrowed.length ? `<p class="why" style="margin:7px 0 2px"><b>${esc(T.aLent)}</b></p><ol class="lent">${it.borrowed.map(b => `<li><b>${esc(b.name)}</b><span class="near">${esc(L(b.likeness))}</span><span class="num">${esc(sig(b.k, 2))}</span>${T.gap}${esc(chk(b.chk))}</li>`).join('')}</ol>` : ''}
      ${it.spread ? `<p class="why" style="margin-top:4px">${esc(L(it.spread.text))}</p>` : ''}
      ${it.caveats.map(c => `<p class="cav">${esc(L(c))}</p>`).join('')}
    </div>`; }).join('');
}

const NEW_FIELDS = [['name', 'fName', 'text'], ['unitsPerMl', 'fUnits', 'number'], ...EXCIPIENT_IDS.map(id => [`ex-${id}`, null, 'number']), ['limitPct', 'fLimit', 'number'],
  ['lowC', 'fLowC', 'number'], ['lowLossPct', 'fLowLoss', 'number'], ['highC', 'fHighC', 'number'], ['highLossPct', 'fHighLoss', 'number']];
function renderNewCand() {
  const s = stockSpec(raw.product), v = id => $(`n-${id}`)?.value ?? '';
  const keep = Object.fromEntries(NEW_FIELDS.map(([id]) => [id, v(id)])); // 重畫（換語言）時不要把使用者填的字清掉
  const box = (id, label, type, val = '') => `<label for="n-${id}">${esc(label)}</label><input id="n-${id}" type="${type}" value="${esc(String(keep[id] || val))}"${type === 'number' ? ' step="any" inputmode="decimal"' : ''}>`;
  $('newCand').innerHTML = `${box('name', T.fName, 'text', `${L(S.cands[S.pick]?.label ?? { zh: '', en: '' })} 2`)}${box('unitsPerMl', T.fUnits, 'number', s.unitsPerMl)}
    <p class="why" style="grid-column:1/-1;margin:2px 0 0">${esc(T.fExcip)}</p>
    ${EXCIPIENT_IDS.map(id => box(`ex-${id}`, short(id), 'number', s.excipients[id])).join('')}
    ${box('limitPct', T.fLimit, 'number', s.limitPct)}
    <p class="why" style="grid-column:1/-1;margin:6px 0 0"><b>${esc(T.fStab)}</b><br>${esc(T.fStabHint)}</p>
    ${box('lowC', T.fLowC, 'number')}${box('lowLossPct', T.fLowLoss, 'number')}${box('highC', T.fHighC, 'number')}${box('highLossPct', T.fHighLoss, 'number')}
    <div style="grid-column:1/-1;display:flex;gap:9px;align-items:center;flex-wrap:wrap"><button type="button" class="btn solid" id="addCand">${esc(T.fAdd)}</button><span id="candErr" class="why" role="status"></span></div>`;
}
function addCand() {
  const num = id => { const t = $(`n-${id}`).value.trim(); return t === '' ? null : Number(t); };
  const ex = {}; for (const id of EXCIPIENT_IDS) { const x = num(`ex-${id}`); if (x !== null) ex[id] = x; }
  const st = Object.fromEntries(['lowC', 'lowLossPct', 'highC', 'highLossPct'].map(k => [k, num(k)]));
  const some = Object.values(st).some(x => x !== null), spec = { name: $('n-name').value.trim() || T.candName.c, unitsPerMl: num('unitsPerMl'),
    excipients: ex, container: stockSpec(raw.product).container, limitPct: num('limitPct'), stability: some ? st : null };
  try {
    const c = makeCand(spec, { zh: spec.name, en: spec.name }, { zh: '', en: '' });
    if (S.cands.some(x => x.cand.product.id === c.cand.product.id && x.spec.limitPct === c.spec.limitPct)) { $('candErr').textContent = T.fDup; return; }
    S.cands.push(c); $('candErr').textContent = ''; $('advNew').open = false; useCand(S.cands.length - 1);
  } catch (err) { $('candErr').textContent = err.issues ? err.issues.map(m => L(m)).join(T.semi) : err.message; }
}

// ── 篩選表：候選配方 × 三個地方 ──
const cellKey = (i, j) => `${i}|${j}`;
function screenCells() {
  return S.cands.flatMap((c, i) => PLACES.map((pl, j) => ({ i, j, pid: c.id, plan: canon({ ...S.plan, ...pl, parts: c.cand.parts }) })));
}
function renderScreen() {
  if (!S.cands.length) return;
  const now = keyOf(canon({ ...S.plan, parts: S.cands[S.pick]?.cand.parts ?? S.plan.parts }));
  const n = { ok: 0, out: 0, no: 0, low: 0 }; let all = 0, gap = false; // 三類分開數：算不出來的不能混進「沒撐過」（九格裡有幾格是候選配方缺安定性數據，根本沒有數字）
  const cell = (i, j, plan) => {
    const x = S.screen.get(cellKey(i, j)), here = i === S.pick && keyOf(plan) === now;
    if (!x) return `<td class="cell num"><span class="why" style="padding:7px 9px;display:block">${esc(T.calc)}</span></td>`;
    all++; const left = x.final.remainingPct, ice = iced(x), v = judge(x, S.cands[i]?.cand ?? null); // 結冰是環境的事，沒有安定性數據照樣看得出來
    n[ice || v === 'out' ? 'out' : GRAY.has(v) ? 'low' : left === null || v !== 'within' ? 'no' : 'ok']++; // 跟這一格顯示的一致：結冰或判定超出＝超出；沒有剩餘含量、或核心軸缺數字（partial）＝算不出來
    gap ||= !ice && left === null;
    const body = ice ? `<span class="ice">${esc(T.frozen)}</span>` : left === null ? gapTag(leftGap(x.final)) : `${glued(mark(x.final, false, v), `${left.toFixed(2)}%`)}`;
    return `<td class="cell num${here ? ' now' : ''}"><button type="button" data-cell="${cellKey(i, j)}"${here ? ` aria-current="true" title="${esc(T.screenNowCell)}"` : ''}>${body}</button></td>`;
  };
  const cells = screenCells(), body = S.cands.map((c, i) => `<tr><td>${esc(L(c.label))}<div class="why">${esc(T.cData)}${T.colon}${esc(fromLabel(c.cand))}</div></td>${
    PLACES.map((pl, j) => cell(i, j, cells.find(q => q.i === i && q.j === j).plan)).join('')}</tr>`).join('');
  $('screen').innerHTML = `<table><thead><tr><th>${esc(T.cCand)}</th>${PLACES.map(pl => `<th class="num">${esc(planName(canon({ ...S.plan, ...pl })))}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>${gap ? gapKey() : ''}`;
  const sum = [n.ok && T.screenOk(n.ok), n.low && T.screenLow(n.low), n.out && T.screenOut(n.out), n.no && T.screenNo(n.no)].filter(Boolean).join(T.sep); // 0 格的那一類不寫出來
  $('pScreen').textContent = `${all ? `${T.screenSum(all, sum)}${T.period}` : ''}${T.screenPick}`;
}
function runScreen(my) { // 每一格都是一次計算，算完一格補一格
  S.screen = new Map();
  for (const c of screenCells()) run(c.plan, false, c.pid).then(x => { if (my !== S.token) return; S.screen.set(cellKey(c.i, c.j), x); steady(renderScreen); }, () => {});
}

// ── 往下看一層（報告裡的鑽取）──
// 四層：整瓶 → 輻射的成分分配 → 同一個分子的四個層次 → 胺基酸。結構層次不再是勾選框：
// 它們是同一個分子的不同放大倍率，不能並列放進瓶子。
const DRILL_NAMES = () => [T.dAll, T.dRad, T.dMol, T.dRes];
// 換配方到重算完之間，S.result 還是上一個配方的：舊結果裡的成分可能已經不在新配方裡（例如拿掉甘油），drilldown() 與 renderMix() 會 throw。
// 這段期間不畫數字，寫一句「正在重算」就好（recompute() 算完會再畫一次）；麵包屑是 drillBody() 一開頭就畫好的，留著還能按。
function renderDrill() { try { drillBody(); } catch { $('drill').innerHTML = `<p class="why">${esc(T.recalc)}</p>`; } }
function drillBody() {
  const r = S.result, d = drilldown({ product, result: r }), lv = Math.min(S.drill, 3);
  const names = DRILL_NAMES();
  $('crumb').innerHTML = names.slice(0, lv + 1).map((n, i) => `${i ? '<i>›</i>' : ''}${i === lv ? `<b>${esc(n)}</b>` : `<button type="button" data-lv="${i}">${esc(n)}</button>`}`).join('');
  const go = (to, label) => `<button type="button" class="go" data-lv="${to}" aria-label="${esc(label)}">${esc(T.dDeeper)} ›</button>`;
  if (lv === 0) {
    const rows = [], none = d.top.axes.filter(a => a.kind === 'none');
    const order = { number: 0, zero: 1, na: 2 }; // 用掉最多的排前面，算出來沒事的、不適用的往後；沒有數字的排在最後，一軸一列、寫是哪一種空
    for (const a of [...d.top.axes].filter(x => x.kind !== 'none').sort((x, y) => order[x.kind] - order[y.kind] || (y.usedFrac ?? 0) - (x.usedFrac ?? 0))) {
      const name = axisShort(a.id), num = a.lostPct === null ? '' : `<span class="num">${esc(fix(a.lostPct, a.lostPct < 0.1 ? 3 : 2))}</span> ${esc(T.dPts(''))}`;
      const used = a.usedFrac === null ? '' : `<em>${esc(T.dUsed(pct(a.usedFrac)))}</em>`;
      const body = a.kind === 'zero' ? `<span>${esc(T.dNo)}</span>` : a.kind === 'na' ? `<em>${esc(L(a.text))}</em>` : `<span>${num}${num && used ? '<br>' : ''}${used}</span>`;
      rows.push(`<div class="r${a.kind === 'na' ? ' off' : ''}"><b>${esc(name)}</b>${body}<span>${a.canDrill ? go(1, name) : ''}</span></div>`);
    }
    for (const a of none) rows.push(`<div class="r"><b>${esc(axisShort(a.id))}</b><span>${gapTag(r.final.axes[a.id].gap.gapKind)}</span><span></span></div>`);
    $('drill').innerHTML = `<h3 class="sub" style="margin-top:0">${esc(d.top.remainingPct === null ? (S.cands[S.pick]?.cand?.dataSource === 'none' ? T.dLostCand(d.top.days) : T.dLostNone(d.top.days)) : T.dLost(d.top.days, fix(d.top.lostPct, 2)))}</h3>
      <div class="rows" style="margin-top:8px">${rows.join('')}</div><p class="why">${esc(T.dAllowNote(d.top.allowancePct, d.top.limitPct))}</p>`;
  } else if (lv === 1) {
    $('drill').innerHTML = `<h3 class="sub" style="margin-top:0">${esc(T.hMix)}</h3><div id="mix"></div>
      <div class="rows" style="margin-top:9px"><div class="r go"><b>${esc(T.insulin)}</b><em>${esc(T.dMol)}</em><span>${go(2, T.insulin)}</span></div></div>`;
    renderMix();
  } else if (lv === 2) {
    $('drill').innerHTML = `<h3 class="sub" style="margin-top:0">${esc(T.dLevelsH)}</h3>
      <div class="ladder" style="margin-top:8px">${[...d.levels].reverse().map(l => {
        const g = GRADE[l.grade] ?? GRADE['—'];
        return `<div class="lv"><span class="ly">${esc(L(l.layer))}</span><span class="nm"><b>${esc(short(l.id))}</b><span class="g ${g.cls}">${esc(g[S.lang])}</span>${l.canDrill ? go(3, L(l.name)) : ''}</span><p>${esc(L(l.text))}</p></div>`;
      }).join('')}</div>`;
  } else {
    const top = d.residues.slice(0, 5), total = d.residueTop.share;
    const bar = s => (s === null ? `<span class="meter none" role="img" aria-label="${esc(T.gapName.notFound)}"></span>` : `<span class="meter" role="img" aria-label="${esc(pct(s))}"><i style="width:${(s * 100).toFixed(1)}%"></i></span>`); // 沒有數字的佔比不能畫成 0 長的長條，也不能讓螢幕報讀念成 0%：換成跟六個軸那張表一樣的斜線底
    $('drill').innerHTML = `<h3 class="sub" style="margin-top:0">${esc(T.dResH)}</h3>
      <div class="rows" style="margin-top:8px">${top.map(x => `<div class="r"><b>${esc(L(x.name))}</b>${bar(x.share)}${x.share === null ? gapTag('notFound') : `<span class="num">${esc(pct(x.share))}</span>`}</div>`).join('')}</div>
      <p class="why">${esc(total === null ? '' : T.dResLine(d.residueTop.count, pct(total)))} ${esc(T.dResNote)}</p>`;
  }
}

// ── 右邊：分析欄 ──
// 會算的三個軸（輻射、溫度、結冰）缺了哪一個，就不能說「在範圍內」：改成「只有某某有數字」，不給綠燈
const seen = pointVerdict;
const haveOf = f => product.axes.map(a => a.id).filter(a => f.axes[a].used !== null && f.axes[a].grade !== '—').map(axisShort).join(T.sep), verdictText = f => (seen(f) === 'partial' ? T.verdictOnly(haveOf(f)) : T.verdict[f.verdict]);
// 點估計旁邊的「含模型誤差的區間」：interval.js 拿 E1 地面回驗的逐筆誤差（data/calib.json）
// 加在參數不確定度外面。誤差表只拿來加寬區間，一個數字都不回頭改。
// 結冰、沒有點估計、或 calib 沒載起來，就整塊不出現——不畫空殼，也不拿參數層冒充整個區間。
// 區間給不給、給哪一種：規則在 src/range.js（CLI 同一份）
const rangeNow = (r, cand = S.cands[S.pick]?.cand ?? null) => { try { return rangeFor({ result: r, built: cand, calib: S.calib, product, limitPct: product.limitPct }); } catch (err) { console.error('interval', err); return null; } };
// 判定：seen 之外多一種 low＝點估計在下限以上、含模型誤差的區間下緣在下限以下。摘要、報告、篩選表、其他放法、看板都用這一個，不然同一份配方這裡灰、那裡綠
// thin＝溫度那一軸借同類文獻、而那一類的速率不到 3 筆（同類彼此差多少算不出來）：1 筆借來的速率撐不起「會過關」，也撐不起「三年都不會碰到下限」（驗收）。
// 判定「超出」照給：那是保守的方向
// endOver 的那一個終點：名字、第幾天、規格（含單位）、是不是最壞情況估的（降解產物那兩列）
function endOverOf(e) {
  const f = e?.first; if (!f) return null;
  const row = e.table.find(r => r.endpointId === f.endpointId);
  return { name: L(row?.name) || f.endpointId, day: f.day, limit: row && row.limit !== null ? `${sig(row.limit, 3)}${row.unit === '%' ? '%' : ` ${row.unit ?? ''}`.trimEnd()}` : '', worst: f.endpointId.startsWith('degradant') };
}
const judge = (x, cand = S.cands[S.pick]?.cand ?? null) => verdictFor(x, cand, () => rangeNow(x, cand), () => endsNow(x, cand)); // 規則在 src/range.js（CLI 同一套）
const GRAY = new Set(['low', 'thin', 'endOver']); // 點估計過關、但還不能說會過關的三種
// 每一個結果各自的終點表：畫面上那一份就是 S.ends；其他放法、其他配方的格子照那個配方自己填的規格算（一次不到 1 毫秒），
// 規格改了就重算。不然同一個配方、同一個規格，主結果說「還不能說會過關」、旁邊的格子說「會過關」
const endsMemo = new WeakMap();
function endsNow(x, cand) {
  if (x === S.result) return S.ends;
  if (!S.kin || !S.pack || !cand?.product) return null;
  const id = S.cands.find(c => c.cand === cand)?.id, sp = (id === undefined ? null : S.specsBy[id]) ?? {}, key = JSON.stringify(sp), m = endsMemo.get(x);
  if (m?.key === key) return m.e;
  let e = null;
  try { e = endsOfRun({ cand, sim: x, product: cand.product, env, priors: S.priors, pack: S.pack, kin: S.kin, plan: x.plan, priorClass: cand === S.cands[S.pick]?.cand ? S.mix.priorClass || null : null, specs: sp }); } catch { e = null; }
  endsMemo.set(x, { key, e });
  return e;
}
function renderRange(r, got = rangeNow(r)) {
  const el = $('sumRange'); if (!el) return;
  if (!got) { el.innerHTML = ''; return; }
  if (got.skip) { el.innerHTML = `<details class="why"><summary>${esc(T.rangeUnvalidated)}</summary><div><p class="why">${esc(L(got.skip))}</p></div></details>`; return; }
  const iv = got.iv;
  const gaps = (iv.gaps ?? []).map(g => `<p class="why">${gapTag(g.gapKind)} ${esc(L(g.what))}</p>`).join('');
  el.innerHTML = iv.lo === null
    ? `<details class="why"><summary>${esc(T.rangeNone)}</summary><div><p class="why">${esc(L(iv.why))}</p>${gaps}</div></details>`
    : `<b>${esc(T.rangeIs(fix(Math.max(0, iv.lo), 1), fix(Math.min(110, iv.hi), 1), Math.round(iv.level * 100)))}</b>
       <details class="why"><summary>${esc(T.rangeWhy)}</summary><div><p class="why">${esc(L(iv.why))}</p>${gaps}</div></details>`;
}
function renderSummary() {
  const r = S.result, f = r.final, left = f.remainingPct, b = baseDiffers() ? S.base.result : null, notes = [], ice = iced(r);
  // 最先出事的是結冰：結冰就是主結論。化學流失的百分比還照液態在算，退到下面當參考
  $('big').innerHTML = ice ? `<span class="word">${esc(T.frozen)}</span>` : left === null ? gapTag(leftGap(f), ' word') : `${left.toFixed(2)}<small>%</small>`;
  $('sumlab').textContent = ice ? iceSay(r).text : T.sumlab(spanOf(r), product.limitPct);
  // 含量在範圍內不等於這一份藥沒事：別的終點算得出數字、卻沒有規格線可比的時候，
  // 那一項是好是壞沒有人知道，所以整頁不給綠燈。胰島素就是這一種——含量 97.69%
  // 在範圍內，可是聚集體算得出 0.36% 而聚集體沒有一體適用的上限。蛋白質藥的保存
  // 期限實際上就是被聚集體決定的，只看含量亮綠燈，等於把最關鍵的那一項擋在視線外。
  const unjudged = (S.ends?.table ?? []).filter(e => e.endpointId !== 'assay' && e.final !== null && e.limit === null);
  // 點估計在下限以上、含模型誤差的區間下緣在下限以下：這不是「在範圍內」，是「還不能說會過關」（驗收：下緣破規格判定卻不變）
  const range = ice ? null : rangeNow(r);
  const jv = judge(r), cand = S.cands[S.pick]?.cand ?? null;
  const eo = jv === 'endOver' ? endOverOf(S.ends) : null;
  $('verdict').innerHTML = eo
    ? `<span class="verdict partial" style="--s:var(--mute)">${esc(T.verdictEndOverLong(eo.name, sig(eo.day, 4), eo.limit))}</span>`
    : jv === 'thin'
    ? `<span class="verdict partial" style="--s:var(--mute)">${esc(T.verdictThinLong(cand.prior.refRate.n))}</span>`
    : jv === 'low'
    ? `<span class="verdict partial" style="--s:var(--mute)">${esc(T.verdictRangeLow(fix(Math.max(0, range.iv.lo), 1), sig(product.limitPct, 3), Math.round(range.iv.level * 100)))}</span>`
    : unjudged.length && seen(f) === 'within'
    ? `<span class="verdict partial" style="--s:var(--mute)">${esc(T.verdictUnjudged(unjudged.map(e => (e.name ? L(e.name) : e.endpointId)).join(T.sep)))}</span>`
    : mark(f, true);
  if (ice) notes.push(left === null ? noLeftWhy() : T.iceNote(spanOf(r), left.toFixed(2))); // 結冰又算不出剩餘含量（缺安定性數據）：那一句也要寫，不然取樣表整欄的「我沒查到」沒有交代
  else {
    if (left === null) notes.push(noLeftWhy());
    if (r.daysToLimit !== null) notes.push(T.first(axisShort(r.limitingAxis), since(r, r.daysToLimit * DAY)));
    if (r.daysToLimit !== null && r.limitingAxis === 'temperature' && thinPrior(cand)) notes.push(T.outThin(cand.prior.refRate.n)); // 超出也一樣：天數是借來的 1 筆速率算的，要講
    else if (S.long && S.long !== r && thinPrior(cand)) notes.push(T.noLongThin(cand.prior.refRate.n)); // 1 筆借來的速率不往三年後推
    else if (S.long && S.long !== r) notes.push(S.long.daysToLimit !== null ? T.keepGoing(Math.round(S.long.daysToLimit), axisShort(S.long.limitingAxis)) : seen(f) === 'partial' ? T.keepGoing3Only(haveOf(f)) : T.keepGoing3);
  }
  if (!ice && b && left !== null && b.final.remainingPct !== null && Math.abs(left - b.final.remainingPct) >= .005) notes.push(T.vsBase(left > b.final.remainingPct ? T.more : T.less, Math.abs(left - b.final.remainingPct).toFixed(2)));
  const gaps = axesGap(f, f.unknownAxes); if (gaps) notes.push(T.unknownAx(gaps));
  // 判定那一行被區間佔走時，「別的終點沒有規格可比」那一條不可以跟著消失（胰島素兩條都中）
  if (GRAY.has(jv) && unjudged.length) notes.push(T.unjudgedAlso(unjudged.map(e => (e.name ? L(e.name) : e.endpointId)).join(T.sep)));
  if (eo?.worst) notes.push(T.endOverWorst);
  if (eo && thinPrior(cand)) notes.push(`${T.verdictThinLong(cand.prior.refRate.n)}${T.period}`.trimEnd()); // 判定那一行被終點佔走時，速率借來的那一條也要講
  $('sumnote').textContent = notes.join(T.gap); $('sumAsk').innerHTML = askHtml(askIds(f));
  renderRange(r, range ?? rangeNow(r));
}
const gradeOf = (r, id) => { const a = r.final.axes[id]; return honestGrade(S.cands[S.pick]?.cand, id, id === 'freezing' && a.grade !== '—' && a.used !== null && r.thermal.model !== 'ambient' ? '算' : a.grade); }; // 艙外會不會結冰是熱模型算的；「不能結冰」這條界線才是文獻寫的。借同類速率的溫度軸降成「理」（src/grade.js）
const borrowedWhy = (r, id) => (gradeOf(r, id) !== r.final.axes[id].grade && borrowedGrade(S.cands[S.pick]?.cand, id) ? L(BORROWED_WHY) : ''); // 等級被降了才講為什麼
const mark = (f, text = false, v = seen(f)) => { const label = v === 'low' ? T.verdictLow : v === 'thin' ? T.verdictThin : v === 'endOver' ? T.verdictEndOver : verdictText(f); return `<span class="verdict ${GRAY.has(v) ? 'partial' : v}" style="--s:var(--${{ within: 'good', out: 'crit', unknown: 'mute', partial: 'mute', low: 'mute', thin: 'mute' }[v]})"${text ? '' : ` title="${esc(label)}"`}>${text ? esc(label) : ''}</span>`; };
function renderBase() {
  const d = baseDiffers(), bp = S.base.plan, same = bp.parts.join() === S.plan.parts.join();
  $('baseNote').textContent = d ? `${T.baseIs}${planName(bp)}${T.comma}${S.plan.days} ${T.dayU}${same ? '' : `${T.comma}${partsName(bp.parts)}`}` : T.sameBase;
  const had = [$('setBase'), $('useBase')].includes(document.activeElement); $('setBase').disabled = $('useBase').disabled = !d;
  if (had && !d) $('baseNote').focus({ preventScroll: true }); // 按下去之後這兩顆變成不能按，焦點會不見：放到旁邊那句說明上（它寫著現在跟基準一樣）
}
function renderAxes() {
  const r = S.result, b = baseDiffers() ? S.base.result : null;
  const rows = product.axes.map(ax => {
    const a = r.final.axes[ax.id], na = a.grade === '—', bu = b?.final.axes[ax.id].used ?? null, slope = r.slopes[ax.id].perDay;
    const g = gradeOf(r, ax.id);
    const val = a.used === null && !na ? gapTag(a.gap.gapKind) : esc(na ? L(product.grades['—'].name) : ax.id === 'freezing' ? (a.used ? T.frozen : T.notFrozen) : `${pct(a.used)}${a.used >= 1 ? ` ${T.over}` : ''}`);
    const tick = bu === null || na ? '' : `<b style="left:calc(${Math.min(100, bu * 100).toFixed(2)}% - 1px)" title="${esc(T.base)}"></b>`;
    const meter = a.used === null || na ? '<div class="meter none"></div>' : `<div class="meter${a.used >= 1 ? ' full' : ''}">${a.used > 0 ? `<i style="width:${Math.min(100, a.used * 100).toFixed(2)}%"></i>` : ''}${tick}</div>`;
    const cite = list => (list?.length ? `<br>${esc(T.src)}${list.map(srcLink).join(esc(T.sep))}` : '');
    const said = g === '空' ? '' : `${borrowedWhy(r, ax.id) ? `${esc(borrowedWhy(r, ax.id))}<br>` : ''}${esc(L(a.why))}${cite(a.sources)}`; // 「空」那幾格的原文就是「沒查到」，會跟「沒人量過」打架：沒有數字的列改由 gap 說是哪一種空、附出處
    const why = a.used === null && !na ? `${esc(L(a.gap.why))}${cite(a.gap.sources)}${said && `<br>${said}`}` : said;
    const body = a.used === null ? `<details><summary>${esc(T.whyNone)}</summary><div class="why">${why}</div></details>${askHtml(askIds(r.final).filter(id => id === ax.id))}` : `<div class="why">${why}</div>`; // 提需求的那一句排在摺疊區外面
    const per = slope === null || na || ax.id === 'freezing' ? '' : `${slope < 0 ? '−' : '+'}${sig(Math.abs(slope) * 100, 2)}%`;
    return `<tr class="top"><td><b>${esc(L(ax.name))}</b></td><td class="num">${val}${meter}</td><td class="num">${esc(per)}</td><td>${g === '空' ? '' : `<span class="g ${GRADE[g].cls}" title="${esc(L(product.grades[g].text))}">${esc(L(product.grades[g].name))}</span>`}</td></tr><tr class="sub"><td colspan="4">${body}</td></tr>`;
  });
  $('axes').innerHTML = `<table><thead><tr><th>${esc(T.cAxis)}</th><th class="num">${esc(T.cUsed)}</th><th class="num">${esc(T.cDay)}</th><th>${esc(T.cGrade)}</th></tr></thead><tbody>${rows.join('')}</tbody></table>${r.final.unknownAxes.length ? gapKey() : ''}${b ? `<p class="why">${esc(T.baseTick)}</p>` : ''}`;
}
// ── 含量以外的終點 ──
// 報告多一塊表：每一列一個終點，最上面一句「最先出事的是哪一個終點、第幾天」。
// 三件事畫面這一層非做不可（摺起來就等於沒講），判斷在 src/endpoints.js，這裡只負責排版：
//   1. row.notes（規格線只能當參考、數字是換算出來的不是量到的）排在摺疊區「外面」。
//   2. 兩種缺口分開標：沿用既有的 gapTag（◆ 沒人量過／◇ 我沒查到），而且不寫「缺數據」。
//      標成「沒人量過」的列把證據（出處）也列出來——那一格是商機，沒有證據就不該這樣標。
//   3. 三態的格子（這一趟有沒有發射振動）：false 是「確定沒有」、null 是「不知道」，兩者分開寫。
const tri = v => (v === null || v === undefined ? T.endsTri.unknown : v ? T.endsTri.yes : T.endsTri.no);
function endEvents(ev) { // 微粒那一列真正有內容的部分
  if (!ev) return '';
  const bits = [T.endsFreeze(ev.freezeThawCycles), T.endsFrozen(sig(ev.daysFrozen, 3)),
    `${T.endsLaunch}${T.colon}${tri(ev.launchVibration)}`, `${T.endsLanding}${T.colon}${tri(ev.returnLanding)}`];
  return `<div class="chips" style="margin-top:5px">${bits.map(x => `<i>${esc(x)}</i>`).join('')}</div>`;
}
function renderEndpoints() {
  const box = $('ends'), head = $('endsFirst'), blk = $('endsBlk');
  if (!box || !blk) return;
  const e = S.ends;
  if (!e || !e.table.length) { blk.dataset.empty = '1'; blk.hidden = true; box.innerHTML = ''; head.textContent = ''; return; }
  blk.dataset.empty = ''; blk.hidden = S.step !== 3; // 同 renderAkin：只在第 3 步開
  const nameOf = id => { const r = e.table.find(x => x.endpointId === id); return r ? L(r.name) : id; };
  head.textContent = e.first ? T.endsFirst(nameOf(e.first.endpointId), sig(e.first.day, 4)) : T.endsNoFirst;
  const cite = list => (list?.length ? `<br>${esc(T.src)}${list.map(srcLink).join(esc(T.sep))}` : '');
  const rows = e.table.map(r => {
    const u = unit(r.unit) ? ` ${unit(r.unit)}` : '';
    const val = r.final === null
      ? (r.grade === '—' ? esc(L(product.grades['—'].name)) : gapTag(r.gap.gapKind))
      : esc(`${big(r.final, 4)}${u}`);
    const lim = r.limit === null ? `<span class="why">${esc(T.endsNoLimit)}</span>` : esc(`${r.direction === 'down' ? '≥' : '≤'} ${big(r.limit, 4)}${u}`);
    const day = r.daysToLimit === null ? '' : esc(sig(r.daysToLimit, 4));
    const g = `<span class="g ${GRADE[r.grade].cls}" title="${esc(L(product.grades[r.grade].text))}">${esc(L(product.grades[r.grade].name))}</span>`;
    // 非摺不可的那幾句：每一句自己一塊 .note，排在摺疊區外面
    const pinned = r.notes.map(n => `<p class="note">${esc(L(n.text))}</p>`).join('');
    const evidence = r.gap?.opportunity && r.gap.evidence.length ? `<p class="why">${esc(T.endsEvidence)}${r.gap.evidence.map(srcLink).join(esc(T.sep))}</p>` : '';
    const also = r.extra?.limits?.pharmacopoeiaSplit && r.extra.limits.alsoApplies
      ? `<p class="why">${esc(T.endsAlso)}${esc(`${L(r.extra.limits.alsoApplies.whose)}${T.colon}${r.extra.limits.alsoApplies.testId}`)}${cite([r.extra.limits.alsoApplies.note ? L(r.extra.limits.alsoApplies.note) : null].filter(Boolean))}</p>`
      : '';
    const why = `<div class="why">${esc(L(r.why))}${r.limitSource ? `<br>${esc(T.cSpec)}${T.colon}${esc(L(r.limitSource))}` : ''}${cite(r.sources)}</div>`;
    const folded = `<details><summary>${esc(T.whyNone)}</summary>${why}</details>`;
    const body = `${pinned}${evidence}${also}${endEvents(r.extra?.events)}${folded}`;
    return `<tr class="top"><td><b>${esc(L(r.name))}</b></td><td class="num">${val}</td><td class="num">${lim}</td><td class="num">${day}</td><td>${g}</td></tr><tr class="sub"><td colspan="5">${body}</td></tr>`;
  });
  const bad = e.problems.length ? `<p class="why">${esc(T.endsProblem)}${esc(e.problems.map(x => `${x.where}${T.colon}${x.message}`).join(T.semi))}</p>` : '';
  box.innerHTML = `<table><thead><tr><th>${esc(T.cEnd)}</th><th class="num">${esc(T.cNow)}</th><th class="num">${esc(T.cSpec)}</th><th class="num">${esc(T.cWhen)}</th><th>${esc(T.cGrade)}</th></tr></thead><tbody>${rows.join('')}</tbody></table>${e.table.some(r => r.grade === '空') ? gapKey() : ''}${bad}${solidKinHtml()}`;
}

// 固態機轉判定（19 條 f(α)）：只有使用者聲明了固體（粉劑或凍乾）才出現。
// 有固體自己的多點資料就跑 identify；沒有就照實說要什麼才能判。只是診斷，不回頭改任何終點。
function solidKinHtml() {
  const solid = S.cands[S.pick]?.cand?.solid ?? null;
  if (!solid) return '';
  const pts = solid.stability?.points ?? null;
  if (!Array.isArray(pts) || !pts.length) return `<p class="why">${esc(T.skNeed)}</p>`;
  try {
    const diag = solidkinIdentify(pts);
    if (!diag.best) return `<p class="why">${esc(T.skH)}${esc(T.colon)}${esc(L(diag.why))}</p>`;
    const name = SOLIDKIN_MODELS[diag.best.id]?.name;
    const tied = (diag.tied ?? []).map(t => (typeof t === 'string' ? t : t.id)).filter(id => id !== diag.best.id);
    return `<p class="says">${esc(T.skBest(diag.best.id, name ? L(name) : '', tied.length))}</p>
      <details class="why"><summary>${esc(T.skWhy)}</summary><div>${[L(diag.why), L(SK_AMBIGUITY), T.skCaveat].map(x => `<p class="why">${esc(x)}</p>`).join('')}</div></details>`;
  } catch (err) { console.error('solidkin', err); return ''; }
}

// 算「含量以外的終點」。便宜（只是照算好的溫度歷程再跑一遍），所以在主執行緒算，不進 worker。
// 算不出來不擋報告：整塊留空，其餘照舊
// 終點表上面那兩格（每日最大劑量、降解產物總量規格）：跟著配方走，換配方不可以把上一個藥的劑量帶過去（驗收 B2 同一類的錯）
const specsNow = () => S.specsBy[S.pid ?? ''] ?? {};
function syncSpecs() { const sp = specsNow(); for (const [id, k] of [['e-dose', 'maxDailyDoseMg'], ['e-tot', 'totalDegradantPct']]) { const el = $(id); if (el && document.activeElement !== el) el.value = sp[k] ?? ''; } }
function readSpecs() {
  const bad = [], num = id => { const v = $(id)?.value.trim() ?? ''; return v === '' ? null : Number(v); };
  const dose = num('e-dose'), tot = num('e-tot'), sp = {};
  if (dose !== null) { if (Number.isFinite(dose) && dose > 0) sp.maxDailyDoseMg = dose; else bad.push('dose'); }
  if (tot !== null) { if (Number.isFinite(tot) && tot > 0 && tot <= 100) sp.totalDegradantPct = tot; else bad.push('tot'); }
  S.specsBy[S.pid ?? ''] = sp; S.specBad = bad; renderSpecMsg();
  if (S.result) { computeEndpoints(S.result); steady(() => { renderResults(); renderAlts(); board?.draw(); }); } // 其他放法與看板的判定也看規格
}
// 不合法的值不默默丟掉：講出來（驗收 B3 同一類的錯）。換語言時照現在的狀態重寫
function renderSpecMsg() {
  const el = $('e-msg'); if (!el) return; const bad = S.specBad ?? [];
  el.textContent = bad.length ? bad.map(k => T.eBad(k === 'dose' ? T.eDoseLbl : T.eTotLbl, k === 'dose' ? T.eBadDose : T.eBadTot)).join(' ') : T.eSpecNote; el.classList.toggle('bad', bad.length > 0);
}
function computeEndpoints(r) { // 規則在 src/ends-run.js（CLI 同一份）
  try { S.ends = endsOfRun({ cand: S.cands[S.pick]?.cand ?? null, sim: r, product, env, priors: S.priors, pack: S.pack, kin: S.kin, plan: S.plan, priorClass: S.mix.priorClass || null, specs: specsNow() }); }
  catch (err) { console.error('endpointsFor', err); S.ends = null; }
}

let vecPid = null; // 界線面是拿哪一個候選的 product 算的
function ensureVector() { // 換了候選配方，安定性常數與下限都跟著換，界線面要用新的 product 重算；沒有自己的安定性數據就整張不畫——那張圖的高度就是等效溫度，畫出來等於拿原廠的數據講這個配方
  const host = $('vec'), none = S.cands[S.pick]?.cand?.dataSource === 'none';
  if (none) { if (vecPid !== 'none') { host.innerHTML = `<p class="note">${esc(T.vNoHeat)}</p>`; vec = null; vecPid = 'none'; } return false; }
  if (!vec || vecPid !== S.pid) { host.innerHTML = ''; vec = createVector(host, { product, freezeC: FREEZE }); vecPid = S.pid; }
  return true;
}
function renderVector() {
  const r = S.result; if (!r) return; if (!ensureVector()) { $('vecKey').innerHTML = ''; return; } const b = baseDiffers() ? S.base.result : null, dpm = product.model.daysPerMonth.value;
  const design = (x, name, color, long) => {
    const days = TL.endDay(x), cm = cumMkt(x), ice = iceDay(x), at = (d, of = x) => ({ m: d / dpm, gy: doseAt(of, d) }); // days：這一份的最後一天（有上行或回程時比 plan.days 多）
    const tipAt = (d, c, left) => `<b>${esc(name)}</b><br>${esc(T.dayN(+d.toFixed(1)))}${T.colon}${esc(T.vEq)} ${fix(c, 1)} °C${T.comma}${sig(doseAt(x, d), 2)} Gy${d >= ice ? `${T.comma}${esc(T.wasFrozen)}` : left === null ? '' : `${T.comma}${esc(T.left)} ${left.toFixed(2)}%`}`;
    const pts = x.t.map((d, i) => ({ ...at(d), c: cm[i], tip: tipAt(d, cm[i], x.remainingPct[i]) }));
    const marks = x.daysToLimit === null ? [] : [{ ...at(x.daysToLimit), c: mktAt(x, cm, x.daysToLimit), label: `✕ ${axisShort(x.limitingAxis)}`, tip: `<b>${esc(name)}</b><br>${esc(T.first(axisShort(x.limitingAxis), since(x, x.daysToLimit * DAY)))}` }];
    let ext = null; // 照這樣繼續放（最多三年）會走到哪裡
    if (long && long !== x && x.daysToLimit === null) {
      const lc = cumMkt(long), stop = long.daysToLimit ?? TL.endDay(long), ep = []; long.t.forEach((d, i) => { if (d > days && d < stop) ep.push({ ...at(d, long), c: lc[i] }); });
      const end = { ...at(stop, long), c: mktAt(long, lc, stop) }; ep.push(end);
      ext = { pts: ep, hit: long.daysToLimit === null ? null : { ...end, label: T.vHit(Math.round(stop)), short: T.vHitS(Math.round(stop)), tip: `<b>${esc(name)}</b><br>${esc(T.vHitTip(Math.round(stop), axisShort(long.limitingAxis)))}` } };
    }
    return { name, sub: iced(x) ? T.frozen : x.final.remainingPct === null ? '' : `${T.left} ${x.final.remainingPct.toFixed(2)}%`, color, pts, marks, minC: x.thermal.minC, maxC: x.thermal.maxC, ext };
  };
  const ends = x => `${planName(x.plan)}${T.comma}${sig(TL.endDay(x) / dpm, 2)} ${T.months}${T.comma}${sig(x.final.doseGy, 2)} Gy${T.comma}${T.vEq} ${fix(cumMkt(x).at(-1), 0)} °C`;
  const designs = [design(r, T.cur, COL.cur, S.long)], shown = new Set([keyOf(r.plan)]); if (b) { designs.push(design(b, T.base, COL.base, null)); shown.add(keyOf(b.plan)); }
  const others = S.alts.filter(a => a.result && !shown.has(keyOf(a.plan))).map(({ plan, result: x }) => {
    const c = cumMkt(x).at(-1), out = x.daysToLimit !== null || iced(x), far = c > 40 || c < -10;
    return { m: TL.endDay(x) / dpm, gy: x.final.doseGy, c, out, name: `${shortPlan(plan)}${out ? ` ✕${axisShort(iced(x) && x.limitingAxis !== 'freezing' ? 'freezing' : x.limitingAxis)}` : ''}${far ? T.paren(`${fix(c, 0)} °C`) : ''}`,
      tip: `<b>${esc(planName(plan))}</b><br>${x.final.remainingPct === null || iced(x) ? '' : `${esc(T.left)} ${x.final.remainingPct.toFixed(2)}%${T.comma}`}${fix(x.thermal.minC, 0)}${T.to}${fix(x.thermal.maxC, 0)} °C${T.comma}${esc(T.vEq)} ${fix(c, 0)} °C${out ? `<br>${esc(T.first(axisShort(iced(x) && x.limitingAxis !== 'freezing' ? 'freezing' : x.limitingAxis), since(x, iceAt(x) * DAY)))}` : ''}` };
  });
  vec.set({ designs, others, aria: T.vAria(`${T.cur}${T.colon}${ends(r)}`, b ? `${T.base}${T.colon}${ends(b)}` : ''),
    labels: { time: T.vx, dose: T.vy, temp: T.vz, ice: T.vIce(fix(FREEZE, 2)), move: T.vMove, wallTip: (c, gy, m) => esc(T.vWall(fix(c, 1), sig(gy, 2), +m.toFixed(1), product.limitPct)) } });
  vec.cursor(S.cursor / DAY / dpm);
  const none = axesGap(r.final, r.final.unknownAxes.filter(a => !CORE.includes(a))), line = t => `<span class="key" style="flex-basis:100%">${esc(t)}</span>`;
  $('vecKey').innerHTML = `<span class="key"><i style="--c:${COL.cur}"></i>${esc(T.cur)}</span>${b ? `<span class="key"><i style="--c:${COL.base}"></i>${esc(T.base)}</span>` : ''}${designs[0].ext ? `<span class="key"><i style="--c:${COL.cur};border-top-style:dashed"></i>${esc(T.vExt)}</span>` : ''}${others.length ? `<span class="key">○ ${esc(T.others)}</span>` : ''}<span class="key">✕ ${esc(T.used1)}</span>${r.thermal.maxC - r.thermal.minC > 1 ? `<span class="key">${esc(T.range)}</span>` : ''}<span class="key"><i class="box" style="--c:#8f959b"></i>${esc(T.vLimit(product.limitPct))}</span><span class="key"><i class="box" style="--c:${COL.ice}"></i>${esc(T.vIcePlane(fix(FREEZE, 2)))}</span><button type="button" class="btn" id="vecReset">${esc(T.reset)}</button>${line(T.vNote(sig((100 - product.limitPct) / radLossPct(product, 1), 2)))}${r.plan.parts.includes('solution') ? '' : line(T.vWallWhole)}${none ? line(T.notOnPlot(none)) : ''}`;
}
const glued = (icon, text) => { const i = text.search(/[ ,，]/); return `<span style="white-space:nowrap">${icon} ${esc(i < 0 ? text : text.slice(0, i))}</span>${i < 0 ? '' : esc(text.slice(i))}`; }; // 記號跟後面第一個詞綁在一起：欄位窄的時候記號不會自己掉在一行（記號是獨立的小方塊，不換行空格綁不住它）
function renderAlts() {
  const now = keyOf(S.plan), rows = S.alts.map((a, i) => {
    const x = a.result, name = planName(a.plan), me = keyOf(a.plan) === now, tr = me ? '<tr class="now" data-here tabindex="-1">' : '<tr>'; if (!x) return `${tr}<td>${esc(name)}</td><td colspan="4" class="why">${esc(T.calc)}</td></tr>`; // data-here：按了「套用」之後鍵盤焦點停在這一列（見 holdFocus）
    const left = x.final.remainingPct, v = judge(x), ice = iced(x), iceD = ice ? iceAt(x) : Infinity, lim = x.daysToLimit ?? Infinity, when = Math.min(lim, iceD); // 結冰可能早於算得出來的那幾軸（lim），也可能是唯一看得出來的一件事
    const eo = v === 'endOver' ? endOverOf(endsNow(x, S.cands[S.pick]?.cand ?? null)) : null;
    const first = when < Infinity ? `${axisShort(iceD < lim ? 'freezing' : x.limitingAxis)}${T.comma}${since(x, when * DAY)}` : eo ? `${eo.name}${T.comma}${since(x, eo.day * DAY)}` : v === 'within' ? T.never : v === 'low' ? T.verdictLow : v === 'thin' ? T.verdictThin : v === 'partial' ? T.onlyNum(haveOf(x.final)) : T.verdict[x.final.verdict]; // 沒有數字的軸不能當成沒事
    const range = `${fix(x.thermal.minC, 0)}${T.to}${fix(x.thermal.maxC, 0)}\u00a0°C`; // 欄位夠寬就自己一欄，不夠寬就寫在放法底下（index.html 的 .wo、.wn）
    return `${tr}<td>${esc(name)}<div class="wn">${range}</div></td><td class="num">${ice ? esc(T.frozen) : left === null ? gapTag(leftGap(x.final)) : `${left.toFixed(2)}%`}</td><td class="num wo">${range}</td><td>${glued(mark(x.final, false, v), first)}</td><td>${me ? `<span class="kind m">${esc(T.nowUsing)}</span>` : `<button type="button" class="btn" data-apply="${i}">${esc(T.apply)}</button>`}</td></tr>`;
  });
  $('alts').innerHTML = `<table><thead><tr><th>${esc(T.cDesign)}<div class="wn">${esc(T.cTemp)}</div></th><th class="num">${esc(T.cLeft)}</th><th class="num wo">${esc(T.cTemp)}</th><th>${esc(T.cFirst)}</th><th></th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}
function renderMatrix() {
  const sel = new Set(S.plan.parts), [cp, ca] = S.cell, letter = g => (S.lang === 'en' ? GRADE[g].en : GRADE[g].zh), c = part(cp).cells[ca];
  const rows = product.parts.map(p => `<tr class="${sel.has(p.id) ? 'in' : ''}"><td><span class="sw" style="--c:${TIER_COLORS[tierOf(p.id)]}"></span> ${esc(short(p.id))}</td>${product.axes.map(a => { const x = p.cells[a.id];
    return `<td><button type="button" data-cell="${p.id}|${a.id}" aria-pressed="${p.id === cp && a.id === ca}" aria-label="${esc(`${short(p.id)} × ${L(a.name)}${T.colon}${L(product.grades[x.grade].name)}`)}"><span class="g ${GRADE[x.grade].cls}">${esc(letter(x.grade))}</span></button></td>`; }).join('')}</tr>`);
  $('matrix').innerHTML = `<p class="why" style="margin:0 0 6px">${Object.keys(GRADE).map(g => `<span class="g ${GRADE[g].cls}">${esc(letter(g))}</span> ${esc(L(product.grades[g].name))}`).join('　')}</p><table><thead><tr><th>${esc(T.cPart)}</th>${AXS[S.lang].map(n => `<th style="text-align:center"><span>${esc(n)}</span></th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
  $('cell').innerHTML = `<div class="note"><b>${esc(short(cp))} × ${esc(L(product.axes.find(a => a.id === ca).name))}</b>　<span class="g ${GRADE[c.grade].cls}">${esc(L(product.grades[c.grade].name))}</span><br>${esc(L(c.text))}${c.source ? `<br><span class="why">${esc(T.src)}${srcLink(c.source)}</span>` : ''}</div>`;
}
function radLoss(parts, gy, seconds) { // 用引擎本身算：同樣的總劑量，換一組成分
  const go = startRun(product, { parts }), st = { tempC: 20, doseRateGyPerS: gy / seconds, frozen: 0, sealed: true, uvWm2: 0, g: 0 };
  go.push({ t: 0, ...st }); go.push({ t: seconds, ...st }); return go.snapshot().loss.radPct;
}
function renderMix() { // 第二層：氫氧自由基分給誰。容器 #mix 由 renderDrill 先放進畫面
  const r = S.result, ids = r.plan.parts, whole = ids.includes('solution'), use = whole ? product.parts.filter(p => p.solute !== null).map(p => p.id) : ids;
  const v = radicalShares(product, use), isProt = s => s.solute === product.model.protein, who = s => (isProt(s) ? T.insulin : short(s.id)), prot = v.shares.find(isProt), out = [`<p>${esc(whole ? T.mixAll : T.mixSel)}</p>`];
  if (v.complete && v.shares.length) {
    const tone = ['#191919', '#7f8690', '#c3c7cc', '#e1e3e6'], rows = [...v.shares].sort((a, b) => b.share - a.share);
    out.push(`<div class="sharebar" role="img" aria-label="${esc(rows.map(s => `${who(s)} ${pct(s.share)}`).join(T.sep))}">${rows.map((s, i) => `<i style="width:${(s.share * 100).toFixed(2)}%;background:${tone[Math.min(i, 3)]}"></i>`).join('')}</div>`);
    out.push(`<div class="scroll"><table><thead><tr><th>${esc(T.cPart)}</th><th class="num">${esc(T.cShare)}</th><th class="num">${esc(T.cK)}</th><th class="num">${esc(T.cConc)}</th></tr></thead><tbody>${rows.map((s, i) =>
      `<tr class="top"><td><span class="sw" style="--c:${tone[Math.min(i, 3)]};border-radius:2px"></span> ${esc(who(s))}</td><td class="num">${pct(s.share)}</td><td class="num">${sig(s.kOH, 3)}${s.basis === 'residueSum' ? `<div class="why">${esc(T.sumK)}</div>` : ''}</td><td class="num">${sig(s.concMolPerL * 1000, 3)}</td></tr><tr class="sub"><td colspan="4"><div class="why">${esc(T.cWhere)}${T.colon}${s.sources.map(srcLink).join(esc(T.sep))}${s.where ? `${T.comma}${esc(L(s.where))}` : ''}${s.pH ? `${T.comma}pH ${esc(s.pH)}` : ''}</div></td></tr>`).join('')}</tbody></table></div>
      <p class="why">${esc(T.cK)}${T.colon}${esc(T.kUnit)}${T.semi}${esc(T.cConc)}${T.colon}${esc(T.mM)}</p>`);
    if (prot && v.shares.length === 1) out.push(`<p class="note">${esc(T.mixOne)}</p>`);
    if (!prot) out.push(`<p class="note">${esc(T.mixNo)}</p>`);
    if (prot && v.shares.length > 1) { const sec = r.plan.days * DAY; let a = null, all = null; try { a = radLoss(use, r.final.doseGy, sec); all = radLoss(['chains'], r.final.doseGy, sec); } catch { /* 沒有劑量就不寫這一句 */ } // 劑量是在軌那幾天累積的（上行、回程的地面段沒有太空的劑量），時間用在軌天數
      if (a !== null && all !== null) out.push(`<p class="note">${esc(T.mixLoss(spanOf(r), sig(a, 3), sig(all, 3)))}</p>`); }
    const notes = rows.filter(s => s.note).map(s => `<li><b>${esc(who(s))}</b>${T.colon}${esc(L(s.note))}</li>`);
    if (prot) notes.push(`<li><b>${esc(T.insulin)}</b>${T.colon}${esc(L(product.model.proteinKOH.measuredNote))}</li>`);
    for (const n of v.notCompeting) notes.push(`<li>${esc(T.notIn)}<b>${esc(short(n.id))}</b>${T.colon}${esc(L(n.reason))}</li>`);
    notes.push(`<li>${esc(T.mixCaveat)}</li>`); out.push(`<ul class="plain">${notes.join('')}</ul>`);
  } else out.push(`<p class="note">${esc(L(v.why))}</p>`);
  $('mix').innerHTML = out.join('');
}
function renderEnv() {
  const r = S.result, E = r.environment, sw = spaceWeatherNow(env), now = spaceWeather(env).now, out = r.plan.where === 'outside', th = r.thermal, ids = new Set(), fin = finishes.finishes[r.plan.finish];
  const row = (name, q, value, note) => { (q.sourceIds ?? []).forEach(i => ids.add(i)); return `<tr class="top"><td><b>${esc(name)}</b></td><td class="num">${esc(value ?? qv(q))}</td><td><span class="kind${q.kind === 'measured' ? ' m' : ''}">${esc(T.kind[q.kind])}</span></td></tr><tr class="sub"><td colspan="3"><div class="why">${esc(note ?? L(q.note))}${q.dataTime ? ` ${esc(T.measuredAt(utc(utcMs(q.dataTime) / 1000)))}` : ''}</div></td></tr>`; };
  const rows = [row(T.eDose, E.doseRatePerDay), row(T.eTemp, E.tempC)];
  if (out) {
    const sh = th.eclipseFraction, shade = sh.min === null ? '' : T.shadeFrac(Math.round(sh.min * 100), Math.round(sh.max * 100));
    rows.push(row(T.eThermal, { kind: 'derived' }, `${fix(th.minC, 1)}${T.to}${fix(th.maxC, 1)} °C`, `${L(th.note)}${T.gap}${T.mktIs(fix(th.mktC, 1))}${th.minutesToFreeze === null ? '' : T.gap + T.freezeIn(dur(th.minutesToFreeze * 60))}${shade && T.gap + shade}`));
    rows.push(row(T.eFinish, { kind: fin.alpha.kind, sourceIds: [...fin.alpha.sourceIds, ...fin.eps.sourceIds] }, `α ${fin.alpha.value} · ε ${fin.eps.value}`, `${L(fin.name)}${T.colon}${L(fin.alpha.note)}`));
    if (r.plan.insulationMm > 0) { const k = finishes.insulation.k; rows.push(row(T.eInsul, k, `${r.plan.insulationMm} ${T.mm} · ${sig(k.value, 3)} ${unit(k.unit)}`, `${L(finishes.insulation.name)}${T.colon}${L(k.note)}`)); }
    rows.push(row(T.eSun, env.outside.solarWm2));
  }
  rows.push(row(T.ePress, E.pressurePa), row(T.eG, E.g), row(T.eUv, E.uvWm2), row(T.eProton, sw.protons, undefined, `${L(sw.protons.note)}${T.gap}${T.wx.pfuIs}`), row(T.eKp, sw.kp));
  if (now.xray.value !== null) rows.push(row(T.eXray, now.xray, `${now.xray.flareClass ?? ''} · ${sig(now.xray.value, 3)} W/m²`)); if (now.windSpeed.value !== null) rows.push(row(T.eWind, now.windSpeed, `${Math.round(now.windSpeed.value)} ${T.wx.kms}`));
  rows.push(
    row(T.eScale, { ...sw.scales.S, sourceIds: sw.scales.S.sourceIds }, `${sw.scales.R.value}${T.slash}${sw.scales.S.value}${T.slash}${sw.scales.G.value}`, `${T.scaleNote}${T.gap}${L(sw.protonEvent.note)}`),
    row(T.eOrbit, env.orbit.epoch, T.orbitV(fix(env.orbit.inclination.value, 2), fix(env.orbit.meanMotion.value, 2)), `${L(env.orbit.epoch.note)}${T.gap}${T.epochAt(utc(utcMs(env.orbit.epoch.value) / 1000))}`));
  const all = [...env.sources, ...finishes.sources], list = [...ids].map(i => all.find(s => s.id === i)).filter(Boolean);
  $('env').innerHTML = `<table><thead><tr><th>${esc(T.cItem)}</th><th class="num">${esc(T.cValue)}</th><th>${esc(T.cKind)}</th></tr></thead><tbody>${rows.join('')}</tbody></table>
    <p class="why">${esc(T.snap(utc(utcMs(env.fetchedAt) / 1000)))}${OPEN ? '' : esc(T.gap + T.snapOnly)}</p>${OPEN ? `<div class="row2"><button type="button" class="btn" id="refresh"${S.msg?.[0] === 'wait' ? ' disabled' : ''}>${esc(T.refresh)}</button><span class="why" id="live" role="status" data-here tabindex="-1" style="align-self:center">${esc(msgText())}</span></div>` : ''}
    <details><summary>${esc(T.sources)}</summary><ul class="plain">${list.map(s => `<li>${esc(s.org)}${T.colon}<a href="${href(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a></li>`).join('')}</ul></details>`;
}
const assumptions = r => [...r.assumptions.map(L), ...product.model.assumptions.filter(a => !SUPERSEDED.has(a)).map(L), ...(env.saa?.boundary?.note ? [`${T.wx.saa}${T.colon}${L(env.saa.boundary.note)}`] : []), ...(Number.isFinite(env.cabin?.humidityPct?.value) ? [T.rhAssume(env.cabin.humidityPct.value)] : []), ...T.visual];
function renderAssume() { $('assume').innerHTML = `<ul class="plain">${assumptions(S.result).map(a => `<li>${esc(a)}</li>`).join('')}</ul>`; }
function reportText() {
  const r = S.result, f = r.final, b = baseDiffers() ? S.base.result : null, o = [], E = r.environment, line = (k, v) => o.push(`  ${k}${T.colon}${v}`);
  const cand = S.cands[S.pick]?.cand ?? null;
  o.push(T.rTitle, `${T.rAt}${T.colon}${utc(Date.now() / 1000)}`, `${T.rVer}${T.colon}${S.version ? T.rVerIs(S.version.build, S.version.date) : T.rVerDev}`, '', `[${T.rProduct}]`, `  ${L(product.name)}`, '');
  // 安定性數據從哪來、組配方時借了什麼、哪個輸入沒用上：畫面上在候選卡與「這一份怎麼組的」，報告拿出去給別人看時也要帶著（驗收：報告少了關鍵警語）
  if (cand) o.push(`[${T.rData}]`, `  ${T.cData}${T.colon}${fromLabel(cand)}`, ...(cand.ownRateDropped ? [`  ${L(cand.ownRateDropped)}`] : []), ...(cand.issues ?? []).filter(i => i.zh !== cand.ownRateDropped?.zh).map(i => `  - ${L(i)}`), ''); // 沒用上那一句已經寫在上面，不重複
  o.push(`[${T.rParts}]`, `  ${partsName(r.plan.parts)}${T.colon}${r.plan.parts.map(id => L(part(id).name)).join(T.semi)}`, '', `[${T.rDesign}]`);
  line(T.where, planName(r.plan)); line(T.days, r.plan.days); line(T.sealed, r.plan.sealed ? T.sealedYes : T.sealedNo); line(r.uplink ? T.startOrbit : T.start, utc(r.plan.startUnixS)); // 有上行時引擎的開始時間是進到在軌那一刻，交到發射場在那之前
  if (r.uplink || r.returnTrip) { // 這一趟的每一段：畫面上的任務表同一份
    o.push('', `[${T.rLegs}]`);
    for (const g of missionLegs(r)) line(L(g.name), T.legLine(dur(g.days * DAY), legTemp(r, g), legLost(r, g) ?? T.gapName[leftGap(f)], legLeft(r, g) ?? T.gapName[leftGap(f)]));
    const w = legLive(r) ? worstLeg(r) : null; if (w && w.lostPct > 0) o.push(`  ${T.legWorst(L(w.name), w.lostPct.toFixed(2), w.sharePct === null ? '—' : Math.round(w.sharePct))}`);
  }
  const froze = iced(r); o.push('', `[${T.rResult}]`); // 最先出事的是結冰：跟畫面上的摘要一樣先寫結冰，化學流失的百分比退到後面當參考
  if (froze) { o.push(`  ${T.frozen}${T.colon}${iceSay(r).text}`); if (f.remainingPct !== null) o.push(`  ${T.iceNote(spanOf(r), f.remainingPct.toFixed(2))}`); }
  else line(T.sumlab(spanOf(r), product.limitPct), f.remainingPct === null ? `${T.gapName[leftGap(f)]}${T.paren(noLeftWhy())}` : `${f.remainingPct.toFixed(2)}%`);
  const rg = froze ? null : rangeNow(r);
  const jv = judge(r);
  const eo = jv === 'endOver' ? endOverOf(S.ends) : null;
  line(T.rVerdict, eo ? `${T.verdictEndOverLong(eo.name, sig(eo.day, 4), eo.limit)}${eo.worst ? `${T.period}${T.endOverWorst}` : ''}` : jv === 'thin' ? T.verdictThinLong(cand.prior.refRate.n) : jv === 'low' ? T.verdictRangeLow(fix(Math.max(0, rg.iv.lo), 1), sig(product.limitPct, 3), Math.round(rg.iv.level * 100)) : verdictText(f));
  if (rg) { // 含模型誤差的區間：畫面給什麼，報告就寫什麼，連同為什麼
    const iv = rg.iv;
    o.push(`  ${rg.skip ? `${T.rRange}${T.colon}${T.rangeUnvalidated}` : iv.lo === null ? `${T.rRange}${T.colon}${T.rangeNone}` : T.rangeIs(fix(Math.max(0, iv.lo), 1), fix(Math.min(110, iv.hi), 1), Math.round(iv.level * 100))}`); // rangeIs 自己就帶「含模型誤差的區間」
    o.push(`      ${L(rg.skip ?? iv.why)}`, ...(iv?.gaps ?? []).map(g => `      ${T.gapName[g.gapKind]}${T.colon}${L(g.what)}`));
  }
  if (!froze && r.daysToLimit !== null) o.push(`  ${T.first(axisShort(r.limitingAxis), since(r, r.daysToLimit * DAY))}`);
  if (!froze && r.daysToLimit !== null && r.limitingAxis === 'temperature' && thinPrior(cand)) o.push(`  ${T.outThin(cand.prior.refRate.n)}`); // 畫面摘要有這一句，報告也要有
  line(T.eDoseTotal, `${sig(f.doseGy, 3)} Gy`); if (r.plan.where === 'outside') line(T.eThermal, `${fix(r.thermal.minC, 1)}${T.to}${fix(r.thermal.maxC, 1)} °C`);
  o.push('', `[${T.rAxes}]`);
  for (const ax of product.axes) { // 沒有數字的軸寫是哪一種空與理由；「空」那一格的原文就是「沒查到」，不再並列
    const a = f.axes[ax.id], g = gradeOf(r, ax.id), none = a.used === null && a.grade !== '—', v = a.grade === '—' ? L(product.grades['—'].name) : none ? T.gapName[a.gap.gapKind] : ax.id === 'freezing' ? (a.used ? T.frozen : T.notFrozen) : pct(a.used);
    o.push(`  ${L(ax.name)}${T.colon}${v}${g === '空' ? '' : T.paren(L(product.grades[g].name))}`, ...(none ? [`      ${L(a.gap.why)}`] : []), ...(borrowedWhy(r, ax.id) ? [`      ${borrowedWhy(r, ax.id)}`] : []), ...(g === '空' ? [] : [`      ${L(a.why)}`]));
  }
  if (axesGap(f, f.unknownAxes)) o.push(`  ${GAP_KINDS.map(k => `${T.gapName[k]}${T.colon}${T.gapKey[k]}`).join(T.semi)}`);
  { const ids = askIds(f); if (ids.length) o.push(`  ${T.askText(ids.map(id => L(product.axes.find(a => a.id === id).name)).join(T.sep), ASK_URL)}`); } // 報告是純文字：網址照寫
  // 含量以外的終點與證據強度：畫面上有、報告以前沒有（驗收 B10：拿報告出去的人看不到聚集體、降解產物，也看不到這份有幾成是推的）
  const e = S.ends;
  if (e?.table?.length) {
    const nameOf = id => L(e.table.find(x => x.endpointId === id)?.name ?? { zh: id, en: id });
    const sp = specsNow();
    o.push('', `[${T.hEnds}]`, ...(sp.maxDailyDoseMg || sp.totalDegradantPct ? [`  ${T.rSpecs(sp.maxDailyDoseMg ?? null, sp.totalDegradantPct ?? null)}`] : []), `  ${e.first ? T.endsFirst(nameOf(e.first.endpointId), sig(e.first.day, 4)) : T.endsNoFirst}`);
    for (const x of e.table) {
      const u = unit(x.unit) ? ` ${unit(x.unit)}` : '';
      const v = x.final === null ? (x.grade === '—' ? L(product.grades['—'].name) : T.gapName[x.gap.gapKind]) : `${big(x.final, 4)}${u}`;
      line(L(x.name), `${v}${T.paren(x.limit === null ? T.endsNoLimit : `${x.direction === 'down' ? '≥' : '≤'} ${big(x.limit, 4)}${u}`)}${x.grade === '空' || x.grade === '—' ? '' : ` ${L(product.grades[x.grade].name)}`}`);
    }
  }
  if (cand?.provenance) {
    const m = lambdaOfResult({ limitingAxis: r.limitingAxis ?? null, provenance: cand.provenance, built: cand }), sp = spectrum(m.lambda);
    o.push('', `[${T.rEvid}]`, `  ${sp.pct === null ? T.specNone : T.rEvidIs(sp.pct, m.from === 'worst' ? null : axisShort(m.from))}`, ...(sp.worseThanGuessing ? [`  ${T.specWorse}`] : []), ...(m.stabilityWhy ? [`  ${L(m.stabilityWhy)}`] : []));
  }
  if (b) { o.push('', `[${T.rBase}]`); line(T.base, `${planName(b.plan)}${T.comma}${b.plan.days} ${T.dayU}${T.comma}${partsName(b.plan.parts)}`); line(T.cLeft, `${b.final.remainingPct === null ? T.gapName[leftGap(b.final)] : `${b.final.remainingPct.toFixed(2)}%`} → ${froze ? T.frozen : f.remainingPct === null ? T.gapName[leftGap(f)] : `${f.remainingPct.toFixed(2)}%`}`); }
  o.push('', `[${T.rEnv}]`); for (const [k, q] of [[T.eDose, E.doseRatePerDay], [T.eTemp, E.tempC], [T.ePress, E.pressurePa], [T.eG, E.g], [T.eUv, E.uvWm2]]) line(k, `${qv(q)}${T.paren(T.kind[q.kind])}`);
  o.push(`  ${T.snap(utc(utcMs(env.fetchedAt) / 1000))}`);
  const sh = f.radicals; if (sh.complete && sh.shares.length > 1) { o.push('', `[${T.rMix}]`); for (const s of sh.shares) line(s.solute === product.model.protein ? T.insulin : short(s.id), pct(s.share)); }
  o.push('', `[${T.rSrc}]`, ...[...new Set(product.axes.flatMap(ax => [...f.axes[ax.id].sources, ...(f.axes[ax.id].gap?.sources ?? [])]))].map(s => `  - ${L(s)}`), `  - ${T.credits}`, '', `[${T.rAssume}]`, ...assumptions(r).map(a => `  - ${a}`));
  return o.join('\n');
}
function renderReport() { $('reportText').textContent = reportText(); $('copied').textContent = ''; }
function renderResults() { renderMission(); renderSummary(); renderScreen(); renderVerdictLine(); renderPullTable(); renderBase(); renderAxes(); renderEndpoints(); renderVector(); renderMatrix(); renderDrill(); renderEnv(); renderAssume(); renderReport(); renderChart(); renderFx(); renderSpectrum(); }

// ── 固定的字、表單 ──
function renderPartsBoxes() {
  const sum = $('adv1')?.querySelector('span[data-t="adv1n"]'); if (sum) sum.textContent = T.advN(product.parts.length); // 成分數跟著配方走，不要寫死 10
  const note = $('adv1')?.querySelector('[data-t="partsNote2"]'); if (note) note.textContent = `${T.partsNote2N(product.parts.length)}${T.partsNote2}`; // 同上：這一句也不能寫死「這十個」，不然會跟上面那個（9 項）打架
  $('parts').innerHTML = product.parts.map(p => `<label style="--c:${TIER_COLORS[tierOf(p.id)]}"><input type="checkbox" id="p-${p.id}" value="${p.id}"><span class="sw"></span><span>${esc(short(p.id))}</span><em>${esc(L(p.layer))}</em></label>`).join('');
}
// 第 4 節的抬頭：下限與它的出處跟著候選配方走。renderStatic() 只在開場與換語言時跑，換配方時要自己再畫一次，不然抬頭寫原廠的 90%、同一頁的摘要與鑽取寫 80%
function renderLimitNote() {
  const n = product.limitPct, a = 100 - n, src = product.model.limit.sources; // sources 空的＝這個下限不是藥典那條，不能再接原廠標示的出處
  $('pAxes').innerHTML = `${esc(T.pAxes(n, a))}${T.gap}${src.length ? `${esc(T.pLimitSrc(n, a))}${T.gap}${esc(T.src)}${src.map(srcLink).join(esc(T.sep))}` : esc(T.pLimitOwn(n))}`;
}
function renderStatic() {
  T = UI[S.lang]; document.documentElement.lang = S.lang === 'zh' ? 'zh-Hant' : 'en'; document.title = T.title;
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = T[el.dataset.t];
  $('lang').textContent = T.other; $('sub').textContent = T.sub(L(product.name)); renderLimitNote(); $('gl').setAttribute('aria-label', T.gl); $('daysN').setAttribute('aria-label', T.days);
  renderPartsBoxes(); renderMixForm(); renderAkin(); renderSpectrum(); renderSpecMsg();
  $('presets').innerHTML = `${Object.keys(PRESETS).map(k => `<button type="button" class="btn" data-preset="${k}">${esc(T.presets[k])}</button>`).join('')}<span id="partsNote" class="why" role="status" style="align-self:center"></span>`;
  $('where').innerHTML = ['cabin', 'cold', 'outside'].map(w => `<label><input type="radio" name="where" id="w-${w}" value="${w}"><span>${esc(T.wh[w])}</span></label>`).join('');
  $('finish').innerHTML = Object.entries(finishes.finishes).map(([id, f]) => `<option value="${id}">${esc(L(f.name))} · α ${f.alpha.value} · ε ${f.eps.value}</option>`).join('');
  $('speed').innerHTML = [1, 60, 600].map((v, i) => `<option value="${v}">${esc(T.sp[i])}</option>`).join(''); $('speed').value = S.speed;
  $('tabs').innerHTML = Object.keys(T.tabs).map(k => `<button type="button" role="tab" data-tab="${k}" aria-selected="${k === S.tab}">${esc(T.tabs[k])}</button>`).join('');
  $('views').innerHTML = ['mission', '3d'].map(v => `<button type="button" role="tab" data-view="${v}" aria-selected="${v === S.view}">${esc(T.views[v])}</button>`).join(''); $('views').setAttribute('aria-label', T.viewsLabel);
  $('steps').firstElementChild.innerHTML = ''; renderSteps(); renderCands(); renderNewCand();
  $('open').querySelector('.stepcards').innerHTML = T.stepCards.map((c, i) => `<li><b>${i + 1}</b><h3>${esc(c.h)}</h3><p>${esc(c.p)}</p></li>`).join('');
  $('openNote').textContent = T.openNote(L(product.name));
  $('adv2').querySelector('summary').innerHTML = `<b>${esc(T.advLabel)}</b>${esc(T.advN(T.adv2.length))}<span>${esc(T.adv2.join(T.sep))}</span>`;
  $('whereNote').textContent = T.whereNote;
  syncClock(); syncForm(); renderPulls(); renderValid();
}
// 開場那張「它準不準」：拿 data/calib.json 的地面回驗（每個藥只餵第 353 天以前的實測，
// 預測窗外每一個實測時間點），畫成預測對實測的散點。沒有資料就整塊不出現，不畫空殼。
// 窗取 353 天：那一格藥最多（38 個藥、70 點），而且「拿一年內的數據推一年之後」正是使用者會做的事。
const VALID_WINDOW = 353;
function renderValid() {
  const box = $('valid'); if (!box) return;
  const c = S.calib;
  const pts = c?.rows?.filter?.(r => r.method === 'engine' && r.basis === 'initial' && r.windowDays === VALID_WINDOW && r.predictedPct !== null && r.observedPct !== null) ?? [];
  if (!pts.length) { box.innerHTML = ''; return; }
  const flat = new Map((c.rows ?? []).filter(r => r.method === 'flat' && r.basis === 'initial' && r.windowDays === VALID_WINDOW && r.predictedPct !== null).map(r => [`${r.seriesId}|${r.tDays}`, r]));
  let win = 0, lose = 0, tie = 0;
  for (const q of pts) { const f = flat.get(`${q.seriesId}|${q.tDays}`); if (!f) continue; const a = Math.abs(q.errorPp), b = Math.abs(f.errorPp); if (Math.abs(a - b) <= 1e-9) tie++; else if (a < b) win++; else lose++; }
  const mae = pts.reduce((t2, q) => t2 + Math.abs(q.errorPp), 0) / pts.length;
  const series = new Set(pts.map(q => q.seriesId)).size;
  // 三種用法分開講驗到哪裡（驗收：首頁只公布有長期數據的那一種，讀起來像三種都驗過）
  const priorRows = (c.rows ?? []).filter(r => r.method === 'prior' && r.basis === 'initial');
  const priorAll = new Set(priorRows.map(r => r.nameEn)).size, priorGot = new Set(priorRows.filter(r => r.predictedPct !== null && r.observedPct !== null).map(r => r.nameEn)).size;
  const nLo = c.noiseFloorPp?.low ?? 5.6, nHi = c.noiseFloorPp?.high ?? 19.9;
  // 座標：兩軸同刻度（0 到 110），對角線就是 45 度，±雜訊帶才不會歪
  const W = 430, H = 300, M = { l: 43, r: 10, t: 8, b: 34 }, lo = 0, hi = 110;
  const X = v => M.l + (v - lo) / (hi - lo) * (W - M.l - M.r), Y = v => H - M.b - (v - lo) / (hi - lo) * (H - M.t - M.b);
  const band = `${X(lo)},${Y(lo + nLo)} ${X(hi - nLo)},${Y(hi)} ${X(hi)},${Y(hi)} ${X(hi)},${Y(hi - nLo)} ${X(lo + nLo)},${Y(lo)} ${X(lo)},${Y(lo)}`;
  const ticks = [0, 25, 50, 75, 100];
  const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(T.validAria(pts.length))}" style="width:100%;height:auto;display:block">
    <polygon points="${band}" fill="var(--mute)" opacity=".16"/>
    <line x1="${X(lo)}" y1="${Y(lo)}" x2="${X(hi)}" y2="${Y(hi)}" stroke="var(--mute)" stroke-dasharray="4 3" stroke-width="1"/>
    ${ticks.map(v => `<line x1="${X(v)}" y1="${Y(lo)}" x2="${X(v)}" y2="${Y(lo) + 4}" stroke="var(--mute)"/><text x="${X(v)}" y="${Y(lo) + 16}" text-anchor="middle" font-size="10.5" fill="var(--mute)">${v}</text>`).join('')}
    ${ticks.map(v => `<line x1="${X(lo) - 4}" y1="${Y(v)}" x2="${X(lo)}" y2="${Y(v)}" stroke="var(--mute)"/><text x="${X(lo) - 7}" y="${Y(v) + 3.5}" text-anchor="end" font-size="10.5" fill="var(--mute)">${v}</text>`).join('')}
    <text x="${(X(lo) + X(hi)) / 2}" y="${H - 4}" text-anchor="middle" font-size="11" fill="var(--ink)">${esc(T.validX)}</text>
    <text x="12" y="${(Y(lo) + Y(hi)) / 2}" text-anchor="middle" font-size="11" fill="var(--ink)" transform="rotate(-90 12 ${(Y(lo) + Y(hi)) / 2})">${esc(T.validY)}</text>
    ${pts.map(q => `<circle cx="${X(Math.min(hi, q.observedPct))}" cy="${Y(Math.min(hi, q.predictedPct))}" r="3" fill="var(--ink)" opacity=".5"><title>${esc(`${q.nameEn} · ${T.dayN(q.tDays)}`)}</title></circle>`).join('')}
  </svg>`;
  box.innerHTML = `<h3 class="sub">${esc(T.validH)}</h3><p class="lead" style="margin:2px 0 6px">${esc(T.validLead)}</p>${svg}
    <p class="note" style="margin:6px 0 0"><b>${esc(T.validSays(pts.length, series, sig(mae, 2)))}</b>${T.gap}${esc(T.validVsFlat(win, lose, tie))}</p>
    <p class="why" style="margin:5px 0 0">${esc(T.validNoise(nLo, nHi))}</p>
    <p class="why" style="margin:5px 0 0">${esc(T.validTier)}</p>
    <p class="why" style="margin:5px 0 0">${esc(T.validByWindow(byWindow(c)))}</p>
    <p class="why" style="margin:5px 0 0">${esc(T.validUses(series, priorGot, priorAll))}</p>
    <details style="margin-top:5px"><summary>${esc(T.validHow)}</summary><p class="why">${esc(T.validHowBody)}</p></details>`;
}
// 填了半衰期卻沒用上（D3）：不能說「沒有自己的安定性數據」，使用者明明填了；理由在候選卡上那一句
const noLeftWhy = () => { const c = S.cands[S.pick]?.cand; return c?.dataSource === 'none' ? (c.ownRateDropped ? T.noLeftDropped : T.noLeftCand) : T.noLeft; }; // 沒有自己的安定性數據時，叫人去選「整瓶藥水」是錯的提示：那一層的溫度與結冰已經算不出來
function syncForm() {
  const p = S.plan, out = p.where === 'outside';
  for (const q of product.parts) { const box = $(`p-${q.id}`); if (box) box.checked = p.parts.includes(q.id); } // 剛換候選配方時勾選框還是上一份的（renderPartsBoxes 還沒重畫）：少掉的那一層沒有框，不能當成一定在
  if (!$('w-cabin')) return; // 啟動時 useCand 會比 renderStatic 早一步跑到這裡，那時這些控制項還沒建出來；renderStatic 自己會再叫一次
  for (const w of ['cabin', 'cold', 'outside']) $(`w-${w}`).checked = p.where === w;
  $('finish').value = p.finish; $('insul').value = p.insulationMm; $('insulOut').textContent = p.insulationMm ? `${p.insulationMm} ${T.mm}` : T.noInsul; $('days').value = $('daysN').value = p.days; $('sealed').checked = p.sealed;
  for (const id of ['finish', 'insul']) { $(id).disabled = !out; document.querySelector(`label[for="${id}"]`).classList.toggle('off', !out); }
  $('finishHelp').textContent = out ? T.finishHelp : T.finishOff; $('start').textContent = `${utc(startS())} ${p.uplink ? T.startUp : T.startNote}`;
  document.querySelector('[data-t="start"]').textContent = p.uplink ? T.startOrbit : T.start; // 有上行時引擎的開始時間是到太空站那一刻（交到發射場在那之前）
  renderMission(); // 第一屏的任務表跟第 2 步的控制項是同一份計畫
  if (S.pulls && S.pulls.some(d => d > p.days)) S.pulls = null; // 天數縮短到取樣日後面：回到建議的時間表
  if ($('pulls').children.length) renderPulls();
}
function wire() {
  $('steps').addEventListener('click', e => { const n = e.target.closest('[data-go]')?.dataset.go; if (n) setStep(+n); });
  $('goRun').addEventListener('click', () => setStep(3)); $('goOwn').addEventListener('click', () => { // 「放我自己的配方」直接打開自己配的那一區、游標放在藥名格（驗收：以前只跳到第一步，自己配的那一區還是收著的）
    setStep(1, false); $('advMix').open = true; const box = $('m-seek'); if (box) { box.scrollIntoView({ block: 'center' }); box.focus({ preventScroll: true }); } });
  $('go2').addEventListener('click', () => setStep(2)); $('go3').addEventListener('click', () => setStep(3));
  $('back2').addEventListener('click', () => setStep(1)); $('back3').addEventListener('click', () => setStep(2));
  $('pulls').addEventListener('change', e => { if (e.target.id === 'pullDays') setPulls(e.target.value); });
  $('pulls').addEventListener('click', e => { if (e.target.id === 'pullReset') { S.pulls = null; steady(() => { renderPulls(); if (S.result) renderPullTable(); }); } });
  $('parts').addEventListener('change', e => setParts(product.parts.map(p => p.id).filter(id => $(`p-${id}`).checked)));
  $('presets').addEventListener('click', e => { const k = e.target.dataset.preset; if (k) setParts(PRESETS[k] ?? product.parts.map(p => p.id)); });
  $('where').addEventListener('change', e => setPlan({ where: e.target.value }));
  $('views').addEventListener('click', e => { const v = e.target.closest('[data-view]')?.dataset.view; if (v && v !== S.view) setView(v); });
  $('legs').addEventListener('change', onLegChange);
  $('pdf').addEventListener('click', () => print()); addEventListener('beforeprint', beforePrint); addEventListener('afterprint', afterPrint);
  addEventListener('keydown', e => { // E：把樣品放在準心瞄到的地方。輸入框裡打字時不算
    if (e.code !== 'KeyE' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')) return;
    if (!(S.view === '3d' && stage?.mode === 'inside' && stage.inside && board)) return; // 只在 3D 那一頁：任務那一頁按 E 不該把樣品放到看不見的地方
    const h = stage.inside.aimAt($('gl')); if (!h) return;
    e.preventDefault();
    if (h.kind === 'hatch' && !h.to) { openAdd(h); return; } // 空艙口：挑一個艙接上去
    board.pick(h);
  });
  addEventListener('keydown', e => { // X：拆掉自己接上去的那一艙（原本就有的 12 個拆不掉）
    if (e.code !== 'KeyX' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')) return;
    if (!(S.view === '3d' && stage?.mode === 'inside' && stage.inside)) return;
    const h = stage.inside.aimAt($('gl')); if (!h) return;
    const def = stage.inside.defs?.get(h.module); if (!def?.addedFrom) return;
    e.preventDefault();
    if (stage.inside.removeModule(h.module)) say(T.rmDone(L(def.name)));
  });
  $('rRun').addEventListener('click', runRange);
  $('rCsv').addEventListener('click', saveJaspCsv);
  $('tlogOpen').addEventListener('click', () => $('t-file').click());
  $('tlogTpl').addEventListener('click', () => saveFile('space-lab-temperature-log-template.csv', TLOG_TEMPLATE, 'text/csv'));
  $('tlogClear').addEventListener('click', () => { S.tlog = null; setPlan({ tempProfile: null }); steady(() => { syncForm(); renderTlogNote(); }); });
  $('t-file').addEventListener('change', e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void runTempLog(f); });
  for (const id of ['t-low', 't-high']) $(id).addEventListener('change', () => renderTlogNote()); // 保存範圍只影響那一句話，不用重算
  $('finish').addEventListener('change', e => setPlan({ finish: e.target.value }));
  $('insul').addEventListener('input', e => { $('insulOut').textContent = +e.target.value ? `${e.target.value} ${T.mm}` : T.noInsul; });
  $('insul').addEventListener('change', e => setPlan({ insulationMm: +e.target.value }));
  $('days').addEventListener('input', e => { $('daysN').value = e.target.value; });
  const days = e => setPlan({ days: Math.min(1095, Math.max(1, Math.round(+e.target.value) || 1)) }); $('days').addEventListener('change', days); $('daysN').addEventListener('change', days);
  $('sealed').addEventListener('change', e => setPlan({ sealed: e.target.checked }));
  $('setBase').addEventListener('click', () => { S.base = { plan: { ...S.plan }, result: S.busy ? null : S.result }; if (!S.busy) steady(renderResults); }); // 還在算：先空著，算完由 recompute() 補上，不能拿上一份設計的結果充數
  $('useBase').addEventListener('click', () => setPlan({ ...S.base.plan, days: S.plan.days }));
  // 視窗矮的時候圖表在畫面外：左欄底下貼一條「圖表在下面」，圖露出一半以上就收起來
  $('more').addEventListener('click', () => { $('time').scrollIntoView({ block: 'end', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); $('tabs').querySelector('[aria-selected="true"]')?.focus({ preventScroll: true }); });
  if ('IntersectionObserver' in window) { const seen = new Map(), io = new IntersectionObserver(es => { for (const e of es) seen.set(e.target, e.intersectionRatio); $('more').hidden = S.step !== 3 || Math.max(...seen.values()) >= .5; }, { root: $('view'), threshold: [0, .25, .5, .75, 1] }); io.observe($('chart')); io.observe($('wx')); } // 太空天氣那一頁的圖在 #wx，其他分頁在 #chart，沒顯示的那一個算 0
  $('lang').addEventListener('click', () => { S.lang = S.lang === 'zh' ? 'en' : 'zh'; try { localStorage.setItem('lab-lang', S.lang); } catch { /* 存不了就算了 */ } steady(() => { renderStatic(); renderWx(); board?.draw(true); if (S.result) { renderResults(); renderAlts(); tele = ''; moved(true); } }); });
  $('tabs').addEventListener('click', e => { const k = e.target.dataset.tab; if (!k) return; S.tab = k; for (const el of $('tabs').children) el.setAttribute('aria-selected', el.dataset.tab === k); e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' }); renderChart(); });
  for (const id of ['e-dose', 'e-tot']) $(id).addEventListener('change', readSpecs);
  $('endsCsv').addEventListener('click', () => { if (S.ends) saveFile(`space-lab-endpoints-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(endpointRows(S.ends), ENDPOINT_COLS), 'text/csv'); });
  $('play').addEventListener('click', () => setPlaying(!S.playing)); $('now').addEventListener('click', goNow);
  $('mapBtn').addEventListener('click', () => { const big = $('side').classList.toggle('big'); $('mapBtn').setAttribute('aria-expanded', big); $('mapKey').hidden = !big; }); $('speed').addEventListener('change', e => { S.speed = +e.target.value; });
  $('alts').addEventListener('click', e => { const i = e.target.dataset.apply; if (i !== undefined) { const a = S.alts[+i].plan; setPlan({ where: a.where, ...(a.where === 'outside' ? { finish: a.finish, insulationMm: a.insulationMm } : {}) }); } });
  $('matrix').addEventListener('click', e => { const k = e.target.closest('[data-cell]')?.dataset.cell; if (k) { S.cell = k.split('|'); steady(renderMatrix); } });
  $('cands').addEventListener('click', e => { const i = e.target.closest('[data-pick]')?.dataset.pick; if (i !== undefined) useCand(+i); });
  $('mixForm').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.pick) { const box = $(b.dataset.which === 'active' ? 'm-seek' : 'm-oseek'); box.value = b.dataset.pick; S.mix.picks = null; return void seekDrug(b.dataset.which); }
    if (b.id === 'intakeOpen') return $('m-file').click();
    if (b.id === 'stabOpen') return $('m-stab').click();
    if (b.id === 'stabTpl') return saveFile('space-lab-stability-template.csv', STABILITY_TEMPLATE, 'text/csv');
    if (b.id === 'intakeTpl') return saveFile('space-lab-formulation-template.csv', INTAKE_TEMPLATE, 'text/csv');
    if (b.id === 'intakeSave') return saveFile(`space-lab-formulation-${new Date().toISOString().slice(0, 10)}.json`, toIntakeJson(S.mix), 'application/json');
    if (b.id === 'mixSeek') return void seekDrug('active');
    if (b.id === 'mixSeekO') return void seekDrug('other');
    if (b.id === 'mixAddOther') return addMixOther();
    if (b.id === 'mixMake') return addMixCand();
    const d = b.dataset.drop; if (d !== undefined) { S.mix.others.splice(+d, 1); steady(renderMixForm); }
  });
  $('mixForm').addEventListener('change', e => { // 選了檔案：讀完就把 input 清掉，同一個檔案才選得了第二次
    if (e.target.id !== 'm-file' && e.target.id !== 'm-stab') return;
    const which = e.target.id, f = e.target.files?.[0]; e.target.value = '';
    if (f) void (which === 'm-stab' ? runStability(f) : runIntake(f));
  });
  $('mixForm').addEventListener('keydown', e => { if (e.key === 'Enter' && String(e.target.id).startsWith('m-')) { e.preventDefault(); if (e.target.id === 'm-seek') seekDrug('active'); else if (e.target.id === 'm-oseek') seekDrug('other'); } });
  $('newCand').addEventListener('click', e => { if (e.target.id === 'addCand') addCand(); });
  $('screen').addEventListener('click', e => {
    const k = e.target.closest('[data-cell]')?.dataset.cell; if (!k) return;
    const [i, j] = k.split('|').map(Number), swapped = i !== S.pick; if (swapped) useCand(i, false);
    const before = S.token; setPlan({ ...PLACES[j], parts: S.cands[i].cand.parts });
    if (swapped && S.token === before) recompute(); // 換了配方但設計一模一樣：keyOf 看不出來，要自己重算，不然畫面會拿上一個配方的數字配新的名字
    steady(() => { renderCands(); renderPartsBoxes(); syncForm(); });
  });
  for (const id of ['crumb', 'drill']) $(id).addEventListener('click', e => { const lv = e.target.closest('[data-lv]')?.dataset.lv; if (lv !== undefined) { S.drill = +lv; steady(renderDrill); } });
  $('vecKey').addEventListener('click', e => { if (e.target.id === 'vecReset') vec.reset(); });
  $('env').addEventListener('click', e => { if (e.target.id !== 'refresh') return; S.msg = ['wait']; if (S.result) steady(renderEnv); pull().catch(() => { S.msg = ['no']; if (S.result) steady(renderEnv); }); });
  $('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('reportText').textContent); $('copied').textContent = T.copied; }
    catch { $('copied').textContent = T.copyFail; const range = document.createRange(); range.selectNodeContents($('reportText')); getSelection().removeAllRanges(); getSelection().addRange(range); }
  });
  let w = 0; new ResizeObserver(() => { const now = $('time').clientWidth; if (now !== w) { w = now; renderChart(); } }).observe($('time'));
  const ro = new ResizeObserver(reframe); for (const id of ['gl', 'side', 'pos']) ro.observe($(id));
}

// ── 開始 ──
async function start(saved = {}) {
  try {
    const [pj, ej, fj, kj, rj, ckj, tj, uj] = await Promise.all(['insulin', 'env', 'finishes', 'koh', 'prior', 'pack', 'trip', 'ride'].map(async n => { const res = await fetch(new URL(`../data/${n}.json`, import.meta.url)); if (!res.ok) throw new Error(`${n}.json ${res.status}`); return res.json(); }));
    raw = { product: pj, env: ej, finishes: fj, trip: tj, ride: uj }; product = loadProduct(pj); env = loadEnv(ej); finishes = loadFinishes(fj); trip = loadTrip(tj); ride = loadRide(uj); S.koh = loadKoh(kj); S.priors = loadPriors(rj); S.pack = loadPack(ckj); // trip、ride 一開始就進 raw：背景執行緒池建起來時就有，有上行或回程的計畫才算得出來
  } catch (err) { $('sumnote').textContent = `資料載入失敗 / Data failed to load: ${err.message}`; return; }
  // 非一級模型與分級表的資料檔。載不起來不擋整頁：只是「含量以外的終點」那一塊不出現
  // （endpointsFor 收到空的 data 時，project() 會回「空」並講明是哪個模型沒有載入）
  try {
    const got = await Promise.all(Object.entries(DATA_FILES).map(async ([kind, file]) => {
      const res = await fetch(new URL(`../data/${file}.json`, import.meta.url));
      if (!res.ok) throw new Error(`${file}.json ${res.status}`);
      const json = await res.json();
      return [kind, kind === 'potency' ? loadPotency(json) : loadKin(json, MODEL_SPECS[kind])];
    }));
    S.kin = Object.fromEntries(got);
  } catch (err) { console.error('kin', err); S.kin = null; }
  // 地面回驗的誤差表（data/calib.json）：開場那張「它準不準」的散點圖、與預測區間都吃它。載不起來就兩塊都不出現
  try {
    const res = await fetch(new URL('../data/calib.json', import.meta.url));
    if (!res.ok) throw new Error(`calib.json ${res.status}`);
    S.calib = await res.json();
  } catch (err) { console.error('calib', err); S.calib = null; }
  S.version = await getJson('version').catch(() => null); // dev/pages.sh 發佈時寫的（是哪一個版本、哪一天）；本機開發沒有這個檔，報告寫「開發版」
  tiers = [...new Set(product.parts.map(p => p.layer.zh))];
  const all = product.parts.map(p => p.id);
  const safe = p => { try { const n = normalizePlan({ parts: p.parts, where: p.where, finish: p.finish, insulationMm: p.insulationMm, days: p.days, sealed: p.sealed, uplink: p.uplink ?? undefined, returnTrip: p.returnTrip ?? undefined }, { product, env, finishes, trip, ride }); return { parts: all.filter(id => n.parts.includes(id)), where: n.where, container: 'vial', finish: n.finish, insulationMm: Math.round(n.insulationMm), days: Math.round(n.days), sealed: n.sealed, ...(n.uplink ? { uplink: { ...n.uplink } } : {}), ...(n.returnTrip ? { returnTrip: { ...n.returnTrip } } : {}) }; } catch { return null; } }; // 上行與回程照樣帶過去（不合格式就整份不用，回到預設）
  S.plan = (saved.plan && safe(saved.plan)) || { parts: all, where: 'cabin', container: 'vial', finish: 'white', insulationMm: 0, days: 180, sealed: true, uplink: upDefault(), returnTrip: backDefault() }; // 預設帶不控溫的上行與回程（最壞情況），在第一屏的任務表改
  if (saved.view === '3d') S.view = '3d';
  try { S.lang = saved.lang ?? localStorage.getItem('lab-lang') ?? S.lang; } catch { /* 讀不到就用預設 */ } if (!UI[S.lang]) S.lang = 'zh';
  if (UI.zh.tabs[saved.tab]) S.tab = saved.tab; if ([1, 60, 600].includes(saved.speed)) S.speed = saved.speed;
  S.t0 = Math.floor(Date.now() / 60000) * 60; // 實驗從打開這一頁的那一分鐘開始，畫面上的時間就是真正的現在
  if (saved.now === false && saved.t0 > 0 && saved.cursor >= 0) { S.t0 = +saved.t0; S.cursor = +saved.cursor; S.now = false; } // 網頁更新前使用者停在別的時間：留在那裡
  S.step = [0, 1, 2, 3].includes(saved.step) ? saved.step : 0;
  if (Array.isArray(saved.pulls) && saved.pulls.length) S.pulls = saved.pulls.filter(d => Number.isInteger(d) && d >= 0 && d <= S.plan.days);
  startWorker();
  try { initCands(); if ([0, 1, 2].includes(saved.pick)) useCand(saved.pick, false); if (!saved.plan) S.plan = { ...S.plan, parts: S.cands[S.pick].cand.parts }; } catch (err) { console.error('initCands', err); $('sumnote').textContent = `候選配方建不起來 / Candidates failed: ${err.message}`; } // 建不起來就留原廠那一份，其他照常
  vec = createVector($('vec'), { product, freezeC: FREEZE }); vecPid = S.pid; world = createWorld($('map'), { env, src: new URL('../assets/earth-map.jpg', import.meta.url).href }); renderStatic(); renderWx(); wire(); setView(S.view); // 3D 第一次打開才載
  const bp = saved.base && safe(saved.base); if (bp) S.base = { plan: bp, result: null }; // 基準的結果由 recompute() 照現在的天數算
  setStep(S.step, false);
  await recompute(); requestAnimationFrame(frame);
  if (QUIET) return;
  if (OPEN) { pull().catch(() => {}); setInterval(() => { if (!document.hidden) pull().catch(() => {}); }, 15 * 60000); } else fromDb();
}
const hot = window.claude?.hot; // 網頁更新時把使用者改過的設計帶過去
hot?.snapshot?.(() => ({ step: S.step, pick: S.pick, pulls: S.pulls, plan: S.plan, base: S.base?.plan ?? null, lang: S.lang, tab: S.tab, speed: S.speed, cursor: S.cursor, t0: S.t0, now: S.now, view: S.view }));
if (hot?.ready) hot.ready(d => start(d ?? {})); else start(hot?.data ?? {});

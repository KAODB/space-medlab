// 實驗室的主程式：狀態、計算的排程、右邊的分析欄。立體畫面在 stage.js，圖在 vector.js 與 charts.js，介面的字在 text.js。
import { kAt, loadProduct, radicalShares, radLossPct, startRun } from './assay.js';
import { loadEnv, orbitAt, lighting, spaceWeather, spaceWeatherNow, refresh, utcMs } from './env.js';
import { loadFinishes, normalizePlan, simulate } from './plan.js';
import { P } from './params.js';
import { TIER_COLORS } from './tiers.js';
import { createVector } from './vector.js';
import { timeChart, nice, stackChart } from './charts.js';
import { schedule, dateOf } from './pulls.js';
import { drilldown } from './report.js';
import { buildCandidate, EXCIPIENT_IDS, stockSpec } from './cands.js';
import { buildMix, validateMix } from './mix.js';
import { parseIntake, toIntakeJson, INTAKE_TEMPLATE } from './intake.js';
import { parseTempLog, outsideRange, TLOG_TEMPLATE } from './tlog.js';
import { mcScript, readMc, sdFromLambda, toJaspCsv } from './jasp.js';
import { loadKoh, measured } from './koh.js';
import { explainMix } from './akin.js';
import { lambdaOfIngredient, lambdaOfResult, spectrum } from './lambda.js';
import { loadPriors } from './prior.js';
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
const BLANK_MIX = () => ({ name: '', active: null, others: [], limitPct: 95, stability: null, seeking: null, msg: null, picks: null, priorClass: '' }); // 使用者正在配的那一份
const S = { tlog: null, range: null, step: 0, pulls: null, drill: 0, cands: [], pick: 0, mix: BLANK_MIX(), koh: null, pid: null, screen: new Map(), lang: 'zh', tab: 'left', speed: 600, cursor: 0, playing: false, plan: null, base: null, result: null, alts: [], cell: ['solution', 'temperature'], token: 0, busy: false, msg: null, t0: 0, now: true, long: null };
let findMod = null; const getFind = async () => (findMod ??= await import('./find.js'));
let product, env, finishes, raw, tiers, stage = null, board = null, vec = null, chart = null, world = null, T = UI.zh;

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
  let sum = 0; return r.tempC.mkt.map((c, i) => (i === 0 ? c : invK((sum += kAt(product, c)) / i)));
}
function mktAt(r, cm, days) { // 到第幾天為止的等效溫度。第一天之內用每分鐘一筆的溫度算：頭幾個小時就出事的設計，粗格子內插會差很多
  if (days > 1) return grid(r.t, cm, days);
  const d = r.firstDay, n = Math.max(1, Math.min(d.tS.length - 1, Math.round(days * 1440))); let sum = 0; for (let i = 1; i <= n; i++) sum += kAt(product, d.tempC[i]);
  return invK(sum / n);
}
function planName(p) {
  if (p.where !== 'outside') return `${T.wh[p.where]} ${fix(p.where === 'cold' ? env.cold.tempC.value : env.cabin.tempC.value, 1)} °C`;
  return `${T.wh.outside}${T.dot}${L(finishes.finishes[p.finish].name).replace(/\s*[（(].*?[）)]/g, '')}${p.insulationMm ? `${T.plus}${T.insul} ${p.insulationMm} ${T.mm}` : ''}`;
}
function partsName(ids) { const hit = Object.entries(PRESETS).find(([, v]) => (v ?? product.parts.map(q => q.id)).join() === ids.join()); return hit ? T.presets[hit[0]] : ids.map(short).join(T.sep); }
const cell = (xs, x) => { const i = xs.findIndex(v => v > x); return i <= 0 ? (x <= xs[0] ? 0 : xs.length - 2) : i - 1; }; // 時間格不一定等距：有回程時最後會多幾個點
const grid = (xs, ys, x) => { const i = cell(xs, x), a = ys[i], b = ys[i + 1]; return a === null || b === null ? null : a + (b - a) * Math.min(1, Math.max(0, (x - xs[i]) / xs[1])); };
const interp = (xs, ys, x) => { // 跟 grid 一樣是直線內插，但格子可以不等距
  let a = 0, b = xs.length - 1; if (x <= xs[0]) return ys[0]; if (x >= xs[b]) return ys[b];
  while (b - a > 1) { const m = (a + b) >> 1; if (xs[m] <= x) a = m; else b = m; }
  const p = ys[a], q = ys[b]; return p === null || q === null ? null : p + (q - p) * (x - xs[a]) / (xs[b] - xs[a]);
};
// 整段的序列：第一天用每分鐘一筆的細資料，之後接 240 格的粗資料。頭幾個小時就出事的設計，只用粗格子會把那一段畫成一條斜線。
// 這裡當第一天就是整份的第一天：主頁這一欄不設上行（「怎麼送上去」在太空站那一格的卡片裡，卡片的圖直接畫 r.t，本來就含上行那幾點）
const fineOf = new WeakMap();
function fine(r) {
  let f = fineOf.get(r); if (f) return f;
  const d = r.firstDay, j = r.t.findIndex(x => x > 1 + 1e-9), k = j < 0 ? r.t.length : j, join = (a, b) => [...a, ...b.slice(k)];
  f = { t: join(d.tS.map(x => x / DAY), r.t), left: join(d.remainingPct, r.remainingPct), rad: join(d.used.radiation, r.axes.radiation.used), heat: join(d.used.temperature, r.axes.temperature.used) };
  fineOf.set(r, f); return f;
}
const viewT = () => (S.now ? Date.now() / 1000 : S.t0 + S.cursor); // 畫面上的時間。「現在」就照真實的時鐘走：樣品放滿了，時鐘、位置與地圖也不停
const runs = flags => { const out = []; let from = -1; flags.forEach((f, i) => { if (f && from < 0) from = i; if ((!f || i === flags.length - 1) && from >= 0) { out.push([from, f ? i : i - 1]); from = -1; } }); return out; };

// ── 計算：丟給背景執行緒，一次算一份；現在這份設計排最前面 ──
const cache = new Map(), queue = [], jobs = new Map(); let worker = null, seq = 0, flying = false, cur = null;
const others = new Map(); // 候選配方：代號 → load 過的 product（原廠那一份不放這裡，它就是 product）
const productOf = pid => (pid ? others.get(pid)?.product ?? product : product);
function addProduct(id, json, loaded) { others.set(id, { json, product: loaded }); worker?.postMessage({ addProduct: { id, json } }); } // 背景執行緒重開時會再送一次（startWorker）
const local = (plan, pid) => new Promise(r => setTimeout(r, 40)).then(() => simulate({ product: productOf(pid), env, finishes, plan }));
function toLocal() { const left = [...jobs.values()]; jobs.clear(); worker?.terminate(); worker = null; for (const j of left) local(j.plan).then(j.resolve, j.reject); } // 背景執行緒開不了：改在主執行緒算
function startWorker() {
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => { if (data.fatal) return toLocal(); const j = jobs.get(data.id); if (!j) return; jobs.delete(data.id); if (data.error) j.reject(new Error(data.error)); else j.resolve(data.result); };
    worker.onerror = e => { e.preventDefault?.(); toLocal(); };
    worker.postMessage({ init: raw });
    for (const [id, p] of others) worker.postMessage({ addProduct: { id, json: p.json } }); // 換過背景執行緒：候選配方要再送一次
  } catch { worker = null; }
}
const exec = (plan, pid) => (worker ? new Promise((resolve, reject) => { const id = ++seq; jobs.set(id, { resolve, reject, plan }); worker.postMessage({ id, plan, productId: pid ?? null }); }) : local(plan, pid));
function pump() { if (flying || !queue.length) return; const j = queue.shift(); flying = true; cur = j; exec(j.plan, j.pid).then(j.resolve, j.reject).finally(() => { flying = false; cur = null; pump(); }); }
function run(plan, first = false, pid = null) {
  const key = `${pid ?? ''}|${keyOf(plan)}`; let p = cache.get(key); // 同一份設計、不同配方是不同的計算
  if (!p) { p = new Promise((resolve, reject) => queue[first ? 'unshift' : 'push']({ key, plan: canon(plan), pid, resolve, reject, first })); cache.set(key, p); p.catch(() => cache.delete(key)); pump(); }
  else if (first) { const i = queue.findIndex(j => j.key === key); if (i > 0) queue.unshift(...queue.splice(i, 1)); }
  return p;
}
function restart() { const dead = [...jobs.values()]; jobs.clear(); worker.terminate(); startWorker(); for (const j of dead) j.reject(new Error('cancelled')); } // 背景執行緒不能中途喊停：整個換掉。正在算的那一個當成失敗（cache 跟著清掉），排隊的照常往下算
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
  const my = ++S.token, plan = { ...S.plan }; dropWaiting(); S.busy = true; $('sum').style.opacity = .45; $('sum').setAttribute('aria-busy', 'true');
  if (cur && worker && ![`${S.pid ?? ''}|${keyOf(plan)}`, S.base && `${S.pid ?? ''}|${keyOf({ ...S.base.plan, days: plan.days })}`].includes(cur.key)) restart(); // 設計改了，正在算的是用不到的舊計畫（三年的計畫要算幾秒到十幾秒）：不等它
  try {
    const r = await run(plan, true, S.pid); if (my !== S.token) return;
    S.base ??= { plan, result: null };
    for (let pass = 0, base; pass < 3 && (base = S.base).result?.plan.days !== plan.days; pass++) { // 基準照現在的天數算。等的時候使用者可能按了「設成基準」，所以算完要再看一次（最多三次，不會卡在這裡）
      const bp = { ...base.plan, days: plan.days }; let b = null; try { b = keyOf(bp) === keyOf(plan) ? r : await run(bp, true, S.pid); } catch { /* 算不出來：下面改用現在的設計當基準 */ }
      if (my !== S.token) return; if (S.base !== base) continue; if (b) base.result = b; else S.base = { plan, result: r };
    }
    S.result = r; S.long = plan.days >= 1095 ? r : null; // 兩個都算好才換上去：中間不會出現新結果配舊天數的基準
    S.cursor = Math.min(S.cursor, plan.days * DAY); steady(() => { renderResults(); moved(true); });
    if (!S.long && r.daysToLimit === null) run({ ...plan, days: 1095 }, false, S.pid).then(x => { if (my !== S.token) return; S.long = x; steady(() => { renderSummary(); renderVector(); }); }, () => {});
    S.alts = ALTS.map(a => ({ plan: canon({ ...plan, ...a }), result: null })); steady(renderAlts);
    for (const a of S.alts) run(a.plan, false, S.pid).then(x => { if (my !== S.token) return; a.result = x; steady(() => { renderAlts(); renderVector(); }); }, () => {});
    runScreen(my);
  } catch (err) { if (my === S.token) $('sumnote').textContent = `${T.calcFail}${err.message}`; }
  finally { if (my === S.token) { S.busy = false; $('sum').style.opacity = 1; $('sum').removeAttribute('aria-busy'); } }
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
const endS = r => r.t[r.t.length - 1] * DAY; // 時間軸的終點：有回程時比 plan.days 多幾天
const tempAt = (r, s) => (s <= DAY ? r.firstDay.tempC[Math.min(r.firstDay.tS.length - 1, Math.round(s / 60))] : grid(r.t, r.tempC.mean, s / DAY));
const iceDay = r => r.events.find(e => e.type === 'freeze')?.tDays ?? Infinity; // 第一次結冰是第幾天（沒結冰就是無限大）。標示寫結冰過就不能用，這一刻之後的剩餘含量只是照液態的算法往下算，畫面上不當成結果
// 結冰是熱模型算出來的，缺安定性數據（溫度那一軸留空）照樣看得出來，所以 limitingAxis 不會寫結冰：凡是「這一份結不結冰」都用 iced，不然同一格在篩選表寫結冰、點進去卻一個字都沒提
const iced = r => r.limitingAxis === 'freezing' || iceDay(r) < Infinity;
const iceAt = r => (iceDay(r) === Infinity ? r.daysToLimit : iceDay(r)); // 結冰是第幾天：limitingAxis 不是結冰的時候 daysToLimit 是 null，要改讀結冰那個事件
function frostAt(r, s) {
  if (r.plan.where !== 'outside') return 0;
  if (s <= DAY) { const k = r.firstDay.frozen[Math.min(r.firstDay.tS.length - 1, Math.round(s / 60))]; return k > 0 ? Math.max(.4, k) : 0; }
  const i = Math.min(r.t.length - 1, cell(r.t, s / DAY) + 1); return r.tempC.mean[i] < FREEZE ? 1 : r.tempC.min[i] < FREEZE ? .5 : 0;
}
let slow = 0;
function moved(jump = false) {
  const r = S.result; if (!r) return; const t = viewT();
  stage?.setTime(t, { jump }); stage?.setFrost(frostAt(r, S.cursor));
  const due = performance.now(); if (!jump && due - slow < (S.now ? 250 : 50)) return; slow = due; // 讀數、地圖、圖上的游標不用每一格都重畫
  chart?.cursor(S.tab === 'day1' ? S.cursor / 3600 : S.cursor / DAY); vec?.cursor(S.cursor / DAY / product.model.daysPerMonth.value); world?.set(t); renderTele(); tickWx();
}
function syncClock() { $('play').textContent = S.playing ? T.pause : T.play; $('play').setAttribute('aria-pressed', S.playing); $('now').setAttribute('aria-pressed', S.now); }
function goNow() { S.playing = false; S.now = true; syncClock(); S.cursor = Math.min(S.result ? endS(S.result) : Infinity, Math.max(0, Date.now() / 1000 - S.t0)); moved(true); } // 回到現在：時間照真實的時鐘走
function scrub(s) { S.playing = false; S.now = false; syncClock(); S.cursor = Math.min(endS(S.result), Math.max(0, s)); moved(true); }
function setPlaying(on) { if (on && S.result && S.cursor >= endS(S.result)) S.cursor = 0; S.playing = on; S.now = false; syncClock(); slow = 0; moved(); } // 按暫停時讀數補畫一次，不然文字會停在前一次更新，跟畫面差最多半分鐘
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame); const dt = Math.min(.1, (now - last) / 1000); last = now; if (!S.result) return; const end = endS(S.result);
  if (S.now) { S.cursor = Math.min(end, Math.max(0, Date.now() / 1000 - S.t0)); moved(); }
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
  const r = S.result; if (!r) return; const t = viewT(), li = lighting(env, t), o = orbitAt(env, t), temp = tempAt(r, S.cursor), f = fine(r), left = interp(f.t, f.left, S.cursor / DAY), lit = li.sunlit > .5, inn = x => dur(Math.max(60, x - t));
  const when = S.now ? `<div class="t"><b>${esc(T.nowIs)}</b>${utc(t, true)}</div><div>${esc(T.yourTime(wall(t)))}</div>` : `<div class="t sim"><b>${esc(t > Date.now() / 1000 + 30 ? T.predicted : T.shown)}</b>${utc(t)}</div><div>${esc(T.after(dur(S.cursor)))}</div>`;
  let where; // 離軌道資料超過 14 天：那一刻太空站在哪裡已經無法預測，不寫座標與倒數，只說是示意
  if (o.stale) where = `<div class="hot">${esc(T.chips.stale(Math.round(Math.abs(o.elementsAgeDays))))}</div>`;
  else { const up = upcoming(t);
    where = `<div>${esc(T.chips.iss)} ${latlon(li.latDeg, li.lonDeg)} · ${Math.round(li.altKm)} ${esc(T.km)}</div><div class="dot${lit ? ' on' : ''}">${esc(lit ? T.chips.sun : T.chips.shade)}${up.lit ? esc(T.chips.then(inn(up.lit), lit ? T.chips.toShade : T.chips.toSun)) : ''}</div><div${li.inSAA ? ' class="hot"' : ''}>${esc(li.inSAA ? T.chips.saa : T.chips.noSaa)}${up.saa ? esc(T.chips.then(inn(up.saa), li.inSAA ? T.chips.leave : T.chips.enter)) : ''}</div>`; }
  const pos = `${when}${where}<div class="tag">${esc(T.simtag)}</div>`; if (pos !== posH) steady(() => { $('pos').innerHTML = posH = pos; }); // 手機上這塊排在頁面裡：字換行多一行少一行，下面的內容不能跟著跳
  const over = S.now && t - S.t0 > r.plan.days * DAY + 1, frost = frostAt(r, S.cursor) > 0, wasIce = S.cursor / DAY >= iceDay(r); // 樣品已經放滿：讀數停在最後一刻，時鐘繼續走。結冰過之後不寫剩餘含量
  const html = `<span><b>${esc(T.chips.at[r.plan.where])}</b> ${esc(T.predicted)}${esc(T.colon)}${esc(T.teleTemp)} ${fix(temp, 1)} °C${frost ? ` · ${esc(T.frozen)}` : wasIce ? ` · ${esc(T.wasFrozen)}` : ''}${left === null || frost || wasIce ? '' : ` · ${esc(T.left)} ${left.toFixed(2)}%`}${over ? ` · ${esc(T.chips.done(r.plan.days))}` : ''}</span>`;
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
  if (worker) { worker.postMessage({ init: raw }); for (const [id, p] of others) worker.postMessage({ addProduct: { id, json: p.json } }); } // init 會把候選配方清掉：一起重送，不然之後算出來的其實是原廠的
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
    box.hidden = true; stage.setSamples(vialTags()); reframe(); moved(true); await showWhere(); moved(true);
    bootBoard(modules, iss).then(() => aimWatch(true)).catch(err => console.error('實驗室的看板開不起來', err));
    if (!matchMedia('(pointer: coarse)').matches) setTimeout(() => stage.preload().catch(() => {}), 1200); // 桌機：先在背景把艙外載好
  } catch (err) { console.error(err); box.hidden = false; box.textContent = T.noGl; }
}

// 實驗室的看板：太空站裡點到的地方都可以放實驗，很多個一起算（board.js）
async function bootBoard(modules, iss) {
  const [{ createBoard }, { loadField }, { loadTrip, loadRide }, fj, budget, tripJson, opsJson, rideJson, powerJson, safetyJson, priorartJson] = await Promise.all([import('./board.js'), import('./field.js'), import('./plan.js'), getJson('field'), getJson('budget'), getJson('trip'), getJson('ops'), getJson('ride'), getJson('power'), getJson('safety'), getJson('priorart')]);
  raw = { ...raw, trip: tripJson, ride: rideJson }; // 背景執行緒要有回程的資料，才算得出落地到交付那一段
  worker?.postMessage({ init: raw }); board = createBoard({ stage, raw, field: loadField(fj), iss, modules, budget, trip: loadTrip(tripJson), ride: loadRide(rideJson), ops: opsJson, power: powerJson, safety: safetyJson, priorart: priorartJson, ctx: { T: () => T, L, esc, badge: mark, gapTag, gapKey, leftGap,
          tint: (c, r) => { const b = c?.cand ?? c, prov = b?.provenance; if (!prov) return null; const sp = spectrum(lambdaOfResult({ limitingAxis: r?.limitingAxis ?? null, provenance: prov, built: b }).lambda); return sp.pct === null ? null : sp; }, // 每一列的顏色：越靠實際量測越紅
    seen, verdictText, cands: () => S.cands, pick: () => S.pick, plan: () => S.plan, canon, keyOf,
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
  const end = Math.max(r.plan.days, b?.plan.days ?? 0), dayTicks = []; for (let st = nice(0, end, 6)[2], v = 0; v <= end + 1e-9; v += st) dayTicks.push({ v, label: String(+v.toFixed(2)) });
  const xDays = { min: 0, max: end, ticks: dayTicks, title: T.daysT }, at = (x, d) => Math.min(x.t.length - 1, Math.round(d / x.t[1]));
  const who = (x, label, v) => (v === null || v === undefined ? '' : `<b>${v}</b> ${esc(label)}<br>`);
  let cfg = null, note = null;
  if (tab === 'day1') {
    const hours = x => x.firstDay.tS.map(s => s / 3600), all = [...r.firstDay.tempC, ...(b ? b.firstDay.tempC : []), FREEZE], out = r.plan.where === 'outside';
    const bands = out ? runs(r.firstDay.sunlit.map(v => v < .5)).map(([i, j]) => [r.firstDay.tS[i] / 3600, r.firstDay.tS[j] / 3600]) : [], marks = runs(r.firstDay.inSAA).map(([i]) => r.firstDay.tS[i] / 3600);
    key(COL.cur, `${T.cur}${T.colon}${T.drugTemp}`); if (b) key(COL.base, T.base); if (bands.length) key('#191919', T.eclipse, 'box'); if (marks.length) key('', T.saaPass, 'tick'); key(COL.ice, `${T.freezeLine} ${fix(FREEZE, 2)} °C`, 'dash');
    cfg = { x: { min: 0, max: 24, ticks: [0, 3, 6, 9, 12, 15, 18, 21, 24].map(v => ({ v, label: String(v) })), title: T.hoursT }, y: { ...yLin(Math.min(...all) - 1, Math.max(...all) + 1), title: '°C' }, bands, marks,
      series: [...(b ? [{ color: COL.base, xs: hours(b), ys: b.firstDay.tempC, width: 1.6 }] : []), { color: COL.cur, xs: hours(r), ys: r.firstDay.tempC }],
      refs: [{ y: FREEZE, color: COL.ice }], onPick: x => scrub(x * 3600),
      tip: x => { const i = Math.min(r.firstDay.tS.length - 1, Math.round(x * 60)); return `${who(r, T.cur, `${fix(r.firstDay.tempC[i], 1)} °C`)}${b ? who(b, T.base, `${fix(b.firstDay.tempC[i], 1)} °C`) : ''}${esc(T.after(dur(x * 3600)))}${out ? ` · ${esc(r.firstDay.sunlit[i] > .5 ? T.chips.sun : T.chips.shade)}` : ''}`; } };
  } else if (tab === 'temp') {
    const all = [...r.tempC.min, ...r.tempC.max, ...(b ? b.tempC.mean : []), FREEZE];
    key(COL.cur, `${T.cur}${T.colon}${T.meanLine}`); key(COL.cur, T.meanBand, 'box'); if (b) key(COL.base, T.base); key(COL.ice, `${T.freezeLine} ${fix(FREEZE, 2)} °C`, 'dash');
    cfg = { x: xDays, y: { ...yLin(Math.min(...all) - 1, Math.max(...all) + 1), title: '°C' }, onPick: x => scrub(x * DAY),
      series: [{ color: COL.cur, xs: r.t, ys: r.tempC.max, fillTo: r.tempC.min }, ...(b ? [{ color: COL.base, xs: b.t, ys: b.tempC.mean, width: 1.6 }] : []), { color: COL.cur, xs: r.t, ys: r.tempC.mean }],
      refs: [{ y: FREEZE, color: COL.ice }],
      tip: x => { const i = at(r, x); return `${who(r, T.cur, `${fix(r.tempC.mean[i], 1)} °C`)}${esc(`${fix(r.tempC.min[i], 1)}${T.to}${fix(r.tempC.max[i], 1)} °C`)}<br>${b ? who(b, T.base, x <= b.plan.days ? `${fix(b.tempC.mean[at(b, x)], 1)} °C` : null) : ''}${esc(T.dayN(+x.toFixed(1)))}`; } };
  } else if (tab === 'left') {
    const fr = fine(r), fb = b ? fine(b) : null, all = [...fr.left, ...(fb ? fb.left : [])].filter(v => v !== null);
    if (fr.left.some(v => v !== null)) {
      const ice = iceDay(r), bIce = b ? iceDay(b) : Infinity; // 結冰過就不能用，所以結冰的設計整張圖換成一句話：結冰幾乎都發生在第一天，線短到看不見，看起來像圖壞了。基準結冰的時候不畫基準那條線：它會貼在 100%，看起來反而比較好
      if (ice < Infinity) note = `<b style="color:var(--ink)">${esc(T.freezeIn(dur(ice * DAY)))}</b>${T.gap}${esc(T.iceNoChart(T.tabs[ice < 1 ? 'day1' : 'temp']))}`;
      else {
        key(COL.cur, T.cur); if (bIce < Infinity) keys.push(`<span class="key">${esc(`${T.base}${T.colon}${T.frozen}`)}</span>`); else if (fb && fb.left.some(v => v !== null)) key(COL.base, T.base); key(COL.crit, T.limitLine(product.limitPct), 'dash');
        cfg = { x: xDays, y: { ...yLin(Math.max(0, Math.min(...all, product.limitPct) - .5), 100, '%'), title: T.leftAxis }, onPick: x => scrub(x * DAY),
          series: [...(fb && bIce === Infinity ? [{ color: COL.base, xs: fb.t, ys: fb.left, width: 1.6 }] : []), { color: COL.cur, xs: fr.t, ys: fr.left }], refs: [{ y: product.limitPct, color: COL.crit }],
          tip: x => { const v = interp(fr.t, fr.left, x), w = fb && x <= b.plan.days ? interp(fb.t, fb.left, x) : null; return `${who(r, T.cur, v === null ? null : `${v.toFixed(2)}%`)}${who(b, T.base, x >= bIce ? T.frozen : w === null ? null : `${w.toFixed(2)}%`)}${esc(T.dayN(+x.toFixed(1)))}`; } };
      }
    } else note = `${esc(T.cLeft + T.colon)}${gapTag(leftGap(r.final))}`;
  } else {
    const fr = fine(r), fb = b ? fine(b) : null, ser = { radiation: 'rad', temperature: 'heat' }, lines = [['radiation', COL.rad], ['temperature', COL.heat]].filter(([a]) => fr[ser[a]].some(v => v !== null));
    if (lines.length) {
      const top = Math.max(...lines.flatMap(([a]) => [...fr[ser[a]], ...(fb ? fb[ser[a]] : [])]).filter(v => v !== null)) > 1 ? 10 : 1, ice = r.events.filter(e => e.type === 'freeze').map(e => e.tDays);
      for (const [a, c] of lines) key(c, axisShort(a)); key(COL.crit, T.fullLine, 'dash'); if (b) keys.push(`<span class="key">${esc(T.dashBase)}</span>`); if (ice.length) key('', `${T.frozen}`, 'tick');
      const gaps = axesGap(r.final, r.final.unknownAxes); if (gaps) keys.push(`<span class="key">${esc(T.unknownAx(gaps))}</span>`);
      cfg = { x: xDays, y: { min: 1e-6, max: top, log: true, title: T.pctAllow, ticks: [1e-6, 1e-4, 1e-2, 1, ...(top > 1 ? [10] : [])].map(v => ({ v, label: `${sig(v * 100, 1)}%` })) }, marks: ice, onPick: x => scrub(x * DAY),
        series: lines.flatMap(([a, c]) => [...(fb && fb[ser[a]].some(v => v !== null) ? [{ color: c, xs: fb.t, ys: fb[ser[a]], width: 1.4, dash: '4 3' }] : []), { color: c, xs: fr.t, ys: fr[ser[a]], label: axisShort(a) }]),
        refs: [{ y: 1, color: COL.crit }],
        tip: x => `${lines.map(([a]) => { const v = interp(fr.t, fr[ser[a]], x); return who(r, axisShort(a), v === null ? null : pct(v)); }).join('')}${esc(T.dayN(+x.toFixed(1)))}` };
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
  cfg.h = desk ? 166 : 150; cfg.aria = `${T.tabs[S.tab]}${T.colon}${planName(r.plan)}`; chart = timeChart(host, cfg); chart.cursor(S.tab === 'day1' ? S.cursor / 3600 : S.cursor / DAY);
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
  for (const el of stepBlocks()) el.hidden = el.dataset.step !== String(S.step);
  $('time').hidden = S.step !== 3; $('more').hidden = true;
  renderSteps();
  if (S.step === 3) { renderChart(); reframe(); }
  $('panel').scrollTop = 0;
  const head = stepBlocks().find(el => !el.hidden)?.querySelector('h2');
  if (focus && head) { head.tabIndex = -1; head.focus({ preventScroll: true }); } // 鍵盤與螢幕報讀：換步驟時焦點跟著走到這一步的標題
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
  const say = iced(r) ? T.screenIce(dur(iceAt(r) * DAY))
    : left === null ? T.screenNone(haveOf(f), T.gapName[leftGap(f)])
    : T.screenLeft(r.plan.days, left.toFixed(2), verdictText(f));
  $('verdictLine').textContent = T.pScreen(say);
}

// 取樣日那幾天的預測值：從引擎算好的 241 點內插，不另外再算一次
function renderPullTable() {
  const r = S.result, list = pullList().filter(d => d <= r.plan.days), rad = r.axes.radiation.used, live = r.remainingPct[0] !== null; // live：這一欄的剩餘含量算不算得出來（算不出來時引擎整欄都是 null，第 0 天也不能寫死 100%，不然整欄對不起來）
  const doseEnd = rad[rad.length - 1], dose = d => (doseEnd ? r.final.doseGy * grid(r.t, rad, d) / doseEnd : 0); // 流失與劑量成正比（assay.js 的 radPct），所以用比例換算；總劑量是 0 就每天都是 0
  const hasDose = doseEnd > 0 || r.final.doseGy === 0; // ponytail: 這張表的劑量是從輻射那一軸換算的；選的成分算不出輻射（或流失是 0、換算不了）時整欄不畫，劑量本身照樣有
  const td = h => `<td class="num">${h}</td>`;
  $('pullTable').innerHTML = `<table><caption class="why" style="caption-side:bottom;text-align:left;padding-top:4px">${esc(T.pullsLine(list.join(T.sep), list.length))}</caption>
    <thead><tr><th>${esc(T.cPullDay)}</th><th>${esc(T.cPullDate)}</th><th class="num">${esc(T.cPullLeft)}</th>${hasDose ? `<th class="num">${esc(T.cPullDose)}</th>` : ''}</tr></thead><tbody>${list.map(d => {
    const left = d === 0 ? (live ? 100 : null) : grid(r.t, r.remainingPct, d);
    return `<tr><td>${esc(T.dayN(d))}</td><td class="num">${esc(dateOf(startS(), d))}</td>${td(left === null ? gapTag(leftGap(r.final)) : esc(`${left.toFixed(2)}%`))}${hasDose ? td(esc(`${fix(dose(d) * 1000, 1)} ${T.mGy}`)) : ''}</tr>`;
  }).join('')}</tbody></table>`;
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
  steady(() => { $('sub').textContent = T.sub(L(product.name)); renderPartsBoxes(); syncForm(); renderCands(); renderLimitNote(); renderMixForm(); renderAkin(); renderSpectrum(); }); // 抬頭、下限與成分數都是跟著配方的，換配方就要重畫
}
function renderCands() {
  stage?.setSamples(vialTags()); board?.draw(true);
  $('cands').innerHTML = S.cands.map((c, i) => {
    const s = c.spec, ex = Object.entries(s.excipients), from = c.cand.dataSource;
    const chips = c.cand.provenance
      ? [T.cMixAct(s.activeName), T.cMixConc(sig(s.mgPerMl, 3)), T.cMixN(c.cand.provenance.length), kohChip(c.cand.provenance), T.cLimitChip(sig(s.limitPct, 3))]
      : [T.cUnits(sig(s.unitsPerMl, 3)), ...(ex.length ? ex.map(([id, mg]) => `${short(id)} ${sig(mg, 3)}`) : [T.cNoExcip]), T.cLimitChip(sig(s.limitPct, 3))];
    return `<div class="cand${i === S.pick ? ' on' : ''}"><div><h3>${esc(L(c.label))}</h3><span class="kind ${from === 'none' ? 'n' : 'm'}">${esc(T.cData)}${T.colon}${esc(T.candFrom[from])}</span></div>
      <div class="act">${i === S.pick ? `<span class="kind m">${esc(T.candNow)}</span>` : `<button type="button" class="btn" data-pick="${i}">${esc(T.candUse)}</button>`}</div>
      <p class="why">${esc(L(c.note))}</p><div class="chips">${chips.map(x => `<i>${esc(x)}</i>`).join('')}</div></div>`;
  }).join('');
}
// ── 自由配方：任何藥 ──
// 使用者填藥名 → PubChem 查結構與描述符 → mix.js 組成產品。查不到實測速率常數的成分，koh.js 會向最像的化合物類推。
// 也可以把一整張配方表（CSV 或 JSON）帶進來：檔案只在自己的瀏覽器裡解析，不上傳任何地方。
const kohChip = prov => { const k = prov.map(x => x.kind); return `${T.cData}${T.colon}${k.includes('readAcross') ? T.mixKoh.readAcross : k.every(x => x === 'measured') ? T.mixKoh.measured : T.gapName.notFound}`; };

function makeMixCand(mix) {
  const built = buildMix(mix, S.koh, raw.product, { priors: S.priors });
  const id = built.product.id;
  if (!others.has(id)) addProduct(id, built.product, built.product);
  const spec = { name: mix.name, unitsPerMl: null, mgPerMl: mix.active.mgPerMl, activeName: mix.active.name,
    excipients: {}, container: mix.container ?? 'vial', limitPct: mix.limitPct, stability: mix.stability };
  const can = { radiation: true, temperature: built.hasStability, freezing: built.hasStability };
  const cand = { ...built, dataSource: built.hasStability ? 'user' : 'none', isStock: false, can, spec };
  const n = built.provenance.length;
  return { spec, cand, id, label: { zh: mix.name, en: mix.name },
    note: { zh: `${n} 味成分；${mix.stability ? '安定性數據自己填的' : '沒有安定性數據'}`, en: `${n} ingredients; ${mix.stability ? 'stability data entered here' : 'no stability data'}` } };
}

const mixNum = id => { const v = $(`m-${id}`)?.value.trim(); return v === '' || v === undefined ? null : Number(v); };
const MIX_FIELDS = ['seek', 'conc', 'limitPct', 'oseek', 'oconc', 'orole', 'lowC', 'lowLossPct', 'highC', 'highLossPct', 'name', 'priorClass'];
function renderMixForm() {
  const m = S.mix, keep = Object.fromEntries(MIX_FIELDS.map(id => [id, $(`m-${id}`)?.value]));
  const keepSeek = keep.seek ?? '', keepOther = keep.oseek ?? '';
  const inp = (id, label, type, val = '') => `<div><label for="m-${id}">${esc(label)}</label><input id="m-${id}" type="${type}" value="${esc(String(val ?? ''))}"${type === 'number' ? ' step="any" inputmode="decimal"' : ''}></div>`;
  const got = a => `<div class="got"><b>${esc(a.matchedName ?? a.name)}</b> · ${esc(a.formula ?? '—')} · ${esc(sig(a.mw, 5))} g/mol${a.cid ? ` · ${esc(T.mixCid(a.cid))}` : ''}${a.matchedName && a.matchedName !== a.name ? `<br><span class="why">${esc(T.mixSwapped(a.name, a.matchedName))}</span>` : ''}${a.d ? '' : `<br><span class="why">${esc(T.mixNoDesc((a.missing ?? []).join(T.sep) || '—', T.gapName.notFound))}</span>`}</div>`;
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
    <div class="pair">${inp('lowC', T.fLowC, 'number', m.stability?.lowC ?? '')}${inp('lowLossPct', T.fLowLoss, 'number', m.stability?.lowLossPct ?? '')}</div>
    <div class="pair">${inp('highC', T.fHighC, 'number', m.stability?.highC ?? '')}${inp('highLossPct', T.fHighLoss, 'number', m.stability?.highLossPct ?? '')}</div>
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
async function seekDrug(which) {
  const box = $(which === 'active' ? 'm-seek' : 'm-oseek'), q = box.value.trim();
  if (!q) return;
  S.mix.picks = null;
  const near = seekLocal(q);
  if (near) { S.mix.msg = null; if (which === 'active') { S.mix.active = { ...near, mgPerMl: S.mix.active?.mgPerMl ?? null }; if (!S.mix.name) S.mix.name = near.name; } else S.mix.pending = near; return steady(renderMixForm); }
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
      if (which === 'active') { S.mix.active = { ...hit, mgPerMl: S.mix.active?.mgPerMl ?? null }; if (!S.mix.name) S.mix.name = hit.name; }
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

function addMixCand() {
  const m = S.mix;
  if (!m.active) { m.msg = { zh: UI.zh.mixNeedActive, en: UI.en.mixNeedActive }; return steady(renderMixForm); }
  const st = { lowC: mixNum('lowC'), lowLossPct: mixNum('lowLossPct'), highC: mixNum('highC'), highLossPct: mixNum('highLossPct') };
  const some = Object.values(st).some(x => x !== null);
  const mix = { name: $('m-name').value.trim() || m.active.name, limitPct: mixNum('limitPct') ?? 95, container: 'vial',
    priorClass: $('m-priorClass')?.value || null,
    active: { ...m.active, mgPerMl: mixNum('conc') }, others: m.others, stability: some ? st : null };
  const bad = validateMix(mix);
  if (bad.length) { m.msg = { zh: bad.map(x => x.zh).join(T.semi), en: bad.map(x => x.en).join('; ') }; return steady(renderMixForm); }
  try {
    const c = makeMixCand(mix);
    if (S.cands.some(x => x.cand.product.id === c.cand.product.id)) { m.msg = { zh: UI.zh.fDup, en: UI.en.fDup }; return steady(renderMixForm); }
    S.cands.push(c); S.mix = BLANK_MIX(); $('advMix').open = false;
    useCand(S.cands.length - 1);
  } catch (err) { m.msg = { zh: err.issues ? err.issues.map(x => x.zh).join(T.semi) : err.message, en: err.issues ? err.issues.map(x => x.en).join('; ') : err.message }; steady(renderMixForm); }
}

function renderSpectrum() {
  const prov = S.cands[S.pick]?.cand?.provenance, box = $('spec');
  if (!box) return;
  if (!prov) { box.innerHTML = ''; return; }
  const c = S.cands[S.pick]?.cand, run = S.runs?.[S.pick] ?? S.run ?? null;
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
  if (!prov) { blk.hidden = true; $('akin').innerHTML = ''; return; }
  blk.hidden = false;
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
  const n = { ok: 0, out: 0, no: 0 }; let all = 0, gap = false; // 三類分開數：算不出來的不能混進「沒撐過」（九格裡有幾格是候選配方缺安定性數據，根本沒有數字）
  const cell = (i, j, plan) => {
    const x = S.screen.get(cellKey(i, j)), here = i === S.pick && keyOf(plan) === now;
    if (!x) return `<td class="cell num"><span class="why" style="padding:7px 9px;display:block">${esc(T.calc)}</span></td>`;
    all++; const left = x.final.remainingPct, ice = iced(x); // 結冰是環境的事，沒有安定性數據照樣看得出來
    n[ice || seen(x.final) === 'out' ? 'out' : left === null || seen(x.final) !== 'within' ? 'no' : 'ok']++; // 跟這一格顯示的一致：結冰或判定超出＝超出；沒有剩餘含量、或核心軸缺數字（partial）＝算不出來
    gap ||= !ice && left === null;
    const body = ice ? `<span class="ice">${esc(T.frozen)}</span>` : left === null ? gapTag(leftGap(x.final)) : `${glued(mark(x.final), `${left.toFixed(2)}%`)}`;
    return `<td class="cell num${here ? ' now' : ''}"><button type="button" data-cell="${cellKey(i, j)}"${here ? ` aria-current="true" title="${esc(T.screenNowCell)}"` : ''}>${body}</button></td>`;
  };
  const cells = screenCells(), body = S.cands.map((c, i) => `<tr><td>${esc(L(c.label))}<div class="why">${esc(T.cData)}${T.colon}${esc(T.candFrom[c.cand.dataSource])}</div></td>${
    PLACES.map((pl, j) => cell(i, j, cells.find(q => q.i === i && q.j === j).plan)).join('')}</tr>`).join('');
  $('screen').innerHTML = `<table><thead><tr><th>${esc(T.cCand)}</th>${PLACES.map(pl => `<th class="num">${esc(planName(canon({ ...S.plan, ...pl })))}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>${gap ? gapKey() : ''}`;
  const sum = [n.ok && T.screenOk(n.ok), n.out && T.screenOut(n.out), n.no && T.screenNo(n.no)].filter(Boolean).join(T.sep); // 0 格的那一類不寫出來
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
const CORE = ['radiation', 'temperature', 'freezing'], seen = f => (f.verdict === 'within' && CORE.some(a => f.unknownAxes.includes(a)) ? 'partial' : f.verdict);
const haveOf = f => product.axes.map(a => a.id).filter(a => f.axes[a].used !== null && f.axes[a].grade !== '—').map(axisShort).join(T.sep), verdictText = f => (seen(f) === 'partial' ? T.verdictOnly(haveOf(f)) : T.verdict[f.verdict]);
function renderSummary() {
  const r = S.result, f = r.final, left = f.remainingPct, b = baseDiffers() ? S.base.result : null, notes = [], ice = iced(r);
  // 最先出事的是結冰：結冰就是主結論。化學流失的百分比還照液態在算，退到下面當參考
  $('big').innerHTML = ice ? `<span class="word">${esc(T.frozen)}</span>` : left === null ? gapTag(leftGap(f), ' word') : `${left.toFixed(2)}<small>%</small>`;
  $('sumlab').textContent = ice ? T.freezeIn(dur(iceAt(r) * DAY)) : T.sumlab(r.plan.days, product.limitPct);
  $('verdict').innerHTML = mark(f, true);
  if (ice) notes.push(left === null ? noLeftWhy() : T.iceNote(r.plan.days, left.toFixed(2))); // 結冰又算不出剩餘含量（缺安定性數據）：那一句也要寫，不然取樣表整欄的「我沒查到」沒有交代
  else {
    if (left === null) notes.push(noLeftWhy());
    if (r.daysToLimit !== null) notes.push(T.first(axisShort(r.limitingAxis), T.after(dur(r.daysToLimit * DAY))));
    else if (S.long && S.long !== r) notes.push(S.long.daysToLimit !== null ? T.keepGoing(Math.round(S.long.daysToLimit), axisShort(S.long.limitingAxis)) : seen(f) === 'partial' ? T.keepGoing3Only(haveOf(f)) : T.keepGoing3);
  }
  if (!ice && b && left !== null && b.final.remainingPct !== null && Math.abs(left - b.final.remainingPct) >= .005) notes.push(T.vsBase(left > b.final.remainingPct ? T.more : T.less, Math.abs(left - b.final.remainingPct).toFixed(2)));
  const gaps = axesGap(f, f.unknownAxes); if (gaps) notes.push(T.unknownAx(gaps));
  $('sumnote').textContent = notes.join(T.gap);
}
const gradeOf = (r, id) => { const a = r.final.axes[id]; return id === 'freezing' && a.grade !== '—' && a.used !== null && r.thermal.model !== 'ambient' ? '算' : a.grade; }; // 艙外會不會結冰是熱模型算的；「不能結冰」這條界線才是文獻寫的
const mark = (f, text = false) => { const v = seen(f), label = verdictText(f); return `<span class="verdict ${v}" style="--s:var(--${{ within: 'good', out: 'crit', unknown: 'mute', partial: 'mute' }[v]})"${text ? '' : ` title="${esc(label)}"`}>${text ? esc(label) : ''}</span>`; };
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
    const said = g === '空' ? '' : `${esc(L(a.why))}${cite(a.sources)}`; // 「空」那幾格的原文就是「沒查到」，會跟「沒人量過」打架：沒有數字的列改由 gap 說是哪一種空、附出處
    const why = a.used === null && !na ? `${esc(L(a.gap.why))}${cite(a.gap.sources)}${said && `<br>${said}`}` : said;
    const body = a.used === null ? `<details><summary>${esc(T.whyNone)}</summary><div class="why">${why}</div></details>` : `<div class="why">${why}</div>`;
    const per = slope === null || na || ax.id === 'freezing' ? '' : `${slope < 0 ? '−' : '+'}${sig(Math.abs(slope) * 100, 2)}%`;
    return `<tr class="top"><td><b>${esc(L(ax.name))}</b></td><td class="num">${val}${meter}</td><td class="num">${esc(per)}</td><td>${g === '空' ? '' : `<span class="g ${GRADE[g].cls}" title="${esc(L(product.grades[g].text))}">${esc(L(product.grades[g].name))}</span>`}</td></tr><tr class="sub"><td colspan="4">${body}</td></tr>`;
  });
  $('axes').innerHTML = `<table><thead><tr><th>${esc(T.cAxis)}</th><th class="num">${esc(T.cUsed)}</th><th class="num">${esc(T.cDay)}</th><th>${esc(T.cGrade)}</th></tr></thead><tbody>${rows.join('')}</tbody></table>${r.final.unknownAxes.length ? gapKey() : ''}${b ? `<p class="why">${esc(T.baseTick)}</p>` : ''}`;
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
    const days = x.plan.days, cm = cumMkt(x), ice = iceDay(x), at = (d, of = x) => ({ m: d / dpm, gy: of.final.doseGy * d / of.plan.days });
    const tipAt = (d, c, left) => `<b>${esc(name)}</b><br>${esc(T.dayN(+d.toFixed(1)))}${T.colon}${esc(T.vEq)} ${fix(c, 1)} °C${T.comma}${sig(x.final.doseGy * d / days, 2)} Gy${d >= ice ? `${T.comma}${esc(T.wasFrozen)}` : left === null ? '' : `${T.comma}${esc(T.left)} ${left.toFixed(2)}%`}`;
    const pts = x.t.map((d, i) => ({ ...at(d), c: cm[i], tip: tipAt(d, cm[i], x.remainingPct[i]) }));
    const marks = x.daysToLimit === null ? [] : [{ ...at(x.daysToLimit), c: mktAt(x, cm, x.daysToLimit), label: `✕ ${axisShort(x.limitingAxis)}`, tip: `<b>${esc(name)}</b><br>${esc(T.first(axisShort(x.limitingAxis), T.after(dur(x.daysToLimit * DAY))))}` }];
    let ext = null; // 照這樣繼續放（最多三年）會走到哪裡
    if (long && long !== x && x.daysToLimit === null) {
      const lc = cumMkt(long), stop = long.daysToLimit ?? long.plan.days, ep = []; long.t.forEach((d, i) => { if (d > days && d < stop) ep.push({ ...at(d, long), c: lc[i] }); });
      const end = { ...at(stop, long), c: mktAt(long, lc, stop) }; ep.push(end);
      ext = { pts: ep, hit: long.daysToLimit === null ? null : { ...end, label: T.vHit(Math.round(stop)), short: T.vHitS(Math.round(stop)), tip: `<b>${esc(name)}</b><br>${esc(T.vHitTip(Math.round(stop), axisShort(long.limitingAxis)))}` } };
    }
    return { name, sub: iced(x) ? T.frozen : x.final.remainingPct === null ? '' : `${T.left} ${x.final.remainingPct.toFixed(2)}%`, color, pts, marks, minC: x.thermal.minC, maxC: x.thermal.maxC, ext };
  };
  const ends = x => `${planName(x.plan)}${T.comma}${sig(x.plan.days / dpm, 2)} ${T.months}${T.comma}${sig(x.final.doseGy, 2)} Gy${T.comma}${T.vEq} ${fix(cumMkt(x).at(-1), 0)} °C`;
  const designs = [design(r, T.cur, COL.cur, S.long)], shown = new Set([keyOf(r.plan)]); if (b) { designs.push(design(b, T.base, COL.base, null)); shown.add(keyOf(b.plan)); }
  const others = S.alts.filter(a => a.result && !shown.has(keyOf(a.plan))).map(({ plan, result: x }) => {
    const c = cumMkt(x).at(-1), out = x.daysToLimit !== null || iced(x), far = c > 40 || c < -10;
    return { m: x.plan.days / dpm, gy: x.final.doseGy, c, out, name: `${shortPlan(plan)}${out ? ` ✕${axisShort(iced(x) && x.limitingAxis !== 'freezing' ? 'freezing' : x.limitingAxis)}` : ''}${far ? T.paren(`${fix(c, 0)} °C`) : ''}`,
      tip: `<b>${esc(planName(plan))}</b><br>${x.final.remainingPct === null || iced(x) ? '' : `${esc(T.left)} ${x.final.remainingPct.toFixed(2)}%${T.comma}`}${fix(x.thermal.minC, 0)}${T.to}${fix(x.thermal.maxC, 0)} °C${T.comma}${esc(T.vEq)} ${fix(c, 0)} °C${out ? `<br>${esc(T.first(axisShort(iced(x) && x.limitingAxis !== 'freezing' ? 'freezing' : x.limitingAxis), T.after(dur(iceAt(x) * DAY))))}` : ''}` };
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
    const left = x.final.remainingPct, v = seen(x.final), ice = iced(x), iceD = ice ? iceAt(x) : Infinity, lim = x.daysToLimit ?? Infinity, when = Math.min(lim, iceD); // 結冰可能早於算得出來的那幾軸（lim），也可能是唯一看得出來的一件事
    const first = when < Infinity ? `${axisShort(iceD < lim ? 'freezing' : x.limitingAxis)}${T.comma}${T.after(dur(when * DAY))}` : v === 'within' ? T.never : v === 'partial' ? T.onlyNum(haveOf(x.final)) : T.verdict[x.final.verdict]; // 沒有數字的軸不能當成沒事
    const range = `${fix(x.thermal.minC, 0)}${T.to}${fix(x.thermal.maxC, 0)}\u00a0°C`; // 欄位夠寬就自己一欄，不夠寬就寫在放法底下（index.html 的 .wo、.wn）
    return `${tr}<td>${esc(name)}<div class="wn">${range}</div></td><td class="num">${ice ? esc(T.frozen) : left === null ? gapTag(leftGap(x.final)) : `${left.toFixed(2)}%`}</td><td class="num wo">${range}</td><td>${glued(mark(x.final), first)}</td><td>${me ? `<span class="kind m">${esc(T.nowUsing)}</span>` : `<button type="button" class="btn" data-apply="${i}">${esc(T.apply)}</button>`}</td></tr>`;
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
    if (prot && v.shares.length > 1) { const sec = r.plan.days * DAY; let a = null, all = null; try { a = radLoss(use, r.final.doseGy, sec); all = radLoss(['chains'], r.final.doseGy, sec); } catch { /* 沒有劑量就不寫這一句 */ }
      if (a !== null && all !== null) out.push(`<p class="note">${esc(T.mixLoss(r.plan.days, sig(a, 3), sig(all, 3)))}</p>`); }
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
const assumptions = r => [...r.assumptions.map(L), ...product.model.assumptions.filter(a => !SUPERSEDED.has(a)).map(L), ...(env.saa?.boundary?.note ? [`${T.wx.saa}${T.colon}${L(env.saa.boundary.note)}`] : []), ...T.visual];
function renderAssume() { $('assume').innerHTML = `<ul class="plain">${assumptions(S.result).map(a => `<li>${esc(a)}</li>`).join('')}</ul>`; }
function reportText() {
  const r = S.result, f = r.final, b = baseDiffers() ? S.base.result : null, o = [], E = r.environment, line = (k, v) => o.push(`  ${k}${T.colon}${v}`);
  o.push(T.rTitle, `${T.rAt}${T.colon}${utc(Date.now() / 1000)}`, '', `[${T.rProduct}]`, `  ${L(product.name)}`, '', `[${T.rParts}]`, `  ${partsName(r.plan.parts)}${T.colon}${r.plan.parts.map(id => L(part(id).name)).join(T.semi)}`, '', `[${T.rDesign}]`);
  line(T.where, planName(r.plan)); line(T.days, r.plan.days); line(T.sealed, r.plan.sealed ? T.sealedYes : T.sealedNo); line(T.start, utc(r.plan.startUnixS));
  const froze = iced(r); o.push('', `[${T.rResult}]`); // 最先出事的是結冰：跟畫面上的摘要一樣先寫結冰，化學流失的百分比退到後面當參考
  if (froze) { o.push(`  ${T.frozen}${T.colon}${T.freezeIn(dur(iceAt(r) * DAY))}`); if (f.remainingPct !== null) o.push(`  ${T.iceNote(r.plan.days, f.remainingPct.toFixed(2))}`); }
  else line(T.sumlab(r.plan.days, product.limitPct), f.remainingPct === null ? `${T.gapName[leftGap(f)]}${T.paren(noLeftWhy())}` : `${f.remainingPct.toFixed(2)}%`);
  line(T.rVerdict, verdictText(f)); if (!froze && r.daysToLimit !== null) o.push(`  ${T.first(axisShort(r.limitingAxis), T.after(dur(r.daysToLimit * DAY)))}`);
  line(T.eDoseTotal, `${sig(f.doseGy, 3)} Gy`); if (r.plan.where === 'outside') line(T.eThermal, `${fix(r.thermal.minC, 1)}${T.to}${fix(r.thermal.maxC, 1)} °C`);
  o.push('', `[${T.rAxes}]`);
  for (const ax of product.axes) { // 沒有數字的軸寫是哪一種空與理由；「空」那一格的原文就是「沒查到」，不再並列
    const a = f.axes[ax.id], g = gradeOf(r, ax.id), none = a.used === null && a.grade !== '—', v = a.grade === '—' ? L(product.grades['—'].name) : none ? T.gapName[a.gap.gapKind] : ax.id === 'freezing' ? (a.used ? T.frozen : T.notFrozen) : pct(a.used);
    o.push(`  ${L(ax.name)}${T.colon}${v}${g === '空' ? '' : T.paren(L(product.grades[g].name))}`, ...(none ? [`      ${L(a.gap.why)}`] : []), ...(g === '空' ? [] : [`      ${L(a.why)}`]));
  }
  if (axesGap(f, f.unknownAxes)) o.push(`  ${GAP_KINDS.map(k => `${T.gapName[k]}${T.colon}${T.gapKey[k]}`).join(T.semi)}`);
  if (b) { o.push('', `[${T.rBase}]`); line(T.base, `${planName(b.plan)}${T.comma}${b.plan.days} ${T.dayU}${T.comma}${partsName(b.plan.parts)}`); line(T.cLeft, `${b.final.remainingPct === null ? T.gapName[leftGap(b.final)] : `${b.final.remainingPct.toFixed(2)}%`} → ${froze ? T.frozen : f.remainingPct === null ? T.gapName[leftGap(f)] : `${f.remainingPct.toFixed(2)}%`}`); }
  o.push('', `[${T.rEnv}]`); for (const [k, q] of [[T.eDose, E.doseRatePerDay], [T.eTemp, E.tempC], [T.ePress, E.pressurePa], [T.eG, E.g], [T.eUv, E.uvWm2]]) line(k, `${qv(q)}${T.paren(T.kind[q.kind])}`);
  o.push(`  ${T.snap(utc(utcMs(env.fetchedAt) / 1000))}`);
  const sh = f.radicals; if (sh.complete && sh.shares.length > 1) { o.push('', `[${T.rMix}]`); for (const s of sh.shares) line(s.solute === product.model.protein ? T.insulin : short(s.id), pct(s.share)); }
  o.push('', `[${T.rSrc}]`, ...[...new Set(product.axes.flatMap(ax => [...f.axes[ax.id].sources, ...(f.axes[ax.id].gap?.sources ?? [])]))].map(s => `  - ${L(s)}`), `  - ${T.credits}`, '', `[${T.rAssume}]`, ...assumptions(r).map(a => `  - ${a}`));
  return o.join('\n');
}
function renderReport() { $('reportText').textContent = reportText(); $('copied').textContent = ''; }
function renderResults() { renderSummary(); renderScreen(); renderVerdictLine(); renderPullTable(); renderBase(); renderAxes(); renderVector(); renderMatrix(); renderDrill(); renderEnv(); renderAssume(); renderReport(); renderChart(); renderFx(); }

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
  renderPartsBoxes(); renderMixForm(); renderAkin(); renderSpectrum();
  $('presets').innerHTML = `${Object.keys(PRESETS).map(k => `<button type="button" class="btn" data-preset="${k}">${esc(T.presets[k])}</button>`).join('')}<span id="partsNote" class="why" role="status" style="align-self:center"></span>`;
  $('where').innerHTML = ['cabin', 'cold', 'outside'].map(w => `<label><input type="radio" name="where" id="w-${w}" value="${w}"><span>${esc(T.wh[w])}</span></label>`).join('');
  $('finish').innerHTML = Object.entries(finishes.finishes).map(([id, f]) => `<option value="${id}">${esc(L(f.name))} · α ${f.alpha.value} · ε ${f.eps.value}</option>`).join('');
  $('speed').innerHTML = [1, 60, 600].map((v, i) => `<option value="${v}">${esc(T.sp[i])}</option>`).join(''); $('speed').value = S.speed;
  $('tabs').innerHTML = Object.keys(T.tabs).map(k => `<button type="button" role="tab" data-tab="${k}" aria-selected="${k === S.tab}">${esc(T.tabs[k])}</button>`).join('');
  $('steps').firstElementChild.innerHTML = ''; renderSteps(); renderCands(); renderNewCand();
  $('open').querySelector('.stepcards').innerHTML = T.stepCards.map((c, i) => `<li><b>${i + 1}</b><h3>${esc(c.h)}</h3><p>${esc(c.p)}</p></li>`).join('');
  $('openNote').textContent = T.openNote(L(product.name));
  $('adv2').querySelector('summary').innerHTML = `<b>${esc(T.advLabel)}</b>${esc(T.advN(T.adv2.length))}<span>${esc(T.adv2.join(T.sep))}</span>`;
  $('whereNote').textContent = T.whereNote;
  syncClock(); syncForm(); renderPulls();
}
const noLeftWhy = () => (S.cands[S.pick]?.cand?.dataSource === 'none' ? T.noLeftCand : T.noLeft); // 沒有自己的安定性數據時，叫人去選「整瓶藥水」是錯的提示：那一層的溫度與結冰已經算不出來
function syncForm() {
  const p = S.plan, out = p.where === 'outside';
  for (const q of product.parts) { const box = $(`p-${q.id}`); if (box) box.checked = p.parts.includes(q.id); } // 剛換候選配方時勾選框還是上一份的（renderPartsBoxes 還沒重畫）：少掉的那一層沒有框，不能當成一定在
  if (!$('w-cabin')) return; // 啟動時 useCand 會比 renderStatic 早一步跑到這裡，那時這些控制項還沒建出來；renderStatic 自己會再叫一次
  for (const w of ['cabin', 'cold', 'outside']) $(`w-${w}`).checked = p.where === w;
  $('finish').value = p.finish; $('insul').value = p.insulationMm; $('insulOut').textContent = p.insulationMm ? `${p.insulationMm} ${T.mm}` : T.noInsul; $('days').value = $('daysN').value = p.days; $('sealed').checked = p.sealed;
  for (const id of ['finish', 'insul']) { $(id).disabled = !out; document.querySelector(`label[for="${id}"]`).classList.toggle('off', !out); }
  $('finishHelp').textContent = out ? T.finishHelp : T.finishOff; $('start').textContent = `${utc(startS())} ${T.startNote}`;
  if (S.pulls && S.pulls.some(d => d > p.days)) S.pulls = null; // 天數縮短到取樣日後面：回到建議的時間表
  if ($('pulls').children.length) renderPulls();
}
function wire() {
  $('steps').addEventListener('click', e => { const n = e.target.closest('[data-go]')?.dataset.go; if (n) setStep(+n); });
  $('goRun').addEventListener('click', () => setStep(3)); $('goOwn').addEventListener('click', () => setStep(1));
  $('go2').addEventListener('click', () => setStep(2)); $('go3').addEventListener('click', () => setStep(3));
  $('back2').addEventListener('click', () => setStep(1)); $('back3').addEventListener('click', () => setStep(2));
  $('pulls').addEventListener('change', e => { if (e.target.id === 'pullDays') setPulls(e.target.value); });
  $('pulls').addEventListener('click', e => { if (e.target.id === 'pullReset') { S.pulls = null; steady(() => { renderPulls(); if (S.result) renderPullTable(); }); } });
  $('parts').addEventListener('change', e => setParts(product.parts.map(p => p.id).filter(id => $(`p-${id}`).checked)));
  $('presets').addEventListener('click', e => { const k = e.target.dataset.preset; if (k) setParts(PRESETS[k] ?? product.parts.map(p => p.id)); });
  $('where').addEventListener('change', e => setPlan({ where: e.target.value }));
  addEventListener('keydown', e => { // E：把樣品放在準心瞄到的地方。輸入框裡打字時不算
    if (e.code !== 'KeyE' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')) return;
    if (!(stage?.mode === 'inside' && stage.inside && board)) return;
    const h = stage.inside.aimAt($('gl')); if (!h) return;
    e.preventDefault();
    if (h.kind === 'hatch' && !h.to) { openAdd(h); return; } // 空艙口：挑一個艙接上去
    board.pick(h);
  });
  addEventListener('keydown', e => { // X：拆掉自己接上去的那一艙（原本就有的 12 個拆不掉）
    if (e.code !== 'KeyX' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '')) return;
    if (!(stage?.mode === 'inside' && stage.inside)) return;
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
  $('play').addEventListener('click', () => setPlaying(!S.playing)); $('now').addEventListener('click', goNow);
  $('mapBtn').addEventListener('click', () => { const big = $('side').classList.toggle('big'); $('mapBtn').setAttribute('aria-expanded', big); $('mapKey').hidden = !big; }); $('speed').addEventListener('change', e => { S.speed = +e.target.value; });
  $('alts').addEventListener('click', e => { const i = e.target.dataset.apply; if (i !== undefined) { const a = S.alts[+i].plan; setPlan({ where: a.where, ...(a.where === 'outside' ? { finish: a.finish, insulationMm: a.insulationMm } : {}) }); } });
  $('matrix').addEventListener('click', e => { const k = e.target.closest('[data-cell]')?.dataset.cell; if (k) { S.cell = k.split('|'); steady(renderMatrix); } });
  $('cands').addEventListener('click', e => { const i = e.target.closest('[data-pick]')?.dataset.pick; if (i !== undefined) useCand(+i); });
  $('mixForm').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.pick) { const box = $(b.dataset.which === 'active' ? 'm-seek' : 'm-oseek'); box.value = b.dataset.pick; S.mix.picks = null; return void seekDrug(b.dataset.which); }
    if (b.id === 'intakeOpen') return $('m-file').click();
    if (b.id === 'intakeTpl') return saveFile('space-lab-formulation-template.csv', INTAKE_TEMPLATE, 'text/csv');
    if (b.id === 'intakeSave') return saveFile(`space-lab-formulation-${new Date().toISOString().slice(0, 10)}.json`, toIntakeJson(S.mix), 'application/json');
    if (b.id === 'mixSeek') return void seekDrug('active');
    if (b.id === 'mixSeekO') return void seekDrug('other');
    if (b.id === 'mixAddOther') return addMixOther();
    if (b.id === 'mixMake') return addMixCand();
    const d = b.dataset.drop; if (d !== undefined) { S.mix.others.splice(+d, 1); steady(renderMixForm); }
  });
  $('mixForm').addEventListener('change', e => { // 選了檔案：讀完就把 input 清掉，同一個檔案才選得了第二次
    if (e.target.id !== 'm-file') return;
    const f = e.target.files?.[0]; e.target.value = ''; if (f) void runIntake(f);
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
    const [pj, ej, fj, kj, rj] = await Promise.all(['insulin', 'env', 'finishes', 'koh', 'prior'].map(async n => { const res = await fetch(new URL(`../data/${n}.json`, import.meta.url)); if (!res.ok) throw new Error(`${n}.json ${res.status}`); return res.json(); }));
    raw = { product: pj, env: ej, finishes: fj }; product = loadProduct(pj); env = loadEnv(ej); finishes = loadFinishes(fj); S.koh = loadKoh(kj); S.priors = loadPriors(rj);
  } catch (err) { $('sumnote').textContent = `資料載入失敗 / Data failed to load: ${err.message}`; return; }
  tiers = [...new Set(product.parts.map(p => p.layer.zh))];
  const all = product.parts.map(p => p.id);
  const safe = p => { try { const n = normalizePlan({ parts: p.parts, where: p.where, finish: p.finish, insulationMm: p.insulationMm, days: p.days, sealed: p.sealed }, { product, env, finishes }); return { parts: all.filter(id => n.parts.includes(id)), where: n.where, container: 'vial', finish: n.finish, insulationMm: Math.round(n.insulationMm), days: Math.round(n.days), sealed: n.sealed }; } catch { return null; } };
  S.plan = (saved.plan && safe(saved.plan)) || { parts: all, where: 'cabin', container: 'vial', finish: 'white', insulationMm: 0, days: 180, sealed: true };
  try { S.lang = saved.lang ?? localStorage.getItem('lab-lang') ?? S.lang; } catch { /* 讀不到就用預設 */ } if (!UI[S.lang]) S.lang = 'zh';
  if (UI.zh.tabs[saved.tab]) S.tab = saved.tab; if ([1, 60, 600].includes(saved.speed)) S.speed = saved.speed;
  S.t0 = Math.floor(Date.now() / 60000) * 60; // 實驗從打開這一頁的那一分鐘開始，畫面上的時間就是真正的現在
  if (saved.now === false && saved.t0 > 0 && saved.cursor >= 0) { S.t0 = +saved.t0; S.cursor = +saved.cursor; S.now = false; } // 網頁更新前使用者停在別的時間：留在那裡
  S.step = [0, 1, 2, 3].includes(saved.step) ? saved.step : 0;
  if (Array.isArray(saved.pulls) && saved.pulls.length) S.pulls = saved.pulls.filter(d => Number.isInteger(d) && d >= 0 && d <= S.plan.days);
  startWorker();
  try { initCands(); if ([0, 1, 2].includes(saved.pick)) useCand(saved.pick, false); if (!saved.plan) S.plan = { ...S.plan, parts: S.cands[S.pick].cand.parts }; } catch (err) { console.error('initCands', err); $('sumnote').textContent = `候選配方建不起來 / Candidates failed: ${err.message}`; } // 建不起來就留原廠那一份，其他照常
  vec = createVector($('vec'), { product, freezeC: FREEZE }); vecPid = S.pid; world = createWorld($('map'), { env, src: new URL('../assets/earth-map.jpg', import.meta.url).href }); renderStatic(); renderWx(); wire(); bootStage();
  const bp = saved.base && safe(saved.base); if (bp) S.base = { plan: bp, result: null }; // 基準的結果由 recompute() 照現在的天數算
  setStep(S.step, false);
  await recompute(); requestAnimationFrame(frame);
  if (QUIET) return;
  if (OPEN) { pull().catch(() => {}); setInterval(() => { if (!document.hidden) pull().catch(() => {}); }, 15 * 60000); } else fromDb();
}
const hot = window.claude?.hot; // 網頁更新時把使用者改過的設計帶過去
hot?.snapshot?.(() => ({ step: S.step, pick: S.pick, pulls: S.pulls, plan: S.plan, base: S.base?.plan ?? null, lang: S.lang, tab: S.tab, speed: S.speed, cursor: S.cursor, t0: S.t0, now: S.now }));
if (hot?.ready) hot.ready(d => start(d ?? {})); else start(hot?.data ?? {});

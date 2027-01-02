// 多點擬合：一整張安定性試驗表（幾個溫度 × 幾個時間點）→ 一級反應＋阿瑞尼士的兩個參數，附 95% 信賴區間，
// 以及「一級反應配不配得上這組數據」的檢定。純計算：不 import、不碰畫面、不連網、不讀檔，資料由呼叫端傳進來。
//
// 為什麼要有這一支：溫度那一軸本來只吃得下四個數字（兩個溫度各放一個月掉多少）。
// 客戶手上最值錢的資料是 ICH 安定性試驗——三個溫度 × 七個時間點，那四格裝不下；
// 而且兩點擬合兩個參數永遠剛好配得上，配得好不好、有多不準，一個字都看不出來。
//
// 三件事這一支做，別的地方不做：
//   1. 多溫度多時間點一次擬合（對數尺度、Levenberg–Marquardt 法），起點固定在 100；
//      有第 0 天的量測才多估一個截距（fitIntercept 自動開）。
//   2. 95% 信賴區間：參數共變異 σ²·(JᵀJ)⁻¹ 配 t 分布，自由度＝點數 − 參數個數。
//      剛好兩點＝自由度 0，回 null，不給一個假的區間。
//   3. 純誤差檢定（lack-of-fit）：同一個溫度、同一個時間有兩筆以上重複量測才算得出純誤差；
//      p < 0.05 就在 issues 寫「一級反應配不上這組數據」，但**不自動換模型**——
//      換成哪一個是另一回事（成核、Weibull、鏈鎖各有各的假設），要有人看過才算。
//
// t 與 F 分布自己寫（正則化不完全貝塔函數，連分數展開），不引入套件：全部運算在訪客自己的裝置上跑。
// 本模組不引進任何文獻數字，只做算術：所有數字都是呼叫端傳進來的量測值算出來的。
//
// 殘差都在對數尺度上算（ln(剩餘比例)），因為一級反應的誤差在那個尺度上才是等變異的；
// 要給人看的 rmsePct 再換回百分點。零級對照組則在百分點尺度上擬合——那是它自己的自然尺度。

const KELVIN = 273.15;
const DEF_DAYS_PER_MONTH = 365.25 / 12; // ＝30.4375，跟 data/insulin.json 的 model.daysPerMonth 同一個值
const DEF_GAS_CONSTANT = 8.314;         // 跟 data/insulin.json 的 model.gasConstant 同一個值
const MAX_PCT = 110;                    // 量測值容許超過 100 一點（分析本身的誤差），再多就是填錯了
const LOF_ALPHA = 0.05;                 // lack-of-fit 判定的顯著水準
const ORDER_MARGIN = 0.01;              // 兩個模型的殘差平方和差不到 1% 就算平手

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = msg => { throw new Error(`fit：${msg}`); };
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const sum = a => a.reduce((x, y) => x + y, 0);
const sig = (x, n = 3) => (isNum(x) ? String(Number(x.toPrecision(n))) : '—');
const key9 = x => Number(x.toFixed(9)); // 分組用的鍵：浮點誤差不該讓同一個溫度變成兩組

// ── 分布函式：正則化不完全貝塔函數，連分數展開 ──

const LANCZOS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];

/** log Γ(x)，Lanczos 近似（g = 7、9 項）。x > 0 以外用反射公式 */
function lgamma(x) {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  const z = x - 1, t = z + 7.5;
  let a = LANCZOS[0];
  for (let i = 1; i < LANCZOS.length; i++) a += LANCZOS[i] / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** 不完全貝塔函數的連分數（修正 Lentz 法）。只在 x < (a+1)/(a+b+2) 那一側收斂得快，另一側由 betai 翻過去 */
function betacf(a, b, x) {
  const MAXIT = 400, EPS = 3e-16, FPMIN = 1e-300;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** 正則化不完全貝塔函數 I_x(a, b) */
export function betai(a, b, x) {
  if (!(isNum(a) && a > 0 && isNum(b) && b > 0)) fail(`betai 的 a 與 b 要大於 0，收到 ${a}、${b}`);
  if (!isNum(x)) fail(`betai 的 x 要是數字，收到 ${x}`);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log1p(-x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}

/** t 分布的累積機率 P(T ≤ t)，自由度 df */
export function tCdf(t, df) {
  if (!(isNum(df) && df > 0)) fail(`tCdf 的自由度要大於 0，收到 ${df}`);
  if (!isNum(t)) fail(`tCdf 的 t 要是數字，收到 ${t}`);
  const half = 0.5 * betai(df / 2, 0.5, df / (df + t * t));
  return t > 0 ? 1 - half : half;
}

/** t 分布的分位數（tCdf 的反函數），二分法找。p 要在 0 和 1 之間 */
export function tQuantile(p, df) {
  if (!(isNum(p) && p > 0 && p < 1)) fail(`tQuantile 的 p 要在 0 和 1 之間，收到 ${p}`);
  if (!(isNum(df) && df > 0)) fail(`tQuantile 的自由度要大於 0，收到 ${df}`);
  if (p === 0.5) return 0;
  let lo = -1e9, hi = 1e9;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (tCdf(mid, df) < p) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** F 分布的累積機率 P(F ≤ f)，自由度 (df1, df2) */
export function fCdf(f, df1, df2) {
  if (!(isNum(df1) && df1 > 0 && isNum(df2) && df2 > 0)) fail(`fCdf 的自由度要大於 0，收到 ${df1}、${df2}`);
  if (!isNum(f)) fail(`fCdf 的 f 要是數字，收到 ${f}`);
  if (f <= 0) return 0;
  return betai(df1 / 2, df2 / 2, df1 * f / (df1 * f + df2));
}

// ── 線性代數：高斯消去（部分樞軸），同時解多個右端 ──

/** 解 A·X = B。A 是 n×n、B 是 n×m。奇異就回 null */
function solve(Ain, Bin) {
  const n = Ain.length, m = Bin[0].length;
  const A = Ain.map((row, i) => [...row, ...Bin[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    if (!(Math.abs(A[piv][col]) > 1e-300)) return null;
    [A[col], A[piv]] = [A[piv], A[col]];
    const dv = A[col][col];
    for (let j = col; j < n + m; j++) A[col][j] /= dv;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = A[r][col];
      if (f === 0) continue;
      for (let j = col; j < n + m; j++) A[r][j] -= f * A[col][j];
    }
  }
  const out = A.map(row => row.slice(n));
  return out.every(row => row.every(isNum)) ? out : null;
}

const eye = n => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));

/** 數值雅可比矩陣（中央差分）。步長照參數大小取，但有下限：參數接近 0 時步長太小會被浮點誤差吃掉 */
function jacobian(resid, p, r0) {
  const m = p.length, J = r0.map(() => new Array(m).fill(0));
  for (let k = 0; k < m; k++) {
    const h = 1e-7 * Math.max(Math.abs(p[k]), 1);
    const pp = [...p], pm = [...p];
    pp[k] += h; pm[k] -= h;
    const rp = resid(pp), rm = resid(pm);
    for (let i = 0; i < r0.length; i++) J[i][k] = (rp[i] - rm[i]) / (2 * h);
  }
  return J;
}

const ssOf = r => sum(r.map(x => x * x));

/**
 * Levenberg–Marquardt：最小化 Σ resid(p)²。
 * 殘差已經小到只剩浮點誤差（剛好配得上的情形，例如兩點擬合兩個參數）就直接停住，不去動起始值。
 */
function lm(resid, p0, { maxIter = 200, tol = 1e-15 } = {}) {
  let p = [...p0], r = resid(p), ss = ssOf(r), lambda = 1e-3, iterations = 0, stopped = 'maxIter';
  if (!Number.isFinite(ss)) fail('起始值算出來的殘差不是有限數：輸入的溫度或時間可能超出範圍');
  for (let it = 0; it < maxIter; it++) {
    if (ss <= 1e-28) { stopped = 'exact'; break; }
    iterations = it + 1;
    const J = jacobian(resid, p, r);
    const m = p.length;
    const JtJ = Array.from({ length: m }, (_, a) => Array.from({ length: m }, (_, b) => sum(J.map(row => row[a] * row[b]))));
    const Jtr = Array.from({ length: m }, (_, a) => sum(J.map((row, i) => row[a] * r[i])));
    let improved = false, small = false;
    for (let tries = 0; tries < 40; tries++) {
      const A = JtJ.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lambda) + 1e-300 : v)));
      const step = solve(A, Jtr.map(v => [-v]));
      if (!step) { lambda *= 10; if (lambda > 1e14) break; continue; }
      const pn = p.map((v, i) => v + step[i][0]);
      const rn = resid(pn);
      const ssn = ssOf(rn);
      if (Number.isFinite(ssn) && ssn < ss) {
        small = (ss - ssn) / Math.max(ss, 1e-300) < tol;
        p = pn; r = rn; ss = ssn;
        lambda = Math.max(lambda / 10, 1e-12);
        improved = true;
        break;
      }
      lambda *= 10;
      if (lambda > 1e14) break;
    }
    if (!improved) { stopped = 'noStep'; break; }
    if (small) { stopped = 'converged'; break; }
  }
  return { p, r, ss, iterations, stopped };
}

// ── 每一個溫度各自的速率 ──

/** 一個溫度群組的對數回歸：過原點（有截距要估時連截距一起）。回每月速率與它的標準誤 */
function perTempFit(rows, fitIntercept) {
  const t = rows.map(q => q.months), y = rows.map(q => q.lnY), ng = rows.length;
  if (fitIntercept) {
    const tb = sum(t) / ng, yb = sum(y) / ng;
    const stt = sum(t.map(v => (v - tb) ** 2));
    if (!(stt > 0)) return { kPerMonth: null, se: null, n: ng };
    const slope = sum(t.map((v, i) => (v - tb) * (y[i] - yb))) / stt;
    const c = yb - slope * tb;
    const rss = sum(t.map((v, i) => (y[i] - (c + slope * v)) ** 2));
    const df = ng - 2;
    return { kPerMonth: -slope, se: df > 0 ? Math.sqrt(rss / df / stt) : null, n: ng };
  }
  const stt = sum(t.map(v => v * v));
  if (!(stt > 0)) return { kPerMonth: null, se: null, n: ng };
  const slope = sum(t.map((v, i) => v * y[i])) / stt;
  const rss = sum(t.map((v, i) => (y[i] - slope * v) ** 2));
  const df = ng - 1;
  return { kPerMonth: -slope, se: df > 0 ? Math.sqrt(rss / df / stt) : null, n: ng };
}

/** ln k 對 1/T 的回歸：回 { eaKJ, lnKAtRef }。點不夠或速率非正就回 null */
function arrheniusStart(per, refK, gasConstant) {
  const ok = per.filter(u => u.kPerMonth !== null && u.kPerMonth > 0);
  if (ok.length < 2) return null;
  const x = ok.map(u => 1 / (u.tempC + KELVIN)), y = ok.map(u => Math.log(u.kPerMonth));
  const xb = sum(x) / x.length, yb = sum(y) / y.length;
  const sxx = sum(x.map(v => (v - xb) ** 2));
  if (!(sxx > 0)) return null;
  const slope = sum(x.map((v, i) => (v - xb) * (y[i] - yb))) / sxx;
  return { eaKJ: -slope * gasConstant / 1000, lnKAtRef: yb - slope * xb + slope / refK };
}

// ── 零級反應的對照組（只拿來比殘差，不當預測用） ──

/** 零級：剩餘含量 = 起點 − k₀(T)·t，在百分點尺度上擬合。回 { rss, k0RefPerMonth, eaKJ } 或 null */
function fitZeroOrder(pts, { hasEa, refK, gasConstant, fitIntercept, groups }) {
  const per = groups.map(g => {
    const start = fitIntercept ? sum(g.rows.map(q => q.remainingPct)) / g.rows.length : 100;
    const t = g.rows.map(q => q.months), d = g.rows.map(q => start - q.remainingPct);
    const stt = sum(t.map(v => v * v));
    return { tempC: g.tempC, kPerMonth: stt > 0 ? sum(t.map((v, i) => v * d[i])) / stt : null };
  });
  const ok = per.filter(u => u.kPerMonth !== null && u.kPerMonth > 0);
  if (!ok.length) return null;
  const ar = hasEa ? arrheniusStart(per, refK, gasConstant) : null;
  const lnK0 = ar ? ar.lnKAtRef : Math.log(sum(ok.map(u => u.kPerMonth)) / ok.length);
  const ea0 = ar ? ar.eaKJ : 0;
  const y0Start = fitIntercept ? sum(pts.filter(q => q.days === 0).map(q => q.remainingPct)) / Math.max(1, pts.filter(q => q.days === 0).length) : 100;
  const p0 = [lnK0, ...(hasEa ? [ea0] : []), ...(fitIntercept ? [y0Start] : [])];
  const kAt = (p, tempK) => Math.exp(p[0] - (hasEa ? p[1] * 1000 / gasConstant * (1 / tempK - 1 / refK) : 0));
  const y0of = p => (fitIntercept ? p[p.length - 1] : 100);
  const resid = p => pts.map(q => q.remainingPct - (y0of(p) - kAt(p, q.tempK) * q.months));
  let out;
  try { out = lm(resid, p0); } catch { return null; }
  if (!Number.isFinite(out.ss)) return null;
  return { rss: out.ss, k0RefPerMonth: kAt(out.p, refK), eaKJ: hasEa ? out.p[1] : null };
}

// ── 主函式 ──

/**
 * 一整張安定性試驗表 → 一級反應＋阿瑞尼士的參數。
 * points = [{ tempC, days, remainingPct, batch? }]；起點固定在 100，有第 0 天的量測就多估一個截距。
 * 回傳的物件已凍結；沒有數字的地方一律是 null，不用 0 頂替。
 */
export function fitStability(points, { gasConstant = DEF_GAS_CONSTANT, daysPerMonth = DEF_DAYS_PER_MONTH, refTempC = null } = {}) {
  if (!Array.isArray(points)) fail(`points 要是一個陣列，收到 ${isObj(points) ? '一個物件' : points}`);
  if (!(isNum(gasConstant) && gasConstant > 0)) fail(`gasConstant 要大於 0，收到 ${gasConstant}`);
  if (!(isNum(daysPerMonth) && daysPerMonth > 0)) fail(`daysPerMonth 要大於 0，收到 ${daysPerMonth}`);
  if (refTempC !== null && !isNum(refTempC)) fail(`refTempC 要是數字或 null，收到 ${refTempC}`);
  if (points.length < 2) fail(`至少要兩個量測點，收到 ${points.length} 個`);

  const pts = points.map((p, i) => {
    const where = `第 ${i + 1} 個點`;
    if (!isObj(p)) fail(`${where}要是一個物件，收到 ${Array.isArray(p) ? '一個陣列' : p}`);
    if (!isNum(p.tempC) || p.tempC <= -KELVIN) fail(`${where}的 tempC 要高於絕對零度（−273.15 °C），收到 ${p.tempC}`);
    if (!isNum(p.days) || p.days < 0) fail(`${where}的 days 要是 0 或正數，收到 ${p.days}`);
    if (!isNum(p.remainingPct) || p.remainingPct <= 0 || p.remainingPct > MAX_PCT) fail(`${where}的 remainingPct 要大於 0、不超過 ${MAX_PCT}，收到 ${p.remainingPct}`);
    return { tempC: p.tempC, days: p.days, remainingPct: p.remainingPct, batch: p.batch ?? null,
      tempK: p.tempC + KELVIN, months: p.days / daysPerMonth, lnY: Math.log(p.remainingPct / 100) };
  });
  if (!pts.some(q => q.days > 0)) fail('每一個點的 days 都是 0：沒有時間就算不出速率');

  const issues = [], sentences = [];
  const note = (zh, en) => { issues.push(bi(zh, en)); };
  const say = (zh, en) => { sentences.push(bi(zh, en)); };

  const temps = [...new Set(pts.map(q => key9(q.tempC)))].sort((a, b) => a - b);
  const groups = temps.map(T => ({ tempC: T, rows: pts.filter(q => key9(q.tempC) === T) }));
  const hasEa = temps.length >= 2;
  const ref = refTempC === null ? temps[0] : refTempC;
  const refK = ref + KELVIN;
  const fitIntercept = pts.some(q => q.days === 0);
  const nParams = 1 + (hasEa ? 1 : 0) + (fitIntercept ? 1 : 0);
  const n = pts.length;
  if (n < nParams) fail(`只有 ${n} 個量測點，估不了 ${nParams} 個參數`);

  const per = groups.map(g => ({ tempC: g.tempC, ...perTempFit(g.rows, fitIntercept) }));
  const ar = hasEa ? arrheniusStart(per, refK, gasConstant) : null;
  const positives = per.filter(u => u.kPerMonth !== null && u.kPerMonth > 0);
  if (!positives.length) note('每一個溫度量到的含量都沒有下降（或反而上升）：這組數據看不出衰減，擬合出來的速率只是數值上的殘渣，不要當成結果。',
    'At no temperature does the measured content fall (or it rises): this data shows no decay, and the fitted rate is numerical residue rather than a result.');
  const lnKStart = ar ? ar.lnKAtRef
    : positives.length ? Math.log(sum(positives.map(u => u.kPerMonth)) / positives.length)
      : Math.log(1e-6);
  const eaStart = ar ? ar.eaKJ : 0;
  const day0 = pts.filter(q => q.days === 0);
  const c0Start = fitIntercept ? Math.log(sum(day0.map(q => q.remainingPct)) / day0.length / 100) : 0;

  const p0 = [lnKStart, ...(hasEa ? [eaStart] : []), ...(fitIntercept ? [c0Start] : [])];
  const kAt = (p, tempK) => Math.exp(p[0] - (hasEa ? p[1] * 1000 / gasConstant * (1 / tempK - 1 / refK) : 0));
  const c0of = p => (fitIntercept ? p[p.length - 1] : 0);
  const resid = p => pts.map(q => q.lnY - (c0of(p) - kAt(p, q.tempK) * q.months));

  const out = lm(resid, p0);
  const p = out.p, rss = out.ss;
  const kRefPerMonth = kAt(p, refK);
  const eaJPerMol = hasEa ? p[1] * 1000 : null;
  const df = n - nParams;

  // ── 信賴區間：σ²·(JᵀJ)⁻¹ 配 t 分布 ──
  let ci95 = null, seLnK = null, seEa = null, ciWhy = null;
  if (df <= 0) {
    ciWhy = n === 2 && nParams === 2
      ? bi('兩點剛好決定兩個參數，沒有多的資訊可以估誤差，所以沒有信賴區間。',
           'Two points exactly determine two parameters, leaving no spare information from which to estimate the error, so there is no confidence interval.')
      : bi(`${n} 個點剛好決定 ${nParams} 個參數，沒有多的資訊可以估誤差，所以沒有信賴區間。`,
           `${n} points exactly determine ${nParams} parameters, leaving no spare information from which to estimate the error, so there is no confidence interval.`);
  } else {
    const J = jacobian(resid, p, out.r);
    const JtJ = Array.from({ length: nParams }, (_, a) => Array.from({ length: nParams }, (_, b) => sum(J.map(row => row[a] * row[b]))));
    const inv = solve(JtJ, eye(nParams));
    if (!inv) {
      ciWhy = bi('參數之間完全共線（例如每一個溫度只有一個時間點），共變異矩陣反不出來，所以沒有信賴區間。',
                 'The parameters are perfectly collinear (for instance only one time point at each temperature), so the covariance matrix cannot be inverted and there is no confidence interval.');
    } else {
      const s2 = rss / df, tStar = tQuantile(0.975, df);
      const vLnK = s2 * inv[0][0], vEa = hasEa ? s2 * inv[1][1] : null;
      seLnK = vLnK > 0 ? Math.sqrt(vLnK) : null;
      seEa = vEa !== null && vEa > 0 ? Math.sqrt(vEa) : null;
      ci95 = {
        kRefPerMonth: seLnK === null ? null : [kRefPerMonth * Math.exp(-tStar * seLnK), kRefPerMonth * Math.exp(tStar * seLnK)],
        eaKJ: seEa === null ? null : [p[1] - tStar * seEa, p[1] + tStar * seEa],
        // ln k 與活化能（kJ/mol）的共變異：把誤差傳到參考溫度以外的溫度時要用（interval.js 的 paramSdFromFit）
        covLnKEaKJ: hasEa && seLnK !== null && seEa !== null ? s2 * inv[0][1] : null,
        tStar, df,
      };
      if (seLnK === null || (hasEa && seEa === null)) {
        ciWhy = bi('殘差剛好是 0（模型完全通過每一個點），估不出誤差的大小，所以區間寬度是 0、不給區間。',
                   'The residuals are exactly zero (the model passes through every point), so the size of the error cannot be estimated and no interval is given.');
      }
    }
  }

  // ── 殘差與零級對照 ──
  const predPct = q => 100 * Math.exp(c0of(p) - kAt(p, q.tempK) * q.months);
  const firstOrderRss = sum(pts.map(q => (predPct(q) - q.remainingPct) ** 2));
  const rmsePct = Math.sqrt(firstOrderRss / n);
  const zero = fitZeroOrder(pts, { hasEa, refK, gasConstant, fitIntercept, groups });
  const zeroOrderRss = zero ? zero.rss : null;
  const prefers = zeroOrderRss === null ? null
    : firstOrderRss < zeroOrderRss * (1 - ORDER_MARGIN) ? 'firstOrder'
      : zeroOrderRss < firstOrderRss * (1 - ORDER_MARGIN) ? 'zeroOrder' : 'tie';

  // ── lack-of-fit：有重複量測才算得出純誤差 ──
  const cells = new Map();
  for (const q of pts) {
    const k = `${key9(q.tempC)}@${key9(q.days)}`;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(q);
  }
  let ssPure = 0, dfPure = 0, reps = 0;
  for (const rows of cells.values()) {
    if (rows.length < 2) continue;
    reps++;
    const mb = sum(rows.map(q => q.lnY)) / rows.length;
    ssPure += sum(rows.map(q => (q.lnY - mb) ** 2));
    dfPure += rows.length - 1;
  }
  let lackOfFit = null, lofWhy = null;
  if (dfPure < 1) {
    lofWhy = bi('沒有重複量測（同一個溫度、同一個時間要有兩筆以上），純誤差算不出來，所以沒辦法檢定一級反應配不配得上。',
                'There are no replicates (two or more readings at the same temperature and the same time), so the pure error cannot be computed and whether a first-order model fits cannot be tested.');
  } else if (df - dfPure < 1) {
    lofWhy = bi(`重複量測用掉 ${dfPure} 個自由度，剩下 ${df - dfPure} 個給失配項，不夠做檢定：要嘛多幾個時間點、要嘛少幾組重複。`,
                `The replicates use ${dfPure} degrees of freedom, leaving ${df - dfPure} for the lack-of-fit term, which is not enough to run the test: either more time points or fewer replicate groups are needed.`);
  } else if (!(ssPure > 0)) {
    lofWhy = bi(`${reps} 組重複量測的數字完全一樣，純誤差是 0，除出來會是無限大，所以不給檢定結果。`,
                `The readings within all ${reps} replicate groups are identical, so the pure error is zero; the ratio would be infinite and no test result is given.`);
  } else {
    const df1 = df - dfPure, df2 = dfPure;
    const F = (Math.max(0, rss - ssPure) / df1) / (ssPure / df2);
    lackOfFit = { F, df1, df2, p: 1 - fCdf(F, df1, df2) };
  }

  // ── 說明與提醒 ──
  if (!hasEa) {
    note(`只量了一個溫度（${sig(temps[0])} °C），活化能估不出來：要看溫度怎麼影響速率，至少要兩個溫度。`,
      `Only one temperature was measured (${sig(temps[0])} °C), so no activation energy can be estimated: at least two temperatures are needed to see how temperature changes the rate.`);
  } else if (eaJPerMol <= 0) {
    note(`擬合出來的活化能是 ${sig(eaJPerMol / 1000)} kJ/mol，不是正的：高溫那邊掉得沒有比低溫多，阿瑞尼士外推會往錯的方向走，不要拿去推到別的溫度。`,
      `The fitted activation energy is ${sig(eaJPerMol / 1000)} kJ/mol, which is not positive: the higher temperature did not lose more than the lower, so an Arrhenius extrapolation would run the wrong way and must not be used at other temperatures.`);
  } else if (temps.length === 2) {
    note('只有兩個溫度：阿瑞尼士關係是不是直線，這組數據檢查不出來（兩點永遠是一條直線）。三個溫度才看得出彎不彎。',
      'Only two temperatures: whether the Arrhenius relation is a straight line cannot be checked from this data (two points always are one). Three temperatures are needed to see any curvature.');
  }
  if (lackOfFit && lackOfFit.p < LOF_ALPHA) {
    note(`一級反應配不上這組數據（純誤差檢定 F = ${sig(lackOfFit.F)}、自由度 ${lackOfFit.df1} 與 ${lackOfFit.df2}、p = ${sig(lackOfFit.p, 2)}）：重複量測彼此的差距比模型偏離數據的差距小得多，代表偏離不是雜訊。這裡不會自動換模型——換成哪一個要有人看過才算。`,
      `A first-order model does not fit this data (pure-error test F = ${sig(lackOfFit.F)}, ${lackOfFit.df1} and ${lackOfFit.df2} degrees of freedom, p = ${sig(lackOfFit.p, 2)}): the spread between replicates is far smaller than the model's departure from the data, so that departure is not noise. No model is substituted automatically — which one to use instead is for a person to decide.`);
  }
  if (prefers === 'zeroOrder') {
    note(`零級反應（每個月掉固定的量）配得比一級反應好：殘差平方和 ${sig(zeroOrderRss)} 對 ${sig(firstOrderRss)}（百分點²）。一級的參數照樣回給你，但這組數據沒有支持它。`,
      `A zero-order model (a fixed amount lost each month) fits better than first order: residual sum of squares ${sig(zeroOrderRss)} against ${sig(firstOrderRss)} (percentage points²). The first-order parameters are still returned, but this data does not support them.`);
  }
  if (fitIntercept) {
    note(`有第 0 天的量測，所以起點沒有固定在 100，多估了一個截距（估出來是 ${sig(100 * Math.exp(c0of(p)))}%）。`,
      `A day-zero reading is present, so the starting value is not fixed at 100 and an intercept was estimated as well (it comes out at ${sig(100 * Math.exp(c0of(p)))}%).`);
  }
  if (out.stopped === 'maxIter' || out.stopped === 'noStep') {
    if (rss > 0 && out.stopped === 'maxIter') note('擬合跑到次數上限還沒收斂：參數只能當成概略值。',
      'The fit reached the iteration limit without converging: read the parameters as approximate only.');
  }

  say(`${n} 個量測點、${temps.length} 個溫度（${temps.map(x => sig(x)).join('、')} °C），參考溫度取 ${sig(ref)} °C。`,
    `${n} measured points at ${temps.length} temperature(s) (${temps.map(x => sig(x)).join(', ')} °C), with ${sig(ref)} °C taken as the reference.`);
  say(`一級反應在對數尺度上一次擬合全部的點：參考溫度下每月 ${sig(kRefPerMonth, 4)}（一個月掉 ${sig(100 * (1 - Math.exp(-kRefPerMonth)))}%）`
    + (eaJPerMol === null ? '，活化能沒有估。' : `、活化能 ${sig(eaJPerMol / 1000, 4)} kJ/mol。`),
    `A first-order model was fitted to all the points at once on a log scale: ${sig(kRefPerMonth, 4)} per month at the reference temperature (${sig(100 * (1 - Math.exp(-kRefPerMonth)))}% lost in one month)`
    + (eaJPerMol === null ? ', with no activation energy estimated.' : `, activation energy ${sig(eaJPerMol / 1000, 4)} kJ/mol.`));
  say(`擬合後每一點平均差 ${sig(rmsePct)} 個百分點。`, `The fit misses each point by ${sig(rmsePct)} percentage points on average.`);
  if (ci95 && ci95.kRefPerMonth) {
    say(`95% 信賴區間（自由度 ${df}）：速率 ${sig(ci95.kRefPerMonth[0], 3)} 到 ${sig(ci95.kRefPerMonth[1], 3)} 每月`
      + (ci95.eaKJ ? `、活化能 ${sig(ci95.eaKJ[0], 3)} 到 ${sig(ci95.eaKJ[1], 3)} kJ/mol。` : '。'),
      `95% confidence interval (${df} degrees of freedom): rate ${sig(ci95.kRefPerMonth[0], 3)} to ${sig(ci95.kRefPerMonth[1], 3)} per month`
      + (ci95.eaKJ ? `, activation energy ${sig(ci95.eaKJ[0], 3)} to ${sig(ci95.eaKJ[1], 3)} kJ/mol.` : '.'));
  }
  if (ciWhy) say(ciWhy.zh, ciWhy.en);
  if (lackOfFit) {
    say(`純誤差檢定：F = ${sig(lackOfFit.F)}、自由度 ${lackOfFit.df1} 與 ${lackOfFit.df2}、p = ${sig(lackOfFit.p, 2)}`
      + (lackOfFit.p < LOF_ALPHA ? '——一級反應配不上這組數據。' : '——沒有證據說一級反應配不上。'),
      `Pure-error test: F = ${sig(lackOfFit.F)}, ${lackOfFit.df1} and ${lackOfFit.df2} degrees of freedom, p = ${sig(lackOfFit.p, 2)}`
      + (lackOfFit.p < LOF_ALPHA ? ' — a first-order model does not fit this data.' : ' — there is no evidence that a first-order model fails to fit.'));
  } else if (lofWhy) say(lofWhy.zh, lofWhy.en);

  const longestDaysAtRef = (() => {
    const atRef = pts.filter(q => key9(q.tempC) === key9(ref));
    return atRef.length ? Math.max(...atRef.map(q => q.days)) : null;
  })();

  return freeze({
    kRefPerMonth, eaJPerMol, refTempC: ref,
    minTempC: temps[0], maxTempC: temps[temps.length - 1],
    longestDaysAtRef, n, df, rmsePct,
    ci95,
    perTemp: per.map(u => ({ tempC: u.tempC, kPerMonth: u.kPerMonth, se: u.se, n: u.n })),
    lackOfFit,
    orderCheck: { firstOrderRss, zeroOrderRss, prefers },
    issues,
    why: bi(sentences.map(s => s.zh).join(''), sentences.map(s => s.en).join(' ')),
    fitIntercept, interceptPct: fitIntercept ? 100 * Math.exp(c0of(p)) : null,
    daysPerMonth, gasConstant,
    converged: out.stopped === 'converged' || out.stopped === 'exact', iterations: out.iterations,
    logRss: rss,
  });
}

/**
 * 相容用：舊的四個數字 → 兩個點（各放一個月）。
 * 舊格式說的是「在這個溫度放一個月掉多少 %」，所以兩個點的 days 都是一個月。
 */
export function toPoints(st, { daysPerMonth = DEF_DAYS_PER_MONTH } = {}) {
  if (!isObj(st)) fail(`toPoints 要一個物件（lowC、lowLossPct、highC、highLossPct），收到 ${Array.isArray(st) ? '一個陣列' : st}`);
  const miss = ['lowC', 'lowLossPct', 'highC', 'highLossPct'].filter(k => !isNum(st[k]));
  if (miss.length) fail(`toPoints 缺 ${miss.join('、')}`);
  if (!(isNum(daysPerMonth) && daysPerMonth > 0)) fail(`daysPerMonth 要大於 0，收到 ${daysPerMonth}`);
  return freeze([
    { tempC: st.lowC, days: daysPerMonth, remainingPct: 100 - st.lowLossPct, batch: null },
    { tempC: st.highC, days: daysPerMonth, remainingPct: 100 - st.highLossPct, batch: null },
  ]);
}

/**
 * 擬合結果 → extrap.js 的 extrapolationReach 吃得下的安定性物件。
 * lowMonths／highMonths 是最低與最高溫那一臂實際量到幾個月，所以外推上限用得上真的試驗長度，不再退回「至少一個月」。
 * 湊不出 extrap.js 收得下的形狀（只有一個溫度、活化能不是正的、某一臂只量到第 0 天）就回 null，不硬給。
 */
export function toExtrapStability(fit, points) {
  if (!isObj(fit)) fail(`toExtrapStability 的第一個參數要是 fitStability 的回傳值，收到 ${fit}`);
  if (!isNum(fit.kRefPerMonth) || !isNum(fit.refTempC) || !isNum(fit.minTempC) || !isNum(fit.maxTempC)) fail('toExtrapStability 的第一個參數不是 fitStability 的回傳值：缺 kRefPerMonth、refTempC、minTempC 或 maxTempC');
  const pts = points ?? [];
  if (!Array.isArray(pts)) fail(`toExtrapStability 的第二個參數要是量測點陣列或 null，收到 ${typeof points}`);
  if (fit.eaJPerMol === null || !(fit.eaJPerMol > 0)) return null;
  if (fit.minTempC >= fit.maxTempC) return null;

  const R = fit.gasConstant ?? DEF_GAS_CONSTANT;
  const kAt = tempC => fit.kRefPerMonth * Math.exp(-fit.eaJPerMol / R * (1 / (tempC + KELVIN) - 1 / (fit.refTempC + KELVIN)));
  const lossPct = tempC => 100 * (1 - Math.exp(-kAt(tempC)));
  const monthsAt = tempC => {
    const at = pts.filter(q => isNum(q?.tempC) && isNum(q?.days) && key9(q.tempC) === key9(tempC));
    if (!at.length) return null;
    const d = Math.max(...at.map(q => q.days));
    return d > 0 ? d / (fit.daysPerMonth ?? DEF_DAYS_PER_MONTH) : null;
  };
  const lowLossPct = lossPct(fit.minTempC), highLossPct = lossPct(fit.maxTempC);
  const lowMonths = monthsAt(fit.minTempC), highMonths = monthsAt(fit.maxTempC);
  // extrap.js 的 checkStability 會擋的那幾條，這裡先自己擋：擋不過就回 null，不要讓它 throw
  if (!(lowLossPct > 0 && lowLossPct < 100 && highLossPct > 0 && highLossPct < 100)) return null;
  if (!(highLossPct > lowLossPct)) return null;
  if (!(isNum(lowMonths) && lowMonths > 0 && isNum(highMonths) && highMonths > 0)) return null;
  return freeze({ lowC: fit.minTempC, lowLossPct, highC: fit.maxTempC, highLossPct, lowMonths, highMonths });
}

export const FIT_DEFAULTS = freeze({ gasConstant: DEF_GAS_CONSTANT, daysPerMonth: DEF_DAYS_PER_MONTH, maxPct: MAX_PCT, lofAlpha: LOF_ALPHA, orderMargin: ORDER_MARGIN });

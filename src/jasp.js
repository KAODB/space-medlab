// 把結果交給真的 R 算：不確定度區間，以及那個區間是哪一項造成的。
//
// 為什麼要 R：這一頁本來只給一個點估計（「剩 97.7%」），沒有「±多少」。
// 輸入本身是有誤差的——速率常數是從同類推來的（lambda.js 量過它推得多準），
// 劑量是量測值也有範圍。誤差要往下傳，結果才是一個分布而不是一個數字。
//
// R 怎麼進到使用者的瀏覽器：webR（R 編譯成 WebAssembly）。整個 R 在訪客自己的
// 裝置上跑，沒有伺服器，也不經過任何人的電腦。這一支只負責「組 R 程式碼」與
// 「讀 R 的回覆」，不碰網路也不碰畫面，所以測得起來。
//
// 跟 JASP 的關係：JASP 本身是桌面程式，沒有可以被網頁呼叫的介面（官方 2017 年
// 就有人要 API，至今沒有）。它的統計是 R 套件做的，其中貝氏那一塊是 BayesFactor。
// 同一個套件有 WebAssembly 版，裝得起來也跑得動（實測 8.5 秒、BF10 算得出來）。
// 但貝氏因子要的是「重複量到的資料」；這裡的樣本是蒙地卡羅抽出來的，n 是我們自己
// 訂的，拿去算 BF 只會得到一個隨 n 爆炸的假數字。所以：
//   - 模型自己的不確定度 → base R（這一支在做的）
//   - 真的量到的資料 → BayesFactor，等使用者匯入實測值再用（toJaspCsv 先把檔備好）

const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const isNum = x => typeof x === 'number' && Number.isFinite(x);

export const MC_LIMITS = Object.freeze({ nMin: 2000, nMax: 200000, nDefault: 20000 });

// 留一驗證量到的是「中位誤差幾倍」（lambda.js 的 raFold）。對常態來說，|誤差| 的
// 中位數是 0.6745 個標準差，所以 log 尺度的標準差＝ln(倍數)/0.6745。
// 這個換算假設 log(預測/實測) 是常態分布——沒有驗過，是假設。
export const foldToSd = fold => { need(isNum(fold) && fold > 1, '倍數要大於 1'); return Math.log(fold) / 0.6745; };

// λ 換成這一項的 log 標準差。λ=1（有人真的量過）仍不是沒有誤差：量測本身會重現不出來，
// 這裡取 1.2 倍，是假設的，沒有量過。λ 越低表示越靠類推，就用類推實際量到的誤差。
export const MEASURED_FOLD = 1.2;
export function sdFromLambda(lambda, raFold) {
  need(lambda === null || isNum(lambda), 'λ 要是數字或 null');
  if (lambda === null) return foldToSd(raFold ?? 7.7); // 連推都推不出來：用最差那一檔
  const measured = foldToSd(MEASURED_FOLD), across = foldToSd(raFold ?? 2.9);
  const w = Math.min(1, Math.max(0, lambda)); // λ 可能是負的（推得比不推還差），夾到 0
  return measured * w + across * (1 - w);
}

const num = (x, name) => { need(isNum(x), `${name} 要是數字`); return x; };

/**
 * 組出要丟進 R 的程式碼。只用 base R（stats），不需要額外套件。
 * @param {{heatPct:number, radPct:number, sdHeat:number, sdRad:number, n?:number, seed?:number}} o
 * @returns {string} R 程式碼，最後一個敘述回傳一行用逗號接起來的數字
 */
export function mcScript(o) {
  need(o && typeof o === 'object', '要傳參數');
  const heat = num(o.heatPct, 'heatPct'), rad = num(o.radPct, 'radPct');
  const sdH = num(o.sdHeat, 'sdHeat'), sdR = num(o.sdRad, 'sdRad');
  need(heat >= 0 && rad >= 0, '掉的百分點不能是負的');
  need(sdH >= 0 && sdR >= 0, '標準差不能是負的');
  const n = o.n ?? MC_LIMITS.nDefault, seed = o.seed ?? 1;
  need(Number.isInteger(n) && n >= MC_LIMITS.nMin && n <= MC_LIMITS.nMax, `抽樣次數要在 ${MC_LIMITS.nMin} 到 ${MC_LIMITS.nMax} 之間`);
  need(Number.isInteger(seed), '種子要是整數');
  // exp(rnorm(n,0,sd) - sd^2/2)：對數常態的平均值保持 1，所以抽出來的平均仍是點估計，只是散開
  return `local({
  set.seed(${seed}); n <- ${n}
  jit <- function(m, sd) if (m <= 0 || sd <= 0) rep(m, n) else m * exp(rnorm(n, 0, sd) - sd * sd / 2)
  h <- jit(${heat}, ${sdH}); r <- jit(${rad}, ${sdR})
  left <- pmin(100, pmax(0, 100 - h - r))
  q <- unname(quantile(left, c(0.025, 0.5, 0.975)))
  v <- c(var(h), var(r)) # 兩項是各自獨立抽的，所以結果的變異數就是兩者相加，比例＝各自佔多少
  sh <- if (sum(v) > 0) v / sum(v) else c(NA, NA)
  paste(c(q, mean(left), sd(left), sh), collapse = ",")
})`;
}

/**
 * 讀 R 回來的那一行。
 * @returns {{lo:number, mid:number, hi:number, mean:number, sd:number, shareHeat:number|null, shareRad:number|null}}
 */
export function readMc(line) {
  need(typeof line === 'string' && line.trim(), 'R 沒有回東西');
  const v = line.trim().split(',').map(s => s.trim() === 'NA' ? null : Number(s));
  need(v.length === 7, `R 回了 ${v.length} 個數字，預期 7 個`);
  need(v.slice(0, 5).every(isNum), 'R 回的數字讀不出來');
  const [lo, mid, hi, mean, sd, shareHeat, shareRad] = v;
  need(lo <= mid && mid <= hi, 'R 回的區間順序不對');
  return Object.freeze({ lo, mid, hi, mean, sd, shareHeat, shareRad });
}

const csvCell = s => { const t = String(s ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

/**
 * 匯出一份 JASP（或 Excel、R、SPSS）開得起來的 CSV：一列一個條件。
 * 給的是算出來的值與它的不確定度，不是量出來的資料——欄名就這樣寫清楚。
 */
export function toJaspCsv(rows) {
  need(Array.isArray(rows) && rows.length, '沒有資料可以匯出');
  const cols = ['formulation', 'place', 'days', 'tempC', 'doseGy', 'predicted_remaining_pct', 'ci_low_pct', 'ci_high_pct', 'evidence_lambda', 'source'];
  const head = cols.join(',');
  const body = rows.map(r => {
    need(r && typeof r === 'object', '每一列要是物件');
    return cols.map(c => csvCell(r[c])).join(',');
  });
  return [head, ...body].join('\n') + '\n';
}

// 溫度：有限元素法。把筆切成「半徑 × 長度」的小環（軸對稱四邊形元素），每一步解一次熱傳導，表面只靠輻射進出熱。
// 藥水結冰要先放出大量的熱（熔化熱），用「熱含量」處理，所以溫度會在冰點停一陣子。
// ponytail: 假設筆一直在翻滾，每一面平均受熱；要看「固定一面朝太陽」再改成三維網格。
import { P } from './params.js';
import { VIEW } from './orbit.js';
export const SIGMA = 5.670374e-8, K0 = 273.15;

/** 每平方公尺外表平均吸進多少熱（瓦）：太陽直射＋地球反光＋地球紅外線。第二個參數換外表材質與熱環境，不傳就是白色塑膠與 params.js 的值 */
export const absorbedFlux = ({ sunlit, cosZenith }, { alpha = P.alpha.v, eps = P.eps.v, solar = P.solar.v, albedo = P.albedo.v, earthIR = P.earthIR.v } = {}) => alpha * solar * (sunlit / 4 + albedo * VIEW * Math.max(0, cosZenith)) + eps * earthIR * VIEW;

// 水與冰（藥水 99% 以上是水）
const W = { rho: 1000, cw: 4186, ci: 2060, L: 3.337e5, kw: .57, ki: 2.2, width: .5 }, Tl = K0 + P.freeze.v, Ts = Tl - W.width;
const heat = T => T >= Tl ? W.rho * (W.cw * (T - Tl) + W.L) : T <= Ts ? W.rho * W.ci * (T - Ts) : W.rho * W.L * (T - Ts) / W.width; // 每立方公尺的熱含量
const dHeat = T => T >= Tl ? W.rho * W.cw : T <= Ts ? W.rho * W.ci : W.rho * W.L / W.width;
const frozen = T => Math.max(0, Math.min(1, (Tl - T) / W.width));
/** 藥水從開始結冰到全部結成冰的溫度範圍（K） */
export const PHASE = { solid: Ts, liquid: Tl };

/** 通用解題器。strict：這一步沒算到收斂（一步太長、剛好跨過結冰時會發生，熱會憑空少掉）就退回去切成兩半重算；plan.js 用。
 * r、z：網格座標（公尺）；mat(rc, zc) 給每個元素 { kr, kz, rc（密度×比熱）, water?, gap? } */
export function createFE({ r, z, T0, mat, ends = true, strict = false }) {
  const nr = r.length, nz = z.length, n = nr * nz, bw = nr + 1, T = new Float64Array(n).fill(T0), C = new Float64Array(n), Vw = new Float64Array(n), S = new Float64Array(n), els = [];
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nr - 1; i++) {
    const a = r[i], dr = r[i + 1] - a, dz = z[j + 1] - z[j], m = mat(a + dr / 2, z[j] + dz / 2), id = [j * nr + i, j * nr + i + 1, (j + 1) * nr + i, (j + 1) * nr + i + 1];
    const Kr = new Float64Array(16), Kz = new Float64Array(16), g = .5 - Math.sqrt(3) / 6;
    for (const x of [g, 1 - g]) for (const y of [g, 1 - g]) { // 2×2 高斯積分
      const w = 2 * Math.PI * (a + x * dr) * dr * dz / 4, Nn = [(1 - x) * (1 - y), x * (1 - y), (1 - x) * y, x * y], Nr = [-(1 - y) / dr, (1 - y) / dr, -y / dr, y / dr], Nz = [-(1 - x) / dz, -x / dz, (1 - x) / dz, x / dz];
      for (let p = 0; p < 4; p++) { (m.water ? Vw : C)[id[p]] += w * Nn[p] * (m.water ? 1 : m.rc); for (let q = 0; q < 4; q++) { Kr[p * 4 + q] += w * Nr[p] * Nr[q]; Kz[p * 4 + q] += w * Nz[p] * Nz[q]; } }
    }
    els.push({ id, m, Kr, Kz, dr });
    if (i === nr - 2) { const s = Math.PI * r[nr - 1] * dz; S[id[1]] += s; S[id[3]] += s; }
    if (ends) for (const [on, p] of [[j === 0, 0], [j === nz - 2, 2]]) if (on) { S[id[p]] += 2 * Math.PI * dr * (a / 2 + dr / 6); S[id[p + 1]] += 2 * Math.PI * dr * (a / 2 + dr / 3); }
  }
  const M = new Float64Array(n * (bw + 1)), K = new Float64Array(n * (bw + 1)), rhs = new Float64Array(n), To = new Float64Array(n), Ho = new Float64Array(n); // 帶狀矩陣：M[i*(bw+1)+(i-j)]
  const assemble = () => {
    K.fill(0);
    for (const { id, m, Kr, Kz, dr } of els) {
      const Tm = (T[id[0]] + T[id[1]] + T[id[2]] + T[id[3]]) / 4; let { kr, kz } = m;
      if (m.water) kr = kz = W.kw + (W.ki - W.kw) * frozen(Tm);
      if (m.gap) kr = m.gap * 4 * SIGMA * Tm ** 3 * dr; // 真空的縫隙只剩兩面互相輻射
      for (let p = 0; p < 4; p++) for (let q = 0; q < 4; q++) if (id[p] >= id[q]) K[id[p] * (bw + 1) + id[p] - id[q]] += kr * Kr[p * 4 + q] + kz * Kz[p * 4 + q];
    }
  };
  /** 走一步；回傳這一步流進整支筆的熱（焦耳） */
  const step = (dt, { flux, eps, h = 0, Tinf = 0 }) => {
    To.set(T); for (let i = 0; i < n; i++) Ho[i] = heat(To[i]); assemble();
    let left = Infinity; for (let it = 0; it < 25; it++) { // 牛頓法：輻射（四次方）與結冰都不是直線，要反覆修正
      M.set(K); let worst = 0;
      for (let i = 0; i < n; i++) {
        const t3 = eps * SIGMA * T[i] ** 3; let f = C[i] * (To[i] - T[i]) / dt + Vw[i] * (Ho[i] - heat(T[i])) / dt + S[i] * (flux - t3 * T[i] + h * (Tinf - T[i]));
        for (let d = 0, o = i * (bw + 1); d <= bw && d <= i; d++) f -= K[o + d] * T[i - d];
        for (let d = 1; d <= bw && i + d < n; d++) f -= K[(i + d) * (bw + 1) + d] * T[i + d];
        rhs[i] = f; M[i * (bw + 1)] += C[i] / dt + Vw[i] * dHeat(T[i]) / dt + S[i] * (4 * t3 + h);
      }
      solve(M, rhs, n, bw);
      for (let i = 0; i < n; i++) { let d = rhs[i]; if (Vw[i]) d = Math.max(-2, Math.min(2, d)); T[i] += d; worst = Math.max(worst, Math.abs(d)); } // 藥水一次最多修 2 度，才不會跳過結冰
      left = worst; if (worst < 1e-7) break;
    }
    if (strict && left > 1e-4 && dt > .1) { T.set(To); return step(dt / 2, { flux, eps, h, Tinf }) + step(dt / 2, { flux, eps, h, Tinf }); }
    let q = 0; for (let i = 0; i < n; i++) q += S[i] * (flux - eps * SIGMA * T[i] ** 4 + h * (Tinf - T[i])); return q * dt;
  };
  const mean = (w, f = t => t) => { let a = 0, b = 0; for (let i = 0; i < n; i++) if (w[i]) { a += w[i] * f(T[i]); b += w[i]; } return a / b; };
  return { T, r, z, nr, nz, step, shell: () => mean(S), drug: () => mean(Vw), ice: () => mean(Vw, frozen),
    drugMin: () => { let m = Infinity; for (let i = 0; i < n; i++) if (Vw[i]) m = Math.min(m, T[i]); return m; },
    drugMax: () => { let m = -Infinity; for (let i = 0; i < n; i++) if (Vw[i]) m = Math.max(m, T[i]); return m; }, area: S.reduce((a, b) => a + b, 0),
    energy: () => { let e = 0; for (let i = 0; i < n; i++) e += C[i] * T[i] + Vw[i] * heat(T[i]); return e; } };
}
/** 對稱正定帶狀矩陣的 Cholesky 解法，答案直接寫回 b */
function solve(M, b, n, bw) {
  const s = bw + 1;
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - bw);
    for (let j = lo; j <= i; j++) {
      let x = M[i * s + i - j]; for (let k = Math.max(lo, j - bw); k < j; k++) x -= M[i * s + i - k] * M[j * s + j - k];
      M[i * s + i - j] = i === j ? Math.sqrt(x) : x / M[j * s];
    }
    let y = b[i]; for (let k = lo; k < i; k++) y -= M[i * s + i - k] * b[k]; b[i] = y / M[i * s];
  }
  for (let i = n - 1; i >= 0; i--) { let y = b[i]; for (let k = i + 1; k <= Math.min(n - 1, i + bw); k++) y -= M[k * s + k - i] * b[k]; b[i] = y / M[i * s]; }
}

// 筆的內部（單位公尺，z 從筆蓋端量起）：藥水 → 玻璃藥筒 → 縫隙 → 塑膠外殼；藥筒後面是塑膠機構
// 藥筒內徑 9.7、外徑 11.6 毫米：SCHOTT 3 mL 藥筒規格。玻璃：Corning SG3.3。塑膠：PC、PP、PBT 規格表的中間值。
export const PEN = { L: P.penL.v, R: P.penR.v, drugR: .00485, glassR: .0058, gapR: .0066, drug: [.020, .0606], glass: [.018, .080] };
const area = (a, b = 0) => Math.PI * (a * a - b * b), CART = PEN.glass[1] - PEN.glass[0], DRUG = PEN.drug[1] - PEN.drug[0], SHELL = 1100;
const V = { drug: area(PEN.drugR) * DRUG, glass: area(PEN.glassR, PEN.drugR) * CART, shell: area(PEN.R, PEN.gapR) * PEN.L, inside: area(PEN.gapR) * (PEN.L - CART) + area(PEN.drugR) * (CART - DRUG) };
const INNER = (P.penM.v - V.drug * W.rho - V.glass * 2230 - V.shell * SHELL) / V.inside; // 裡面機構的平均密度：讓整支筆的重量等於量到的重量
export const MASS = { drug: V.drug * W.rho, glass: V.glass * 2230, shell: V.shell * SHELL, inside: V.inside * INNER, INNER };
const GLASS = { kr: 1.2, kz: 1.2, rc: 2230 * 830 }, PLASTIC = { kr: .2, kz: .2, rc: SHELL * 1500 }, GAP = { gap: 1 / (1 / .9 + 1 / .87 - 1), kr: 0, kz: 1e-4, rc: 1 }, INSIDE = { kr: .1, kz: .1, rc: INNER * 1500 };
export function createPenThermal({ nDrug = 6, dz = .001, strict = false } = {}) { // 切到 0.5 毫米再算，降到冰點的時間只差 0.2 分鐘
  const nz = Math.round(PEN.L / dz), r = [...Array.from({ length: nDrug }, (_, i) => PEN.drugR * i / nDrug), PEN.drugR, PEN.glassR, PEN.gapR, (PEN.gapR + PEN.R) / 2, PEN.R];
  // 網格線要剛好落在藥水與玻璃的邊界上，藥水才會是 3 毫升
  const marks = [0, PEN.glass[0], PEN.drug[0], PEN.drug[1], PEN.glass[1], PEN.L], z = [0];
  for (let i = 1; i < marks.length; i++) { const a = marks[i - 1], n = Math.max(1, Math.round((marks[i] - a) / PEN.L * nz)); for (let k = 1; k <= n; k++) z.push(a + (marks[i] - a) * k / n); }
  return createFE({ r, z, strict, T0: K0 + P.cabinT.v, mat: (x, y) => x > PEN.gapR ? PLASTIC : y < PEN.glass[0] || y > PEN.glass[1] ? INSIDE : x > PEN.glassR ? GAP : x > PEN.drugR ? GLASS : y > PEN.drug[0] && y < PEN.drug[1] ? { water: true } : INSIDE });
}

// 2R 玻璃小瓶（公尺）：外徑 16、高 35、壁厚 1.0 毫米，ISO 8362-1，SCHOTT 規格表核對過。裝 2 毫升。
// 簡化：瓶底跟瓶壁一樣 1 毫米厚；瓶口沒有縮小，上面用 1 毫米玻璃封住（玻璃共 4.4 公克，跟規格表的 4.4 公克一樣）；膠塞和鋁蓋沒有算，所以實際會再慢一點變溫。
// 藥水全部待在瓶底那一端；失重時液體其實會貼著瓶壁跑，沒有算。上面的氣體不流動，導熱＝空氣 0.026 加上兩端互相輻射換算的 0.07。
export const VIAL = { R: P.vialR.v, wall: P.vialWall.v, H: P.vialH.v, fill: P.vialFill.v / area(P.vialR.v - P.vialWall.v) };
const GAS = { kr: .1, kz: .1, rc: 1.2 * 1005 };
/**
 * 小瓶外面可以包一層 insulationMm 毫米的隔熱（insulation：{ k, rho, cp }，數字在 data/finishes.json），最外面是很薄的外表材質（只決定 step 的 flux 與 eps）。
 * 假設：每一瓶各自受熱（樣品座的熱容量、瓶子之間互相遮蔽都沒算）；一直翻滾，每一面平均受熱；隔熱跟玻璃貼緊。
 */
export function createVialThermal({ insulationMm = 0, insulation, nR = 4, dz = .002, strict = false } = {}) {
  const t = insulationMm / 1000, { R, wall, H, fill } = VIAL, inner = R - wall;
  if (!(insulationMm >= 0 && insulationMm <= 50)) throw new Error(`thermal：insulationMm 要在 0 到 50 之間，收到 ${insulationMm}`);
  if (t > 0 && !(insulation?.k > 0 && insulation.rho > 0 && insulation.cp > 0)) throw new Error('thermal：有隔熱層就要傳 insulation：{ k, rho, cp }');
  const layer = t / 3; // 隔熱層固定切三格：只切一格的話（薄的隔熱配粗網格），每一圈的溫差會多算 0.7 度
  const cut = (marks, size, outer) => marks.slice(1).reduce((list, b, i) => { const a = marks[i], n = Math.max(1, Math.round((b - a) / (a < 0 || a >= outer ? layer : size))); for (let k = 1; k <= n; k++) list.push(a + (b - a) * k / n); return list; }, [marks[0]]);
  const r = [...cut([0, inner], inner / nR), ...cut(t > 0 ? [inner, R, R + t] : [inner, R], dz, R).slice(1)];
  const z = cut([...(t > 0 ? [-t] : []), 0, wall, wall + fill, H - wall, H, ...(t > 0 ? [H + t] : [])], dz, H);
  const wrap = t > 0 && { kr: insulation.k, kz: insulation.k, rc: insulation.rho * insulation.cp };
  return createFE({ r, z, strict, T0: K0 + P.cabinT.v, mat: (x, y) => x > R || y < 0 || y > H ? wrap : x > inner || y < wall || y > H - wall ? GLASS : y < wall + fill ? { water: true } : GAS });
}

// 多維度的向量圖：「存放時間 × 累積輻射劑量 × 等效溫度」的立體空間，可以轉動。
// 一份設計是一條隨時間走的路徑，終點有一條垂到地板的線；灰色的面是引擎算的「胰島素剩下限那麼多」的界線，淡藍的面是冰點。
// 用 SVG 畫、自己做正投影（預設的角度跟 成分往上推估/圖5 一樣），不另開一個繪圖環境。
import { monthsToLimit, radLossPct } from './assay.js';

const MAXM = 36, LG = [-3, 3], ZR = [-10, 40], BOX = [1, .72, .66], R = Math.PI / 180, VIEW = [30 * R, 22 * R]; // 軸的範圍固定：改設計時只有點在動，軸不動
const INK = '#191919', DIM = '#666666', GRID = '#e4e6e8', EDGE = '#b4b8bd', ICE = '#5b9bd5', STEM = '#9a9da1', LIGHT = [-.37, -.58, .73];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp01 = v => Math.min(1, Math.max(0, v)), neg = v => String(v).replace('-', '−');
// 標籤可以放在點的哪裡：[往哪個方向 dx, dy, 字框有多少比例在那一點的左邊, 上面, 多扣幾分]。右、左各三種高低，上、下各三種左右，加四個斜角；RING 是離點多遠
const DIRS = [[1, 0, 0, .5, 0], [1, 0, 0, .78, 1.5], [1, 0, 0, .22, 1.5], [-1, 0, 1, .5, 0], [-1, 0, 1, .78, 1.5], [-1, 0, 1, .22, 1.5], [.7, -.7, 0, 1, 0], [-.7, -.7, 1, 1, 0], [.7, .7, 0, 0, 0], [-.7, .7, 1, 0, 0], [0, -1, .5, 1, 0], [0, -1, .15, 1, 1.5], [0, -1, .85, 1, 1.5], [0, 1, .5, 0, 0], [0, 1, .15, 0, 1.5], [0, 1, .85, 0, 1.5]], RING = [8, 14, 22, 32, 44, 58, 72, 88, 110, 135];

/** host：放圖的元素。回傳 { set(data), cursor(月), reset() }；data 的格式見 main.js 的 renderVector() */
export function createVector(host, { product, freezeC }) {
  host.innerHTML = '<svg tabindex="0" role="img"></svg><svg aria-hidden="true" style="position:absolute;width:0;height:0;border:0;visibility:hidden;overflow:hidden"><text></text></svg><div class="tip" hidden></div>';
  const probe = host.children[1].firstChild, seen = new Map(); // 量字寬：真的排一次再量（用估的會偏寬，字會離它標的點太遠），量過的記下來
  const wide = (str, cls) => { const k = `${cls}|${str}`; let w = seen.get(k); if (w === undefined) { probe.setAttribute('class', cls); probe.textContent = str; w = probe.getComputedTextLength(); seen.set(k, w); } return w; };
  const svg = host.firstChild, tip = host.lastChild; let th = VIEW[0], ph = VIEW[1], data = null, hits = [], W = 0, H = 0, nowM = null, place = null;
  // 界線面的格點：每個（溫度、劑量）上，放到剩下限要幾個月。劑量那一軸在「輻射單獨把允許量用完」的劑量前面加密
  const mAt = (c, gy) => monthsToLimit(product, c, gy), dStar = (100 - product.limitPct) / radLossPct(product, 1), LS = [], TS = [];
  for (let l = LG[0]; l <= 1 + 1e-9; l += .5) LS.push(l);
  for (const f of [.25, .45, .62, .76, .87, .94, .985, 1]) { const l = Math.log10(dStar * f); if (l > LS.at(-1) + .02 && l <= LG[1]) LS.push(l); }
  for (let c = Math.max(0, product.model.minTempC.value); c <= ZR[1] + 1e-9; c += 2.5) TS.push(c);
  if (mAt(TS[0], 0) > MAXM && mAt(ZR[1], 0) < MAXM) { let a = TS[0], b = ZR[1]; for (let i = 0; i < 40; i++) { const mid = (a + b) / 2; if (mAt(mid, 0) > MAXM) a = mid; else b = mid; } TS.push(b); TS.sort((x, y) => x - y); } // 剛好 36 個月的那個溫度
  const wall = TS.map(c => LS.map(l => mAt(c, 10 ** l)));

  function draw() {
    if (!data || W < 10) return;
    const c = Math.cos(th), s = Math.sin(th), cp = Math.cos(ph), sp = Math.sin(ph), L = data.labels, mg = { l: 34, r: 74, t: 16, b: 46 };
    const ext = (t, p) => [BOX[0] * Math.abs(Math.cos(t)) + BOX[1] * Math.abs(Math.sin(t)), BOX[2] * Math.cos(p) + (BOX[0] * Math.abs(Math.sin(t)) + BOX[1] * Math.abs(Math.cos(t))) * Math.sin(p)];
    let S, cx, cy; const frame = () => { const fit = e => Math.min((W - mg.l - mg.r) / e[0], (H - mg.t - mg.b) / e[1]); S = Math.max(40, Math.min(fit(ext(th, ph)), fit(ext(...VIEW)))); cx = mg.l + (W - mg.l - mg.r) / 2; cy = mg.t + (H - mg.t - mg.b) / 2; }; frame();
    // 正投影：畫面往右＝(cos θ, sin θ)，朝觀看者＝(sin θ, −cos θ)，仰角 φ。第三個數是離觀看者多近（越大越近）
    const P = (x, y, z) => { const a = (x - .5) * BOX[0], b = (y - .5) * BOX[1], h = (z - .5) * BOX[2], near = a * s - b * c; return [cx + S * (a * c + b * s), cy - S * (h * cp - near * sp), near * cp + h * sp]; };
    const ux = v => clamp01(v / MAXM), ul = l => (l - LG[0]) / (LG[1] - LG[0]), uy = gy => clamp01(ul(Math.log10(Math.max(gy, 1e-12)))), uz = v => clamp01((v - ZR[0]) / (ZR[1] - ZR[0]));
    const pt = p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`, seg = (a, b, st) => `<path d="M${pt(a)}L${pt(b)}" ${st}/>`, thin = `stroke="${GRID}" fill="none"`, edge = `stroke="${EDGE}" fill="none"`;
    // 一行字：[x, y, 轉幾度, 字, 樣式, 對齊, 另外的 style]
    const write = ([x, y, a, str, cls, anchor, style]) => `<text ${a ? `transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${a.toFixed(1)})"` : `x="${x.toFixed(1)}" y="${y.toFixed(1)}"`} class="${cls}" text-anchor="${anchor}" dominant-baseline="central"${style ? ` style="${style}"` : ''}>${esc(str)}</text>`;
    // 這行字佔的地方，切成 n 段各一個框（斜的字只記一個大外框的話，會把旁邊能放字的地方都擋掉）
    const room = ([x, y, a, str, cls, anchor], n) => { const w = wide(str, cls), ca = Math.cos(a * R), sa = Math.sin(a * R), k = anchor === 'start' ? .5 : anchor === 'end' ? -.5 : 0, hw = w / n / 2, hx = Math.abs(ca) * hw + Math.abs(sa) * 6.5, hy = Math.abs(sa) * hw + Math.abs(ca) * 6.5; return Array.from({ length: n }, (_, i) => { const u = (k + (i + .5) / n - .5) * w; return [x + u * ca - hx, y + u * sa - hy, 2 * hx, 2 * hy]; }); };
    const back = [], prim = [], front = [], tags = [], dots = [], taken = [], trail = [], zi = uz(freezeC); hits = []; // dots：圖上的點；taken：刻度、軸名這些已經寫了字的地方。標籤要閃開它們
    const put = (z, p, str, bias = 0) => prim.push({ k: z < zi ? 0 : 2, d: p + bias, s: str }); // 冰點那一面是水平的：比它低的先畫，再畫它，再畫比它高的
    const xf = s > 0 ? 0 : 1, yf = c > 0 ? 1 : 0, xn = 1 - xf, yn = 1 - yf; // 後面的兩面牆（f）與前面的兩條邊（n）

    // 刻度與軸名寫在哪裡。先排一次，有字超出圖框就把那一邊的邊界讓出來再排（轉到某些角度時，劑量軸會跑到左邊，那一邊原本留得比較窄）
    const mt = [0, 6, 12, 18, 24, 30, 36], lt = [-3, -2, -1, 0, 1, 2, 3], zt = [-10, 0, 10, 20, 30, 40];
    const unit = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], n = Math.hypot(dx, dy) || 1; return [dx / n, dy / n]; }, anch = o => (o[0] > .35 ? 'start' : o[0] < -.35 ? 'end' : 'middle');
    const oT = unit(P(.5, yf, 0), P(.5, yn, 0)), oD = unit(P(xf, .5, 0), P(xn, .5, 0)), skip = (a, b, w) => { const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]); for (let n = 1; n < 3; n++) if (dx * n >= w + 4 || dy * n >= 11.5) return n; return 3; }; // 相鄰兩個刻度的字會不會碰在一起（w：最寬的那個字）；會就每隔一個或兩個才寫
    const rot = (a, b) => { let d = Math.atan2(b[1] - a[1], b[0] - a[0]) / R; if (d > 90) d -= 180; if (d < -90) d += 180; return d; };
    const zc = P(xn, yf, 0)[0] > P(xf, yn, 0)[0] ? [xn, yf] : [xf, yn]; // 溫度的刻度寫在最右邊那條直邊
    const corners = ([x, y, a, str, cls, anchor]) => { const w = wide(str, cls), ca = Math.cos(a * R), sa = Math.sin(a * R), k = anchor === 'start' ? .5 : anchor === 'end' ? -.5 : 0, mx = x + k * w * ca, my = y + k * w * sa; return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [mx + i * (w / 2 + 2) * ca - j * 7 * sa, my + i * (w / 2 + 2) * sa + j * 7 * ca]); }; // 這行字的四個角（左右各多留 2）
    const cross = (A, B) => { for (const Q of [A, B]) for (let i = 0; i < 4; i++) { const nx = Q[(i + 1) % 4][1] - Q[i][1], ny = Q[i][0] - Q[(i + 1) % 4][0], pa = A.map(q => q[0] * nx + q[1] * ny), pb = B.map(q => q[0] * nx + q[1] * ny); if (Math.max(...pa) < Math.min(...pb) || Math.max(...pb) < Math.min(...pa)) return false; } return true; }; // 兩行字有沒有疊到（各自可以是斜的）
    const axisText = () => { const out = [], quads = [], along = rot(P(0, yn, 0), P(1, yn, 0));
      const add = (t, must) => { const q = corners(t); if (!must && quads.some(o => cross(o, q))) return; out.push(t); quads.push(q); }; // 刻度的字撞到已經寫好的就不寫（轉到某些角度，兩條軸的刻度會擠在同一個角）
      const push = (t, o) => { for (let i = 0; i < 12 && quads.some(q => cross(q, corners(t))); i++) { t[0] += o[0] * 6; t[1] += o[1] * 6; } add(t, true); }; // 軸名撞到別的字：沿著往外的方向再退開
      for (const v of zt) if (v > ZR[0]) { const p = P(...zc, uz(v)); add([p[0] + 8, p[1], 0, neg(v), 'tk', 'start'], true); } // 最下面那一格跟劑量軸的刻度擠在同一個角，不寫
      mt.forEach((v, i) => { const p = P(ux(v), yn, 0); if (i % skip(P(0, yn, 0), P(1 / 6, yn, 0), wide('36', 'tk')) === 0) add([p[0] + oT[0] * 12, p[1] + oT[1] * 12, 0, String(v), 'tk', anch(oT)]); });
      lt.forEach((l, i) => { const p = P(xn, ul(l), 0); if (i % skip(P(xn, 0, 0), P(xn, 1 / 6, 0), wide('1,000', 'tk')) === 0) add([p[0] + oD[0] * 9, p[1] + oD[1] * 9, 0, l < 0 ? `0.${'0'.repeat(-l - 1)}1` : (10 ** l).toLocaleString('en-US'), 'tk', anch(oD)]); });
      const p = P(.5, yn, 0), q = P(xn, .5, 0), r = P(...zc, .5), zy = Math.min(r[1], P(...zc, 0)[1] - wide(L.temp, 'ax') / 2 - 8); // 直的軸名比軸還長時（英文）往上讓，下端不超過軸的底，才不會壓到角落的劑量刻度
      add([r[0] + 44, zy, -90, L.temp, 'ax', 'middle'], true); push([p[0] + oT[0] * 36, p[1] + oT[1] * 36, along, L.time, 'ax', 'middle'], oT); push([q[0] + oD[0] * 54, q[1] + oD[1] * 54, rot(P(xn, 0, 0), P(xn, 1, 0)), L.dose, 'ax', 'middle'], oD);
      return out; };
    let texts = axisText();
    for (let i = 0; i < 5; i++) { const o = [0, 0, 0, 0]; for (const t of texts) { const [b] = room(t, 1); o[0] = Math.max(o[0], 3 - b[0]); o[1] = Math.max(o[1], b[0] + b[2] - W + 3); o[2] = Math.max(o[2], 3 - b[1]); o[3] = Math.max(o[3], b[1] + b[3] - H + 3); } if (Math.max(...o) < .5) break; mg.l += o[0]; mg.r += o[1]; mg.t += o[2]; mg.b += o[3]; frame(); texts = axisText(); }
    for (const t of texts) { front.push(write(t)); taken.push(...room(t, t[2] ? Math.max(1, Math.ceil(wide(t[3], t[4]) / 12)) : 1)); }

    // 格線、邊框、刻度的小短線
    for (const v of mt) back.push(seg(P(ux(v), 0, 0), P(ux(v), 1, 0), thin), seg(P(ux(v), yf, 0), P(ux(v), yf, 1), thin));
    for (const l of lt) back.push(seg(P(0, ul(l), 0), P(1, ul(l), 0), thin), seg(P(xf, ul(l), 0), P(xf, ul(l), 1), thin));
    for (const v of zt) back.push(seg(P(0, yf, uz(v)), P(1, yf, uz(v)), thin), seg(P(xf, 0, uz(v)), P(xf, 1, uz(v)), thin));
    for (const [a, b] of [[[0, 0, 0], [1, 0, 0]], [[0, 1, 0], [1, 1, 0]], [[0, 0, 0], [0, 1, 0]], [[1, 0, 0], [1, 1, 0]], [[xf, yf, 0], [xf, yf, 1]], [[xn, yf, 0], [xn, yf, 1]], [[xf, yn, 0], [xf, yn, 1]], [[0, yf, 1], [1, yf, 1]], [[xf, 0, 1], [xf, 1, 1]]]) back.push(seg(P(...a), P(...b), edge));
    for (const v of mt) { const p = P(ux(v), yn, 0); front.push(seg(p, [p[0] + oT[0] * 4, p[1] + oT[1] * 4], edge)); }
    for (const l of lt) { const p = P(xn, ul(l), 0); front.push(seg(p, [p[0] + oD[0] * 4, p[1] + oD[1] * 4], edge)); }
    for (const v of zt) { const p = P(...zc, uz(v)); front.push(seg(p, [p[0] + 4, p[1]], edge)); }

    // 冰點那一面
    prim.push({ k: 1, d: 0, s: `<polygon points="${[P(0, 0, zi), P(1, 0, zi), P(1, 1, zi), P(0, 1, zi)].map(pt).join(' ')}" fill="${ICE}" fill-opacity=".14" stroke="${ICE}" stroke-opacity=".7" stroke-dasharray="3 3"/>` });

    // 界線面：一格一格畫，照受光的角度給深淺
    // 格子的角：[放幾個月, 劑量, 溫度]。超過 36 個月的那一頭沿著 36 個月切齊（月數隨溫度與劑量大致是指數變化，所以取對數內插）；整格不要或整個角壓平，邊緣都會變成鋸齒
    const V = (i, j) => [Math.min(wall[i][j], 1e6), ul(LS[j]), uz(TS[i])], cut = (a, b) => { const k = a[0] > 0 ? Math.log(MAXM / a[0]) / Math.log(b[0] / a[0]) : (MAXM - a[0]) / (b[0] - a[0]); return [MAXM, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]; };
    for (let i = 0; i < TS.length - 1; i++) for (let j = 0; j < LS.length - 1; j++) {
      if ([wall[i][j], wall[i + 1][j], wall[i + 1][j + 1], wall[i][j + 1]].every(m => m >= MAXM)) continue;
      const all = [V(i, j), V(i + 1, j), V(i + 1, j + 1), V(i, j + 1)], v = all.flatMap((a, k) => { const b = all[(k + 1) % 4], in0 = a[0] <= MAXM, in1 = b[0] <= MAXM; return [...(in0 ? [a] : []), ...(in0 !== in1 ? [in0 ? cut(a, b) : cut(b, a)] : [])]; }).map(p => [ux(p[0]), p[1], p[2]]);
      if (v.length < 3) continue;
      const q = v.map(p => P(...p)), n = [0, 0, 0]; v.forEach((a, k) => { const b = v[(k + 1) % v.length]; for (let d = 0; d < 3; d++) { const e = (d + 1) % 3, f = (d + 2) % 3; n[d] += (a[e] - b[e]) * BOX[e] * (a[f] + b[f]) * BOX[f]; } }); // 法線（多邊形各邊加總）
      const len = Math.hypot(...n) || 1, g = Math.round(168 + 70 * Math.abs(n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]) / len);
      prim.push({ k: 2, d: q.reduce((m, p) => m + p[2], 0) / q.length, s: `<polygon points="${q.map(pt).join(' ')}" fill="rgb(${g},${g},${g})" fill-opacity=".5" stroke="${INK}" stroke-opacity=".17" stroke-width=".5"/>` });
      if (wall[i][j] < MAXM && wall[i][j] > 0) hits.push({ x: q[0][0], y: q[0][1], // 這個角在範圍裡的時候，切過的多邊形第一個點就是它
        far: 9, html: L.wallTip(TS[i], 10 ** LS[j], wall[i][j]) });
    }
    // 每一份設計：地板上的影子、路徑、往後延伸的虛線、終點與垂到地板的線
    // 標籤（tags）：{ at：標的是哪個點, r：那個點多大, rank：先排誰, alts：要寫的字（放不下就換下一種寫法）, pref：喜歡放在點的哪一邊, far：最遠離點多遠, opt：放不下就不寫, color：字前面的小圓點 }
    const mark = (p, str) => `<path d="M${(p[0] - 4.5).toFixed(1)},${(p[1] - 4.5).toFixed(1)}l9,9m0,-9l-9,9" stroke="#fff" stroke-width="4.5" stroke-linecap="round"/><path d="M${(p[0] - 4.5).toFixed(1)},${(p[1] - 4.5).toFixed(1)}l9,9m0,-9l-9,9" stroke="${INK}" stroke-width="2" stroke-linecap="round"/>${str ?? ''}`;
    const off = (p, v) => (v < ZR[0] ? `<path d="M${(p[0] - 4).toFixed(1)},${(p[1] + 9).toFixed(1)}h8l-4,6z" fill="${INK}"/>` : v > ZR[1] ? `<path d="M${(p[0] - 4).toFixed(1)},${(p[1] - 9).toFixed(1)}h8l-4,-6z" fill="${INK}"/>` : ''); // 超出溫度軸的範圍：畫一個小三角
    const stem = (x, y, z) => { const a = P(x, y, 0), b = P(x, y, Math.min(z, zi)), e = P(x, y, z), st = `stroke="${STEM}" fill="none"`; put(0, a[2], `<circle cx="${a[0].toFixed(1)}" cy="${a[1].toFixed(1)}" r="2.2" fill="${STEM}"/>`); put(0, (a[2] + b[2]) / 2, seg(a, b, st)); if (z > zi) put(1, (b[2] + e[2]) / 2, seg(b, e, st)); };
    data.designs.forEach((g, gi) => {
      const pos = g.pts.map(p => [ux(p.m), uy(p.gy), uz(p.c)]), scr = pos.map(p => P(...p)), last = g.pts.at(-1), // trail：路徑經過的地方，字盡量不要壓在上面
        E = scr.at(-1), F = pos.at(-1);
      scr.forEach((b, i) => { const a = scr[i - 1]; if (!a) return; const k = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6); for (let j = 0; j < k; j++) trail.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k]); });
      back.push(`<path d="M${pos.map(p => pt(P(p[0], p[1], 0))).join('L')}" stroke="${g.color}" stroke-opacity=".4" stroke-width="1.5" fill="none"/>`);
      for (let i = 1; i < scr.length; i++) put((pos[i][2] + pos[i - 1][2]) / 2, (scr[i][2] + scr[i - 1][2]) / 2, `<path d="M${pt(scr[i - 1])}L${pt(scr[i])}" stroke="${g.color}" stroke-width="2.6" stroke-linecap="round" fill="none"/>`, .01);
      if (g.ext) { const xs = g.ext.pts.map(p => [ux(p.m), uy(p.gy), uz(p.c)]), q = xs.map(p => P(...p));
        back.push(`<path d="M${pt(P(F[0], F[1], 0))}L${xs.map(p => pt(P(p[0], p[1], 0))).join('L')}" stroke="${g.color}" stroke-opacity=".3" stroke-dasharray="2 3" fill="none"/>`);
        put(F[2], (E[2] + q.at(-1)[2]) / 2, `<path d="M${pt(E)}L${q.map(pt).join('L')}" stroke="${g.color}" stroke-width="1.8" stroke-dasharray="5 4" fill="none"/>`, .01);
        if (g.ext.hit) { const h = g.ext.hit, hp = [ux(h.m), uy(h.gy), uz(h.c)], p = P(...hp); stem(...hp); front.push(`<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="5" fill="#fff" stroke="${g.color}" stroke-width="2"/>`); tags.push({ at: p, r: 6, rank: 2, alts: [[[h.label, 'nt']], ...(h.short ? [[[h.short, 'nt']]] : [])] }); hits.push({ x: p[0], y: p[1], html: h.tip }); dots.push(p); } }
      stem(...F);
      { const a = P(F[0], F[1], uz(g.minC)), b = P(F[0], F[1], uz(g.maxC)); if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 3) put(F[2], E[2], seg(a, b, `stroke="${g.color}" stroke-width="6" stroke-opacity=".3" stroke-linecap="round" fill="none"`), -.01); }
      front.push(`<circle cx="${scr[0][0].toFixed(1)}" cy="${scr[0][1].toFixed(1)}" r="3.5" fill="#fff" stroke="${g.color}" stroke-width="2"/>`); if (scr.length > 1) scr[0].minor = true; dots.push(scr[0], E);
      for (const m of g.marks) { const p = P(ux(m.m), uy(m.gy), uz(m.c)); front.push(mark(p)); tags.push({ at: p, r: 6, rank: 3, far: 44, alts: [[[m.label, 'nt']]] }); hits.push({ x: p[0], y: p[1], html: m.tip }); dots.push(p); }
      front.push(`<circle cx="${E[0].toFixed(1)}" cy="${E[1].toFixed(1)}" r="5.5" fill="${g.color}" stroke="#fff" stroke-width="2"/>`, off(E, last.c));
      tags.push({ at: E, r: 7, rank: gi, far: 135, color: g.color, alts: [[[g.name, 'lb'], ...(g.sub ? [[g.sub, 'nt']] : [])], ...(g.sub ? [[[g.name, 'lb']]] : [])] }); // 兩行放不下就只留名字（數字在表格與那一點的提示裡都有）
      g.pts.forEach((p, i) => { if (i % 4 === 0 || i === g.pts.length - 1) hits.push({ x: scr[i][0], y: scr[i][1], html: p.tip }); });
      if (gi === 0) place = m => { const k = g.pts.findIndex(p => p.m >= m); if (k < 0) return E; if (k === 0) return scr[0]; const a = g.pts[k - 1], w = (m - a.m) / ((g.pts[k].m - a.m) || 1); return [scr[k - 1][0] + (scr[k][0] - scr[k - 1][0]) * w, scr[k - 1][1] + (scr[k][1] - scr[k - 1][1]) * w]; };
    });
    for (const o of data.others ?? []) { const hp = [ux(o.m), uy(o.gy), uz(o.c)], p = P(...hp); stem(...hp);
      front.push(`<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="4.2" fill="#fff" stroke="${DIM}" stroke-width="1.6"/>`, o.out ? `<path d="M${(p[0] - 2.2).toFixed(1)},${(p[1] - 2.2).toFixed(1)}l4.4,4.4m0,-4.4l-4.4,4.4" stroke="${DIM}" stroke-width="1.4"/>` : '', off(p, o.c));
      if (W >= 430) tags.push({ at: p, r: 5, rank: 4, far: 14, opt: true, pref: [1, 0], alts: [[[o.name, 'ot']]] }); hits.push({ x: p[0], y: p[1], html: o.tip }); p.minor = true; dots.push(p); } // 窄螢幕放不下這些名字：點一下那個圈會顯示，第 5 節的表也有
    // 設計調整：從基準的終點指到現在的終點
    if (data.designs.length === 2) { const [a0, b0] = data.designs.map(g => { const e = g.pts.at(-1); return P(ux(e.m), uy(e.gy), uz(e.c)); }), dx = a0[0] - b0[0], dy = a0[1] - b0[1], len = Math.hypot(dx, dy);
      if (len > 30) { const u = [dx / len, dy / len], a = [b0[0] + u[0] * 9, b0[1] + u[1] * 9], z = [a0[0] - u[0] * 10, a0[1] - u[1] * 10], head = `${pt(z)} ${pt([z[0] - u[0] * 10 - u[1] * 4.5, z[1] - u[1] * 10 + u[0] * 4.5])} ${pt([z[0] - u[0] * 10 + u[1] * 4.5, z[1] - u[1] * 10 - u[0] * 4.5])}`;
        front.push(`<path d="M${pt(a)}L${pt(z)}" stroke="#fff" stroke-width="5" fill="none"/><path d="M${pt(a)}L${pt(z)}" stroke="${INK}" stroke-width="2" fill="none"/><polygon points="${head}" fill="${INK}" stroke="#fff" stroke-width="1"/>`);
        for (let d = 0; d <= len - 19; d += 9) taken.push([a[0] + u[0] * d - 4, a[1] + u[1] * d - 4, 8, 8]); // 箭頭本身也要閃開：字壓在兩個終點中間，會看不出是在標誰
        if (W >= 430) tags.push({ at: [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2], r: 5, rank: 5, far: 14, opt: true, plain: true, pref: [1, 0], alts: [[[L.move, 'nt']]] }); } } // 窄螢幕不寫「設計調整」：箭頭自己看得懂
    // 兩份設計的名字各往外放（現在的設計在基準下面，它的名字就放下面、基準的放上面），再稍微偏右：路徑是從左邊走過來的
    { const [d0, d1] = [0, 1].map(k => tags.find(t => t.rank === k)); if (d1) { const v = [d0.at[0] - d1.at[0], d0.at[1] - d1.at[1]], n = Math.hypot(...v); [d0.pref, d1.pref] = n > 8 ? [[v[0] / n + .6, v[1] / n], [.6 - v[0] / n, -v[1] / n]] : [[.7, -.7], [.7, .7]]; } }

    // 放標籤。先放重要的（現在的設計、基準、碰到下限的那一點、出問題的地方，最後才是其他放法的名字）。
    // 每個標籤在自己的點周圍一圈一圈試十六種擺法，挑「離自己的點最近、又在喜歡的那一邊」的空位；
    // 空位如果離別的點跟離自己的點差不多近，會讓人看錯是在標誰：能避就避，可以不寫的就不寫；別的點反而比較近的位置一律不用。
    // 離自己的點遠了、或旁邊有別的點，就畫一條細線接回自己的點。
    const boxes = [...dots.map(p => [p[0] - 5, p[1] - 5, 10, 10]), ...taken], placed = [], skipped = [];
    const gap = (b, p) => Math.hypot(Math.max(b[0] - p[0], 0, p[0] - b[0] - b[2]), Math.max(b[1] - p[1], 0, p[1] - b[1] - b[3])); // 點到框有多遠
    // 冰點那行字：寫在那一面的前緣，跟著面一起斜。排在重要的標籤之後、其他放法的名字之前：先試字尾靠著前緣在畫面上比較右邊的那一端，
    // 壓到圖上的點、軸上的字或已經放好的標籤就換另一端，再不行就不寫（圖例有寫冰點幾度）
    let iced = false; const ice = () => { if (iced) return; iced = true;
      const along = rot(P(0, yn, 0), P(1, yn, 0)), dir = [Math.cos(along * R), Math.sin(along * R)], on = q => q[0] * dir[0] + q[1] * dir[1], ends = [.97, .03].map(x => P(x, yn + (yf - yn) * .1, zi)).sort((u, v) => on(v) - on(u));
      const busy = [...texts.map(corners), ...dots.map(d => [[-7, -7], [7, -7], [7, 7], [-7, 7]].map(([i, j]) => [d[0] + i, d[1] + j])), ...placed.map(({ box: [x, y, w, h] }) => [[x - 2, y - 1], [x + w + 2, y - 1], [x + w + 2, y + h + 1], [x - 2, y + h + 1]])];
      if (on(ends[0]) - on(ends[1]) > wide(L.ice, 'ot') + 8) for (const [e, anchor] of [[ends[0], 'end'], [ends[1], 'start']]) {
        const t = [e[0], e[1], along, L.ice, 'ot', anchor, 'fill:#2f6aa5'], q = corners(t); if (busy.some(o => cross(o, q))) continue;
        front.push(write(t)); boxes.push(...room(t, Math.max(1, Math.ceil(wide(L.ice, 'ot') / 12)))); break; } };
    for (const t of tags.sort((a, b) => a.rank - b.rank)) { if (t.rank >= 4) ice();
      const pref = t.pref ?? [.7, -.7], pn = Math.hypot(...pref) || 1, sw = t.color ? 11 : 0; let best = null;
      for (const lines of t.alts) {
        const w = Math.max(...lines.map(([str, cls]) => wide(str, cls))) + sw, h = 13.5 * lines.length;
        for (const g of RING) { if (g > (t.far ?? 58)) break;
          for (const [dx, dy, ax, ay, bias] of DIRS) {
            let x0 = t.at[0] + dx * (g + t.r) - ax * w, y0 = t.at[1] + dy * (g + t.r) - ay * h; if (!dx) x0 = Math.max(3, Math.min(x0, W - 3 - w)); if (!dy) y0 = Math.max(3, Math.min(y0, H - 3 - h)); const b = [x0, y0, w, h]; // 正上、正下的位置可以左右滑進圖框，正左、正右的可以上下滑（點貼著圖邊的時候才有地方寫）
            if (x0 < 3 || x0 + w > W - 3 || y0 < 3 || y0 + h > H - 3 || boxes.some(o => x0 < o[0] + o[2] + 3 && o[0] < x0 + w + 3 && y0 < o[1] + o[3] + 1 && o[1] < y0 + h + 1)) continue;
            const own = gap(b, t.at); let hard = 0, soft = 0, wrong = false; // hard：別的點離這個位置跟自己的點差不多近；wrong：別的點反而比較近；soft：比較近的是灰色的圈或起點
            for (const k of dots) { if (k === t.at || Math.hypot(k[0] - t.at[0], k[1] - t.at[1]) <= 3) continue; const d = gap(b, k);
              if (k.minor && t.color) soft = Math.max(soft, own - d); // 字前面有同色小圓點的名字，旁邊是灰色的圈或起點：比較不會看錯，可以放，扣一點分、畫引線
              else if (d < own) { wrong = true; break; } else hard = Math.max(hard, own + 10 - d); }
            if (wrong || ((hard > 0 || soft > 0) && t.opt)) continue;
            const cost = own + bias + (trail.some(p => p[0] > x0 - 3 && p[0] < x0 + w + 3 && p[1] > y0 && p[1] < y0 + h) ? 14 : 0) + 8 * (1 - (dx * pref[0] + dy * pref[1]) / (Math.hypot(dx, dy) * pn)) + (hard > 0 ? 4 + 2.5 * hard : 0) + (soft > 0 ? 1.5 * soft : 0);
            if (!best || cost < best.cost) best = { cost, b, lines, own, hard: hard > 0, rival: hard > 0 || soft > 0 };
          }
        }
        if (best && !best.hard) break; // 這種寫法有乾淨的位置就用；沒有才試短一點的寫法
      }
      if (!best) { skipped.push({ text: t.alts[0].map(l => l[0]).join(' / '), rank: t.rank }); continue; } // 怎麼放都會壓到別的字：不寫。點還在，點一下會顯示，表格裡也有
      const [x0, y0, w, h] = best.b, right = x0 + w <= t.at[0] + .5, lead = (best.own - t.r > 15 || best.rival) && !t.plain; // right：整塊字都在點的左邊，就靠右對齊，字尾朝著點
      if (lead) { const n = [Math.min(x0 + w, Math.max(x0, t.at[0])), Math.min(y0 + h, Math.max(y0, t.at[1]))], len = Math.hypot(n[0] - t.at[0], n[1] - t.at[1]) || 1, u = [(n[0] - t.at[0]) / len, (n[1] - t.at[1]) / len]; front.push(seg([t.at[0] + u[0] * (t.r + 1.5), t.at[1] + u[1] * (t.r + 1.5)], [n[0] - u[0] * 1.5, n[1] - u[1] * 1.5], `class="lead" stroke="${DIM}" stroke-width=".9" fill="none"`)); }
      boxes.push(best.b); placed.push({ text: best.lines.map(l => l[0]).join(' / '), box: best.b, at: [t.at[0], t.at[1]], rank: t.rank, away: best.own - t.r, lead, rival: best.rival });
      best.lines.forEach(([str, cls], i) => { const x = right ? x0 + w - wide(str, cls) : x0 + sw, y = y0 + 6.75 + 13.5 * i; if (!i && t.color) front.push(`<circle cx="${(x - 6.5).toFixed(1)}" cy="${y.toFixed(1)}" r="3.4" fill="${t.color}" stroke="#fff"/>`); front.push(write([x, y, 0, str, cls, 'start'])); });
    }
    ice();
    host.placed = { labels: placed, skipped, dots: dots.map(p => [p[0], p[1]]) }; // 給檢查用：每個標籤放在哪、標的是哪個點、哪些沒寫
    prim.sort((a, b) => a.k - b.k || a.d - b.d); // 遠的先畫
    svg.setAttribute('aria-label', data.aria); svg.innerHTML = `${back.join('')}${prim.map(p => p.s).join('')}${front.join('')}<circle class="now" r="4.5" fill="#fff" stroke="${INK}" stroke-width="2" visibility="hidden"/>`; cursor(nowM);
  }
  function cursor(m) { nowM = m; const dot = svg.querySelector('.now'); if (!dot || !place) return; const on = m !== null && m > 0; dot.setAttribute('visibility', on ? 'visible' : 'hidden'); if (on) { const p = place(m); dot.setAttribute('cx', p[0].toFixed(1)); dot.setAttribute('cy', p[1].toFixed(1)); } }

  // 拖曳或方向鍵轉動；游標靠近路徑上的點、其他放法的點或界線面的格點，就顯示那一點的數字
  let drag = null, far = 0, sx = 0, sy = 0; const turn = (dx, dy) => { th -= dx; ph = Math.min(62 * R, Math.max(6 * R, ph + dy)); draw(); };
  const near = e => { // 離游標最近的那一點
    const b = svg.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top; let best = null, bd = 18;
    for (const h of hits) { const d = Math.hypot(h.x - x, h.y - y) + (h.far ?? 0); if (d < bd) { bd = d; best = h; } }
    tip.hidden = !best; if (best) { tip.innerHTML = best.html; tip.style.left = `${Math.max(2, Math.min(best.x + 12, b.width - tip.offsetWidth - 2))}px`; tip.style.top = `${best.y + 14}px`; }
  };
  svg.addEventListener('pointerdown', e => { svg.setPointerCapture(e.pointerId); drag = [e.clientX, e.clientY]; far = 0; sx = 0; sy = 0; tip.hidden = true; svg.style.cursor = 'grabbing'; });
  svg.addEventListener('pointermove', e => { if (!drag) return near(e); const dx = e.clientX - drag[0], dy = e.clientY - drag[1], touch = e.pointerType === 'touch'; far += Math.abs(dx) + Math.abs(dy); sx += Math.abs(dx); sy += Math.abs(dy);
    if (far > 4 && (!touch || sx > sy)) turn(dx * .008, touch ? 0 : dy * .006); drag = [e.clientX, e.clientY]; }); // 手指：只有左右滑才轉。上下滑是在捲頁面，瀏覽器接手之前送來的那幾下不能拿來轉圖（不然每次滑過這張圖，角度都會被帶歪）
  const end = e => { const tap = drag && far <= 4 && e.type === 'pointerup'; drag = null; svg.style.cursor = ''; if (tap) near(e); }; // 沒有拖就放開＝點一下：顯示那一點的數字（手機沒有「滑過」）
  svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end); svg.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') tip.hidden = true; });
  svg.addEventListener('keydown', e => { const k = { ArrowLeft: [.1, 0], ArrowRight: [-.1, 0], ArrowUp: [0, .07], ArrowDown: [0, -.07] }[e.key]; if (!k) return; turn(...k); e.preventDefault(); });
  svg.style.touchAction = 'pan-y'; // 手機上：上下滑照樣捲頁面，左右滑才轉圖
  new ResizeObserver(() => { const w = Math.round(host.clientWidth); if (!w || w === W) return; W = w; H = Math.round(Math.min(480, Math.max(300, w * .84))); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', W); svg.setAttribute('height', H); draw(); }).observe(host);
  document.fonts?.ready.then(() => { seen.clear(); draw(); }); // 字型載好之後字寬會變：重量一次
  return { set(d) { data = d; draw(); }, cursor, reset() { [th, ph] = VIEW; draw(); } };
}

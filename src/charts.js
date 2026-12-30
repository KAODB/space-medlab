// 時間軸上的折線圖（SVG）。游標移到哪裡，就回報那個時間；游標線由外面設定，所以幾張圖可以共用同一個時間。
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const INK = '#191919', DIM = '#666666', GRID = '#e7e7e7', AXIS = '#c2c2c2';

/** 好看的刻度：回傳 [起點, 終點, 間距] */
export function nice(lo, hi, n = 4) {
  if (!(hi > lo)) { hi = lo + 1; lo -= 1; }
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * mag).find(s => s >= raw);
  return [Math.floor(lo / step + 1e-9) * step, Math.ceil(hi / step - 1e-9) * step, step];
}

/**
 * cfg：{ x: { min, max, ticks: [{ v, label }], title }, y: { min, max, ticks: [{ v, label }], title, log },
 *        series: [{ name, color, xs, ys, width, dash, fillTo: ys2 }], bands: [[x0, x1]…], bandColor, marks: [x…], refs: [{ y, color }]（橫的參考線；它是什麼由呼叫的人寫進圖例，不寫在圖上：曲線可能從任何地方穿過去）,
 *        tip(x) → html, onPick(x)：選了哪個時間。滑鼠按下或按著拖就選；手指要點一下或橫向拖才選，上下滑是捲頁面，不會誤改時間 }
 */
export function timeChart(host, cfg) {
  const w = Math.max(280, host.clientWidth), h = cfg.h ?? 150, m = { l: 50, r: 14, t: 20, b: 36 }, pw = w - m.l - m.r, ph = h - m.t - m.b, { x, y } = cfg;
  const yv = v => y.log ? Math.log10(v) : v, y0 = yv(y.min), y1 = yv(y.max);
  const X = v => m.l + (v - x.min) / (x.max - x.min) * pw, Y = v => m.t + ph - (yv(v) - y0) / (y1 - y0) * ph, ok = v => v !== null && v !== undefined && Number.isFinite(v) && (!y.log || v > 0);
  const path = (xs, ys) => { let d = '', pen = false; for (let i = 0; i < xs.length; i++) { if (!ok(ys[i])) { pen = false; continue; } d += `${pen ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Math.min(m.t + ph + 2, Math.max(m.t - 2, Y(ys[i]))).toFixed(1)}`; pen = true; } return d; };
  const out = [`<rect x="${m.l}" y="${m.t}" width="${pw}" height="${ph}" fill="#fff"/>`];
  for (const [a, b] of cfg.bands ?? []) out.push(`<rect x="${X(Math.max(a, x.min)).toFixed(1)}" y="${m.t}" width="${Math.max(0, X(Math.min(b, x.max)) - X(Math.max(a, x.min))).toFixed(1)}" height="${ph}" fill="${cfg.bandColor ?? '#191919'}" fill-opacity=".07"/>`);
  for (const t of y.ticks) out.push(`<path d="M${m.l},${Y(t.v).toFixed(1)}h${pw}" stroke="${GRID}"/>`, `<text x="${m.l - 7}" y="${(Y(t.v) + 3.5).toFixed(1)}" text-anchor="end" class="tk">${esc(t.label)}</text>`);
  for (const t of x.ticks) out.push(`<path d="M${X(t.v).toFixed(1)},${m.t + ph}v4" stroke="${AXIS}"/>`, `<text x="${X(t.v).toFixed(1)}" y="${m.t + ph + 16}" text-anchor="middle" class="tk">${esc(t.label)}</text>`);
  out.push(`<path d="M${m.l},${m.t + ph}h${pw}" stroke="${AXIS}"/>`, `<text x="${m.l + pw / 2}" y="${h - 4}" text-anchor="middle" class="ax">${esc(x.title)}</text>`, `<text x="2" y="10" class="ax">${esc(y.title)}</text>`);
  for (const v of cfg.marks ?? []) out.push(`<path d="M${X(v).toFixed(1)},${m.t}v5" stroke="${cfg.markColor ?? INK}" stroke-width="2"/>`);
  for (const r of cfg.refs ?? []) if (yv(r.y) >= y0 && yv(r.y) <= y1) out.push(`<path d="M${m.l},${Y(r.y).toFixed(1)}h${pw}" stroke="${r.color ?? DIM}" stroke-dasharray="4 3"/>`);
  const ends = []; // 寫在曲線尾端的名字：先收起來，兩條曲線收在差不多高的地方時把字上下錯開
  for (const s of cfg.series) {
    if (s.fillTo) { let d = '', back = ''; for (let i = 0; i < s.xs.length; i++) if (ok(s.ys[i]) && ok(s.fillTo[i])) { d += `${d ? 'L' : 'M'}${X(s.xs[i]).toFixed(1)},${Y(s.ys[i]).toFixed(1)}`; back = `L${X(s.xs[i]).toFixed(1)},${Y(s.fillTo[i]).toFixed(1)}` + back; } if (d) out.push(`<path d="${d}${back}Z" fill="${s.color}" fill-opacity=".16"/>`); continue; }
    out.push(`<path d="${path(s.xs, s.ys)}" fill="none" stroke="${s.color}" stroke-width="${s.width ?? 2}" stroke-linejoin="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ''}/>`);
    if (s.label) { let i = s.xs.length - 1; while (i > 0 && !ok(s.ys[i])) i--; if (ok(s.ys[i])) ends.push({ x: X(s.xs[i]) - 5, y: Math.max(m.t + 13, Math.min(m.t + ph - 3, Y(s.ys[i]) - 5)), label: s.label }); } // 曲線頂到圖的上緣時，字寫在線的下面
  }
  ends.sort((a, b) => a.y - b.y); for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 13);
  for (let i = ends.length - 1, low = m.t + ph - 3; i >= 0; i--, low -= 13) ends[i].y = Math.min(ends[i].y, low); // 排到底了就整疊往上推
  for (const e of ends) out.push(`<text x="${e.x.toFixed(1)}" y="${e.y.toFixed(1)}" text-anchor="end" class="nt">${esc(e.label)}</text>`);
  out.push(`<path class="cur" d="M0,${m.t}v${ph}" stroke="${INK}" stroke-width="1" visibility="hidden"/>`, `<rect class="hit" x="${m.l}" y="${m.t}" width="${pw}" height="${ph}" fill="transparent"/>`);
  host.innerHTML = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(cfg.aria ?? '')}">${out.join('')}</svg><div class="tip" hidden></div>`;
  const svg = host.firstChild, tip = host.lastChild, cur = svg.querySelector('.cur'), hit = svg.querySelector('.hit');
  const at = e => { const b = svg.getBoundingClientRect(); return x.min + Math.min(1, Math.max(0, ((e.clientX - b.left) * (w / b.width) - m.l) / pw)) * (x.max - x.min); };
  const show = e => { if (!cfg.tip) return; const v = at(e), b = svg.getBoundingClientRect(), px = X(v) * b.width / w; tip.innerHTML = cfg.tip(v); tip.hidden = false; tip.style.left = `${Math.max(4, Math.min(px + 12, b.width - tip.offsetWidth - 4))}px`; tip.style.top = `${m.t + 2}px`; };
  let down = null; hit.style.touchAction = 'pan-y'; hit.style.cursor = 'crosshair';
  hit.addEventListener('pointerdown', e => { const touch = e.pointerType === 'touch'; down = { id: e.pointerId, x: e.clientX, y: e.clientY, drag: !touch }; if (!touch) cfg.onPick?.(at(e)); show(e); });
  hit.addEventListener('pointermove', e => { show(e); if (!down || down.id !== e.pointerId) return; const dx = Math.abs(e.clientX - down.x); if (!down.drag && dx > 8 && dx > Math.abs(e.clientY - down.y)) down.drag = true; if (down.drag && (e.pointerType === 'touch' || e.buttons & 1)) cfg.onPick?.(at(e)); });
  hit.addEventListener('pointerup', e => { if (down && down.id === e.pointerId && !down.drag && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 8) cfg.onPick?.(at(e)); down = null; });
  hit.addEventListener('pointercancel', () => { down = null; tip.hidden = true; }); hit.addEventListener('pointerleave', () => { tip.hidden = true; });
  return { /** 游標線移到 x；不在範圍內就藏起來 */ cursor(v) { const on = v >= x.min && v <= x.max; cur.setAttribute('visibility', on ? 'visible' : 'hidden'); if (on) cur.setAttribute('transform', `translate(${X(v).toFixed(1)},0)`); } };
}

/**
 * 幾張上下疊著、共用同一條時間軸的圖（太空天氣用）。
 * cfg：{ t0, t1, ticks: [{ t, label }], r: 右邊留多寬給參考線的字, fcFrom: 預報從哪個時間開始（null＝沒有預報）, avoid: 畫的當下游標在哪個時間（那幾天的機率不寫在它上面）, tip(t) → html, room: 提示可以伸到哪個元素的左右邊界（不給就是這張圖自己）, aria,
 *        panels: [{ title, value, short, brief（標題與數值擠不下時用的短標題與短數值）, log, min, max, ticks: [{ v, label }], series: { t, v }, ghost: { t, v }（預報，畫得比較淡）, bars: 每一筆占幾秒（有給就畫長條）, hot: 到這個值的長條換顏色, refs: [{ v, label }] }] }
 */
export function stackChart(host, cfg) {
  const w = Math.max(220, host.clientWidth), narrow = w < 560, m = { l: 30, r: narrow ? 8 : cfg.r ?? 92, t: 7, b: 20 }, ph = cfg.ph ?? 44, gap = 20, pw = w - m.l - m.r, n = cfg.panels.length, h = m.t + n * (ph + gap) + m.b, top0 = m.t + gap, bottom = h - m.b;
  const LINE = '#34414e', HOT = '#f18a59', X = t => m.l + Math.min(1, Math.max(0, (t - cfg.t0) / (cfg.t1 - cfg.t0))) * pw, out = [], over = []; // over：寫在圖裡面的字，最後才畫，游標線從字的後面過
  cfg.panels.forEach((p, i) => {
    const top = top0 + i * (ph + gap), f = v => (p.log ? Math.log10(Math.max(v, p.min)) : v), lo = f(p.min), hi = f(p.max), Y = v => top + ph - Math.min(1, Math.max(0, (f(v) - lo) / (hi - lo))) * ph;
    out.push(`<rect x="${m.l}" y="${top}" width="${pw}" height="${ph}" fill="#fff"/>`);
    const ghostT = p.ghost?.t[0], fcOn = cfg.fcFrom !== null && !!(ghostT !== undefined || p.fc?.length), from = fcOn ? ghostT ?? Math.max(p.fc[0].t0, p.series?.t.at(-1) ?? -Infinity) : null; // 有預報的圖：預報那一段鋪灰底。有預報值的（Kp）從第一筆預報開始；只有每天機率的（X 光、質子）從自己最後一筆觀測之後就開始，灰底不能蓋到觀測線
    if (fcOn) out.push(`<rect x="${X(from).toFixed(1)}" y="${top}" width="${(m.l + pw - X(from)).toFixed(1)}" height="${ph}" fill="${INK}" fill-opacity=".05"/>`); // 灰底是什麼意思寫在圖例那一列
    for (const t of cfg.ticks) out.push(`<path d="M${X(t.t).toFixed(1)},${top}v${ph}" stroke="${GRID}"/>`);
    for (const t of p.ticks) out.push(`<path d="M${m.l},${Y(t.v).toFixed(1)}h${pw}" stroke="${GRID}"/>`, t.label ? `<text x="${m.l - 6}" y="${(Y(t.v) + 3.5).toFixed(1)}" text-anchor="end" class="tk">${esc(t.label)}</text>` : '');
    (p.refs ?? []).forEach((r, j) => { out.push(`<path d="M${m.l},${Y(r.v).toFixed(1)}h${pw}" stroke="${DIM}" stroke-dasharray="4 3"/>`); (narrow ? over : out).push(narrow ? `<text x="${m.l + 5}" y="${(Y(r.v) - 4).toFixed(1)}" class="nt rf" data-p="${i}" data-r="${j}">${esc(r.label)}</text>` : `<text x="${m.l + pw + 6}" y="${(Y(r.v) + 3.5).toFixed(1)}" class="nt">${esc(r.label)}</text>`); });
    const draw = (q, op) => { if (!q?.t.length) return;
      if (p.bars) q.t.forEach((t, k) => { const y = Y(q.v[k]), x = X(t); out.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, X(t + p.bars) - x - 1).toFixed(1)}" height="${Math.max(1, top + ph - y).toFixed(1)}" fill="${p.hot !== undefined && q.v[k] >= p.hot ? HOT : LINE}" fill-opacity="${op}"/>`); });
      else out.push(`<path d="M${q.t.map((t, k) => `${X(t).toFixed(1)},${Y(q.v[k]).toFixed(1)}`).join('L')}" fill="none" stroke="${LINE}" stroke-opacity="${op}" stroke-width="1.5" stroke-linejoin="round"/>`); };
    draw(p.series, 1); draw(p.ghost, .42);
    if (fcOn) for (const d of p.fc ?? []) { // 那一天超過虛線的機率，寫在虛線下面、那一天的中間。游標正好在那一天：寫在游標左右比較寬的那一邊，不讓游標線穿過字。放不下就不寫（游標提示裡有）
      let a = X(d.gap ? d.t0 : Math.max(d.t0, from)), b = X(Math.min(d.t1, cfg.t1)); const c = cfg.avoid === undefined ? NaN : X(cfg.avoid), wide = [...d.text].reduce((n, x) => n + (x > '\u2e80' ? 11.5 : 6.2), 4), split = c > a && c < b; // gap：預報還沒給的那一段
      if (d.gap) { const x = Math.max(a, c < b ? c : a) + 5; if (x + wide <= m.l + pw) over.push(`<text x="${x.toFixed(1)}" y="${(Y(d.v) + 12).toFixed(1)}" class="nt">${esc(d.text)}</text>`); continue; } // 字裡有日期，寫過那一段的右邊也不會看錯；從游標右邊開始寫
      if (split) { if (c - a > b - c) b = c; else a = c; }
      if (b - a >= wide + (split ? 10 : 6)) over.push(`<text x="${((a + b) / 2).toFixed(1)}" y="${(Y(d.v) + 12).toFixed(1)}" text-anchor="middle" class="nt">${esc(d.text)}</text>`); }
    out.push(`<path d="M${m.l},${top + ph}h${pw}" stroke="${AXIS}"/>`, `<text x="${m.l}" y="${top - 6}" class="ax pt">${esc(p.title)}</text>`, `<text x="${m.l + pw}" y="${top - 6}" text-anchor="end" class="nt">${esc(p.value)}</text>`);
  });
  for (const t of cfg.ticks) { const x = X(t.t); if (x + t.label.length * 3.3 <= w) out.push(`<text x="${x.toFixed(1)}" y="${bottom + 14}" text-anchor="middle" class="tk">${esc(t.label)}</text>`); } // 最右邊那個日期會超出圖的時候不寫（格線還在）
  const bars = cfg.panels.map((_, i) => `M0,${top0 + i * (ph + gap)}v${ph}`).join(''); // 游標線只畫在每張圖裡面，不穿過圖與圖之間那一列字；三角形放在最上面自己的一列
  out.push(`<path class="hov" d="${bars}" stroke="${DIM}" stroke-dasharray="2 2" visibility="hidden"/>`, `<path class="cur" d="${bars}M-4,0h8l-4,5z" stroke="${INK}" fill="${INK}" stroke-width="1" visibility="hidden"/>`, ...over, `<rect class="hit" x="${m.l}" y="${top0}" width="${pw}" height="${bottom - top0}" fill="transparent"/>`);
  host.innerHTML = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(cfg.aria ?? '')}">${out.join('')}</svg><div class="tip" hidden></div>`;
  const svg = host.firstChild, tip = host.lastChild, cur = svg.querySelector('.cur'), hov = svg.querySelector('.hov'), hit = svg.querySelector('.hit');
  svg.querySelectorAll('.pt').forEach((a, i) => { const p = cfg.panels[i], b = a.nextElementSibling, fits = () => a.getComputedTextLength() + b.getComputedTextLength() + 14 <= pw; // 量實際的字寬：擠不下先換短標題，還不夠再換短數值
    if (!fits() && p.short) a.textContent = p.short; if (!fits() && p.brief) b.textContent = p.brief; if (!fits() && p.tiny) b.textContent = p.tiny; });
  const cx = cfg.avoid === undefined || cfg.avoid < cfg.t0 || cfg.avoid > cfg.t1 ? null : X(cfg.avoid), pad = pw / 80 + 4; // 窄的時候虛線的說明字寫在圖裡面：會被游標線穿過就換短的寫法，還是會就移到游標右邊；兩邊都放不下才留在原地。游標要走圖寬的 1/80 才會重畫（main.js 的 tickWx），字跟游標線之間就留這麼寬
  svg.querySelectorAll('.rf').forEach(el => { const r = cfg.panels[+el.dataset.p].refs[+el.dataset.r], x0 = m.l + 5, cut = () => cx !== null && x0 - pad < cx && x0 + el.getComputedTextLength() + pad > cx;
    if (cut() && r.short) el.textContent = r.short; if (cut() && cx + pad + el.getComputedTextLength() <= m.l + pw - 2) el.setAttribute('x', (cx + pad).toFixed(1)); });
  hit.addEventListener('pointermove', e => { const b = svg.getBoundingClientRect(), k = w / b.width, px = Math.min(m.l + pw, Math.max(m.l, (e.clientX - b.left) * k)), t = cfg.t0 + (px - m.l) / pw * (cfg.t1 - cfg.t0);
    hov.setAttribute('visibility', 'visible'); hov.setAttribute('transform', `translate(${px.toFixed(1)},0)`); tip.innerHTML = cfg.tip(t); tip.hidden = false;
    const room = (cfg.room ?? host).getBoundingClientRect(), tw = tip.offsetWidth, lo = room.left - b.left + 4, hi = room.right - b.left - tw - 4, x = px / k; // 提示放游標右邊；放不下放左邊；兩邊都放不下才蓋在游標上
    tip.style.left = `${x + 14 <= hi ? x + 14 : x - 14 - tw >= lo ? x - 14 - tw : Math.max(lo, Math.min(x + 14, hi))}px`; tip.style.top = `${Math.min(Math.max(0, (e.clientY - b.top) - tip.offsetHeight / 2), b.height - tip.offsetHeight)}px`; }); // 提示比圖高的時候往上長，不往下：往下會把這一欄撐出捲軸
  hit.addEventListener('pointerleave', () => { tip.hidden = true; hov.setAttribute('visibility', 'hidden'); }); hit.style.cursor = 'crosshair';
  return { /** 游標線移到時間 t；不在範圍內就藏起來 */ cursor(t) { const on = t >= cfg.t0 && t <= cfg.t1; cur.setAttribute('visibility', on ? 'visible' : 'hidden'); if (on) cur.setAttribute('transform', `translate(${X(t).toFixed(1)},0)`); } };
}

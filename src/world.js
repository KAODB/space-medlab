// 世界地圖：把「現在在哪裡」畫在地球上。底圖是 NASA 的無雲衛星影像；上面疊晝夜、太空站的軌跡、南大西洋異常區與極光帶。
// 全部用同一個時間（tUnixS）算，所以跟鏡頭畫面、時間軸是同一刻。
import { whereAt, sunAt, utcMs } from './env.js';

const D = Math.PI / 180, PAST = 45 * 60, AHEAD = 95 * 60, STEP = 30;

/** canvas：畫地圖的畫布。回傳 { set(tUnixS), setEnv(env), setAurora(a｜null), setLabels({ iss, saa, approx }) }；a 是 spaceWeather(env).aurora；approx 是位置只能示意時加在太空站後面的字 */
export function createWorld(canvas, { env, src }) {
  const ctx = canvas.getContext('2d'), img = new Image(); let W = 0, H = 0, t = null, aurora = null, auroraT = 0, labels = { iss: 'ISS', saa: 'SAA', approx: '' }, ready = false;
  const shade = document.createElement('canvas'); shade.width = 180; shade.height = 90; const sctx = shade.getContext('2d'), sdata = sctx.createImageData(180, 90);
  const glow = document.createElement('canvas'); glow.width = 120; glow.height = 180; const gctx = glow.getContext('2d');
  const sinLat = [], cosLat = []; for (let j = 0; j < 90; j++) { const lat = (89 - 2 * j) * D; sinLat.push(Math.sin(lat)); cosLat.push(Math.cos(lat)); }
  img.onload = () => { ready = true; draw(); }; img.src = src;
  const X = lon => ((lon + 540) % 360) / 360 * W, Y = lat => (90 - lat) / 180 * H;

  function paintAurora() { // 極光模型的格點（0–100）→ 一張透明的綠色小圖
    gctx.clearRect(0, 0, 120, 180); if (!aurora) return; const im = gctx.createImageData(120, 180), put = (row, vals) => vals.forEach((v, c) => { const k = (row * 120 + (c + 60) % 120) * 4; im.data[k] = 70; im.data[k + 1] = 255; im.data[k + 2] = 150; im.data[k + 3] = v < 3 ? 0 : Math.min(235, 40 + v * 4); });
    aurora.north.forEach((vals, r) => put(Math.max(0, 89 - (aurora.latMinDeg + r * aurora.latStepDeg)), vals)); aurora.south.forEach((vals, r) => put(Math.min(179, 90 + (aurora.latMinDeg + r * aurora.latStepDeg)), vals)); gctx.putImageData(im, 0, 0);
  }
  function line(pts, style, width, dash = []) { // 經度跨過 ±180 度就斷開重畫
    ctx.strokeStyle = style; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.beginPath(); let prev = null;
    for (const [lat, lon] of pts) { const x = X(lon), y = Y(lat); if (prev === null || Math.abs(x - prev) > W / 2) ctx.moveTo(x, y); else ctx.lineTo(x, y); prev = x; } ctx.stroke(); ctx.setLineDash([]);
  }
  function draw() {
    if (!W || t === null) return; const dpr = canvas.width / W; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (ready) ctx.drawImage(img, 0, 0, W, H); else { ctx.fillStyle = '#0d2238'; ctx.fillRect(0, 0, W, H); }
    // 晝夜：每 2 度算一次太陽的高度，天黑的地方蓋一層深色（黃昏那一段漸層）
    const sun = sunAt(t), sd = Math.sin(sun.decDeg * D), cd = Math.cos(sun.decDeg * D);
    for (let i = 0; i < 180; i++) { const ch = Math.cos((-179 + 2 * i - sun.subLonDeg) * D); for (let j = 0; j < 90; j++) { const cz = sinLat[j] * sd + cosLat[j] * cd * ch, k = (j * 180 + i) * 4; sdata.data[k] = 3; sdata.data[k + 1] = 8; sdata.data[k + 2] = 22; sdata.data[k + 3] = Math.max(0, Math.min(1, (.03 - cz) / .24)) * 165; } }
    sctx.putImageData(sdata, 0, 0); ctx.imageSmoothingEnabled = true; ctx.drawImage(shade, 0, 0, W, H);
    if (aurora && Math.abs(t - auroraT) <= 5400) ctx.drawImage(glow, 0, 0, W, H); // 極光帶跟著太陽轉，離資料時間超過 90 分鐘就不畫
    ctx.lineWidth = 1; for (let g = -150; g <= 150; g += 30) { ctx.strokeStyle = 'rgba(255,255,255,.1)'; ctx.beginPath(); ctx.moveTo(X(g), 0); ctx.lineTo(X(g), H); ctx.stroke(); }
    for (let g = -60; g <= 60; g += 30) { ctx.strokeStyle = g ? 'rgba(255,255,255,.1)' : 'rgba(255,255,255,.24)'; ctx.beginPath(); ctx.moveTo(0, Y(g)); ctx.lineTo(W, Y(g)); ctx.stroke(); }
    // 南大西洋異常區：資料是每 2 度緯度一列的 [緯度, 西邊界, 東邊界]
    const rows = env.saa?.boundary?.value ?? [];
    if (rows.length) { ctx.beginPath(); rows.forEach(([lat, w], i) => (i ? ctx.lineTo(X(w), Y(lat)) : ctx.moveTo(X(w), Y(lat)))); [...rows].reverse().forEach(([lat, , e]) => ctx.lineTo(X(e), Y(lat))); ctx.closePath();
      ctx.fillStyle = 'rgba(255,196,60,.13)'; ctx.fill(); ctx.strokeStyle = 'rgba(255,206,90,.95)'; ctx.lineWidth = 1.2; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
      const mid = rows[Math.floor(rows.length / 2)]; label(labels.saa, X((mid[1] + mid[2]) / 2), Y(rows[0][0]) + 9, 'center'); } // 名字寫在南邊界下面：太空站飛不到那麼南，不會跟它的標籤疊在一起
    // 太空站的軌跡：前 45 分鐘實線，後 95 分鐘虛線
    const here = whereAt(env, t), at = s => { const o = whereAt(env, s); return [o.latDeg, o.lonDeg]; }, past = [], next = []; // 跟鏡頭畫面、左上角的文字用同一個函式
    for (let s = t - PAST; s <= t; s += STEP) past.push(at(s)); for (let s = t; s <= t + AHEAD; s += STEP) next.push(at(s));
    line(past, 'rgba(255,255,255,.95)', 1.6); line(next, 'rgba(255,255,255,.8)', 1.2, [3, 4]);
    const sx = X(sun.subLonDeg), sy = Y(sun.decDeg); ctx.fillStyle = '#ffd95a'; ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(sx, sy, 4.5, 0, 7); ctx.fill(); ctx.stroke();
    const [lat, lon] = next[0], x = X(lon), y = Y(lat); ctx.beginPath(); ctx.arc(x, y, 5.5, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#191919'; ctx.stroke(); ctx.beginPath(); ctx.arc(x, y, 1.8, 0, 7); ctx.fillStyle = '#191919'; ctx.fill();
    const name = here.stale ? `${labels.iss}${labels.approx ?? ''}` : labels.iss, flip = x > W - (here.stale ? 104 : 60); label(name, x + (flip ? -9 : 9), y - 9, flip ? 'right' : 'left', true);
  }
  function label(str, x, y, align, bold) { ctx.font = `${bold ? '600 ' : ''}11px "Noto Sans TC", "IBM Plex Sans", sans-serif`; ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineJoin = 'round'; ctx.strokeText(str, x, y); ctx.fillStyle = '#fff'; ctx.fillText(str, x, y); }
  new ResizeObserver(() => { const w = Math.round(canvas.clientWidth); if (!w || w === W) return; W = w; H = Math.round(w / 2); const dpr = Math.min(2, devicePixelRatio || 1); canvas.width = W * dpr; canvas.height = H * dpr; draw(); }).observe(canvas);
  return {
    set(s) { t = s; draw(); },
    setEnv(e) { env = e; draw(); },
    setAurora(a) { aurora = a; auroraT = a ? utcMs(a.forecastTime) / 1000 : 0; paintAurora(); draw(); },
    setLabels(l) { labels = l; draw(); },
  };
}

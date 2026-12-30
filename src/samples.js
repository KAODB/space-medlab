// 樣品：十個成分各一個 2R 玻璃小瓶（外徑 16、高 35 毫米，ISO 8362-1），插在一條鋁製樣品座上。尺寸照實物，單位公尺。
// 沒有逐條追光：瓶壁的折射照圓管的公式算（shell），液體把「散開的背景」左右顛倒著映出來（裝滿液體的圓瓶就是一個柱狀透鏡），玻璃表面再加反光：四周的光，加上旁邊的瓶子與座（NEARBY）。
import * as T from 'three';
import { TIER_COLORS } from './tiers.js';

const MM = .001, PITCH = 20 * MM;
/** 由最小成分往上疊；順序就是樣品座上由左到右 */
export const SLOTS = ['water', 'm-cresol', 'glycerol', 'zinc', 'amino-acids', 'chains', 'fold', 'hexamer', 'solution', 'container'];
// 瓶子上印的字（實物標籤用英文）、瓶蓋顏色（同一層同一色）、裡面裝的樣子
const LOOK = {
  // ice：會結冰的，結了以後有多濁（每毫米的消光，靠玻璃的地方少、最後結冰的地方多，見 icy）：純水最清，藥水比較濁，間甲酚是白色的結晶。沒寫＝不會結冰
  // gas：失重時液體貼著玻璃，空氣被包成圓的，停在哪裡每一瓶不一樣（位置是畫的人排的）。每一顆 [左右, 高度, 前後, 半徑, 上下半徑]，毫米；第一顆是大的，後面是小氣泡。大的那顆約 1.5 毫升：2R 瓶裡面約 3.6 毫升，裝 2 毫升
  'water': { text: 'WATER', sub: 'for injection', tier: 0, fill: 'liquid', ice: .05, gas: [[-.1, 6.6, 0, 6.9, 9.4], [3.6, 19.6, 3.4, .75], [2.6, 21.2, 4.2, .4], [-4.4, 23.1, 1.6, .5]] }, // 水在瓶口那一頭，空氣在瓶底
  'm-cresol': { text: 'm-CRESOL', sub: 'preservative', tier: 0, fill: 'liquid', ice: .5, tint: [1, .95, .78], gas: [[.55, 20.6, .3, 6.5, 8.4], [4.9, 13.5, 2.4, .45]] }, // 液體多半在瓶底，沿著一邊的瓶壁包上來。純的間甲酚 12 °C 就凝固（ATSDR），艙外一定是固體；跟水一起變白，沒有另外算它的熱
  'glycerol': { text: 'GLYCEROL', sub: 'tonicity agent', tier: 0, fill: 'liquid', lens: 1.2, gas: [[.3, 15.4, 0, 6.5, 7.9], [-3.1, 23.6, 2.6, .85], [-1.6, 24.4, 3.4, .4], [2.7, 23.9, 3, .55]] }, // 一大顆停在中間
  'zinc': { text: 'ZINC ION', sub: 'as zinc oxide', tier: 0, fill: 'solid', height: 14.5 }, // 配方裡的鋅是用氧化鋅加進去的（美國標示）；名稱跟右邊清單一致
  'amino-acids': { text: 'AMINO ACIDS', sub: '17 kinds', tier: 0, fill: 'solid', height: 18.5 },
  'chains': { text: 'A + B CHAINS', sub: 'lyophilised', tier: 1, fill: 'solid', height: 17, cake: true },
  'fold': { text: 'MONOMER', sub: 'lyophilised', tier: 2, fill: 'solid', height: 15.5, cake: true },
  'hexamer': { text: 'Zn HEXAMER', sub: 'crystalline', tier: 3, fill: 'solid', height: 17.5 },
  'solution': { text: 'FORMULATION', sub: '100 U/mL', tier: 4, fill: 'liquid', ice: .2, gas: [[-.5, 18.2, .2, 5.7, 5.9], [2.4, 7.6, 1, 4.4], [4.9, 13.4, 2.8, .9], [3.9, 23.2, 2.2, 1.05], [-3.4, 24.1, 2.4, .5], [5.6, 22, 1.4, .4]] }, // 分成幾顆
  'container': { text: 'CONTAINER', sub: 'empty, sealed', tier: 5, fill: 'empty' },
};
export { TIER_COLORS };
// 外表材質：艙外的樣品座與標籤照選的那一種換樣子，代號跟 data/finishes.json 一樣（吸收率、放射率在那裡，這裡只管看起來像什麼）。bare：艙內原本的鋁座與白標籤
const FINISH = {
  bare: { color: '#e3e6e9', metal: .6, rough: .48, ink: '#15171a', paper: '#f7f6f2' },
  white: { color: '#efeee8', metal: 0, rough: .45, ink: '#15171a' }, z93: { color: '#fbfbf8', metal: 0, rough: .96, ink: '#15171a' },
  kapton: { color: '#e8a03a', metal: .7, rough: .42, ink: '#15171a' }, black: { color: '#1b1c1f', metal: .15, rough: .62, ink: '#eceae4' }, aluminum: { color: '#eceef0', metal: 1, rough: .38, ink: '#15171a', mark: '#f6f5f1' }, // 拋光鋁像鏡子，四周多半是黑的太空，所以座看起來是深灰，編號（mark）印白色才讀得到。瓶子的標籤是印在亮面上的，白字反而看不出來，照樣用深色（ink）
};

// 隔著裝滿液體的圓玻璃看，裡面的東西會橫向放大到撐滿整個瓶寬，看不到瓶壁有多厚：半徑 7 的地方畫到 7.94
const WIDE = 7.94 / 7, inside = y => y < 1.9 ? 7 : y < 21.3 ? 7 : y < 22.7 ? 7 - (y - 21.3) * .214 : y < 24.9 ? 6.7 - (y - 22.7) * .682 : 5.2;   // inside：瓶子內半徑
const lathe = (pts, seg = 56) => new T.LatheGeometry(pts.map(([r, y]) => new T.Vector2(r * MM, y * MM)), seg);
const GEO = {
  glass: lathe([[0, 0], [6.3, 0], [7.5, .3], [8, 1.2], [8, 21.5], [7.7, 23], [6.2, 25.3], [5.3, 26.4], [5.3, 27.3]]),
  inner: lathe([[0, 1.1], [6.2, 1.1], [7, 1.9], [7, 21.3], [6.7, 22.7], [5.2, 24.9], [4.3, 25.8], [4.3, 27.3]]),
  liquid: lathe([[0, 1.15], [6.2, 1.15], [7.78, 1.9], [7.78, 7.4], [7.94, 7.6], [7.94, 21.45], [7.64, 22.95], [6.14, 25.25], [5.24, 26.35], [5.24, 27.1]]), // 下段收到 7.78：瓶腳的橡膠圈最窄處是 7.83，不收的話會戳進水裡，變成一條鋸齒狀的黑線
  crimp: lathe([[5.2, 27], [6.9, 27.25], [7, 27.7], [7, 32.3], [7, 32.3], [3.4, 32.3]]), // 上緣不倒角：蓋子底下那圈斜邊只有一個像素寬，被太陽單獨照亮又被蓋子的影子切過，會斷成一節一節的白點。同一點寫兩次＝直角，側面的光影才不會被上面帶彎
  flip: lathe([[0, 32.3], [7, 32.3], [7.1, 32.42], [7.1, 33.8], [6.98, 34.15], [6.6, 34.4], [6, 34.5], [5.4, 34.4], [5.1, 34.1], [4.8, 33.95], [0, 33.9]]), // 塑膠蓋：外圈一道圓邊，中間淺淺凹下去。比鋁圈寬 0.1 毫米、貼著鋁圈的上緣：露出來的話，那一圈平面只有三分之一個像素寬，被太陽照亮會變成一圈白點
  stopper: lathe([[0, 25.3], [4.2, 25.3], [4.2, 27.3], [4.2, 27.3], [6.8, 27.3]], 48), // 最後那一圈是橡膠塞壓在瓶口上的邊：少了它，從下面往上看會從鋁圈裡看到彩色瓶蓋的底
  pocket: lathe([[0, 1.25], [6.1, 1.25], [7.74, 2], [7.74, 6.8]], 56), // 液體瓶插在座裡的那一段：透過液體看到的是座的凹槽，不是後面的太空
  label: new T.CylinderGeometry(8.06 * MM, 8.06 * MM, 6.2 * MM, 56, 1, true, -1.75, 3.5).translate(0, 9.9 * MM, 0),
};

// 粉與凍乾塊：真的東西不會是完美的圓柱。鬆的粉頂面斜一邊、有起伏；凍乾塊縮水離開玻璃一點，邊緣高低不平、頂上有裂縫。h：多高；seed：每一瓶不一樣。長度單位是毫米
function lump(h, cake, seed) {
  let s = seed * 7919 + 13; const rnd = (a, b) => a + (b - a) * (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff, TAU = 2 * Math.PI; for (let i = 0; i < 4; i++) rnd(0, 1);
  const waves = n => { const w = Array.from({ length: n }, () => [rnd(.35, 1.5), rnd(0, TAU), rnd(0, TAU)]); return (x, y, z) => w.reduce((t, [f, a, b], i) => t + Math.sin(f * (x * Math.cos(a) + z * Math.sin(a) + y * .4 * Math.cos(3 * a)) + b) / (1 + i * .35), 0) / 2; }; // 幾個方向的波疊起來，大約在 −1 到 1 之間
  const big = waves(5), fine = waves(9), lean = rnd(0, TAU), tilt = cake ? .03 : rnd(.12, .2), R = cake ? 6.45 : 6.92, top = 1.4 + h, cracks = cake ? [0, 1].map(() => [rnd(0, TAU), rnd(-2.5, 2.5)]) : [];
  const side = Array.from({ length: 15 }, (_, i) => [R, 2 + (top - 2.6) * i / 14]), edge = [[R - .12, top - .3], [R - .4, top - .08]], roof = Array.from({ length: 16 }, (_, i) => [(R - .75) * (1 - i / 15), top]);
  const g = lathe([[0, 1.2], [R - .6, 1.2], ...side, ...edge, ...roof], 112), p = g.attributes.position, q = g.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i) / MM, y = p.getY(i) / MM, z = p.getZ(i) / MM; const r = Math.hypot(x, z), up = Math.min(1, Math.max(0, (y - 2) / (top - 2))) ** 3, split = cracks.reduce((t, [a, c]) => Math.max(t, Math.exp(-(((x * Math.cos(a) + z * Math.sin(a) - c + .35 * fine(z, 0, x)) / .26) ** 2))), 0);
    const rim = cake ? .7 * (r / R) ** 6 : 0; y += up * (tilt * (x * Math.cos(lean) + z * Math.sin(lean)) + (cake ? .22 : .5) * big(x, 0, z) + .16 * fine(x * 2.4, 0, z * 2.4) + rim - 1.5 * split * (r < R - .5 ? 1 : .6));
    if (r > R - .7) { const k = (cake ? .16 * big(x, y, z) + .09 * fine(x * 2, y * 2, z * 2) - .1 : -.05 * Math.abs(fine(x * 2, y * 2, z * 2))) * Math.min(1, (y - 1) / 2) - .45 * split * up; x *= 1 + k / r; z *= 1 + k / r; }
    p.setXYZ(i, x * MM, Math.max(1.15, y) * MM, z * MM);
  }
  g.computeVertexNormals(); const n = side.length + edge.length + roof.length + 2, last = p.count - n; // 頭尾兩條經線是同一條：法線取平均，才不會有一條接縫
  for (let i = 0; i < n; i++) { const v = new T.Vector3().fromBufferAttribute(q, i).add(new T.Vector3().fromBufferAttribute(q, last + i)).normalize(); q.setXYZ(i, v.x, v.y, v.z); q.setXYZ(last + i, v.x, v.y, v.z); }
  return g;
}

// 氣體的表面。i＝0 是大的那顆：繞著瓶子的中心轉一圈的蛋形，碰到瓶壁就貼著瓶壁、碰到瓶塞就切平；其他是小圓泡
function gasShape([x, y, z, r, ry = r], i) {
  if (i) return new T.SphereGeometry(r * MM, 20, 14).scale(WIDE, 1, WIDE).translate(x * WIDE * MM, y * MM, z * WIDE * MM);
  const a = Math.acos(Math.min(1, (y - 1.3) / ry)), b = Math.acos(Math.max(-1, (y - 25.2) / ry));
  return lathe(Array.from({ length: 41 }, (_, k) => { const t = a + (b - a) * k / 40, h = y - ry * Math.cos(t); return [Math.max(0, Math.min(r * Math.sin(t), inside(h) - .08)) * WIDE, h]; }), 48).translate(x * MM, 0, 0);
}
// 冰裡面的濃淡：立體的雜訊，上下左右前後都接得起來，視線穿過去時一小段一小段讀。紅：一團一團的濃淡；綠：困在冰裡的小氣泡
function iceNoise(N = 64) {
  let s = 77; const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296, d = new Uint8Array(N ** 3 * 2), sum = new Float32Array(N ** 3), wrap = i => (i + N) % N;
  for (const [n, w] of [[8, .5], [16, .3], [32, .2]]) {
    const g = Float32Array.from({ length: n ** 3 }, rnd), lo = [], hi = [], mix = []; for (let i = 0; i < N; i++) { const t = i * n / N, a = Math.floor(t), u = t - a; lo.push(a); hi.push((a + 1) % n); mix.push(u * u * (3 - 2 * u)); }
    for (let z = 0, i = 0; z < N; z++) for (let y = 0; y < N; y++) { const r = [[lo[z], lo[y]], [lo[z], hi[y]], [hi[z], lo[y]], [hi[z], hi[y]]].map(([c, b]) => (c * n + b) * n), v = mix[y], t = mix[z]; for (let x = 0; x < N; x++, i++) { const u = mix[x], q = k => g[r[k] + lo[x]] * (1 - u) + g[r[k] + hi[x]] * u; sum[i] += w * ((q(0) * (1 - v) + q(1) * v) * (1 - t) + (q(2) * (1 - v) + q(3) * v) * t); } }
  }
  for (let i = 0; i < sum.length; i++) d[2 * i] = Math.max(0, Math.min(255, (sum[i] - .2) / .6 * 255));
  for (let k = 0; k < 260; k++) { const X = rnd() * N, Y = rnd() * N, Z = rnd() * N, R = .8 + 1.5 * rnd() ** 2, m = Math.ceil(R + 1); for (let z = -m; z <= m; z++) for (let y = -m; y <= m; y++) for (let x = -m; x <= m; x++) { const i = (wrap(Math.floor(Z) + z) * N + wrap(Math.floor(Y) + y)) * N + wrap(Math.floor(X) + x), l = Math.hypot(x + .5 - X % 1, y + .5 - Y % 1, z + .5 - Z % 1); d[2 * i + 1] = Math.max(d[2 * i + 1], 255 * Math.max(0, Math.min(1, R - l + .5))); } }
  const t = new T.Data3DTexture(d, N, N, N); return Object.assign(t, { format: T.RGFormat, minFilter: T.LinearMipmapLinearFilter, magFilter: T.LinearFilter, wrapS: T.RepeatWrapping, wrapT: T.RepeatWrapping, wrapR: T.RepeatWrapping, generateMipmaps: true, needsUpdate: true });
}

function labelTexture(look, n, total, { paper, color, ink }) {
  // 整條標籤繞瓶身 200 度；正面看得到的大約是中間四成，字都排在那裡
  const c = Object.assign(document.createElement('canvas'), { width: 1024, height: 224 }), x = c.getContext('2d');
  x.fillStyle = paper ?? color; x.fillRect(0, 0, 1024, 224);
  x.fillStyle = TIER_COLORS[look.tier]; x.fillRect(0, 0, 1024, 20);
  x.fillStyle = ink; x.textBaseline = 'alphabetic'; x.textAlign = 'center';
  x.font = '700 50px "Helvetica Neue", Helvetica, Arial, sans-serif'; x.fillText(look.text, 512, 96, 380);
  x.font = '400 28px "Helvetica Neue", Helvetica, Arial, sans-serif'; x.globalAlpha = .82; x.fillText(look.sub, 512, 138, 380); x.globalAlpha = 1;
  x.font = '500 22px "SF Mono", Menlo, Consolas, monospace'; x.fillText(`INS-A ${String(n).padStart(2, '0')}/${String(total).padStart(2, '0')} · SIM`, 512, 186);
  // 旁邊一塊二維條碼的樣子（固定的圖樣，只是讓標籤像實物）
  let s = n * 7919 + 13; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) if (i === 0 || j === 11 || rnd() > .52) x.fillRect(770 + i * 10, 62 + j * 10, 10, 10);
  x.strokeStyle = '#b9b7b0'; x.lineWidth = 2; x.strokeRect(1, 1, 1022, 222);
  const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; return t;
}
function noiseTexture(size = 128, seed = 3) {
  const c = Object.assign(document.createElement('canvas'), { width: size, height: size }), x = c.getContext('2d'), d = x.createImageData(size, size);
  for (let i = 0; i < d.data.length; i += 4) { seed = (seed * 1664525 + 1013904223) >>> 0; const v = 96 + (seed >>> 24) * .62; d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255; }
  x.putImageData(d, 0, 0); const t = new T.CanvasTexture(c); t.wrapS = t.wrapT = T.RepeatWrapping; return t;
}

// 用過的痕跡，一張圖三個顏色各管一種：紅＝細刮痕、綠＝手摸過的濃淡（中間值 128）、藍＝灰塵與纖維。一張圖貼 120 毫米見方，四邊接得起來
function wearTexture(N = 1024) {
  const c = Object.assign(document.createElement('canvas'), { width: N, height: N }), x = c.getContext('2d'); let s = 20261228; const rnd = (a = 0, b = 1) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return a + (b - a) * s / 4294967296; };
  const wrap = draw => { for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) { x.setTransform(1, 0, 0, 1, dx, dy); draw(); } };
  x.fillStyle = '#008000'; x.fillRect(0, 0, N, N);
  for (let i = 0; i < 90; i++) { const X = rnd(0, N), Y = rnd(0, N), r = rnd(30, 190), up = i % 2, a = rnd(.05, .22), k = rnd(.4, 1); wrap(() => { const g = x.createRadialGradient(0, 0, 0, 0, 0, r); g.addColorStop(0, `rgba(0,${up ? 255 : 0},0,${a})`); g.addColorStop(1, `rgba(0,${up ? 255 : 0},0,0)`); x.fillStyle = g; x.translate(X, Y); x.scale(1, k); x.fillRect(-r, -r, 2 * r, 2 * r); }); }
  x.globalCompositeOperation = 'lighter'; x.lineCap = 'round';
  for (let i = 0; i < 240; i++) { const X = rnd(0, N), Y = rnd(0, N), a = rnd(-.5, .5) + (rnd() < .2 ? 1.4 : 0), l = rnd(12, rnd() < .12 ? 420 : 130), b = rnd(-.06, .06) * l, w = rnd(.7, 1.7), v = Math.round(255 * rnd(.15, 1) ** 1.6), dx = Math.cos(a) * l, dy = Math.sin(a) * l; x.strokeStyle = `rgb(${v},0,0)`; x.lineWidth = w; wrap(() => { x.beginPath(); x.moveTo(X, Y); x.quadraticCurveTo(X + dx / 2 - b, Y + dy / 2 + b, X + dx, Y + dy); x.stroke(); }); }
  for (let i = 0; i < 520; i++) { const X = rnd(0, N), Y = rnd(0, N), v = Math.round(255 * rnd(.2, 1)), q = rnd(.5, 1.7); x.fillStyle = x.strokeStyle = `rgb(0,0,${v})`; x.lineWidth = .9; if (i % 14) wrap(() => { x.beginPath(); x.arc(X, Y, q, 0, 7); x.fill(); }); else { const a = rnd(0, 6.3), l = rnd(8, 34), b = rnd(-9, 9); wrap(() => { x.beginPath(); x.moveTo(X, Y); x.quadraticCurveTo(X + Math.cos(a) * l / 2 + b, Y + Math.sin(a) * l / 2 - b, X + Math.cos(a) * l, Y + Math.sin(a) * l); x.stroke(); }); } }
  const t = new T.CanvasTexture(c); t.wrapS = t.wrapT = T.RepeatWrapping; t.anisotropy = 8; return t;
}

// 工作板的板面。太空站上的工作板不是一塊素鋁板：鋪著兩條魔鬼氈的毛面（小東西隨手一按就不會飄走），其餘是鋁的拉絲紋，再加上手扶過、推過留下的髒。
// 板子多長跟著候選配方的數量走，所以這張圖沿著長邊重複貼（一張 SKIN_MM 毫米寬），只改重複幾次：毛面與紋路的粗細才不會跟著板子被拉長。座軌那兩條是真的挖下去的槽，這裡留空不畫
const BENCH_D = 104, SKIN_D = 96, SKIN_MM = 115, HOOK = [[-30, -13], [13, 30]], TRACK = [-36, 36], TRACK_W = 6.5, TRACK_R = 7.2, TRACK_P = 25.4; // 單位毫米。HOOK：兩條魔鬼氈（z 從哪到哪）；TRACK：兩條座軌的中心、槽寬、圓孔半徑、圓孔間距（每隔一段鼓出一個圓孔，夾座的銷子從圓孔放下去，再滑到要的位置）
function benchTexture(N = 1536) {
  const H = Math.round(N * SKIN_D / SKIN_MM), c = Object.assign(document.createElement('canvas'), { width: N, height: H }), x = c.getContext('2d');
  let s = 20261229; const rnd = (a = 0, b = 1) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return a + (b - a) * s / 4294967296; };
  const mm = v => v * N / SKIN_MM, row = z => (z + SKIN_D / 2) * N / SKIN_MM, wrap = d => { for (const dx of [-N, 0, N]) { x.setTransform(1, 0, 0, 1, dx, 0); d(); } x.setTransform(1, 0, 0, 1, 0, 0); }; // 只沿著長邊接得起來（短邊不重複）：所以每一筆要畫的隨機數都先算好，三份才會一模一樣
  for (let i = 0; i < 4400; i++) { // 鋁的拉絲紋：一條一條順著長邊，亮的暗的各半
    const X = rnd(0, N), Y = rnd(0, H), l = mm(rnd(4, 46)), dy = rnd(-1.2, 1.2), up = rnd() < .5, a = rnd(.025, .11), lw = rnd(.5, 2.3);
    x.strokeStyle = up ? `rgba(255,255,255,${a.toFixed(3)})` : `rgba(38,44,50,${a.toFixed(3)})`; x.lineWidth = lw; wrap(() => { x.beginPath(); x.moveTo(X, Y); x.lineTo(X + l, Y + dy); x.stroke(); });
  }
  for (let i = 0; i < 110; i++) { // 手扶過、東西推過留下的髒：一塊一塊的淡影，素鋁板最假的地方就是整面同一個灰
    const X = rnd(0, N), Y = rnd(0, H), r = mm(rnd(4, 32)), a = rnd(.05, .17), k = rnd(.3, 1), t = rnd(0, 3.2);
    wrap(() => { x.save(); x.translate(X, Y); x.rotate(t); x.scale(1, k); const g = x.createRadialGradient(0, 0, 0, 0, 0, r); g.addColorStop(0, `rgba(62,58,52,${a.toFixed(3)})`); g.addColorStop(1, 'rgba(62,58,52,0)'); x.fillStyle = g; x.beginPath(); x.arc(0, 0, r, 0, 6.3); x.fill(); x.restore(); });
  }
  for (let i = 0; i < 30; i++) { // 擦過的長痕：抹布或袖子順著長邊帶過去
    const X = rnd(0, N), Y = rnd(0, H), l = mm(rnd(30, 110)), th = mm(rnd(2.5, 9)), up = rnd() < .45, a = rnd(.03, .08);
    const g = x.createLinearGradient(0, Y - th, 0, Y + th); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(.5, up ? `rgba(246,248,250,${a.toFixed(3)})` : `rgba(58,55,50,${a.toFixed(3)})`); g.addColorStop(1, 'rgba(0,0,0,0)');
    wrap(() => { x.fillStyle = g; x.fillRect(X, Y - th, l, 2 * th); });
  }
  for (const [z0, z1] of HOOK) { // 魔鬼氈的毛面
    const y0 = Math.round(row(z0)), y1 = Math.round(row(z1)), h = y1 - y0, img = x.createImageData(N, h), p = img.data;
    const oct = (wx, wy, sd) => { let q = sd; const col = N / wx, g = Float32Array.from({ length: col * (Math.ceil(h / wy) + 1) }, () => (q = (Math.imul(q, 1664525) + 1013904223) >>> 0) / 4294967296); return (i, j) => g[((j / wy) | 0) * col + (((i / wx) | 0) % col)]; }; // 一格 wx×wy 像素的雜訊；wx 整除 N，沿著長邊才接得起來
    const f1 = oct(2, 2, 7 + y0), f2 = oct(6, 6, 31 + y0), f3 = oct(16, 16, 97 + y0), f4 = oct(48, 12, 61 + y0); // 疊四級。最細那兩級在畫面上不到一個點，看到的是 f3（一粒一粒的圈）與 f4（順著長邊梳過去的毛流）。濃淡壓得很窄：毛面是一片均勻的灰，差太多就變成碎石子
    for (let j = 0; j < h; j++) for (let i = 0; i < N; i++) { const v = .16 * f1(i, j) + .3 * f2(i, j) + .28 * f3(i, j) + .26 * f4(i, j), g = 106 + 46 * v, k = (j * N + i) * 4; p[k] = g; p[k + 1] = g * .995; p[k + 2] = g * .965; p[k + 3] = 247; }
    x.putImageData(img, 0, y0);
    for (let i = 0; i < 46; i++) { // 被壓扁、結成一團的地方
      const X = rnd(0, N), Y = rnd(y0 + mm(1.5), y1 - mm(1.5)), r = mm(rnd(1.8, 6.5)), k = rnd(.3, .8), t = rnd(0, 3.2), a = rnd(.04, .1), col = rnd() < .55 ? '206,206,200' : '52,53,51';
      wrap(() => { x.save(); x.translate(X, Y); x.rotate(t); x.scale(1, k); const g = x.createRadialGradient(0, 0, 0, 0, 0, r); g.addColorStop(0, `rgba(${col},${a.toFixed(3)})`); g.addColorStop(1, `rgba(${col},0)`); x.fillStyle = g; x.beginPath(); x.arc(0, 0, r, 0, 6.3); x.fill(); x.restore(); });
    }
    x.fillStyle = 'rgba(58,59,57,.45)'; x.fillRect(0, y0, N, mm(.5)); x.fillRect(0, y1 - mm(.5), N, mm(.5)); // 黏在板子上的那一道邊
    x.lineWidth = Math.max(1, mm(.12));
    for (let i = 0; i < 300; i++) { // 翹出邊外的纖維
      const X = rnd(0, N), up = rnd() < .5, l = mm(rnd(.4, 2.2)), a = rnd(-1, 1), al = rnd(.1, .3), Y = up ? y0 : y1, dx = l * Math.sin(a), dy = (up ? -1 : 1) * l * Math.cos(a);
      x.strokeStyle = `rgba(150,152,148,${al.toFixed(3)})`; wrap(() => { x.beginPath(); x.moveTo(X, Y); x.lineTo(X + dx, Y + dy); x.stroke(); });
    }
  }
  for (const z of TRACK) x.clearRect(0, row(z) - mm(TRACK_R + .8), N, mm(2 * (TRACK_R + .8))); // 座軌是真的挖下去的槽：貼圖讓開，不然會蓋在凹槽上
  return c;
}
function benchTag() { // 工作板角落的銘牌。只寫「這是模擬、不是飛行硬體」：不放任何機構標誌，也不編造編號
  const c = Object.assign(document.createElement('canvas'), { width: 544, height: 160 }), x = c.getContext('2d');
  x.fillStyle = '#d7d8d9'; x.fillRect(0, 0, 544, 160); x.strokeStyle = '#9b9d9e'; x.lineWidth = 5; x.strokeRect(3, 3, 538, 154);
  x.fillStyle = '#9d2f27'; x.font = '700 46px "Helvetica Neue", Helvetica, Arial, sans-serif'; x.fillText('SIMULATION ONLY', 22, 70, 500);
  x.fillStyle = '#35373a'; x.font = '600 36px "Helvetica Neue", Helvetica, Arial, sans-serif'; x.fillText('NOT FLIGHT HARDWARE', 22, 124, 500);
  return c;
}

export function createSamples(film) {
  const MAXN = 16; // 架上最多放幾瓶（反光的著色器要先知道上限）
  const lens = { value: new T.Vector2() }, mats = [], ice = [], labels = []; let fitBench = () => {}; let skin = FINISH.bare, digits = null, plate = null, tags = [], tagKey = null; // ice：還是液體時畫哪些、結成冰畫哪一塊。tags：每一瓶標籤上的字（候選配方的名字與濃度）
  const capColour = i => TIER_COLORS[i % TIER_COLORS.length];
  const tagOf = i => ({ tier: i % TIER_COLORS.length, text: tags[i]?.text ?? `CANDIDATE ${i + 1}`, sub: tags[i]?.sub ?? '' });
  const keep = m => { mats.push(m); film.expose(m, true); return m; };
  // 加上用過的痕跡。照物體自己的座標從三個方向貼上去，不用攤開貼圖。k：痕跡多明顯；edge：倒角磨掉多少；soft：影子邊緣糊開幾毫米（只對太陽）。深色的表面刮到會變亮（露出底下的金屬），淺色的會變暗
  const wearMap = { value: wearTexture() }, worn = (m, k = 1, edge = 0, soft = 0) => {
    m.onBeforeCompile = s => { s.uniforms.wearMap = wearMap; if (soft) soak(s, soft);
      s.vertexShader = 'varying vec3 vObj, vObjN;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vObj = position; vObjN = normal;');
      s.fragmentShader = 'uniform sampler2D wearMap; varying vec3 vObj, vObjN;\n' + s.fragmentShader.replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
  { vec3 an = abs(normalize(vObjN)), w3 = pow(an, vec3(8.)); w3 /= w3.x + w3.y + w3.z; vec3 q = vObj / .12;
    vec3 wear = texture2D(wearMap, q.xy + .13).rgb * w3.z + texture2D(wearMap, q.xz + .47).rgb * w3.y + texture2D(wearMap, q.yz + .71).rgb * w3.x;
    float lum = dot(diffuseColor.rgb, vec3(.333)), blot = (wear.g - .5) * ${k.toFixed(2)}, rub = ${edge.toFixed(2)} * smoothstep(.2, .5, an.y) * smoothstep(.98, .85, an.y) * (.5 + 2. * abs(wear.g - .5) + wear.r);
    vec3 mark = lum > .1 ? diffuseColor.rgb * .55 : vec3(.16);
    diffuseColor.rgb = mix(diffuseColor.rgb * (1. + blot * .35), mark, clamp(wear.r * .45 * ${k.toFixed(2)} + wear.b * .55 * ${k.toFixed(2)} + rub, 0., .8));
    roughnessFactor = clamp(roughnessFactor * (1. + blot * 1.3) + wear.b * .3, .05, 1.); }`); };
    m.customProgramCacheKey = () => `worn ${k} ${edge} ${soft}`; return keep(m);
  };
  // 玻璃映出旁邊的瓶子與樣品座。環境光是把樣品藏起來拍的，裡面沒有它們；少了這一層，夜裡背景全黑時看不到玻璃，瓶蓋像浮在空中
  // ponytail: 只找反射打到的第一樣東西，當成不透明的粉、標籤、鋁圈、塑膠蓋或座的上面；它受光多少借用玻璃自己這一點的燈（離 2 公分，幾乎一樣），不算影子，也不再往下反射
  const nearby = { toRack: { value: new T.Matrix4() }, nTop: { value: Array(MAXN).fill(-1) }, nCap: { value: Array.from({ length: MAXN }, (_, i) => new T.Color(capColour(i))) }, nN: { value: 0 }, nX0: { value: 0 }, nHalf: { value: 0 }, nTag: { value: new T.Color(FINISH.bare.paper) }, nRack: { value: new T.Color(FINISH.bare.color) } }; // toRack：鏡頭座標 → 樣品座座標。nTop：那一瓶的粉頂到多高（公尺）；0＝沒有粉，−1＝那一瓶不在座上。nN：現在有幾瓶，nX0：第一瓶的位置（毫米），nHalf：座的一半長（毫米）
  const NEARBY = /* glsl */`uniform mat4 toRack; uniform float nTop[${MAXN}]; uniform vec3 nCap[${MAXN}], nTag, nRack; uniform float nN, nX0, nHalf; vec3 nHit, nCol, nLit, nWay[4]; float nOn;
void RE_Near(const in IncidentLight l, const in vec3 p, const in vec3 n, const in vec3 v, const in vec3 c, const in PhysicalMaterial m, inout ReflectedLight r) { nLit += l.color * max(dot(nHit, l.direction), 0.); RE_Direct_Physical(l, p, n, v, c, m, r); }
#undef RE_Direct
#define RE_Direct RE_Near
vec4 meet(vec3 at, vec3 way, out vec3 hit) {   // 從 at 往 way 看出去，先碰到什麼：顏色、有沒有碰到；hit：碰到的那一面朝哪裡（樣品座座標）
  vec3 p = (toRack * vec4(at, 1.)).xyz * 1e3, r = mat3(toRack) * way; float best = 1e3; vec4 got = vec4(0.); hit = vec3(0., 1., 0.);   // 以下單位是毫米
  if (r.y < 0. && p.y > 9.5) { float t = (9.5 - p.y) / r.y; vec2 q = p.xz + t * r.xz; if (abs(q.y) < 12.5 && abs(q.x) < nHalf) { best = t; got = vec4(nRack, 1.); } }
  int i = int(floor((p.x - nX0) / 20. + .5)), s = r.x < 0. ? -1 : 1;
  for (int k = 1; k < 3; k++) { int j = i + k * s; if (j < 0 || j >= int(nN) || nTop[j] < 0.) continue;
    vec2 q = p.xz - vec2(nX0 + float(j) * 20., 0.); float a = dot(r.xz, r.xz), b = dot(q, r.xz), d = b * b - a * (dot(q, q) - 56.); if (d < 0.) continue;
    float t = (-b - sqrt(d)) / a, y = p.y + t * r.y; if (t < 0. || t > best) continue; vec2 n = (q + t * r.xz) / 7.48;
    vec3 c = y > 9.8 && y < 16. && n.y > -.18 ? nTag : y > 9.8 && y < nTop[j] ? vec3(.88) : y > 30. && y < 35.3 ? vec3(.5) : y >= 35.3 && y < 37.5 ? nCap[j] : vec3(-1.);
    if (c.x < 0.) continue; got = vec4(c, 1.); hit = vec3(n.x, 0., n.y); break; }
  return got;
}
void lookNear(vec3 at, vec3 n) {   // 一個像素取四點平均：瓶子兩側的反射壓得很窄，只取一點會變成一階一階的
  vec3 ax = dFdx(at), ay = dFdy(at), nx = dFdx(n), ny = dFdy(n), h; nOn = 0.; nCol = nHit = nLit = vec3(0.);
  for (int k = 0; k < 4; k++) { vec2 o = vec2(k < 2 ? -.25 : .25, k % 2 == 0 ? -.25 : .25); o += vec2(.5, -.5) * o.yx; vec3 a = at + ax * o.x + ay * o.y, way = WAY(normalize(a), normalize(n + nx * o.x + ny * o.y)); vec4 c = meet(a, way, h); nWay[k] = way; nOn += .25 * c.a; nCol += .25 * c.rgb; nHit += c.a * h; }
  nHit = normalize(nHit + vec3(0., 1e-4, 0.)) * mat3(toRack);
}
`;
  // 瓶壁的折射，畫在瓶子的後壁上（粉與標籤自然會擋住它）。照外徑 16、內徑 14 毫米、折射率 1.5 的圓管算：正中間幾乎不偏，越靠邊偏越多；最外面那 1 毫米的光在內壁全反射，拐到 47 度，把四周的景物壓成幾條細線。少了它，在亮的背景前看不到瓶身，瓶蓋像浮在空中
  // ponytail: 前後兩層玻璃的偏折一起算在後壁上；瓶肩與瓶頸照自己的朝向套同一條式子，沒有逐條追光
  const BEND = /* glsl */`vec3 bend(vec3 d, vec3 n) {   // d：視線；n：後壁朝著鏡頭的那一面
  vec3 lat = d * dot(n, d) - n; float s = min(length(lat), .9999), a = asin(s) - asin(s / 1.5), q = s / .875, turn = q < 1. ? 2. * (asin(q) - asin(q / 1.5) - a) : PI - 2. * (asin(q / 1.5) + a);
  return d * cos(turn) + lat / max(s, 1e-4) * sin(turn);
}
#define WAY bend
`;
  const shell = () => {
    const m = new T.MeshPhysicalMaterial({ color: 0x000000, roughness: 1, metalness: 0, specularIntensity: 0, transparent: true, depthWrite: false, side: T.BackSide, blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneMinusSrcAlphaFactor, blendSrcAlpha: T.OneFactor, blendDstAlpha: T.OneMinusSrcAlphaFactor });
    m.onBeforeCompile = s => { Object.assign(s.uniforms, nearby); s.fragmentShader = s.fragmentShader
      .replace('#include <lights_physical_pars_fragment>', '#include <lights_physical_pars_fragment>\n' + BEND + NEARBY).replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  lookNear(-vViewPosition, normal);')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
  { vec3 eye = normalize(vViewPosition), far = vec3(0.); float c = saturate(dot(normal, eye)), s = sqrt(1. - c * c), pass = 1. - (.04 + .96 * pow(1. - c, 5.)); diffuseColor.a = smoothstep(.5, .85, s / .875);
#ifdef USE_ENVMAP
  nLit += .6 * getIBLIrradiance(nHit); float blur = clamp(.55 * sqrt(max(distance(nWay[0], nWay[3]), distance(nWay[1], nWay[2]))), .08, .5);   // 一個像素裡塞了多寬的景物，就讀多模糊的那一級，不然會變成一點一點的雜紋
  for (int k = 0; k < 4; k++) far += .25 * envMapIntensity * textureCubeUV(envMap, envMapRotation * inverseTransformDirection(nWay[k], viewMatrix), blur).rgb;
#endif
  reflectedLight.indirectSpecular = (far * (1. - nOn) + nCol * RECIPROCAL_PI * nLit) * pass * pass * diffuseColor.a; }`); };
    m.customProgramCacheKey = () => 'shell'; return keep(m);
  };
  // 玻璃：只加反光（把後面的東西稍微壓暗一點點），不擋住後面
  const glass = (strength = 1, edge = .5, side = T.FrontSide) => {
    const m = new T.MeshPhysicalMaterial({ color: 0x000000, roughness: .035, metalness: 0, ior: 1.52, specularIntensity: strength, transparent: true, opacity: .04, depthWrite: false, side,
      blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneMinusSrcAlphaFactor, blendSrcAlpha: T.OneFactor, blendDstAlpha: T.OneMinusSrcAlphaFactor });
    m.onBeforeCompile = s => { Object.assign(s.uniforms, nearby); s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n  diffuseColor.a = mix(.03, ${edge.toFixed(2)}, pow(1. - abs(normalize(vNormal).z), 2.6));`)
      .replace('#include <lights_physical_pars_fragment>', '#include <lights_physical_pars_fragment>\n#define WAY reflect\n' + NEARBY).replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  lookNear(-vViewPosition, normal);')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
#ifdef USE_ENVMAP
  nLit += .6 * getIBLIrradiance(nHit);
#endif
  reflectedLight.indirectSpecular = reflectedLight.indirectSpecular * (1. - nOn) + nCol * RECIPROCAL_PI * nLit * ${strength.toFixed(2)} * (.043 + .957 * pow(1. - saturate(dot(normal, normalize(vViewPosition))), 5.));`); };
    m.customProgramCacheKey = () => `glass ${edge} ${strength}`; return keep(m);
  };
  // 視線穿過哪幾顆氣體：m＝離那一顆的中心最近的那一點，cov＝這個像素有幾成在它的輪廓裡，n＝從哪個方向進去，chord＝在裡面走多長。單位毫米，瓶子自己的座標
  const GAS = n => /* glsl */`uniform vec4 uGas[${n}]; uniform float uTall[${n}]; varying vec3 vAt, vEye; varying mat3 vTurn;
void meetGas(int i, vec3 o, vec3 d, out float cov, out vec3 at, out vec3 n, out float chord) {
  vec3 R = vec3(uGas[i].w, uTall[i], uGas[i].w), m = o - uGas[i].xyz; m -= d * dot(m, d); vec3 p = m / R, q = d / R; float A = dot(q, q), B = dot(p, q), H = B * B - A * (dot(p, p) - 1.);
  cov = clamp(H / max(fwidth(H), 1e-7) + .5, 0., 1.); H = sqrt(max(H, 0.)); at = m + d * (-B - H) / A; n = normalize(at / (R * R)); at += uGas[i].xyz; chord = 2. * H / A;
}
`;
  const gasUniforms = look => ({ uGas: { value: look.gas.map(([x, y, z, r]) => new T.Vector4(x * WIDE, y, z * WIDE, r * WIDE)) }, uTall: { value: look.gas.map(g => g[4] ?? g[3]) } });
  const local = s => { s.vertexShader = 'varying vec3 vAt, vEye; varying mat3 vTurn;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vAt = position * 1e3; vEye = (inverse(modelMatrix) * vec4(cameraPosition, 1.)).xyz * 1e3; vTurn = mat3(modelMatrix);'); };
  // 液體：畫瓶子的後壁，把散開的背景顛倒著映上去。視線穿過氣體的地方是透明的，看得到後面（跟空瓶一樣）；氣體的邊緣光線在水裡全反射，映的是旁邊的景物
  // ponytail: 液體那一側只映背景，不映後面的瓶子；光線在水裡沒有真的轉彎，氣體的輪廓照直線看過去算
  const liquid = look => {
    const { tint = [1, 1, 1], lens: k = 1, gas: { length: N } } = look, m = new T.MeshPhysicalMaterial({ color: 0x000000, roughness: 1, metalness: 0, specularIntensity: 0, side: T.BackSide, transparent: true, depthWrite: false, blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneMinusSrcAlphaFactor, blendSrcAlpha: T.OneFactor, blendDstAlpha: T.OneMinusSrcAlphaFactor });
    m.onBeforeCompile = s => {
      Object.assign(s.uniforms, { tBack: film.backdrop, uRes: film.res, uLens: lens, uTint: { value: new T.Vector3(...tint) }, uK: { value: k } }, gasUniforms(look)); local(s);
      s.fragmentShader = 'uniform sampler2D tBack; uniform vec2 uRes, uLens; uniform vec3 uTint; uniform float uK;\n' + GAS(N) + s.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
  { vec3 nv = normalize(vNormal), d = normalize(vAt - vEye); vec2 suv = gl_FragCoord.xy / uRes;
    vec3 seen = texture2D(tBack, clamp(suv + nv.xy * uLens * uK, .004, .996)).rgb / filmPre;   // 背面的法線已經翻過來，所以是加：右邊看到的是左邊的背景
    seen *= uTint * (1. - .5 * pow(1. - abs(nv.z), 2.5)); vec3 col = seen; float a = 1.;
    for (int i = 0; i < ${N}; i++) { float cov, chord; vec3 at, n, ring = vec3(0.); meetGas(i, vEye, d, cov, at, n, chord); float s = sqrt(max(0., 1. - dot(n, d) * dot(n, d))), open = 1. - smoothstep(.62, .8, s);   // 1 / 1.33 = .75：比這個斜就全反射
#ifdef USE_ENVMAP
      ring = envMapIntensity * textureCubeUV(envMap, envMapRotation * (vTurn * reflect(d, n)), .16).rgb * uTint;
#endif
      float wall = 7.94 - max(0., at.y - 21.45) * .2 - max(0., at.y - 22.95) * .46, wet = i == 0 ? smoothstep(.25, 1.2, wall - length(at.xz)) : 1.;   // 氣體貼著瓶壁的地方，看起來就是空瓶
      col = mix(col, i == 0 ? ring * wet * (1. - open) : mix(ring, seen, open), cov); a = mix(a, i == 0 ? wet * (1. - open) : 1., cov); }
    totalEmissiveRadiance += col; diffuseColor.a = a; }`);
    };
    m.customProgramCacheKey = () => `liquid ${N}`; return keep(m);
  };
  const bump = noiseTexture(); // 粉的顆粒。取樣取粗一級：不然顆粒跟畫面的點一樣大，斜斜照到光的那一側會變成黑白雜點（真的粉會透光，凹下去的地方不會全黑）
  // 粉會透光：曬到的地方，光會滲進旁邊的影子，影子的邊緣約糊開 1.5 毫米。不糊的話，粉塊頂端曬到的那一塊會像貼了一張白紙。取樣的 12 個點沿著表面散開（不是在影子圖上散開：陽光斜斜擦過粉塊頂端時，深度對不上，會變成一條一條）。只對太陽；艙內的燈本來就是軟的，影子圖是正方形，照原本的算
  const soak = (s, mm) => { s.fragmentShader = s.fragmentShader.replace('#include <shadowmap_pars_fragment>', `#include <shadowmap_pars_fragment>
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
uniform mat4 directionalShadowMatrix[ NUM_DIR_LIGHT_SHADOWS ];
float soaked(sampler2D m, vec2 size, float k, float bias, float r, vec4 c) {
  if (size.x == size.y) return getShadow(m, size, k, bias, r, c);
  vec3 n = inverseTransformDirection(normalize(vNormal), viewMatrix), t = normalize(cross(n, abs(n.y) > .9 ? vec3(1., 0., 0.) : vec3(0., 1., 0.))), b = cross(n, t); mat3 to = mat3(directionalShadowMatrix[0]);
  float s = 0.; for (int i = 0; i < 12; i++) { float a = float(i) * 2.4; s += getShadow(m, size, k, bias, r, c + vec4(to * ((t * cos(a) + b * sin(a)) * sqrt((float(i) + .5) / 12.) * ${(mm / 1000).toFixed(5)}), 0.)); } return s / 12.;
}
#define getShadow soaked
#endif`); };
  // 粉是白的又會透光，照不到太陽的凹處與背面也會被旁邊的粉照亮，不會全黑：另外加上直射陽光的兩成（面向太陽的多一點）
  const grain = s => { soak(s, 1.5); s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
#if NUM_DIR_LIGHTS > 0
  for (int i = 0; i < NUM_DIR_LIGHTS; i++) reflectedLight.indirectDiffuse += BRDF_Lambert(material.diffuseColor) * directionalLights[i].color * (i == 0 ? filmDawn : 1.) * (.13 + .07 * dot(geometryNormal, directionalLights[i].direction));
#endif`).replace('#include <bumpmap_pars_fragment>', T.ShaderChunk.bumpmap_pars_fragment.replace(/(texture2D\( bumpMap, [^)]*?) \)/g, '$1, 1. )')); };
  // 結冰：液體照樣畫（冰跟水一樣是透明的），前面再蓋一層白。視線從玻璃進去，分成 24 小段走到對面（大氣泡裡面跳過），每一段照那裡有多濁擋掉一點、也亮一點。
  // 靠玻璃的先結冰，把溶在水裡的空氣往裡面趕，最後才結冰的地方（大氣泡旁邊、瓶子中心）最濁；一絲一絲的小氣泡順著結冰的方向，從玻璃往中心排。光也是從外面照進來、越深越暗，所以有厚度，不是一片白
  // ponytail: 光在冰裡只散射一次；只算最大的那顆氣泡；水結冰會脹大一成，沒有畫
  const frost = iceNoise(), icy = look => {
    const m = new T.MeshStandardMaterial({ color: 0xf6f9fc, roughness: 1, transparent: true, depthWrite: false }), grow = { value: 1 }; m.userData.grow = grow;
    m.onBeforeCompile = s => { soak(s, 1.5); Object.assign(s.uniforms, { uFrost: { value: frost }, uTint: { value: new T.Vector3(...(look.tint ?? [1, 1, 1]).map(v => v ** .25)) }, uIce: { value: look.ice }, uGrow: grow }, gasUniforms(look)); local(s); s.fragmentShader = `uniform highp sampler3D uFrost; uniform vec3 uTint; uniform float uIce, uGrow;
` + GAS(look.gas.length) + `
#define STEPS 24
float iceW[STEPS], iceAll, iceLod; vec3 iceP[STEPS];
float murk(vec3 p) { // 這一點每毫米多濁
  vec3 R = vec3(uGas[0].w, uTall[0], uGas[0].w), q = (p - uGas[0].xyz) / R; float r = length(p.xz), k = length(q), wall = max(0., min(7.94 - max(0., p.y - 21.45) * .2 - max(0., p.y - 22.95) * .46 - r, min(p.y - 1.1, 27. - p.y))), gas = max(0., k * (k - 1.) / length(q / R));
  float last = wall / (wall + gas + .3), blot = textureLod(uFrost, p / 21., max(1., iceLod)).r, line = textureLod(uFrost, vec3(atan(p.x, p.z) * .795775, p.y / 10., r / 55.), max(1., iceLod + 1.)).r;
  return uIce * (.25 + 1.5 * smoothstep(.1, .95, last)) * (.65 + .7 * smoothstep(.25, .75, blot)) * (.5 + smoothstep(.3, .7, line));
}
float under(vec3 p, vec3 l) { // 從 l 那個方向照進來的光，要穿過幾毫米的冰才到這一點
  float a = max(dot(l.xz, l.xz), 1e-4), b = dot(p.xz, l.xz), t = (-b + sqrt(max(0., b * b - a * (dot(p.xz, p.xz) - 63.04)))) / a; if (abs(l.y) > 1e-3) t = min(t, max(0., ((l.y > 0. ? 27. : 1.1) - p.y) / l.y));
  vec3 R = vec3(uGas[0].w, uTall[0], uGas[0].w), q = (p - uGas[0].xyz) / R, e = l / R; float A = dot(e, e), B = dot(q, e), H = B * B - A * (dot(q, q) - 1.); H = sqrt(max(0., H));
  return max(0., t - max(0., (H - B) / A) + max(0., (-H - B) / A));
}
` + s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
  { float cov, chord; vec3 at, n, d = normalize(vAt - vEye); meetGas(0, vEye, d, cov, at, n, chord); iceLod = log2(max(1e-3, length(vAt - vEye) * length(fwidth(d)) * .7 / .156));
    float all = clamp(-2. * dot(vAt.xz, d.xz) / max(dot(d.xz, d.xz), 1e-4), 0., 40.); if (abs(d.y) > 1e-3) all = min(all, max(0., ((d.y > 0. ? 27. : 1.1) - vAt.y) / d.y));
    float front = mix(all, clamp(dot(at - vAt, d), 0., all), cov), rear = max(0., all - front - cov * chord), left = 1.;
    for (int i = 0; i < STEPS; i++) { float t = (float(i) + .5) / float(STEPS), len = (front + rear) * (.3 + 1.4 * t) / float(STEPS), u = (front + rear) * t * (.3 + .7 * t); vec3 p = vAt + d * (u < front ? u : u + cov * chord); float a = 1. - exp(-murk(p) * len); iceP[i] = p; iceW[i] = left * a; left *= 1. - a; }
    float bead = 0.; for (int i = 0; i < 4; i++) { float u = .4 + 1.1 * float(i); if (u < front) bead = max(bead, textureLod(uFrost, (vAt + d * u) / 7., iceLod + .5).g * (1. - .2 * float(i))); }   // 看得到的小氣泡只有靠近玻璃這幾層：切四刀，切到的才畫，不會變成雜點
    iceW[2] += left * .5 * bead; left *= 1. - .5 * bead;
    iceAll = max(1. - left, 1e-3); diffuseColor.rgb *= uTint; diffuseColor.a = iceAll * uGrow; }`)
      .replace('#include <lights_physical_pars_fragment>', `#include <lights_physical_pars_fragment>
#undef RE_Direct
#define RE_Direct iceLit
void iceLit(const in IncidentLight l, const in vec3 a, const in vec3 b, const in vec3 c, const in vec3 d, const in PhysicalMaterial m, inout ReflectedLight r) {
  vec3 way = normalize(inverseTransformDirection(l.direction, viewMatrix) * vTurn); float lit = 0.; for (int i = 0; i < STEPS; i++) lit += iceW[i] * exp(-(.05 + .35 * uIce) * under(iceP[i], way));
  r.directDiffuse += l.color * RECIPROCAL_PI * m.diffuseColor * lit / iceAll;
}`); };
    m.customProgramCacheKey = () => `ice ${look.gas.length}`; return keep(m);
  };
  const M = {
    shell: shell(), glass: Object.assign(glass(1, .78), { depthWrite: true }), inner: glass(.5, .42), surface: glass(1, .7, T.DoubleSide),
    crimp: worn(new T.MeshStandardMaterial({ color: 0xd2d6da, metalness: 1, roughness: .3, envMapIntensity: 1.6 }), .7, 0, .6), // 影子糊開 .6 毫米：鋁圈上緣的斜邊不到兩個像素寬，瓶蓋的影子邊緣太利的話，那條亮邊會斷成一節一節（影子一個像素只算一次，反鋸齒管不到）
    stopper: keep(new T.MeshStandardMaterial({ color: 0x6f7378, roughness: .85 })),
    powder: keep(Object.assign(new T.MeshStandardMaterial({ color: 0xf3f1ea, roughness: 1, bumpMap: bump, bumpScale: 1 }), { onBeforeCompile: grain })),
    cake: keep(Object.assign(new T.MeshStandardMaterial({ color: 0xfbfaf6, roughness: .95, bumpMap: bump, bumpScale: .8 }), { onBeforeCompile: grain })),
    rack: worn(new T.MeshStandardMaterial({ color: 0xe3e6e9, metalness: .6, roughness: .48, envMapIntensity: 1.2 }), 1, .3),
    screw: worn(new T.MeshStandardMaterial({ color: 0xaeb3b8, metalness: .55, roughness: .5 }), 1, .3), socket: keep(new T.MeshStandardMaterial({ color: 0x0c0d0e, roughness: .9 })),
    rubber: keep(new T.MeshStandardMaterial({ color: 0x1d1f22, roughness: .78 })),
    // 標籤的背面：從後面隔著玻璃看得到。標籤只繞瓶子兩百度，從前面斜斜往下看，繞到側面的那一端會隔著藥水露出一塊尖角白片；所以照鏡頭繞到哪裡決定露多少：前半圈（離正面 70 度以內）不露，繞過側面才慢慢張開
    back: keep(Object.assign(new T.MeshStandardMaterial({ color: FINISH.bare.paper, roughness: .9, side: T.BackSide }), { onBeforeCompile: s => { s.vertexShader = s.vertexShader
      .replace('#include <beginnormal_vertex>', 'vec3 eye = (inverse(modelMatrix) * vec4(cameraPosition, 1.)).xyz; float open = 1.75 * smoothstep(1.2, 2.2, abs(atan(eye.x, eye.z))), th = clamp(atan(position.x, position.z), -open, open); vec3 objectNormal = vec3(sin(th), 0., cos(th));')
      .replace('#include <begin_vertex>', 'vec3 transformed = vec3(objectNormal.x, 0., objectNormal.z) * length(position.xz) + vec3(0., position.y, 0.);'); } })),
    pocket: keep(new T.MeshStandardMaterial({ color: new T.Color(FINISH.bare.color).multiplyScalar(.6), roughness: .9, side: T.BackSide })),
  };
  bump.repeat.set(3, 3);

  const group = new T.Group(), vials = [], proxies = [], shades = [];
  // 樣品座：一條鋁塊，上面幾個孔就是這次要測幾個候選配方（不是固定十個：要測幾個是使用者的事）。正面刻位置編號；右邊多一段放識別標籤與繫繩孔
  const TAB = 36 * MM, D = 25 * MM, H = 9.5 * MM, HOLE = 8.35 * MM, FLOOR = 3 * MM, EDGE = 8 * MM;
  let N = 0, HOLES = 0, L = 0, X0 = 0, rackParts = [];   // N：現在幾瓶；HOLES：有孔的那一段多長；X0：它的中心
  const dims = n => { N = n; HOLES = n * PITCH + 2 * EDGE; L = HOLES + TAB; X0 = -L / 2 + HOLES / 2; };
  const slotX = i => X0 + (i - (N - 1) / 2) * PITCH;
  const outline = (w, d, r) => { const s = new T.Shape(), x = w / 2, y = d / 2; s.moveTo(-x + r, -y); s.lineTo(x - r, -y); s.absarc(x - r, -y + r, r, -Math.PI / 2, 0); s.lineTo(x, y - r); s.absarc(x - r, y - r, r, 0, Math.PI / 2); s.lineTo(-x + r, y); s.absarc(-x + r, y - r, r, Math.PI / 2, Math.PI); s.lineTo(-x, -y + r); s.absarc(-x + r, -y + r, r, Math.PI, Math.PI * 1.5); return s; };
  const ring = (x, y, r) => { const h = new T.Path(); h.absarc(x, y, r, 0, Math.PI * 2, true); return h; };
  const ex = { bevelEnabled: true, bevelThickness: .5 * MM, bevelSize: .5 * MM, bevelSegments: 1, curveSegments: 40 }; // 倒角只切一刀：切兩刀的話每一條斜面不到一個像素寬，陽光掠過去會變成一節一節的白點
  const solid = (shape, depth, y) => { const m = new T.Mesh(new T.ExtrudeGeometry(shape, { ...ex, depth: depth - 1 * MM }).rotateX(-Math.PI / 2).translate(0, y + .5 * MM, 0), M.rack); m.castShadow = m.receiveShadow = true; return m; };
  // alphaTest：這種影子圖（VSM）會把「只收影子」的東西也畫進去；不去掉透明的地方，貼紙懸在圓角外面的那一段會在座角投下一條黑線
  const decal = (canvas, w, h) => { const t = new T.CanvasTexture(canvas); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; const m = new T.Mesh(new T.PlaneGeometry(w, h), keep(new T.MeshStandardMaterial({ map: t, transparent: true, alphaTest: .02, roughness: .62, metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }))); m.receiveShadow = true; m.renderOrder = -1; return m; };
  const shadeMat = (() => { // 每個孔周圍一圈淡淡的暗影：瓶子擋掉了一部分從四周來的光
    const c = Object.assign(document.createElement('canvas'), { width: 128, height: 128 }), x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 64 * 8.3 / 12.5, 64, 64, 64);
    g.addColorStop(0, 'rgba(0,0,0,.5)'); g.addColorStop(.35, 'rgba(0,0,0,.2)'); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, 128, 128);
    return keep(new T.MeshBasicMaterial({ map: new T.CanvasTexture(c), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, color: 0x000000 }));
  })();
  function plateTexture({ paper, color, ink }) { // 上面的識別標籤。寫明是模擬的樣品組，不是飛行硬體；跟瓶子的標籤一樣做成選的外表材質
    const c = Object.assign(document.createElement('canvas'), { width: 420, height: 380 }), x = c.getContext('2d'); x.fillStyle = paper ?? color; x.fillRect(0, 0, 420, 380); x.fillStyle = ink;
    x.font = '700 44px "Helvetica Neue", Helvetica, Arial, sans-serif'; x.fillText('INS-A', 22, 58); x.font = '500 25px "Helvetica Neue", Helvetica, Arial, sans-serif'; x.fillText(`SAMPLE SET · ${N} CANDIDATE${N === 1 ? '' : 'S'}`, 22, 96);
    x.fillText('INSULIN FORMULATION', 22, 130); x.font = '700 23px "Helvetica Neue", Helvetica, Arial, sans-serif'; x.fillStyle = paper ? '#b3261e' : '#ff8178'; x.fillText('SIMULATION ONLY', 22, 172); x.fillText('NOT FLIGHT HARDWARE', 22, 202);
    x.fillStyle = ink; let s = 4711; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 14; i++) for (let j = 0; j < 14; j++) if (i === 0 || j === 13 || rnd() > .5) x.fillRect(22 + i * 10, 226 + j * 10, 10, 10);
    x.font = '500 20px "SF Mono", Menlo, Consolas, monospace'; x.fillText('S/N 0001', 190, 262); x.fillText('REV A', 190, 292); x.fillText('2R ISO 8362', 190, 322); x.strokeStyle = '#aaa79f'; x.lineWidth = 3; x.strokeRect(2, 2, 416, 376);
    return c;
  }
  function buildRack() { // 數量變了就重做一條：孔、暗影、橡膠墊、編號、識別標籤都跟著
    for (const o of rackParts) { group.remove(o); o.geometry.dispose(); if (o.material.map && o.material !== shadeMat) { o.material.map.dispose(); o.material.dispose(); } }
    rackParts = []; shades.length = 0;
    const put = o => { group.add(o); rackParts.push(o); return o; };
    const top = outline(L, D, 3 * MM); for (let i = 0; i < N; i++) top.holes.push(ring(slotX(i), 0, HOLE)); top.holes.push(ring(L / 2 - 7 * MM, 0, 3.2 * MM));
    const base = outline(L, D, 3 * MM); base.holes.push(ring(L / 2 - 7 * MM, 0, 3.2 * MM));
    put(solid(top, H - FLOOR + 1.5 * MM, FLOOR - 1.5 * MM)); put(solid(base, FLOOR, 0)); // 上面那塊往下多插 1.5 毫米：兩塊的倒角都藏在對方裡面，正面看起來是一整塊，沒有接縫
    const shadeGeo = new T.RingGeometry(HOLE, 12.5 * MM, 40).rotateX(-Math.PI / 2);
    for (let i = 0; i < N; i++) { const r = put(new T.Mesh(shadeGeo, shadeMat)); r.position.set(slotX(i), H + .02 * MM, 0); r.userData.slot = i; r.renderOrder = -1; shades.push(r); }
    { // 正面刻的位置編號（雷射刻字：比鋁的表面暗一點）
      const w = 200 * N + 160, c = Object.assign(document.createElement('canvas'), { width: w, height: 110 }), x = c.getContext('2d'); x.fillStyle = 'rgba(255,255,255,.8)'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.font = '600 52px "Helvetica Neue", Helvetica, Arial, sans-serif'; for (let i = 0; i < N; i++) x.fillText(String(i + 1).padStart(2, '0'), 180 + i * 200, 58);
      const p = put(decal(c, HOLES * .82, HOLES * .82 * 110 / w)); p.scale.x = 1 / .82; p.position.set(X0, H / 2 + .25 * MM, D / 2 + .52 * MM); digits = p.material; digits.color.set(skin.ink); // 字畫成白的，顏色由材質乘上去：黑色的座用淺色字
    }
    { // 每個孔口一圈橡膠墊：瓶子靠它夾住，失重時才不會自己飄出來。座的兩頭各兩顆內六角螺絲
      const pad = new T.TorusGeometry(8.45 * MM, .62 * MM, 10, 48).rotateX(Math.PI / 2), head = lathe([[2.6, -.4], [2.6, .12], [2.35, .35], [0, .35]], 28), hex = new T.CylinderGeometry(1.3 * MM, 1.3 * MM, .1 * MM, 6);
      for (let i = 0; i < N; i++) { const o = put(new T.Mesh(pad, M.rubber)); o.position.set(slotX(i), H + .1 * MM, 0); o.castShadow = o.receiveShadow = true; }
      for (const x of [-L / 2 + 4.6 * MM, X0 + HOLES / 2 - 4.6 * MM]) for (const z of [-8 * MM, 8 * MM]) { const a = put(new T.Mesh(head, M.screw)), b2 = put(new T.Mesh(hex, M.socket)); a.position.set(x, H, z); b2.position.set(x, H + .32 * MM, z); a.castShadow = a.receiveShadow = true; }
    }
    { const w = 21 * MM, p = put(decal(plateTexture(skin), w, w * 380 / 420)); p.rotation.x = -Math.PI / 2; p.position.set(L / 2 - 23.5 * MM, H + .03 * MM, 0); plate = p.material; }
  }
  // 艙內的固定方式：樣品座不是浮在走道中間，是鎖在一張工作板上；板子底下是可調角度的球型接頭，接頭接一支斜向艙壁的支臂，支臂末端夾在艙壁的座軌上。
  // 太空站裡的工作板（MWA）就是這樣架的：板面伸到人面前，固定端在艙壁。這張照片的鏡頭站在走道中間，離兩側艙壁各約一公尺，所以支臂的末端在畫面外。
  // 球跟著樣品座轉（調板面角度），支臂與夾座不動（hold() 每一幀把它轉回來）
  const PIVOT = 25 * MM, mount = new T.Group(); group.add(mount);
  {
    const black = worn(new T.MeshStandardMaterial({ color: 0x2c2d30, metalness: 0, roughness: .4, envMapIntensity: 1.3 }), 1.3, .45), steel = worn(new T.MeshStandardMaterial({ color: 0xc3c7cb, metalness: 1, roughness: .16 }), .8);
    const put = (g, m, to, x = 0, y = 0, z = 0) => { const o = new T.Mesh(g, m); o.position.set(x * MM, y * MM, z * MM); o.castShadow = o.receiveShadow = true; to.add(o); return o; }, tube = (r, r2, h) => new T.CylinderGeometry(r * MM, r2 * MM, h * MM, 40);
    const ball = new T.Group(), foot = new T.Group(); mount.add(ball, foot); mount.position.y = -PIVOT; mount.userData.foot = foot;
    { // 工作板：照太空站上的工作板（MWA）做。鋁板上鋪兩條魔鬼氈的毛面、挖兩條座軌（夾座扣進去，東西就能固定在板面上任一處）、四角各一個繫帶掛點（失重時每樣東西都要綁著）。樣品座鎖在中間
      const deck = worn(new T.MeshStandardMaterial({ color: 0xb4b8bc, metalness: 1, roughness: .38, envMapIntensity: 1.1 }), 1.55, .55); // 用過的痕跡比別的零件重：工作板是手天天扶著、東西天天在上面推的那一面
      const floor = worn(new T.MeshStandardMaterial({ color: 0x17191b, metalness: .5, roughness: .58 }), 1); // 座軌槽底
      const slot = (cz, len) => { // 座軌的槽：一條長圓，每 TRACK_P 毫米鼓出一個圓孔，兩頭收成半圓。shape 的 y 轉過來是 −z，兩條座軌左右對稱，正負不用管
        const r = TRACK_W / 2 * MM, R = TRACK_R * MM, half = len / 2 - R, n = Math.max(1, Math.round(len / (TRACK_P * MM))), step = 2 * half / n, M = Math.min(520, Math.max(60, Math.round(len / MM))); // 大約一毫米取一點：圓孔的邊看不出是折線
        const studs = Array.from({ length: n + 1 }, (_, i) => -half + i * step), wall = X => { let y = Math.abs(X) <= half ? r : 0; for (const k of studs) { const d = X - k; if (Math.abs(d) < R) y = Math.max(y, Math.sqrt(R * R - d * d)); } return y; };
        const up = [], down = []; for (let i = 0; i <= M; i++) { const X = -half - R + len * i / M, y = wall(X); up.push(new T.Vector2(X, cz + y)); if (i && i < M) down.unshift(new T.Vector2(X, cz - y)); } // 兩頭 y＝0，上下兩條邊自己接起來
        return new T.Path([...up, ...down]);
      };
      let parts = [], wide = 0;
      const skinPlate = decal(benchTexture(), 1, SKIN_D * MM), tagPlate = decal(benchTag(), 34 * MM, 10 * MM);
      for (const o of [skinPlate, tagPlate]) { o.rotation.x = -Math.PI / 2; o.position.y = 25.56 * MM; ball.add(o); } // 板面在 25.5 毫米高：6 毫米厚，上下各再加 .5 毫米的倒角
      skinPlate.material.map.wrapS = T.RepeatWrapping; tagPlate.position.z = 60 * MM;
      const tethers = [-1, 1].flatMap(sz => [-1, 1].map(sx => { const g = new T.Group(); g.position.z = sz * 61 * MM; g.userData.sx = sx; ball.add(g); // 繫帶掛點：一個矮座加一個吊環
        put(tube(3.6, 4.3, 6), steel, g, 0, 27.3); put(new T.TorusGeometry(5.2 * MM, 1.15 * MM, 8, 26).rotateY(Math.PI / 2), steel, g, 0, 33.4); return g; }));
      fitBench = w => { // 板子比樣品座長 90 毫米，所以候選配方一多就重做一塊，不是把同一塊拉長：座軌的圓孔、倒角、板面的紋路都照毫米走
        if (w === wide) return; wide = w;
        for (const o of parts) { ball.remove(o); o.geometry.dispose(); } parts = [];
        const face = outline(w, BENCH_D * MM, 8 * MM); for (const z of TRACK) face.holes.push(slot(z * MM, w - 32 * MM));
        parts.push(put(new T.ExtrudeGeometry(face, { ...ex, depth: 6 * MM }).rotateX(-Math.PI / 2), deck, ball, 0, 19));
        for (const z of TRACK) { // 座軌的本體：深色陽極處理，埋在鋁板裡，只有從槽口看得到。面壓在板面下 1.2 毫米就好——挖深了，從這個角度看進去是被照亮的對側槽壁（比板面還亮），凹槽反而看不出是凹的
          parts.push(put(new T.BoxGeometry(w - 26 * MM, 2.6 * MM, 25 * MM), floor, ball, 0, 21.1, z));
          for (const s of [-1, 1]) parts.push(put(new T.BoxGeometry(w - 26 * MM, 2.6 * MM, 12.5 * MM), floor, ball, 0, 23, z + s * 7.95)); // 兩側各一塊，中間留 3.4 毫米：那一道更深、看過去全是暗的，就是銷子卡進去的溝
        }
        skinPlate.scale.x = w - 10 * MM; skinPlate.material.map.repeat.x = (w - 10 * MM) / (SKIN_MM * MM); // 貼圖四邊各往裡縮 5 毫米：縮得剛好躲進板子的圓角裡，不然會露出貼圖的方角
        tagPlate.position.x = w / 2 - 42 * MM; for (const g of tethers) g.position.x = g.userData.sx * (w / 2 - 14 * MM);
      };
      fitBench(300 * MM);
    }
    put(new T.ExtrudeGeometry(outline(46 * MM, 21 * MM, 3 * MM), { ...ex, depth: 4 * MM }).rotateX(-Math.PI / 2), black, ball, 0, 15); // 板子底下的夾板
    put(tube(5.5, 5.5, 10), black, ball, 0, 12); put(new T.SphereGeometry(10.4 * MM, 40, 28), steel, ball);
    put(lathe([[0, -34], [11, -34], [14.4, -33], [15, -32], [15, -24.4], [14.4, -24], [14.4, -23], [15, -22.6], [15, 1.4], [14.2, 2.6], [11, 3], [10, 2.4], [10, -2]], 56), black, foot);
    { // 杯座上緣的角度刻度（淺灰的雷射刻字）
      const c = Object.assign(document.createElement('canvas'), { width: 2048, height: 128 }), x = c.getContext('2d'); x.fillStyle = '#fff'; x.textAlign = 'center'; x.font = '600 44px "Helvetica Neue", Helvetica, Arial, sans-serif';
      for (let i = 0; i < 72; i++) { const X = (i + .5) * 2048 / 72; x.fillRect(X - 1.5, 0, 3, i % 6 ? (i % 3 ? 22 : 34) : 48); if (i % 6 === 0) x.fillText(String(i * 5), X, 98); }
      const t = new T.CanvasTexture(c); t.anisotropy = 8; const m = put(new T.CylinderGeometry(15.03 * MM, 15.03 * MM, 5.9 * MM, 56, 1, true), keep(new T.MeshStandardMaterial({ color: 0xb9bcc0, alphaMap: t, transparent: true, opacity: .8, roughness: .7, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })), foot, 0, -3.4); m.castShadow = false; m.renderOrder = -1;
    }
    put(tube(3, 3, 14).rotateZ(Math.PI / 2), steel, foot, 20, -13); put(new T.CylinderGeometry(9 * MM, 9 * MM, 11 * MM, 14).rotateZ(Math.PI / 2), M.rubber, foot, 30, -13); put(tube(6.4, 6.4, 1.2).rotateZ(Math.PI / 2), steel, foot, 36, -13); // 鎖緊的旋鈕
    put(tube(9.5, 9.5, 12), M.rubber, foot, 0, -41); // 膠套
    { // 支臂：從接頭斜斜伸向艙壁（往鏡頭的後下方），末端是夾在座軌上的夾座。這一段大半在畫面外
      const arm = new T.Group(); arm.position.y = -46 * MM; arm.rotation.x = 40 * Math.PI / 180; foot.add(arm);
      put(tube(7.5, 7.5, 540), black, arm, 0, -270); put(tube(10.5, 10.5, 26), black, arm, 0, -8); // 支臂與接頭的套管
      const grip = new T.Group(); grip.position.y = -540 * MM; grip.rotation.x = -40 * Math.PI / 180; arm.add(grip);
      put(new T.BoxGeometry(76 * MM, 20 * MM, 46 * MM), black, grip, 0, -10); for (const z of [-15, 15]) put(tube(5, 5, 18), steel, grip, 0, -27, z); // 座軌上的兩顆定位銷
    }
  }
  // 繫繩：在太空站外面，每樣東西都要綁著。2 毫米的鋼索穿過座右端的孔，往太空站那一邊拉出畫面，只在艙外出現
  // ponytail: 繩子跟著座一起擺，沒有另外算它怎麼晃、傳多少熱；長度只要比鏡頭能拉到的最遠處長就好
  const rope = new T.Group(); rope.visible = false; group.add(rope);
  {
    const c = Object.assign(document.createElement('canvas'), { width: 32, height: 32 }), x = c.getContext('2d'), t = new T.CanvasTexture(c); x.fillStyle = '#fff'; x.fillRect(0, 0, 32, 32); x.strokeStyle = '#4a4a4a'; x.lineWidth = 5; for (let i = -32; i <= 32; i += 16) { x.beginPath(); x.moveTo(i, 32); x.lineTo(i + 32, 0); x.stroke(); }
    t.wrapS = t.wrapT = T.RepeatWrapping; t.colorSpace = T.SRGBColorSpace; t.anisotropy = 4; const wire = new T.MeshStandardMaterial({ color: 0xc9cdd1, metalness: .9, roughness: .42, map: t, transparent: true }), E = L / 2, Y = H / 2;
    wire.onBeforeCompile = s => { s.fragmentShader = s.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  gl_FragColor.a *= smoothstep(2.8, .9, length(vViewPosition));'); }; keep(wire); // 離鏡頭一兩公尺以後就沒對到焦，2 毫米的線會糊到看不見：直接讓它淡出，從哪個角度看都不會看到斷頭
    const add = (g, m, len) => { if (len) for (let i = 0, uv = g.attributes.uv; i < uv.count; i++) uv.setXY(i, uv.getX(i) * len / (5 * MM), uv.getY(i) * 2); const o = new T.Mesh(g, m); o.castShadow = o.receiveShadow = true; o.renderOrder = -1; rope.add(o); return o; }; // 絞線的花紋每 5 毫米一圈；比玻璃先畫
    const loop = add(new T.TorusGeometry(10 * MM, 1 * MM, 8, 56), wire, 63 * MM); loop.scale.y = .9; loop.position.set(E + 3 * MM, Y, 0); // 穿過孔、繞過座的右端
    add(new T.CylinderGeometry(2.1 * MM, 2.1 * MM, 12 * MM, 20).rotateZ(Math.PI / 2), M.crimp).position.set(E + 18.5 * MM, Y, 0); // 壓接套管
    const path = new T.CatmullRomCurve3([[24, 0, 0], [60, -2, -2], [130, -22, -14], [260, -76, -52], [500, -180, -140], [950, -370, -300], [1800, -720, -600], [3200, -1300, -1080]].map(([a, b, d]) => new T.Vector3(E + a * MM, Y + b * MM, d * MM)));
    add(new T.TubeGeometry(path, 320, 1 * MM, 8), wire, path.getLength());
  }
  const WHOLE = new T.Sphere(new T.Vector3(0, 17.5 * MM, 0), 21 * MM);
  // 瓶子都是同一種藥水瓶，一個候選配方一瓶。氣泡停的位置做三種輪著用：每瓶都一模一樣會看得出是複製的，但一瓶一種材質要編譯十幾份著色器
  const VARIANTS = [0, 1, 2].map(k => {
    let s = k * 7919 + 101; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const look = { ...LOOK.solution, gas: LOOK.solution.gas.map(g => g.map((v, j) => j < 3 ? v + (rnd() - .5) * (j === 1 ? 3.4 : 2.2) : v)) };
    return { look, liq: liquid(look), ice: icy(look), bubbles: look.gas.map((g, i) => gasShape(g, i)) };
  });
  const HIT = new T.CylinderGeometry(9 * MM, 9 * MM, 40 * MM, 8), HITM = new T.MeshBasicMaterial({ visible: false });
  function makeVial(i) { // 透明的東西照加進來的先後疊：後壁、液面、內壁、外壁；瓶子之間由遠到近。three.js 是拿每個零件的中心比遠近，同一瓶的零件要共用同一個中心（WHOLE）
    const vr = VARIANTS[i % VARIANTS.length], v = new T.Group(), add = (g, m) => { const o = new T.Mesh(g, m); o.boundingSphere = WHOLE; v.add(o); return o; };
    add(GEO.glass, M.shell); add(GEO.liquid, vr.liq); vr.bubbles.forEach(g => add(g, M.surface));
    const block = add(GEO.liquid, vr.ice); block.scale.x = block.scale.z = .994; block.visible = false; block.castShadow = block.receiveShadow = true; ice.push({ block, m: vr.ice });
    add(GEO.stopper, M.stopper); add(GEO.inner, M.inner);
    labels.push({ m: add(GEO.label, keep(new T.MeshStandardMaterial({ map: labelTexture(tagOf(i), i + 1, N, skin), roughness: .58 }))).material, i });
    add(GEO.glass, M.glass); add(GEO.crimp, M.crimp); const cap = add(GEO.flip, keep(new T.MeshStandardMaterial({ color: capColour(i), roughness: .42 })));
    v.userData.cap = cap.material; v.rotation.y = (i * 0.37 % 1 - .5) * .5; group.add(v); vials.push(v);
    v.traverse(o => { if (o.isMesh && !o.material.transparent) o.castShadow = o.receiveShadow = true; });
    const back = add(GEO.label, M.back); back.scale.x = back.scale.z = 7.88 / 8.06; add(GEO.pocket, M.pocket); // 液體是整面後壁把背景映上去，標籤的背面要放在它前面才看得到；不收影子：水是透明的，光照得進去
    const hit = new T.Mesh(HIT, HITM); hit.userData.cand = i; group.add(hit); proxies.push(hit);
  }
  const relabel = () => { for (const { m, i } of labels) { if (i >= N) continue; m.map.dispose(); m.map = labelTexture(tagOf(i), i + 1, N, skin); m.metalness = skin.paper ? 0 : skin.metal; m.roughness = skin.paper ? .58 : skin.rough; } };
  return {
    group, vials, proxies, slotX, get size() { return { L, D, H: 38 * MM }; },
    /** 架上放哪幾瓶：一個候選配方一瓶（list＝[{ text, sub }]，標籤上的字）。數量變了就重做一條座 */
    setSamples(list) {
      const key = list.map(t => `${t.text}|${t.sub}`).join('\n'); if (key === tagKey) return; tagKey = key; // 名字與數量都沒變就不用重做
      tags = list.slice(0, MAXN); dims(Math.max(1, Math.min(tags.length, MAXN)));
      while (vials.length < N) makeVial(vials.length);
      vials.forEach((v, i) => { const on = i < N; v.visible = on; proxies[i].visible = on; if (on) { v.position.set(slotX(i), FLOOR, 0); proxies[i].position.set(slotX(i), 20 * MM, 0); } nearby.nTop.value[i] = on ? 0 : -1; });
      nearby.nN.value = N; nearby.nX0.value = slotX(0) * 1e3; nearby.nHalf.value = L / 2 * 1e3; // 著色器那邊的單位是毫米
      buildRack(); relabel(); fitBench(L + .09); film.forget(group); // 工作板比座長 90 毫米
    },
    /** 結冰了幾成（0～1）。熱模型算的是水溶液；間甲酚跟著一起變白，甘油會過冷、不畫成固體 */
    frost(k) { const on = k > 0; ice.forEach(({ block, m }, i) => { if (i < N && nearby.nTop.value[i] >= 0) nearby.nTop.value[i] = on ? 26 : 0; block.visible = on && i < N; m.userData.grow.value = .4 + .6 * k; }); },
    /** 外表材質（data/finishes.json 的代號）：樣品座與標籤換成那一種的樣子；null＝艙內原本的樣子 */
    finish(id) {
      rope.visible = id != null; mount.visible = id == null;
      const f = FINISH[id] ?? FINISH.bare; if (f === skin) return; skin = f; M.rack.color.set(f.color); M.rack.metalness = f.metal; M.rack.roughness = f.rough; digits.color.set(f.mark ?? f.ink); M.back.color.set(f.paper ?? f.color); nearby.nTag.value.set(f.paper ?? f.color); nearby.nRack.value.set(f.color); M.pocket.color.set(f.color).multiplyScalar(.6); // 凹槽裡照到的光比較少
      relabel();
      plate.map.dispose(); plate.map = new T.CanvasTexture(plateTexture(f)); plate.map.colorSpace = T.SRGBColorSpace; plate.map.anisotropy = 8; plate.metalness = f.paper ? 0 : f.metal; plate.roughness = f.paper ? .58 : f.rough;
    },
    /** 艙內：樣品座繞著雲台的球轉。ball＝球心的位置，turn＝樣品座的朝向，still＝雲台下半部的朝向（不動的那一半） */
    hold(ball, turn, still) { group.quaternion.copy(turn); group.position.set(0, PIVOT, 0).applyQuaternion(turn).add(ball); mount.userData.foot.quaternion.copy(turn).invert().multiply(still); }, PIVOT,
    /** 每一幀叫一次：瓶子在畫面上有多大，液體的「透鏡」就多強 */
    update(camera, at) { group.updateMatrixWorld(); camera.updateMatrixWorld(); nearby.toRack.value.copy(group.matrixWorld).invert().multiply(camera.matrixWorld); const px = 7 * MM / Math.max(.05, camera.position.distanceTo(at)) * film.res.value.y / 2 * camera.projectionMatrix.elements[5]; lens.value.set(1.7 * px / film.res.value.x, 1.7 * px / film.res.value.y); },
  };
}

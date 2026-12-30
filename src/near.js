// 往下看時，太空站正下方那一帶的地球：全球貼圖一格約 5 公里，不夠細，所以另外備了切成小塊的細圖（1.2 公里一格，白天的雲與地面、雲的高度、夜裡的燈各一套，dev/make-near.py 做的）。不用更細的：對焦在半公尺的樣品時，地面上一個點會散成直徑約 4 公里的圓；0.6 公里一格的試過，看不出差別。
// 太空站飛到哪裡，就載入那裡的幾塊，拼成一張跟著走的正方形貼圖；還沒載好、或快轉得太快來不及載的時候，box.w 是 0，畫面用原本的全球貼圖。
import * as T from 'three';

const mod = (a, n) => ((a % n) + n) % n;

/** url(列, 欄)：小塊的網址；deg、px：一塊幾度、畫成幾個像素（可以比原圖小，手機用一半）；rows：有幾列；top：第 0 列的北緣（度）；size：拼出來的貼圖邊長（像素） */
export function createNear({ url, deg, px, rows, top, size = 1024 }) {
  const k = px / deg, W = 360 * k, H = 180 * k, cols = 360 / deg, y0 = (90 - top) * k, tiles = new Map(); // k：一度幾個像素
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size }), g = canvas.getContext('2d'), map = new T.CanvasTexture(canvas), box = new T.Vector4(0, 0, W / size, 0);
  Object.assign(map, { colorSpace: T.NoColorSpace, minFilter: T.LinearMipmapLinearFilter });
  let cx = NaN, cy = NaN, dirty = false, turn = 0;
  const get = (r, c) => { // 那一塊的圖；沒有就開始載，載好了下一格再拼進去
    const key = r * 100 + c; let t = tiles.get(key);
    if (!t) { tiles.set(key, t = { img: null, turn }); fetch(url(r, c)).then(q => q.ok ? q.blob() : Promise.reject()).then(b => createImageBitmap(b, { resizeWidth: px, resizeHeight: px, resizeQuality: 'high' })).then(i => { t.img = i; dirty = true; }, () => { setTimeout(() => tiles.delete(key), 5000); }); } // 用 createImageBitmap：在背景解碼，而且解好的圖一直留著；用 <img> 的話，瀏覽器會在要畫的那一刻重新解碼，快轉時每隔幾秒頓一下。載入失敗：5 秒後再試
    t.turn = turn; return t;
  };
  /** 跟 (x, y) 為中心、半邊長 half 的方框有重疊的每一塊：f(那一塊, 左上角離方框中心幾個像素) */
  const each = (x, y, half, f) => {
    for (let c = Math.floor((x - half) / px); c * px < x + half; c++) for (let r = Math.max(0, Math.floor((y - half - y0) / px)); r < rows && r * px + y0 < y + half; r++) f(get(r, mod(c, cols)), c * px - x, r * px + y0 - y);
  };
  return {
    map: { value: map }, box: { value: box }, // box：貼圖中心在全球圖的哪裡（0–1）、全球圖是它的幾倍大、淡入到幾成
    /** 太空站在哪裡（度）、真的過了幾秒、要不要用（快轉太快時不用） */
    update(lat, lon, real, use = true) {
      if (!use) { box.w = Math.max(0, box.w - real / .2); return; }
      const x = (lon + 180) * k, y = (90 - lat) * k, dx = mod(x - cx + W / 2, W) - W / 2, far = Math.max(Math.abs(dx), Math.abs(y - cy));
      if (!(far < size * .12)) { if (!(far < size * .3)) box.w = 0; cx = Math.round(x); cy = Math.round(y); dirty = true; turn++; } // 中心對齊到整格，換中心時畫面才不會抖一下。一次跳很遠：先退回全球貼圖
      if (dirty) {
        dirty = false; g.clearRect(0, 0, size, size); each(cx, cy, size / 2, (t, a, b) => { if (t.img) g.drawImage(t.img, size / 2 + a, size / 2 + b, px, px); });
        map.needsUpdate = true; box.x = mod(cx / W, 1); box.y = 1 - cy / H;
        for (const [key, t] of tiles) if (t.turn < turn - 1) tiles.delete(key); // 飛過的就丟掉，一塊解開來有 16 MB
      }
      let ok = true; each(x, y, size * .3, t => { ok &&= !!t.img; }); box.w = ok ? Math.min(1, box.w + real / .4) : Math.max(0, box.w - real / .4);
    },
  };
}

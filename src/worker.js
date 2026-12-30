// 在背景執行緒算測試計畫，畫面才不會卡住。只收資料與設計、只回結果。init 的 trip（data/trip.json）可以不給：沒給的話，有 returnTrip 的計畫會丟錯。
import { loadProduct } from './assay.js';
import { loadEnv } from './env.js';
import { loadFinishes, loadTrip, loadRide, simulate } from './plan.js';
import { slim } from './lab.js';

let ctx = null;
const products = new Map(); // 候選配方：代號 → load 過的 product。沒指定就用原廠那一份
const envs = new Map(); // 位置：代號 → load 過的環境（站內平均蓋上那個位置自己的值）。每個位置只 load 一次
onmessage = ({ data }) => {
  if (data.init) { try { ctx = { product: loadProduct(data.init.product), env: loadEnv(data.init.env), finishes: loadFinishes(data.init.finishes), trip: data.init.trip ? loadTrip(data.init.trip) : null, ride: data.init.ride ? loadRide(data.init.ride) : null }; products.clear(); envs.clear(); } catch (err) { postMessage({ fatal: String(err?.message ?? err) }); } return; } // 換了一份環境資料：各位置的環境是從舊的那份蓋出來的，一起丟掉，主程式會再送
  if (data.addProduct) { try { products.set(data.addProduct.id, loadProduct(data.addProduct.json)); } catch (err) { postMessage({ id: data.id ?? null, error: String(err?.message ?? err) }); } return; }
  if (data.addEnv) { try { envs.set(data.addEnv.key, loadEnv(data.addEnv.json)); } catch (err) { postMessage({ id: data.id ?? null, error: String(err?.message ?? err) }); } return; }
  try {
    if (data.envKey != null && !envs.has(data.envKey)) throw new Error(`沒有「${data.envKey}」這個位置的環境：不拿站內平均頂替`);
    const env = data.envKey != null ? envs.get(data.envKey) : ctx.env;
    if (data.productId != null && !products.has(data.productId)) throw new Error(`沒有「${data.productId}」這個配方：不拿原廠的頂替`); // 頂替會算出原廠的數字卻標成候選配方
    const r = simulate({ ...ctx, env, product: data.productId != null ? products.get(data.productId) : ctx.product, plan: data.plan });
    postMessage({ id: data.id, result: data.slim ? slim(r) : r }); // slim：實驗室一次跑幾百個，只送回要用的那幾樣
  } catch (err) { postMessage({ id: data.id, error: String(err?.message ?? err) }); }
};

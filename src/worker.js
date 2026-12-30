// 在背景執行緒算測試計畫，畫面才不會卡住。只收資料與設計、只回結果。
import { loadProduct } from './assay.js';
import { loadEnv } from './env.js';
import { loadFinishes, simulate } from './plan.js';

let ctx = null;
const products = new Map(); // 候選配方：代號 → load 過的 product。沒指定就用原廠那一份
onmessage = ({ data }) => {
  if (data.init) { try { ctx = { product: loadProduct(data.init.product), env: loadEnv(data.init.env), finishes: loadFinishes(data.init.finishes) }; products.clear(); } catch (err) { postMessage({ fatal: String(err?.message ?? err) }); } return; }
  if (data.addProduct) { try { products.set(data.addProduct.id, loadProduct(data.addProduct.json)); } catch (err) { postMessage({ id: data.id ?? null, error: String(err?.message ?? err) }); } return; }
  try { postMessage({ id: data.id, result: simulate({ ...ctx, product: data.productId ? products.get(data.productId) ?? ctx.product : ctx.product, plan: data.plan }) }); } catch (err) { postMessage({ id: data.id, error: String(err?.message ?? err) }); }
};

// 很多個實驗同時跑：開幾條背景執行緒，由打開這一頁的那台裝置決定，不是由我們的電腦決定。
// 所有運算都在使用者自己的瀏覽器裡：沒有伺服器，不送到任何人的電腦（Ivan 2026-12-30：「應該是想要模擬那個實驗的那個人的電腦要跑」）。
// 訊息同 worker.js：{init}、{addProduct}、{addEnv} 每一條都要收到；一個實驗＝{plan, productId, envKey}，回 {id, result} 或 {id, error}。

/** 開幾條：裝置的核心數減一（留一核給畫面與 3D），至少 1、最多 8。
 *  ponytail: 上限 8 是記憶體的保守值；手機與舊筆電照核心數自然變少。要更多先在真的手機上量 */
export const lanesFor = (cores = globalThis.navigator?.hardwareConcurrency) => Math.max(1, Math.min(8, (Number.isInteger(cores) && cores > 1 ? cores : 2) - 1));

/** make：開一條背景執行緒的函式；setup：每一條開工前都要先收到的訊息；size：預設照這台裝置的核心數 */
export function createPool(make, setup = [], size = lanesFor(globalThis.navigator?.hardwareConcurrency)) {
  const lanes = [], queue = []; let seq = 0, dead = null;
  const fail = why => { dead = new Error(why); for (const l of lanes) { l.job?.reject(dead); l.job = null; } for (const j of queue.splice(0)) j.reject(dead); };
  const pump = () => { for (const l of lanes) { if (l.job || !queue.length) continue; l.job = queue.shift(); l.w.postMessage({ ...l.job.msg, id: l.job.id }); } };
  for (let i = 0; i < size; i++) {
    const l = { w: make(), job: null };
    l.w.onmessage = ({ data }) => { if (data.fatal) return fail(data.fatal); const j = l.job; if (!j || data.id !== j.id) return; l.job = null; if (data.error) j.reject(new Error(data.error)); else j.resolve(data.result); pump(); };
    l.w.onerror = e => { e.preventDefault?.(); fail(e.message || 'background worker failed'); };
    for (const m of setup) l.w.postMessage(m);
    lanes.push(l);
  }
  return {
    size,
    /** 有一條出錯整池就不能用了（錯誤訊息在這裡）：打開這一頁的人可以重新排，由 lab.js 重開一池 */
    get dead() { return dead; },
    /** 排一個實驗：有空的那一條馬上開始，都在忙就排隊 */
    run: msg => (dead ? Promise.reject(dead) : new Promise((resolve, reject) => { queue.push({ id: ++seq, msg, resolve, reject }); pump(); })),
    /** 每一條都要知道的東西（候選配方、某個位置的環境）：照順序送到每一條，之後排的實驗都看得到 */
    tell(m) { for (const l of lanes) l.w.postMessage(m); },
    /** 還在排隊或正在算的實驗數 */
    get busy() { return queue.length + lanes.filter(l => l.job).length; },
    stop() { for (const l of lanes) l.w.terminate(); fail('stopped'); },
    /** 收攤，但把還沒算完的交出去（正在算的那一個也算沒算完：它的那一條已經收掉了）。給 lab.js 換環境時重開一池用 */
    handover() { const left = [...lanes.filter(l => l.job).map(l => l.job), ...queue].sort((a, b) => a.id - b.id); for (const l of lanes) { l.w.terminate(); l.job = null; } queue.length = 0; dead = new Error('handed over'); return left; },
  };
}

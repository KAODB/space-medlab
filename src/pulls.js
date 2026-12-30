// 取樣時間表：一段放多久的測試，第幾天該取樣驗一次。純計算，不碰畫面。
// 頻率照 ICH Q5C（生物藥品的安定性試驗，1995-11-30 Step 4 版）第 6.4 節「Testing Frequency」原文：
//   「When shelf-lives of 1 year or less are proposed, the real-time stability studies should be
//     conducted monthly for the first 3 months and at 3 month intervals thereafter.」
//   「For products with proposed shelf-lives of greater than 1 year, the studies should be conducted
//     every 3 months during the first year of storage, every 6 months during the second year, and
//     annually thereafter.」
// 這裡一個月當 30 天（指引寫的是日曆月，排程表上寫整數天比較好對），一年當 365 天。
// 兩條規則都從第 0 天開始（出發前先驗一次），最後一天沒有排到就補上去。

const MONTH_DAYS = 30, YEAR_DAYS = 365;

// 月數 → 天數
const dayOf = months => Math.round(months * MONTH_DAYS);

function monthsFor(days) {
  if (days < MONTH_DAYS) return [];                                     // 不到一個月：指引的頻率涵蓋不到，只排開始與結束（剛好 30 天＝一個月，走下面那一條）
  const out = [];
  if (days <= YEAR_DAYS) {                                              // 一年以內：前 3 個月每月一次，之後每 3 個月一次
    for (const m of [1, 2, 3]) out.push(m);
    for (let m = 6; dayOf(m) <= days; m += 3) out.push(m);
  } else {                                                              // 超過一年：第一年每 3 個月，第二年每 6 個月，之後每年
    for (let m = 3; m <= 12; m += 3) out.push(m);
    for (let m = 18; m <= 24; m += 6) if (dayOf(m) <= days) out.push(m);
    for (let m = 36; dayOf(m) <= days; m += 12) out.push(m);
  }
  return out.filter(m => dayOf(m) <= days);
}

/**
 * 排一份取樣時間表。
 * @param {number} days 這次放多久（天，1～1095）
 * @returns {{days: number[], rule: 'short'|'upToYear'|'overYear', monthDays: number}}
 *          `days` 是取樣日（含第 0 天與最後一天，整數、遞增、不重複）；`rule` 是用了哪一條。
 */
export function schedule(days) {
  if (!Number.isFinite(days) || days < 1) throw new Error(`放幾天要是 1 以上的數字，收到 ${days}`);
  const d = Math.round(days);
  const rule = d < MONTH_DAYS ? 'short' : d <= YEAR_DAYS ? 'upToYear' : 'overYear';   // 剛好 30 天就是一個月（這支檔自己的定義），不算「不到一個月」
  const list = [0, ...monthsFor(d).map(dayOf), d];
  return Object.freeze({ days: Object.freeze([...new Set(list)].sort((a, b) => a - b)), rule, monthDays: MONTH_DAYS });
}

/** 時間表上每一天的日期（UTC 的 yyyy-mm-dd）。`startUnixS` 是第 0 天那一刻。 */
export const dateOf = (startUnixS, day) => new Date((startUnixS + day * 86400) * 1000).toISOString().slice(0, 10);

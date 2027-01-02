// 報告上的證據等級，照「這個數字靠的是誰的數據」給。
//
// 引擎（assay.js，禁改）只要算得出數字就把那一軸標「算」。自配配方走單點速率（ownRate）或類別先驗（prior）時，
// 速率或活化能是借同類文獻的：配方自己的溫度格早就降成「理」（mix.js 的 cells），報告卻寫「算出來的」——
// 說明寫一套、等級寫另一套（2027-01-02 驗收 D6）。這裡把兩邊對齊：溫度那一軸、以及吃了溫度那一軸的剩餘含量，
// 借來的就標「理」。兩點實測、整張試驗表、原廠資料都不動。畫面、終點表、CLI 三處共用這一份。
const freeze = Object.freeze;
const BORROWED = new Set(['ownRate', 'prior']);
const FOLLOWS_HEAT = new Set(['temperature', 'assay']);

export const BORROWED_WHY = freeze({
  zh: '數字算得出來，但速率或活化能是借同類文獻的，不是這個藥自己量的：所以標成「只有原理」，不是「算出來的」。',
  en: 'A number can be calculated, but the rate or activation energy is borrowed from the class literature rather than measured on this drug, so it is graded principle only, not calculated.',
});

/** built＝buildMix 的回傳值（原廠與胰島素變體傳 null 或沒有 stabilityFrom 的物件）；id＝軸代號或 'assay' */
export const borrowedGrade = (built, id) => BORROWED.has(built?.stabilityFrom) && FOLLOWS_HEAT.has(id);
export const honestGrade = (built, id, grade) => (grade === '算' && borrowedGrade(built, id) ? '理' : grade);

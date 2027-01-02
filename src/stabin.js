// 安定性試驗表帶進來：一張 CSV／tab 分隔的表（幾個溫度 × 幾個時間點）→ fit.js 吃得下的量測點。
// 只解析文字，不連網、不碰畫面、不讀檔：文字由呼叫端傳進來。欄名認法與整體寫法照 src/tlog.js。
//
// 為什麼要有這一支：客戶手上最值錢的那張表就是 ICH 安定性試驗的原始表，
// 通常是「溫度／時間／剩餘含量」三欄幾十列。要他們把那張表壓成四個數字才填得進來，等於叫他們把自己的資料丟掉。
//
// 認得的欄：溫度（°C 或 °F）、時間（天／週／月）、剩餘 % 或損失 %、批號。
// 一整列讀不懂就跳過並記一筆 issue，不會默默吞掉；整張表讀不出兩筆以上就 throw，不回一個空的結果假裝成功。

import { splitCsvLine } from './intake.js';

const MAX_ROWS = 2000;   // 一張安定性表最多 2000 列：再多就不是人填的表了
const MAX_PCT = 110;     // 跟 fit.js 同一個上限：量測值容許超過 100 一點（分析本身的誤差）
const C_RANGE = [-200, 200];
const MAX_DAYS = 3650;   // 十年：安定性試驗不會比這更長

const bi = (zh, en) => ({ zh, en });
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const norm = s => String(s ?? '').replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
const fail = issues => { const e = new Error(issues.map(x => x.zh).join('；')); e.issues = issues; throw e; };
const num = cell => { const s = String(cell ?? '').replace(/,/g, '').replace(/%/g, '').trim(); return s === '' ? null : Number(s); };

const TEMP_C_COLS = ['溫度', '攝氏', '儲存溫度', '保存溫度', 'temp', 'tempc', 'temperature', 'c', '°c', 'degc', 'deg c', 'celsius', 'storage temperature'];
const TEMP_F_COLS = ['華氏', 'f', '°f', 'degf', 'deg f', 'fahrenheit', 'tempf'];
const TIME_COLS = { // 標頭 → 這一欄的時間是什麼單位
  days: ['天', '天數', '第幾天', '日', '日數', 'day', 'days', 'd', 'elapsed days'],
  weeks: ['週', '周', '週數', '星期', 'week', 'weeks', 'wk', 'wks', 'w'],
  months: ['月', '月數', '個月', '第幾個月', 'month', 'months', 'mo', 'mos', 'm'],
};
const TIME_PLAIN_COLS = ['時間', '時間點', '取樣時間', '時程', 'time', 'timepoint', 'time point', 'interval'];
const REMAIN_COLS = ['剩餘', '剩餘含量', '剩餘百分比', '含量', '殘留', '力價', '效價', 'remaining', 'remaining content', 'assay', 'content', 'potency', 'label claim', 'percent remaining'];
const LOSS_COLS = ['損失', '流失', '掉', '減少', '降解', '衰減', 'loss', 'lost', 'degradation', 'degraded', 'decrease', 'percent loss'];
const BATCH_COLS = ['批號', '批', '批次', '樣品批', 'batch', 'lot', 'batch no', 'lot no'];
const UNIT_HINT = { days: ['天', '日', 'day', 'days', 'd'], weeks: ['週', '周', '星期', 'week', 'weeks', 'wk', 'w'], months: ['月', '個月', 'month', 'months', 'mo', 'm'] };
const PER_DAY = { days: 1, weeks: 7, months: 365.25 / 12 };

/** 同一個標頭的幾種寫法：原樣、把括號連內容拿掉（「溫度（°C）」→「溫度」）、只拿掉符號（「剩餘含量%」→「剩餘含量」） */
const variants = cell => {
  const raw = norm(cell);
  const noUnit = norm(raw.replace(/[（(\[][^)）\]]*[)）\]]/g, ' '));
  const bare = norm(raw.replace(/[()（）[\]%]/g, ' '));
  return [...new Set([raw, noUnit, bare])].filter(s => s !== '');
};
const findCol = (cells, words) => cells.findIndex(c => variants(c).some(v => words.some(w => norm(w) === v)));
/** 括號裡寫的單位：「時間（週）」→ 'weeks' */
const bracketUnit = cell => {
  const m = String(cell ?? '').match(/[（(\[]([^)）\]]*)[)）\]]/);
  if (!m) return null;
  const inside = norm(m[1]);
  for (const [unit, words] of Object.entries(UNIT_HINT)) if (words.some(w => norm(w) === inside)) return unit;
  return null;
};

/**
 * 一張安定性試驗表 → { points, issues, … }。
 * points = [{ tempC, days, remainingPct, batch }]，照溫度、再照時間排好，直接餵給 fit.js 的 fitStability。
 * issues 是讀得懂但要講一聲的事（跳過幾列、時間單位用猜的、超出範圍）；整張表讀不出來才 throw。
 */
export function parseStability(text) {
  // 帶著原始行號走：空白列與註解列被濾掉之後，「第幾行」還要對得回使用者檔案裡的那一行
  const lines = [];
  String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/).forEach((l, i) => {
    const t = l.trim();
    if (t !== '' && !t.startsWith('#')) lines.push({ text: t, line: i + 1 });
  });
  if (!lines.length) fail([bi('檔案是空的', 'the file is empty')]);
  const head = splitCsvLine(lines[0].text);
  const issues = [], note = (zh, en) => { issues.push(bi(zh, en)); };

  let ci = findCol(head, TEMP_C_COLS), degF = false;
  if (ci < 0) { ci = findCol(head, TEMP_F_COLS); degF = ci >= 0; }
  let unit = null, ti = -1;
  for (const [k, words] of Object.entries(TIME_COLS)) { const i = findCol(head, words); if (i >= 0) { unit = k; ti = i; break; } }
  if (ti < 0) {
    const i = findCol(head, TIME_PLAIN_COLS);
    if (i >= 0) {
      ti = i;
      unit = bracketUnit(head[i]);
      if (!unit) { unit = 'days'; note(`時間那一欄（第 ${i + 1} 欄）的標頭是「${head[i]}」，沒寫單位，當成天。不是天的話把標頭改成「天」「週」「月」，或把單位寫進括號，像「時間（週）」。`,
        `The time column (column ${i + 1}) carries no unit and has been read as days. If it is not days, head it "days", "weeks" or "months", or put the unit in brackets, as in "time (weeks)".`); }
    }
  }
  const ri = findCol(head, REMAIN_COLS);
  const li = ri >= 0 ? -1 : findCol(head, LOSS_COLS);
  const bidx = findCol(head, BATCH_COLS);

  const missing = [];
  if (ci < 0) missing.push(bi('溫度', 'temperature'));
  if (ti < 0) missing.push(bi('時間', 'time'));
  if (ri < 0 && li < 0) missing.push(bi('剩餘 % 或損失 %', 'remaining % or loss %'));
  if (missing.length) {
    fail([bi(`第一行要是欄位標頭，缺了這 ${missing.length} 欄：${missing.map(m => m.zh).join('、')}；收到：${head.join('、') || '（空的）'}`,
      `the first row must be a header; it is missing the ${missing.map(m => m.en).join(' and ')} column(s), received: ${head.join(', ') || '(empty)'}`)]);
  }
  const valueKind = ri >= 0 ? 'remaining' : 'loss';
  const vi = ri >= 0 ? ri : li;

  const body = lines.slice(1);
  if (body.length > MAX_ROWS) note(`表有 ${body.length} 列，只讀前 ${MAX_ROWS} 列。`, `The table has ${body.length} rows; only the first ${MAX_ROWS} were read.`);
  const points = [];
  let unreadable = 0, firstBad = null, firstBadRow = null, outOfRange = 0, firstOut = null, firstOutRow = null;
  for (const { text: line, line: lineNo } of body.slice(0, MAX_ROWS)) {
    const cells = splitCsvLine(line);
    const c0 = num(cells[ci]), t0 = num(cells[ti]), v0 = num(cells[vi]);
    if (c0 === null && t0 === null && v0 === null) continue;
    if (!isNum(c0) || !isNum(t0) || !isNum(v0)) { unreadable++; if (firstBad === null) { firstBad = line.slice(0, 40); firstBadRow = lineNo; } continue; }
    const tempC = degF ? (c0 - 32) * 5 / 9 : c0;
    const days = t0 * PER_DAY[unit];
    const remainingPct = valueKind === 'remaining' ? v0 : 100 - v0;
    const ok = tempC >= C_RANGE[0] && tempC <= C_RANGE[1] && days >= 0 && days <= MAX_DAYS && remainingPct > 0 && remainingPct <= MAX_PCT;
    if (!ok) { outOfRange++; if (firstOut === null) { firstOut = line.slice(0, 40); firstOutRow = lineNo; } continue; }
    points.push({ tempC, days, remainingPct, batch: bidx >= 0 && String(cells[bidx] ?? '').trim() !== '' ? String(cells[bidx]).trim() : null });
  }
  if (unreadable) note(`有 ${unreadable} 列的溫度、時間或含量讀不出數字，跳過了（第一列是第 ${firstBadRow} 行：「${firstBad}」）。`,
    `${unreadable} row(s) had no readable number for temperature, time or content and were skipped (the first is line ${firstBadRow}).`);
  if (outOfRange) note(`有 ${outOfRange} 列的數字超出範圍（溫度 ${C_RANGE[0]} 到 ${C_RANGE[1]} °C、時間 0 到 ${MAX_DAYS} 天、剩餘含量大於 0 且不超過 ${MAX_PCT}%），跳過了（第一列是第 ${firstOutRow} 行：「${firstOut}」）。`,
    `${outOfRange} row(s) were out of range (temperature ${C_RANGE[0]} to ${C_RANGE[1]} °C, time 0 to ${MAX_DAYS} days, remaining content above 0 and no more than ${MAX_PCT}%) and were skipped (the first is line ${firstOutRow}).`);
  if (points.length < 2) {
    fail([bi(`至少要兩個讀得懂的量測點，只讀到 ${points.length} 個${unreadable + outOfRange ? `（跳過 ${unreadable + outOfRange} 列）` : ''}`,
      `at least two readable measured points are needed, only ${points.length} found${unreadable + outOfRange ? ` (${unreadable + outOfRange} rows skipped)` : ''}`)]);
  }

  points.sort((a, b) => (a.tempC - b.tempC) || (a.days - b.days));
  const temps = [...new Set(points.map(p => Number(p.tempC.toFixed(9))))].sort((a, b) => a - b);
  const times = [...new Set(points.map(p => Number(p.days.toFixed(9))))];
  if (!points.some(p => p.days > 0)) note('每一列的時間都是 0：沒有時間就算不出速率，這張表擬合不了。',
    'Every row is at time zero: with no elapsed time no rate can be computed and this table cannot be fitted.');
  if (temps.length < 2 && times.length < 2) note('只有一個溫度、一個時間點：擬合不了。',
    'Only one temperature and one time point: this cannot be fitted.');
  if (temps.length < 2) note(`只量了一個溫度（${temps[0]} °C）：活化能估不出來，算出來的速率只適用在這個溫度。`,
    `Only one temperature was measured (${temps[0]} °C): no activation energy can be estimated and the fitted rate applies at that temperature only.`);
  if (degF) note('溫度欄是華氏，已經換算成攝氏。', 'The temperature column is in Fahrenheit and has been converted to Celsius.');
  if (valueKind === 'loss') note('欄位是損失 %，已經換算成剩餘含量（100 − 損失）。', 'The column is a loss percentage and has been converted to remaining content (100 − loss).');

  return Object.freeze({
    points: Object.freeze(points.map(p => Object.freeze(p))),
    issues: Object.freeze(issues.map(i => Object.freeze(i))),
    n: points.length, skipped: unreadable + outOfRange,
    timeUnit: unit, valueKind, degF, hasBatch: bidx >= 0,
    temps: Object.freeze(temps), timePoints: times.length,
  });
}

export const STABIN_LIMITS = Object.freeze({ maxRows: MAX_ROWS, maxPct: MAX_PCT, cRange: Object.freeze([...C_RANGE]), maxDays: MAX_DAYS });

/** 空白範本：照這個填自己的安定性試驗表 */
export const STABILITY_TEMPLATE = [
  '溫度,時間（月）,剩餘含量,批號',
  '25,0,100.2,A',
  '25,3,99.4,A',
  '25,6,98.7,A',
  '30,0,100.1,A',
  '30,3,98.2,A',
  '30,6,96.5,A',
  '40,0,100.0,A',
  '40,3,94.1,A',
  '40,6,88.3,A',
].join('\n');

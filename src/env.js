// 環境模組：把公開量測到的太空環境資料，變成實驗室每一刻的環境。純計算：不 import、不碰畫面，資料由呼叫端傳進來（data/env.json）。
// 每個數值都帶 kind（measured 量測、derived 推算、assumed 規格或假設）與 sourceIds（對到 env.sources）。沒有數字的地方是 value: null。
const KINDS = ['measured', 'derived', 'assumed'];
const DAY = 86400, D = Math.PI / 180, STEP = 20; // STEP：數一天有幾秒在異常區裡面時，一步幾秒
// 地球的標準常數（WGS 84 橢球與重力常數；J2＝地球扁率造成的重力修正）
const MU = 398600.4418, RE = 6378.137, F = 1 / 298.257223563, J2 = 1.08262668e-3;
const STALE_DAYS = 14, GP_MIN_AGE_MS = 2 * 3600e3; // CelesTrak 規定：同一份根數兩小時內不要重抓

const fail = msg => { throw new Error(`env：${msg}`); };
const need = (ok, msg) => { if (!ok) fail(msg); };
const isText = x => typeof x === 'string' && x.trim() !== '';
const bi = (zh, en) => ({ zh, en });
const isTime = s => isText(s) && Number.isFinite(utcMs(s));
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
/** 時間字串換成 1970 年起的毫秒；沒寫時區的當 UTC（根數與 Kp 的時間都沒寫）。看不懂的回 NaN。
 *  自己拆字串，不交給瀏覽器的 Date.parse 去猜：「2026-12-27」後面補個 Z、或日期與時間中間是空白，Chrome 看得懂、Safari 看不懂，整頁就開不起來。
 *  收的寫法：YYYY-MM-DD，後面可以接「T 或空白」加 HH:MM[:SS[.小數]]，有寫時間的最後可以有 Z 或 ±HH:MM。 */
export const utcMs = s => { if (typeof s !== 'string') return NaN; let v = SEEN_T.get(s); if (v === undefined) { if (SEEN_T.size >= 2000) SEEN_T.clear(); SEEN_T.set(s, v = parseUtcMs(s)); } return v; }; // 同一個字串（例如根數的時刻）在迴圈裡會被問幾十萬次：記下來，滿了就清掉重記
const SEEN_T = new Map(), parseUtcMs = s => {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?$/.exec(s.trim()); if (!m) return NaN;
  const [y, mo, d, h, mi, sec] = [m[1], m[2], m[3], m[4] ?? 0, m[5] ?? 0, m[6] ?? 0].map(Number), ms = m[7] ? Math.floor(+m[7] * 1000 + 1e-6) : 0;
  const zh = m[8] && m[8] !== 'Z' ? +m[8].slice(1, 3) : 0, zm = m[8] && m[8] !== 'Z' ? +m[8].slice(4) : 0; if (mo < 1 || mo > 12 || d < 1 || h > 23 || mi > 59 || sec > 59 || zh > 23 || zm > 59) return NaN;
  const day = new Date(Date.UTC(2000, 0, 1, h, mi, sec, ms)); day.setUTCFullYear(y, mo - 1, d); // 不直接用 Date.UTC(y, …)：它會把 0 到 99 年當成 1900 到 1999 年
  return day.getUTCDate() === d ? day.getTime() - (m[8]?.[0] === '-' ? -1 : 1) * (zh * 60 + zm) * 60000 : NaN; // 2 月 30 日這種不存在的日子不收
};

// ── 資料 ──
const loaded = new WeakSet();
const check = env => need(loaded.has(env), '第一個參數要是 loadEnv() 的回傳值');
const NUMBERS = {
  orbit: ['meanMotion', 'eccentricity', 'inclination', 'raan', 'argPericenter', 'meanAnomaly', 'meanMotionDot'],
  cabin: ['dosePerDay', 'doseGcrPerDay', 'doseSaaPerDay', 'tempC', 'pressurePa', 'g', 'uvWm2'],
  cold: ['tempC'],
  outside: ['doseGcrPerDay', 'doseSaaPerDay', 'doseOrbPerDay', 'pressurePa', 'g', 'uvWm2'],
  spaceWeather: ['protons', 'kp', 'scaleR', 'scaleS', 'scaleG', 's1Threshold'],
};

/** 有出處的資料檔共用的檢查：抓取時間、sources（文獻要有原文與位置）、每一個帶 kind 的數值（種類、單位、出處、中英文說明）。
 *  loadEnv 與 plan.js 的 loadTrip（data/trip.json）都照這一套；ok 換掉的話，錯誤訊息改由呼叫端加開頭 */
export function checkCited(e, ok = need) {
  ok(isText(e.fetchedAt) && Number.isFinite(utcMs(e.fetchedAt)), 'fetchedAt 不是時間');
  ok(Array.isArray(e.sources) && e.sources.length > 0, 'sources 是空的');
  const ids = new Set();
  for (const s of e.sources) {
    ok(isText(s.id) && !ids.has(s.id), `sources 的代號空白或重複：${s.id}`); ids.add(s.id);
    ok(isText(s.org) && isText(s.title) && /^https?:\/\//.test(s.url) && isText(s.license) && Number.isFinite(utcMs(s.fetchedAt ?? '')), `sources 的 ${s.id} 缺機構、標題、網址、授權或抓取時間`);
    ok(s.type !== 'literature' || (isText(s.quote) && isText(s.quoteLocation)), `sources 的 ${s.id} 是文獻，缺原文或位置`);
  }
  // 走過每一個帶 kind 的物件
  (function walk(o, path) {
    if (!o || typeof o !== 'object') return;
    if ('kind' in o || ('value' in o && 'unit' in o)) {
      ok(KINDS.includes(o.kind), `${path} 的 kind 不對：${o.kind}`);
      ok('value' in o && typeof o.unit === 'string', `${path} 缺 value 或 unit`);
      ok(Array.isArray(o.sourceIds) && o.sourceIds.every(i => ids.has(i)), `${path} 的 sourceIds 對不到 sources`);
      ok(o.sourceIds.length > 0 || o.kind === 'assumed' || o.value === null, `${path} 沒有出處`);
      ok(isText(o.note?.zh) && isText(o.note?.en), `${path} 缺中文或英文說明`);
      return;
    }
    for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k);
  })({ ...e, sources: null }, '');
}

export function loadEnv(json) {
  need(json && typeof json === 'object', '資料不是物件');
  const e = structuredClone(json);
  checkCited(e);
  for (const [group, keys] of Object.entries(NUMBERS)) for (const k of keys) need(Number.isFinite(e[group]?.[k]?.value), `${group}.${k} 不是數字`);
  need(Number.isFinite(utcMs(e.orbit.epoch?.value ?? '')) && Number.isFinite(utcMs(e.orbit.fetchedAt ?? '')), 'orbit.epoch 或 orbit.fetchedAt 不是時間');
  const { meanMotion: n, eccentricity: ec, inclination: inc } = e.orbit;
  need(n.value > 14 && n.value < 17 && ec.value >= 0 && ec.value < 0.05 && inc.value > 0 && inc.value < 180, 'orbit 不像低軌道的根數');
  const rows = e.saa?.boundary?.value;
  need(Array.isArray(rows) && rows.length > 1 && rows.every((r, i) => r.length === 3 && r.every(Number.isFinite) && r[1] < r[2] && (i === 0 || r[0] > rows[i - 1][0])), 'saa.boundary 不是「緯度、西界、東界」由南到北的表');
  checkTrends(e.spaceWeather);
  loaded.add(freeze(e));
  return e;
}

// 太空天氣的現值（太陽風、X 光）、走勢、預報、極光：舊的 env.json 沒有這些，有的話才檢查
const EXTRA_NOW = { xray: 'W/m^2', windSpeed: 'km/s', windDensity: '1/cm^3', bz: 'nT' }, SERIES = ['kp', 'protons', 'xray', 'windSpeed', 'bz'];
const MAX_POINTS = 300, AURORA = { lonStepDeg: 3, latMinDeg: 45, latStepDeg: 1 }, AURORA_ROWS = 46, AURORA_COLS = 120;
const isSeries = s => Array.isArray(s?.t) && Array.isArray(s.v) && s.t.length === s.v.length && s.t.length <= MAX_POINTS && s.v.every(Number.isFinite) && s.t.every((x, i) => Number.isFinite(x) && (i === 0 || x > s.t[i - 1]));
const isPct = x => x === null || (Number.isFinite(x) && x >= 0 && x <= 100);
function checkTrends(w) {
  for (const k of Object.keys(EXTRA_NOW)) if (w[k]) need(Number.isFinite(w[k].value) && isTime(w[k].dataTime), `spaceWeather.${k} 不是數字，或 dataTime 不是時間`);
  if (w.xray) need(w.xray.flareClass === flareClass(w.xray.value), `spaceWeather.xray 的 flareClass 跟數值對不起來：${w.xray.flareClass}`);
  if (w.history) for (const k of SERIES) need(isSeries(w.history[k]?.value), `spaceWeather.history.${k} 不是時間遞增、最多 ${MAX_POINTS} 點的 { t, v }`);
  if (w.forecast) {
    const { outlook, kp } = w.forecast, d = outlook?.value?.days;
    need(isTime(outlook?.value?.issuedTime) && Array.isArray(d) && d.length === 3 && d.every((x, i) => /^\d{4}-\d\d-\d\d$/.test(x.date) && isTime(x.date) && (i === 0 || x.date > d[i - 1].date) && isPct(x.rMinorPct) && isPct(x.rMajorPct) && isPct(x.sPct) && Number.isInteger(x.gScale) && x.gScale >= 0 && x.gScale <= 5), 'spaceWeather.forecast.outlook 要有發布時間與三天的機率、G 等級');
    need(isSeries(kp?.value), 'spaceWeather.forecast.kp 不是時間遞增的 { t, v }');
  }
  if (w.aurora) {
    const a = w.aurora.value, grid = g => Array.isArray(g) && g.length === AURORA_ROWS && g.every(r => Array.isArray(r) && r.length === AURORA_COLS && r.every(x => Number.isInteger(x) && x >= 0 && x <= 100));
    need(isTime(a?.observationTime) && isTime(a.forecastTime) && Object.entries(AURORA).every(([k, v]) => a[k] === v) && grid(a.north) && grid(a.south), `spaceWeather.aurora 要有時間，南北各 ${AURORA_ROWS} 列 × ${AURORA_COLS} 個 0–100 的整數`);
  }
}

// ── 軌道 ──
const wrap = deg => ((deg + 180) % 360 + 360) % 360 - 180;
const since2000 = tUnixS => tUnixS / DAY - 10957.5; // 離 2000-01-01 12:00 幾天
const siderealDeg = tUnixS => 280.46061837 + 360.98564736629 * since2000(tUnixS); // 地球自轉角（格林威治恆星時）

function inSAA(env, lat, lon) {
  const rows = env.saa.boundary.value, i = rows.findIndex(r => r[0] >= lat);
  if (i < 0 || lat < rows[0][0]) return false;
  const b = rows[i], a = rows[i - 1] ?? b, w = b === a ? 0 : (lat - a[0]) / (b[0] - a[0]);
  return lon >= a[1] + (b[1] - a[1]) * w && lon <= a[2] + (b[2] - a[2]) * w;
}

/**
 * 太空站在哪裡：克卜勒軌道＋J2 的長期項（軌道面慢慢轉、近地點慢慢移）＋平均轉速的變化率。沒有用 SGP4。
 * 沒有算 J2 的短週期擺動（約十公里）和太空站自己點火調軌道，也沒有大氣阻力的細節。
 * 拿 NASA 自己的軌道檔 15 天、五千多點對過（2026-12-27）：根數前後一天內平均差約 24 公里、最大 38 公里；第 6 天最大 53 公里；高度最大差 7 公里。
 */
export const orbitAt = (env, tUnixS) => propagate(env, tUnixS);
/** 畫面用的位置：離根數 14 天以內跟 orbitAt 一樣；更久就假設太空站維持同一高度（那時真的在哪裡已經無法預測，回傳的 stale 是 true）。鏡頭畫面、世界地圖、文字都用這一個，才會是同一個點 */
export const whereAt = (env, tUnixS) => { const p = propagate(env, tUnixS); return p.stale ? propagate(env, tUnixS, true) : p; };

// hold＝高度維持在根數那一刻（太空站會自己點火把高度拉回來）；不 hold 的話，阻力一路外推好幾個月，高度會掉太多
function propagate(env, tUnixS, hold = false) {
  check(env); need(Number.isFinite(tUnixS) && tUnixS >= 0 && tUnixS < 1e10, `tUnixS 要是秒（1970 年起），收到 ${tUnixS}`);
  const o = env.orbit, days = tUnixS / DAY - utcMs(o.epoch.value) / 1000 / DAY, nDot = hold ? 0 : o.meanMotionDot.value;
  const n = o.meanMotion.value + 2 * nDot * days, a = (MU / (n * 2 * Math.PI / DAY) ** 2) ** (1 / 3); // 圈／天 → 公里
  const e = o.eccentricity.value, inc = o.inclination.value * D, k = J2 * (RE / (a * (1 - e * e))) ** 2 * n * 360; // 度／天
  const node = (o.raan.value - 1.5 * k * Math.cos(inc) * days) * D, peri = (o.argPericenter.value + .75 * k * (5 * Math.cos(inc) ** 2 - 1) * days) * D;
  const M = ((o.meanAnomaly.value / 360 + o.meanMotion.value * days + nDot * days * days) % 1) * 2 * Math.PI;
  let E = M; for (let i = 0; i < 6; i++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
  const r = a * (1 - e * Math.cos(E)), u = peri + 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
  const spin = siderealDeg(tUnixS) * D;
  const x = r * (Math.cos(node) * Math.cos(u) - Math.sin(node) * Math.sin(u) * Math.cos(inc)), y = r * (Math.sin(node) * Math.cos(u) + Math.cos(node) * Math.sin(u) * Math.cos(inc)), z = r * Math.sin(u) * Math.sin(inc);
  // 地心座標 → 大地緯度與高度（橢球）
  const e2 = F * (2 - F), p = Math.hypot(x, y); let lat = Math.atan2(z, p * (1 - e2)), alt = 0;
  for (let i = 0; i < 4; i++) { const N = RE / Math.sqrt(1 - e2 * Math.sin(lat) ** 2); alt = p / Math.cos(lat) - N; lat = Math.atan2(z, p * (1 - e2 * N / (N + alt))); }
  const latDeg = lat / D, lonDeg = wrap((Math.atan2(y, x) - spin) / D);
  return { latDeg, lonDeg, altKm: alt, inSAA: inSAA(env, latDeg, lonDeg), elementsAgeDays: days, stale: Math.abs(days) > STALE_DAYS };
}

// ── 太陽 ──
/**
 * 太陽直射點的緯度與經度，和太陽的距離（天文單位）。
 * 公式：美國海軍天文台 Computing Approximate Solar Coordinates（aa.usno.navy.mil/faq/sun_approx），前後兩百年內誤差約 1 角分。
 */
export function sunAt(tUnixS) {
  need(Number.isFinite(tUnixS) && tUnixS >= 0 && tUnixS < 1e10, `tUnixS 要是秒（1970 年起），收到 ${tUnixS}`);
  const d = since2000(tUnixS), g = (357.529 + .98560028 * d) * D, L = (280.459 + .98564736 * d + 1.915 * Math.sin(g) + .020 * Math.sin(2 * g)) * D, tilt = (23.439 - 3.6e-7 * d) * D;
  return { decDeg: Math.asin(Math.sin(tilt) * Math.sin(L)) / D, subLonDeg: wrap(Math.atan2(Math.cos(tilt) * Math.sin(L), Math.cos(L)) / D - siderealDeg(tUnixS)), distAu: 1.00014 - .01671 * Math.cos(g) - .00014 * Math.cos(2 * g) };
}

/**
 * 太空站那個位置的日照。sunlit 0～1：太陽圓面露出地球邊緣多少（進出影子約 8 秒，中間用直線）；cosZenith：太陽離正上方幾度的餘弦。
 * 地球當成正圓（赤道半徑），沒算大氣折射，所以影子的長度會有幾秒的誤差。
 * 離根數 14 天以內，位置跟 orbitAt 一樣；更久就假設太空站維持同一高度，位置只能拿來看「那幾天的日照型態」，不能當成那一刻真的在哪裡。
 */
export function lighting(env, tUnixS) {
  const pos = whereAt(env, tUnixS);
  const { latDeg, lonDeg, altKm } = pos, sun = sunAt(tUnixS), lat = latDeg * D, e2 = F * (2 - F), N = RE / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
  const p = (N + altKm) * Math.cos(lat), z = (N * (1 - e2) + altKm) * Math.sin(lat), r = Math.hypot(p, z), dec = sun.decDeg * D; // 大地緯度換回離地心的方向
  const cosZenith = z / r * Math.sin(dec) + p / r * Math.cos(dec) * Math.cos((lonDeg - sun.subLonDeg) * D);
  const fromEarth = Math.acos(Math.max(-1, Math.min(1, -cosZenith))), sunR = .2666 / sun.distAu * D;
  return { sunlit: Math.max(0, Math.min(1, (fromEarth - Math.asin(RE / r)) / (2 * sunR) + .5)), cosZenith, latDeg, lonDeg, altKm, inSAA: pos.inSAA };
}

// 這一個 UTC 日有幾秒在異常區裡（算過的日子記起來）
const dayCache = new WeakMap();
function saaSeconds(env, tUnixS) {
  const day = Math.floor(tUnixS / DAY); let memo = dayCache.get(env);
  if (!memo) dayCache.set(env, memo = new Map());
  if (!memo.has(day)) { let s = 0; for (let t = STEP / 2; t < DAY; t += STEP) if (orbitAt(env, day * DAY + t).inSAA) s += STEP; if (memo.size > 60) memo.clear(); memo.set(day, s); }
  return memo.get(day);
}

// ── 每一刻的環境 ──
const PLACES = ['cabin', 'cold', 'outside'];

export function sample(env, { where, tUnixS, sunlit } = {}) {
  check(env); need(PLACES.includes(where), `where 要是 ${PLACES.join('、')}，收到 ${where}`); need(typeof sunlit === 'boolean', `sunlit 要是 true 或 false，收到 ${sunlit}`);
  const pos = orbitAt(env, tUnixS), out = where === 'outside', box = out ? env.outside : env.cabin;
  const inside = saaSeconds(env, tUnixS), parts = [box.doseGcrPerDay, box.doseSaaPerDay, ...(out ? [box.doseOrbPerDay] : [])];
  // 異常區那一份只在裡面給，其他平均分到整天；那一天一次都沒經過的話，也平均分
  const saa = inside > 0 ? (pos.inSAA ? box.doseSaaPerDay.value / inside : 0) : box.doseSaaPerDay.value / DAY;
  const rate = (parts.reduce((s, p) => s + p.value, 0) - box.doseSaaPerDay.value) / DAY + saa; // 毫戈雷／秒
  const min = Math.round(inside / 60), storm = spaceWeatherNow(env).protonEvent.inProgress;
  const doseRateGyPerS = {
    value: rate / 1000, unit: 'Gy/s', kind: 'derived', sourceIds: [...new Set([...parts.flatMap(p => p.sourceIds), ...env.saa.boundary.sourceIds, ...env.orbit.epoch.sourceIds])],
    note: bi(
      `每日劑量照位置分配：南大西洋異常區那一份平均分在這一天（UTC）經過異常區的 ${min} 分鐘裡，其他平均分到整天，一天加起來等於每日劑量。${out ? '外輻射帶電子其實集中在高緯度和磁暴之後，這裡也是平均分。0.3 g/cm² 屏蔽、矽的吸收劑量；沒有遮蔽的表面會高很多。' : ''}現在${pos.inSAA ? '在' : '不在'}異常區裡。${pos.stale ? '軌道根數超過 14 天，位置不準。' : ''}${storm ? '太陽質子事件進行中，額外劑量沒有算。' : ''}`,
      `Daily dose divided by position: the South Atlantic Anomaly part is spread evenly over the ${min} minutes spent inside it on this UTC day, the rest evenly over the whole day, so a day adds up to the daily dose. ${out ? 'Outer belt electrons are really concentrated at high latitude and after magnetic storms; they are spread evenly here too. Behind 0.3 g/cm², absorbed dose in silicon; an unshielded surface receives much more. ' : ''}Now ${pos.inSAA ? 'inside' : 'outside'} the anomaly.${pos.stale ? ' The orbital elements are more than 14 days old, so the position is not accurate.' : ''}${storm ? ' A solar proton event is in progress; its extra dose is not included.' : ''}`),
  };
  const dark = { ...env.outside.uvWm2, value: 0, note: bi('在地球影子裡，沒有直射的陽光。', 'In the Earth\'s shadow; no direct sunlight.') };
  return freeze({ doseRateGyPerS, tempC: where === 'cold' ? env.cold.tempC : box.tempC, pressurePa: box.pressurePa, g: box.g, uvWm2: out && !sunlit ? dark : box.uvWm2 });
}

export function spaceWeatherNow(env) {
  check(env); const { protons, kp, scaleR, scaleS, scaleG, s1Threshold } = env.spaceWeather, inProgress = protons.value >= s1Threshold.value;
  return freeze({
    protons, kp, scales: { R: scaleR, S: scaleS, G: scaleG },
    protonEvent: { inProgress, dataTime: protons.dataTime, sourceIds: [...protons.sourceIds, ...s1Threshold.sourceIds],
      note: inProgress ? bi('事件進行中、額外劑量沒有算。', 'Event in progress; the extra dose is not included.') : bi('沒有達到 NOAA 的 S1 門檻。', 'Below NOAA\'s S1 threshold.') },
  });
}

const NO_DATA = unit => ({ value: null, unit, kind: 'measured', sourceIds: [], note: bi('這份快照沒有這一項。', 'Not in this snapshot.'), dataTime: null });

/** 今天的太空天氣：現值、最近 72 小時的走勢、NOAA 三天預報、極光帶。沒有的走勢是空陣列，沒有的預報與極光是 null。欄位見 介面約定.md。 */
export function spaceWeather(env) {
  check(env); const w = env.spaceWeather, extra = k => w[k] ?? NO_DATA(EXTRA_NOW[k]);
  return freeze({
    now: { kp: w.kp, protons: w.protons, xray: w.xray ?? { ...NO_DATA(EXTRA_NOW.xray), flareClass: null }, windSpeed: extra('windSpeed'), windDensity: extra('windDensity'), bz: extra('bz'), scales: { R: w.scaleR, S: w.scaleS, G: w.scaleG } },
    history: Object.fromEntries(SERIES.map(k => [k, w.history?.[k].value ?? { t: [], v: [] }])),
    forecast: w.forecast ? { ...w.forecast.outlook.value, kp: w.forecast.kp.value } : null,
    aurora: w.aurora?.value ?? null,
  });
}

// ── 整理規則（純函式）：做快照與執行時更新都用這一套 ──
const BIN = 900, HISTORY_S = 72 * 3600; // 15 分鐘一格；走勢留 72 小時
const median = l => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const recent = points => { const end = points.at(-1)?.[0]; return points.filter(p => p[0] > end - HISTORY_S); }; // 從最新一筆往回算，不看現在幾點
const toSeries = points => ({ t: points.map(p => p[0]), v: points.map(p => p[1]) });

/** points：[[Unix 秒, 數值], …]，順序不拘。照 UTC 的 15 分鐘分格，t 是那一格的開頭；how：'max' 最大值、'median' 中位數。缺值跳過，整格都缺就沒有那一點。 */
export function binSeries(points, how) {
  need(how === 'max' || how === 'median', `how 要是 max 或 median，收到 ${how}`);
  const bins = new Map();
  for (const [t, v] of points) if (Number.isFinite(t) && Number.isFinite(v)) { const k = Math.floor(t / BIN) * BIN; bins.has(k) ? bins.get(k).push(v) : bins.set(k, [v]); }
  return toSeries(recent([...bins].sort((a, b) => a[0] - b[0]).map(([t, l]) => [t, how === 'max' ? Math.max(...l) : median(l)])));
}

/** X 光通量（W/m²，0.1–0.8 奈米）→ 閃焰等級，例 4.2e-7 → B4.2。A、B、C、M、X 從 1e-8 起每級差十倍；四捨五入到一位小數，進位到 10 就升一級。 */
export function flareClass(flux) {
  if (!(Number.isFinite(flux) && flux > 0)) return null;
  let i = 0, n = flux / 1e-8; const one = x => Math.round(x * 10) / 10;
  while (i < 4 && one(n) >= 10) { n /= 10; i++; }
  return 'ABCMX'[i] + one(n).toFixed(1);
}

/** OVATION 的 1 度格點 [[東經, 緯度, 值], …] → 南北緯 45–90 度、每 3 度經度一個。第 c 個是東經 3c 度與左右各 1 度的最大值。 */
export function coarseAurora(coordinates) {
  need(Array.isArray(coordinates), '極光的 coordinates 不是陣列');
  const grid = () => Array.from({ length: AURORA_ROWS }, () => Array(AURORA_COLS).fill(-1)), north = grid(), south = grid();
  for (const [lon, lat, v] of coordinates) {
    const r = Math.abs(lat) - AURORA.latMinDeg; if (!(r >= 0 && r < AURORA_ROWS)) continue;
    const half = lat > 0 ? north : south, c = Math.round(lon / AURORA.lonStepDeg) % AURORA_COLS;
    half[r][c] = Math.max(half[r][c], Math.round(num(v, '極光的值')));
  }
  need([...north, ...south].every(r => r.every(v => v >= 0)), '極光的格點有缺');
  return { ...AURORA, north, south };
}

// ── 即時資料 ──
const LIVE = { orbit: 'celestrak-gp', protons: 'swpc-protons', kp: 'swpc-kp', scales: 'swpc-scales', kpForecast: 'swpc-kp-forecast', xray: 'swpc-xray', wind: 'swpc-solar-wind', aurora: 'swpc-ovation' };
const num = (v, what) => { const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : v; need(typeof x === 'number' && Number.isFinite(x), `${what} 不是數字：${v}`); return x; };
const numOrNull = (v, what) => (v === null || v === undefined || v === '' ? null : num(v, what));
const time = (v, what) => { need(isTime(v), `${what} 不是時間：${v}`); return /Z$/.test(v) ? v : `${v}Z`; };
const sec = v => utcMs(v) / 1000;
// 一欄的資料點。合理範圍以外的當成缺值（例如 -9999 這種代碼），缺值不補
const pointsOf = (rows, get, lo, hi) => rows.map(r => [r.time_tag, get(r)]).filter(([t, v]) => isTime(t) && typeof v === 'number' && v >= lo && v <= hi).sort((a, b) => utcMs(a[0]) - utcMs(b[0]));
const seconds = pts => pts.map(([t, v]) => [sec(t), v]);
function setNow(target, pts, what) { need(pts.length, `沒有 ${what} 的資料`); if (target) Object.assign(target, { value: pts.at(-1)[1], dataTime: time(pts.at(-1)[0], 'time_tag') }); }
const setHistory = (w, key, series) => { if (w.history) w.history[key].value = series; }; // 舊格式沒有 history，就只更新現值
// 每一個都只改 value 與時間；單位、說明、出處沿用快照
const PARSE = {
  orbit(e, j) {
    const g = j[0], F2 = { meanMotion: 'MEAN_MOTION', eccentricity: 'ECCENTRICITY', inclination: 'INCLINATION', raan: 'RA_OF_ASC_NODE', argPericenter: 'ARG_OF_PERICENTER', meanAnomaly: 'MEAN_ANOMALY', meanMotionDot: 'MEAN_MOTION_DOT' };
    need(Number(g?.NORAD_CAT_ID) === 25544, '根數不是太空站的');
    time(g.EPOCH, 'EPOCH'); e.orbit.epoch.value = g.EPOCH; for (const [k, f] of Object.entries(F2)) e.orbit[k].value = num(g[f], f);
  },
  protons(e, j) {
    const pts = pointsOf(j.filter(r => r.energy === '>=10 MeV'), r => r.flux, 0, 1e7);
    setNow(e.spaceWeather.protons, pts, '>=10 MeV'); setHistory(e.spaceWeather, 'protons', binSeries(seconds(pts), 'max'));
  },
  kp(e, j) { const pts = pointsOf(j, r => r.Kp, 0, 9); setNow(e.spaceWeather.kp, pts, 'Kp'); setHistory(e.spaceWeather, 'kp', toSeries(recent(seconds(pts)))); },
  // 鍵："-1" 昨天、"0" 現在、"1" 今天、"2" 明天、"3" 後天（UTC）；預報在 1–3
  scales(e, j) {
    const r = j['0'], t = time(`${r?.DateStamp}T${r?.TimeStamp}`, 'DateStamp'); for (const k of 'RSG') Object.assign(e.spaceWeather[`scale${k}`], { value: num(r[k]?.Scale, k), dataTime: t });
    if (e.spaceWeather.forecast) e.spaceWeather.forecast.outlook.value = { issuedTime: t, days: ['1', '2', '3'].map(k => { const d = j[k]; return { date: d?.DateStamp, rMinorPct: numOrNull(d?.R?.MinorProb, 'MinorProb'), rMajorPct: numOrNull(d?.R?.MajorProb, 'MajorProb'), sPct: numOrNull(d?.S?.Prob, 'Prob'), gScale: num(d?.G?.Scale, 'G.Scale') }; }) };
  },
  kpForecast(e, j) { const pts = pointsOf(j.filter(r => r.observed === 'estimated' || r.observed === 'predicted'), r => r.kp, 0, 9); need(pts.length, '沒有標 estimated 或 predicted 的 Kp'); e.spaceWeather.forecast.kp.value = toSeries(seconds(pts)); }, // estimated＝今天還沒定案的幾格，predicted＝明天起
  xray(e, j) {
    const pts = pointsOf(j.filter(r => r.energy === '0.1-0.8nm'), r => r.flux, 1e-12, 1), w = e.spaceWeather;
    setNow(w.xray, pts, '0.1-0.8nm'); w.xray.flareClass = flareClass(w.xray.value); setHistory(w, 'xray', binSeries(seconds(pts), 'max'));
  },
  wind(e, j) { // 第一列是欄名
    const w = e.spaceWeather, rows = j.slice(1).map(r => Object.fromEntries(j[0].map((k, i) => [k, r[i]])));
    const speed = pointsOf(rows, r => r.speed, 1, 1e4), density = pointsOf(rows, r => r.density, 0, 1e4), bz = pointsOf(rows, r => r.bz, -1e3, 1e3);
    setNow(w.windSpeed, speed, 'speed'); setNow(w.windDensity, density, 'density'); setNow(w.bz, bz, 'bz');
    setHistory(w, 'windSpeed', binSeries(seconds(speed), 'median')); setHistory(w, 'bz', binSeries(seconds(bz), 'median'));
  },
  aurora(e, j) { e.spaceWeather.aurora.value = { observationTime: time(j['Observation Time'], 'Observation Time'), forecastTime: time(j['Forecast Time'], 'Forecast Time'), ...coarseAurora(j.coordinates) }; },
};
/** 把一個來源的原始 JSON 整理進環境資料，回傳新的物件（沒有檢查過，要再 loadEnv）。name：protons、kp、scales、kpForecast、xray、wind、aurora、orbit。做快照的腳本也用這個。 */
export function applyLive(envJson, name, json) { need(Object.hasOwn(PARSE, name), `不認得的來源：${name}`); const next = structuredClone(envJson); PARSE[name](next, json); return next; }
async function getJson(fetchFn, url) { const r = await fetchFn(url); need(r?.ok, `${url} 回 ${r?.status}`); return r.json(); }

/** 抓即時資料；抓不到的沿用快照。fetchFn 用瀏覽器的 fetch 就可以（要逾時的話由呼叫端包起來）。nowMs 只給測試用。 */
export async function refresh(env, fetchFn, { nowMs = Date.now() } = {}) {
  check(env); const live = {}, errors = [], at = new Date(nowMs).toISOString(); let current = env;
  const jobs = Object.entries(LIVE).map(async ([name, id]) => {
    if (name === 'orbit' && Math.abs(nowMs - utcMs(env.orbit.fetchedAt)) < GP_MIN_AGE_MS) return { name, id, fresh: true };
    try { return { name, id, json: await getJson(fetchFn, (env.sources.find(s => s.id === id) ?? fail(`這份資料沒有 ${id} 這個來源`)).url) }; } catch (err) { return { name, id, err }; }
  });
  for (const r of await Promise.all(jobs)) {
    live[r.name] = false;
    if (r.fresh) { live[r.name] = true; continue; }
    try {
      if (r.err) throw r.err;
      const next = applyLive(current, r.name, r.json); next.fetchedAt = at; next.sources.find(s => s.id === r.id).fetchedAt = at; if (r.name === 'orbit') next.orbit.fetchedAt = at;
      current = loadEnv(next); live[r.name] = true; // 整份重新檢查過才採用
    } catch (err) { errors.push({ name: r.name, message: String(err?.message ?? err) }); }
  }
  return { env: current, live, errors };
}

/** 中央氣象署太空天氣：只在執行時抓、不存檔，顯示時要附 sourceUrl。它沒有開放跨網域，瀏覽器直接抓會被擋，回 null。 */
export async function fetchCwa(fetchFn) {
  const base = 'https://swoo.cwa.gov.tw/json/', files = { day: 'get_web_day.json', now: 'get_web_5min.json', forecast: 'SWForecast.json' };
  const got = await Promise.all(Object.entries(files).map(async ([k, f]) => { try { return [k, await getJson(fetchFn, base + f)]; } catch { return null; } }));
  const data = Object.fromEntries(got.filter(Boolean));
  return Object.keys(data).length ? { data, sourceUrl: 'https://swoo.cwa.gov.tw/V2/page/Forecast/Forecast.html', fetchedAt: new Date().toISOString() } : null;
}

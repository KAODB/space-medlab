// 實驗室的看板。在太空站裡點到的地方都可以放實驗：卡片在畫面右下角（不放左下角），所有實驗列在右邊欄最上面。
// 很多個一起算（lab.js 開幾條背景執行緒，照訪客裝置的核心數）；可以每一格都放一份、下載全部數據。字在 text.js，T.xxx 由 main.js 傳進來。
import { createLab, rowOf, toCsv, dailyRows, DAILY } from './lab.js';
import { timeChart, nice } from './charts.js';
import { placesOf, placeOf } from './places.js';
import { loadBudget, realCapacity } from './budget.js';
import { loadOps, coldLeft, crewTime, fitOf } from './ops.js';
import { loadPower, fitPower, heatOut, downlink } from './power.js';
import { loadSafety, checkSafety } from './safety.js';
import { loadIss } from './iss.js';
import { worstLeg, missionLegs } from './mission.js';
import { loadPriorArt, alongMission, tally } from './priorart.js';

export function createBoard({ stage, raw, field, iss, modules, budget, trip, ride, ops, power, safety, priorart, ctx }) {
  const $ = id => document.getElementById(id), { esc } = ctx, T = () => ctx.T(), L = x => ctx.L(x);
  const lab = createLab({ raw, field, make: () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }) });
  const places = placesOf(iss, modules), bud = loadBudget(budget), real = realCapacity(bud).perYear, names = new Map(modules.modules.map(m => [m.id, m.name]));
  // 關著、而且另一頭沒有艙內模型的艙口（俄羅斯段、三個 PMA、來訪貨運船的停靠口）：滑過去要講真實那一頭是什麼，不要只寫「關著」
  const behind = new Map((modules.closedPortsWithoutModule ?? []).map(c => [`${c.module}:${c.face}`, c.real?.note ?? null]));
  const lib = loadOps(ops, { iss: loadIss(iss), budget: bud }), pw = loadPower(power, { iss: loadIss(iss) }), sf = loadSafety(safety), pa = loadPriorArt(priorart);
  const gateNames = new Map(Object.entries(safety.gates ?? {}).map(([id, g]) => [id, g.name])); // 前人那一筆要交到哪一關：關卡的名字從 safety.json 來，不另外寫一份
  // 安全審查要的是成分名：自己配的配方用配出來的那幾味，原廠配方用它化學模型裡那幾層的代號（water、m-cresol、glycerol…）
  const partsOf = o => { const c = ctx.cands()[o.cands[0]]?.cand; if (!c) return [];
    if (c.provenance) return [c.active, ...(c.others ?? [])].filter(x => x?.name);
    return (c.product?.parts ?? c.parts ?? []).filter(x => x?.id && x.concMolPerL > 0).map(x => ({ name: x.id })); }; // 真實的限制：冷存還剩幾公升、太空人要花多少時間、放不放得進那一格
  const bayOf = p => (p.rackTag?.startsWith('ER-') ? 'express' : null), coldOf = p => (p.facility && Object.hasOwn(lib.cold, p.facility) ? p.facility : null);
  const OUT = { id: 'outside', module: 'outside', outside: true, temps: [], point: null };
  const UPLINK = ['', 'ambient', 'cold', 'frozen']; // 怎麼送上去：空＝不算上行
const RETURN = ['', 'ambient', 'cold', 'frozen']; // 樣品怎麼運回來：空的＝只算在軌那一段
  const exps = new Map(), byPlace = new Map(); let open = null, drawn = 0, seq = 0;
  const colour = v => getComputedStyle(document.documentElement).getPropertyValue(`--${v}`).trim() || '#888';
  const verdictOf = list => (list.some(e => !e.result && !e.error) ? 'run' : list.some(e => e.result && ctx.judge(e) === 'out') ? 'crit' : list.every(e => e.result && ctx.judge(e) === 'within') ? 'good' : 'mute');
  const placeName = p => (p.outside ? T().labOut : L(p.label));
  const leftOf = r => (r.final.remainingPct == null ? ctx.gapTag(ctx.leftGap(r.final)) : esc(`${r.final.remainingPct.toFixed(2)}%`)); // 算不出來的分兩種標：沒人量過／我沒查到
  const later = () => { if (drawn) return; drawn = setTimeout(() => { drawn = 0; draw(); }, 250); }; // 一次放幾百個實驗時，結果一個個回來：每秒重畫約 4 次就夠，每一幀都畫會卡

  function remark(p) { // 太空站裡的小圓點：這個地方所有實驗的結果，算中是灰的
    if (p.outside || !p.point) return; const list = byPlace.get(p.id) ?? [];
    stage.inside?.mark(p.id, p.point, list.length ? colour(verdictOf(list) === 'run' ? 'mute' : verdictOf(list)) : null, p.normal);
  }
  /** 在 p 這個地方放 cands 這幾個配方，各放 days 天。t＝設定溫度那一檔（p.temps 的第幾個，-1＝艙內溫度） */
  // 卡片上的運法跟主計畫一樣時，用主計畫那一份（時數是使用者在第一屏的任務表改過的）；不一樣就照這個運法的預設時數
  const sameAs = (mine, mode) => (mode && mine?.mode === mode ? { ...mine } : mode ? { mode } : null);
  function put(p, cands, days, t, ret = '', up = '') {
    const setC = t >= 0 ? p.temps[t] : undefined, back = sameAs(ctx.plan().returnTrip, ret), send = sameAs(ctx.plan().uplink, up);
    for (const i of cands) {
      const c = ctx.cands()[i]; if (!c) continue;
      const plan = ctx.canon({ ...ctx.plan(), parts: c.cand.parts, where: p.outside ? 'outside' : 'cabin', days, returnTrip: back, uplink: send });
      const key = [p.id, setC?.value ?? '', c.id ?? 'stock', days, ret, up, ctx.keyOf(plan)].join('|');
      const was = exps.get(key); if (was && !was.error) continue; // 算出來過就不重算；算不出來的（例如背景執行緒掛過）再按一次要能重試
      if (was) { exps.delete(key); const l = byPlace.get(p.id); l?.splice(l.indexOf(was), 1); }
      const e = { key, n: ++seq, place: p, cand: c, days, setC, ret, up, plan, result: null, env: null, error: null };
      exps.set(key, e); if (!byPlace.has(p.id)) byPlace.set(p.id, []); byPlace.get(p.id).push(e);
      lab.run({ place: { module: p.module, fieldId: p.fieldId ?? p.code ?? null, setC }, plan, pid: c.id, json: c.cand.product })
        .then(({ result, env }) => { e.result = result; e.env = env; }, err => { e.error = String(err?.message ?? err); }).finally(() => { remark(p); later(); });
    }
    remark(p); later();
  }
  function all() { // 每一格都放一份：用卡片上選的配方與天數，有設定溫度的設備用第一檔
    const o = open ?? { cands: [ctx.pick()], days: ctx.plan().days, ret: ctx.plan().returnTrip?.mode ?? '', up: ctx.plan().uplink?.mode ?? '' }; // 運法預設跟主計畫一樣
    for (const p of [...places, OUT]) put(p, o.cands, o.days, p.temps.length ? 0 : -1, o.ret, o.up);
  }
  function csv(daily) { // daily：每個實驗每個時間點一列；不然一個實驗一列
    const at = e => ({ place: { module: e.place.module, label: e.place.outside ? { en: 'Outside' } : e.place.label }, cand: e.cand, setC: e.setC, days: e.days, result: e.result, env: e.env, plan: e.plan, error: e.error ?? (e.result ? null : 'still running') });
    const v = [...exps.values()].sort((a, b) => a.n - b.n), text = daily ? toCsv(v.flatMap(e => dailyRows(at(e))), DAILY) : toCsv(v.map(e => rowOf(at(e))));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = `space-lab-${daily ? 'daily-' : ''}${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  function plot(p) { // 卡片上的兩張小圖：剩下多少、溫度幾度。這個地方的每個實驗一條線，最新的那條用重點色
    const host = $('cardPlot'), done = (byPlace.get(p.id) ?? []).filter(e => e.result); if (!host) return; host.hidden = !done.length; if (!done.length) return;
    const t = T(), end = Math.max(...done.map(e => e.result.t.at(-1))), last = done.at(-1), [, , dx] = nice(0, end, 4), ticks = (lo, hi, s, f = String) => { const a = []; for (let v = lo; v <= hi + 1e-9; v += s) a.push({ v, label: f(+v.toFixed(6)) }); return a; };
    const x = { min: 0, max: end, ticks: ticks(0, end, dx), title: t.daysT }, line = e => ({ color: colour(e === last ? 'accent' : 'mute'), width: e === last ? 2 : 1.2, label: done.length <= 4 ? `${L(e.cand.label)}${e.setC ? ` ${e.setC.value} °C` : ''}` : undefined });
    const span = (list, pick) => { let lo = Infinity, hi = -Infinity; for (const e of list) for (const v of pick(e)) if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } return [lo, hi]; }; // 不用 Math.min(...陣列)：一格放幾百個實驗會超出參數上限
    const [lo] = span(done, e => e.result.remainingPct), [a, b, s] = nice(Math.min(lo, 99.5), 100, 3);
    timeChart($('cardP1'), { h: 118, x, y: { min: a, max: b, ticks: ticks(a, b, s), title: `${t.colLeft}${t.paren('%')}` }, series: done.map(e => ({ ...line(e), xs: e.result.t, ys: e.result.remainingPct })), aria: `${placeName(p)}${t.colon}${t.colLeft}` });
    const [t0, t1] = span(done, e => [...(e.result.tempC?.min ?? []), ...(e.result.tempC?.max ?? [])]), [c0, c1, cs] = nice(t0 - 1, t1 + 1, 3);
    timeChart($('cardP2'), { h: 118, x, y: { min: c0, max: c1, ticks: ticks(c0, c1, cs), title: '°C' }, series: done.flatMap(e => [{ ...line(e), label: undefined, width: .5, xs: e.result.t, ys: e.result.tempC.max, fillTo: e.result.tempC.min }, { ...line(e), label: undefined, xs: e.result.t, ys: e.result.tempC.mean }]), aria: `${placeName(p)}${t.colon}°C` });
  }

  // ── 卡片：點到的那個地方 ──
  const inFlow = () => getComputedStyle($('card')).position !== 'absolute'; // 手機與平板：卡片排在畫面下面
  function show(p) { open = { place: p, cands: open?.cands ?? [ctx.pick()], days: open?.days ?? ctx.plan().days, t: p.temps.length ? 0 : -1, ret: open?.ret ?? ctx.plan().returnTrip?.mode ?? '', up: open?.up ?? ctx.plan().uplink?.mode ?? '', use: open?.use ?? { litres: 1, times: 4, minutes: 20, kg: 10, watts: 50, duty: 100, mb: 100 } }; $('card').innerHTML = card(); $('card').hidden = false; if (inFlow()) $('card').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); draw(); } // 手機上不捲過去的話，使用者會以為點了沒反應
  function close() { open = null; $('card').hidden = true; }
  function doseLine(p) {
    if (p.outside) return esc(T().outDose);
    const e = lab.envOf({ module: p.module, fieldId: p.fieldId ?? p.code ?? null }), d = e.dose;
    return `${(+d.value).toFixed(3)} ${esc(T().mGyDay)}<span class="why">${esc(T().paren(T().doseFrom[d.from]))}</span>`;
  }
  function card() {
    const o = open; if (!o) return ''; const p = o.place, t = T(), cabinC = raw.env.cabin.tempC.value, rt = sameAs(ctx.plan().returnTrip, o.ret), ut = sameAs(ctx.plan().uplink, o.up); // rt、ut：這一格回程、上行用的時數（跟主計畫同一種運法就是主計畫的）
    const temps = p.outside ? `<span class="why">${esc(t.outTemp)}</span>` : `<select id="cardT">${p.temps.map((x, i) => `<option value="${i}"${i === o.t ? ' selected' : ''}>${esc(t.tempSet(x.value, x.fac ? L(x.fac) : ''))}</option>`).join('')}<option value="-1"${o.t < 0 ? ' selected' : ''}>${esc(t.tempCabin(cabinC))}</option></select>`;
    return `<button type="button" class="x" id="cardX" aria-label="${esc(t.cardClose)}">×</button>
      <h3>${esc(placeName(p))}</h3><p class="why">${esc(p.outside ? t.labOutWhere : L(names.get(p.module) ?? { zh: p.module, en: p.module }))}${p.asOf ? `${t.dot}${esc(t.asOf(p.asOf))}` : ''}</p>
      <div class="form"><span class="l">${esc(t.cardDose)}</span><div>${doseLine(p)}</div><span class="l">${esc(t.cardTemp)}</span><div>${temps}</div>
      <span class="l">${esc(t.cardCands)}</span><div>${ctx.cands().map((c, i) => `<label class="ck"><input type="checkbox" data-c="${i}"${o.cands.includes(i) ? ' checked' : ''}> ${esc(L(c.label))}</label>`).join('')}</div>
      <label for="cardD">${esc(t.cardDays)}</label><input id="cardD" type="number" min="1" max="1095" step="1" value="${o.days}">
      <label for="cardU">${esc(t.cardUplink)}</label><select id="cardU">${UPLINK.map(m => `<option value="${m}"${m === o.up ? ' selected' : ''}>${esc(m ? L(ride.modes[m].name) : t.upNone)}</option>`).join('')}</select>
      <label for="cardR">${esc(t.cardReturn)}</label><select id="cardR">${RETURN.map(m => `<option value="${m}"${m === o.ret ? ' selected' : ''}>${esc(m ? `${L(trip.modes[m].name)}${t.paren(`${trip.modes[m].flight.value} °C`)}` : t.retNone)}</option>`).join('')}</select></div>
      ${o.up ? `<p class="why">${esc(t.upHow(...['groundHours', 'padHours', 'ascentHours', 'stowHours'].map(k => ut?.[k] ?? ride[k].value)))}</p>` : ''}
      ${o.ret ? `<p class="why">${esc(t.retHow(rt?.flightHours ?? trip.flightHours.value, rt?.deliveryHours ?? trip.deliveryHours.value))}</p>` : ''}
      ${limits(p, o)}
      <div class="row2"><button type="button" class="btn solid" id="cardRun">${esc(t.cardRun)}</button><button type="button" class="btn" id="cardAll">${esc(t.labAll(places.length + 1))}</button></div>
      <div id="cardPlot" hidden><div id="cardP1"></div><div id="cardP2"></div></div><ul class="res" id="cardRes"></ul>`;
  }
  /** 這一格的現實限制：冷存剩幾公升、太空人工時與費用、放不放得進。數字一改就重算，不用重跑模擬 */
  function limits(p, o) {
    const t = T(), cold = coldOf(p), bay = bayOf(p), u = o.use; if (!cold && !bay) return '';
    const num = (id, v, max) => `<input id="${id}" type="number" min="0" max="${max}" step="1" value="${v}">`;
    const left = cold ? coldLeft(lib, cold, u.litres) : null, crew = crewTime(lib, { timesPerYear: u.times, minutesEach: u.minutes });
    const fit = bay ? fitOf(lib, bay, { format: 'MLE', units: 1, massKg: u.kg, powerW: 0 }) : null; // 樣品只是放著，不用電
    const why = fit && (fit.checks.find(c => c.ok === false)?.formula ?? fit.checks.find(c => c.ok == null)?.formula);
    return `<div class="form lim">
      ${cold ? `<label for="opL">${esc(t.opLitres)}</label><div>${num('opL', u.litres, 999)} <span class="why">${left.value == null ? esc(L(left.why)) : esc(t.opLeft(left.value.toFixed(2), left.capacity))}</span></div>` : ''}
      <label for="opN">${esc(t.opCrew)}</label><div>${num('opN', u.times, 999)}${esc(t.opTimes)} ${num('opM', u.minutes, 600)}${esc(t.opMin)}
        <span class="why">${esc(crew.hours.toFixed(1))} ${esc(t.opHours)}${crew.usd == null ? `${t.dot}${esc(L(crew.why))}` : `${t.dot}US$${esc(crew.usd.toLocaleString('en-US'))}${t.dot}${esc(t.opCap(crew.capHours))}`}</span></div>
      ${powerBlk(p, o)}
      ${safetyBlk(o)}
      ${bay ? `<label for="opK">${esc(t.opMass)}</label><div>${num('opK', u.kg, 999)} ${esc(t.opKg)} <span class="why">${esc(fit.fits === true ? t.opFits : fit.fits === false ? t.opNoFit : t.opMaybe)}${why ? `${t.dot}${esc(L(why))}` : ''}</span></div>` : ''}
    </div>`;
  }
  /** 電、散熱、資料下行：填尖峰功率與每天的資料量，照公開文件的上限判 */
  function powerBlk(p, o) {
    const t = T(), bay = bayOf(p), u = o.use; if (!bay) return '';
    const fit = fitPower(pw, bay, { watts: u.watts, duty: u.duty / 100 }), heat = heatOut(pw, bay, { watts: u.watts }), down = downlink(pw, { mbPerDay: u.mb });
    const yn = (ok, yes, no, dunno) => (ok === true ? yes : ok === false ? no : dunno);
    const worst = fit.checks.find(c => c.ok === false) ?? fit.checks.find(c => c.ok == null);
    const num = (id, v, max) => `<input id="${id}" type="number" min="0" max="${max}" step="1" value="${v}">`;
    return `<label for="opW">${esc(t.pwWatts)}</label><div>${num('opW', u.watts, 9999)} ${esc(t.pwW)}${t.gap}${num('opD', u.duty, 100)}% ${esc(t.pwDuty)}
        <span class="why">${esc(yn(fit.ok, t.pwFits, t.pwNoFit, t.pwMaybe))}${worst ? `${t.dot}${esc(t.pwScope[worst.scope] ?? worst.scope)}${t.colon}${esc(t.pwLimit(worst.need, worst.limit))}` : ''}${t.dot}${esc(t.pwAvg(fit.averageW ?? 0, fit.energyWhPerDay ?? 0))}</span>
        <span class="why">${esc(t.pwHeat)}${t.colon}${esc(yn(heat.ok, t.pwHeatOk(t.pwPath[heat.path] ?? heat.path ?? ''), t.pwHeatNo, t.pwHeatMaybe))}</span></div>
      <label for="opMb">${esc(t.pwData)}</label><div>${num('opMb', u.mb, 99999)} ${esc(t.pwMb)}
        <span class="why">${esc(t.pwSend(Math.round(down.seconds ?? 0), (down.hours ?? 0).toFixed(2)))}${t.dot}${esc(down.fits ? t.pwSendOk : t.pwSendNo)}${down.lane ? `${t.dot}${esc(t.pwLane(L(down.lanes.find(l => l.id === down.lane)?.name ?? { zh: down.lane, en: down.lane })))}` : ''}</span></div>`;
  }
  /** 安全審查：公開文件裡的關卡，照這個配方的成分逐條看 */
  function safetyBlk(o) {
    const sfT = T().safety, parts = partsOf(o); if (!parts.length) return ''; // 這一段的字在 T().safety 底下，別名不要叫 t
    const r = checkSafety(sf, { parts });
    const line = r.ok === true ? sfT.allPass : r.ok === false ? sfT.anyFail : sfT.anyUnknown;
    const li = r.checks.map(c => `<li>${esc(L(c.name))}${T().colon}<b>${esc(c.ok === true ? sfT.verdict.pass : c.ok === false ? sfT.verdict.fail : sfT.verdict.unknown)}</b>${c.gapKind ? ` ${ctx.gapTag(c.gapKind === 'noInput' ? 'notFound' : c.gapKind)}` : ''}</li>`).join('');
    return `<label>${esc(sfT.h)}</label><div><span class="why">${esc(sfT.sum(r.counts.pass, r.counts.fail, r.counts.unknown))}${T().dot}${esc(line)}</span>
      <details><summary class="why">${esc(sfT.cClause)}</summary><ul class="plain why">${li}</ul></details></div>`;
  }
  const worstLine = e => { // 有上行或回程時多一行：這一趟掉最多的是哪一段
    const w = e.result && worstLeg(e.result); if (!w || !(w.lostPct > 0)) return '';
    return `<span class="why" style="display:block">${esc(T().legWorst(L(w.name), w.lostPct.toFixed(2), w.sharePct === null ? '—' : Math.round(w.sharePct)))}</span>`;
  };
  // 這一趟每一段別人怎麼做：掉最多的那一段排最前面（alongMission 排好的）。預設收起來，點開才看。
  // 這一塊不碰計算，純粹是把公開文件裡查得到的前例擺在同一個畫面上——使用者在看自己這一趟的結果時，順手看得到別人在同一段做過什麼。
  function priorBlk(e) {
    if (!e.result) return '';
    const paT = T().prior, sections = alongMission(pa, missionLegs(e.result));
    if (!sections.length) return '';
    const n = tally(sections);
    const one = x => {
      const gates = x.gates.map(g => gateNames.get(g)).filter(Boolean).map(g => esc(L(g))).join('、');
      return `<li><b>${esc(L(x.what))}</b>
        <span class="why" style="display:block">${esc(L(x.device))}${T().dot}${x.codeNames.map(c => esc(L(c.name))).join('、')}${x.basis === 'inferred' ? `${T().dot}${esc(paT.inferredTag)}` : ''}</span>
        <span class="why" style="display:block">${esc(paT.why)}${T().colon}${esc(L(x.why))}</span>
        ${gates ? `<span class="why" style="display:block">${esc(paT.gate)}${T().colon}${gates}</span>` : ''}
        <span class="why" style="display:block"><a href="${esc(x.source.url)}" target="_blank" rel="noopener">${esc(x.source.title)}</a>${T().dot}${esc(L(x.where))}</span></li>`;
    };
    const blocks = sections.map(s => `<li><b>${esc(L(s.name))}</b> <span class="why">${esc(paT.legLost(s.lostPct.toFixed(2)))}</span>
      <ul class="plain">${s.entries.map(one).join('')}</ul></li>`).join('');
    const gaps = pa.gaps.map(g => `<li class="why">${esc(L(g.why))} ${ctx.gapTag(g.gapKind)}</li>`).join('');
    // 24 筆全展開會比卡片還長，所以內容自己捲：卡片的其他欄位要留得到
    return `<details><summary class="why">${esc(paT.h)}${T().colon}${esc(paT.sum(n.entries, n.devices, n.legs))}</summary>
      <div style="max-height:38vh;overflow:auto">
        <span class="why" style="display:block">${esc(paT.lead)}</span>
        <ul class="plain">${blocks}</ul>
        <span class="why" style="display:block">${esc(paT.gapsH)}</span><ul class="plain">${gaps}</ul></div></details>`;
  }
  const results = p => (byPlace.get(p.id) ?? []).map(e => `<li>${esc(L(e.cand.label))}${e.setC ? `${T().dot}${e.setC.value} °C` : ''}${e.ret ? `${T().dot}${esc(L(trip.modes[e.ret].name))}` : ''}${T().dot}${esc(T().daysN(e.days))}${T().colon}${e.error ? esc(T().labFail) : e.result ? `${ctx.badge(e.result.final)} ${leftOf(e.result)}` : esc(T().labRun)}${worstLine(e)}${priorBlk(e)}</li>`).join('');

  // ── 右邊欄：所有實驗，與真實太空站的比較 ──
  // 外框（比較表、表頭、按鈕）只畫一次：算到一半時整塊重畫的話，按鈕會在按下到放開之間被換掉，瀏覽器就不送 click
  function shell() {
    const t = T(), p = real.pullsPerStudyPerYear, f = real.payloadsAllFields, w = real.leftOnGround, ich = real.ichPullsYear1;
    return `<table class="cmp"><thead><tr><th>${esc(t.labRealH)}</th><th>${esc(t.labHereH)}</th></tr></thead><tbody>
      <tr><td>${esc(t.realPulls(p.low, p.high, ich.value))}</td><td>${esc(t.herePulls)}</td></tr>
      <tr><td>${esc(t.realLoads(f.low, f.high, w.low, w.high))}</td><td id="labN"></td></tr></tbody></table>
      <div class="scroll lablist" id="labList"><table><thead><tr><th>${esc(t.colPlace)}</th><th>${esc(t.colCand)}</th><th class="num">${esc(t.colTemp)}</th><th class="num">${esc(t.colDays)}</th><th class="num">${esc(t.colLeft)}</th><th>${esc(t.colVerdict)}</th></tr></thead><tbody id="labRows"></tbody></table></div>
      <p class="why" id="labNone">${esc(t.labEmpty)}</p><div id="labBest"></div><p class="why" id="labSpec" hidden><span class="sw" style="--c:var(--spec-real)"></span>${esc(t.specReal)}${esc(t.semi)}<span class="sw" style="--c:var(--spec-pred)"></span>${esc(t.specPred)}</p>${ctx.gapKey()}
      <div class="row2"><button type="button" class="btn" id="labAll">${esc(t.labAll(places.length + 1))}</button><button type="button" class="btn" id="labCsv">${esc(t.labCsv)}</button><button type="button" class="btn" id="labDaily">${esc(t.labDaily)}</button></div>`;
  }
  // 排序：在允許範圍內的排前面，同樣範圍內再比剩下含量；算不出來的排後面，還在算的排最後
  const score = e => (e.result?.final.remainingPct == null ? (e.result || e.error ? -1 : -2) : (e.result.final.verdict === 'within' ? 1000 : 0) + e.result.final.remainingPct);
  const order = (a, b) => score(b) - score(a) || b.n - a.n;
  function best() { // 在允許範圍內的裡面最好與最差的那一格，給一行結論用（沒有一格在範圍內就不寫）
    const ok = [...exps.values()].filter(e => e.result?.final.remainingPct != null && e.result.final.verdict === 'within');
    if (ok.length < 2) return '';
    const s = ok.sort((a, b) => b.result.final.remainingPct - a.result.final.remainingPct), hi = s[0], lo = s[s.length - 1], t = T();
    const gap = hi.result.final.remainingPct - lo.result.final.remainingPct;
    return `<p class="why">${esc(t.labBest(placeName(hi.place), hi.result.final.remainingPct.toFixed(2), placeName(lo.place), lo.result.final.remainingPct.toFixed(2), gap.toFixed(2)))}</p>`;
  }
  /** 這一列的配方有幾成建立在實際量測上：越紅＝實際案例越多，越白＝越靠推測 */
  function swatch(e) { const sp = ctx.tint(e.cand, e.result); return sp ? `<span class="sw" style="--c:${esc(sp.css)}" title="${esc(T().specPct(sp.pct))}"></span>` : ''; }
  function rows() { // 只換實驗那幾列與計數
    const t = T(), v = [...exps.values()].sort(order), done = v.filter(e => e.result || e.error).length, list = $('labList');
    $('labN').textContent = t.hereN(v.length, done, lab.size); $('labNone').hidden = !!v.length; list.hidden = !v.length;
    for (const id of ['labCsv', 'labDaily']) $(id).disabled = !v.length;
    const top = list.scrollTop; // 換掉表格內容時捲軸會跳回最上面
    $('labRows').innerHTML = v.slice(0, 300).map(e => `<tr data-p="${esc(e.place.id)}"><td>${esc(placeName(e.place))}</td><td>${swatch(e)}${esc(L(e.cand.label))}</td><td class="num">${e.setC ? `${e.setC.value} °C` : e.place.outside ? '—' : esc(t.labCabin)}${e.ret ? `<br><span class="why">${esc(L(trip.modes[e.ret].name))}</span>` : ''}</td><td class="num">${e.days}</td>
      <td class="num">${e.error ? esc(t.labFail) : !e.result ? esc(t.labRun) : leftOf(e.result)}</td><td>${e.result ? ctx.badge(e.result.final, true, ctx.judge(e)) : ''}</td></tr>`).join('');
    list.scrollTop = top;
    $('labSpec').hidden = !$('labRows').querySelector('.sw'); // 自己配的配方才有光譜顏色，沒有就不要放圖例
    $('labBest').innerHTML = best();
  }
  function draw(full = false) { // full：換語言，外框與整張卡片重畫
    if (open?.place.outside && ctx.plan().where !== 'outside') close(); // 從艙外換回艙內：艙外那張卡片要關掉，不然寫的是另一個地方
    if (full || !$('labRows')) $('labBody').innerHTML = shell();
    rows();
    if (open) { if (full) $('card').innerHTML = card(); $('cardRes').innerHTML = results(open.place); plot(open.place); }
  }

  // ── 操作 ──
  document.addEventListener('click', ev => {
    const id = ev.target.closest('button')?.id;
    if (id === 'cardX') close(); else if (id === 'cardRun' && open) put(open.place, open.cands, open.days, open.t, open.ret, open.up); else if (id === 'cardAll' || id === 'labAll') all(); else if (id === 'labCsv') csv(false); else if (id === 'labDaily') csv(true);
    const row = ev.target.closest('#labBody tr[data-p]'); if (row) { const p = row.dataset.p === 'outside' ? OUT : [...byPlace.values()].flat().find(e => e.place.id === row.dataset.p)?.place; if (p) go(p); }
  });
  document.addEventListener('change', ev => {
    if (!open) return; const el = ev.target;
    const op = { opL: 'litres', opN: 'times', opM: 'minutes', opK: 'kg', opW: 'watts', opD: 'duty', opMb: 'mb' }[el.id];
    if (op) { open.use[op] = Math.max(0, Math.min(op === 'mb' ? 99999 : op === 'watts' ? 9999 : 999, Math.round(+el.value) || 0)); el.value = open.use[op]; const box = $('card').querySelector('.lim'); if (box) box.outerHTML = limits(open.place, open); return; }
    if (el.id === 'cardU') { open.up = el.value; $('card').innerHTML = card(); draw(); } else if (el.id === 'cardR') { open.ret = el.value; $('card').innerHTML = card(); draw(); } else if (el.id === 'cardT') open.t = +el.value; else if (el.id === 'cardD') { open.days = Math.max(1, Math.min(1095, Math.round(+el.value) || open.days)); el.value = open.days; }
    else if (el.dataset.c !== undefined && el.closest('#card')) { const i = +el.dataset.c; open.cands = el.checked ? [...new Set([...open.cands, i])] : open.cands.filter(x => x !== i); if (!open.cands.length) { open.cands = [i]; el.checked = true; } }
  });
  function go(p) { if (p.outside) { ctx.setWhere('outside'); show(p); return; } ctx.setWhere('cabin'); stage.inside?.goto(p.module, p.point, p.normal).then(() => show(p)); }

  /** 點到艙裡的東西：先往它飛過去（停在它前面約 0.9 公尺、面向它，擋到牆就退到走道），卡片同時打開 */
  function over(h, p) { if (p) { stage.inside?.goto(h.module ?? p.module, h.point, h.normal); show(p); } }

  /** 太空站裡點到的東西（inside.js 的回傳）。艙口：開著的飛過去；希望號的氣閘：送到艙外 */
  function pick(h) {
    if (!h) return;
    if (h.kind === 'mark') { over(h, [...byPlace.values()].flat().find(e => e.place.id === h.key)?.place); return; }
    if (h.kind === 'hatch') { if (h.to === 'outside') go(OUT); else if (h.to && h.state === 'open') stage.inside?.goto(h.to); else stage.inside?.goto(h.module, h.point, h.normal); return; } // 關著的艙口過不去，但飛過去看得到它、提示框會寫另一頭真的是什麼
    over(h, placeOf(h, places, iss));
  }
  function hover(h, x, y) {
    const el = $('vtip'); if (!h) { el.hidden = true; return; } const t = T();
    const shut = h.kind === 'hatch' && h.to !== 'outside' && !(h.to && h.state === 'open') && (h.to ? t.tipClosedTo(L(names.get(h.to) ?? { zh: h.to, en: h.to })) : t.tipClosed(behind.has(`${h.module}:${h.face}`) ? L(behind.get(`${h.module}:${h.face}`) ?? { zh: '', en: '' }) : ''));
    const what = h.kind === 'mark' ? t.tipMark((byPlace.get(h.key) ?? []).length) : h.kind === 'hatch' ? (h.to === 'outside' ? t.tipAirlock : h.to && h.state === 'open' ? t.tipHatch(L(names.get(h.to) ?? { zh: h.to, en: h.to })) : shut) : null;
    const name = h.kind === 'mark' || h.kind === 'hatch' ? '' : L(placeOf(h, places, iss).label);
    el.innerHTML = `${name ? `<b>${esc(name)}</b><br>` : ''}${esc(what ?? t.tipPut)}`; el.hidden = false;
    const b = $('stage').getBoundingClientRect(); el.style.left = `${Math.max(4, Math.min(x - b.left + 14, b.width - el.offsetWidth - 4))}px`; el.style.top = `${Math.min(y - b.top + 16, b.height - el.offsetHeight - 4)}px`;
  }
  /** 準心瞄到的這個點叫什麼（第一人稱用；艙口與既有實驗點不回名字，那兩種另有提示） */
  function labelOf(h) { return !h || h.kind === 'mark' || h.kind === 'hatch' ? null : L(placeOf(h, places, iss).label); }
  draw();
  return { pick, hover, draw, close, labelOf, get size() { return lab.size; }, reset(next) { raw = next; lab.reset(next); }, places, show };
}

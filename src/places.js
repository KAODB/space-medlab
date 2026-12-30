// 太空站裡可以放實驗的地方：data/iss.json 的每一個機架位（代號、裝了什麼、那個設備能設定幾度），加上它在 3D 模型裡的位置。純資料處理，不碰畫面。
// 機架位在模型裡的位置照各艙的幾何算：艙軸、機架前緣離艙軸多遠、第 1 格在哪一頭、格距。第 1 格都在靠節點二號的那一頭：
// 命運號用模型裡 EXPRESS 2、1、6 號架（O1、O2、O4）與 7、11B 號架（P2、P4）對過，哥倫布號用 3、9B、10B 號架對過，節點二號用組員睡艙的門（第 5 格）對過，
// 希望號用 bays.js 從甲板立柱量的格位；節點三號用模型裡的 T2 跑步機（F5）與 WHC 馬桶隔間（F4）對過，節點一號用四面的機架框對過。
import { rackSlots } from './bays.js';
import { nameOf, rackOf } from './parts.js';

/** iss.json 的艙代號 → modules.json 的艙代號 */
export const MODULE_OF = Object.freeze({ destiny: 'destiny', columbus: 'columbus', 'kibo-pm': 'kibo', node1: 'node1', node2: 'node2', node3: 'node3' });
const DIR = { O: [0, 1, 0], D: [0, -1, 0], P: [1, 0, 0], S: [-1, 0, 0], F: [0, 0, 1], A: [0, 0, -1] };
// axis：艙軸沿哪一軸（0 x、2 z）；at：艙軸通過的點；face：機架前緣離艙軸幾公尺；bay(b)：第 b 格的中心在艙軸上的座標；w：那一格的面有多寬。全站座標，公尺
// w 只用在「點得到」的靶面（inside.js 在機架前緣擺一張看不見的面），不是量到的機架尺寸：照上面 bay() 的格距減 3 公分，格距本身就是國際標準機櫃 ISPR 的 1.046 公尺上下
const GEO = {
  destiny: { axis: 2, at: [0, 0, 0], face: 1.09, bay: b => 10.2 - (b - 1) * 1.063, w: 1.03 },
  columbus: { axis: 0, at: [0, 0, 16.216], face: 1.12, bay: b => -3.68 - (b - 1) * 1.085, w: 1.05 },
  node1: { axis: 2, at: [0, .012, 0], face: 1.05, bay: () => -.72, w: 1 },
  node2: { axis: 2, at: [0, 0, 0], face: b => (b === 5 ? .79 : 1.06), bay: b => (b === 5 ? 13.4 : 14.33), w: b => (b === 5 ? .7 : .9) }, // 第 5 格是組員睡艙：門比機架面凹進去，也比較窄
  node3: { axis: 0, at: [0, .013, 1.16], face: 1, bay: b => (b === 5 ? 3.44 : 4.53), w: 1.05 },
};
const FACE_H = 1.6; // 靶面多高：照希望號 EXPRESS 機櫃箱體量到的 1.602–1.606（bays.js）
const PRESETS = [4, -20, -80, 37]; // 有溫度範圍的設備，先給這幾檔：冷藏、冷凍、深冷凍、體溫
const PART_RACK = [[/Rack_WHC/i, 'NOD3F4'], [/RackCOLBERT/i, 'NOD3F5']]; // 馬桶隔間與 T2 跑步機伸出機架面、佔住走道：點到它們要算自己那一格，不要被吸到隔壁
const PART_FAC = [[/Merlin/i, 'merlin'], [/Glacier/i, 'glacier'], [/Polar/i, 'polar'], [/Iceberg/i, 'iceberg'], [/KUBIK/i, 'kubik'], [/MELFI/i, 'melfi'], [/Biolab/i, 'biolab']];
const bi = (zh, en) => ({ zh, en });
const add = (a, b, k = 1) => a.map((v, i) => +(v + b[i] * k).toFixed(4));

/** 一個機架位在全站座標裡的位置：前緣中心 point，朝艙內的 normal，再加靶面的寬高 */
export function spotOf(module, face, bay, kiboAt = [0, 0, 0]) {
  const n = DIR[face]; if (!n) throw new Error(`places：沒有「${face}」這一面`);
  if (module === 'kibo') { const s = rackSlots().find(r => r.wall === face && r.bay === bay); if (!s) throw new Error(`places：希望號沒有 ${face}${bay}`); return { point: add(s.center, kiboAt), normal: s.normal.map(v => -v), width: +(s.width - .03).toFixed(4), height: FACE_H }; }
  const g = GEO[module]; if (!g) throw new Error(`places：不知道「${module}」的機架怎麼排`); if (n[g.axis]) throw new Error(`places：${module} 的 ${face} 面跟艙軸平行`);
  const p = [...g.at]; p[g.axis] = g.bay(bay);
  return { point: add(p, n, typeof g.face === 'function' ? g.face(bay) : g.face), normal: n.map(v => -v || 0), width: typeof g.w === 'function' ? g.w(bay) : g.w, height: FACE_H };
}

/** 設備能設定的溫度：有設定點的用設定點（MELFI 的 +2／−35／−95），有範圍的給 PRESETS 落在範圍裡的那幾檔。沒有溫控＝空陣列 */
export function tempsOf(fac, sources = []) {
  const e = fac?.environment ?? {}, src = ids => sources.find(s => s.id === ids?.[0]) ?? null, name = fac.name;
  if (typeof e.setPoints?.value === 'string') return (e.setPoints.value.match(/[+-]?\d+(\.\d+)?/g) ?? []).map(Number).map(v => ({ value: v, source: src(e.setPoints.sourceIds),
    note: bi(`${name.zh}的設定點 ${v} °C（規格，不是量測）。${e.setPoints.note.zh}`, `${name.en} set point ${v} °C (a specification, not a measurement). ${e.setPoints.note.en}`) }));
  const lo = e.tempMinC ?? e.cbefTempMinC, hi = e.tempMaxC ?? e.cbefTempMaxC;
  if (!Number.isFinite(lo?.value) || !Number.isFinite(hi?.value)) return [];
  return PRESETS.filter(v => v >= lo.value && v <= hi.value).sort((a, b) => b - a).map(v => ({ value: v, source: src(lo.sourceIds),
    note: bi(`設在 ${v} °C：${name.zh}能設 ${lo.value} 到 ${hi.value} °C（規格，不是量測）。${lo.note.zh}`, `Set to ${v} °C: ${name.en} can be set from ${lo.value} to ${hi.value} °C (a specification, not a measurement). ${lo.note.en}`) }));
}

/**
 * 這一格的機架之外還架了什麼（iss.json 的 contents 有 facilityId 的那幾筆，例如 KUBIK 架在 Columbus 地板系統架前）：
 * 把那台設備能設的溫度也算進這一格，每一檔標是哪一台，不然公開資料把那一格記成系統機架、它的 6–38 °C 就永遠選不到
 */
const guestTemps = (p, fac, sources) => (p.contents ?? []).flatMap(c => {
  const g = c.facilityId ? fac.get(c.facilityId) : null;
  return g ? tempsOf(g, sources).map(x => ({ ...x, facility: g.id, fac: g.name, via: c.name })) : [];
});

/** 全站的機架位：iss.json 的每一格（空格不算），每一格一個 { id, module, code, face, bay, kind, facility, rackTag, asOf, label, point, normal, width, height, temps } */
export function placesOf(iss, modulesJson) {
  const kiboAt = modulesJson.modules.find(m => m.id === 'kibo')?.position ?? [0, 0, 0], fac = new Map(iss.facilities.map(f => [f.id, f])), out = [];
  for (const m of iss.modules) {
    const module = MODULE_OF[m.id]; if (!module) continue;
    for (const p of m.positions) {
      if (p.kind === 'empty') continue;
      const f = fac.get(p.occupant?.facilityId) ?? null, what = p.occupant?.rackTag ?? f?.name ?? bi(p.label2014 ?? p.code, p.label2014 ?? p.code);
      out.push({ id: p.code, module, code: p.code, face: p.face, bay: p.bay, kind: p.kind, facility: f?.id ?? null, rackTag: p.occupant?.rackTag ?? null, asOf: p.occupant?.asOf ?? null,
        label: typeof what === 'string' ? bi(`${p.code}・${what}${f ? `（${f.name.zh}）` : ''}`, `${p.code} · ${what}${f ? ` (${f.name.en})` : ''}`) : bi(`${p.code}・${what.zh}`, `${p.code} · ${what.en}`),
        ...spotOf(module, p.face, p.bay, kiboAt), temps: [...(f ? tempsOf(f, iss.sources) : []), ...guestTemps(p, fac, iss.sources)] });
    }
  }
  return out;
}

const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
/**
 * 畫面上點到的東西 → 一個可以放實驗的地方。hit＝inside.js 的回傳（module、part、kind、point、normal；希望號的機架面另有 rack）。
 * 點到機架：就是那一格（環境用那一格自己量到的）。點到 EXPRESS 架裡的設備：算在那一格裡，冷凍櫃、培養箱用它自己能設的溫度。
 * 點到牆、燈、別的零件：也可以放（太空人會把東西黏在牆上），環境用整艙的，不借旁邊那一格的量測
 */
export function placeOf(hit, places, iss) {
  const mine = places.filter(p => p.module === hit.module), tag = rackOf(hit.part ?? ''), named = PART_RACK.find(([re]) => re.test(hit.part ?? ''))?.[1] ?? null;
  const inRack = (hit.placeId && mine.find(p => p.id === hit.placeId)) || (named && mine.find(p => p.code === named)) || (hit.rack && mine.find(p => p.code === hit.rack)) || (tag && mine.find(p => p.rackTag === `ER-${tag.slice(8)}`)) || null;
  const near = inRack ?? mine.map(p => [p, dist2(p.point, hit.point)]).filter(([, d]) => d < 1.69).sort((a, b) => a[1] - b[1])[0]?.[0] ?? null;
  const facId = PART_FAC.find(([re]) => re.test(hit.part ?? ''))?.[1] ?? null, f = facId ? iss.facilities.find(x => x.id === facId) : null;
  if ((hit.rack || hit.kind === 'rack') && near && !f) return { ...near, fieldId: near.code, part: hit.part ?? null };
  const part = hit.rack ? bi(hit.rack, hit.rack) : hit.part ? nameOf(hit.part, hit.kind) : bi('牆面', 'Wall'), what = f ? f.name : part;
  const at = inRack ?? near;
  return {
    id: `${hit.module}:${hit.part || hit.rack || 'wall'}:${hit.point.map(v => v.toFixed(1)).join(',')}`, module: hit.module, code: inRack?.code ?? null, fieldId: inRack?.code ?? null,
    kind: hit.kind, part: hit.part ?? null, facility: f?.id ?? null, asOf: inRack?.asOf ?? null, point: hit.point, normal: hit.normal, temps: f ? tempsOf(f, iss.sources) : [],
    label: at ? bi(`${what.zh}（${inRack ? '在' : '靠近'} ${at.code}）`, `${what.en} (${inRack ? 'in' : 'near'} ${at.code})`) : what,
  };
}

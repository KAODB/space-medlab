// 太空站艙內模型的零件：照 NASA 模型自己的網格名分成機櫃、設備、艙口、燈、牆，並寫成看得懂的名字。純文字處理，不碰畫面。
// 名字只是模型裡叫什麼（例如 EXPRESS_Racks_ATLAS_1_Merlin），設備的規格不從這裡來：規格在 data/iss.json，有出處。

export const KINDS = Object.freeze(['rack', 'part', 'hatch', 'light', 'wall']);
const AUTO = /^(mesh|Object|Group|Cube|Cylinder|Plane)(_|\d|$)/i; // 匯出器自動編的名字

/** 這塊網格是哪一類。name＝網格（或它的上一層）的名字，mat＝材質名 */
export function kindOf(name = '', mat = '') {
  const n = AUTO.test(name) ? '' : String(name); // mesh_0_4 這種匯出器自動編的名字沒有意思（希望號整艙就是這樣），照材質名分
  if (/Hatch|Module_Connect|_Hub[A-Z]*$|Hub(FWD|AFT|PRT|SBD|ZNH|NDR)|CrewLock/i.test(n)) return 'hatch';
  if (/Lights|LIGHTS|Emissive|Illum|InsideLight/.test(n) || (!n && /Light/i.test(mat))) return 'light'; // Veggie_Lightcap 是種菜的設備，不是燈
  if (/Bulkhead|Patches|PressureHull|MainFrame|Wall_|Elbow|Enclosure|Metals?$|Metals_|Handles|Wires|Screens|MSS_AV|Cutout|NoLookum|Interior$|_Int_Cabin$|_MLI$|^Node\d_Int$/i.test(n) || /NoRack(DECK|OVHD|STBD|PORT)/.test(n)) return 'wall'; // NoRack 要分大小寫：Nanoracks 裡也有 noracks
  if (/_Base$|_Int_Racks?_?\d*$|_Int_Rack[A-Z_]|Racks_(Nadir|Stbd|Port|Zenith)$|stowage_rack|CollapsedForUnity|^JLP_Int_Racks$|Rack(ZTH|NDR|SBD|PRT|ZNH|MID|FWD|COLBERT|_WHC)$/i.test(n)) return 'rack';
  if (!n) return /Rack/i.test(mat) ? 'rack' : /Bulkhead|Hub|Metal/i.test(mat) ? 'wall' : 'part';
  return 'part';
}

// 字首：模型裡同一類東西的共同開頭，拿掉以後剩下的才是那一件的名字
const PREFIX = [
  [/^EXPRESS_Racks?_ATLAS_(\d+B?)_/, m => ({ zh: `EXPRESS 機櫃 ${m[1]}`, en: `EXPRESS Rack ${m[1]}` })],
  [/^EXPRESS_Racks?_ATLAS_/, () => ({ zh: 'EXPRESS 機櫃', en: 'EXPRESS Rack' })],
  [/^Node2_(Int_)?Cr[wr]Qtr_/, () => ({ zh: '組員睡艙', en: 'Crew quarters' })],
  [/^Bishop_Airlock_?/, () => ({ zh: '畢肖普氣閘', en: 'Bishop airlock' })],
  [/^(US_Lab_Int_|USLab_|Node\d_Int__?|Node\d_|Node3_Int__|Airlock_Int_|Airlock_|PMM_|JLP_Int_|JLP_|Columbus_CollapsedForUnity_?|Columbus_|JPM_Int_|JPM_|Cupola_Int_|Cupola_|BEAM_|Bishop_)/, () => null],
];
// 字首剝掉以後還留在前面的方位詞（FWD_Bulkhead、Nadir_Metals…）：那是模型在講哪一面，不是那一件叫什麼
const SIDE = /^(FWD|AFT|PRT|SBD|ZNH|NDR|Forward|Aft|Port|Stbd|Starboard|Zenith|Nadir|Deck|Overhead)_|_(FWD|AFT|PRT|SBD|ZNH|NDR|Forward|Aft|Port|Stbd|Starboard|Zenith|Nadir|Deck|Overhead)$/gi;
const WORDS = { Base: { zh: '機櫃框', en: 'rack frame' }, Rack: { zh: '機櫃', en: 'rack' }, Glass: { zh: '玻璃', en: 'glass' }, Hoses: { zh: '軟管', en: 'hoses' }, Camera: { zh: '攝影機', en: 'camera' }, Mount: { zh: '座', en: 'mount' },
  // 這幾個縮寫的中文照 data/iss.json 的設備名寫（那裡每一條都有出處）；沒收在 iss.json 的硬體就照模型自己的英文名，不自己翻
  MELFI: { zh: '零下八十度實驗冷凍庫（MELFI）', en: 'MELFI' }, Merlin: { zh: 'MERLIN 培養／冷藏／冷凍櫃', en: 'MERLIN' }, Polar: { zh: 'Polar 冷凍櫃', en: 'Polar freezer' },
  Glacier: { zh: 'Glacier 冷凍櫃', en: 'Glacier freezer' }, Iceberg: { zh: 'Iceberg 冷凍櫃', en: 'Iceberg freezer' }, WORF: { zh: '窗口觀測研究設施（WORF）', en: 'WORF' },
  CASA: { zh: '備用睡眠艙（CASA）', en: 'CASA' }, EDR2: { zh: '歐洲抽屜機架（EDR2）', en: 'EDR2' }, MLI: { zh: '多層隔熱毯（MLI）', en: 'MLI blanket' }, RackCOLBERT: { zh: '跑步機（T2／COLBERT）', en: 'T2/COLBERT treadmill' }, WHC: { zh: '廢物與衛生間（WHC）', en: 'WHC' }, NoDoor: { zh: '無門', en: 'no door' }, CevisMount: { zh: 'CEVIS 腳踏車架', en: 'CEVIS mount' }, CEVISBike: { zh: 'CEVIS 腳踏車', en: 'CEVIS cycle ergometer' }, Drawer: { zh: '抽屜', en: 'drawer' }, Locker: { zh: '置物櫃', en: 'locker' }, Generic: { zh: '', en: '' } };

// 模型內部沒有意思的名字（mesh_12、MainFrame_Lower_Port、Patches、Racks_004、RackLIGHTS…）不給人看：照它是哪一類寫成「艙壁」「艙內設備」
const PLAIN = { wall: { zh: '艙壁', en: 'Module wall' }, part: { zh: '艙內設備', en: 'Equipment' }, light: { zh: '照明', en: 'Light' }, hatch: { zh: '艙口', en: 'Hatch' }, rack: { zh: '機架', en: 'Rack' } };
const NOISE = /^((mesh|Object|Group|Cube|Cylinder|Plane)(_|\d|$)|MainFrame|Patches|Metals?(_|$)|Elbows?|Wires|Screens|Racks?_?\d*$|Rack(LIGHTS|ZTH|NDR|SBD|PRT|ZNH|MID|FWD)|Lights|Module_?Connect|Bulkhead|PressureHull|Enclosure|NoRack|Cutout|Interior$|Int(_Cabin)?$|Cabin$|(Metal_)?Hatch|Hub|MSS_AV|NadirCOL|NoLookum|CollapsedForUnity|Backing$|WC_?\d*$|Wall$|Handles|CrewLock|se_\d+_|(Forward|Aft|Zenith|Nadir|Port|Stbd|Starboard|Deck|Overhead)\d*$)/i;

/** 看得懂的名字：{ zh, en }。kind＝kindOf() 的分類。模型內部的名字換成分類名；其他認不出來的照模型的名字寫，底線換成空格 */
export function nameOf(name = '', kind = kindOf(name)) {
  let rest = String(name), group = null;
  for (const [re, f] of PREFIX) { const m = rest.match(re); if (m) { group = f(m); rest = rest.slice(m[0].length); break; } }
  rest = rest.replace(SIDE, '').replace(/^_+|_+$/g, '');
  if (!rest || NOISE.test(rest)) return group ? { ...group } : { ...(PLAIN[kind] ?? PLAIN.part) };
  if (/^(Lft|Rgt)Door/.test(rest)) return group ? { zh: `${group.zh}的門`, en: `${group.en} door` } : { zh: '門', en: 'Door' };
  const words = rest.split('_').filter(Boolean), zh = [], en = [];
  for (const w of words) { const t = WORDS[w]; if (t) { if (t.zh) zh.push(t.zh); if (t.en) en.push(t.en); } else { zh.push(w); en.push(w); } }
  const z = zh.join(' ').replace(/\s+(\d+)$/, ' $1'), e = en.join(' ');
  if (!group) return { zh: z || String(name), en: e || String(name) };
  return { zh: z ? `${group.zh}：${z}` : group.zh, en: e ? `${group.en}: ${e}` : group.en };
}

/** 機櫃代號（希望號的 24 格另有 bays.js 的 JPM1F1 這種代號）：EXPRESS 機櫃回 EXPRESS-1 這種，認不出來回 null */
export function rackOf(name = '') {
  const m = String(name).match(/^EXPRESS_Racks?_ATLAS_(\d+B?)_/); return m ? `EXPRESS-${m[1]}` : null;
}

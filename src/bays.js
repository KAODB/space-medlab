// 希望號艙內的機櫃位置與走道範圍：純幾何，不碰畫面（inside.js 與 places.js 用它，測試直接讀它）。
// 機櫃的位置不是排的，是從模型的甲板立柱量出來的：7 根立柱、6 個機櫃間，間距 1.04–1.09 公尺，
// 等於國際標準機櫃 ISPR 的寬 1.046 公尺（量法在 dev/deck-bays.py）。
// 座標同 interior.js：+X 朝氣閘、+Y 天頂、+Z 太空站前進方向。單位公尺。

/** 機櫃間的分界，沿艙軸（模型座標） */
export const BAYS = Object.freeze([0.80, 1.84, 2.907, 3.993, 5.053, 6.107, 7.15]);
/** 機櫃前緣離艙軸多遠：JPM_Racks_01 在四面的中位是 0.877–0.917 */
export const FACE = 0.91;
/** 四面牆，照太空站的叫法：前 F、後 A、天花板 O、甲板 D。n＝朝牆外的法線，u＝牆面上跟艙軸垂直的那個方向 */
export const WALLS = Object.freeze({
  F: Object.freeze({ n: [0, 0, 1], u: [0, 1, 0] }),
  A: Object.freeze({ n: [0, 0, -1], u: [0, 1, 0] }),
  O: Object.freeze({ n: [0, 1, 0], u: [0, 0, 1] }),
  D: Object.freeze({ n: [0, -1, 0], u: [0, 0, 1] }),
});
/** 鏡頭能到哪裡：走道裡，離機櫃前緣至少 15 公分 */
export const ROOM = Object.freeze({ x0: 0.35, x1: 7.95, r: FACE - 0.15 });
/** 兩個艙口：往節點二號、往氣閘（往氣閘就是送出艙外，位置同 interior.js 的 AIRLOCK） */
export const HATCHES = Object.freeze([
  Object.freeze({ id: 'node2', at: [0.12, 0, 0], n: [1, 0, 0], half: 0.55 }),
  Object.freeze({ id: 'airlock', at: [8.2, -0.4, 0], n: [-1, 0, 0], half: 0.55 }),
]);
/** 暫定的位置代號：艙（JPM1）＋面＋從節點二號那頭數來第幾個。真的代號與裝了什麼由 data/iss.json 給 */
export const rackId = (wall, bay) => `JPM1${wall}${bay}`;
/** 鏡頭的起點：走道靠節點二號那頭，看向氣閘 */
export const HOME = Object.freeze({ at: [1.0, 0.05, 0.1], yaw: 0, pitch: -0.04 });

/** 24 個機櫃位置：每個一張朝走道的面，點得到 */
export function rackSlots() {
  const out = [];
  for (const [w, { n, u }] of Object.entries(WALLS)) for (let b = 1; b < BAYS.length; b++) {
    const x0 = BAYS[b - 1], x1 = BAYS[b];
    out.push(Object.freeze({ id: rackId(w, b), wall: w, bay: b, x0, x1, width: x1 - x0,
      center: Object.freeze([(x0 + x1) / 2 + n[0] * FACE, n[1] * FACE, n[2] * FACE]), normal: n, up: u }));
  }
  return Object.freeze(out);
}

/** 這個艙口通往哪一艙：艙口的模型屬於隔壁那一艙時，它的接口寫的是「通往我這一艙」，要反過來 */
export const hatchTo = (port, meshModule, here) => (port.to === here ? meshModule : port.to);

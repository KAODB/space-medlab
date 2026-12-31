// 第一人稱的手：掛在鏡頭上，跟著鏡頭走，所以永遠在畫面右下。指間捏著一支樣品瓶。
//
// 為什麼要有：艙內本來就點得到任何一面牆（places.js 的 placeOf 連「牆面」都收），
// 但畫面上沒有任何東西告訴人這件事。有一隻手拿著東西，加上畫面中央的準心，
// 「看著哪裡就可以把它放在哪裡」才看得出來。
//
// 這是程式畫出來的幾何（前臂、手掌、五指都是圓柱與球），不是掃描的真手，
// 也不是 NASA 的素材。皮膚與袖子的顏色是挑的，不是量到的。
//
// 怎麼擺：先在「手掌在原點、手指朝 −Z、手背朝 +Y」這個好推理的姿勢裡造出所有零件，
// 再用外層 group 的一組歐拉角整個轉到畫面右下。要調位置就只動 POSE。
import * as T from 'three';

const SKIN = 0xc2906f, SLEEVE = 0x39445c, GLASS = 0xe4ebee; // 艙內組員穿短袖 polo 衫、不戴手套；深藍是站上常見的一種袖子
export const POSE = Object.freeze({ pos: [.165, -.175, -.40], rot: [-.22, .80, .30] }); // rot.y 是正的：手腕朝畫面右外，不是往中間伸

export function createHand(camera, { scene = null } = {}) {
  const group = new T.Group(); group.name = 'firstPersonHand';
  const rig = new T.Group(); group.add(rig); // 造零件用的姿勢；外層 group 負責擺到畫面右下
  const junk = [];
  const skin = new T.MeshStandardMaterial({ color: SKIN, roughness: .76, metalness: 0, emissive: 0x160d07 }); // 一點自發光：飄到暗的角落時手不要整隻黑掉
  const sleeve = new T.MeshStandardMaterial({ color: SLEEVE, roughness: .93, metalness: 0, emissive: 0x05070c });
  const glass = new T.MeshPhysicalMaterial({ color: GLASS, roughness: .12, metalness: 0, transmission: .7, thickness: .004, transparent: true, opacity: .95 });
  junk.push(skin, sleeve, glass);

  const put = (geo, mat, pos, rot, parent = rig) => {
    const m = new T.Mesh(geo, mat);
    m.position.fromArray(pos); if (rot) m.rotation.fromArray(rot);
    m.renderOrder = 10; // 手離鏡頭很近，畫在場景之上，不要被牆的深度吃掉
    parent.add(m); junk.push(geo); return m;
  };
  const bone = (r, len, pos, rot, parent) => put(new T.CapsuleGeometry(r, len, 3, 10), skin, pos, rot, parent);

  // 手掌：薄一點的盒，手指那一頭在 −Z
  put(new T.BoxGeometry(.075, .026, .092), skin, [0, 0, 0], null);
  put(new T.BoxGeometry(.062, .024, .030), skin, [.004, 0, .052], null); // 腕
  // 袖口：只留一小截。前臂不畫——第一人稱裡它會整根貼到鏡頭上，把畫面擋掉
  put(new T.CylinderGeometry(.038, .036, .026, 14), sleeve, [.004, 0, .078], [Math.PI / 2, 0, 0]);

  // 四指：每根兩節，從手掌前緣伸出再彎下來捏住瓶子
  for (let i = 0; i < 4; i++) {
    const x = -.027 + i * .019, lift = Math.abs(i - 1.4) * .0015;
    const f = new T.Group(); f.position.set(x, -.002 + lift, -.046); rig.add(f);
    bone(.0094, .030, [0, -.004, -.015], [1.32, 0, 0], f);      // 第一節：朝前下
    bone(.0088, .022, [0, -.026, -.030], [2.35, 0, 0], f);      // 第二節：彎回來
  }
  // 拇指：從手掌右側伸出，壓在瓶子另一面
  const th = new T.Group(); th.position.set(.034, -.004, -.016); rig.add(th);
  bone(.0115, .030, [0, -.004, -.014], [1.25, -.1, -.62], th);
  bone(.0105, .020, [-.012, -.020, -.030], [1.85, -.1, -.78], th);

  // 捏著的樣品瓶：立在指間，瓶口朝上，整支露在手掌上方才看得見
  const label = new T.MeshStandardMaterial({ color: 0xf2f4f6, roughness: .5 }); junk.push(label);
  const vial = new T.Group(); vial.position.set(-.002, .024, -.050); vial.rotation.set(.18, 0, .22); rig.add(vial);
  put(new T.CylinderGeometry(.0108, .0108, .050, 20), glass, [0, 0, 0], null, vial);
  put(new T.CylinderGeometry(.0094, .0094, .010, 14), sleeve, [0, .029, 0], null, vial); // 膠塞
  put(new T.CylinderGeometry(.0112, .0112, .015, 16), label, [0, -.004, 0], null, vial); // 標籤那一圈

  group.position.fromArray(POSE.pos);
  group.rotation.fromArray(POSE.rot);
  camera.add(group);
  if (scene && !camera.parent) scene.add(camera); // 鏡頭本身要在場景裡，它的子物件才畫得出來

  const home = group.position.clone();
  let t = 0;
  return {
    group,
    /** 每一幀：呼吸般的輕微晃動，移動時晃大一點 */
    update(dt = 0, speed = 0) {
      t += dt;
      const s = Math.min(1, speed / 1.2);
      group.position.set(
        home.x + Math.sin(t * 1.4) * .0022 + Math.sin(t * 6.2) * .0045 * s,
        home.y + Math.sin(t * 2.1) * .0026 - Math.abs(Math.sin(t * 6.2)) * .0065 * s,
        home.z,
      );
      group.rotation.z = POSE.rot[2] + Math.sin(t * 1.7) * .012;
    },
    set holding(on) { vial.visible = !!on; },
    get holding() { return vial.visible; },
    set visible(on) { group.visible = !!on; },
    get visible() { return group.visible; },
    dispose() { camera.remove(group); for (const x of junk) x.dispose?.(); },
  };
}

// 艙內：NASA 的希望號（Kibo）艙內模型當骨架，把 NASA 的實拍照片從當初拍攝的位置投影回去。
// 鏡頭在拍攝位置附近小幅移動時，看到的就是照片本身，而且遠近的東西會有正確的錯位。
// 照片沒拍到的地方（鏡頭背後）用模型自己的貼圖，只會出現在反光裡。
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

/** 實拍照片與它的相機。位置與朝向是拿模型上的點對照片上的點解出來的（dev/pnp.py，誤差約 6 像素） */
export const PLATE = { file: 'assets/kibo-s124e007017.jpg', nasaId: 's124e007017', taken: '2008-06-07', w: 3000, h: 1992, f: 3165, pos: [1.2418, -0.2973, 0.1105], q: [-0.008008, -0.712497, -0.00876, 0.701575] };
/** 氣閘內艙門（模型座標，公尺）：往這裡送就是送出艙外 */
export const AIRLOCK = { x: 8.33, y: -0.40, z: 0, radius: 0.58 };
/** 走道（模型座標）：+X 朝氣閘 */
export const AISLE = { x: [0.3, 8.2], y: [-1.05, 1.05], z: [-1.05, 1.05] };

// 相機最後會套一條色調曲線（film.js 的 ACES）。照片已經是相機處理過的成品，所以先用反函數換回「場景亮度」，
// 經過同一台虛擬相機後顏色才會跟原照片一樣；同一份亮度也拿來照亮樣品。
export const TONE = /* glsl */`
vec3 sceneFromPhoto(vec3 c) {
  float hot = smoothstep(.9, 1., min(c.r, min(c.g, c.b)));                  // 照片裡過曝的地方（燈管）實際上更亮
  vec3 r = clamp(mat3(0.643038, 0.059269, 0.005962, 0.311187, 0.931436, 0.063929, 0.045775, 0.009295, 0.930118) * c, 0., .985);
  vec3 A = r * .983729 - 1., B = r * .432951 - .0245786, C = r * .238081 + .000090537;
  vec3 v = (-B - sqrt(max(B * B - 4. * A * C, 0.))) / (2. * A);
  return max(mat3(1.764741, -0.147028, -0.036337, -0.675778, 1.160252, -0.162436, -0.088963, -0.013224, 1.198773) * v, 0.) * .6 * (1. + 5. * hot);
}`;
const VERT = /* glsl */`uniform mat4 photoMat; varying vec4 vPhoto; varying vec2 vUv; varying float vDepth;
void main() { vec4 wp = modelMatrix * vec4(position, 1.), mv = viewMatrix * wp; vPhoto = photoMat * wp; vUv = uv; vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`;
const FRAG = /* glsl */`uniform sampler2D photo, map; varying vec4 vPhoto; varying vec2 vUv; varying float vDepth;
${TONE}
void main() {
  vec2 p = vPhoto.xy / vPhoto.w * .5 + .5; float edge = min(min(p.x, 1. - p.x), min(p.y, 1. - p.y));
  float k = vPhoto.w > 0. ? smoothstep(0., .03, edge) : 0.;
  gl_FragColor = vec4(sceneFromPhoto(mix(texture2D(map, vUv).rgb * .9, texture2D(photo, p).rgb, k)), vDepth);   // alpha＝離鏡頭幾公尺（film.js 算景深用）
}`;

export async function createInterior({ base = '', anisotropy = 8 } = {}) {
  const [gltf, photo] = await Promise.all([new GLTFLoader().loadAsync(base + 'assets/kibo-shell.glb'), new T.TextureLoader().loadAsync(base + PLATE.file)]);
  photo.colorSpace = T.SRGBColorSpace; photo.anisotropy = anisotropy;
  const eye = new T.Object3D(); eye.position.fromArray(PLATE.pos); eye.quaternion.fromArray(PLATE.q).normalize(); eye.updateMatrixWorld(true);
  const n = .05, far = 60, { f, w, h } = PLATE, proj = new T.Matrix4().set(2 * f / w, 0, 0, 0, 0, 2 * f / h, 0, 0, 0, 0, -(far + n) / (far - n), -2 * far * n / (far - n), 0, 0, -1, 0);
  const shared = { photo: { value: photo }, photoMat: { value: proj.multiply(eye.matrixWorld.clone().invert()) } }, group = gltf.scene, materials = [];
  const grey = new T.DataTexture(new Uint8Array([150, 150, 150, 255]), 1, 1); grey.colorSpace = T.SRGBColorSpace; grey.needsUpdate = true;
  const cast = (map, name, side = T.DoubleSide) => { const m = new T.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { ...shared, map: { value: map || grey } }, side }); m.name = name; materials.push(m); return m; };
  group.traverse(o => { if (o.isMesh) o.material = cast(o.material.map, o.material.name); });
  // 模型的窗戶是洞、板子之間有縫：外面再包一層，照片照樣投上去，洞裡看到的就是照片本來的樣子
  const shell = new T.Mesh(new T.BoxGeometry(11.6, 4.8, 4.8).translate(5.1, 0, 0), cast(null, 'shell', T.BackSide)); group.add(shell);
  return {
    group, materials, eye,
    /** 照片的視角（垂直，度）與長寬比：鏡頭的視角不能比它大，不然會看到照片外面 */
    vfov: 2 * Math.atan(h / 2 / f) * 180 / Math.PI, aspect: w / h,
    /** 在 at 這個位置看出去的四周，做成照明用的環境（樣品的反光與受光都從這裡來） */
    light(renderer, scene, at) {
      // 走道上方左右兩排燈：照片只拍到前面那幾盞，頭頂上與鏡頭後面的自己補。只有拍環境的時候在，玻璃與鋁蓋上才會有燈的反光
      const lit = new T.MeshBasicMaterial({ color: new T.Color(1, .97, .92).multiplyScalar(16), side: T.DoubleSide }), rows = new T.Group(), one = new T.PlaneGeometry(.52, .1);
      for (const s of [-1, 1]) for (let x = -1.4; x < 3.2; x += .84) { const m = new T.Mesh(one, lit); m.position.set(x, .96, s * .74); m.rotation.x = Math.PI / 2 + s * .6; rows.add(m); }
      const rt = new T.WebGLCubeRenderTarget(512, { type: T.HalfFloatType }), cube = new T.CubeCamera(.03, 40, rt); cube.position.copy(at); scene.add(cube, rows); cube.update(renderer, scene); scene.remove(cube, rows);
      const pm = new T.PMREMGenerator(renderer), env = pm.fromCubemap(rt.texture).texture; pm.dispose(); rt.dispose(); return env;
    },
  };
}

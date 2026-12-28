import * as THREE from "three";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import deskModelUrl from "./desk/desk.glb?url";
import roomImageUrl from "./desk/room.webp?url";
import parkImageUrl from "./desk/view-park.webp?url";
import snowImageUrl from "./desk/view-snow.webp?url";
import type { BuiltPartEntry } from "./build3dGeometry";
import { requestShaders, shadersReady } from "./build3dShaders";

/** Millimetres per unit in desk.glb, which is authored in metres. */
const GLB_SCALE = 1000;
/** The model stands turned a little from the desk's edge, like something just put down. */
const DESK_TURN = 0.24;
const SUN_DIRECTION = new THREE.Vector3(-0.62, 0.72, 0.5).normalize();
const SUN_DISTANCE = 1500;
const SUN_HALF_WIDTH = 760;
const WALL_Z = -410;
/** Brightness of the window view and the room, as seen and as light sources. */
const SEEN = { view: 2.8, room: 1.25 };
const LIGHTING = { view: 7, room: 1.1 };
/** Shows a part's own colour where the sun falls on it. */
const EXPOSURE = 0.68;

/** Rough floor radius in millimetres, used to keep props clear of the model and each other. */
export const PROP_RADIUS = {
  mug: 62,
  headphones: 96,
  pencil: 78,
  books: 132,
  plant: 116,
  pencil_cup: 44,
  lamp: 92,
} as const;

type PropName = keyof typeof PROP_RADIUS;
const PROP_NAMES = Object.keys(PROP_RADIUS) as PropName[];

/** Whether the model can stand on the desk with room around it. */
export function fitsDesk(size: {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}): boolean {
  return size.x <= 900 && size.z <= 560 && size.y <= 800;
}

export interface DeskPropPlacement {
  readonly name: PropName;
  readonly x: number;
  readonly z: number;
  readonly visible: boolean;
}

/**
 * Moves props sideways until they clear the model and each other. Props in front of the model keep
 * out of its picture. A narrow view pulls everything in and brings the front props closer.
 */
export function placeDeskProps(
  homes: ReadonlyMap<PropName, { readonly x: number; readonly z: number }>,
  model: { readonly halfWidth: number; readonly halfDepth: number },
  aspect: number,
): DeskPropPlacement[] {
  const pull = Math.min(1, Math.max(0.58, aspect / 1.5));
  const placed: { x: number; z: number; radius: number }[] = [];
  return PROP_NAMES.flatMap((name) => {
    const home = homes.get(name);
    if (!home) return [];
    const radius = PROP_RADIUS[name];
    const side = home.x < 0 ? -1 : 1;
    const inFront = home.z > 0;
    const z = inFront ? home.z / pull : home.z;
    let x = home.x * pull;
    const blocked = () =>
      (Math.abs(x) < model.halfWidth + radius + (inFront ? 0 : 18) &&
        (inFront || Math.abs(z) < model.halfDepth + radius + 12)) ||
      placed.some((other) => Math.hypot(other.x - x, other.z - z) < other.radius + radius);
    while (blocked() && Math.abs(x) < 900) x += side * 6;
    const visible = Math.abs(x) + radius * 0.6 < 860;
    if (visible) placed.push({ x, z, radius });
    return [{ name, x, z, visible }];
  });
}

// Shadows sharpen where things touch and soften with distance, and the light falls through a
// paned window that stands outside the picture. Coordinates are millimetres across the sunbeam.
const SUN_SHADOW_GLSL = /* glsl */ `
uniform float deskSun;

vec2 deskDisk(int i, float n, float spin) {
  float a = float(i) * 2.39996323 + spin;
  return sqrt(float(i) / n) * vec2(cos(a), sin(a));
}

float deskBar(float x, float period, float offset) {
  float d = abs(mod(x - offset + 0.5 * period, period) - 0.5 * period);
  return smoothstep(1.0, 33.0, d);
}

float deskWindow(vec2 p) {
  vec2 edge = smoothstep(vec2(-690.0, -840.0), vec2(-640.0, -790.0), p)
    * (1.0 - smoothstep(vec2(850.0, 900.0), vec2(900.0, 950.0), p));
  return edge.x * edge.y * deskBar(p.x, 360.0, -170.0) * deskBar(p.y, 400.0, 155.0);
}

const float deskMapWidth = ${(SUN_HALF_WIDTH * 2).toFixed(1)};
const float deskMapDepth = ${(SUN_DISTANCE * 2).toFixed(1)};

// Reads the map's only size by number: inside the loops below a GPU has no gradient to choose one by.
float deskDepth(sampler2D shadowMap, vec2 at) {
  return unpackRGBAToDepth(textureLod(shadowMap, at, 0.0));
}

// How much of the sun gets past the model and the props. The slope tilts the comparison along the
// receiving surface, so wide blurs do not shade flat faces.
float deskShade(sampler2D shadowMap, vec3 c, vec2 slope) {
  const float spread = 0.016;
  const float reach = 9.0;
  float spin = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float blockers = 0.0;
  float blockerDepth = 0.0;
  for (int i = 0; i < 14; i++) {
    vec2 o = deskDisk(i, 14.0, spin) * reach / deskMapWidth;
    float d = deskDepth(shadowMap, c.xy + o);
    if (d < c.z + min(0.0, dot(o, slope))) { blockers += 1.0; blockerDepth += d; }
  }
  float lit = 32.0;
  if (blockers > 0.5) {
    lit = 0.0;
    float blur = clamp((c.z - blockerDepth / blockers) * deskMapDepth * spread, 0.55, reach) / deskMapWidth;
    for (int i = 0; i < 32; i++) {
      vec2 o = deskDisk(i, 32.0, spin) * blur;
      lit += step(c.z + min(0.0, dot(o, slope)), deskDepth(shadowMap, c.xy + o));
    }
  }
  return lit / 32.0;
}

float getShadow(sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord) {
  float light = 1.0;
  if (deskSun < 0.5) {
    light = getMapShadow(shadowMap, shadowMapSize, shadowIntensity, shadowBias, shadowRadius, shadowCoord);
  } else {
    vec3 c = shadowCoord.xyz / shadowCoord.w;
    vec3 dx = dFdx(c);
    vec3 dy = dFdy(c);
    float det = dx.x * dy.y - dx.y * dy.x;
    vec2 slope = abs(det) < 1e-14 ? vec2(0.0)
      : clamp(vec2(dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z) / det, -2.0, 2.0);
    light = deskWindow((c.xy - 0.5) * deskMapWidth);
    c.z += shadowBias;
    bool inMap = all(greaterThanEqual(c, vec3(0.0))) && all(lessThanEqual(c, vec3(1.0)));
    if (light > 0.003 && inMap) light *= mix(1.0, deskShade(shadowMap, c, slope), shadowIntensity);
  }
  return light;
}
`;

const ALWAYS = { value: 1 };

/**
 * Lets a material take the desk's window light while `enabled` is 1. The desk top casts no shadow,
 * so it can take shadows exactly where they fall; offsetting them would part them from small models.
 */
export function receiveDeskSun(
  material: THREE.Material,
  enabled: { value: number } = ALWAYS,
  offset = true,
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.deskSun = enabled;
    if (!offset) {
      shader.vertexShader = shader.vertexShader.replace(
        "#include <shadowmap_vertex>",
        THREE.ShaderChunk.shadowmap_vertex.replace(
          "directionalLightShadows[ i ].shadowNormalBias",
          "0.0",
        ),
      );
    }
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <shadowmap_pars_fragment>",
      `${THREE.ShaderChunk.shadowmap_pars_fragment.replace("float getShadow(", "float getMapShadow(").replace(/#endif\s*$/, "")}\n#if NUM_DIR_LIGHT_SHADOWS > 0\n${offset ? SUN_SHADOW_GLSL : SUN_SHADOW_GLSL.replace("c.z += shadowBias;", "")}\n#endif\n#endif`,
    );
  };
  material.customProgramCacheKey = () => `build3d-desk-sun-${offset}`;
}

interface DeskAssets {
  readonly desk: THREE.Group;
  readonly room: THREE.Texture;
  readonly view: THREE.Texture;
}

let pendingAssets: Promise<DeskAssets> | null = null;

function prepareDeskMaterials(desk: THREE.Group, view: THREE.Texture): void {
  desk.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const source = object.material as THREE.MeshStandardMaterial;
    if (object.name.endsWith("_contact")) {
      object.material = new THREE.MeshBasicMaterial({
        map: source.map,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      });
      return;
    }
    if (source.name === "view") {
      object.material = new THREE.MeshBasicMaterial({
        map: view,
        name: "view",
        side: THREE.DoubleSide,
      });
      return;
    }
    object.receiveShadow = true;
    object.castShadow = source.name !== "plaster" && source.name !== "oak";
    source.side = source.name.includes("leaves") ? THREE.DoubleSide : THREE.FrontSide;
    if (source.name === "oak" && source.map) source.map.anisotropy = 8;
    receiveDeskSun(source, ALWAYS, source.name !== "oak");
  });
}

/** Loads the desk once per page; a failed download can be retried. */
function loadDeskAssets(): Promise<DeskAssets> {
  pendingAssets ??= (async () => {
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const textures = new THREE.TextureLoader();
    const winter = [11, 0, 1].includes(new Date().getMonth());
    const [gltf, room, view] = await Promise.all([
      loader.loadAsync(deskModelUrl),
      textures.loadAsync(roomImageUrl),
      textures.loadAsync(winter ? snowImageUrl : parkImageUrl),
    ]);
    room.mapping = THREE.EquirectangularReflectionMapping;
    room.colorSpace = view.colorSpace = THREE.SRGBColorSpace;
    // glTF pictures start at the top row.
    view.flipY = false;
    prepareDeskMaterials(gltf.scene, view);
    return { desk: gltf.scene, room, view };
  })().catch((error: unknown) => {
    pendingAssets = null;
    throw error;
  });
  return pendingAssets;
}

/** Direction from the model to a viewer sitting at the desk. */
export function deskViewDirection(elevation: number): THREE.Vector3 {
  return new THREE.Vector3(0.12, Math.tan(elevation), 1)
    .normalize()
    .applyAxisAngle(new THREE.Vector3(0, 1, 0), DESK_TURN);
}

export interface DeskStage {
  readonly environment: THREE.Texture;
  readonly background: THREE.Texture;
  readonly backgroundIntensity: number;
  readonly exposure: number;
  readonly show: (box: THREE.Box3, entries: ReadonlyArray<BuiltPartEntry>, aspect: number) => void;
  readonly hide: () => void;
  /** Hides the wall while the camera is behind it. */
  readonly follow: (camera: THREE.Camera) => void;
  readonly dispose: () => void;
}

/** The shade under something thin lying on the desk, which the sun's shadow map is too coarse for. */
function buildContactRibbon(path: ReadonlyArray<THREE.Vector3>, floor: number, halfWidth: number) {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  path.forEach((point, i) => {
    const along = path[Math.min(i + 1, path.length - 1)]!.clone().sub(path[Math.max(i - 1, 0)]!);
    const across = new THREE.Vector3(-along.z, 0, along.x).setLength(halfWidth);
    const shade = 0.92 * Math.max(0, 1 - (point.y - floor) / (halfWidth * 2.4));
    for (const side of [-1, 0, 1]) {
      positions.push(point.x + across.x * side, floor, point.z + across.z * side);
      colors.push(0.11, 0.07, 0.05, side === 0 ? shade : 0);
    }
    if (i === 0) return;
    const at = i * 3;
    for (const lane of [0, 1]) {
      indices.push(
        at + lane - 3,
        at + lane - 2,
        at + lane,
        at + lane,
        at + lane - 2,
        at + lane + 1,
      );
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 4));
  geometry.setIndex(indices);
  return new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
}

/** How much room a plug needs in front of its jack, in millimetres. */
const PLUG_REACH = 20;
/** Farther than any line through a model that stands on the desk. */
const OUTSIDE = 2000;

/** Where a plug goes into a jack: on the side where the least material covers it, the top first. */
export function findPlugSide(jack: THREE.Object3D, others: THREE.Object3D[]) {
  const box = new THREE.Box3().setFromObject(jack);
  const at = box.getCenter(new THREE.Vector3());
  const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  const surfaces = (from: THREE.Vector3, towards: THREE.Vector3) =>
    new THREE.Raycaster(from, towards, 0, OUTSIDE)
      .intersectObjects(others, false)
      .map(({ distance }) => distance);
  const sides = [
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(-1, 0, 0),
    new THREE.Vector3(0, 0, 1),
    new THREE.Vector3(0, 0, -1),
  ].map((out) => {
    const start = at.clone().addScaledVector(out, Math.abs(out.dot(half)));
    // A ray only meets surfaces that face it: going out where material begins, coming in where it ends.
    const begins = surfaces(start, out);
    const ends = surfaces(start.clone().addScaledVector(out, OUTSIDE), out.clone().negate())
      .map((distance) => OUTSIDE - distance)
      .reverse();
    const around = ends.length - begins.length;
    const covering = around + begins.filter((distance) => distance < PLUG_REACH).length;
    return { out, start, depth: ends[covering - 1] ?? 0 };
  });
  return sides.reduce((best, side) => (side.depth < best.depth ? side : best));
}

/** Runs a cable from a part that looks like an audio jack to the headphones. */
function buildCable(entries: ReadonlyArray<BuiltPartEntry>, box: THREE.Box3, port: THREE.Vector3) {
  const jack = entries.find(({ part }) =>
    /\bjack\b|\baux\b|\bheadphones? (out|output|port|socket)\b/i.test(
      `${part.id} ${part.name}`.replace(/[_-]/g, " "),
    ),
  );
  if (!jack) return null;
  const others = entries.filter((entry) => entry !== jack).map(({ mesh }) => mesh);
  const { out, start } = findPlugSide(jack.mesh, others);
  const floor = box.min.y + 1.6;
  const across = port.clone().sub(start).setY(0);
  const sideways = new THREE.Vector3(-across.z, 0, across.x).normalize();
  const along = (t: number, bend: number, y: number) =>
    start
      .clone()
      .addScaledVector(across, t)
      .addScaledVector(sideways, bend * across.length())
      .setY(y);
  const drop = start.y - box.min.y;
  const path = new THREE.CatmullRomCurve3(
    [
      start,
      start.clone().addScaledVector(out, 16),
      ...(out.y > 0
        ? [along(0.1, -0.03, start.y + 30), along(0.27, -0.06, box.min.y + drop * 0.55)]
        : [
            start
              .clone()
              .addScaledVector(out, 34)
              .setY(box.min.y + drop * 0.5),
          ]),
      along(0.4, -0.02, floor),
      along(0.56, 0.12, floor),
      along(0.78, 0.2, floor),
      along(0.98, 0.14, floor),
      port,
    ],
    false,
    "centripetal",
  );
  // The smooth curve can dip between its points; the desk holds the cable up.
  const resting = path.getPoints(96).map((point) => point.setY(Math.max(floor, point.y)));
  const rubber = new THREE.MeshStandardMaterial({ color: 0xd2603a, roughness: 0.55 });
  receiveDeskSun(rubber);
  const cord = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(resting), 220, 1.6, 10),
    rubber,
  );
  const plug = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.4, 15, 24), rubber);
  plug.position.copy(start).addScaledVector(out, 7.5);
  plug.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), out);
  const cable = new THREE.Group();
  for (const mesh of [cord, plug]) mesh.castShadow = mesh.receiveShadow = true;
  cable.add(
    cord,
    plug,
    buildContactRibbon(cord.geometry.parameters.path.getPoints(220), floor - 1.4, 5),
  );
  return cable;
}

function disposeGpuCopies(object: THREE.Object3D): void {
  object.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.geometry.dispose();
    const material = child.material as THREE.Material;
    for (const value of Object.values(material)) {
      if (value instanceof THREE.Texture) value.dispose();
    }
    material.dispose();
  });
}

export async function createDeskStage(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
): Promise<DeskStage> {
  const assets = await loadDeskAssets();
  const group = new THREE.Group();
  const desk = assets.desk.clone(true);
  desk.scale.setScalar(GLB_SCALE);
  group.add(desk);
  group.rotation.y = DESK_TURN;

  const sun = new THREE.DirectionalLight(0xfff0da, 5.4);
  sun.position.copy(SUN_DIRECTION).multiplyScalar(SUN_DISTANCE);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(Math.min(4096, renderer.capabilities.maxTextureSize));
  Object.assign(sun.shadow.camera, {
    left: -SUN_HALF_WIDTH,
    right: SUN_HALF_WIDTH,
    top: SUN_HALF_WIDTH,
    bottom: -SUN_HALF_WIDTH,
    near: 0,
    far: SUN_DISTANCE * 2,
  });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = 1.4;
  sun.shadow.bias = -0.0005;
  group.add(sun, sun.target);

  const homes = new Map(
    PROP_NAMES.flatMap((name) => {
      const prop = desk.getObjectByName(name);
      return prop
        ? [[name, { x: prop.position.x * GLB_SCALE, z: prop.position.z * GLB_SCALE }] as const]
        : [];
    }),
  );
  const behindWall: THREE.Object3D[] = [];
  desk.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const { name } = object.material as THREE.Material;
    if (name === "plaster" || name === "window_paint" || object.name === "view") {
      behindWall.push(object);
    }
  });

  // The room lights itself: each capture supplies the ambient light for the next one.
  const pmrem = new THREE.PMREMGenerator(renderer);
  const studio = new THREE.Scene();
  studio.background = assets.room;
  studio.backgroundIntensity = LIGHTING.room;
  const view = desk.getObjectByName("view") as THREE.Mesh<
    THREE.BufferGeometry,
    THREE.MeshBasicMaterial
  >;
  view.material.color.setScalar(LIGHTING.view);
  const position = new THREE.Vector3(0, 70, 0);
  const capture = () => pmrem.fromScene(studio, 0, 5, 8000, { size: 256, position });
  const unlit = capture();
  studio.add(group);
  studio.environment = unlit.texture;
  requestShaders(renderer, studio, new THREE.PerspectiveCamera(), unlit);
  while (!shadersReady(renderer)) await new Promise((resolve) => setTimeout(resolve, 8));
  const first = capture();
  studio.environment = first.texture;
  const lit = capture();
  unlit.dispose();
  first.dispose();
  pmrem.dispose();
  studio.remove(group);
  view.material.color.setScalar(SEEN.view);
  group.visible = false;
  scene.add(group);

  let cable: THREE.Group | null = null;
  const removeCable = () => {
    if (!cable) return;
    scene.remove(cable);
    cable.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        (object.material as THREE.Material).dispose();
      }
    });
    cable = null;
  };
  const local = new THREE.Vector3();

  return {
    environment: lit.texture,
    background: assets.room,
    backgroundIntensity: SEEN.room,
    exposure: EXPOSURE,
    show: (box, entries, aspect) => {
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      group.position.set(center.x, box.min.y, center.z);
      const cos = Math.abs(Math.cos(DESK_TURN));
      const sin = Math.abs(Math.sin(DESK_TURN));
      const footprint = {
        halfWidth: (size.x * cos + size.z * sin) / 2,
        halfDepth: (size.z * cos + size.x * sin) / 2,
      };
      for (const { name, x, z, visible } of placeDeskProps(homes, footprint, aspect)) {
        const prop = desk.getObjectByName(name)!;
        prop.visible = visible;
        prop.position.set(x / GLB_SCALE, prop.position.y, z / GLB_SCALE);
      }
      group.visible = true;
      group.updateMatrixWorld(true);
      removeCable();
      const port = desk.getObjectByName("headphones_port");
      if (port && desk.getObjectByName("headphones")?.visible) {
        cable = buildCable(entries, box, port.getWorldPosition(new THREE.Vector3()));
        if (cable) scene.add(cable);
      }
    },
    hide: () => {
      group.visible = false;
      removeCable();
    },
    follow: (camera) => {
      const infront = group.worldToLocal(local.copy(camera.position)).z > WALL_Z;
      for (const object of behindWall) object.visible = infront;
    },
    dispose: () => {
      removeCable();
      scene.remove(group);
      sun.dispose();
      lit.dispose();
      // The loaded desk is kept for the next view; only this renderer's copies are freed.
      disposeGpuCopies(desk);
      assets.room.dispose();
      assets.view.dispose();
    },
  };
}

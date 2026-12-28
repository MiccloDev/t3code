import * as THREE from "three";

// Light, shade and framing for parts laid out on a table and seen from above.

const UP = new THREE.Vector3(0, 1, 0);
const TO_RADIANS = Math.PI / 180;

/** Where the main light stands: high up, to the right and a little behind. */
export const TABLE_LIGHT = new THREE.Vector3(0.6, 1, -0.24).normalize();
/** Towards the viewer, who looks from high up and a touch to the right. */
export const TABLE_ELEVATION = 0.84;
export const TABLE_VIEW = new THREE.Vector3(0.076, Math.tan(TABLE_ELEVATION), 1).normalize();
/** A lens long enough to keep the edges of a table parallel. */
export const TABLE_FOV = 6;

/** The lights that shade the table: the main one, and the glow of the surroundings from overhead. */
const SHADING = [
  { from: TABLE_LIGHT, spread: 0.13, share: 0.42, points: 40 },
  { from: UP, spread: 0.45, share: 0.42, points: 64 },
];
/** The shade is drawn this far above the table's surface, which lies at height 0. */
const SHADE_HEIGHT = 0.02;
const SHADE_PIXELS = 1024;

/**
 * Points spread over the shading lights, as directions, each with its share of the light. They sit
 * evenly along both table axes, so the edges of long straight parts blur without stripes.
 */
function lightPoints() {
  const bell = (rank: number, spread: number) => Math.log(rank / (1 - rank)) * spread;
  return SHADING.flatMap(({ from, spread, share, points }) =>
    Array.from({ length: points }, (_, index) => ({
      share: share / points,
      towards: new THREE.Vector3(
        from.x / from.y + bell((index + 0.5) / points, spread),
        1,
        from.z / from.y + bell(((index + 0.5) * 0.618034) % 1, spread),
      ).normalize(),
    })),
  );
}

export interface TableArea {
  readonly left: number;
  readonly back: number;
  readonly width: number;
  readonly depth: number;
}

export interface TableShade {
  readonly mesh: THREE.Mesh;
  /** Works out the shade once everything in `parts` is where it belongs. */
  readonly bake: (area: TableArea) => void;
  readonly dispose: () => void;
}

/**
 * The soft shade that `parts` throw on the table under them. Averaging the hard shadows of many
 * small lights gives the shadow of a large one, and as the parts stay put it is done only once.
 */
export function createTableShade(renderer: THREE.WebGLRenderer, parts: THREE.Group): TableShade {
  const picture = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    depthBuffer: false,
  });
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry().rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      map: picture.texture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );
  mesh.receiveShadow = true;
  parts.add(mesh);

  return {
    mesh,
    bake: ({ left, back, width, depth }) => {
      const middle = new THREE.Vector3(left + width / 2, 0, back + depth / 2);
      mesh.scale.set(width, 1, depth);
      mesh.position.copy(middle).setY(SHADE_HEIGHT);
      const detail = SHADE_PIXELS / Math.max(width, depth);
      picture.setSize(Math.ceil(width * detail), Math.ceil(depth * detail));

      const reach = Math.hypot(width, depth) * 0.6;
      const lamp = new THREE.DirectionalLight();
      lamp.castShadow = true;
      lamp.target.position.copy(middle);
      lamp.shadow.mapSize.setScalar(1024);
      Object.assign(lamp.shadow.camera, {
        left: -reach,
        right: reach,
        top: reach,
        bottom: -reach,
        near: 0,
        far: reach * 4,
      });
      lamp.shadow.camera.updateProjectionMatrix();
      // Sees nothing but the shade's own plane: parts and table are out of its range.
      const above = new THREE.OrthographicCamera(
        -width / 2,
        width / 2,
        depth / 2,
        -depth / 2,
        1 - SHADE_HEIGHT * 1.5,
        1 - SHADE_HEIGHT * 0.5,
      );
      above.up.set(0, 0, -1);
      above.position.copy(middle).setY(1);
      above.lookAt(middle);
      const shadow = new THREE.ShadowMaterial({
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
      });
      const scene = new THREE.Scene();
      scene.overrideMaterial = shadow;

      const home = parts.parent;
      const { autoClear } = renderer;
      const { type } = renderer.shadowMap;
      const clearAlpha = renderer.getClearAlpha();
      scene.add(parts, lamp, lamp.target);
      renderer.shadowMap.type = THREE.BasicShadowMap;
      renderer.autoClear = false;
      renderer.setClearAlpha(0);
      renderer.setRenderTarget(picture);
      renderer.clear();
      for (const { towards, share } of lightPoints()) {
        shadow.opacity = share;
        lamp.position.copy(middle).addScaledVector(towards, reach * 2);
        renderer.render(scene, above);
      }
      renderer.setRenderTarget(null);
      renderer.setClearAlpha(clearAlpha);
      renderer.autoClear = autoClear;
      renderer.shadowMap.type = type;
      home?.add(parts);
      lamp.dispose();
      shadow.dispose();
    },
    dispose: () => {
      picture.dispose();
    },
  };
}

/** A bright tent with a lamp and a darker horizon, so that bare metal has something to reflect. */
export function captureTableLight(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const tent = new THREE.SphereGeometry(10, 64, 48);
  const { smoothstep, lerp } = THREE.MathUtils;
  const positions = tent.getAttribute("position") as THREE.BufferAttribute;
  const direction = new THREE.Vector3();
  const colors = Array.from({ length: positions.count }, (_, vertex) => {
    direction.fromBufferAttribute(positions, vertex).normalize();
    const lamp = 0.9 * smoothstep(direction.dot(TABLE_LIGHT), 0.86, 0.96);
    const sky = lerp(0.36, 0.88, smoothstep(direction.y, 0, 0.6)) + lamp;
    return lerp(0.66, sky, smoothstep(direction.y, -0.12, 0));
  }).flatMap((light) => [light, light, light]);
  tent.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(tent, material));
  const pmrem = new THREE.PMREMGenerator(renderer);
  const light = pmrem.fromScene(scene, 0.02);
  pmrem.dispose();
  tent.dispose();
  material.dispose();
  return light;
}

/** A view in pixels, with the heights that controls cover along its bottom and top edges. */
export interface ViewSize {
  readonly width: number;
  readonly height: number;
  readonly covered: number;
  readonly coveredTop?: number;
}

const MARGIN = 26;

/** The size of the view that is left clear, inside its margins. */
export function clearSize({ width, height, covered, coveredTop = 0 }: ViewSize) {
  return {
    width: Math.max(width * 0.6, width - MARGIN * 2),
    height: Math.max(height * 0.5, height - covered - coveredTop - MARGIN * 2),
  };
}

/**
 * Moves the camera as near as it gets, looking from `towards`, with every point in the clear.
 * Returns the point it looks at, next to the middle of the points.
 */
export function fitCamera(
  camera: THREE.PerspectiveCamera,
  towards: THREE.Vector3,
  points: ReadonlyArray<THREE.Vector3>,
  view: ViewSize,
): THREE.Vector3 {
  const right = UP.clone().cross(towards).normalize();
  const up = towards.clone().cross(right);
  const clear = clearSize(view);
  const lens = Math.tan((camera.fov * TO_RADIANS) / 2);
  // The edges of the clear area as slopes away from the line of sight.
  const top = lens * (1 - (2 * (MARGIN + (view.coveredTop ?? 0))) / view.height);
  const bottom = top - (lens * 2 * clear.height) / view.height;
  const side = (lens * clear.width) / view.height;
  const reach = (axis: THREE.Vector3, slope: number) =>
    points.map((point) => point.dot(axis) + slope * point.dot(towards));
  const east = Math.max(...reach(right, side));
  const west = Math.min(...reach(right, -side));
  const north = Math.max(...reach(up, top));
  const south = Math.min(...reach(up, bottom));
  const distance = Math.max((east - west) / (2 * side), (north - south) / (top - bottom));
  camera.position
    .copy(towards)
    .multiplyScalar(distance)
    .addScaledVector(right, (east + west) / 2)
    .addScaledVector(up, (north + south - (top + bottom) * distance) / 2);
  const middle = new THREE.Box3().setFromPoints([...points]).getCenter(new THREE.Vector3());
  return camera.position.clone().addScaledVector(towards, middle.sub(camera.position).dot(towards));
}

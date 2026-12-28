import * as THREE from "three";

/** The visible part of a scene that is cut by `planes` clipping planes. */
class VisibleObjects extends THREE.Object3D {
  readonly #scene: THREE.Object3D;
  readonly #planes: number;

  constructor(scene: THREE.Object3D, planes: number) {
    super();
    this.#scene = scene;
    this.#planes = planes;
  }

  override traverse(visit: (object: THREE.Object3D) => void): void {
    this.#scene.traverseVisible((object) => {
      const { material } = object as Partial<THREE.Mesh>;
      const planes = Array.isArray(material) ? 0 : (material?.clippingPlanes?.length ?? 0);
      if (planes === this.#planes) visit(object);
    });
  }

  /** Read only for the lights an added object brings, and the scene has already counted its own. */
  override traverseVisible(): void {}
}

const NOTHING = new THREE.Scene();

/** `compile` builds for as many clipping planes as the last thing drawn had, whatever it is given. */
function expectClippingPlanes(renderer: THREE.WebGLRenderer, camera: THREE.Camera, count: number) {
  renderer.autoClear = false;
  renderer.clippingPlanes = Array.from({ length: count }, () => new THREE.Plane());
  renderer.render(NOTHING, camera);
  renderer.clippingPlanes = [];
  renderer.autoClear = true;
}

const kept = new WeakSet<object>();

/**
 * Keeps each shader when the last material that uses it goes, since the next model or view asks for
 * the same ones. Not those with a number for a key: it was made up for one material.
 */
function keepShaders(renderer: THREE.WebGLRenderer): void {
  for (const program of renderer.info.programs ?? []) {
    if (kept.has(program) || /^\d/.test(program.cacheKey)) continue;
    kept.add(program);
    program.usedTimes += 1;
  }
}

/**
 * Has the graphics driver build what drawing `scene` into `target` needs, and what the full-screen
 * `effects` need. Does not wait for it.
 */
export function requestShaders(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  target: THREE.WebGLRenderTarget | null,
  effects: ReadonlyArray<THREE.Material> = [],
): void {
  for (const planes of [1, 0]) {
    expectClippingPlanes(renderer, camera, planes);
    renderer.setRenderTarget(target);
    renderer.compile(new VisibleObjects(scene, planes), camera, scene);
    renderer.setRenderTarget(null);
  }
  renderer.setRenderTarget(target);
  for (const effect of effects) renderer.compile(new THREE.Mesh(undefined, effect), camera);
  renderer.setRenderTarget(null);
  keepShaders(renderer);
}

/** Whether everything asked for is built. Drawing sooner would freeze the page until it is. */
export function shadersReady(renderer: THREE.WebGLRenderer): boolean {
  const programs = renderer.info.programs as ReadonlyArray<{ isReady: () => boolean }> | null;
  return programs?.every((program) => program.isReady()) ?? true;
}

import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import type { WebGLPathTracer } from "three-gpu-pathtracer";
import type { BuiltPartEntry } from "./build3dGeometry";
import type { Build3DStudioPreset } from "./build3dMaterials";

/** What a photo is taken of: the parts as they stand, and the light. */
export interface PhotoSubject {
  readonly entries: ReadonlyArray<BuiltPartEntry>;
  /** Parts whose lamp is switched off. */
  readonly unlitIds: ReadonlySet<string>;
  readonly box: THREE.Box3;
  readonly radius: number;
  readonly studioPreset: Build3DStudioPreset;
  readonly isLightScene: boolean;
}

/** A path-traced picture on a canvas of its own, over the normal view while nothing moves. */
export interface PhotoRender {
  /** False while the graphics driver builds the shader, which takes about ten seconds once. */
  readonly isReady: () => boolean;
  /** Whether the picture hides the normal view. */
  readonly isShown: () => boolean;
  /** Whether the camera is still where the picture is taken from, to a fraction of a pixel. */
  readonly isAimed: () => boolean;
  readonly hide: () => void;
  /** Takes the picture of `subject` from now on. If it looks the same, the picture stays. */
  readonly pose: (subject: PhotoSubject) => void;
  /** Adds to the picture and returns how much of it is done, from 0 to 1. */
  readonly refine: (secondsSinceLastFrame: number) => number;
  /** Call it after `host` has changed its size. */
  readonly resize: () => void;
  /** The canvas with the picture drawn once more, since a canvas can be read only right after. */
  readonly capture: () => HTMLCanvasElement;
  readonly dispose: () => void;
}

const SAMPLES = 192;
/** With fewer, the picture still looks like static. */
const SAMPLES_TO_SHOW = 8;
const TILES_PER_SIDE = 4;
/** Copying the parts drops a few frames, so it waits until a slider rests. */
const SECONDS_TO_SETTLE = 0.15;
const BACKGROUND_COMPILE = "KHR_parallel_shader_compile";

type Library = typeof import("three-gpu-pathtracer");

/** What needs repair inside the path tracer. These are private, and its version is pinned. */
interface PathTracerInternals {
  readonly _pathTracer: {
    readonly material: THREE.ShaderMaterial & {
      readonly onBeforeRender: () => void;
      readonly stratifiedTexture: { init: (rows: number, columns: number) => void };
    };
    readonly _primaryTarget: THREE.WebGLRenderTarget;
    readonly _blendTargets: ReadonlyArray<THREE.WebGLRenderTarget>;
    compileMaterial: () => Promise<unknown>;
  };
  readonly _lowResPathTracer: { setSize: (width: number, height: number) => void };
}

interface Studio {
  readonly library: Library;
  readonly renderer: THREE.WebGLRenderer;
  readonly tracer: WebGLPathTracer;
}

/** Without a graphics card, the first tile alone would freeze the page for half a minute. */
function hasGraphicsCard(renderer: THREE.WebGLRenderer): boolean {
  const gl = renderer.getContext();
  const names = gl.getExtension("WEBGL_debug_renderer_info");
  const name = gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  return !/swiftshader|llvmpipe|software|basic render driver/i.test(String(name));
}

function openStudio(library: Library, camera: THREE.PerspectiveCamera): Studio {
  const renderer = new THREE.WebGLRenderer({ antialias: false, depth: false });
  if (!hasGraphicsCard(renderer)) {
    renderer.forceContextLoss();
    throw new Error("There is no graphics card to draw with.");
  }
  renderer.debug.checkShaderErrors = import.meta.env.DEV;
  renderer.toneMapping = THREE.NeutralToneMapping;
  // Chrome keeps a shader for the next start only if this was off when its build began, and
  // three.js turns it on with its first shader. `untilBuilt` turns it on afterwards.
  const { has } = renderer.extensions;
  renderer.extensions.has = (name) => name !== BACKGROUND_COMPILE && has(name);

  const tracer = new library.WebGLPathTracer(renderer);
  tracer.bounces = 5;
  tracer.transmissiveBounces = 4;
  tracer.filterGlossyFactor = 0.7;
  tracer.renderDelay = 0;
  tracer.minSamples = 0;
  tracer.fadeDuration = 0;
  tracer.rasterizeScene = false;
  tracer.tiles.set(TILES_PER_SIDE, TILES_PER_SIDE);

  const internals = tracer as unknown as PathTracerInternals;
  const engine = internals._pathTracer;
  // The library mixes up rows and columns here. With few bounces, that leaves out numbers which the
  // shader reads as 0, and black specks that never clear.
  const { stratifiedTexture } = engine.material;
  const init = stratifiedTexture.init.bind(stratifiedTexture);
  stratifiedTexture.init = (numbers, bounces) => init(bounces, numbers);
  // It keeps room for transparent pictures and small previews too, three times what this one needs.
  engine._primaryTarget.depthBuffer = false;
  for (const unused of [...engine._blendTargets, internals._lowResPathTracer]) {
    unused.setSize = () => {};
  }
  const developer = createDeveloper();
  tracer.renderToCanvasCallback = ({ texture }) => {
    developer.material.uniforms.picture!.value = texture;
    developer.render(renderer);
  };
  // It would also build the shader once for each of its switches, and for the wrong target.
  engine.compileMaterial = () => Promise.resolve();
  const empty = new THREE.Scene();
  empty.background = new THREE.Color();
  tracer.setScene(empty, camera);
  engine.material.onBeforeRender();
  renderer.setRenderTarget(tracer.target);
  renderer.compile(new THREE.Mesh(undefined, engine.material), camera);
  renderer.setRenderTarget(null);
  return { library, renderer, tracer };
}

/**
 * Shows the picture without stray dots, which take thousands of samples to clear behind glass: no
 * pixel may be brighter or darker than all of its neighbours.
 */
function createDeveloper(): FullScreenQuad & { material: THREE.ShaderMaterial } {
  const material = new THREE.ShaderMaterial({
    uniforms: { picture: { value: null } },
    vertexShader: /* glsl */ `
      void main() {
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D picture;
      void main() {
        ivec2 here = ivec2(gl_FragCoord.xy);
        ivec2 last = textureSize(picture, 0) - 1;
        vec3 darkest = vec3(1e9);
        vec3 brightest = vec3(0.0);
        for (int i = 0; i < 9; i++) {
          if (i == 4) continue;
          ivec2 near = clamp(here + ivec2(i % 3, i / 3) - 1, ivec2(0), last);
          vec3 color = texelFetch(picture, near, 0).rgb;
          darkest = min(darkest, color);
          brightest = max(brightest, color);
        }
        vec3 color = texelFetch(picture, here, 0).rgb;
        gl_FragColor = vec4(clamp(color, darkest, brightest), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  return Object.assign(new FullScreenQuad(material), { material });
}

/** Waits until the graphics driver has built what `renderer` asked for. The page goes on. */
async function untilBuilt(renderer: THREE.WebGLRenderer): Promise<void> {
  const gl = renderer.getContext();
  const programs = (renderer.info.programs ?? []).map(({ program }) => program as WebGLProgram);
  gl.flush();
  const done = gl.getExtension(BACKGROUND_COMPILE)?.COMPLETION_STATUS_KHR;
  const isBuilt = (program: WebGLProgram) =>
    done === undefined || Boolean(gl.getProgramParameter(program, done));
  while (!programs.every(isBuilt)) await new Promise((resolve) => setTimeout(resolve, 30));
  if (!programs.every((it) => gl.getProgramParameter(it, gl.LINK_STATUS))) {
    throw new Error("The graphics driver could not build the shader.");
  }
}

/** One at a time, so that a second one finds the shader of the first in the browser's cache. */
let lastBuild: Promise<unknown> = Promise.resolve();

/** Takes photos through `camera`. Nothing shows until it is ready, posed and refined. */
export function createPhotoRender(options: {
  /** Shows the picture under everything positioned in here. */
  readonly host: HTMLElement;
  readonly camera: THREE.PerspectiveCamera;
  readonly pixelRatio: number;
  readonly onReady: () => void;
  readonly onFail: (error: unknown) => void;
}): PhotoRender {
  const { host, camera } = options;
  let state: "preparing" | "ready" | "failed" = "preparing";
  let studio: Studio | null = null;
  let disposed = false;
  let shown = false;
  let pose = "";
  let next: PhotoSubject | null = null;
  let secondsToSettle = 0;
  let labels: ReadonlyArray<THREE.Texture> = [];
  const aim = new THREE.PerspectiveCamera();
  const tilesFor = createPacer(TILES_PER_SIDE ** 2);

  const show = (visible: boolean) => {
    shown = visible;
    if (!studio) return;
    const { style } = studio.renderer.domElement;
    style.transition = visible ? "opacity 200ms" : "none";
    style.opacity = visible ? "1" : "0";
  };
  const resize = () => {
    show(false);
    studio?.renderer.setSize(Math.max(host.clientWidth, 1), Math.max(host.clientHeight, 1));
  };
  const close = () => {
    if (!studio) return;
    for (const label of labels) label.dispose();
    studio.tracer.dispose();
    studio.renderer.dispose();
    studio.renderer.forceContextLoss();
    studio.renderer.domElement.remove();
    studio = null;
  };
  const fail = (error: unknown) => {
    if (disposed) return close();
    state = "failed";
    show(false);
    options.onFail(error);
  };

  lastBuild = lastBuild
    .then(async () => {
      const library = await import("three-gpu-pathtracer");
      if (disposed) return;
      studio = openStudio(library, camera);
      const { renderer } = studio;
      await untilBuilt(renderer);
      // Closing it sooner would lose the shader, and the next one would take as long again.
      if (disposed) return close();
      state = "ready";
      renderer.setPixelRatio(options.pixelRatio);
      resize();
      renderer.domElement.className = "pointer-events-none absolute inset-0";
      renderer.domElement.addEventListener("webglcontextlost", fail);
      host.prepend(renderer.domElement);
      options.onReady();
    })
    .catch(fail);

  return {
    isReady: () => state === "ready",
    isShown: () => shown,
    isAimed: () => looksTheSame(camera, aim),
    hide: () => show(false),
    pose: (subject) => {
      const nextPose = poseOf(subject);
      if (nextPose === pose) return;
      secondsToSettle = pose ? SECONDS_TO_SETTLE : 0;
      pose = nextPose;
      next = subject;
      show(false);
    },
    refine: (seconds) => {
      if (!studio) return 0;
      const { tracer } = studio;
      if (next) {
        secondsToSettle -= seconds;
        if (secondsToSettle > 0) return 0;
        for (const label of labels) label.dispose();
        const stage = buildStage(studio.library, next);
        labels = stage.labels;
        next = null;
        tracer.setScene(stage.scene, camera);
      }
      if (!looksTheSame(camera, aim)) {
        show(false);
        aim.copy(camera);
        tracer.updateCamera();
      }
      const missing = Math.round((SAMPLES - tracer.samples) * TILES_PER_SIDE ** 2);
      for (let left = Math.min(tilesFor(seconds), missing); left > 0; left -= 1) {
        tracer.renderToCanvas = left === 1;
        tracer.renderSample();
      }
      if (!shown && tracer.samples >= SAMPLES_TO_SHOW) show(true);
      return tracer.samples / SAMPLES;
    },
    resize,
    capture: () => {
      const { tracer, renderer } = studio!;
      tracer.pausePathTracing = true;
      tracer.renderSample();
      tracer.pausePathTracing = false;
      return renderer.domElement;
    },
    dispose: () => {
      disposed = true;
      show(false);
      if (state !== "preparing") close();
    },
  };
}

/**
 * How many tiles to draw per frame, at most `most`: as many as the graphics card has done in time
 * for the page to stay smooth, on slow cards and on fast screens.
 */
export function createPacer(most: number): (secondsSinceLastFrame: number) => number {
  let tiles = Math.min(4, most);
  let refreshSeconds = 1 / 60;
  return (seconds) => {
    // The first frame after a pause comes without a time.
    if (seconds > 0.002) refreshSeconds = Math.min(refreshSeconds, seconds);
    const inTime = Math.max(refreshSeconds * 1.5, 0.0145);
    if (seconds > inTime) tiles *= 0.75;
    else if (seconds < inTime * 0.7) tiles += 0.25;
    tiles = Math.min(most, Math.max(1, tiles));
    return Math.floor(tiles);
  };
}

function looksTheSame(camera: THREE.PerspectiveCamera, aim: THREE.PerspectiveCamera): boolean {
  return (
    camera.position.distanceTo(aim.position) < camera.position.length() * 2e-4 &&
    camera.quaternion.angleTo(aim.quaternion) < 2e-4 &&
    camera.projectionMatrix.equals(aim.projectionMatrix)
  );
}

/** Differs between two subjects that would not look the same. */
function poseOf({ entries, unlitIds, studioPreset, isLightScene }: PhotoSubject): string {
  const parts = entries
    .filter(({ mesh }) => mesh.visible)
    .map(({ part, mesh, decal, displayTexture }) => [
      mesh.uuid,
      unlitIds.has(part.id),
      decal?.visible,
      displayTexture?.version,
      ...mesh.matrixWorld.elements.map((element) => element.toFixed(3)),
    ]);
  return [studioPreset, isLightScene, ...parts].join("\n");
}

/** A photo studio around copies of the visible parts. */
function buildStage(
  { ProceduralEquirectTexture, ShapedAreaLight }: Library,
  { entries, unlitIds, box, radius, studioPreset, isLightScene }: PhotoSubject,
): { readonly scene: THREE.Scene; readonly labels: ReadonlyArray<THREE.Texture> } {
  const r = Math.max(30, radius);
  const center = box.getCenter(new THREE.Vector3());
  const floorY = Number.isFinite(box.min.y) ? box.min.y : 0;
  const scene = new THREE.Scene();

  // A bright strip overhead, with warm and cool fill from the sides.
  const environment = new ProceduralEquirectTexture(256, 128);
  environment.generationCallback = (polar, _uv, _coord, color) => {
    const elev = Math.cos(polar.phi); // +1 zenith, 0 horizon, -1 nadir
    const az = polar.theta;
    if (isLightScene || studioPreset === "daylight") {
      const base = elev > 0 ? 0.92 + elev * 0.25 : 0.72;
      color.setRGB(base * 0.98, base * 0.99, base * 1.02);
    } else if (studioPreset === "editorial") {
      const warm = Math.max(0, Math.cos(az - 0.8)) * Math.max(0, elev);
      const cool = Math.max(0, Math.cos(az + 2.2)) * Math.max(0, elev);
      color.setRGB(
        0.14 + warm * 1.45 + cool * 0.25,
        0.13 + warm * 1.1 + cool * 0.48,
        0.14 + warm * 0.72 + cool * 0.82,
      );
    } else if (studioPreset === "clay") {
      const v = 0.28 + Math.max(0, elev) * 0.68;
      color.setRGB(v, v * 1.01, v * 1.03);
    } else {
      const topStrip = elev > 0.72 ? 2.4 : 0;
      const sideRim = Math.abs(az + 1.4) < 0.42 && elev > 0.05 && elev < 0.65 ? 1.8 : 0;
      const base = elev > 0 ? 0.12 + elev * 0.16 : 0.08;
      color.setRGB(
        base + topStrip * 1.0 + sideRim * 0.78,
        base + topStrip * 0.98 + sideRim * 0.9,
        base * 1.15 + topStrip * 0.94 + sideRim * 1.08,
      );
    }
  };
  environment.update();
  scene.environment = environment;
  scene.environmentIntensity = isLightScene || studioPreset === "daylight" ? 0.85 : 0.75;
  scene.background = new THREE.Color(
    isLightScene
      ? 0xeae8e3
      : studioPreset === "daylight"
        ? 0xdce2ea
        : studioPreset === "editorial"
          ? 0x161210
          : studioPreset === "clay"
            ? 0x232830
            : 0x0c0f14,
  );

  const floor = new THREE.Mesh(
    // Its edge stays out of a wide window.
    new THREE.PlaneGeometry(r * 200, r * 200),
    new THREE.MeshPhysicalMaterial({
      color: isLightScene
        ? 0xe8e5df
        : studioPreset === "daylight"
          ? 0xd6dce4
          : studioPreset === "editorial"
            ? 0x1e1915
            : 0x141820,
      roughness: isLightScene ? 0.58 : 0.36,
      metalness: isLightScene ? 0.02 : 0.1,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(center.x, floorY - 0.04, center.z);
  scene.add(floor);

  const addSoftbox = (
    color: number,
    intensity: number,
    [width, height]: readonly [number, number],
    [x, y, z]: readonly [number, number, number],
  ) => {
    const light = new ShapedAreaLight(color, intensity, r * width, r * height);
    light.position.set(center.x + r * x, center.y + r * y, center.z + r * z);
    light.lookAt(center);
    scene.add(light);
  };
  const keyColor = studioPreset === "editorial" ? 0xffe0bd : 0xfff8ee;
  addSoftbox(keyColor, isLightScene ? 3.8 : 4.8, [2.4, 1.8], [1.7, 2.1, 1.9]);
  addSoftbox(0xcde6ff, isLightScene ? 2.2 : 3.4, [1.6, 2.2], [-2.3, 1.2, -1.1]);
  addSoftbox(0xffffff, isLightScene ? 2.2 : 3.6, [2.6, 0.55], [0, 2.7, -0.4]);

  const place = ({ geometry, matrixWorld }: THREE.Mesh, material: THREE.Material) => {
    const copy = new THREE.Mesh(geometry, material);
    copy.matrixAutoUpdate = false;
    copy.matrix.copy(matrixWorld);
    scene.add(copy);
  };
  const isClay = studioPreset === "clay";
  const labels: THREE.Texture[] = [];
  for (const { part, mesh, baseMaterial, decal } of entries) {
    if (!mesh.visible) continue;
    if (isClay) {
      place(
        mesh,
        new THREE.MeshPhysicalMaterial({ color: 0xd4d8df, roughness: 0.66, metalness: 0.02 }),
      );
      continue;
    }
    const isLamp = part.emissive !== undefined;
    if (part.material === "glass" && !isLamp) {
      place(
        mesh,
        new THREE.MeshPhysicalMaterial({
          color: 0xffffff,
          roughness: 0.02,
          transmission: 0.94,
          ior: 1.5,
          thickness: 2,
          clearcoat: 1,
          clearcoatRoughness: 0.02,
        }),
      );
    } else if (part.material === "metal" || part.material === "brass") {
      place(
        mesh,
        new THREE.MeshPhysicalMaterial({
          color: part.color,
          roughness: part.material === "brass" ? 0.22 : 0.26,
          metalness: 0.95,
          clearcoat: 0.1,
          clearcoatRoughness: 0.2,
        }),
      );
    } else {
      place(
        mesh,
        new THREE.MeshPhysicalMaterial({
          color: baseMaterial.color,
          roughness: baseMaterial.roughness,
          metalness: baseMaterial.metalness,
          clearcoat: part.material === "glossy" ? 0.9 : part.material === "pla" ? 0.16 : 0,
          clearcoatRoughness: part.material === "glossy" ? 0.08 : 0.4,
          emissive: unlitIds.has(part.id) ? 0x000000 : (part.emissive ?? 0x000000),
          emissiveIntensity: Math.min(3.5, part.emissiveIntensity ?? 2.2),
        }),
      );
    }

    if (!decal?.visible) continue;
    // Screens and labels, with a texture of their own: this one goes to another graphics context.
    const map = (decal.material as THREE.MeshBasicMaterial).map?.clone() ?? null;
    if (map) {
      map.needsUpdate = true;
      labels.push(map);
    }
    const isScreen = part.display !== undefined;
    place(
      decal,
      new THREE.MeshStandardMaterial({
        map,
        roughness: isScreen ? 0.08 : 0.45,
        transparent: !isScreen,
        emissive: isScreen ? 0xffffff : 0x000000,
        emissiveMap: isScreen ? map : null,
        emissiveIntensity: 0.95,
      }),
    );
  }
  return { scene, labels };
}

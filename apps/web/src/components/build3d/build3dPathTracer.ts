import * as THREE from "three";
import type { BuiltPartEntry } from "./build3dGeometry";
import type { Build3DStudioPreset } from "./build3dMaterials";

export interface PathTracerHandle {
  readonly getSamples: () => number;
  readonly getMaxSamples: () => number;
  readonly isConverged: () => boolean;
  readonly renderSample: (force?: boolean) => {
    readonly samples: number;
    readonly durationMs: number;
  };
  readonly syncCamera: () => void;
  readonly resize: (width: number, height: number) => void;
  readonly dispose: () => void;
}

function isSoftwareWebGLRenderer(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext();
    const debugExt = gl.getExtension("WEBGL_debug_renderer_info");
    const info = debugExt
      ? String(gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) ?? "")
      : String(gl.getParameter(gl.RENDERER) ?? "");
    return /swiftshader|llvmpipe|software|basic render driver/i.test(info);
  } catch {
    return false;
  }
}

/**
 * Lazily loads `three-gpu-pathtracer` and builds a clean studio path-tracing scene from the
 * active assembly entries with real multi-bounce Global Illumination, metallic inter-reflections,
 * physical glass transmission/IOR, soft ShapedAreaLight softboxes, and procedural studio HDRI.
 */
export async function createStudioPathTracer(options: {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.PerspectiveCamera;
  readonly entries: ReadonlyArray<BuiltPartEntry>;
  readonly assemblyBox: THREE.Box3;
  readonly assemblyRadius: number;
  readonly studioPreset: Build3DStudioPreset;
  readonly isLightScene: boolean;
  readonly maxSamples?: number;
}): Promise<PathTracerHandle> {
  const { WebGLPathTracer, ProceduralEquirectTexture, ShapedAreaLight } =
    await import("three-gpu-pathtracer");

  const { renderer, camera, entries, assemblyBox, assemblyRadius, studioPreset, isLightScene } =
    options;
  const softwareGl = isSoftwareWebGLRenderer(renderer);
  const maxSamples = options.maxSamples ?? (softwareGl ? 24 : 96);
  const r = Math.max(30, assemblyRadius);
  const center = new THREE.Vector3();
  assemblyBox.getCenter(center);
  const floorY = Number.isFinite(assemblyBox.min.y) ? assemblyBox.min.y : 0;

  const ptScene = new THREE.Scene();

  // Procedural photographic studio HDRI dome with clean zenith softbox + warm/cool fill bands
  const envTex = new ProceduralEquirectTexture(256, 128);
  envTex.generationCallback = (polar, _uv, _coord, color) => {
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
      // Dark photographic industrial-design softbox studio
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
  envTex.update();
  ptScene.environment = envTex;
  ptScene.environmentIntensity = isLightScene || studioPreset === "daylight" ? 0.85 : 0.75;
  ptScene.background = isLightScene
    ? new THREE.Color(0xeae8e3)
    : studioPreset === "daylight"
      ? new THREE.Color(0xdce2ea)
      : studioPreset === "editorial"
        ? new THREE.Color(0x161210)
        : studioPreset === "clay"
          ? new THREE.Color(0x232830)
          : new THREE.Color(0x0c0f14);

  // Subtle satin studio infinity floor catching real multi-bounce shadows, color bleed & soft reflections
  const floorGeom = new THREE.PlaneGeometry(r * 28, r * 28);
  const floorMat = new THREE.MeshPhysicalMaterial({
    color: isLightScene
      ? 0xe8e5df
      : studioPreset === "daylight"
        ? 0xd6dce4
        : studioPreset === "editorial"
          ? 0x1e1915
          : 0x141820,
    roughness: isLightScene ? 0.58 : 0.36,
    metalness: isLightScene ? 0.02 : 0.1,
  });
  const floorMesh = new THREE.Mesh(floorGeom, floorMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.set(center.x, floorY - 0.04, center.z);
  ptScene.add(floorMesh);

  // Physical studio softbox area lights (real soft penumbra & specular strip highlights!)
  const keyArea = new ShapedAreaLight(
    studioPreset === "editorial" ? 0xffe0bd : 0xfff8ee,
    isLightScene ? 3.8 : 4.8,
    r * 2.4,
    r * 1.8,
  );
  keyArea.position.set(center.x + r * 1.7, center.y + r * 2.1, center.z + r * 1.9);
  keyArea.lookAt(center);
  ptScene.add(keyArea);

  const rimArea = new ShapedAreaLight(0xcde6ff, isLightScene ? 2.2 : 3.4, r * 1.6, r * 2.2);
  rimArea.position.set(center.x - r * 2.3, center.y + r * 1.2, center.z - r * 1.1);
  rimArea.lookAt(center);
  ptScene.add(rimArea);

  const topStrip = new ShapedAreaLight(0xffffff, isLightScene ? 2.2 : 3.6, r * 2.6, r * 0.55);
  topStrip.position.set(center.x, center.y + r * 2.7, center.z - r * 0.4);
  topStrip.lookAt(center);
  ptScene.add(topStrip);

  // Clone assembly meshes into clean path-tracing geometry (real transmissive glass + physical PBR!)
  const ownedGeoms: THREE.BufferGeometry[] = [floorGeom];
  const ownedMats: THREE.Material[] = [floorMat];
  const clayMode = studioPreset === "clay";

  for (const entry of entries) {
    if (!entry.group.visible) continue;
    entry.mesh.updateWorldMatrix(true, false);
    const geom = entry.mesh.geometry.clone();
    geom.applyMatrix4(entry.mesh.matrixWorld);
    ownedGeoms.push(geom);

    const p = entry.part;
    let mat: THREE.MeshPhysicalMaterial;
    if (clayMode) {
      mat = new THREE.MeshPhysicalMaterial({
        color: 0xd4d8df,
        roughness: 0.66,
        metalness: 0.02,
      });
    } else if (p.material === "glass") {
      // Real refractive acrylic/sapphire glass with true Fresnel reflection & transmission!
      mat = new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        roughness: 0.02,
        metalness: 0.0,
        transmission: 0.94,
        ior: 1.5,
        thickness: 2.0,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02,
      });
    } else if (p.material === "metal" || p.material === "brass") {
      mat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(p.color),
        roughness: p.material === "brass" ? 0.22 : 0.26,
        metalness: 0.95,
        clearcoat: 0.1,
        clearcoatRoughness: 0.2,
      });
    } else {
      const src = entry.baseMaterial;
      mat = new THREE.MeshPhysicalMaterial({
        color: src.color.clone(),
        roughness: src.roughness,
        metalness: src.metalness,
        clearcoat: p.material === "glossy" ? 0.9 : p.material === "pla" ? 0.16 : 0,
        clearcoatRoughness: p.material === "glossy" ? 0.08 : 0.4,
        ...(p.emissive
          ? {
              emissive: new THREE.Color(p.emissive),
              emissiveIntensity: Math.min(3.5, p.emissiveIntensity ?? 2.2),
            }
          : {}),
      });
    }
    ownedMats.push(mat);
    ptScene.add(new THREE.Mesh(geom, mat));

    // Include graphic OLED displays & crisp labels as thin emissive/textured surfaces in path trace
    if (entry.decal && entry.decal.visible && !clayMode) {
      entry.decal.updateWorldMatrix(true, false);
      const dGeom = entry.decal.geometry.clone();
      dGeom.applyMatrix4(entry.decal.matrixWorld);
      ownedGeoms.push(dGeom);
      const srcMat = entry.decal.material as THREE.MeshBasicMaterial;
      const isDisplay = entry.part.display !== undefined;
      const dMat = new THREE.MeshStandardMaterial({
        map: srcMat.map,
        roughness: isDisplay ? 0.08 : 0.45,
        metalness: 0,
        transparent: !isDisplay,
        ...(isDisplay
          ? {
              emissive: new THREE.Color(0xffffff),
              emissiveMap: srcMat.map,
              emissiveIntensity: 0.95,
            }
          : {}),
      });
      ownedMats.push(dMat);
      ptScene.add(new THREE.Mesh(dGeom, dMat));
    }
  }

  const tracer = new WebGLPathTracer(renderer);
  tracer.bounces = softwareGl ? 3 : 5;
  tracer.transmissiveBounces = softwareGl ? 2 : 4;
  tracer.filterGlossyFactor = 0.7;
  tracer.multipleImportanceSampling = true;
  tracer.renderDelay = 0;
  tracer.minSamples = 1;
  tracer.fadeDuration = 0;
  tracer.dynamicLowRes = false;
  tracer.rasterizeScene = false;
  tracer.renderScale = softwareGl ? 0.5 : 1.0;
  tracer.tiles.set(softwareGl ? 4 : 2, softwareGl ? 4 : 2);
  // Yield one tick so React paints the Path-Tracing status badge before synchronous BVH construction.
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  tracer.setScene(ptScene, camera);

  return {
    getSamples: () => Math.floor(tracer.samples),
    getMaxSamples: () => maxSamples,
    isConverged: () => tracer.samples >= maxSamples,
    renderSample: (force = false) => {
      const t0 = performance.now();
      const done = tracer.samples >= maxSamples;
      if (done && !force) {
        return { samples: Math.floor(tracer.samples), durationMs: 0 };
      }
      tracer.pausePathTracing = done;
      tracer.renderSample();
      const durationMs = performance.now() - t0;
      if (!done && durationMs > 140 && tracer.renderScale > 0.45) {
        tracer.renderScale = Math.max(0.45, Number((tracer.renderScale * 0.72).toFixed(2)));
        tracer.tiles.set(4, 4);
      }
      return { samples: Math.floor(tracer.samples), durationMs };
    },
    syncCamera: () => {
      tracer.pausePathTracing = false;
      tracer.updateCamera();
    },
    resize: () => {
      tracer.pausePathTracing = false;
      tracer.updateCamera();
    },
    dispose: () => {
      tracer.dispose();
      envTex.dispose();
      for (const g of ownedGeoms) g.dispose();
      for (const m of ownedMats) m.dispose();
    },
  };
}

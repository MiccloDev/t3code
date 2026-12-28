import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";

const MASK_LAYER = 1;

export interface HoverOutline {
  /** Draws a line around everything under `target` over the finished picture. */
  readonly render: (scene: THREE.Scene, camera: THREE.Camera, target: THREE.Object3D) => void;
  readonly setSize: (width: number, height: number) => void;
  readonly dispose: () => void;
}

export function createHoverOutline(
  renderer: THREE.WebGLRenderer,
  color: THREE.ColorRepresentation,
  widthPx: number,
): HoverOutline {
  const mask = new THREE.WebGLRenderTarget(1, 1, { samples: 4 });
  const fill = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  const quad = new FullScreenQuad(
    new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        mask: { value: mask.texture },
        reach: { value: new THREE.Vector2() },
        color: { value: new THREE.Color(color) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D mask;
        uniform vec2 reach;
        uniform vec3 color;
        varying vec2 vUv;
        void main() {
          float near = 0.0;
          for (int i = 0; i < 16; i++) {
            float angle = float(i) * 0.39269908;
            near = max(near, texture2D(mask, vUv + vec2(cos(angle), sin(angle)) * reach).r);
          }
          gl_FragColor = vec4(color, near * (1.0 - texture2D(mask, vUv).r));
          #include <colorspace_fragment>
        }`,
    }),
  );
  const material = quad.material as THREE.ShaderMaterial;

  return {
    render: (scene, camera, target) => {
      const { background, overrideMaterial } = scene;
      const { autoClear } = renderer;
      const layers = camera.layers.mask;
      target.traverse((object) => {
        if (object instanceof THREE.Mesh) object.layers.enable(MASK_LAYER);
      });
      renderer.shadowMap.autoUpdate = false;
      scene.background = null;
      scene.overrideMaterial = fill;
      camera.layers.set(MASK_LAYER);
      renderer.setRenderTarget(mask);
      renderer.autoClear = true;
      renderer.render(scene, camera);

      renderer.setRenderTarget(null);
      renderer.autoClear = false;
      quad.render(renderer);

      camera.layers.mask = layers;
      renderer.shadowMap.autoUpdate = true;
      renderer.autoClear = autoClear;
      scene.background = background;
      scene.overrideMaterial = overrideMaterial;
      target.traverse((object) => object.layers.disable(MASK_LAYER));
    },
    setSize: (width, height) => {
      const ratio = renderer.getPixelRatio();
      mask.setSize(Math.max(1, width * ratio), Math.max(1, height * ratio));
      material.uniforms.reach!.value.set(widthPx / width, widthPx / height);
    },
    dispose: () => {
      mask.dispose();
      fill.dispose();
      material.dispose();
      quad.dispose();
    },
  };
}

import { Scene, Vector2, Vector3, type Camera } from "three";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import fragmentShader from "../shaders/dither.frag.glsl?raw";
import vertexShader from "../shaders/dither.vert.glsl?raw";

export class DitherPass extends ShaderPass {
  still = false;
  readonly overlay = new Scene();
  private lastRender = performance.now();
  constructor(
    accent: number[],
    private readonly camera: Camera
  ) {
    super({
      uniforms: {
        tDiffuse: { value: null },
        uCenter: { value: new Vector2() },
        uRadius: { value: 1 },
        uTime: { value: 0 },
        uAccent: { value: new Vector3(...accent.map((channel) => channel / 255)) },
      },
      vertexShader,
      fragmentShader,
    });
  }
  setGlobe(x: number, y: number, radius: number) {
    this.uniforms.uCenter.value.set(x, y);
    this.uniforms.uRadius.value = radius;
  }
  override render(...parameters: Parameters<ShaderPass["render"]>) {
    const now = performance.now();
    if (!this.still) {
      this.uniforms.uTime.value += Math.min((now - this.lastRender) / 1000, 0.1);
    }
    this.lastRender = now;
    super.render(...parameters);
    const [renderer] = parameters;
    const { autoClear } = renderer;
    renderer.autoClear = false;
    renderer.render(this.overlay, this.camera);
    renderer.autoClear = autoClear;
  }
}

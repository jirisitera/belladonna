#define Bayer4(a) (Bayer2(0.5 * a) * 0.25 + Bayer2(a))
#define Bayer8(a) (Bayer4(0.5 * a) * 0.25 + Bayer2(a))

uniform sampler2D tDiffuse;
uniform vec2 uCenter;
uniform float uRadius;
uniform float uTime;
uniform vec3 uAccent;

varying vec2 vUv;

float Bayer2(vec2 a) {
  a = floor(a);
  return fract(a.x / 2.0 + a.y * a.y * 0.75);
}
float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  vec4 near = vec4(hash(i), hash(i + vec3(1, 0, 0)), hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)));
  vec4 far = vec4(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)));
  vec4 z = mix(near, far, f.z);
  vec2 y = mix(z.xy, z.zw, f.y);
  return mix(y.x, y.y, f.x);
}
void main() {
  vec2 p = (gl_FragCoord.xy - uCenter) / uRadius;
  float range = length(p);
  float dither = Bayer8(gl_FragCoord.xy);
  vec3 scene = pow(texture2D(tDiffuse, vUv).rgb, vec3(1.0 / 2.2));
  float level = max(scene.r, max(scene.g, scene.b));

  vec3 color = uAccent;
  float brightness = 0.0;
  float feed = 0.0;
  if (range < 1.0) {
    float facing = sqrt(1.0 - range * range);
    feed = 0.38 * pow(1.0 - facing, 2.5);
    brightness = 0.45;
  } else {
    float height = range - 1.0;
    float side = 0.65 + 0.35 * dot(p / range, normalize(vec2(-0.6, 0.8)));
    float glow = 0.5 * exp(-height * 9.0) * side;
    vec3 drift = vec3(p - p / range * uTime * 0.03, uTime * 0.04) * 1.7;
    float clouds = noise(drift) * 0.65 + noise(drift * 2.1 + 7.0) * 0.35;
    float haze = smoothstep(0.42, 0.85, clouds) * 0.6 * exp(-height * 0.75);
    feed = glow + haze;
    brightness = 0.28 + 0.3 * exp(-height * 4.0);
    feed *= smoothstep(0.0, 0.7 * uRadius, gl_FragCoord.y);
  }
  float sceneFeed = 0.95 * level + 0.2 * smoothstep(0.1, 0.2, level);
  if (level > 0.04 && sceneFeed > feed) {
    color = pow(scene / level, vec3(1.7));
    feed = sceneFeed;
    brightness = min(1.0, 0.24 + 0.82 * level);
  }
  gl_FragColor = vec4(color * brightness, 1.0) * step(1.0, feed + dither);
}

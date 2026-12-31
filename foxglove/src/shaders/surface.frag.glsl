uniform vec3 uColor;
uniform float uNear;
uniform float uFar;
uniform float uGamma;

varying vec3 vNormal;
varying vec3 vView;

void main() {
  float facing = dot(normalize(vNormal), normalize(vView));
  float edge = pow(1.0 - abs(facing), 2.0);
  float brightness = facing > 0.0 ? uNear * (0.8 + 0.7 * edge) : uFar * (1.0 + 1.5 * edge);
  gl_FragColor = vec4(pow(uColor * min(brightness, 1.0), vec3(uGamma)), 1.0);
}

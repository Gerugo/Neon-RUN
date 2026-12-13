import {
  AdaptiveQualityState,
  CascadeSpec,
  ConcreteQualityTier,
  DEFAULT_GRAPHICS_SETTINGS,
  GraphicsBackendMode,
  GraphicsSettings,
  QUALITY_TIERS,
  QualityTierSpec,
  chooseInitialAutoTier,
  computeBloomPyramidSizes,
  computeCascadeSpecs,
  createAdaptiveState,
  normalizeGraphicsSettings,
  resolveGraphicsBackendMode,
  stepAdaptiveQuality,
} from './graphicsConfig';

export interface GraphicsTelemetry {
  backend: GraphicsBackendMode;
  floatRenderTarget: boolean;
  floatFormat: 'RGBA16F' | 'RGBA8' | 'none';
  effectiveQuality: ConcreteQualityTier;
  requestedQuality: GraphicsSettings['quality'];
  dynamicResScale: number;
  dpr: number;
  bloomEnabled: boolean;
  bloomLevels: number;
  bloomBaseSize: [number, number];
  giEnabled: boolean;
  giCascades: number;
  giAtlasSize: number;
  toneMapper: 'AgX';
  emitterCount: number;
  occluderCount: number;
  emaFrameMs: number;
  contextLost: boolean;
}

export interface FrameOpticalFx {
  aberration?: number;
  speedIntensity?: number;
}

interface RenderTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  width: number;
  height: number;
}

const MAX_EMISSIVE_QUADS = 420;
const FLOATS_PER_VERTEX = 9; // ndcX, ndcY, localU, localV, r, g, b, intensity, kind
const VERTS_PER_QUAD = 6;
const MAX_OCCLUDERS = 24;

// Static hex -> linear RGB cache (zero per-frame allocations)
const LINEAR_COLOR_CACHE = new Map<string, [number, number, number]>();

function srgbToLinearChannel(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function hexToLinearRgb(hex: string): [number, number, number] {
  const key = hex || '#FFB703';
  const cached = LINEAR_COLOR_CACHE.get(key);
  if (cached) return cached;
  let clean = key.charAt(0) === '#' ? key.slice(1) : key;
  if (clean.length === 3) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  const num = parseInt(clean.slice(0, 6), 16);
  const r = srgbToLinearChannel(((num >> 16) & 255) / 255);
  const g = srgbToLinearChannel(((num >> 8) & 255) / 255);
  const b = srgbToLinearChannel((num & 255) / 255);
  const val: [number, number, number] = [r, g, b];
  if (LINEAR_COLOR_CACHE.size < 128) {
    LINEAR_COLOR_CACHE.set(key, val);
  }
  return val;
}

// ============================================================================
// GLSL ES 3.00 SHADERS
// ============================================================================

const FULLSCREEN_VERT = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

// 1) HDR Emissive Primitives (Disc / Capsule Segment / Ring / Tight Thruster) -> Linear HDR RT
const EMISSIVE_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aNdc;
layout(location = 1) in vec2 aLocal;
layout(location = 2) in vec3 aColor;
layout(location = 3) in float aIntensity;
layout(location = 4) in float aKind;

out vec2 vLocal;
out vec3 vColor;
out float vIntensity;
out float vKind;

void main() {
  vLocal = aLocal;
  vColor = aColor;
  vIntensity = aIntensity;
  vKind = aKind;
  gl_Position = vec4(aNdc, 0.0, 1.0);
}
`;

const EMISSIVE_FRAG = `#version 300 es
precision highp float;
in vec2 vLocal;
in vec3 vColor;
in float vIntensity;
in float vKind;

uniform float uHdrEncodeScale; // 1.0 in RGBA16F, 0.25 in RGBA8 fallback
out vec4 fragColor;

void main() {
  float falloff = 0.0;
  if (vKind < 0.5) {
    // Soft radial plasma disc with bright incandescent core
    float r2 = dot(vLocal, vLocal);
    if (r2 > 1.0) discard;
    float edge = 1.0 - r2;
    falloff = exp(-r2 * 3.4) * edge * edge;
  } else if (vKind < 1.5) {
    // Oriented beam / capsule segment (vLocal.x in [-1,1] length, vLocal.y in [-1,1] thickness)
    float dy = abs(vLocal.y);
    float dx = max(0.0, abs(vLocal.x) - 0.82) / 0.18;
    float d2 = dy * dy + dx * dx;
    if (d2 > 1.0) discard;
    float core = exp(-d2 * 4.2);
    falloff = core * (1.0 - d2);
  } else if (vKind < 2.5) {
    // Shockwave / shield halo ring
    float r = length(vLocal);
    if (r > 1.0) discard;
    float band = (r - 0.76) * 5.8;
    falloff = exp(-band * band) * (1.0 - r * r * 0.25);
  } else {
    // Tight-core engine thruster disc: crisp hot nozzle core with fast, smooth outer falloff
    float r2 = dot(vLocal, vLocal);
    if (r2 > 1.0) discard;
    float edge = 1.0 - r2;
    falloff = exp(-r2 * 6.5) * edge * edge * edge;
  }
  vec3 radiance = vColor * (vIntensity * falloff) * uHdrEncodeScale;
  fragColor = vec4(radiance, 1.0);
}
`;

// 2) Analytical 2D SDF Occluder Field + Horizon Surface Mask
const SDF_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;

uniform float uAspect;
uniform float uHorizonV;
uniform int uOccCount;
uniform vec4 uOccData[${MAX_OCCLUDERS}]; // (cx, cy, rx, ry) in aspect-corrected centered space
uniform float uOccKind[${MAX_OCCLUDERS}]; // 0 = circle (rx), 1 = box (rx, ry)
uniform float uEncodeLdr; // 0.0 in RGBA16F, 1.0 in RGBA8

out vec4 fragColor;

float sdBox(vec2 p, vec2 b) {
  vec2 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}

void main() {
  vec2 p = vec2((vUv.x - 0.5) * uAspect, vUv.y - 0.5);
  float minD = 1.6;
  for (int i = 0; i < ${MAX_OCCLUDERS}; i++) {
    if (i >= uOccCount) break;
    vec4 oc = uOccData[i];
    vec2 rel = p - oc.xy;
    float d;
    if (uOccKind[i] < 0.5) {
      d = length(rel) - oc.z;
    } else {
      d = sdBox(rel, oc.zw);
    }
    minD = min(minD, d);
  }

  // Surface reception mask: full GI reflection on highway deck/entities below horizon,
  // soft atmospheric scatter in the sky above horizon.
  float belowHorizon = smoothstep(uHorizonV + 0.05, uHorizonV - 0.04, vUv.y);
  float surfaceMask = mix(0.14, 1.0, belowHorizon);

  float outD = uEncodeLdr > 0.5 ? clamp(minD * 0.5 + 0.5, 0.0, 1.0) : minD;
  fragColor = vec4(outD, surfaceMask, 0.0, 1.0);
}
`;

// 3) True Radiance Cascades 2D Raymarching + Bilinear Probe Cascade Merging
const RC_CASCADE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uSdfTex;
uniform sampler2D uEmissiveTex;
uniform sampler2D uUpperCascade;
uniform float uAspect;
uniform int uAngularSide;     // 2, 4, 8, 16
uniform int uNextAngularSide; // 4, 8, 16, 32
uniform int uProbesCount;     // atlasSize / uAngularSide
uniform int uNextProbesCount; // uProbesCount / 2
uniform float uTStart;
uniform float uTEnd;
uniform int uSteps;
uniform int uHasUpper;
uniform float uHdrDecodeScale; // 1.0 in RGBA16F, 4.0 in RGBA8
uniform float uHdrEncodeScale; // 1.0 in RGBA16F, 0.25 in RGBA8
uniform float uDecodeLdrSdf;   // 0.0 in RGBA16F, 1.0 in RGBA8

out vec4 fragColor;

const float TWO_PI = 6.28318530718;

float readSdf(vec2 uv) {
  float raw = texture(uSdfTex, uv).r;
  return uDecodeLdrSdf > 0.5 ? (raw * 2.0 - 1.0) : raw;
}

vec3 readEmissive(vec2 uv) {
  return texture(uEmissiveTex, uv).rgb * uHdrDecodeScale;
}

vec4 fetchUpper(ivec2 probe, int rayIdx) {
  ivec2 clamped = clamp(probe, ivec2(0), ivec2(uNextProbesCount - 1));
  int dx = rayIdx % uNextAngularSide;
  int dy = rayIdx / uNextAngularSide;
  ivec2 tc = clamped * uNextAngularSide + ivec2(dx, dy);
  vec4 v = texelFetch(uUpperCascade, tc, 0);
  return vec4(v.rgb * uHdrDecodeScale, v.a);
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec2 probeIdx = px / uAngularSide;
  ivec2 dirCell = px - probeIdx * uAngularSide;
  int rayIdx = dirCell.y * uAngularSide + dirCell.x;
  int totalRays = uAngularSide * uAngularSide;

  vec2 probeUv = (vec2(probeIdx) + 0.5) / float(uProbesCount);
  vec2 probePos = vec2((probeUv.x - 0.5) * uAspect, probeUv.y - 0.5);

  float angle = (float(rayIdx) + 0.5) / float(totalRays) * TWO_PI;
  vec2 rayDir = vec2(cos(angle), sin(angle));

  float intervalLen = max(0.001, uTEnd - uTStart);
  float maxStep = intervalLen / float(uSteps);

  vec3 accumRad = vec3(0.0);
  float visibility = 1.0;
  float t = uTStart;

  // Distance-aided raymarching over the analytical 2D SDF + dynamic HDR emissive field
  int maxIter = uSteps * 2;
  for (int i = 0; i < 20; i++) {
    if (i >= maxIter || t >= uTEnd || visibility <= 0.02) break;
    float probeT = min(uTEnd, t + maxStep * 0.5);
    vec2 samplePos = probePos + rayDir * probeT;
    vec2 sampleUv = vec2(samplePos.x / uAspect + 0.5, samplePos.y + 0.5);

    if (sampleUv.x < 0.0 || sampleUv.x > 1.0 || sampleUv.y < 0.0 || sampleUv.y > 1.0) {
      break;
    }

    float d = readSdf(sampleUv);
    vec3 em = readEmissive(sampleUv);

    // Sphere-trace acceleration bounded by maxStep so thin projectiles/lasers are never skipped,
    // while weighting integrated radiance strictly by the actual segment length segLen.
    float advance = clamp(d * 0.85, maxStep * 0.45, maxStep);
    float segLen = min(advance, uTEnd - t);
    float midT = min(uTEnd, t + segLen * 0.5);

    float atten = 1.0 / (1.0 + midT * midT * 22.0);
    accumRad += visibility * em * (segLen * 15.0 * atten);

    // Real SDF occlusion: solid obstacles block light from behind them, casting soft GI shadows
    if (d < 0.0025 && midT > 0.014) {
      visibility *= 0.08;
      break;
    }

    t += segLen;
  }

  // Merge surviving ray transmittance with upper (coarser) cascade via bilinear probe interpolation
  // and 4-way child angular integration
  if (uHasUpper == 1 && visibility > 0.02) {
    vec2 fp = (vec2(probeIdx) + 0.5) * 0.5 - 0.5;
    ivec2 p0 = ivec2(floor(fp));
    vec2 w = clamp(fp - vec2(p0), 0.0, 1.0);

    vec4 merged = vec4(0.0);
    int baseUpperRay = rayIdx * 4;
    for (int d = 0; d < 4; d++) {
      int ur = baseUpperRay + d;
      vec4 c00 = fetchUpper(p0, ur);
      vec4 c10 = fetchUpper(p0 + ivec2(1, 0), ur);
      vec4 c01 = fetchUpper(p0 + ivec2(0, 1), ur);
      vec4 c11 = fetchUpper(p0 + ivec2(1, 1), ur);
      vec4 top = mix(c00, c10, w.x);
      vec4 bot = mix(c01, c11, w.x);
      merged += mix(top, bot, w.y) * 0.25;
    }
    accumRad += visibility * merged.rgb;
    visibility *= merged.a;
  }

  fragColor = vec4(accumRad * uHdrEncodeScale, clamp(visibility, 0.0, 1.0));
}
`;

// 4) Radiance Cascades Fluence Resolve (integrates Cascade 0's 2x2 angular rays per probe)
const RC_RESOLVE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uCascade0;
uniform float uHdrDecodeScale;
uniform float uHdrEncodeScale;
out vec4 fragColor;

void main() {
  ivec2 probe = ivec2(gl_FragCoord.xy);
  ivec2 base = probe * 2;
  vec3 c00 = texelFetch(uCascade0, base + ivec2(0, 0), 0).rgb;
  vec3 c10 = texelFetch(uCascade0, base + ivec2(1, 0), 0).rgb;
  vec3 c01 = texelFetch(uCascade0, base + ivec2(0, 1), 0).rgb;
  vec3 c11 = texelFetch(uCascade0, base + ivec2(1, 1), 0).rgb;
  vec3 irradiance = (c00 + c10 + c01 + c11) * 0.25 * uHdrDecodeScale;
  fragColor = vec4(irradiance * uHdrEncodeScale, 1.0);
}
`;

// 5) HDR Bloom Soft-Knee Prefilter (reads dedicated HDR emissive RT + gentle bright-scene lift)
const BLOOM_PREFILTER_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uEmissiveTex;
uniform sampler2D uSceneTex;
uniform float uThreshold;
uniform float uKnee;
uniform float uHdrDecodeScale;
uniform float uHdrEncodeScale;
out vec4 fragColor;

vec3 softKnee(vec3 color, float threshold, float knee) {
  float br = max(color.r, max(color.g, color.b));
  float soft = br - threshold + knee;
  soft = clamp(soft, 0.0, 2.0 * knee);
  soft = soft * soft / max(4.0 * knee, 0.0001);
  float contrib = max(soft, br - threshold) / max(br, 0.0001);
  return color * max(0.0, contrib);
}

void main() {
  vec3 em = texture(uEmissiveTex, vUv).rgb * uHdrDecodeScale;
  vec3 scSrgb = texture(uSceneTex, vUv).rgb;
  vec3 scLin = pow(max(scSrgb, vec3(0.0)), vec3(2.2));
  // Primary bloom source is genuine unclamped HDR emissive buffer (>1.0);
  // tiny scene highlight lift keeps solar horizon rim cohesive.
  vec3 src = em + max(scLin - vec3(0.86), vec3(0.0)) * 0.35;
  vec3 filtered = softKnee(src, uThreshold, uKnee);
  fragColor = vec4(filtered * uHdrEncodeScale, 1.0);
}
`;

// 6) Dual Kawase Downsample (5-tap dual-Kawase kernel)
const KAWASE_DOWN_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uTex;
uniform vec2 uHalfPixel;
uniform float uOffset;
out vec4 fragColor;

void main() {
  vec2 o = uHalfPixel * uOffset;
  vec3 sum = texture(uTex, vUv).rgb * 4.0;
  sum += texture(uTex, vUv - o).rgb;
  sum += texture(uTex, vUv + o).rgb;
  sum += texture(uTex, vUv + vec2(o.x, -o.y)).rgb;
  sum += texture(uTex, vUv - vec2(o.x, -o.y)).rgb;
  fragColor = vec4(sum * 0.125, 1.0);
}
`;

// 7) Dual Kawase Upsample (8-tap dual-Kawase kernel + energy-conserving mip merge)
const KAWASE_UP_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uTex;
uniform sampler2D uSkipTex;
uniform vec2 uHalfPixel;
uniform float uOffset;
uniform float uBlendWeight;
out vec4 fragColor;

void main() {
  vec2 o = uHalfPixel * uOffset;
  vec3 sum = texture(uTex, vUv + vec2(-o.x * 2.0, 0.0)).rgb;
  sum += texture(uTex, vUv + vec2(-o.x, o.y)).rgb * 2.0;
  sum += texture(uTex, vUv + vec2(0.0, o.y * 2.0)).rgb;
  sum += texture(uTex, vUv + vec2(o.x, o.y)).rgb * 2.0;
  sum += texture(uTex, vUv + vec2(o.x * 2.0, 0.0)).rgb;
  sum += texture(uTex, vUv + vec2(o.x, -o.y)).rgb * 2.0;
  sum += texture(uTex, vUv + vec2(0.0, -o.y * 2.0)).rgb;
  sum += texture(uTex, vUv + vec2(-o.x, -o.y)).rgb * 2.0;
  vec3 up = sum / 12.0;
  vec3 skip = texture(uSkipTex, vUv).rgb;
  fragColor = vec4(skip + up * uBlendWeight, 1.0);
}
`;

// 8) Final Linear Composite + Radiance Cascades GI + Dual Kawase Bloom + Edge Optical FX + AgX Filmic Tone Mapping + sRGB + IGN Dithering
const FINAL_COMPOSITE_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uSceneTex;
uniform sampler2D uEmissiveTex;
uniform sampler2D uBloomTex;
uniform sampler2D uGiTex;
uniform sampler2D uSdfTex;
uniform float uBloomEnabled;
uniform float uBloomIntensity;
uniform float uGiEnabled;
uniform float uGiStrength;
uniform float uExposure;
uniform float uHdrDecodeScale;
uniform float uTime;
uniform float uAberration;
uniform float uSpeedIntensity;

out vec4 fragColor;

// Exact sRGB transfer functions
vec3 srgbToLinear(vec3 c) {
  bvec3 cut = lessThanEqual(c, vec3(0.04045));
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, vec3(cut));
}

vec3 linearToSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  bvec3 cut = lessThanEqual(c, vec3(0.0031308));
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return clamp(mix(hi, lo, vec3(cut)), 0.0, 1.0);
}

// True AgX Filmic Tone Mapping (Troy Sobotka / Blender 4.x inset/outset + 6th-order sigmoid)
vec3 agxDefaultContrastApprox(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return + 15.5     * x4 * x2
         - 40.14    * x4 * x
         + 31.96    * x4
         - 6.868    * x2 * x
         + 0.4298   * x2
         + 0.1191   * x
         - 0.00232;
}

vec3 agxToneMap(vec3 val) {
  const mat3 agxMat = mat3(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992,  0.878468636469772,  0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  const mat3 agxMatInv = mat3(
    1.19687900512017,   -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417,   -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116
  );
  const float minEv = -12.47393;
  const float maxEv = 4.026069;

  val = max(val, vec3(1e-6));
  val = agxMat * val;
  val = clamp(log2(val), minEv, maxEv);
  val = (val - minEv) / (maxEv - minEv);
  val = agxDefaultContrastApprox(val);

  // AgX Punchy look in AgX log/display space (deep aerospace blacks + vivid neon chroma)
  const vec3 lw = vec3(0.2126, 0.7152, 0.0722);
  val = pow(max(val, vec3(0.0)), vec3(1.16));
  float luma = dot(val, lw);
  val = mix(vec3(luma), val, 1.24);

  val = agxMatInv * val;
  val = clamp(val, 0.0, 1.0);
  // AgX EOTF: polynomial outputs ~gamma 2.2 display-referred values; linearize before exact linearToSrgb
  return pow(val, vec3(2.2));
}

// Interleaved Gradient Noise (Jorge Jimenez) for smooth anti-banding dithering
float ign(vec2 p) {
  vec3 magic = vec3(0.06711056, 0.00583715, 52.9829189);
  return fract(magic.z * fract(dot(p, magic.xy)));
}

void main() {
  vec2 delta = vUv - vec2(0.5);
  float r2 = dot(delta, delta);

  // Zero-blur at center: radial chromatic aberration affects ONLY screen edges during Dash/Overdrive/Hits
  vec3 sceneSrgb;
  if (uAberration > 0.0001) {
    vec2 abOff = delta * (uAberration * r2 * 4.0);
    sceneSrgb = vec3(
      texture(uSceneTex, clamp(vUv + abOff, 0.0, 1.0)).r,
      texture(uSceneTex, vUv).g,
      texture(uSceneTex, clamp(vUv - abOff, 0.0, 1.0)).b
    );
  } else {
    sceneSrgb = texture(uSceneTex, vUv).rgb;
  }

  vec3 hdr = srgbToLinear(sceneSrgb);

  // 1) Apply Real-Time Radiance Cascades 2D Global Illumination
  if (uGiEnabled > 0.5) {
    vec3 gi = texture(uGiTex, vUv).rgb * uHdrDecodeScale;
    float surfaceMask = texture(uSdfTex, vUv).g;
    // Physically grounded diffuse reception + specular deck sheen on titanium highway
    vec3 albedoLift = hdr * 0.90 + vec3(0.10);
    hdr += gi * albedoLift * (surfaceMask * uGiStrength);
  }

  // 2) Add crisp HDR emissive core lift (directly from unclamped emissive RT)
  vec3 emissive = texture(uEmissiveTex, vUv).rgb * uHdrDecodeScale;
  hdr += emissive * 0.28;

  // 3) Add Dual Kawase HDR Bloom (with subtle high-speed boost energy lift)
  if (uBloomEnabled > 0.5) {
    vec3 bloom = texture(uBloomTex, vUv).rgb * uHdrDecodeScale;
    hdr += bloom * (uBloomIntensity * (1.0 + uSpeedIntensity * 0.16));
  }

  // Subtle peripheral focus vignette during Boost/Dash/Overdrive (keeps center unobstructed & crisp)
  if (uSpeedIntensity > 0.01) {
    hdr *= 1.0 - smoothstep(0.18, 0.72, r2) * (uSpeedIntensity * 0.14);
  }

  // 4) Exposure + AgX Filmic Tone Mapping (returns linear display-referred light)
  vec3 mappedLinear = agxToneMap(hdr * uExposure);

  // 5) Exact Linear -> sRGB EOTF^-1 + subtle IGN dithering to eliminate sunset gradient banding
  vec3 srgb = linearToSrgb(mappedLinear);
  float dither = (ign(gl_FragCoord.xy + fract(uTime) * 17.0) - 0.5) / 255.0;
  fragColor = vec4(clamp(srgb + dither, 0.0, 1.0), 1.0);
}
`;

// ============================================================================
// WEBGL2 PIPELINE CLASS
// ============================================================================

export class NeonRunWebGL2Pipeline {
  private glCanvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private backend: GraphicsBackendMode = 'canvas2d-fallback';
  private floatFormat: 'RGBA16F' | 'RGBA8' | 'none' = 'none';
  private isFloatRT = false;
  private contextLost = false;

  private settings: GraphicsSettings = { ...DEFAULT_GRAPHICS_SETTINGS };
  private adaptive: AdaptiveQualityState;
  private viewW = 390;
  private viewH = 844;
  private dpr = 1;
  private forceNoWebGL = false;
  private forceNoFloat = false;

  // Shaders & VAOs
  private fullscreenVao: WebGLVertexArrayObject | null = null;
  private emissiveVao: WebGLVertexArrayObject | null = null;
  private emissiveVbo: WebGLBuffer | null = null;

  private progEmissive: WebGLProgram | null = null;
  private progSdf: WebGLProgram | null = null;
  private progRc: WebGLProgram | null = null;
  private progRcResolve: WebGLProgram | null = null;
  private progBloomPre: WebGLProgram | null = null;
  private progKawaseDown: WebGLProgram | null = null;
  private progKawaseUp: WebGLProgram | null = null;
  private progFinal: WebGLProgram | null = null;
  private uLocCache = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();

  // Textures & FBOs
  private sceneTex: WebGLTexture | null = null;
  private sceneTexW = 0;
  private sceneTexH = 0;
  private emissiveRt: RenderTarget | null = null;
  private sdfRt: RenderTarget | null = null;
  private rcPingRt: RenderTarget | null = null;
  private rcPongRt: RenderTarget | null = null;
  private giResolvedRt: RenderTarget | null = null;
  private bloomPreRt: RenderTarget | null = null;
  private bloomDownRts: RenderTarget[] = [];
  private bloomUpRts: RenderTarget[] = [];
  private cascadeSpecs: CascadeSpec[] = [];
  private allocatedKey = '';

  // Pre-allocated zero-GC per-frame geometry buffers
  private emissiveVerts = new Float32Array(MAX_EMISSIVE_QUADS * VERTS_PER_QUAD * FLOATS_PER_VERTEX);
  private emissiveQuadCount = 0;

  private occData = new Float32Array(MAX_OCCLUDERS * 4);
  private occKind = new Float32Array(MAX_OCCLUDERS);
  private occCount = 0;

  private lastFrameTs = 0;
  private lastEmitterCount = 0;
  private lastOccluderCount = 0;

  constructor(glCanvas: HTMLCanvasElement, initialSettings?: Partial<GraphicsSettings>) {
    this.glCanvas = glCanvas;
    this.settings = normalizeGraphicsSettings(initialSettings);

    const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
    this.forceNoWebGL = params.get('nogl') === '1';
    this.forceNoFloat = params.get('nofloat') === '1';

    const touchLike =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(pointer: coarse)').matches || Math.min(window.innerWidth, window.innerHeight) <= 520);
    this.adaptive = createAdaptiveState(
      chooseInitialAutoTier(
        typeof window !== 'undefined' ? window.innerWidth : 1280,
        typeof window !== 'undefined' ? window.innerHeight : 720,
        Boolean(touchLike)
      )
    );

    this.glCanvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.glCanvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);

    this.initContext();
  }

  private handleContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    this.glCanvas.classList.add('hidden');
  };

  private handleContextRestored = () => {
    this.contextLost = false;
    this.allocatedKey = '';
    this.sceneTexW = 0;
    this.sceneTexH = 0;
    this.initContext();
    if (this.isActive()) {
      this.ensureTargets();
    }
  };

  private initContext() {
    if (this.forceNoWebGL) {
      this.backend = 'canvas2d-fallback';
      this.floatFormat = 'none';
      this.isFloatRT = false;
      this.gl = null;
      this.glCanvas.classList.add('hidden');
      return;
    }

    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = this.glCanvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: false,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      });
    } catch {
      gl = null;
    }

    if (!gl) {
      this.backend = 'canvas2d-fallback';
      this.floatFormat = 'none';
      this.isFloatRT = false;
      this.gl = null;
      this.glCanvas.classList.add('hidden');
      return;
    }

    this.gl = gl;

    // Detect real float/half-float render target support AND verify completeness
    const extFloat = gl.getExtension('EXT_color_buffer_float');
    const extHalfFloat = gl.getExtension('EXT_color_buffer_half_float');
    let floatRtVerified = false;
    if (!this.forceNoFloat && (extFloat || extHalfFloat)) {
      floatRtVerified = this.probeHalfFloatRenderTarget(gl);
    }

    this.backend = resolveGraphicsBackendMode({
      hasWebGL2: true,
      hasFloatRenderTarget: floatRtVerified,
      forceNoWebGL: this.forceNoWebGL,
      forceNoFloat: this.forceNoFloat,
    });
    this.isFloatRT = this.backend === 'webgl2-hdr16f';
    this.floatFormat = this.isFloatRT ? 'RGBA16F' : 'RGBA8';

    if (!this.compileAllPrograms(gl)) {
      this.backend = 'canvas2d-fallback';
      this.floatFormat = 'none';
      this.isFloatRT = false;
      this.gl = null;
      this.glCanvas.classList.add('hidden');
      return;
    }

    this.createStaticGeometry(gl);
    this.sceneTex = this.createLinearTexture(gl, 2, 2, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
    this.sceneTexW = 0;
    this.sceneTexH = 0;
    this.glCanvas.classList.remove('hidden');
  }

  private probeHalfFloatRenderTarget(gl: WebGL2RenderingContext): boolean {
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) return false;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(tex);
    return status === gl.FRAMEBUFFER_COMPLETE;
  }

  private compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn('[NeonRunGL] Shader compile error:', gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  private linkProgram(gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string): WebGLProgram | null {
    const vs = this.compileShader(gl, gl.VERTEX_SHADER, vertSrc);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn('[NeonRunGL] Program link error:', gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  private compileAllPrograms(gl: WebGL2RenderingContext): boolean {
    this.uLocCache.clear();
    this.progEmissive = this.linkProgram(gl, EMISSIVE_VERT, EMISSIVE_FRAG);
    this.progSdf = this.linkProgram(gl, FULLSCREEN_VERT, SDF_FRAG);
    this.progRc = this.linkProgram(gl, FULLSCREEN_VERT, RC_CASCADE_FRAG);
    this.progRcResolve = this.linkProgram(gl, FULLSCREEN_VERT, RC_RESOLVE_FRAG);
    this.progBloomPre = this.linkProgram(gl, FULLSCREEN_VERT, BLOOM_PREFILTER_FRAG);
    this.progKawaseDown = this.linkProgram(gl, FULLSCREEN_VERT, KAWASE_DOWN_FRAG);
    this.progKawaseUp = this.linkProgram(gl, FULLSCREEN_VERT, KAWASE_UP_FRAG);
    this.progFinal = this.linkProgram(gl, FULLSCREEN_VERT, FINAL_COMPOSITE_FRAG);

    return Boolean(
      this.progEmissive &&
        this.progSdf &&
        this.progRc &&
        this.progRcResolve &&
        this.progBloomPre &&
        this.progKawaseDown &&
        this.progKawaseUp &&
        this.progFinal
    );
  }

  private getULoc(prog: WebGLProgram, name: string): WebGLUniformLocation | null {
    let map = this.uLocCache.get(prog);
    if (!map) {
      map = new Map<string, WebGLUniformLocation | null>();
      this.uLocCache.set(prog, map);
    }
    if (map.has(name)) return map.get(name)!;
    const loc = this.gl ? this.gl.getUniformLocation(prog, name) : null;
    map.set(name, loc);
    return loc;
  }

  private createStaticGeometry(gl: WebGL2RenderingContext) {
    this.fullscreenVao = gl.createVertexArray();

    this.emissiveVao = gl.createVertexArray();
    this.emissiveVbo = gl.createBuffer();
    gl.bindVertexArray(this.emissiveVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.emissiveVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.emissiveVerts.byteLength, gl.DYNAMIC_DRAW);

    const stride = FLOATS_PER_VERTEX * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 16);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 28);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 32);

    gl.bindVertexArray(null);
  }

  private createLinearTexture(
    gl: WebGL2RenderingContext,
    width: number,
    height: number,
    internalFormat: number,
    format: number,
    type: number,
    filter: number
  ): WebGLTexture {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private createRenderTarget(gl: WebGL2RenderingContext, width: number, height: number, nearest = false): RenderTarget {
    const w = Math.max(2, Math.round(width));
    const h = Math.max(2, Math.round(height));
    const internalFormat = this.isFloatRT ? gl.RGBA16F : gl.RGBA8;
    const type = this.isFloatRT ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    const filter = nearest ? gl.NEAREST : gl.LINEAR;
    const tex = this.createLinearTexture(gl, w, h, internalFormat, gl.RGBA, type, filter);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex, width: w, height: h };
  }

  private destroyTarget(gl: WebGL2RenderingContext, rt: RenderTarget | null) {
    if (!rt) return;
    gl.deleteFramebuffer(rt.fbo);
    gl.deleteTexture(rt.tex);
  }

  private destroyAllTargets(gl: WebGL2RenderingContext) {
    this.destroyTarget(gl, this.emissiveRt);
    this.destroyTarget(gl, this.sdfRt);
    this.destroyTarget(gl, this.rcPingRt);
    this.destroyTarget(gl, this.rcPongRt);
    this.destroyTarget(gl, this.giResolvedRt);
    this.destroyTarget(gl, this.bloomPreRt);
    for (let i = 0; i < this.bloomDownRts.length; i++) this.destroyTarget(gl, this.bloomDownRts[i]);
    for (let i = 0; i < this.bloomUpRts.length; i++) this.destroyTarget(gl, this.bloomUpRts[i]);
    this.emissiveRt = null;
    this.sdfRt = null;
    this.rcPingRt = null;
    this.rcPongRt = null;
    this.giResolvedRt = null;
    this.bloomPreRt = null;
    this.bloomDownRts = [];
    this.bloomUpRts = [];
  }

  public getEffectiveTierSpec(): QualityTierSpec {
    const tier: ConcreteQualityTier =
      this.settings.quality === 'auto' ? this.adaptive.tier : this.settings.quality;
    return QUALITY_TIERS[tier];
  }

  public getEffectiveDpr(windowDpr: number): number {
    const spec = this.getEffectiveTierSpec();
    const raw = windowDpr || 1;
    const scale = this.settings.quality === 'auto' ? this.adaptive.resScale : 1.0;
    const floor = Math.min(raw, 1.0);
    return Math.max(floor, Math.min(raw, spec.maxDpr) * scale);
  }

  public isActive(): boolean {
    return this.backend !== 'canvas2d-fallback' && Boolean(this.gl) && !this.contextLost;
  }

  public setSettings(next: Partial<GraphicsSettings>) {
    this.settings = normalizeGraphicsSettings({ ...this.settings, ...next });
    this.allocatedKey = '';
    if (this.isActive()) {
      this.ensureTargets();
    }
  }

  public getSettings(): GraphicsSettings {
    return { ...this.settings };
  }

  public resize(viewW: number, viewH: number, windowDpr: number) {
    this.viewW = Math.max(320, Math.round(viewW));
    this.viewH = Math.max(320, Math.round(viewH));
    this.dpr = this.getEffectiveDpr(windowDpr);
    const pw = Math.max(2, Math.round(this.viewW * this.dpr));
    const ph = Math.max(2, Math.round(this.viewH * this.dpr));
    if (this.glCanvas.width !== pw || this.glCanvas.height !== ph) {
      this.glCanvas.width = pw;
      this.glCanvas.height = ph;
    }
    if (this.isActive()) {
      this.ensureTargets();
    }
  }

  private ensureTargets() {
    const gl = this.gl;
    if (!gl || this.contextLost) return;
    const spec = this.getEffectiveTierSpec();
    const pw = Math.max(2, this.glCanvas.width);
    const ph = Math.max(2, this.glCanvas.height);
    const key = `${pw}x${ph}:${spec.id}:${this.isFloatRT ? 1 : 0}`;
    if (key === this.allocatedKey) return;
    this.allocatedKey = key;

    this.destroyAllTargets(gl);

    // Emissive HDR RT at half resolution (crisp & fast for both Bloom and GI)
    const emW = Math.max(64, Math.round(pw * 0.5));
    const emH = Math.max(64, Math.round(ph * 0.5));
    this.emissiveRt = this.createRenderTarget(gl, emW, emH, false);

    // Analytical SDF RT
    const sdfW = Math.max(64, Math.round(pw * spec.sdfScale));
    const sdfH = Math.max(64, Math.round(ph * spec.sdfScale));
    this.sdfRt = this.createRenderTarget(gl, sdfW, sdfH, false);

    // Radiance Cascades ping-pong atlas + resolved fluence RT
    const atlas = spec.giAtlasSize;
    this.rcPingRt = this.createRenderTarget(gl, atlas, atlas, true);
    this.rcPongRt = this.createRenderTarget(gl, atlas, atlas, true);
    this.giResolvedRt = this.createRenderTarget(gl, atlas >> 1, atlas >> 1, false);
    this.cascadeSpecs = computeCascadeSpecs(atlas, spec.giCascades, 0.02);

    // Dual Kawase Bloom pyramid (matched downsample & upsample chains)
    const bBaseW = Math.max(32, Math.round(pw * spec.bloomScale));
    const bBaseH = Math.max(32, Math.round(ph * spec.bloomScale));
    this.bloomPreRt = this.createRenderTarget(gl, bBaseW, bBaseH, false);

    const pyramid = computeBloomPyramidSizes(bBaseW, bBaseH, spec.bloomLevels);
    for (let i = 0; i < pyramid.downSizes.length; i++) {
      const [dw, dh] = pyramid.downSizes[i];
      this.bloomDownRts.push(this.createRenderTarget(gl, dw, dh, false));
    }
    for (let i = 0; i < pyramid.upSizes.length; i++) {
      const [uw, uh] = pyramid.upSizes[i];
      this.bloomUpRts.push(this.createRenderTarget(gl, uw, uh, false));
    }
  }

  // ==========================================================================
  // ZERO-ALLOCATION PER-FRAME EMITTER & OCCLUDER COLLECTION API
  // ==========================================================================

  public beginFrame() {
    this.emissiveQuadCount = 0;
    this.occCount = 0;
  }

  public pushEmissiveDisc(
    sx: number,
    sy: number,
    radiusX: number,
    radiusY: number,
    hexColor: string,
    hdrIntensity: number,
    kind = 0
  ) {
    if (this.emissiveQuadCount >= MAX_EMISSIVE_QUADS || hdrIntensity <= 0.02) return;
    if (sx + radiusX < -40 || sx - radiusX > this.viewW + 40 || sy + radiusY < -40 || sy - radiusY > this.viewH + 40) {
      return;
    }
    const rgb = hexToLinearRgb(hexColor);
    const invW = 2 / this.viewW;
    const invH = 2 / this.viewH;
    const cx = sx * invW - 1;
    const cy = 1 - sy * invH;
    const rx = Math.max(2, radiusX) * invW;
    const ry = Math.max(2, radiusY) * invH;

    this.writeQuad(
      cx - rx, cy - ry, -1, -1,
      cx + rx, cy - ry,  1, -1,
      cx + rx, cy + ry,  1,  1,
      cx - rx, cy + ry, -1,  1,
      rgb[0], rgb[1], rgb[2],
      hdrIntensity,
      kind
    );
  }

  public pushEmissiveSegment(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    halfThickness: number,
    hexColor: string,
    hdrIntensity: number
  ) {
    if (this.emissiveQuadCount >= MAX_EMISSIVE_QUADS || hdrIntensity <= 0.02) return;
    const minX = Math.min(x1, x2) - halfThickness;
    const maxX = Math.max(x1, x2) + halfThickness;
    const minY = Math.min(y1, y2) - halfThickness;
    const maxY = Math.max(y1, y2) + halfThickness;
    if (maxX < -40 || minX > this.viewW + 40 || maxY < -40 || minY > this.viewH + 40) {
      return;
    }
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 0.5) {
      this.pushEmissiveDisc(x1, y1, halfThickness, halfThickness, hexColor, hdrIntensity, 0);
      return;
    }
    const rgb = hexToLinearRgb(hexColor);
    const ux = dx / len;
    const uy = dy / len;
    const pad = Math.max(2.5, halfThickness);
    const nx = -uy * pad;
    const ny = ux * pad;
    const ex = ux * pad * 0.65;
    const ey = uy * pad * 0.65;

    const invW = 2 / this.viewW;
    const invH = 2 / this.viewH;

    const p0x = (x1 - ex - nx) * invW - 1;
    const p0y = 1 - (y1 - ey - ny) * invH;
    const p1x = (x2 + ex - nx) * invW - 1;
    const p1y = 1 - (y2 + ey - ny) * invH;
    const p2x = (x2 + ex + nx) * invW - 1;
    const p2y = 1 - (y2 + ey + ny) * invH;
    const p3x = (x1 - ex + nx) * invW - 1;
    const p3y = 1 - (y1 - ey + ny) * invH;

    this.writeQuad(
      p0x, p0y, -1, -1,
      p1x, p1y,  1, -1,
      p2x, p2y,  1,  1,
      p3x, p3y, -1,  1,
      rgb[0], rgb[1], rgb[2],
      hdrIntensity,
      1
    );
  }

  private writeQuad(
    x0: number, y0: number, u0: number, v0: number,
    x1: number, y1: number, u1: number, v1: number,
    x2: number, y2: number, u2: number, v2: number,
    x3: number, y3: number, u3: number, v3: number,
    r: number, g: number, b: number,
    intensity: number,
    kind: number
  ) {
    const arr = this.emissiveVerts;
    let o = this.emissiveQuadCount * VERTS_PER_QUAD * FLOATS_PER_VERTEX;
    // Tri 1: 0, 1, 2
    arr[o++] = x0; arr[o++] = y0; arr[o++] = u0; arr[o++] = v0; arr[o++] = r; arr[o++] = g; arr[o++] = b; arr[o++] = intensity; arr[o++] = kind;
    arr[o++] = x1; arr[o++] = y1; arr[o++] = u1; arr[o++] = v1; arr[o++] = r; arr[o++] = g; arr[o++] = b; arr[o++] = intensity; arr[o++] = kind;
    arr[o++] = x2; arr[o++] = y2; arr[o++] = u2; arr[o++] = v2; arr[o++] = r; arr[o++] = g; arr[o++] = b; arr[o++] = intensity; arr[o++] = kind;
    // Tri 2: 0, 2, 3
    arr[o++] = x0; arr[o++] = y0; arr[o++] = u0; arr[o++] = v0; arr[o++] = r; arr[o++] = g; arr[o++] = b; arr[o++] = intensity; arr[o++] = kind;
    arr[o++] = x2; arr[o++] = y2; arr[o++] = u2; arr[o++] = v2; arr[o++] = r; arr[o++] = g; arr[o++] = b; arr[o++] = intensity; arr[o++] = kind;
    arr[o++] = x3; arr[o++] = y3; arr[o++] = u3; arr[o++] = v3; arr[o++] = r; arr[o++] = g; arr[o++] = b; arr[o++] = intensity; arr[o++] = kind;
    this.emissiveQuadCount++;
  }

  public pushOccluderCircle(sx: number, sy: number, radiusPx: number) {
    if (this.occCount >= MAX_OCCLUDERS || radiusPx < 4) return;
    const aspect = this.viewW / this.viewH;
    const cx = (sx / this.viewW - 0.5) * aspect;
    const cy = 1.0 - sy / this.viewH - 0.5;
    const r = radiusPx / this.viewH;
    const idx = this.occCount * 4;
    this.occData[idx] = cx;
    this.occData[idx + 1] = cy;
    this.occData[idx + 2] = r;
    this.occData[idx + 3] = r;
    this.occKind[this.occCount] = 0;
    this.occCount++;
  }

  public pushOccluderBox(sx: number, sy: number, halfWpx: number, halfHpx: number) {
    if (this.occCount >= MAX_OCCLUDERS || halfWpx < 2 || halfHpx < 4) return;
    const aspect = this.viewW / this.viewH;
    const cx = (sx / this.viewW - 0.5) * aspect;
    const cy = 1.0 - sy / this.viewH - 0.5;
    const idx = this.occCount * 4;
    this.occData[idx] = cx;
    this.occData[idx + 1] = cy;
    this.occData[idx + 2] = halfWpx / this.viewH;
    this.occData[idx + 3] = halfHpx / this.viewH;
    this.occKind[this.occCount] = 1;
    this.occCount++;
  }

  // ==========================================================================
  // FULL WEBGL2 HDR + RADIANCE CASCADES + DUAL KAWASE + AgX FRAME RENDER
  // ==========================================================================

  public renderFrame(
    sourceCanvas: HTMLCanvasElement,
    horizonYpx: number,
    elapsedSec: number,
    onAdaptiveResize?: () => void,
    fx?: FrameOpticalFx
  ): boolean {
    if (!this.isActive() || !this.gl || !this.sceneTex) return false;
    const gl = this.gl;

    // Adaptive quality tracking in Auto mode — defer resize until AFTER presenting this frame
    // so resizing `sourceCanvas` never wipes the current rendered frame to black!
    const now = performance.now();
    let adaptiveChanged = false;
    if (this.lastFrameTs > 0 && this.settings.quality === 'auto') {
      const frameMs = now - this.lastFrameTs;
      if (frameMs > 0 && frameMs < 250) {
        const step = stepAdaptiveQuality(this.adaptive, frameMs);
        this.adaptive = step.next;
        adaptiveChanged = step.changed;
      }
    }
    this.lastFrameTs = now;

    this.ensureTargets();
    if (
      !this.emissiveRt ||
      !this.sdfRt ||
      !this.rcPingRt ||
      !this.rcPongRt ||
      !this.giResolvedRt ||
      !this.bloomPreRt
    ) {
      return false;
    }

    const spec = this.getEffectiveTierSpec();
    const hdrEncode = this.isFloatRT ? 1.0 : 0.25;
    const hdrDecode = this.isFloatRT ? 1.0 : 4.0;
    const aspect = this.viewW / Math.max(1, this.viewH);
    const horizonV = 1.0 - horizonYpx / Math.max(1, this.viewH);
    const aberration = fx && typeof fx.aberration === 'number' ? Math.max(0, Math.min(0.012, fx.aberration)) : 0;
    const speedIntensity = fx && typeof fx.speedIntensity === 'number' ? Math.max(0, Math.min(1, fx.speedIntensity)) : 0;

    this.lastEmitterCount = this.emissiveQuadCount;
    this.lastOccluderCount = this.occCount;

    // 0) Upload Canvas2D base color scene to GPU texture (fast texSubImage2D when dimensions match)
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
    if (sourceCanvas.width === this.sceneTexW && sourceCanvas.height === this.sceneTexH) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);
      this.sceneTexW = sourceCanvas.width;
      this.sceneTexH = sourceCanvas.height;
    }

    // 1) Render HDR Linear Emissive Geometry Pass -> emissiveRt (additive HDR > 1.0!)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.emissiveRt.fbo);
    gl.viewport(0, 0, this.emissiveRt.width, this.emissiveRt.height);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (this.emissiveQuadCount > 0) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(this.progEmissive);
      gl.uniform1f(this.getULoc(this.progEmissive!, 'uHdrEncodeScale'), hdrEncode);
      gl.bindVertexArray(this.emissiveVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.emissiveVbo);
      const floatCount = this.emissiveQuadCount * VERTS_PER_QUAD * FLOATS_PER_VERTEX;
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.emissiveVerts.subarray(0, floatCount));
      gl.drawArrays(gl.TRIANGLES, 0, this.emissiveQuadCount * VERTS_PER_QUAD);
      gl.disable(gl.BLEND);
    }

    gl.bindVertexArray(this.fullscreenVao);

    // 2) Render 2D Analytical SDF Occluder Field + Horizon Mask -> sdfRt
    if (this.settings.gi) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.sdfRt.fbo);
      gl.viewport(0, 0, this.sdfRt.width, this.sdfRt.height);
      gl.useProgram(this.progSdf);
      gl.uniform1f(this.getULoc(this.progSdf!, 'uAspect'), aspect);
      gl.uniform1f(this.getULoc(this.progSdf!, 'uHorizonV'), horizonV);
      gl.uniform1i(this.getULoc(this.progSdf!, 'uOccCount'), this.occCount);
      gl.uniform4fv(this.getULoc(this.progSdf!, 'uOccData[0]'), this.occData);
      gl.uniform1fv(this.getULoc(this.progSdf!, 'uOccKind[0]'), this.occKind);
      gl.uniform1f(this.getULoc(this.progSdf!, 'uEncodeLdr'), this.isFloatRT ? 0.0 : 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // 3) True Radiance Cascades Top-Down Raymarching + Cascade Merging (N-1 -> 0)
      gl.useProgram(this.progRc);
      gl.uniform1f(this.getULoc(this.progRc!, 'uAspect'), aspect);
      gl.uniform1i(this.getULoc(this.progRc!, 'uSteps'), spec.rayStepsPerCascade);
      gl.uniform1f(this.getULoc(this.progRc!, 'uHdrDecodeScale'), hdrDecode);
      gl.uniform1f(this.getULoc(this.progRc!, 'uHdrEncodeScale'), hdrEncode);
      gl.uniform1f(this.getULoc(this.progRc!, 'uDecodeLdrSdf'), this.isFloatRT ? 0.0 : 1.0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.sdfRt.tex);
      gl.uniform1i(this.getULoc(this.progRc!, 'uSdfTex'), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.emissiveRt.tex);
      gl.uniform1i(this.getULoc(this.progRc!, 'uEmissiveTex'), 1);

      let readRt = this.rcPongRt;
      let writeRt = this.rcPingRt;
      for (let ci = this.cascadeSpecs.length - 1; ci >= 0; ci--) {
        const c = this.cascadeSpecs[ci];
        const hasUpper = ci < this.cascadeSpecs.length - 1 ? 1 : 0;
        gl.bindFramebuffer(gl.FRAMEBUFFER, writeRt.fbo);
        gl.viewport(0, 0, writeRt.width, writeRt.height);

        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, readRt.tex);
        gl.uniform1i(this.getULoc(this.progRc!, 'uUpperCascade'), 2);

        gl.uniform1i(this.getULoc(this.progRc!, 'uAngularSide'), c.angularSide);
        gl.uniform1i(this.getULoc(this.progRc!, 'uNextAngularSide'), c.angularSide * 2);
        gl.uniform1i(this.getULoc(this.progRc!, 'uProbesCount'), c.probesX);
        gl.uniform1i(this.getULoc(this.progRc!, 'uNextProbesCount'), Math.max(1, c.probesX >> 1));
        gl.uniform1f(this.getULoc(this.progRc!, 'uTStart'), c.tStart);
        gl.uniform1f(this.getULoc(this.progRc!, 'uTEnd'), c.tEnd);
        gl.uniform1i(this.getULoc(this.progRc!, 'uHasUpper'), hasUpper);

        gl.drawArrays(gl.TRIANGLES, 0, 3);

        // Swap ping-pong so writeRt becomes readRt for the next finer cascade
        const tmp = readRt;
        readRt = writeRt;
        writeRt = tmp;
      }

      // 4) Resolve Cascade 0 -> Smooth Linear GI Irradiance Texture
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.giResolvedRt.fbo);
      gl.viewport(0, 0, this.giResolvedRt.width, this.giResolvedRt.height);
      gl.useProgram(this.progRcResolve);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, readRt.tex);
      gl.uniform1i(this.getULoc(this.progRcResolve!, 'uCascade0'), 0);
      gl.uniform1f(this.getULoc(this.progRcResolve!, 'uHdrDecodeScale'), hdrDecode);
      gl.uniform1f(this.getULoc(this.progRcResolve!, 'uHdrEncodeScale'), hdrEncode);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // 5) Real HDR Dual Kawase Blur Bloom (Soft-Knee Prefilter + 4..6 Downsample + Matched Upsample)
    let bloomFinalTex = this.bloomPreRt.tex;
    if (this.settings.bloom) {
      // Prefilter
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomPreRt.fbo);
      gl.viewport(0, 0, this.bloomPreRt.width, this.bloomPreRt.height);
      gl.useProgram(this.progBloomPre);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.emissiveRt.tex);
      gl.uniform1i(this.getULoc(this.progBloomPre!, 'uEmissiveTex'), 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
      gl.uniform1i(this.getULoc(this.progBloomPre!, 'uSceneTex'), 1);
      gl.uniform1f(this.getULoc(this.progBloomPre!, 'uThreshold'), 0.62);
      gl.uniform1f(this.getULoc(this.progBloomPre!, 'uKnee'), 0.48);
      gl.uniform1f(this.getULoc(this.progBloomPre!, 'uHdrDecodeScale'), hdrDecode);
      gl.uniform1f(this.getULoc(this.progBloomPre!, 'uHdrEncodeScale'), hdrEncode);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Dual Kawase Downsample Pyramid
      gl.useProgram(this.progKawaseDown);
      let srcRt = this.bloomPreRt;
      for (let i = 0; i < this.bloomDownRts.length; i++) {
        const dstRt = this.bloomDownRts[i];
        gl.bindFramebuffer(gl.FRAMEBUFFER, dstRt.fbo);
        gl.viewport(0, 0, dstRt.width, dstRt.height);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, srcRt.tex);
        gl.uniform1i(this.getULoc(this.progKawaseDown!, 'uTex'), 0);
        gl.uniform2f(
          this.getULoc(this.progKawaseDown!, 'uHalfPixel'),
          0.5 / srcRt.width,
          0.5 / srcRt.height
        );
        gl.uniform1f(this.getULoc(this.progKawaseDown!, 'uOffset'), 1.15);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        srcRt = dstRt;
      }

      // Dual Kawase Upsample Pyramid (every step matches skipRt dimensions and samples upSrc texel size)
      gl.useProgram(this.progKawaseUp);
      let upSrc = this.bloomDownRts[this.bloomDownRts.length - 1];
      for (let i = 0; i < this.bloomUpRts.length; i++) {
        const dstRt = this.bloomUpRts[i];
        const skipIdx = this.bloomDownRts.length - 2 - i;
        const skipRt = skipIdx >= 0 ? this.bloomDownRts[skipIdx] : this.bloomPreRt;

        gl.bindFramebuffer(gl.FRAMEBUFFER, dstRt.fbo);
        gl.viewport(0, 0, dstRt.width, dstRt.height);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, upSrc.tex);
        gl.uniform1i(this.getULoc(this.progKawaseUp!, 'uTex'), 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, skipRt.tex);
        gl.uniform1i(this.getULoc(this.progKawaseUp!, 'uSkipTex'), 1);
        gl.uniform2f(
          this.getULoc(this.progKawaseUp!, 'uHalfPixel'),
          0.5 / upSrc.width,
          0.5 / upSrc.height
        );
        gl.uniform1f(this.getULoc(this.progKawaseUp!, 'uOffset'), 1.25);
        gl.uniform1f(this.getULoc(this.progKawaseUp!, 'uBlendWeight'), 0.68);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        upSrc = dstRt;
      }
      bloomFinalTex = upSrc.tex;
    }

    // 6) Final HDR Composition + AgX Filmic Tone Mapping + sRGB + IGN Dithering -> Screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
    gl.useProgram(this.progFinal);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(this.getULoc(this.progFinal!, 'uSceneTex'), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.emissiveRt.tex);
    gl.uniform1i(this.getULoc(this.progFinal!, 'uEmissiveTex'), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, bloomFinalTex);
    gl.uniform1i(this.getULoc(this.progFinal!, 'uBloomTex'), 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.giResolvedRt.tex);
    gl.uniform1i(this.getULoc(this.progFinal!, 'uGiTex'), 3);

    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.sdfRt.tex);
    gl.uniform1i(this.getULoc(this.progFinal!, 'uSdfTex'), 4);

    gl.uniform1f(this.getULoc(this.progFinal!, 'uBloomEnabled'), this.settings.bloom ? 1.0 : 0.0);
    gl.uniform1f(this.getULoc(this.progFinal!, 'uBloomIntensity'), spec.bloomIntensity);
    gl.uniform1f(this.getULoc(this.progFinal!, 'uGiEnabled'), this.settings.gi ? 1.0 : 0.0);
    gl.uniform1f(this.getULoc(this.progFinal!, 'uGiStrength'), spec.giStrength);
    gl.uniform1f(this.getULoc(this.progFinal!, 'uExposure'), 1.28);
    gl.uniform1f(this.getULoc(this.progFinal!, 'uHdrDecodeScale'), hdrDecode);
    gl.uniform1f(this.getULoc(this.progFinal!, 'uTime'), elapsedSec);
    gl.uniform1f(this.getULoc(this.progFinal!, 'uAberration'), aberration);
    gl.uniform1f(this.getULoc(this.progFinal!, 'uSpeedIntensity'), speedIntensity);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    if (adaptiveChanged) {
      this.allocatedKey = '';
      if (onAdaptiveResize) onAdaptiveResize();
    }
    return true;
  }

  public getTelemetry(): GraphicsTelemetry {
    const spec = this.getEffectiveTierSpec();
    return {
      backend: this.backend,
      floatRenderTarget: this.isFloatRT,
      floatFormat: this.floatFormat,
      effectiveQuality: spec.id,
      requestedQuality: this.settings.quality,
      dynamicResScale: this.settings.quality === 'auto' ? this.adaptive.resScale : 1.0,
      dpr: Number(this.dpr.toFixed(2)),
      bloomEnabled: this.settings.bloom,
      bloomLevels: this.settings.bloom ? spec.bloomLevels : 0,
      bloomBaseSize: this.bloomPreRt ? [this.bloomPreRt.width, this.bloomPreRt.height] : [0, 0],
      giEnabled: this.settings.gi,
      giCascades: this.settings.gi ? this.cascadeSpecs.length : 0,
      giAtlasSize: this.settings.gi ? spec.giAtlasSize : 0,
      toneMapper: 'AgX',
      emitterCount: this.lastEmitterCount,
      occluderCount: this.lastOccluderCount,
      emaFrameMs: Number(this.adaptive.emaFrameMs.toFixed(1)),
      contextLost: this.contextLost,
    };
  }
}

// Expose global factory for index.html runtime cleanly (bundled by Vite)
declare global {
  interface Window {
    NeonRunGLFactory?: {
      createPipeline: (glCanvas: HTMLCanvasElement, initial?: Partial<GraphicsSettings>) => NeonRunWebGL2Pipeline;
      normalizeSettings: typeof normalizeGraphicsSettings;
    };
  }
}

if (typeof window !== 'undefined') {
  window.NeonRunGLFactory = {
    createPipeline: (glCanvas, initial) => new NeonRunWebGL2Pipeline(glCanvas, initial),
    normalizeSettings: normalizeGraphicsSettings,
  };
  window.dispatchEvent(new CustomEvent('neonrun-gl-ready'));
}

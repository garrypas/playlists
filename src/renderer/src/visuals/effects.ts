// The visual effects, as WebGL fragment shaders. Each defines `vec3 effect(vec2 p)`: the colour at `p`, where the
// shorter side of the picture runs from -1 to 1. They share these inputs:
//   phase, kick, swing   how the picture moves with the music, see `Motion`
//   camera(p) `p` pushed, swayed and rippled by the beat; use it for what's drawn, but not for `before`
//   bass, mid, treble, energy, beat   see `MusicLevels`
//   before(p) the last frame at `p`, for trails; `keep(x)` is how much of it to keep, given the share kept per 60th
//   wave(x)   the sound wave itself, -1 to 1, for x from 0 to 1
// `kick` is for movement only: light things with `beat`, which is held back while a DJ mix cuts between effects.
// Full-screen brightness changes must stay gentle (`glow`): big flashes can be dangerous, see `MIN_BEAT_GAP`.

export interface Effect {
  id: string
  name: string
  shader: string
}

export const VERTEX_SHADER = `
attribute vec2 corner;
void main() { gl_Position = vec4(corner, 0.0, 1.0); }
`

export const SHADER_START = `
precision highp float;
uniform vec2 size;
uniform float phase, kick, swing, ripple, rippleStrength, seconds, bass, mid, treble, energy, beat;
uniform sampler2D lastFrame, soundWave;
const float TAU = 6.2831853;

mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec3 hue(float t, vec3 shift) { return 0.5 + 0.5 * cos(TAU * (t + shift)); }
float wave(float x) { return texture2D(soundWave, vec2(x, 0.5)).r * 2.0 - 1.0; }
vec3 before(vec2 p) { return texture2D(lastFrame, (p * min(size.x, size.y) / size + 1.0) * 0.5).rgb; }
float keep(float share) { return pow(share, seconds * 60.0); }
float glow() { return 0.5 + 0.4 * energy + 0.22 * beat; }
vec2 camera(vec2 p) {
  p = turn(swing * 0.2) * p * (1.0 - 0.17 * kick) + 0.07 * energy * vec2(sin(phase * 0.8), cos(phase * 0.63));
  float r = length(p) + 0.001, d = r - ripple;
  return p - p / r * 0.13 * rippleStrength * exp(-d * d * 30.0);
}
vec2 mirrors(vec2 p, float count) {
  float wedge = TAU / count;
  float a = mod(atan(p.y, p.x), wedge);
  a = abs(a - wedge * 0.5);
  return length(p) * vec2(cos(a), sin(a));
}
`

export const SHADER_END = `
void main() {
  vec2 p = (gl_FragCoord.xy * 2.0 - size) / min(size.x, size.y);
  gl_FragColor = vec4(clamp(effect(p), 0.0, 1.0), 1.0);
}
`

export const EFFECTS: Effect[] = [
  {
    // Chips of coloured glass tumbling between mirrors.
    id: 'kaleidoscope',
    name: 'Kaleidoscope',
    shader: `
vec3 effect(vec2 p) {
  p = camera(p);
  float r = length(p);
  vec2 q = mirrors(turn(phase * 0.12) * p, 12.0);
  q = abs(turn(0.6 + 0.3 * sin(phase * 0.17)) * q - vec2(0.35 + 0.1 * bass, 0.12));
  q = q * (2.6 - 0.5 * kick + 0.3 * swing) + vec2(phase * 0.2, sin(phase * 0.21));
  vec2 cell = floor(q), local = fract(q), nearestCell = cell;
  float nearest = 9.0, second = 9.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 side = vec2(float(x), float(y));
    float seed = hash(cell + side);
    vec2 chip = side + 0.5 + 0.42 * sin(phase * 0.5 + TAU * vec2(seed, fract(seed * 17.0))) - local;
    float d = dot(chip, chip);
    if (d < nearest) { second = nearest; nearest = d; nearestCell = cell + side; }
    else if (d < second) second = d;
  }
  float seed = hash(nearestCell + 3.7);
  float edge = sqrt(second) - sqrt(nearest);
  vec3 glass = hue(seed * 0.8 + phase * 0.02, vec3(0.0, 0.36, 0.62));
  glass = mix(glass * glass, vec3(1.0, 0.93, 0.8), 0.45 * smoothstep(0.75, 0.0, sqrt(nearest)) * seed);
  glass *= 0.35 + 0.75 * smoothstep(0.0, 0.22, edge);
  glass *= 1.0 + 0.9 * beat * step(0.68, fract(seed * 7.0)) + 0.4 * treble * step(0.8, seed);
  return glass * glow() * (1.25 - 0.35 * r);
}`,
  },
  {
    // The sound wave bent into a mirrored flower, its trails blooming outwards.
    id: 'bloom',
    name: 'Bloom',
    shader: `
vec3 effect(vec2 p) {
  vec2 q = camera(p);
  float r = length(q);
  float a = abs(fract(atan(q.y, q.x) / TAU * 6.0 + phase * 0.05) * 2.0 - 1.0);
  float petal = 0.26 + 0.1 * bass + 0.2 * kick + 0.2 * a * sin(phase * 0.6) + 0.42 * wave(a * 0.5 + 0.02);
  float outer = 0.0035 * energy * energy / (abs(r - 0.75 - 0.25 * kick + 0.3 * a * cos(phase * 0.45) - 0.3 * wave(0.9 - a * 0.4)) + 0.005);
  float line = 0.0055 / (abs(r - petal) + 0.0045);
  float inner = 0.003 / (abs(r - petal * 0.45) + 0.005);
  vec3 ink = hue(phase * 0.045 + a * 0.22 + r * 0.3, vec3(0.02, 0.3, 0.55));
  vec3 trail = before(turn(seconds * (0.5 * sin(phase * 0.2) + 1.6 * swing)) * p * (1.0 - seconds * (0.3 + 1.3 * energy + 2.2 * kick)));
  trail = max(trail * keep(0.975) - 0.004, 0.0);
  return max(trail, (ink * line + ink.gbr * inner + ink.brg * outer) * (0.45 + 0.55 * energy + 0.2 * beat));
}`,
  },
  {
    // Flying down a twisting, tiled pipe.
    id: 'tunnel',
    name: 'Tunnel',
    shader: `
vec3 effect(vec2 p) {
  p = camera(p) + (0.16 + 0.16 * energy) * vec2(sin(phase * 0.37), cos(phase * 0.29));
  float r = length(p) + 0.001;
  float depth = 0.55 / r;
  float a = atan(p.y, p.x) / TAU + (0.06 + 0.05 * energy) * sin(depth * 0.7 + phase * 0.3) + 0.04 * swing * depth;
  vec2 q = vec2(a * 14.0 + phase * 0.12, depth * 2.4 + phase * 0.8);
  q.x += 0.5 * mod(floor(q.y), 2.0);
  vec2 tile = vec2(mod(floor(q.x), 14.0), floor(q.y));
  vec2 f = abs(fract(q) - 0.5);
  float face = smoothstep(0.5, 0.38, max(f.x, f.y));
  float seed = hash(tile + 0.5);
  vec3 c = hue(tile.y * 0.035 + seed * 0.16 + phase * 0.02, vec3(0.55, 0.78, 0.0));
  float lit = 0.2 + 0.3 * seed * mid + 0.4 * beat * step(0.7, seed) + 0.2 * treble * step(0.85, seed);
  float ring = smoothstep(0.35, 0.0, abs(fract(depth * 0.28 + phase * 0.35) - 0.5)) * bass;
  c = c * face * (lit + 0.25 * ring) + c * 0.04;
  return c * smoothstep(0.02, 0.5, r) * (0.55 + glow()) * (1.0 - 0.3 * smoothstep(0.6, 1.8, r));
}`,
  },
  {
    // Sparks streaming past, stretched into streaks when the music lifts.
    id: 'starburst',
    name: 'Starburst',
    shader: `
vec3 effect(vec2 p) {
  vec3 c = vec3(0.0);
  vec2 q = turn(phase * 0.08) * camera(p);
  for (int i = 0; i < 5; i++) {
    float layer = float(i);
    float near = fract(layer / 5.0 + phase * 0.16);
    vec2 s = q * mix(9.0, 0.5, near) + layer * 17.3;
    vec2 cell = floor(s);
    float seed = hash(cell);
    vec2 d = fract(s) - 0.5 - 0.32 * (vec2(seed, fract(seed * 31.0)) * 2.0 - 1.0);
    float size = 0.018 + 0.02 * bass + 0.025 * beat;
    float spark = size * size / (dot(d, d) + 0.0004) * smoothstep(0.5, 0.15, length(d));
    vec3 tint = hue(seed * 0.5 + phase * 0.03, vec3(0.0, 0.14, 0.42));
    c += step(0.35, seed) * spark * tint * smoothstep(0.0, 0.25, near) * smoothstep(1.0, 0.8, near);
  }
  float r = length(p);
  c += hue(phase * 0.03 + 0.5, vec3(0.0, 0.14, 0.42)) * (0.012 + 0.05 * bass * energy) / (r + 0.12);
  vec3 trail = before(turn(seconds * (0.15 + 1.2 * swing)) * p * (1.0 - seconds * (0.4 + 2.4 * energy + 3.0 * kick)));
  trail = max(trail * keep(0.93 + 0.035 * energy) - 0.004, 0.0);
  return max(trail, c * (0.45 + 0.65 * energy + 0.2 * beat));
}`,
  },
  {
    // Oil on water: slow folds of colour that the bass pushes around.
    id: 'oil',
    name: 'Oil slick',
    shader: `
vec3 effect(vec2 p) {
  p = camera(p);
  vec2 q = p * 1.15;
  for (int i = 1; i < 6; i++) {
    float n = float(i);
    q += (0.5 + 0.1 * bass + 0.14 * kick) / n * sin(n * q.yx * 1.35 + phase * vec2(0.31, 0.23) + n * vec2(1.7, 4.1) + 0.35 * swing);
  }
  float film = q.x * 0.32 + q.y * 0.22 + 0.05 * beat;
  vec3 c = hue(film + phase * 0.025, vec3(0.0, 0.2, 0.45));
  float fold = 0.5 + 0.5 * sin(q.x * 2.2 + q.y * 3.1);
  c = mix(c * c * 0.75, c, fold);
  float shine = pow(0.5 + 0.5 * sin(film * 19.0 + 2.0 * q.y), 14.0);
  c += shine * (0.12 + 0.35 * treble) * (1.0 - 0.6 * kick);
  return c * glow() * (1.1 - 0.25 * length(p));
}`,
  },
  {
    // A neon road at night, towards a setting sun behind hills shaped by the sound.
    id: 'night-drive',
    name: 'Night drive',
    shader: `
vec3 effect(vec2 p) {
  p = turn(swing * 0.06) * p * (1.0 - 0.06 * kick);
  float y = p.y + 0.12;
  float dusk = 0.09 * sin(phase * 0.03);
  vec3 pink = hue(dusk, vec3(0.0, 0.48, 0.17)), blue = hue(dusk, vec3(0.42, 0.33, 0.0));
  if (y < 0.0) {
    float z = 0.42 / (0.03 - y);
    float x = p.x * z + 0.05 * (swing + sin(phase * 0.2)) * z * z * 0.35;
    vec2 cell = abs(fract(vec2(x * 1.6, z * 1.1 + phase * 0.75)) - 0.5);
    vec2 blur = vec2(0.02 + 0.012 * z, 0.025 + 0.03 * z);
    vec2 line = smoothstep(0.5 - blur * 1.6, vec2(0.5), cell);
    vec3 c = mix(blue * 0.1, pink, max(line.x, line.y) * (0.5 + 0.4 * energy));
    return c * exp(-z * 0.16) + pink * 0.3 * exp(y * 14.0);
  }
  vec3 c = mix(pink * 0.42, blue * 0.1, smoothstep(0.0, 0.9, y));
  vec2 stars = floor(p * 60.0);
  c += step(0.985, hash(stars)) * smoothstep(0.35, 0.9, y) * (0.3 + 0.4 * treble) * smoothstep(0.5, 0.1, length(fract(p * 60.0) - 0.5));
  float d = length(vec2(p.x, y - 0.42)), radius = 0.36 + 0.07 * kick;
  float stripes = smoothstep(0.0, 0.03, abs(fract(y * 9.0 - phase * 0.15) - 0.5) - 0.25 + 0.45 * y);
  c = mix(c, mix(pink, vec3(1.0, 0.82, 0.35), smoothstep(0.1, 0.75, y)), smoothstep(radius, radius - 0.012, d) * stripes);
  c += pink * 0.22 * exp(-max(d - radius, 0.0) * 5.0) * (0.5 + 0.5 * energy);
  float far = abs(p.x);
  float hill = 0.05 + (0.1 + 0.1 * bass) * smoothstep(0.1, 1.3, far) * (1.0 + 0.6 * sin(far * 7.0)) + 0.12 * abs(wave(fract(far * 0.42))) * smoothstep(0.0, 0.5, far);
  c = mix(c, blue * 0.07, smoothstep(hill + 0.004, hill - 0.004, y));
  return c + blue * 0.005 / (abs(y - hill) + 0.006);
}`,
  },
  {
    // Blobs of glowing wax that swell with the beat, meet and part.
    id: 'lava-lamp',
    name: 'Lava lamp',
    shader: `
vec3 effect(vec2 p) {
  p = camera(p);
  float field = 0.0, warm = 0.0;
  for (int i = 0; i < 9; i++) {
    float n = float(i);
    vec2 at = vec2(n * 0.36 - 1.44 + 0.3 * sin(n * 2.4 + phase * (0.17 + 0.013 * n)), 0.8 * sin(n * 2.6 + phase * (0.23 + 0.021 * n)));
    vec2 d = p - at;
    d.y *= 0.85 + 0.15 * sin(phase * 0.5 + n);
    float size = 0.2 + 0.07 * sin(n * 5.1) + 0.05 * bass + 0.05 * beat;
    float pull = size * size / (dot(d, d) + 0.004);
    field += pull;
    warm += pull * fract(n * 0.382);
  }
  warm /= field;
  float wax = smoothstep(0.92, 1.12, field);
  vec3 lit = hue(warm * 0.55 + phase * 0.02, vec3(0.0, 0.22, 0.5));
  vec3 inside = mix(lit * lit * 0.7, lit, smoothstep(1.0, 2.6, field)) + 0.22 * smoothstep(2.5, 9.0, field);
  vec3 outside = hue(phase * 0.02 + 0.55 + p.y * 0.12, vec3(0.0, 0.22, 0.5)) * (0.07 + 0.16 * smoothstep(0.3, 1.0, field));
  float rim = smoothstep(0.9, 1.1, field) * smoothstep(1.7, 1.1, field);
  return mix(outside, inside * (0.65 + 0.3 * energy), wax) + lit * rim * 0.3;
}`,
  },
  {
    // Shells bursting over each other, their sparks falling and fading.
    id: 'fireworks',
    name: 'Fireworks',
    shader: `
vec3 effect(vec2 p) {
  // Not through the camera: its sway would curl the sparks' trails.
  vec2 q = p * (1.0 - 0.05 * energy);
  vec3 c = vec3(0.0);
  for (int i = 0; i < 5; i++) {
    float n = float(i);
    float clock = phase * 0.14 + n * 0.2;
    float age = fract(clock), shell = mod(floor(clock), 64.0) + n * 71.0;
    vec2 luck = vec2(hash(vec2(shell, 1.3)), hash(vec2(shell, 7.9)));
    vec2 d = q - vec2((luck.x - 0.5) * 2.4, luck.y * 0.9 - 0.3) + vec2(0.0, 0.5 * age * age);
    float spokes = 14.0 + floor(luck.x * 5.0) * 4.0;
    for (int ring = 0; ring < 2; ring++) {
      float layer = float(ring);
      float a = (atan(d.y, d.x) / TAU + luck.y + layer * 0.5 / spokes) * spokes;
      float seed = hash(vec2(mod(floor(a), spokes), shell + layer));
      float reach = (0.5 + 0.35 * luck.y) * (1.0 - 0.42 * layer) * (0.75 + 0.35 * seed) * (1.0 - exp(-4.5 * age));
      float across = (fract(a) - 0.5) / spokes * TAU * max(reach, 0.02);
      float off = length(vec2(across, length(d) - reach));
      float spark = 0.00022 / (off * off + 0.00012) * smoothstep(0.09, 0.02, off);
      vec3 tint = hue(luck.x + 0.16 * layer + 0.08 * seed, vec3(0.0, 0.33, 0.67)) + 0.25;
      c += tint * spark * smoothstep(0.0, 0.05, age) * smoothstep(1.0, 0.35, age) * (0.7 + 0.5 * treble * seed);
    }
  }
  vec3 trail = before(p * (1.0 - seconds * 0.12 * energy) + vec2(0.0, 0.1 * seconds));
  trail = max(trail * keep(0.955) - 0.003, 0.0);
  return max(trail, c * (0.5 + 0.5 * energy));
}`,
  },
  {
    // Endless folded lace, turning itself inside out.
    id: 'fractal',
    name: 'Fractal',
    shader: `
vec3 effect(vec2 p) {
  p = camera(p);
  vec2 q = turn(phase * 0.05) * p * (0.95 + 0.25 * sin(phase * 0.09));
  vec2 fold = vec2(0.78 + 0.1 * sin(phase * 0.07), 0.52 + 0.1 * cos(phase * 0.053) + 0.03 * kick);
  float nearest = 9.0, line = 9.0, glowing = 0.0;
  for (int i = 0; i < 5; i++) {
    q = abs(q) / clamp(dot(q, q), 0.12, 1.6) - fold;
    q = turn(0.35 + 0.1 * swing) * q;
    nearest = min(nearest, length(q));
    line = min(line, abs(q.x));
    glowing += exp(-7.0 * abs(dot(q, q) - 0.35));
  }
  vec3 c = hue(nearest * 0.8 + phase * 0.02, vec3(0.0, 0.2, 0.45));
  c = c * c * (0.15 + 0.5 * glowing);
  c += hue(phase * 0.02 + 0.5 + nearest * 0.3, vec3(0.0, 0.2, 0.45)) * 0.012 / (line + 0.014);
  return c * (0.55 + 0.4 * energy + 0.12 * beat) * (1.1 - 0.3 * length(p));
}`,
  },
  {
    // A plasma globe: arcs of lightning that jump about with the sound.
    id: 'electric',
    name: 'Electric',
    shader: `
float rough(float x) {
  float i = floor(x), f = fract(x);
  return mix(hash(vec2(i, 3.1)), hash(vec2(i + 1.0, 3.1)), f * f * (3.0 - 2.0 * f)) * 2.0 - 1.0;
}
vec3 effect(vec2 p) {
  vec2 q = camera(p);
  float r = length(q), globe = 0.93;
  vec3 tint = hue(phase * 0.02, vec3(0.62, 0.4, 0.05));
  vec3 c = tint * 0.1 * smoothstep(globe, 0.0, r);
  for (int i = 0; i < 7; i++) {
    float n = float(i);
    vec2 d = turn(n * TAU / 7.0 + 0.28 * sin(phase * 0.21 + n * 1.9) + phase * 0.06) * q;
    if (d.x < 0.0) continue;
    float jag = 0.14 * rough(d.x * 5.0 - phase * 0.9 + n * 19.0) + 0.06 * rough(d.x * 14.0 + phase * 1.3 + n * 7.0) + 0.022 * rough(d.x * 37.0 + n * 3.0);
    float off = abs(d.y - (jag * (0.7 + 0.7 * energy) + 0.07 * wave(fract(d.x * 0.5 + n * 0.13))) * smoothstep(0.05, 0.4, d.x));
    float arc = (0.0035 + 0.004 * energy) / (off + 0.003) * smoothstep(globe, globe - 0.03, d.x);
    c += mix(tint, vec3(1.0), smoothstep(0.5, 2.0, arc) * 0.7) * arc * (0.35 + 0.35 * energy) * smoothstep(0.02, 0.12, d.x);
  }
  c *= smoothstep(globe + 0.01, globe - 0.01, r);
  c += tint * (0.004 / (abs(r - globe) + 0.008) + 0.03 / (r + 0.06) * (0.4 + 0.4 * bass));
  c += tint * 0.05 * smoothstep(1.9, globe, r);
  vec3 trail = max(before(p) * keep(0.93) - 0.004, 0.0);
  return max(trail, c);
}`,
  },
  {
    // Coloured pens drawing looping curves, as fast as the music goes.
    id: 'spirograph',
    name: 'Spirograph',
    shader: `
vec2 pen(float t, float n) {
  float wheel = 0.4 + 0.1 * sin(phase * 0.04 + n);
  return (0.62 - 0.12 * n + 0.06 * kick) * vec2(cos(t), sin(t)) + wheel * vec2(cos(t * -2.6 + n * 2.0), sin(t * -2.6 + n * 2.0));
}
vec3 effect(vec2 p) {
  vec2 q = mirrors(turn(phase * 0.03) * p, 5.0);
  vec3 c = vec3(0.0);
  for (int n = 0; n < 2; n++) {
    float pens = float(n), off = 9.0;
    float t = phase * (0.8 + 0.25 * pens);
    vec2 from = mirrors(pen(t, pens), 5.0);
    for (int i = 1; i <= 14; i++) {
      vec2 to = mirrors(pen(t - float(i) * 0.025, pens), 5.0);
      vec2 along = to - from, d = q - from;
      off = min(off, length(d - along * clamp(dot(d, along) / (dot(along, along) + 0.00001), 0.0, 1.0)));
      from = to;
    }
    off = abs(off + 0.02 * wave(0.5) * energy);
    c += hue(phase * 0.05 + pens * 0.4 + length(p) * 0.2, vec3(0.0, 0.33, 0.67)) * 0.008 / (off + 0.005);
  }
  vec3 trail = before(turn(seconds * (0.12 + 0.7 * swing)) * p * (1.0 - seconds * (0.06 + 0.2 * energy + 0.7 * kick)));
  trail = max(trail * keep(0.988) - 0.002, 0.0);
  return max(trail, c * (0.5 + 0.45 * energy));
}`,
  },
]

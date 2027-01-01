// What is drawn behind the terminals, for the two looks that need light: Graphite's room and
// Clear's glass. It draws when something changed and never on a clock. Nothing here can take
// the cube with it: the panels, the lines and the terminals are the page's own, and a browser
// that refuses this gets them on a plain ground.
import { turner } from './solid.js';

// The room does not turn with the cube. It is seen from a little above, by the same angle the
// cube rests at, so a cube at rest stands level on the floor.
const TILT = -22;
const LAMP = { at: [-1.9, -3.8, 2], size: 1.3, power: 30 };
const SKY = 0.22;
const FLOOR = 0.026;
const BLOCK = 0.052;

const MAX_FACES = 10;
const MAX_CORNERS = 8;

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2DArray;
const int FACES = ${MAX_FACES};
const int CORNERS = ${MAX_CORNERS};
uniform int count;
uniform vec4 plane[FACES];   // which way a face looks, and how far out it is
uniform float eye;
out vec4 colour;
vec3 encode(vec3 c) { return mix(12.92 * c, 1.055 * pow(max(c, 1e-5), vec3(1. / 2.4)) - .055, step(.0031308, c)); }
float hash(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }
`;

const ROOM_VERTEX = `#version 300 es
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0., 1.); }`;

const ROOM = `${HEAD}
uniform vec2 centre;         // the middle of the cube, in pixels from the bottom left
uniform float unit;          // pixels to one cube width
uniform vec3 up;
uniform float ground;        // how far the floor is below the middle of the cube
uniform vec3 lamp, lampX, lampY;
uniform float power, sky, albedo;
uniform float girth;         // nothing of the cube or the lamp is further from its line than this
uniform vec3 corner[FACES * CORNERS];
uniform int corners[FACES];
uniform float calling[FACES];

// How much of what a floor point can see is this face: exact for a flat shape, no samples.
float share(int face, vec3 p) {
  float sum = 0.;
  int n = corners[face];
  for (int i = 0; i < n; i++) {
    vec3 a = normalize(corner[face * CORNERS + i] - p), b = normalize(corner[face * CORNERS + (i + 1) % n] - p);
    vec3 c = cross(a, b);
    float l = length(c);
    if (l > 1e-5) sum += acos(clamp(dot(a, b), -1., 1.)) * dot(c / l, up);
  }
  return abs(sum) / 6.2831853;
}

// Whether the cube stands between a floor point and a point on the lamp.
float clear(vec3 p, vec3 to) {
  float enter = 0., leave = 1.;
  for (int i = 0; i < count; i++) {
    float along = dot(plane[i].xyz, to), gap = plane[i].w - dot(plane[i].xyz, p);
    if (abs(along) < 1e-6) { if (gap < 0.) return 1.; continue; }
    if (along < 0.) enter = max(enter, gap / along); else leave = min(leave, gap / along);
    if (enter >= leave) return 1.;
  }
  return 0.;
}

void main() {
  vec3 from = vec3(0., 0., eye), to = vec3((gl_FragCoord.x - centre.x) / unit, (centre.y - gl_FragCoord.y) / unit, -eye);
  float fall = -dot(to, up);
  float t = (ground + dot(from, up)) / fall;
  vec3 light = vec3(0.);
  if (fall > 0.) {
    vec3 p = from + to * t;
    vec3 straight = lamp - p;
    float reach = dot(straight, straight), lit = 0.;
    // Most of the floor is nowhere near the shadow, and need not ask thirty-six times. No two
    // points on the lamp line up, so an edge fades in thirty-six steps, finer than a screen shows.
    if (length(p + straight * clamp(-dot(p, straight) / reach, 0., 1.)) > girth) lit = 36.;
    else for (int i = 0; i < 36; i++) {
      vec2 q = fract(vec2(.7548777, .5698403) * float(i) + .5) - .5;
      lit += clear(p, straight + lampX * q.x + lampY * q.y);
    }
    float key = power * max(0., dot(straight, up)) / pow(reach, 1.5) * lit / 36.;
    float hidden = 0., glow = 0.;
    for (int i = 0; i < count; i++) {
      if (dot(plane[i].xyz, p) <= plane[i].w) continue;
      float s = share(i, p);
      hidden += s;
      glow += s * calling[i];
    }
    light = vec3(albedo * (key + sky * (1. - hidden))) * exp(-.0045 * t * t * eye * eye);
    light += vec3(1., .47, .10) * glow * .34;
  }
  colour = vec4(encode(light + .004) + (hash(gl_FragCoord.xy + 11.) - .5) / 255., 1.);
}`;

const GLASS_VERTEX = `#version 300 es
in vec3 position;
in float side;
uniform vec2 centre, size;
uniform float unit, eye;
flat out int face;
centroid out vec3 at;
void main() {
  face = int(side);
  at = position;
  float w = eye - position.z;
  vec2 pixel = vec2(position.x, -position.y) * eye * unit;
  gl_Position = vec4((pixel + centre * w) * 2. / size - w, 0., w);
}`;

const GLASS = `${HEAD}
uniform sampler2DArray screens;
uniform vec3 across[FACES], down[FACES];  // the way a face's words run, one face long
uniform vec4 place[FACES];                // where the terminal is on its face
uniform vec2 filled[FACES];               // how much of its layer it uses
uniform float blur, reading;
flat in int face;
centroid in vec3 at;

float lamp(vec3 d, vec3 n, vec3 u, vec2 size, float soft) {
  float t = dot(d, n);
  if (t <= .02) return 0.;
  vec3 p = d / t;
  vec2 q = abs(vec2(dot(p, u), dot(p, cross(n, u)))) - size;
  return smoothstep(soft, -soft, q.x) * smoothstep(soft, -soft, q.y);
}
// Three strips of light in a dark studio. That is all glass has to be seen by.
vec3 studio(vec3 d, float soft) {
  d.y = -d.y;
  vec3 c = vec3(.0035, .0045, .006) * (1. + d.y);
  c += vec3(.80, .90, 1.) * 1.3 * lamp(d, normalize(vec3(-.55, .75, -.38)), normalize(vec3(.8, .3, -.5)), vec2(.75, .16), .05 + soft);
  c += vec3(.72, .86, 1.) * 2.6 * lamp(d, normalize(vec3(.95, .12, .05)), vec3(0, 1, 0), vec2(1.5, .035), .012 + soft);
  c += vec3(1., .93, .86) * .55 * lamp(d, normalize(vec3(-.93, -.1, .25)), vec3(0, 1, 0), vec2(1.1, .09), .05 + soft);
  return c;
}
vec3 words(int f, vec3 p, float soft) {
  vec2 uv = vec2(dot(p, across[f]), dot(p, down[f])) / vec2(dot(across[f], across[f]), dot(down[f], down[f])) + .5;
  uv = clamp((uv - place[f].xy) / place[f].zw, .002, .998) * filled[f];
  return textureLod(screens, vec3(uv, float(f)), max(0., soft + blur)).rgb;
}
float fresnel(float c, float f0) { return f0 + (1. - f0) * pow(clamp(1. - c, 0., 1.), 5.); }

// Follows light through the block: across to the far side, where that face's words are, out
// of focus, and on round as often as it bounces.
vec3 inside(vec3 p, vec3 r, float ior) {
  vec3 sum = vec3(0.), through = vec3(1.);
  for (int bounce = 0; bounce < 4; bounce++) {
    float t = 1e9, next = 1e9;
    int f = 0;
    for (int i = 0; i < count; i++) {
      float along = dot(plane[i].xyz, r);
      if (along < 1e-5) continue;
      float k = (plane[i].w - dot(plane[i].xyz, p)) / along;
      if (k < t) { t = k; f = i; }
    }
    t = max(t, 0.);
    p += r * t;
    for (int i = 0; i < count; i++) if (i != f) next = min(next, plane[i].w - dot(plane[i].xyz, p));
    through *= exp(-t * vec3(.70, .50, .40) * 1.7);
    sum += through * words(f, p, 4.7 + float(bounce) * .9) * (bounce == 0 ? 1.5 : 1.);
    sum += through * smoothstep(.0035, 0., next) * vec3(.10, .128, .16);
    vec3 n = plane[f].xyz, o = refract(r, -n, ior);
    float F = 1.;
    if (dot(o, o) > 0.) { F = fresnel(dot(o, n), .05); sum += through * (1. - F) * studio(o, .30) * .10; }
    through *= F;
    r = reflect(r, -n);
    p -= n * 1e-4;
    if (max(through.r, max(through.g, through.b)) < .02) break;
  }
  return sum;
}

void main() {
  vec3 n = plane[face].xyz, v = normalize(at - vec3(0., 0., eye)), lean = n;
  float bend = 0.;
  // The edge is ground off by a hair, and catches the lamps.
  for (int i = 0; i < count; i++) {
    if (i == face) continue;
    float near = 1. - clamp((plane[i].w - dot(plane[i].xyz, at)) / .0065, 0., 1.);
    lean += plane[i].xyz * near;
    bend = max(bend, near);
  }
  lean = normalize(lean);
  float F = fresnel(-dot(v, lean), .045);
  vec3 deep = vec3(0.);
  float shake = hash(gl_FragCoord.xy);
  for (int i = 0; i < 3; i++) {
    float k = (float(i) + shake) / 3., ior = mix(1.462, 1.478, k);
    vec3 w = clamp(1.5 - abs(k * 4. - vec3(1., 2., 3.)), 0., 1.);
    deep += inside(at - n * 1e-4, refract(v, n, 1. / ior), ior) * w;
  }
  // It goes dark behind the words in front, so they are what is read.
  deep *= 1.1 * (1. - .82 * smoothstep(0., .10, dot(words(face, at, 5.2), vec3(.4))));
  vec3 c = deep * mix(.72, .07, reading) * (1. - F);
  c += studio(reflect(v, lean), .02 + .20 * bend) * min(F, .30) * (1.1 + 7. * bend);
  vec3 over = max(c - .8, 0.);
  c = min(c, .8) + .2 * (1. - exp(-over / .2));
  colour = vec4(encode(c) + (hash(gl_FragCoord.xy + 11.) - .5) / 255., 1.);
}`;

const NOTHING = { draw() {}, screen() {} };

export function createRoom(canvas, onRestored) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'high-performance' });
  if (!gl) return NOTHING;
  const begin = () => {
    try {
      return start(canvas, gl);
    } catch (error) {
      console.warn(`room disabled: ${error.message || error}`);
      return NOTHING;
    }
  };
  let room = begin();
  // A phone takes the graphics away from a page in the background, and gives them back empty.
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    room = NOTHING;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    room = begin();
    onRestored();
  });
  return { draw: (...now) => room.draw(...now), screen: (...now) => room.screen(...now) };
}

function start(canvas, gl) {
  const room = program(gl, ROOM_VERTEX, ROOM);
  const glass = program(gl, GLASS_VERTEX, GLASS);
  const points = gl.createBuffer();
  const screens = { texture: null, width: 0, height: 0, filled: new Map(), stale: false };

  /**
   * @param {'graphite'|'clear'} look
   * @param {object} shape what solid() returned, in CSS pixels
   * @param {{x: number, y: number}} centre the middle of the cube, in the window
   */
  function draw(look, shape, centre, { waiting, reading, places }) {
    const dpr = look === 'clear' ? Math.min(devicePixelRatio || 1, 2) : 0.5; // a room is all soft edges
    const [width, height] = [Math.round(innerWidth * dpr), Math.round(innerHeight * dpr)];
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const unit = shape.size;
    const small = (point) => point.map((value) => value / unit);
    const use = look === 'clear' ? glass : room;
    gl.useProgram(use.id);
    use.set('count', '1i', shape.faces.length);
    use.set('plane', '4fv', shape.faces.flatMap((face) => [...face.normal, face.distance / unit]));
    use.set('eye', '1f', shape.eye / unit);
    use.set('unit', '1f', unit * dpr);
    use.set('centre', '2f', centre.x * dpr, height - centre.y * dpr);

    if (look === 'graphite') {
      const light = lighting();
      const corners = shape.faces.map((face) => face.corners.map(small));
      const padded = corners.flatMap((each) => [...each.flat(), ...Array((MAX_CORNERS - each.length) * 3).fill(0)]);
      use.set('corner', '3fv', padded);
      use.set('corners', '1iv', corners.map((each) => each.length));
      use.set('calling', '1fv', shape.faces.map((face) => Number(waiting.has(face.face))));
      use.set('up', '3f', ...light.up);
      // The cube stands on whichever corner is lowest, so its shadow always meets it.
      use.set('ground', '1f', Math.max(...corners.flat().map((point) => -dot(point, light.up))));
      use.set('girth', '1f', Math.max(...corners.flat().map((point) => Math.hypot(...point))) + LAMP.size * Math.SQRT1_2);
      use.set('lamp', '3f', ...light.lamp);
      use.set('lampX', '3f', ...light.x);
      use.set('lampY', '3f', ...light.y);
      use.set('power', '1f', LAMP.power);
      use.set('sky', '1f', SKY);
      use.set('albedo', '1f', FLOOR);
      triangles(use, [[-1, -1, 0], [3, -1, 0], [-1, 3, 0]].flat());
      return;
    }

    if (!screens.texture) return;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, screens.texture);
    if (screens.stale) gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    screens.stale = false;
    use.set('size', '2f', width, height);
    use.set('reading', '1f', reading ? 1 : 0);
    use.set('blur', '1f', Math.log2(screens.width / 1843));
    use.set('across', '3fv', shape.faces.flatMap((face) => small(places.get(face.face).across)));
    use.set('down', '3fv', shape.faces.flatMap((face) => small(places.get(face.face).down)));
    use.set('place', '4fv', shape.faces.flatMap((face) => places.get(face.face).rect));
    use.set('filled', '2fv', shape.faces.flatMap((face) => screens.filled.get(face.face) ?? [0, 0]));
    const data = shape.faces.flatMap((face, index) => {
      if (!face.seen) return [];
      const ring = face.corners.map(small);
      return ring.slice(2).flatMap((_, i) => [ring[0], ring[i + 1], ring[i + 2]].flatMap((point) => [...point, index]));
    });
    triangles(use, data, 'side');
  }

  // Puts a terminal's picture where the glass can find it. Call it while the terminal's own
  // canvas still holds the frame, which is until the browser next paints.
  function screen(face, source) {
    if (!source.width || !source.height) return;
    gl.activeTexture(gl.TEXTURE0);
    if (!screens.texture || source.width > screens.width || source.height > screens.height) {
      // Every layer has to be one size, so a bigger terminal means new ones for everybody.
      if (screens.texture) gl.deleteTexture(screens.texture);
      screens.width = Math.max(screens.width, source.width);
      screens.height = Math.max(screens.height, source.height);
      screens.filled.clear();
      screens.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, screens.texture);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(Math.max(screens.width, screens.height))) + 1, gl.SRGB8_ALPHA8, screens.width, screens.height, MAX_FACES);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, screens.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, face, source.width, source.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, source);
    screens.filled.set(face, [source.width / screens.width, source.height / screens.height]);
    screens.stale = true;
  }

  function triangles(use, data, extra) {
    const stride = extra ? 4 : 3;
    gl.bindBuffer(gl.ARRAY_BUFFER, points);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW);
    const attribute = (name, size, offset) => {
      const at = gl.getAttribLocation(use.id, name);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride * 4, offset * 4);
    };
    attribute('position', 3, 0);
    if (extra) attribute(extra, 1, 3);
    gl.drawArrays(gl.TRIANGLES, 0, data.length / stride);
  }

  return { draw, screen };
}

/** Graphite: the grey each face has under the lamp that lights the room. */
export function shades(shape) {
  const { up, lamp } = lighting();
  return shape.faces.map((face) => {
    const middle = face.corners
      .reduce((sum, point) => sum.map((value, i) => value + point[i]), [0, 0, 0])
      .map((value) => value / face.corners.length / shape.size);
    const to = lamp.map((value, i) => value - middle[i]);
    const reach = Math.hypot(...to);
    const key = LAMP.power * Math.max(0, dot(to, face.normal)) / reach ** 3;
    const grey = BLOCK * (key + SKY * (0.62 + 0.38 * dot(face.normal, up)));
    const shown = grey <= 0.0031308 ? 12.92 * grey : 1.055 * grey ** (1 / 2.4) - 0.055;
    return { face: face.face, shade: `rgb(${Array(3).fill((shown * 255).toFixed(1)).join(' ')})` };
  });
}

function lighting() {
  const turn = turner(TILT, 0);
  const lamp = turn(LAMP.at);
  const unit = (v) => v.map((value) => value / Math.hypot(...v));
  const x = unit(cross(lamp, [0, 1, 0]));
  const y = unit(cross(lamp, x));
  return { up: turn([0, -1, 0]), lamp, x: x.map((v) => v * LAMP.size), y: y.map((v) => v * LAMP.size) };
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function program(gl, vertex, fragment) {
  const id = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'shader compile failed');
    gl.attachShader(id, shader);
  }
  gl.linkProgram(id);
  if (!gl.getProgramParameter(id, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(id) || 'shader link failed');
  const where = new Map();
  return {
    id,
    set(name, kind, ...values) {
      if (!where.has(name)) where.set(name, gl.getUniformLocation(id, name));
      gl[`uniform${kind}`](where.get(name), ...values);
    },
  };
}

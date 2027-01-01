// Clear, out in the city. The page's own glass stands in a dark studio; this is the same block with a
// place around it, so it takes its light from the trailer frame behind it. cube.mjs puts it where
// room.js keeps its GLASS shader. city is the picture behind, smoke darkens the block to read by.
uniform sampler2DArray screens;
uniform sampler2D city;
uniform vec3 across[FACES], down[FACES];
uniform vec4 place[FACES];
uniform vec2 filled[FACES], centre, size;
uniform float blur, reading, unit, smoke;
flat in int face;
in vec3 at;

float fresnel(float c, float f0) { return f0 + (1. - f0) * pow(clamp(1. - c, 0., 1.), 5.); }
float most(vec3 c) { return max(c.r, max(c.g, c.b)); }
float bright(vec3 c) { return dot(c, vec3(.25, .65, .10)); }

// What is seen in direction d. Straight through it is exactly the picture behind the cube; off to the side that
// softens and folds back. The camera never saw the streets below or the sky overhead, so those are made up.
vec3 town(vec3 d, float lod) {
  vec2 q = d.xy / max(abs(d.z), .12) * eye * unit / size, far = max(abs(q) - .45, 0.);
  q = sign(q) * (min(abs(q), .45) + .55 * (1. - exp(-far * .6)));
  vec2 uv = vec2(centre.x, size.y - centre.y) / size + q;
  uv = 1. - abs(1. - mod(uv, 2.));
  vec3 c = textureLod(city, uv, lod + min(4., 2.2 * length(far)) + step(0., d.z) * 3.).rgb;
  float round_ = atan(d.x, d.z), roofs = .55 + .45 * step(.5, fract(round_ * 5.3 + .31 * sin(round_ * 17.)));
  c = mix(c, textureLod(city, vec2(.5, .88), 7.).rgb * vec3(.13, .125, .135) * roofs, smoothstep(.16, .62, d.y));
  return mix(c, c * vec3(.46, .55, .70), smoothstep(.35, .95, -d.y));
}
float lamp(vec3 d, vec3 n, vec3 u, vec2 half_, float soft) {
  float t = dot(d, n); if (t <= .02) return 0.;
  vec3 p = d / t; vec2 q = abs(vec2(dot(p, u), dot(p, cross(n, u)))) - half_;
  return smoothstep(soft, -soft, q.x) * smoothstep(soft, -soft, q.y);
}
// Sun and window light, on the surface only. It slides as the cube turns.
vec3 shine(vec3 d, float soft) {
  d.y = -d.y; vec3 sun = normalize(vec3(-.35, .42, .84)), along = normalize(vec3(.9, .35, .1));
  return vec3(1., .95, .88) * 2.2 * lamp(d, sun, along, vec2(1.6, .10), .03 + soft)
       + vec3(.86, .95, 1.) * 1.5 * lamp(d, normalize(vec3(.90, .20, .38)), vec3(0, 1, 0), vec2(1.5, .12), .05 + soft);
}
vec2 on(int f, vec3 p) {
  vec2 uv = vec2(dot(p, across[f]), dot(p, down[f])) / vec2(dot(across[f], across[f]), dot(down[f], down[f])) + .5;
  return (uv - place[f].xy) / place[f].zw;
}
float sheet(vec2 uv) { return step(0., min(min(uv.x, uv.y), min(1. - uv.x, 1. - uv.y))); }

vec3 inside(vec3 p, vec3 r, float ior) {
  vec3 sum = vec3(0.), through = vec3(1.);
  for (int bounce = 0; bounce < 6; bounce++) {
    float t = 1e9, next = 1e9; int f = 0;
    for (int i = 0; i < count; i++) {
      float along = dot(plane[i].xyz, r); if (along < 1e-5) continue;
      float k = (plane[i].w - dot(plane[i].xyz, p)) / along; if (k < t) { t = k; f = i; }
    }
    t = max(t, 0.); p += r * t;
    for (int i = 0; i < count; i++) if (i != f) next = min(next, plane[i].w - dot(plane[i].xyz, p));
    through *= exp(-t * vec3(.36, .29, .27));                                     // the longer the way through, the more it is glass
    vec2 uv = on(f, p); vec3 far = textureLod(screens, vec3(clamp(uv, .002, .998) * filled[f], float(f)), max(0., 2.6 + float(bounce) * .8 + blur)).rgb * sheet(uv);
    float ink = smoothstep(.02, .45, most(far));
    through *= mix(vec3(1.), mix(vec3(.55), far / max(most(far), 1e-3) * .8 + .1, .7), ink * .8);      // the far side's words colour the light, like stained glass
    float rim = smoothstep(.016, 0., next), line = smoothstep(.0045, 0., next);
    vec3 n = plane[f].xyz, o = refract(r, -n, ior); float F = 1.;
    if (dot(o, o) > 0.) { F = fresnel(dot(o, n), .045); sum += through * (1. - F) * town(o, .6); }
    sum += through * (line * vec3(.85, 1., .97) * .9 + rim * vec3(.25, .62, .56) * .35) * (1. + .5 * smoke);          // edges gather light
    through *= F * (1. - .35 * rim); r = reflect(r, -n); p -= n * 1e-4;
    if (most(through) < .02) break;
  }
  return sum + through * town(r, 5.);
}

void main() {
  vec3 n = plane[face].xyz, v = normalize(at - vec3(0., 0., eye)), lean = n; float bend = 0., e = 1e9;
  for (int i = 0; i < count; i++) {                                                                       // the edge is ground off by a hair
    if (i == face) continue;
    float gap = plane[i].w - dot(plane[i].xyz, at), near = 1. - clamp(gap / .0085, 0., 1.);
    e = min(e, gap); lean += plane[i].xyz * near; bend = max(bend, near);
  }
  lean = normalize(lean);
  vec3 deep = vec3(0.), all_ = vec3(0.); float shake = hash(gl_FragCoord.xy);
  for (int i = 0; i < 14; i++) {                                                                          // each colour bends by its own amount
    float k = (float(i) + shake) / 14., ior = 1.47 + (k - .5) * .104;
    vec3 w = clamp(1.5 - abs(k * 4. - vec3(1., 2., 3.)), 0., 1.); all_ += w;
    deep += inside(at - n * 1e-4, refract(v, lean, 1. / ior), ior) * w;
  }
  float F = fresnel(-dot(v, lean), .05); vec3 c = deep / all_ * (1. - F) * mix(1., .36, smoke);
  vec2 uv = on(face, at); vec4 word = textureGrad(screens, vec3(clamp(uv, .002, .998) * filled[face], float(face)), dFdx(uv) * filled[face] * .8, dFdy(uv) * filled[face] * .8) * sheet(uv);
  // Words are ink where the glass is bright and light where it is dark. Ink is the same colour inside out.
  vec3 own = word.rgb / max(word.a, 1e-3); float sat = 1. - min(own.r, min(own.g, own.b)) / max(most(own), 1e-3);
  vec3 dye = mix(vec3(.012), pow(own / max(most(own), 1e-3), vec3(2.)) * .22, smoothstep(.2, .6, sat));
  float dim = smoothstep(.0, .35, most(own)), dark = 1. - smoothstep(.07, .20, bright(c)); dark = max(dark, smoothstep(.3, .6, smoke));
  vec3 inked = mix(c, mix(c * (1. - sat * .35) + own * .25, dye, dim), word.a * .96), lit = c * (1. - word.a * mix(.45, .9, dim)) + word.rgb * 1.1;
  c = mix(inked, lit, dark);
  vec3 R = reflect(v, lean);
  c += town(R, 1.) * min(F, .6) * (1. + bend) + shine(R, .02 + .25 * bend) * (.10 + 1.1 * F + .55 * bend) * mix(1., .16, smoke);
  c = mix(c, c * vec3(.52, .80, .76) + vec3(.16, .24, .23), smoothstep(.013, .002, e) * .75);              // the thickness, seen at the edge
  c = min(c, .8) + .2 * (1. - exp(-max(c - .8, 0.) / .2));
  colour = vec4(encode(c) + (hash(gl_FragCoord.xy + 11.) - .5) / 255., 1.);
}

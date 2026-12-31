// The text of every terminal on the cube, drawn on one canvas by one WebGL context. The
// faces it lies on are the page's own panels, underneath.
//
// Each cell is an instanced quad cut from a glyph atlas that fills as characters turn up, and
// each face is one matrix, so turning the cube re-reads no text. Faces pointing away are
// neither read nor drawn, and no frame is asked for unless something on show has changed.

import { STYLE, pack } from './cells.js';
import { faceMatrix, isFacing, placeFaces } from './prism.js';
import { drawShape, isShape } from './shapes.js';

const ATLAS_WIDTH = 2048;
const BLEED = 2; // device pixels a glyph may lean out of its cell, as italics do
const GUARD = 4; // empty pixels round that, so the small mipmaps do not mix neighbours
const WIDE = 1 << 20;
const COLOUR = 1 << 21;
const SOLID = 1 << 22;
const EXACT = 1 << 23; // meets its neighbours, so it is drawn to the cell's edge and no further
const CURSOR = 1 << 6; // a style of its own: the outline xterm shows where nobody is typing
const SMALLEST_ATLAS = 512;

const VERTEX = `#version 300 es
layout(location = 0) in uvec2 cell;
layout(location = 1) in vec4 ink;
uniform mat4 matrix;
uniform highp float size;
uniform float ratio;
uniform vec2 origin, pixels; // the grid's corner in CSS pixels, a cell in device pixels
uniform vec2 atlas;
out vec2 uv, face;
out vec4 tint;
flat out uint flags;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  flags = cell.x;
  float bleed = (flags & ${SOLID | EXACT}u) == 0u ? ${BLEED}. : 0.;
  // A block of colour has no place in the atlas, and says there how many cells it covers.
  vec2 span = pixels * ((flags & ${SOLID}u) != 0u ? vec2(cell.y & 65535u, cell.y >> 16) : vec2((flags & ${WIDE}u) == 0u ? 1 : 2, 1));
  vec2 inCell = corner * (span + 2. * bleed) - bleed;
  vec2 at = origin + (vec2(cell.x & 1023u, (cell.x >> 10) & 1023u) * pixels + inCell) / ratio;
  uv = (vec2(cell.y & 65535u, cell.y >> 16) + ${BLEED + GUARD}. + inCell) / atlas;
  tint = ink;
  face = at;
  gl_Position = matrix * vec4(at / size - .5, 0, 1);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv, face;
in vec4 tint;
flat in uint flags;
uniform vec4 glass; // what a face shows of its text: x, y, width, height
uniform sampler2D glyphs;
uniform float size;
uniform int corners; // of a face that is cut to a shape, which its text is too
uniform vec2 outline[8];
out vec4 colour;
void main() {
  if (any(lessThan(face, glass.xy)) || any(greaterThan(face, glass.xy + glass.zw))) discard;
  for (int i = 0; i < corners; i++) {
    vec2 from = outline[i];
    vec2 along = outline[(i + 1) % corners] - from;
    vec2 to = face / size - .5 - from;
    // Inside is the side of every edge that the middle of the face is on.
    if ((along.x * to.y - along.y * to.x) * (along.y * from.x - along.x * from.y) < 0.) discard;
  }
  vec4 ink = vec4(tint.rgb, 1) * tint.a;
  vec4 glyph = texture(glyphs, uv, -.5);
  colour = (flags & ${SOLID}u) != 0u ? ink : (flags & ${COLOUR}u) != 0u ? glyph * tint.a : ink * glyph.a;
}`;

/** The size of one character, and of the cell it sits in, in device pixels. */
function measureFont(brush, font) {
  const ratio = devicePixelRatio;
  brush.font = `${font.size}px ${font.family}`;
  const box = brush.measureText('W');
  // The same arithmetic as xterm's WebGL renderer, so that a face swapped for a real xterm
  // keeps every character where it was.
  const charHeight = Math.ceil((box.fontBoundingBoxAscent + box.fontBoundingBoxDescent) * ratio);
  return {
    ratio,
    width: Math.floor(box.width * ratio),
    height: Math.floor(charHeight * font.lineHeight),
    advance: box.width * ratio,
    charHeight,
    ascent: box.fontBoundingBoxAscent * ratio,
  };
}

/** A cell in CSS pixels, for working out how many fit. */
export function cellSize(font) {
  const { width, height, ratio } = measureFont(document.createElement('canvas').getContext('2d'), font);
  return { width: width / ratio, height: height / ratio };
}

/**
 * Null where there is no WebGL2, and onLost(true) when the GPU is taken away: something else
 * has to show the faces then. onLost(false) says they are back.
 *
 * pose()       asked for on every frame: { turn, cube, scale, middle, vanishing, perspective }.
 *              `scale` is how much of `cube` is scale3d(). The rest are as faceMatrix() in
 *              prism.js has them
 * onMetrics()  a cell or the canvas changed size, so grids need fitting again. A frame is
 *              drawn as soon as it returns
 */
export function createCubeCanvas({ canvas, font, cursor, pose, onMetrics = () => {}, onLost = () => {} }) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: false });
  if (!gl) return null;

  let faces = [];
  let asked = false;
  let metrics;
  let size; // of the canvas, in CSS pixels
  let atlas;
  let cell; // the program that draws one
  let ratioQuery;
  let hole; // one block of colour, to clear room with
  const cursorInk = pack(Number.parseInt(cursor.slice(1), 16));

  // ---- Glyphs ----

  const brush = document.createElement('canvas').getContext('2d', { willReadFrequently: true });

  function measure() {
    metrics = measureFont(brush, font);
    metrics.slotWidth = metrics.width + 2 * (BLEED + GUARD);
    metrics.slotHeight = metrics.height + 2 * (BLEED + GUARD);
    brush.canvas.width = 2 * metrics.slotWidth;
    brush.canvas.height = metrics.slotHeight;
  }

  // Emptied and refilled on demand: when it is full, and when the pixels it was drawn for or
  // the context that held it are gone. `used` is how much of it the frame that refilled it
  // needed, so it is null until that frame is done.
  function resetAtlas(height) {
    if (atlas) gl.deleteTexture(atlas.texture);
    atlas = { texture: gl.createTexture(), height, known: new Map(), column: 0, row: 0, stale: true, used: null };
    gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ATLAS_WIDTH, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 2);
    for (const face of faces) for (const grid of face.grids) grid.lost = true;
  }

  function glyph(chars, cells, style) {
    const kind = (style << 2) | cells;
    let known = atlas.known.get(kind);
    if (!known) atlas.known.set(kind, (known = new Map()));
    let found = known.get(chars);
    if (found) return found;

    // xterm counts an emoji as one cell and lets it lie across the next, so it does here.
    brush.font = fontFor(style);
    const width = brush.measureText(chars).width > 1.5 * metrics.advance ? 2 : cells;
    if ((atlas.column + width) * metrics.slotWidth > ATLAS_WIDTH) {
      atlas.column = 0;
      atlas.row += 1;
    }
    // Full, it starts again with what is on show, at half the size and then as big as that
    // turns out to need: twice over, or the next new character would fill it again.
    const largest = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const refilling = atlas.used === null;
    const room = refilling && atlas.height < largest ? atlas.height / 2 : atlas.height;
    if ((atlas.row + 1) * metrics.slotHeight > room) {
      if (refilling && atlas.height === largest) {
        if (!atlas.full) console.error('More different characters are on show than this GPU has room for; some are left blank');
        atlas.full = true;
        return null;
      }
      resetAtlas(refilling ? Math.min(atlas.height * 2, largest) : Math.max(SMALLEST_ATLAS, atlas.height / 2));
      return glyph(chars, cells, style);
    }
    const x = atlas.column * metrics.slotWidth;
    const y = atlas.row * metrics.slotHeight;
    atlas.column += width;
    const joins = isShape(chars);
    const image = drawGlyph(chars, width, style, joins);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, image);
    atlas.stale = true;
    found = { place: (x | (y << 16)) >>> 0, flags: (width === 2 ? WIDE : 0) | (joins ? EXACT : 0) | (isColoured(image.data) ? COLOUR : 0) };
    known.set(chars, found);
    return found;
  }

  const fontFor = (style) => `${style & STYLE.ITALIC ? 'italic ' : ''}${style & STYLE.BOLD ? 'bold ' : ''}${font.size * metrics.ratio}px ${font.family}`;

  function drawGlyph(chars, width, style, joins) {
    const { ratio, height, advance, charHeight, ascent, slotWidth, slotHeight } = metrics;
    const span = width * metrics.width;
    const line = Math.max(1, Math.round(ratio));
    const bleed = joins ? 0 : BLEED;
    brush.setTransform(1, 0, 0, 1, 0, 0);
    brush.clearRect(0, 0, brush.canvas.width, brush.canvas.height);
    brush.save();
    brush.translate(BLEED + GUARD, BLEED + GUARD);
    brush.beginPath();
    brush.rect(-bleed, -bleed, span + 2 * bleed, height + 2 * bleed);
    brush.clip();
    brush.fillStyle = '#fff';
    brush.strokeStyle = '#fff';
    const base = Math.round((height - charHeight) / 2 + ascent);
    if (style & STYLE.UNDERLINE) brush.fillRect(0, Math.min(base + line, height - line), span, line);
    if (style & STYLE.STRIKE) brush.fillRect(0, Math.round(base - ascent * 0.3), span, line);
    if (style & STYLE.OVERLINE) brush.fillRect(0, 0, span, line);
    brush.font = fontFor(style);
    if (style & CURSOR) {
      brush.lineWidth = line;
      brush.strokeRect(line / 2, line / 2, span - line, height - line);
    } else if (joins) {
      drawShape(brush, chars, { width: metrics.width, height, ratio, fontSize: font.size });
    } else {
      brush.fillText(chars, 0, base);
    }
    brush.restore();
    if (joins) {
      // Carry the edge pixels outwards, so sampling at the edge finds line and not space.
      const pad = BLEED + GUARD;
      const across = span + 2 * pad;
      const smear = (...strip) => brush.drawImage(brush.canvas, ...strip);
      smear(pad, 0, 1, slotHeight, 0, 0, pad, slotHeight);
      smear(pad + span - 1, 0, 1, slotHeight, pad + span, 0, pad, slotHeight);
      smear(0, pad, across, 1, 0, 0, across, pad);
      smear(0, pad + height - 1, across, 1, 0, pad + height, across, pad);
    }
    return brush.getImageData(0, 0, width * slotWidth, slotHeight);
  }

  // ---- The page's side ----

  // Once in a frame, however much changed in it, and at the end of it: after whatever moved
  // the cube with an animation callback of its own, and before the browser paints. That is
  // when it tells an observer about an element it has only just been given.
  const endOfFrame = new ResizeObserver(() => asked && draw());
  function request() {
    if (asked || gl.isContextLost()) return;
    asked = true;
    requestAnimationFrame(() => {}); // or there may be no frame to be at the end of
    endOfFrame.unobserve(canvas);
    endOfFrame.observe(canvas);
  }

  function resize() {
    // Sized while its context is lost, a canvas is painted solid white.
    if (gl.isContextLost()) return onMetrics();
    const ratio = devicePixelRatio;
    size = canvas.getBoundingClientRect(); // clientWidth is rounded, and zoom makes fractions
    canvas.width = Math.max(1, Math.round(size.width * ratio));
    canvas.height = Math.max(1, Math.round(size.height * ratio));
    if (metrics.ratio !== ratio) {
      watchRatio();
      measure();
      resetAtlas(atlas.height);
    }
    onMetrics();
    // Setting a canvas's size empties it, and this frame may already be past its end.
    draw();
  }

  // A window dragged to another screen changes its pixels and not its size.
  function watchRatio() {
    ratioQuery?.removeEventListener('change', resize);
    ratioQuery = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    ratioQuery.addEventListener('change', resize);
  }

  // ---- Frames ----

  function start() {
    cell = link(gl, VERTEX, FRAGMENT);
    gl.useProgram(cell.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    atlas = null;
    resetAtlas(SMALLEST_ATLAS);
    prepareGrid((hole = {}));
    gl.bufferData(gl.ARRAY_BUFFER, new Uint32Array([SOLID, 1 | (1 << 16), 0xffffffff]), gl.STATIC_DRAW);
    for (const face of faces) face.grids.forEach(prepareGrid);
  }

  function prepareGrid(grid) {
    grid.array = gl.createVertexArray();
    gl.bindVertexArray(grid.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, (grid.buffer = gl.createBuffer()));
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 12, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 12, 8);
    gl.vertexAttribDivisor(1, 1);
    grid.lost = true;
  }

  function releaseGrid(grid) {
    // Another face may have taken the source over since.
    if (grid.source.onChange === grid.changed) grid.source.onChange = () => {};
    gl.deleteVertexArray(grid.array);
    gl.deleteBuffer(grid.buffer);
  }

  // The screen, then backgrounds, then glyphs, then the cursor: a glyph that leans over its neighbour must
  // not be painted out by the neighbour's background.
  function fill(grid) {
    const { source } = grid;
    const cells = source.cols * source.rows;
    const length = (2 * cells + 2) * 3;
    if (grid.data?.length !== length) grid.data = new Uint32Array(length);
    const { data } = grid;
    let under = 0;
    let over = (cells + 1) * 3;
    grid.dirty = false;
    grid.lost = false;
    const block = (at, width, height, colour) => {
      data[under] = at | SOLID;
      data[under + 1] = width | (height << 16);
      data[under + 2] = colour;
      under += 3;
    };
    if (source.background) block(0, source.cols, source.rows, source.background);
    source.read((x, y, chars, width, fg, bg, style) => {
      const at = x | (y << 10);
      if (bg) block(at, width, 1, bg);
      const lines = style & (STYLE.UNDERLINE | STYLE.STRIKE | STYLE.OVERLINE);
      if ((chars && chars !== ' ') || lines) {
        const found = glyph(chars, width, style & ~STYLE.DIM);
        if (!found) return;
        data[over] = at | found.flags;
        data[over + 1] = found.place;
        data[over + 2] = style & STYLE.DIM ? (fg & 0x00ffffff) | 0x80000000 : fg;
        over += 3;
      }
    });
    const cursor = source.cursor();
    const shape = cursor && glyph('', 1, CURSOR);
    if (shape) {
      data[over] = cursor.x | (cursor.y << 10) | shape.flags;
      data[over + 1] = shape.place;
      data[over + 2] = cursorInk;
      over += 3;
    }
    data.copyWithin(under, (cells + 1) * 3, over);
    const used = under + over - (cells + 1) * 3;
    grid.count = used / 3;
    gl.bindBuffer(gl.ARRAY_BUFFER, grid.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW, 0, used);
  }

  // `dirty` is out of date, which can wait for a program to finish what it is drawing. `lost`
  // is not there at all, which cannot. A reset empties the atlas under grids already filled,
  // so they are filled again, until a round goes by without one.
  function fillStale(shown) {
    let before;
    do {
      before = atlas;
      for (const face of shown) {
        for (const grid of face.grids) if (grid.lost || (grid.dirty && !grid.source.held)) fill(grid);
      }
    } while (atlas !== before);
    atlas.used ??= atlas.row;
  }

  function draw() {
    asked = false;
    const view = pose();
    for (const face of faces) {
      face.matrix = faceMatrix(face.place, view, { ...view, width: size.width, height: size.height });
      face.shown = isFacing(face.matrix);
    }
    const shown = faces.filter((face) => face.shown).sort((a, b) => a.reach - b.reach);

    gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    fillStale(shown);
    if (atlas.stale) {
      gl.generateMipmap(gl.TEXTURE_2D);
      atlas.stale = false;
    }

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(cell.at.ratio, metrics.ratio);
    gl.uniform2f(cell.at.pixels, metrics.width, metrics.height);
    gl.uniform2f(cell.at.atlas, ATLAS_WIDTH, atlas.height);
    for (const { matrix, place, glass, grids, reach } of shown) {
      if (!grids.length && !reach) continue;
      gl.uniformMatrix4fv(cell.at.matrix, false, matrix);
      const side = (view.cube * place.size) / view.scale;
      gl.uniform1f(cell.at.size, side);
      gl.uniform4f(cell.at.glass, glass.x, glass.y, glass.width, glass.height);
      // Only a cap that is cut to the drum's shape can have text outside its outline.
      const corners = place.outline.length > 4 || place.size > 1 ? place.outline.length : 0;
      gl.uniform1i(cell.at.corners, corners);
      if (corners) gl.uniform2fv(cell.at['outline[0]'], place.outline.flat());
      else if (reach) {
        // The other faces slope away behind this one, and so behind what is round its edge.
        const across = side + 2 * reach;
        gl.uniform4f(cell.at.glass, -reach, -reach, across, across);
        gl.uniform2f(cell.at.pixels, across * metrics.ratio, across * metrics.ratio);
        gl.uniform2f(cell.at.origin, -reach, -reach);
        gl.bindVertexArray(hole.array);
        gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.uniform2f(cell.at.pixels, metrics.width, metrics.height);
        gl.uniform4f(cell.at.glass, glass.x, glass.y, glass.width, glass.height);
      }
      for (const grid of grids) {
        gl.uniform2f(cell.at.origin, grid.x, grid.y);
        gl.bindVertexArray(grid.array);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, grid.count);
      }
    }
    api.frames += 1;
  }

  const lost = (event) => {
    event.preventDefault(); // or the browser never offers it back
    asked = false;
    canvas.hidden = true; // or it shows a broken picture over whatever takes its place
    onLost(true);
  };
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', () => {
    canvas.hidden = false;
    start();
    onLost(false);
    resize();
  });

  const api = {
    frames: 0,
    /** What pose() says has changed. */
    draw: request,
    /** The canvas was laid out again. */
    resize,
    /** Replaces the prism. Every face starts empty. */
    setFacets(facets) {
      for (const face of faces) face.grids.forEach(releaseGrid);
      const places = placeFaces(facets);
      faces = facets.map((facet, index) => ({
        facet, place: places[index], grids: [], glass: { x: 0, y: 0, width: 0, height: 0 }, reach: 0, shown: true,
      }));
      request();
    },
    /**
     * What a face holds: its glass, any number of grids as { source, x, y }, and how far the
     * panel underneath reaches past its own edge, over the others. All in CSS pixels from the
     * top left of the face, as if it were flat and at full size.
     */
    setFace(number, { glass: pane, grids, reach = 0 }) {
      const face = faces.find((entry) => entry.facet.face === number);
      if (!face) throw new RangeError(`there is no face ${number}`);
      const before = face.grids;
      face.glass = pane;
      face.reach = reach;
      // Text that has only moved is kept: its program may be halfway through the next screen.
      face.grids = grids.map((grid) => Object.assign(before.find(({ source }) => source === grid.source) ?? { count: 0 }, grid, { dirty: true }));
      before.filter((grid) => !face.grids.includes(grid)).forEach(releaseGrid);
      for (const grid of face.grids) {
        if (grid.array) continue;
        grid.changed = () => {
          grid.dirty = true;
          if (face.shown) request();
        };
        grid.source.onChange = grid.changed;
        if (!gl.isContextLost()) prepareGrid(grid);
      }
      request();
    },
  };

  measure();
  watchRatio();
  start();
  resize();
  return api;
}

// Text is drawn in white, so anything else brought its own colours.
function isColoured(data) {
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 32 && Math.min(data[i], data[i + 1], data[i + 2]) < 250) return true;
  }
  return false;
}

function link(gl, vertex, fragment) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`The cube's shaders did not build: ${gl.getAttachedShaders(program).map((s) => gl.getShaderInfoLog(s)).join('\n')}`);
  }
  const at = {};
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i += 1) {
    const { name } = gl.getActiveUniform(program, i);
    at[name] = gl.getUniformLocation(program, name);
  }
  return { program, at };
}

// Every terminal on the cube, drawn on one canvas by one WebGL context.
//
// Each cell is an instanced quad cut from a glyph atlas that fills as characters turn up, and
// each face is one matrix, so turning the cube re-reads no text. Faces pointing away are
// neither read nor drawn, and no frame is asked for unless something on show has changed.

import { CURSOR, STYLE, pack } from './cells.js';
import { faceMatrix, isFacing, placeFaces } from './prism.js';

const ATLAS_WIDTH = 2048;
const BLEED = 2; // device pixels a glyph may lean out of its cell, as italics do
const GUARD = 4; // empty pixels round that, so the small mipmaps do not mix neighbours
const WIDE = 1 << 20;
const COLOUR = 1 << 21;
const SOLID = 1 << 22;
const EXACT = 1 << 23; // meets its neighbours, so it is drawn to the cell's edge and no further
const CURSORS = 1 << 6; // a style of its own, where the character is a cursor's shape

const PANEL_VERTEX = `#version 300 es
in vec2 corner;
uniform mat4 matrix;
uniform float size;
out vec2 at;
void main() {
  at = (corner + .5) * size;
  gl_Position = matrix * vec4(corner, 0, 1);
}`;
const PANEL_FRAGMENT = `#version 300 es
precision highp float;
in vec2 at;
uniform vec4 glass; // x, y, width, height
uniform float radius, opacity;
uniform vec3 shellColour, glassColour;
out vec4 colour;
void main() {
  vec2 reach = abs(at - glass.xy - glass.zw * .5) - glass.zw * .5 + radius;
  float outside = length(max(reach, 0.)) + min(max(reach.x, reach.y), 0.) - radius;
  float inside = clamp(.5 - outside / fwidth(outside), 0., 1.);
  colour = vec4(mix(shellColour, glassColour, inside), 1) * opacity;
}`;
const CELL_VERTEX = `#version 300 es
layout(location = 0) in uvec2 cell;
layout(location = 1) in vec4 ink;
uniform mat4 matrix;
uniform float size, ratio;
uniform vec2 origin, pixels; // the grid's corner in CSS pixels, a cell in device pixels
uniform vec2 atlas;
out vec2 uv;
out vec4 tint;
flat out uint flags;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  flags = cell.x;
  float bleed = (flags & ${SOLID | EXACT}u) == 0u ? ${BLEED}. : 0.;
  vec2 span = pixels * vec2((flags & ${WIDE}u) == 0u ? 1 : 2, 1);
  vec2 inCell = corner * (span + 2. * bleed) - bleed;
  vec2 at = origin + (vec2(cell.x & 1023u, (cell.x >> 10) & 1023u) * pixels + inCell) / ratio;
  uv = (vec2(cell.y & 65535u, cell.y >> 16) + ${BLEED + GUARD}. + inCell) / atlas;
  tint = ink;
  gl_Position = matrix * vec4(at / size - .5, 0, 1);
}`;
const CELL_FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv;
in vec4 tint;
flat in uint flags;
uniform sampler2D glyphs;
out vec4 colour;
void main() {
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
  const { width, height, ratio } = measureFont(new OffscreenCanvas(1, 1).getContext('2d'), font);
  return { width: width / ratio, height: height / ratio };
}

/**
 * Null where there is no WebGL2, which is the caller's to deal with.
 *
 * pose(now)      called once per frame: { turn, scale, push, cube, opacity, more }. `cube`
 *                is the width of a side in CSS pixels; `more` asks for another frame
 * shell(facet)   the colour of a face's surround as [r, g, b], 0 to 1
 * onMetrics()    a cell or the canvas changed size, so grids need fitting again. A frame is
 *                drawn as soon as it returns
 */
export function createCubeCanvas({ canvas, font, colours, originY, pose, shell, onMetrics = () => {} }) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true });
  if (!gl) return null;

  let faces = [];
  let frame = 0;
  let metrics;
  let atlas;
  let programs;
  let ratioQuery;
  const cursorInk = pack(Number.parseInt(colours.cursor.slice(1), 16));
  const glass = [1, 3, 5].map((at) => Number.parseInt(colours.glass.slice(at, at + 2), 16) / 255);

  // ---- Glyphs ----

  const brush = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });

  function measure() {
    metrics = measureFont(brush, font);
    metrics.slotWidth = metrics.width + 2 * (BLEED + GUARD);
    metrics.slotHeight = metrics.height + 2 * (BLEED + GUARD);
    brush.canvas.width = 2 * metrics.slotWidth;
    brush.canvas.height = metrics.slotHeight;
  }

  // Emptied and refilled on demand: when it is full, and when the pixels it was drawn for or
  // the context that held it are gone.
  function resetAtlas(height) {
    if (atlas) gl.deleteTexture(atlas.texture);
    atlas = { texture: gl.createTexture(), height, known: new Map(), column: 0, row: 0, stale: true };
    gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, ATLAS_WIDTH, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 2);
    for (const face of faces) for (const grid of face.grids) grid.dirty = true;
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
    if ((atlas.row + 1) * metrics.slotHeight > atlas.height) {
      resetAtlas(Math.min(atlas.height * 2, gl.getParameter(gl.MAX_TEXTURE_SIZE)));
      return glyph(chars, cells, style);
    }
    const x = atlas.column * metrics.slotWidth;
    const y = atlas.row * metrics.slotHeight;
    atlas.column += width;
    const joins = /^[\u2500-\u259f\ue0b0-\ue0b7]/.test(chars);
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
    const base = Math.round((height - charHeight) / 2 + ascent);
    if (style & STYLE.UNDERLINE) brush.fillRect(0, Math.min(base + line, height - line), span, line);
    if (style & STYLE.STRIKE) brush.fillRect(0, Math.round(base - ascent * 0.3), span, line);
    if (style & STYLE.OVERLINE) brush.fillRect(0, 0, span, line);
    brush.font = fontFor(style);
    if (style & CURSORS) {
      if (chars === CURSOR.BLOCK) brush.fillRect(0, 0, span, height);
      if (chars === CURSOR.BAR) brush.fillRect(0, 0, line, height);
      if (chars === CURSOR.UNDERLINE) brush.fillRect(0, height - line, span, line);
      if (chars === CURSOR.OUTLINE) {
        brush.lineWidth = line;
        brush.strokeStyle = '#fff';
        brush.strokeRect(line / 2, line / 2, span - line, height - line);
      }
    } else if (joins) {
      // These have to meet the row above and below, and how much of a line they fill is up
      // to the font. So the tallest of their kind is stretched to just past the cell.
      const full = brush.measureText(chars < '\u2580' ? '\u2502' : '\u2588');
      const tall = full.actualBoundingBoxAscent + full.actualBoundingBoxDescent;
      brush.translate(0, -1);
      brush.scale(metrics.width / advance, (height + 2) / tall);
      brush.fillText(chars, 0, full.actualBoundingBoxAscent);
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

  function request() {
    if (!frame && !gl.isContextLost()) frame = requestAnimationFrame(draw);
  }

  function resize() {
    const ratio = devicePixelRatio;
    canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio));
    canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (metrics.ratio !== ratio) {
      watchRatio();
      measure();
      if (!gl.isContextLost()) resetAtlas(atlas.height);
    }
    onMetrics();
    // Setting a canvas's size empties it, and this runs after the frame's own callbacks: to
    // wait for the next one would be to show nothing until then.
    redraw();
  }

  function redraw() {
    cancelAnimationFrame(frame);
    if (!gl.isContextLost()) draw(performance.now());
  }

  // A window dragged to another screen changes its pixels and not its size.
  function watchRatio() {
    ratioQuery?.removeEventListener('change', resize);
    ratioQuery = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    ratioQuery.addEventListener('change', resize);
  }

  // ---- Frames ----

  function start() {
    programs = {
      panel: link(gl, PANEL_VERTEX, PANEL_FRAGMENT),
      cell: link(gl, CELL_VERTEX, CELL_FRAGMENT),
    };
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    atlas = null;
    resetAtlas(512);
    for (const face of faces) prepare(face);
  }

  function prepare(face) {
    face.outline = gl.createVertexArray();
    gl.bindVertexArray(face.outline);
    gl.bindBuffer(gl.ARRAY_BUFFER, (face.corners = gl.createBuffer()));
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(face.place.outline.flat()), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(programs.panel.program, 'corner');
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    for (const grid of face.grids) prepareGrid(grid);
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
    grid.dirty = true;
  }

  function release(face) {
    gl.deleteVertexArray(face.outline);
    gl.deleteBuffer(face.corners);
    face.grids.forEach(releaseGrid);
  }

  function releaseGrid(grid) {
    grid.source.onChange = () => {};
    gl.deleteVertexArray(grid.array);
    gl.deleteBuffer(grid.buffer);
  }

  // Backgrounds, then glyphs, then the cursor: a glyph that leans over its neighbour must
  // not be painted out by the neighbour's background.
  function fill(grid) {
    const { source } = grid;
    const cells = source.cols * source.rows;
    const length = (2 * cells + 1) * 3;
    if (grid.data?.length !== length) grid.data = new Uint32Array(length);
    const { data } = grid;
    let under = 0;
    let over = cells * 3;
    grid.dirty = false;
    source.read((x, y, chars, width, fg, bg, style) => {
      const at = x | (y << 10);
      if (bg) {
        data[under] = at | SOLID | (width === 2 ? WIDE : 0);
        data[under + 1] = 0;
        data[under + 2] = bg;
        under += 3;
      }
      const lines = style & (STYLE.UNDERLINE | STYLE.STRIKE | STYLE.OVERLINE);
      if ((chars && chars !== ' ') || lines) {
        const { place, flags } = glyph(chars, width, style & ~STYLE.DIM);
        data[over] = at | flags;
        data[over + 1] = place;
        data[over + 2] = style & STYLE.DIM ? (fg & 0x00ffffff) | 0x80000000 : fg;
        over += 3;
      }
    });
    const cursor = source.cursor();
    if (cursor) {
      const { place, flags } = glyph(cursor.shape, 1, CURSORS);
      data[over] = cursor.x | (cursor.y << 10) | flags;
      data[over + 1] = place;
      data[over + 2] = cursorInk;
      over += 3;
    }
    data.copyWithin(under, cells * 3, over);
    const used = under + over - cells * 3;
    grid.count = used / 3;
    gl.bindBuffer(gl.ARRAY_BUFFER, grid.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW, 0, used);
  }

  // A reset empties the atlas under grids already filled, so they are all filled again. Each
  // time round it is twice the size, until it is as big as the GPU allows.
  function fillStale(shown) {
    for (let round = 0; round < 8; round += 1) {
      const before = atlas;
      for (const face of shown) for (const grid of face.grids) if (grid.dirty) fill(grid);
      if (atlas === before) return;
    }
    throw new RangeError('More different characters are on show than one glyph atlas can hold');
  }

  function draw(now) {
    frame = 0;
    const view = pose(now);
    const opacity = view.opacity ?? 1;
    const size = { width: canvas.clientWidth, height: canvas.clientHeight, originY };
    for (const face of faces) {
      face.matrix = faceMatrix(face.place, view, size);
      face.facing = isFacing(face.matrix);
      face.shown = face.facing || opacity < 1;
    }
    // Seen through the front of the cube, the far faces go down first.
    const shown = faces.filter((face) => face.shown).sort((a, b) => a.facing - b.facing);

    gl.bindTexture(gl.TEXTURE_2D, atlas.texture);
    fillStale(shown);
    if (atlas.stale) {
      gl.generateMipmap(gl.TEXTURE_2D);
      atlas.stale = false;
    }

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const face of shown) {
      const width = view.cube * face.place.size;
      const { panel, cell } = programs;
      gl.useProgram(panel.program);
      gl.uniformMatrix4fv(panel.at.matrix, false, face.matrix);
      gl.uniform1f(panel.at.size, width);
      gl.uniform1f(panel.at.opacity, opacity);
      gl.uniform1f(panel.at.radius, face.glass.radius);
      gl.uniform4f(panel.at.glass, face.glass.x, face.glass.y, face.glass.width, face.glass.height);
      gl.uniform3fv(panel.at.shellColour, shell(face.facet));
      gl.uniform3fv(panel.at.glassColour, glass);
      gl.bindVertexArray(face.outline);
      gl.drawArrays(gl.TRIANGLE_FAN, 0, face.place.outline.length);

      gl.useProgram(cell.program);
      gl.uniformMatrix4fv(cell.at.matrix, false, face.matrix);
      gl.uniform1f(cell.at.size, width);
      gl.uniform1f(cell.at.ratio, metrics.ratio);
      gl.uniform2f(cell.at.pixels, metrics.width, metrics.height);
      gl.uniform2f(cell.at.atlas, ATLAS_WIDTH, atlas.height);
      for (const grid of face.grids) {
        gl.uniform2f(cell.at.origin, grid.x, grid.y);
        gl.bindVertexArray(grid.array);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, grid.count);
      }
    }
    api.frames += 1;
    if (view.more) request();
  }

  const lost = (event) => {
    event.preventDefault(); // or the browser never offers it back
    cancelAnimationFrame(frame);
    frame = 0;
  };
  const restored = () => {
    start();
    request();
  };
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', restored);

  const api = {
    frames: 0,
    /** Ask for a frame, after anything pose() or shell() reads has changed. */
    request,
    /** Replaces the prism. Every face starts empty. */
    setFacets(facets) {
      faces.forEach(release);
      const places = placeFaces(facets);
      faces = facets.map((facet, index) => ({
        facet, place: places[index], grids: [], glass: { x: 0, y: 0, width: 0, height: 0, radius: 0 }, shown: true,
      }));
      if (!gl.isContextLost()) faces.forEach(prepare);
      request();
    },
    /**
     * What a face holds: its glass, and any number of grids as { source, x, y }. All in CSS
     * pixels from the top left of the face, as if it were flat and at full size.
     */
    setFace(number, { glass: pane, grids }) {
      const face = faces.find((entry) => entry.facet.face === number);
      if (!face) throw new RangeError(`there is no face ${number}`);
      face.grids.forEach(releaseGrid);
      face.glass = pane;
      face.grids = grids.map((grid) => ({ ...grid, count: 0, dirty: true }));
      for (const grid of face.grids) {
        grid.source.onChange = () => {
          grid.dirty = true;
          if (face.shown) request();
        };
        if (!gl.isContextLost()) prepareGrid(grid);
      }
      request();
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      ratioQuery.removeEventListener('change', resize);
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
      faces.forEach(release);
      faces = [];
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };

  measure();
  watchRatio();
  start();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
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

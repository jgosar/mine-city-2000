// Draws the quads with WebGL 2. The quads live in integer textures and the vertex shader looks them up by vertex
// number, which needs only 8 bytes per cube face instead of the usual 4 full vertices.
import { Layer } from './blocks.ts';
import type { Camera } from './camera.ts';
import { Group, TILE, TILE_INFO } from './mesher.ts';
import type { Mesh } from './mesher.ts';
import { TILE_PIXELS, mipmaps } from './textures.ts';
import type { Layers } from './textures.ts';

const PAGE_WIDTH = 2048;
const PAGE_ROWS = 2048;
const MAX_QUADS_PER_DRAW = 1 << 16;
const SKY = [0.55, 0.72, 1] as const;
/** How much earlier, per step. */
const COARSER_STEP = 1.25;
const MOST_STEPS = 12;

const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform mat4 uMatrix;
uniform vec3 uOrigin;
uniform float uScale;
uniform int uBase;
uniform usampler2D uQuads;
out vec3 vUv;
out float vLight;
// Minecraft's fixed brightness per side: down, up, north, south, west, east.
const float SHADE[6] = float[6](0.5, 1.0, 0.8, 0.8, 0.6, 0.6);
uvec2 slot(int i) { return texelFetch(uQuads, ivec2(i & ${PAGE_WIDTH - 1}, i >> ${Math.log2(PAGE_WIDTH)}), 0).xy; }
`;

// Word 1: x 6, y 8, z 6, side 3, width-1 4, height-1 4, turned 1. Word 2: layer 10, occlusion 4 x 2, lowered 1.
const CUBE_VERTEX = `${COMMON}
void main() {
  uvec2 q = slot(uBase + (gl_VertexID >> 2));
  int corner = gl_VertexID & 3;
  uint ao = (q.y >> 10) & 255u;
  uvec4 a = uvec4(ao, ao >> 2, ao >> 4, ao >> 6) & 3u;
  // Split the quad along the diagonal that shades it evenly.
  if (a.x + a.w > a.y + a.z) corner ^= 1;
  vec2 c = vec2(corner & 1, corner >> 1);
  int side = int((q.x >> 20) & 7u);
  vec2 size = vec2((q.x >> 23) & 15u, (q.x >> 27) & 15u) + 1.0;
  vec3 p = vec3(q.x & 63u, (q.x >> 6) & 255u, (q.x >> 14) & 63u);
  vec2 along = c * size;
  if (side < 2) p += vec3(along.x, side == 1 ? 1.0 : 0.0, along.y);
  else if (side < 4) p += vec3(along.x, along.y, side == 3 ? 1.0 : 0.0);
  else p += vec3(side == 5 ? 1.0 : 0.0, along.y, along.x);
  if (((q.y >> 18) & 1u) == 1u && (side == 1 || c.y == 1.0)) p.y -= 1.0 / 9.0;
  p *= uScale;
  vec2 uv = side < 2 ? p.xz : side == 2 ? vec2(-p.x, -p.y) : side == 3 ? vec2(p.x, -p.y) : side == 4 ? vec2(p.z, -p.y) : vec2(-p.z, -p.y);
  if ((q.x >> 31) == 1u) uv = uv.yx;
  vUv = vec3(uv, q.y & 1023u);
  vLight = SHADE[side] * (0.4 + 0.2 * float(a[corner]));
  gl_Position = uMatrix * vec4(p + uOrigin, 1.0);
}`;

// Slot 1: block x 6, y 8, z 6; then side 3, lean 3, x 5, y 5, z 5, width 5, height 5 in sixteenths. Slot 2: layer 10, rotation 2, mirror 1.
const MODEL_VERTEX = `${COMMON}
void main() {
  int i = uBase + (gl_VertexID >> 2) * 2;
  uvec2 q = slot(i);
  uint look = slot(i + 1).x;
  vec2 c = vec2(gl_VertexID & 1, (gl_VertexID >> 1) & 1);
  vec3 block = vec3(q.x & 63u, (q.x >> 6) & 255u, (q.x >> 14) & 63u);
  int side = int(q.y & 7u);
  int lean = int((q.y >> 3) & 7u);
  vec3 p = vec3((q.y >> 6) & 31u, (q.y >> 11) & 31u, (q.y >> 16) & 31u) / 16.0;
  vec2 along = c * vec2((q.y >> 21) & 31u, (q.y >> 26) & 31u) / 16.0;
  vec2 uv;
  float shade = 1.0;
  if (side >= 6) {
    float inset = 0.05 + 0.9 * along.x;
    p = vec3(inset, along.y, side == 6 ? inset : 1.0 - inset);
    uv = vec2(along.x, 1.0 - along.y);
  } else {
    if (side < 2) p += vec3(along.x, 0.0, along.y);
    else if (side < 4) p += vec3(along.x, along.y, 0.0);
    else p += vec3(0.0, along.y, along.x);
    uv = side < 2 ? p.xz : side == 2 ? vec2(1.0 - p.x, 1.0 - p.y) : side == 3 ? vec2(p.x, 1.0 - p.y) : side == 4 ? vec2(p.z, 1.0 - p.y) : vec2(1.0 - p.z, 1.0 - p.y);
    shade = SHADE[side];
    // Things lying flat on a surface would flicker with it.
    if (side == 1 && p.y < 0.07) p.y = 0.03;
  }
  uint turn = (look >> 10) & 3u;
  if (turn == 1u) uv = vec2(uv.y, 1.0 - uv.x);
  else if (turn == 2u) uv = 1.0 - uv;
  else if (turn == 3u) uv = vec2(1.0 - uv.y, uv.x);
  if (((look >> 12) & 1u) == 1u) uv.x = 1.0 - uv.x;
  if (lean != 0) {
    float away = -0.1 - 0.4 * (1.0 - p.y);
    if (lean == 5 || lean == 3) away = -away;
    if (lean >= 4) p.x += away; else p.z += away;
    p.y += 0.2;
  }
  vUv = vec3(uv, look & 1023u);
  vLight = shade;
  gl_Position = uMatrix * vec4(block + p + uOrigin, 1.0);
}`;

const fragment = (body: string) => `#version 300 es
precision mediump float;
precision mediump sampler2DArray;
uniform sampler2DArray uTiles;
in highp vec3 vUv;
in float vLight;
out vec4 colour;
void main() {
  vec4 t = texture(uTiles, vUv);
  ${body}
}`;
const OPAQUE = fragment('colour = vec4(t.rgb * vLight, 1.0);');
const CUTOUT = fragment('if (t.a < 0.4) discard; colour = vec4(t.rgb * vLight, 1.0);');
const TRANSLUCENT = fragment('colour = vec4(t.rgb * vLight, t.a);');

interface Program {
  program: WebGLProgram;
  matrix: WebGLUniformLocation | null;
  origin: WebGLUniformLocation | null;
  scale: WebGLUniformLocation | null;
  base: WebGLUniformLocation | null;
}

interface Page {
  texture: WebGLTexture;
  rows: number;
  usedRows: number;
}

interface TileMesh {
  page: Page;
  /** First slot of the region's quads within the page. */
  start: number;
  tiles: Uint32Array;
  info: number;
}

interface Tile {
  x: number;
  z: number;
  low: number;
  high: number;
  levels: (TileMesh | undefined)[];
  surroundings: boolean;
}

export interface FrameStats {
  quads: number;
  draws: number;
  tiles: number;
  levels: number[];
}

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  #programs: Record<'opaque' | 'cutout' | 'translucent' | 'model', Program>;
  #pages: Page[] = [];
  #tiles = new Map<string, Tile>();
  #textures: WebGLTexture | null = null;
  /** Steps by which the detail is lowered to stay within the budget. */
  #coarser = 0;
  showSurroundings = false;
  /** Quads per frame above which tiles are simplified earlier. */
  quadBudget = 3_500_000;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('This browser does not support WebGL 2, which the viewer needs.');
    this.gl = gl;
    this.#programs = {
      opaque: this.#compile(CUBE_VERTEX, OPAQUE),
      cutout: this.#compile(CUBE_VERTEX, CUTOUT),
      translucent: this.#compile(CUBE_VERTEX, TRANSLUCENT),
      model: this.#compile(MODEL_VERTEX, CUTOUT),
    };
    const indices = new Uint32Array(MAX_QUADS_PER_DRAW * 6);
    for (let q = 0, i = 0; q < MAX_QUADS_PER_DRAW; q++) for (const corner of [0, 1, 2, 2, 1, 3]) indices[i++] = q * 4 + corner;
    gl.bindVertexArray(gl.createVertexArray());
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.enable(gl.DEPTH_TEST);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE);
  }

  #compile(vertex: string, fragmentSource: string): Program {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragmentSource]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`Shader: ${gl.getShaderInfoLog(shader)}`);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`Shader: ${gl.getProgramInfoLog(program)}`);
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, 'uQuads'), 0);
    gl.uniform1i(gl.getUniformLocation(program, 'uTiles'), 1);
    const at = (name: string) => gl.getUniformLocation(program, name);
    return { program, matrix: at('uMatrix'), origin: at('uOrigin'), scale: at('uScale'), base: at('uBase') };
  }

  setTextures(layers: Layers): void {
    const { gl } = this;
    if (this.#textures) gl.deleteTexture(this.#textures);
    this.#textures = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.#textures);
    const levels = mipmaps(layers);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels.length, gl.RGBA8, TILE_PIXELS, TILE_PIXELS, Layer.count);
    levels.forEach((pixels, level) => {
      const size = TILE_PIXELS >> level;
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, 0, size, size, Layer.count, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    });
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
    // No anisotropic filtering: with it, some drivers also smooth textures seen from close by.
  }

  clear(): void {
    for (const page of this.#pages) this.gl.deleteTexture(page.texture);
    this.#pages = [];
    this.#tiles.clear();
    this.#coarser = 0;
  }

  /** Bytes of quads on the graphics card. */
  get memory(): number {
    return this.#pages.reduce((sum, p) => sum + p.rows * PAGE_WIDTH * 8, 0);
  }

  addRegion(x: number, z: number, level: number, mesh: Mesh, surroundings: boolean): void {
    const { page, start } = this.#store(mesh.quads);
    for (let i = 0; i < 64; i++) {
      const info = i * TILE_INFO;
      const empty = mesh.tiles[info] === mesh.tiles[info + Group.count];
      const tx = x * 8 + (i & 7);
      const tz = z * 8 + (i >> 3);
      const key = `${tx},${tz}`;
      let tile = this.#tiles.get(key);
      if (!tile) {
        if (empty) continue;
        tile = { x: tx * TILE, z: tz * TILE, low: 256, high: 0, levels: [], surroundings };
        this.#tiles.set(key, tile);
      }
      tile.low = Math.min(tile.low, mesh.tiles[info + Group.count + 1]!);
      tile.high = Math.max(tile.high, mesh.tiles[info + Group.count + 2]!);
      tile.levels[level] = { page, start, tiles: mesh.tiles, info };
    }
  }

  /** Uploads quads into the first page with enough free rows. */
  #store(quads: Uint32Array): { page: Page; start: number } {
    const { gl } = this;
    const slots = quads.length / 2;
    const rows = Math.max(1, Math.ceil(slots / PAGE_WIDTH));
    gl.activeTexture(gl.TEXTURE0);
    let page = this.#pages.find((p) => p.usedRows + rows <= p.rows);
    if (!page) {
      page = { texture: gl.createTexture(), rows: Math.max(PAGE_ROWS, rows), usedRows: 0 };
      gl.bindTexture(gl.TEXTURE_2D, page.texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RG32UI, PAGE_WIDTH, page.rows);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      this.#pages.push(page);
    }
    gl.bindTexture(gl.TEXTURE_2D, page.texture);
    const full = Math.floor(slots / PAGE_WIDTH);
    if (full > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, page.usedRows, PAGE_WIDTH, full, gl.RG_INTEGER, gl.UNSIGNED_INT, quads);
    const rest = slots - full * PAGE_WIDTH;
    if (rest > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, page.usedRows + full, rest, 1, gl.RG_INTEGER, gl.UNSIGNED_INT, quads, full * PAGE_WIDTH * 2);
    const start = page.usedRows * PAGE_WIDTH;
    page.usedRows += rows;
    return { page, start };
  }

  draw(camera: Camera): FrameStats {
    const { gl } = this;
    const eye = camera.eye();
    const { forward } = camera.axes();
    const stats: FrameStats = { quads: 0, draws: 0, tiles: 0, levels: [0, 0, 0] };

    const inView: { tile: Tile; distance: number }[] = [];
    const planes = frustum(camera.matrix(0.1));
    let nearest = Infinity;
    for (const tile of this.#tiles.values()) {
      if (tile.surroundings && !this.showSurroundings) continue;
      const box = [tile.x, tile.low, tile.z, tile.x + TILE, tile.high, tile.z + TILE] as const;
      if (planes.some(([a, b, c, d]) => a * (a > 0 ? box[3] : box[0]) + b * (b > 0 ? box[4] : box[1]) + c * (c > 0 ? box[5] : box[2]) + d < 0)) continue;
      const gap = (e: number, lo: number, hi: number) => Math.max(lo - e, 0, e - hi);
      const distance = Math.hypot(gap(eye[0], box[0], box[3]), gap(eye[1], box[1], box[4]), gap(eye[2], box[2], box[5]));
      nearest = Math.min(nearest, distance);
      inView.push({ tile, distance });
    }
    inView.sort((a, b) => a.distance - b.distance);

    // Sides that face away from the camera are never visible.
    const faces = (tile: Tile, side: number): boolean => {
      const e = 1e-6; // straight down is not exactly 0 in the other directions
      if (camera.flat) return [forward[1] > e, forward[1] < -e, forward[2] > e, forward[2] < -e, forward[0] > e, forward[0] < -e][side]!;
      return [eye[1] < tile.high, eye[1] > tile.low, eye[2] < tile.z + TILE, eye[2] > tile.z, eye[0] < tile.x + TILE, eye[0] > tile.x][side]!;
    };

    const levelOf = ({ tile, distance }: (typeof inView)[number], steps: number): number => {
      const pixels = camera.blockPixels(distance) / COARSER_STEP ** steps;
      let level = pixels >= 1 ? 0 : pixels >= 0.45 ? 1 : 2;
      // While loading, whatever detail has already arrived will do.
      while (level < 2 && !tile.levels[level]) level++;
      while (level > 0 && !tile.levels[level]) level--;
      return level;
    };
    const cost = (steps: number): number => {
      let quads = 0;
      for (const item of inView) {
        const level = levelOf(item, steps);
        const mesh = item.tile.levels[level];
        if (!mesh) continue;
        const size = (from: number, to: number) => mesh.tiles[mesh.info + to]! - mesh.tiles[mesh.info + from]!;
        for (let s = 0; s < 6; s++) if (faces(item.tile, s)) quads += size(Group.Opaque + s, Group.Opaque + s + 1) + size(Group.Cutout + s, Group.Cutout + s + 1);
        quads += size(Group.CutoutInner, Group.Model) + size(Group.Model, Group.count) / 2;
      }
      return quads;
    };
    // The detail follows from what is in view now, never from how the last frame went: that would make it swing
    // back and forth. Getting finer again needs some room to spare, so that small movements do not switch it.
    while (this.#coarser < MOST_STEPS && cost(this.#coarser) > this.quadBudget) this.#coarser++;
    while (this.#coarser > 0 && cost(this.#coarser - 1) < this.quadBudget * 0.8) this.#coarser--;

    const visible: { tile: Tile; mesh: TileMesh; level: number }[] = [];
    for (const item of inView) {
      const level = levelOf(item, this.#coarser);
      const mesh = item.tile.levels[level];
      if (mesh) visible.push({ tile: item.tile, mesh, level });
    }

    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(...SKY, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    // The further away the nearest thing is, the more precise the depth of everything else gets.
    const matrix = camera.matrix(Math.max(0.1, Math.min(50, nearest * 0.5)));

    let boundPage: Page | null = null;
    const pass = (program: Program, order: typeof visible, run: (item: (typeof visible)[number], range: (from: number, to: number) => void) => void, slotsPerQuad = 1) => {
      gl.useProgram(program.program);
      gl.uniformMatrix4fv(program.matrix, false, matrix);
      for (const item of order) {
        const { mesh, tile, level } = item;
        let placed = false;
        run(item, (fromGroup, toGroup) => {
          const from = mesh.tiles[mesh.info + fromGroup]!;
          const count = (mesh.tiles[mesh.info + toGroup]! - from) / slotsPerQuad;
          if (count === 0) return;
          if (mesh.page !== boundPage) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, mesh.page.texture);
            boundPage = mesh.page;
          }
          if (!placed) {
            gl.uniform3f(program.origin, tile.x, 0, tile.z);
            gl.uniform1f(program.scale, 1 << level);
            placed = true;
          }
          for (let done = 0; done < count; done += MAX_QUADS_PER_DRAW) {
            const n = Math.min(MAX_QUADS_PER_DRAW, count - done);
            gl.uniform1i(program.base, mesh.start + from + done * slotsPerQuad);
            gl.drawElements(gl.TRIANGLES, n * 6, gl.UNSIGNED_INT, 0);
            stats.draws++;
          }
          stats.quads += count;
        });
      }
    };
    /** Draws the six sides starting at a group, in as few calls as possible. */
    const sides = (first: number) => (item: (typeof visible)[number], range: (from: number, to: number) => void) => {
      for (let s = 0; s < 6; s++) {
        if (!faces(item.tile, s)) continue;
        let end = s + 1;
        while (end < 6 && faces(item.tile, end)) end++;
        range(first + s, first + end);
        s = end;
      }
    };

    gl.disable(gl.BLEND);
    pass(this.#programs.opaque, visible, sides(Group.Opaque));
    const close = visible.filter((v) => v.level === 0);
    pass(this.#programs.cutout, close, (item, range) => {
      sides(Group.Cutout)(item, range);
      range(Group.CutoutInner, Group.CutoutInner + 1);
    });
    pass(this.#programs.model, close, (_, range) => range(Group.Model, Group.Model + 1), 2);
    gl.enable(gl.BLEND);
    pass(this.#programs.translucent, visible.toReversed(), (_, range) => range(Group.Translucent, Group.Translucent + 1));

    for (const v of visible) stats.levels[v.level]!++;
    stats.tiles = visible.length;
    return stats;
  }
}

/** The six planes around the visible space, as a, b, c, d with a*x + b*y + c*z + d >= 0 inside. */
function frustum(m: Float32Array): [number, number, number, number][] {
  const row = (r: number) => [m[r]!, m[4 + r]!, m[8 + r]!, m[12 + r]!];
  const w = row(3);
  return [0, 1, 2].flatMap((r) => [1, -1].map((sign) => row(r).map((v, i) => w[i]! + sign * v) as [number, number, number, number]));
}

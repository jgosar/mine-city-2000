// The three views. All angles are in radians; yaw 0 looks north (z-), a quarter turn further looks east (x+).

export type View = '3d' | 'isometric' | 'top';
export type Vec3 = [number, number, number];
export type Mat4 = Float32Array;

const PITCH = { isometric: Math.PI / 6, top: Math.PI / 2 } as const; // SimCity's 2:1 tiles are seen from 30 degrees up
/**
 * The buildings are made from SimCity's pictures, one block for every pixel, also upwards. A tile is 32 pixels wide
 * there and 16 x 16 blocks here, 16 * sqrt(2) from corner to corner, so a block is sqrt(2) pixels of that picture.
 * Seen from 30 degrees up, a block of height would then be sqrt(2) * cos(30) pixels. The isometric view lowers
 * heights to make that one pixel again, which gives sqrt(2 / 3).
 */
const ISOMETRIC_HEIGHT = 1 / (Math.SQRT2 * Math.cos(PITCH.isometric));
const NORTH_WEST = -Math.PI / 4;
const FIELD_OF_VIEW = 70 * Math.PI / 180;

function multiply(a: Mat4, b: Mat4): Mat4 {
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    for (let k = 0; k < 4; k++) m[c * 4 + r]! += a[k * 4 + r]! * b[c * 4 + k]!;
  }
  return m;
}

export class Camera {
  view: View = 'isometric';
  /** The eye, in the 3D view. */
  position: Vec3 = [1024, 300, 1500];
  yaw = NORTH_WEST;
  /** Positive looks down. */
  pitch = 0.5;
  /** What the flat views are centred on. */
  target: Vec3 = [1024, 40, 1024];
  /** Screen pixels per block in the flat views. */
  zoom = 0.5;
  /** Quarter turns of the isometric view. */
  turn = 0;
  width = 1;
  height = 1;

  get flat(): boolean {
    return this.view !== '3d';
  }

  #angles(): { yaw: number; pitch: number } {
    if (this.view === '3d') return { yaw: this.yaw, pitch: this.pitch };
    if (this.view === 'top') return { yaw: 0, pitch: PITCH.top };
    return { yaw: NORTH_WEST + this.turn * Math.PI / 2, pitch: PITCH.isometric };
  }

  /** How high a block is drawn, compared to its width. */
  get #heightScale(): number {
    return this.view === 'isometric' ? ISOMETRIC_HEIGHT : 1;
  }

  /** The direction, in blocks, of everything that is drawn at the same place of a flat view. */
  #sight(): Vec3 {
    const { forward } = this.axes();
    return [forward[0], forward[1] / this.#heightScale, forward[2]];
  }

  /** Unit vectors of the screen's axes and the viewing direction. */
  axes(): { right: Vec3; up: Vec3; forward: Vec3 } {
    const { yaw, pitch } = this.#angles();
    const [sy, cy, sp, cp] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
    return { right: [cy, 0, sy], up: [sy * sp, cp, -cy * sp], forward: [sy * cp, -sp, -cy * cp] };
  }

  /** The eye; for the flat views a point far enough back to be outside of the city. */
  eye(): Vec3 {
    if (!this.flat) return this.position;
    const sight = this.#sight();
    return [0, 1, 2].map((i) => this.target[i]! - sight[i]! * 4000) as Vec3;
  }

  /** Screen pixels covered by one block at a distance. */
  blockPixels(distance: number): number {
    return this.flat ? this.zoom : this.height / (2 * Math.tan(FIELD_OF_VIEW / 2)) / Math.max(distance, 0.1);
  }

  matrix(near: number): Mat4 {
    const { right, up, forward } = this.axes();
    for (const axis of [right, up, forward]) axis[1] *= this.#heightScale;
    const e = this.eye();
    const dot = (a: Vec3) => a[0] * e[0] + a[1] * e[1] + a[2] * e[2];
    const look = new Float32Array([
      right[0], up[0], -forward[0], 0, right[1], up[1], -forward[1], 0, right[2], up[2], -forward[2], 0,
      -dot(right), -dot(up), dot(forward), 1,
    ]);
    const p = new Float32Array(16);
    if (this.flat) {
      const far = 8000;
      p[0] = 2 * this.zoom / this.width;
      p[5] = 2 * this.zoom / this.height;
      p[10] = -2 / far;
      p[14] = -1;
      p[15] = 1;
    } else {
      const far = 6000;
      const f = 1 / Math.tan(FIELD_OF_VIEW / 2);
      p[0] = f * this.height / this.width;
      p[5] = f;
      p[10] = (far + near) / (near - far);
      p[11] = -1;
      p[14] = 2 * far * near / (near - far);
    }
    return multiply(p, look);
  }

  /** Moves a flat view by screen pixels, keeping the target at its height. */
  pan(dx: number, dy: number): void {
    const { right, up } = this.axes();
    const alongGround = Math.hypot(up[0], up[2]);
    const [ux, uz] = [up[0] / alongGround, up[2] / alongGround];
    this.target[0] += (-dx * right[0] + dy * ux / alongGround) / this.zoom;
    this.target[2] += (-dx * right[2] + dy * uz / alongGround) / this.zoom;
  }

  /** Zooms a flat view, keeping the point under the cursor (pixels from the centre) in place. */
  zoomAt(factor: number, x: number, y: number): void {
    const before = this.zoom;
    this.zoom = Math.min(64, Math.max(0.1, before * factor));
    const shift = 1 - this.zoom / before;
    this.pan(x * shift, y * shift);
  }

  turnLeft(quarters: number): void {
    this.turn = (this.turn + quarters + 4) % 4;
  }

  // Moving the 3D view by touch: around, along and towards a place that stays where it is on the screen.

  /** Moves over the ground so that the place goes along with a finger, by screen pixels. */
  slide(place: Vec3, dx: number, dy: number): void {
    const { forward, right } = this.axes();
    const depth = [0, 1, 2].reduce((sum, i) => sum + (place[i]! - this.position[i]!) * forward[i]!, 0);
    const pixels = this.blockPixels(Math.max(5, depth));
    // Close to the horizon a pixel is a long way; the limit keeps the speed bearable.
    const ahead = dy / pixels / Math.max(0.3, Math.sin(this.pitch));
    const aside = -dx / pixels;
    this.position[0] += right[0] * aside + Math.sin(this.yaw) * ahead;
    this.position[2] += right[2] * aside - Math.cos(this.yaw) * ahead;
  }

  /** Divides the distance to a place. */
  approach(place: Vec3, factor: number): void {
    const away = [0, 1, 2].map((i) => this.position[i]! - place[i]!) as Vec3;
    const distance = Math.hypot(...away);
    if (distance < 0.01) return;
    const scale = Math.min(3500, Math.max(8, distance / factor)) / distance;
    this.position = [0, 1, 2].map((i) => place[i]! + away[i]! * scale) as Vec3;
  }

  /** Turns around a place. The tilt stays between nearly level and straight down. */
  orbit(place: Vec3, yaw: number, pitch: number): void {
    const before = this.axes();
    const away = [0, 1, 2].map((i) => this.position[i]! - place[i]!) as Vec3;
    const along = ([before.right, before.up, before.forward] as const).map((axis) => axis[0] * away[0] + axis[1] * away[1] + axis[2] * away[2]);
    this.yaw += yaw;
    this.pitch = Math.min(1.55, Math.max(0.1, this.pitch + pitch));
    const { right, up, forward } = this.axes();
    this.position = [0, 1, 2].map((i) => place[i]! + right[i]! * along[0]! + up[i]! * along[1]! + forward[i]! * along[2]!) as Vec3;
  }

  /** A swipe must not lose the city, which is 2048 blocks wide. */
  stayNear(): void {
    const [p, margin] = this.flat ? [this.target, 0] : [this.position, 1500];
    for (const i of [0, 2] as const) p[i] = Math.min(2048 + margin, Math.max(-margin, p[i]));
  }

  /**
   * Changes the view while keeping what is in the middle of the screen, and roughly its size.
   * heightAt gives the height of the ground or roof at a place.
   */
  switchTo(view: View, heightAt: (x: number, z: number) => number): void {
    if (view === this.view) return;
    if (!this.flat) {
      const hit = this.lookingAt(heightAt) ?? this.ahead(200);
      const distance = Math.hypot(...[0, 1, 2].map((i) => hit[i]! - this.position[i]!));
      this.zoom = Math.min(64, Math.max(0.1, this.blockPixels(distance)));
      this.target = hit;
      this.turn = Math.round((this.yaw - NORTH_WEST) / (Math.PI / 2)) & 3;
      this.view = view;
      return;
    }
    // From here on the target must be on a surface, or the other view would show something else.
    this.target = this.lookingAt(heightAt) ?? this.target;
    const wasTop = this.view === 'top';
    this.view = view;
    if (view !== '3d') return;
    this.yaw = NORTH_WEST + this.turn * Math.PI / 2;
    this.pitch = wasTop ? 1.1 : 0.6;
    const distance = Math.min(2500, this.height / (2 * Math.tan(FIELD_OF_VIEW / 2)) / this.zoom);
    const { forward } = this.axes();
    this.position = [0, 1, 2].map((i) => this.target[i]! - forward[i]! * distance) as Vec3;
  }

  ahead(distance: number): Vec3 {
    const { forward } = this.axes();
    return [0, 1, 2].map((i) => this.position[i]! + forward[i]! * distance) as Vec3;
  }

  /**
   * The first surface in the middle of the screen, or null if there is none. In the 3D view also at another place,
   * in pixels from the middle.
   */
  lookingAt(heightAt: (x: number, z: number) => number, x = 0, y = 0): Vec3 | null {
    const e = this.eye();
    let forward = this.#sight();
    if (!this.flat && (x || y)) {
      const { right, up } = this.axes();
      const [a, b] = [x / this.blockPixels(1), y / this.blockPixels(1)];
      const length = Math.hypot(1, a, b);
      forward = [0, 1, 2].map((i) => (forward[i]! + right[i]! * a - up[i]! * b) / length) as Vec3;
    }
    const limit = this.flat ? 8000 : 3000;
    for (let t = 0; t < limit; t += 2) {
      const p = [0, 1, 2].map((i) => e[i]! + forward[i]! * t) as Vec3;
      if (p[1] <= 256 && p[1] <= heightAt(p[0], p[2])) return p;
    }
    return null;
  }
}

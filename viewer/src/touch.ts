// Fingers on the city, as in map apps: one moves it, two zoom, twist and tilt, a double tap comes closer.
// Positions are canvas pixels from the middle of the screen, y down; times are in milliseconds.
import type { Camera, Vec3 } from './camera.ts';

interface Point { x: number; y: number }
interface Finger extends Point { startX: number; startY: number }

const TAP_TIME = 300;
const GLIDE_DECAY = 4; // per second
const QUARTER = Math.PI / 2;
/** A pinch is never quite straight, so the 3D view starts to rotate only after this much of a twist. */
const TWIST_START = 0.2;

export class TouchControls {
  /** Canvas pixels per CSS pixel: distances that a finger has to travel depend on it. */
  ratio = 1;
  #camera: Camera;
  #heightAt: (x: number, z: number) => number;
  #fingers = new Map<number, Finger>();
  /** The place in the 3D view that stays under the fingers. */
  #pivot: Vec3 = [0, 0, 0];
  #trail: (Point & { time: number })[] = [];
  #glide: Point | null = null;
  /** What two fingers do in the 3D view; not known until they have moved a little. */
  #pair: 'unknown' | 'tilt' | 'free' = 'unknown';
  #twist = 0;
  #twisting = false;
  /** The fingers on the screen have moved, or there were two: lifting them is not a tap. */
  #dragged = false;
  #downAt = 0;
  #lastTap: (Point & { time: number }) | null = null;
  /** A double tap comes closer smoothly: what is left of it, as a logarithm. */
  #closer = 0;
  #closerAt: Point = { x: 0, y: 0 };

  constructor(camera: Camera, heightAt: (x: number, z: number) => number) {
    this.#camera = camera;
    this.#heightAt = heightAt;
  }

  down(id: number, x: number, y: number, time: number): void {
    this.#glide = null;
    this.#closer = 0;
    if (this.#fingers.size === 0) {
      this.#dragged = false;
      this.#downAt = time;
    } else this.#dragged = true;
    if (this.#fingers.size >= 2) return;
    this.#fingers.set(id, { x, y, startX: x, startY: y });
    this.#begin();
  }

  /** The fingers on the screen have changed. */
  #begin(): void {
    const points = [...this.#fingers.values()];
    for (const f of points) [f.startX, f.startY] = [f.x, f.y];
    this.#trail = [];
    this.#pair = this.#camera.flat ? 'free' : 'unknown';
    this.#twist = 0;
    this.#twisting = false;
    if (points.length === 0) return;
    const x = points.reduce((sum, f) => sum + f.x, 0) / points.length;
    const y = points.reduce((sum, f) => sum + f.y, 0) / points.length;
    this.#take(x, y);
  }

  #take(x: number, y: number): void {
    if (!this.#camera.flat) this.#pivot = this.#camera.lookingAt(this.#heightAt, x, y) ?? this.#camera.ahead(300);
  }

  move(id: number, x: number, y: number, time: number): void {
    const finger = this.#fingers.get(id);
    if (!finger) return;
    if (this.#fingers.size === 1) {
      if (!this.#dragged && Math.hypot(x - finger.startX, y - finger.startY) < 8 * this.ratio) return;
      this.#dragged = true;
      this.#slide(x - finger.x, y - finger.y);
      [finger.x, finger.y] = [x, y];
      this.#trail.push({ x, y, time });
      while (time - this.#trail[0]!.time > 100) this.#trail.shift();
      return;
    }
    const other = [...this.#fingers.values()].find((f) => f !== finger)!;
    const [oldX, oldY] = [finger.x, finger.y];
    [finger.x, finger.y] = [x, y];
    if (this.#pair === 'unknown') return this.#decide(finger, other);
    if (this.#pair === 'tilt') return this.#camera.orbit(this.#pivot, 0, (y - oldY) / 2 * 0.005 / this.ratio);

    const shortest = 20 * this.ratio;
    const factor = Math.max(shortest, Math.hypot(x - other.x, y - other.y)) / Math.max(shortest, Math.hypot(oldX - other.x, oldY - other.y));
    let twist = Math.atan2(y - other.y, x - other.x) - Math.atan2(oldY - other.y, oldX - other.x);
    if (twist > Math.PI) twist -= 2 * Math.PI;
    if (twist < -Math.PI) twist += 2 * Math.PI;
    this.#slide((x - oldX) / 2, (y - oldY) / 2);
    this.#zoom(factor, (x + other.x) / 2, (y + other.y) / 2);
    this.#twist += twist;
    if (this.#camera.view === 'isometric') {
      // Only four directions: over to the next one when it is nearer than the present one.
      while (Math.abs(this.#twist) > QUARTER / 2) {
        const way = Math.sign(this.#twist);
        this.#camera.turnLeft(-way);
        this.#twist -= way * QUARTER;
      }
    } else if (!this.#camera.flat) {
      if (this.#twisting) this.#camera.orbit(this.#pivot, -twist, 0);
      else this.#twisting = Math.abs(this.#twist) > TWIST_START;
    }
  }

  /** Two fingers that go up or down together tilt the view; anything else moves, zooms and rotates it. */
  #decide(a: Finger, b: Finger): void {
    const [ax, ay, bx, by] = [a.x - a.startX, a.y - a.startY, b.x - b.startX, b.y - b.startY].map((v) => v / this.ratio) as [number, number, number, number];
    const [first, second] = [Math.hypot(ax, ay), Math.hypot(bx, by)];
    // The fingers report one after the other, so wait for the slower one.
    if (Math.min(first, second) < 6 && Math.max(first, second) < 24) return;
    const together = ay * by > 0 && Math.min(first, second) >= 6;
    this.#pair = together && Math.abs(ay) > 1.5 * Math.abs(ax) && Math.abs(by) > 1.5 * Math.abs(bx) ? 'tilt' : 'free';
  }

  up(id: number, time: number): void {
    const finger = this.#fingers.get(id);
    if (!finger) return;
    this.#fingers.delete(id);
    if (this.#fingers.size > 0) return this.#begin();
    if (!this.#dragged) {
      if (time - this.#downAt < TAP_TIME) this.#tap(finger, time);
      return;
    }
    this.#lastTap = null;
    const [from, to] = [this.#trail[0], this.#trail.at(-1)];
    if (!from || !to || to.time - from.time < 10 || time - to.time > 50) return;
    const seconds = (to.time - from.time) / 1000;
    const speed = { x: (to.x - from.x) / seconds, y: (to.y - from.y) / seconds };
    if (Math.hypot(speed.x, speed.y) > 100 * this.ratio) this.#glide = speed;
  }

  #tap({ x, y }: Point, time: number): void {
    const last = this.#lastTap;
    this.#lastTap = { x, y, time };
    if (!last || time - last.time > 2 * TAP_TIME || Math.hypot(x - last.x, y - last.y) > 40 * this.ratio) return;
    this.#lastTap = null;
    this.#take(x, y);
    this.#closer = Math.LN2;
    this.#closerAt = { x, y };
  }

  /** Forgets the fingers and stops all movement, for example when the view changes. */
  cancel(): void {
    this.#fingers.clear();
    this.#glide = this.#lastTap = null;
    this.#closer = 0;
  }

  /** Continues what goes on without fingers. Returns whether the picture will change again by itself. */
  update(seconds: number): boolean {
    if (this.#glide) {
      this.#slide(this.#glide.x * seconds, this.#glide.y * seconds);
      const slower = Math.exp(-GLIDE_DECAY * seconds);
      this.#glide.x *= slower;
      this.#glide.y *= slower;
      if (Math.hypot(this.#glide.x, this.#glide.y) < 15 * this.ratio) this.#glide = null;
    }
    if (this.#closer > 0) {
      const part = Math.min(this.#closer, seconds * Math.LN2 / 0.2);
      this.#closer -= part;
      this.#zoom(Math.exp(part), this.#closerAt.x, this.#closerAt.y);
    }
    return this.#glide !== null || this.#closer > 0;
  }

  #slide(dx: number, dy: number): void {
    if (this.#camera.flat) this.#camera.pan(dx, dy);
    else this.#camera.slide(this.#pivot, dx, dy);
    this.#camera.stayNear();
  }

  #zoom(factor: number, x: number, y: number): void {
    if (this.#camera.flat) this.#camera.zoomAt(factor, x, y);
    else this.#camera.approach(this.#pivot, factor);
  }
}

// A person on foot, with sizes and speeds close to Minecraft's. Lengths in blocks, times in seconds.
import { boxesIn } from './collision.ts';
import type { Box, StateAt } from './collision.ts';

export const EYE = 1.62;
const HALF_WIDTH = 0.3;
const TALL = 1.8;
const STEP = 0.5; // walked up without jumping: slabs and stairs
const GRAVITY = 32;
const JUMP = 9; // reaches 1.27 blocks high
const FASTEST_FALL = 78;
const WALK = 4.3;
const RUN = 12; // twice Minecraft's, a city is large
const LONGEST_MOVE = 1 / 120;
/** Kept between the walker and any block, so that rounding never puts one into the other. */
const GAP = 1e-4;

export interface Steering {
  /** -1..1 each: forwards and to the right. */
  ahead: number;
  aside: number;
  jump: boolean;
  run: boolean;
}

export class Walker {
  /** The middle of the feet. */
  x: number;
  y: number;
  z: number;
  onGround = false;
  #falling = 0; // upwards is positive
  /** The eye follows a step with a short delay, otherwise stairs would shake the picture. */
  #lag = 0;
  #stateAt: StateAt;

  constructor(x: number, y: number, z: number, stateAt: StateAt) {
    [this.x, this.y, this.z] = [x, y, z];
    this.#stateAt = stateAt;
  }

  get eye(): [number, number, number] {
    return [this.x, this.y + EYE - this.#lag, this.z];
  }

  #body(): Box {
    return [this.x - HALF_WIDTH, this.y, this.z - HALF_WIDTH, this.x + HALF_WIDTH, this.y + TALL, this.z + HALF_WIDTH];
  }

  /** Puts the walker on the first floor below; out of the blocks first, if it is inside of some. */
  land(): void {
    const stuck = () => {
      const b = this.#body();
      return boxesIn(b, this.#stateAt).some((o) => o[0] < b[3] && o[3] > b[0] && o[1] < b[4] && o[4] > b[1] && o[2] < b[5] && o[5] > b[2]);
    };
    while (this.y < 256 && stuck()) this.y = Math.floor(this.y) + 1;
    while (this.y > 0 && !this.#inWater() && this.#move(0, -1, 0)[1] <= -1 + GAP);
    this.#falling = 0;
    this.#lag = 0;
    this.onGround = true;
  }

  #idAt(dy: number): number {
    return this.#stateAt(Math.floor(this.x), Math.floor(this.y + dy), Math.floor(this.z)) >> 4;
  }

  #inWater(): boolean {
    const id = this.#idAt(0.4);
    return id === 8 || id === 9;
  }

  /** Moves as far as the blocks allow, first up or down, then sideways. Returns the distances covered. */
  #move(dx: number, dy: number, dz: number): [number, number, number] {
    const b = this.#body();
    const boxes = boxesIn([
      b[0] + Math.min(dx, 0) - GAP, b[1] + Math.min(dy, 0) - GAP, b[2] + Math.min(dz, 0) - GAP,
      b[3] + Math.max(dx, 0) + GAP, b[4] + Math.max(dy, 0) + GAP, b[5] + Math.max(dz, 0) + GAP,
    ], this.#stateAt);
    const body = [...b];
    const done: [number, number, number] = [0, 0, 0];
    for (const [axis, wanted] of [[1, dy], [0, dx], [2, dz]] as const) {
      const [p, q] = [(axis + 1) % 3, (axis + 2) % 3];
      let d = wanted;
      for (const o of boxes) {
        if (o[p]! >= body[p + 3]! || o[p + 3]! <= body[p]! || o[q]! >= body[q + 3]! || o[q + 3]! <= body[q]!) continue;
        // Only blocks that are ahead: one that the walker is inside of must not hold it.
        if (d > 0 && o[axis]! >= body[axis + 3]!) d = Math.min(d, Math.max(0, o[axis]! - body[axis + 3]! - GAP));
        if (d < 0 && o[axis + 3]! <= body[axis]!) d = Math.max(d, Math.min(0, o[axis + 3]! - body[axis]! + GAP));
      }
      body[axis]! += d;
      body[axis + 3]! += d;
      done[axis] = d;
    }
    this.x += done[0];
    this.y += done[1];
    this.z += done[2];
    return done;
  }

  /** Lets time pass. Returns whether the picture will go on changing without any further input. */
  update(seconds: number, yaw: number, steering: Steering): boolean {
    for (let left = seconds; left > 1e-9; left -= LONGEST_MOVE) this.#step(Math.min(left, LONGEST_MOVE), yaw, steering);
    return !this.onGround || this.#lag !== 0;
  }

  #step(t: number, yaw: number, { ahead, aside, jump, run }: Steering): void {
    const water = this.#inWater();
    const feet = this.#idAt(0);
    const climbing = feet === 65 || feet === 106; // ladder, vine
    const length = Math.max(1, Math.hypot(ahead, aside));
    const speed = (water ? 0.6 : 1) * (run ? RUN : WALK) * t / length;
    const dx = (Math.sin(yaw) * ahead + Math.cos(yaw) * aside) * speed;
    const dz = (-Math.cos(yaw) * ahead + Math.sin(yaw) * aside) * speed;

    if (water) this.#falling = jump ? 3 : Math.max(-2, this.#falling - 6 * t);
    else if (jump && this.onGround) this.#falling = JUMP;
    else this.#falling = Math.max(-FASTEST_FALL, this.#falling - GRAVITY * t);
    if (climbing) this.#falling = jump ? 3 : Math.max(-3, this.#falling);

    const wasOnGround = this.onGround;
    const from = [this.x, this.y, this.z] as const;
    const fall = this.#falling * t;
    const done = this.#move(dx, fall, dz);
    this.onGround = fall < 0 && done[1] > fall;
    if (done[1] !== fall) this.#falling = 0;

    const blocked = done[0] !== dx || done[2] !== dz;
    if (blocked && climbing) this.#falling = 3;
    else if (blocked && water) this.#falling = 6; // onto the bank
    else if (blocked && wasOnGround && this.onGround) {
      // Again from half a block higher; that counts if it gets further.
      const flat = [this.x, this.y, this.z] as const;
      [this.x, this.y, this.z] = from;
      const up = this.#move(0, STEP + 2 * GAP, 0)[1];
      const over = this.#move(dx, 0, dz);
      this.#move(0, -up, 0);
      if (Math.hypot(over[0], over[2]) > Math.hypot(done[0], done[2]) + 1e-9) this.#lag += this.y - flat[1];
      else [this.x, this.y, this.z] = flat;
    }

    this.#lag *= Math.exp(-15 * t);
    if (Math.abs(this.#lag) < 0.002) this.#lag = 0;
  }
}

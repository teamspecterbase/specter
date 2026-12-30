// @ts-nocheck
/**
 * Coming to a stop on the spot.
 *
 * A live body needs time to stop: the motion already on its way has to play out, and then the
 * legs slow down over a step or two. Told to stop when it arrives, it always runs past. So it is
 * told early, by the distance it is known to need, and the ground it covers meanwhile is fitted
 * to the ground that is left. How long stopping takes depends on the model and the computer, so
 * every stop teaches the next one.
 */

export type Pace = 'walk' | 'run';

/** Below this the feet only shift about (meters per second). */
export const STANDING_SPEED = 0.22;
const GIVE_UP_SECONDS = 2.5;
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v));

export class WalkStop {
  /** Seconds of its speed at the time that a body still travels after being told to stop. */
  private need: Record<Pace, number> = { walk: 0.55, run: 0.65 };
  private pace: Pace = 'walk';
  private speed = 0;
  /** The speed without the ups and downs of each step. */
  private cruise = 0;
  private gone = 0;
  private since = 0;
  private still = 0;
  /** The body was told to stop and its legs have not finished. */
  stopping = false;

  private even(speed: number): number { return Math.abs(speed - this.cruise) < this.cruise * 0.3 ? this.cruise : speed; }
  distance(pace: Pace, speed: number): number { return this.even(speed) * this.need[pace]; }

  /** Is it time to say stop, with `left` meters to go? */
  due(pace: Pace, speed: number, left: number): boolean {
    return !this.stopping && speed > STANDING_SPEED && left <= this.distance(pace, speed);
  }

  begin(pace: Pace, speed: number): void {
    Object.assign(this, { pace, speed: this.even(speed), gone: 0, since: 0, still: 0, stopping: true });
  }

  cancel(): void { this.stopping = false; }

  /** Once per frame. `speed` is how fast the legs are going now. */
  track(dt: number, speed: number): void {
    this.cruise += (speed - this.cruise) * (1 - Math.exp(-dt * 3));
    if (!this.stopping) return;
    this.since += dt;
    this.gone += speed * dt;
    this.still = speed < STANDING_SPEED ? this.still + dt : 0;
    const settled = this.still > 0.12;
    if (!settled && this.since < GIVE_UP_SECONDS) return;
    this.stopping = false;
    if (settled && this.speed > 0.5) {
      // A touch less than it took: arriving with half a step to spare looks better than falling short.
      const took = clamp((this.gone / this.speed) * 0.95, 0.15, 1.6);
      this.need[this.pace] += (took - this.need[this.pace]) * 0.5;
    }
  }

  /** How far to move this frame, with `left` meters to go. Never past the spot. */
  step(dt: number, speed: number, left: number): number {
    // What the legs will still cover, as far as is known; at least what they do in a moment.
    const ahead = Math.max(this.speed * this.need[this.pace] - this.gone, speed * 0.15, 0.02);
    // Longer or shorter steps than the legs make, but not so much that the feet visibly slide.
    let step = speed * dt * clamp(left / ahead, 0.4, 1.5);
    // The legs are done and a little is left: ease over the last of it.
    if (!this.stopping || speed < STANDING_SPEED) step = Math.max(step, clamp(left * 4, 0.12, 0.7) * dt);
    // Out of room before out of steps: slow down hard rather than run past.
    return Math.min(step, left * (1 - Math.exp(-dt * 9)) + 0.05 * dt, left);
  }
}

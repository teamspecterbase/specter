import { promptForMotion, promptForState } from './motion-stream.js';

/**
 * Decides the one thing a live body is doing.
 *
 * Speech, thinking, greetings and requests all want the body, often within the same second.
 * Sent straight to the motion model they cut each other off, and a body that keeps starting
 * over looks slow and broken. So requested actions play through, in order; everything else is
 * a mood that shows only when nothing was asked for, and never flickers.
 */

export interface BodyAction {
  prompt: string;
  /** Shown to the rest of the app as the current animation. */
  state: string;
  seconds: number;
  onStart?: () => void;
  onEnd?: () => void;
}

/** Roughly how long a new prompt takes to show in the body. */
const LATENCY_MS = 300;
/** Requests this close together are one sequence ("wave and nod"), not a change of mind. */
const SAME_REQUEST_MS = 1_500;
const MOOD_MIN_MS = 2_500;
const MAX_WAITING = 4;

/** Over within one window of motion; held longer, the model would do them again. */
const ONCE = /\b(jump|hop|nod|shrug|bow|clap once|shake)/i;
const LONG = /danc|macarena|breakdanc|twerk|hiphop|samba|salsa/i;

export function secondsFor(state: string): number {
  if (LONG.test(state)) return 20;
  return ONCE.test(state) ? 1.6 : 3.5;
}

export class BodyDirector {
  private action: BodyAction | null = null;
  private actionStarted = 0;
  private waiting: BodyAction[] = [];
  private mood = 'idle';
  private shownMood = '';
  private moodSince = -Infinity;
  private walking = false;
  private pace = 'A person walks forward.';
  private sitting = false;
  /** Nearly there: the legs are told to stop while the walk is still being finished. */
  slowing = false;
  private sent = '';

  constructor(private send: (prompt: string, holdSeconds: number) => boolean) { }

  /** What the body is doing, in the app's words. */
  get state(): string {
    return this.walking ? 'walking' : this.action?.state ?? this.shownMood ?? 'idle';
  }
  get busy(): boolean { return Boolean(this.action) || this.waiting.length > 0; }

  setMood(state: string): void { this.mood = state || 'idle'; }

  gesture(state: string, now: number): void {
    if (/^idle$/i.test(state)) { this.stop(); return; }
    this.perform({ prompt: promptForState(state), state, seconds: secondsFor(state) }, now);
  }

  describe(prompt: string, seconds: number, now: number, hooks: Pick<BodyAction, 'onStart' | 'onEnd'> = {}): void {
    this.perform({ prompt: promptForMotion(prompt), state: 'motion', seconds, ...hooks }, now);
  }

  perform(action: BodyAction, now: number): void {
    if (this.action && this.action.prompt === action.prompt && !this.action.onStart && !action.onStart) {
      // The same thing asked for twice (a local reflex and the agent): keep going, do not restart.
      this.action.seconds = Math.max(this.action.seconds, Math.min(action.seconds, 4));
      return;
    }
    const sameRequest = this.action && now - this.actionStarted < SAME_REQUEST_MS;
    if (this.walking || sameRequest) {
      if (this.waiting.length < MAX_WAITING) this.waiting.push(action);
      return;
    }
    this.waiting = [];
    this.finish();
    this.start(action, now);
  }

  slowDown(): void { this.slowing = this.walking; }

  setPace(pace: 'walk' | 'run'): void {
    this.slowing = false;
    this.pace = pace === 'run' ? 'A person runs forward.' : 'A person walks forward.';
  }

  setSitting(sitting: boolean, now: number): void {
    if (sitting === this.sitting) return;
    this.waiting = [];
    this.finish();
    this.sitting = sitting;
    // Walking off is its own way of getting up.
    if (sitting) this.start({ prompt: 'A person sits down on a chair.', state: 'sitting', seconds: 1.6 }, now);
    else if (!this.walking) this.start({ prompt: 'A person stands up from a chair.', state: 'standing', seconds: 1.4 }, now);
  }

  /** Everything done while seated is done seated. */
  private posed(prompt: string): string {
    if (!this.sitting || /\b(sits?|sitting|stands up)\b/i.test(prompt)) return prompt;
    if (/stands idle/i.test(prompt)) return 'A person sits on a chair, relaxed.';
    return prompt.replace(/^A person /, 'A person sitting on a chair ');
  }

  /** The scene is walking the agent somewhere. An action that had just begun resumes on arrival. */
  setWalking(walking: boolean, now: number): void {
    if (walking && !this.walking && this.action) {
      const cut = now - this.actionStarted < SAME_REQUEST_MS ? this.action : null;
      this.finish();
      if (cut) this.waiting.unshift(cut);
    }
    if (!walking) this.slowing = false;
    this.walking = walking;
  }

  stop(): void {
    this.waiting = [];
    this.finish();
    this.mood = 'idle';
    this.moodSince = -Infinity;
  }

  /** Nobody is watching, and nothing will tell the body when to stop: leave it idling. */
  rest(): void {
    this.waiting = [];
    this.finish();
    this.show(this.posed(promptForState('idle')), 0);
  }

  update(now: number): void {
    if (this.action && now >= this.actionStarted + LATENCY_MS + this.action.seconds * 1000) this.finish();
    if (this.walking) { this.show(this.slowing ? promptForState('idle') : this.pace, 1); return; }
    if (!this.action && this.waiting.length) this.start(this.waiting.shift()!, now);
    if (this.action) { this.show(this.posed(this.action.prompt), this.action.seconds); return; }
    if (this.mood !== this.shownMood && now - this.moodSince >= MOOD_MIN_MS) {
      this.shownMood = this.mood;
      this.moodSince = now;
    }
    this.show(this.posed(promptForState(this.shownMood || 'idle')), 0);
  }

  private start(action: BodyAction, now: number): void {
    this.action = action;
    this.actionStarted = now;
    action.onStart?.();
  }

  private finish(): void {
    const done = this.action;
    this.action = null;
    // The next mood may follow at once: the action it waited for is over.
    if (done) this.moodSince = -Infinity;
    done?.onEnd?.();
  }

  private show(prompt: string, hold: number): void {
    if (prompt !== this.sent && this.send(prompt, hold)) this.sent = prompt;
  }
}

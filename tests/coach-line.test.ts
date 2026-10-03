import { describe, expect, it } from 'vitest';
import { CoachLine } from '../src/ui/CoachLine';

/** run `T` seconds of frames at 60 Hz showing `msg`; returns the opacity at the end */
const run = (c: CoachLine, msg: string, T: number, renew = false) => {
  for (let i = 0; i < Math.round(T * 60); i++) c.update(msg, 1 / 60, renew && i === 0);
  return c.alpha;
};

describe('HUD coaching line', () => {
  it('shows a message, then fades it out', () => {
    const c = new CoachLine(6, 1, 60);
    expect(run(c, 'hover: W/S move', 3)).toBe(1);
    expect(run(c, 'hover: W/S move', 3.5)).toBeGreaterThan(0.4);
    expect(run(c, 'hover: W/S move', 1)).toBe(0);
    expect(c.text).toBe('');
  });

  it('a live number inside the message does not restart it', () => {
    const c = new CoachLine(6, 1, 60);
    for (let i = 0; i < 8 * 60; i++) c.update(`Cobra below ${400 + (i % 7) * 10} km/h`, 1 / 60);
    expect(c.alpha).toBe(0);
  });

  it('a new message is shown; one already read stays hidden when it comes back, unless renewed or long after', () => {
    const c = new CoachLine(6, 1, 60);
    run(c, 'A', 8);
    expect(run(c, 'B', 1)).toBe(1);
    // back to A: B fades out, A is not shown
    run(c, 'A', 0.5);
    expect(c.text).toBe('B');
    expect(run(c, 'A', 1)).toBe(0);
    expect(run(c, 'A', 0.5, true)).toBe(1);
    expect(c.text).toBe('A');
    run(c, 'A', 8);
    run(c, '', 61);
    expect(run(c, 'A', 0.5)).toBe(1);
  });

  it('a message cut short resumes where it was; a line that goes away fades instead of vanishing', () => {
    const c = new CoachLine(6, 1, 60);
    run(c, 'A', 4);
    run(c, '', 0.1);
    expect(c.alpha).toBeGreaterThan(0.85);
    expect(c.text).toBe('A');
    run(c, 'A', 2.5);
    expect(c.alpha).toBeLessThan(1);
  });
});

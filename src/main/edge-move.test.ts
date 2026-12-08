import { describe, expect, it } from 'vitest';
import { moveOverlay, replaceOverlay, type EdgeMoveSteps } from './edge-move';
import type { Edge } from './placement';

/** Steps that record what they were asked to do, in order. */
function recordingSteps() {
  const done: string[] = [];
  const steps: EdgeMoveSteps = {
    save: (edge) => done.push(`save ${edge}`),
    placeIndicator: (edge) => done.push(`placeIndicator ${edge}`),
    announce: () => done.push('announce'),
    placePeek: (edge) => done.push(`placePeek ${edge}`),
  };
  return { steps, done };
}

describe('moving the overlay to another edge', () => {
  it.each<[Edge, Edge]>([
    ['right', 'left'],
    ['left', 'right'],
  ])('from %s to %s: saves, moves the Indicator, announces the move, then moves the Peek', (from, to) => {
    const { steps, done } = recordingSteps();

    moveOverlay(from, to, steps);

    expect(done).toEqual([`save ${to}`, `placeIndicator ${to}`, 'announce', `placePeek ${to}`]);
  });

  // Windows fires click for an already-checked radio item: that must not rewrite the file, close a
  // Peek holding a draft, or re-show the Indicator.
  it.each<Edge>(['left', 'right'])('does nothing when %s is chosen again', (edge) => {
    const { steps, done } = recordingSteps();

    moveOverlay(edge, edge, steps);

    expect(done).toEqual([]);
  });
});

describe('re-placing the overlay on the same edge (display change)', () => {
  it('moves the Indicator, closes the Peek, then moves the Peek, without saving', () => {
    const { steps, done } = recordingSteps();

    replaceOverlay('left', steps);

    expect(done).toEqual(['placeIndicator left', 'announce', 'placePeek left']);
  });
});

import { describe, expect, it } from 'vitest';
import { aggregateUtility, boardTranslationFor, gapScore, occupancyScore, scaleScore } from './collageSceneScore';

describe('saturated scene utilities', () => {
  it('penalizes deficits quadratically, without rewarding tighter contact inside the band', () => {
    expect(gapScore(0, 12, 20)).toBe(1);
    expect(gapScore(12, 12, 20)).toBe(1);
    expect(gapScore(16, 12, 20)).toBeCloseTo(.75);
    expect(gapScore(20, 12, 20)).toBe(0);
    expect(gapScore(Infinity, 12, 20)).toBe(0);
    expect(scaleScore(.7, 'ordinary')).toBeCloseTo(.75);
    expect(scaleScore(1, 'ordinary')).toBe(1);
    expect(scaleScore(1.05, 'ordinary')).toBe(1);
    expect(scaleScore(.52, 'ordinary')).toBeCloseTo(0);
  });

  it('gives equal weight to the mean and the weakest input', () => {
    expect(aggregateUtility([1, 1, 1, 0])).toBeCloseTo(.375);
    expect(aggregateUtility([.7, .9])).toBeCloseTo(.75);
    expect(aggregateUtility([1, 1])).toBe(1);
  });

  it('uses primary member ranges, allowing singletons to stay small', () => {
    expect(occupancyScore(.03, 1)).toBe(1);
    expect(occupancyScore(.20, 2)).toBe(1);
    expect(occupancyScore(.55, 5)).toBe(1);
    expect(occupancyScore(.34, 6)).toBeCloseTo(.75);
    expect(occupancyScore(.61, 7)).toBe(1);
  });
});

describe('optical insets use spare room only', () => {
  it('keeps a cuff or a sole away from a formerly tight edge', () => {
    const box = { x0: 0, x1: 300, y0: 0, y1: 216 };
    const [x, y] = boardTranslationFor(box, [150, 102], 1);
    expect(x).toBe(42);
    expect(y).toBe(12);
    expect(240 - (y + 216)).toBe(12);
  });

  it('retains all available space when the readable stack needs the full span', () => {
    const box = { x0: 0, x1: 372, y0: 0, y1: 228 };
    expect(boardTranslationFor(box, [186, 114], 1)).toEqual([6, 6]);
  });

  it('does not force an asymmetric stack outside the centroid band', () => {
    const box = { x0: 0, x1: 356, y0: 0, y1: 208 };
    const [x, y] = boardTranslationFor(box, [210, 133], 1);
    expect(x).toBeGreaterThanOrEqual(6);
    expect(y).toBeGreaterThanOrEqual(6);
    expect((x + 210) / 384).toBeCloseTo(.57);
    expect((y + 133) / 240).toBeCloseTo(.59);
  });
});

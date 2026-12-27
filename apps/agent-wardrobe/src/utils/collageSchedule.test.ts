import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LayoutItem } from './collageLayout';
import { solveCollageScene, type ScenePlan } from './collageScene';
import {
  canonicalSceneInput,
  clearCollageCache,
  readCachedScenePlan,
  scenePlanCacheSize,
} from './collageSceneCache';
import { clearSceneSchedule, requestScenePlan } from './collageSchedule';

vi.mock('./collageScene', () => ({
  solveCollageScene: vi.fn(),
}));

const solveMock = vi.mocked(solveCollageScene);
const BOX = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };

interface PostedMessage {
  seq: number;
  items: LayoutItem[];
}

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent<unknown>) => void) | null = null;
  posted: PostedMessage[] = [];
  postArgCounts: number[] = [];
  terminated = 0;

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(...args: unknown[]): void {
    this.postArgCounts.push(args.length);
    this.posted.push(args[0] as PostedMessage);
  }

  terminate(): void {
    this.terminated += 1;
  }

  emit(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent<unknown>);
  }

  reply(seq: number, plan: ScenePlan): void {
    this.emit({ seq, plan });
  }

  error(): void {
    this.onerror?.({} as ErrorEvent);
  }

  messageError(): void {
    this.onmessageerror?.({} as MessageEvent<unknown>);
  }
}

function layoutItem(id: string, extra: Partial<LayoutItem> = {}): LayoutItem {
  return {
    id,
    category: 'tops',
    subcategory: 't_shirt',
    name: `合成-${id}`,
    foregroundBox: BOX,
    imageWidth: 200,
    imageHeight: 300,
    hasImage: true,
    alphaMask: { size: 2, data: new Uint8Array([1, 1, 0, 1]), box: BOX },
    ...extra,
  };
}

function planFor(items: readonly LayoutItem[], omit: readonly number[] = [], xBase = 5): ScenePlan {
  return {
    state: 'ready',
    scale: 0.9,
    boards: [
      {
        topology: 'stack',
        placements: items.flatMap((_, index) =>
          omit.includes(index)
            ? []
            : [
                {
                  itemIndex: index,
                  slotIndex: index,
                  x: xBase + index * 7,
                  y: 10 + index * 3,
                  w: 25,
                  h: 40 - index,
                  rot: index % 2 === 1 ? 1.5 : -1.5,
                  z: index + 1,
                  role: 'top' as const,
                  emphasis: 'secondary' as const,
                },
              ],
        ),
      },
    ],
    omissions: [...omit],
    reasons: [],
    audit: {
      initialCandidates: 0,
      coarseEvals: 0,
      fineEvals: 0,
      boards: 1,
      imagedItems: items.length - omit.length,
      scaleKind: 'ordinary',
      chosenCandidate: 0,
      estimatedMasks: [],
      score: 0,
      scoreComponents: {
        groupGap: 0,
        groupOverlap: 0,
        keyRegion: 0,
        whitespace: 0,
        visualWeight: 0,
        scale: 0,
        stability: 0,
        visibilityMargin: 0,
        total: 0,
      },
      failures: [],
      boardAudits: [],
    },
  };
}

function onlyWorker(): FakeWorker {
  expect(FakeWorker.instances).toHaveLength(1);
  return FakeWorker.instances[0]!;
}

beforeEach(() => {
  clearSceneSchedule();
  clearCollageCache();
  FakeWorker.instances = [];
  solveMock.mockReset();
  solveMock.mockImplementation((items) =>
    planFor(
      items,
      items.flatMap((item, index) => (item.hasImage === false ? [index] : [])),
    ),
  );
  vi.stubGlobal('Worker', FakeWorker);
});

afterEach(() => {
  clearSceneSchedule();
  clearCollageCache();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('collageSchedule', () => {
  it('returns null immediately for an already aborted caller without starting work', async () => {
    const input = canonicalSceneInput([layoutItem('a')]);
    const controller = new AbortController();
    controller.abort();

    await expect(requestScenePlan(input, controller.signal)).resolves.toBeNull();
    expect(FakeWorker.instances).toHaveLength(0);
    expect(solveMock).not.toHaveBeenCalled();
    expect(readCachedScenePlan(input.key)).toBeUndefined();
  });

  it('shares one worker task per key and rebases the cached canonical plan for each caller order', async () => {
    const a = layoutItem('a');
    const b = layoutItem('b');
    const c = layoutItem('c', { hasImage: false });
    const forward = canonicalSceneInput([a, b, c]);
    const reordered = canonicalSceneInput([c, a, b]);
    expect(reordered.key).toBe(forward.key);

    const first = requestScenePlan(forward, new AbortController().signal);
    const second = requestScenePlan(reordered, new AbortController().signal);
    const worker = onlyWorker();
    expect(worker.posted).toHaveLength(1);
    const message = worker.posted[0]!;
    expect(Object.keys(message).sort()).toEqual(['items', 'seq']);
    expect(worker.postArgCounts).toEqual([1]);
    expect(message.items.map((item) => item.id)).toEqual(['a', 'b', 'c']);
    expect(message.seq).toBeGreaterThan(0);
    expect(solveMock).not.toHaveBeenCalled();

    const canonicalPlan = planFor(forward.items, [2]);
    worker.reply(message.seq, canonicalPlan);
    const [firstPlan, secondPlan] = await Promise.all([first, second]);
    expect(firstPlan!.omissions).toEqual([2]);
    expect(firstPlan!.boards[0]!.placements.map((p) => p.itemIndex)).toEqual([0, 1]);
    expect(secondPlan!.omissions).toEqual([0]);
    expect(secondPlan!.boards[0]!.placements.map((p) => p.itemIndex)).toEqual([1, 2]);
    expect(secondPlan!.boards[0]!.placements.map((p) => p.x)).toEqual([5, 12]);
    expect(readCachedScenePlan(forward.key)).toEqual(canonicalPlan);
    expect(scenePlanCacheSize()).toBe(1);
    expect(worker.posted).toHaveLength(1);
    expect(solveMock).not.toHaveBeenCalled();

    const third = await requestScenePlan(
      canonicalSceneInput([b, c, a]),
      new AbortController().signal,
    );
    expect(third!.omissions).toEqual([1]);
    expect(worker.posted).toHaveLength(1);
    expect(FakeWorker.instances).toHaveLength(1);
  });

  it('serializes different keys, drops an aborted queued task, and reuses an idle worker for the retry', async () => {
    const inputA = canonicalSceneInput([layoutItem('a')]);
    const inputB = canonicalSceneInput([layoutItem('b')]);
    const controllerB = new AbortController();

    const first = requestScenePlan(inputA, new AbortController().signal);
    const aborted = requestScenePlan(inputB, controllerB.signal);
    const worker = onlyWorker();
    const seqA = worker.posted[0]!.seq;
    expect(worker.posted.map((message) => message.seq)).toEqual([seqA]);
    expect(worker.posted[0]!.items.map((item) => item.id)).toEqual(['a']);

    controllerB.abort();
    await expect(aborted).resolves.toBeNull();
    expect(readCachedScenePlan(inputB.key)).toBeUndefined();

    worker.reply(seqA, planFor(inputA.items, [], 20));
    const resultA = await first;
    expect(resultA!.boards[0]!.placements[0]!.x).toBe(20);
    expect(worker.posted.map((message) => message.seq)).toEqual([seqA]);
    expect(readCachedScenePlan(inputB.key)).toBeUndefined();

    const retry = requestScenePlan(inputB, new AbortController().signal);
    expect(worker.posted).toHaveLength(2);
    const seqB = worker.posted[1]!.seq;
    expect(seqB).toBeGreaterThan(seqA);
    expect(worker.posted[1]!.items.map((item) => item.id)).toEqual(['b']);
    worker.reply(seqB, planFor(inputB.items, [], 40));
    const resultB = await retry;
    expect(resultB!.boards[0]!.placements[0]!.x).toBe(40);
    expect(readCachedScenePlan(inputB.key)!.boards[0]!.placements[0]!.x).toBe(40);
  });

  it('keeps a shared queued task alive when only one of its subscribers aborts', async () => {
    const inputA = canonicalSceneInput([layoutItem('a')]);
    const inputB = canonicalSceneInput([layoutItem('b')]);
    const first = requestScenePlan(inputA, new AbortController().signal);
    const controllerB1 = new AbortController();
    const controllerB2 = new AbortController();
    const b1 = requestScenePlan(inputB, controllerB1.signal);
    const b2 = requestScenePlan(inputB, controllerB2.signal);
    const worker = onlyWorker();
    expect(worker.posted).toHaveLength(1);
    const seqA = worker.posted[0]!.seq;

    controllerB1.abort();
    await expect(b1).resolves.toBeNull();
    worker.reply(seqA, planFor(inputA.items));
    await expect(first).resolves.toEqual(planFor(inputA.items));

    expect(worker.posted).toHaveLength(2);
    const seqB = worker.posted[1]!.seq;
    expect(seqB).toBeGreaterThan(seqA);
    expect(worker.posted[1]!.items.map((item) => item.id)).toEqual(['b']);
    worker.reply(seqB, planFor(inputB.items));
    await expect(b2).resolves.toEqual(planFor(inputB.items));
    expect(readCachedScenePlan(inputB.key)).toEqual(planFor(inputB.items));
  });

  it('aborts only the cancelling caller of a running shared task and caches for the survivor', async () => {
    const input = canonicalSceneInput([layoutItem('a'), layoutItem('b')]);
    const controller1 = new AbortController();
    const controller2 = new AbortController();
    const first = requestScenePlan(input, controller1.signal);
    const second = requestScenePlan(input, controller2.signal);
    const worker = onlyWorker();
    expect(worker.posted).toHaveLength(1);

    controller1.abort();
    await expect(first).resolves.toBeNull();
    expect(readCachedScenePlan(input.key)).toBeUndefined();

    const plan = planFor(input.items);
    worker.reply(worker.posted[0]!.seq, plan);
    await expect(second).resolves.toEqual(plan);
    expect(readCachedScenePlan(input.key)).toEqual(plan);
    expect(solveMock).not.toHaveBeenCalled();
  });

  it('discards a cancelled in-flight result and never leaks it into cache or a new same-key batch', async () => {
    const input = canonicalSceneInput([layoutItem('a'), layoutItem('b')]);
    const controller = new AbortController();
    const first = requestScenePlan(input, controller.signal);
    const worker = onlyWorker();
    const seq1 = worker.posted[0]!.seq;

    controller.abort();
    await expect(first).resolves.toBeNull();

    const second = requestScenePlan(input, new AbortController().signal);
    let secondSettled = false;
    void second.then(() => {
      secondSettled = true;
    });
    expect(worker.posted).toHaveLength(1);

    const stale = planFor(input.items, [], 90);
    worker.reply(seq1, stale);
    expect(readCachedScenePlan(input.key)).toBeUndefined();
    expect(scenePlanCacheSize()).toBe(0);
    await Promise.resolve();
    expect(secondSettled).toBe(false);
    expect(worker.posted).toHaveLength(2);

    const seq2 = worker.posted[1]!.seq;
    expect(seq2).toBeGreaterThan(seq1);
    // A duplicate old reply while the fresh job is active must be ignored too.
    worker.reply(seq1, stale);
    await Promise.resolve();
    expect(secondSettled).toBe(false);
    expect(readCachedScenePlan(input.key)).toBeUndefined();
    expect(worker.posted).toHaveLength(2);

    const fresh = planFor(input.items, [], 12);
    worker.reply(seq2, fresh);
    const result = await second;
    expect(result!.boards[0]!.placements[0]!.x).toBe(12);
    expect(readCachedScenePlan(input.key)).toEqual(fresh);
    expect(readCachedScenePlan(input.key)!.boards[0]!.placements[0]!.x).not.toBe(90);
  });

  it('releases an idle worker after about 20 seconds and lazily starts a new one on demand', async () => {
    vi.useFakeTimers();
    const inputA = canonicalSceneInput([layoutItem('a')]);
    const first = requestScenePlan(inputA, new AbortController().signal);
    const worker = onlyWorker();
    worker.reply(worker.posted[0]!.seq, planFor(inputA.items));
    await expect(first).resolves.toEqual(planFor(inputA.items));

    vi.advanceTimersByTime(19_999);
    expect(worker.terminated).toBe(0);
    vi.advanceTimersByTime(1);
    expect(worker.terminated).toBe(1);

    const inputB = canonicalSceneInput([layoutItem('b')]);
    const second = requestScenePlan(inputB, new AbortController().signal);
    expect(FakeWorker.instances).toHaveLength(2);
    const nextWorker = FakeWorker.instances[1]!;
    const seq = nextWorker.posted[0]!.seq;
    expect(seq).toBeGreaterThan(worker.posted[0]!.seq);
    nextWorker.reply(seq, planFor(inputB.items));
    await expect(second).resolves.toEqual(planFor(inputB.items));
  });

  it('clearSceneSchedule terminates the worker, drops the queue, ignores old replies and resolves all callers null', async () => {
    const inputA = canonicalSceneInput([layoutItem('a')]);
    const inputB = canonicalSceneInput([layoutItem('b')]);
    const first = requestScenePlan(inputA, new AbortController().signal);
    const second = requestScenePlan(inputB, new AbortController().signal);
    const worker = onlyWorker();
    const oldSeq = worker.posted[0]!.seq;
    const oldHandler = worker.onmessage;
    expect(worker.posted).toHaveLength(1);

    clearSceneSchedule();
    expect(worker.terminated).toBe(1);
    expect(worker.onmessage).toBeNull();
    expect(worker.onerror).toBeNull();
    expect(worker.onmessageerror).toBeNull();
    await expect(first).resolves.toBeNull();
    await expect(second).resolves.toBeNull();
    expect(readCachedScenePlan(inputA.key)).toBeUndefined();
    expect(readCachedScenePlan(inputB.key)).toBeUndefined();

    oldHandler?.({ data: { seq: oldSeq, plan: planFor(inputA.items) } } as MessageEvent<unknown>);
    await Promise.resolve();
    expect(readCachedScenePlan(inputA.key)).toBeUndefined();
    expect(scenePlanCacheSize()).toBe(0);

    const fresh = requestScenePlan(inputA, new AbortController().signal);
    expect(FakeWorker.instances).toHaveLength(2);
    const nextWorker = FakeWorker.instances[1]!;
    expect(nextWorker.posted).toHaveLength(1);
    expect(nextWorker.posted[0]!.seq).toBeGreaterThan(oldSeq);
    nextWorker.reply(nextWorker.posted[0]!.seq, planFor(inputA.items, [], 30));
    const result = await fresh;
    expect(result!.boards[0]!.placements[0]!.x).toBe(30);
    expect(nextWorker.posted).toHaveLength(1);
  });

  it('falls back to a yielding main-thread solve when Worker is unavailable', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', undefined);
    const input = canonicalSceneInput([layoutItem('a'), layoutItem('b', { hasImage: false })]);
    const expected = planFor(input.items, [1]);
    solveMock.mockImplementationOnce((items) => {
      expect(items.map((item) => item.id)).toEqual(['a', 'b']);
      return expected;
    });

    const first = requestScenePlan(input, new AbortController().signal);
    expect(solveMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await expect(first).resolves.toEqual(expected);
    expect(solveMock).toHaveBeenCalledTimes(1);
    expect(readCachedScenePlan(input.key)).toEqual(expected);

    const nextInput = canonicalSceneInput([layoutItem('c')]);
    const second = requestScenePlan(nextInput, new AbortController().signal);
    expect(solveMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await expect(second).resolves.toEqual(planFor(nextInput.items));
    expect(solveMock).toHaveBeenCalledTimes(2);
  });

  it('falls back after a Worker startup exception without retrying construction for later tasks', async () => {
    vi.useFakeTimers();
    let constructions = 0;
    class ThrowingWorker {
      constructor() {
        constructions += 1;
        throw new Error('synthetic CSP block');
      }
    }
    vi.stubGlobal('Worker', ThrowingWorker);
    const inputA = canonicalSceneInput([layoutItem('a')]);
    const first = requestScenePlan(inputA, new AbortController().signal);
    expect(constructions).toBe(1);
    expect(solveMock).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    await expect(first).resolves.toEqual(planFor(inputA.items));
    expect(solveMock).toHaveBeenCalledTimes(1);
    expect(readCachedScenePlan(inputA.key)).toEqual(planFor(inputA.items));

    const inputB = canonicalSceneInput([layoutItem('b')]);
    const second = requestScenePlan(inputB, new AbortController().signal);
    expect(constructions).toBe(1);
    vi.advanceTimersByTime(1);
    await expect(second).resolves.toEqual(planFor(inputB.items));
    expect(solveMock).toHaveBeenCalledTimes(2);
    expect(readCachedScenePlan(inputB.key)).toEqual(planFor(inputB.items));
  });

  it('falls back once when postMessage throws during dispatch', async () => {
    vi.useFakeTimers();
    class ThrowingPostWorker extends FakeWorker {
      override postMessage(...args: unknown[]): void {
        void args;
        throw new Error('synthetic clone failure');
      }
    }
    vi.stubGlobal('Worker', ThrowingPostWorker);
    const input = canonicalSceneInput([layoutItem('clone')]);
    const pending = requestScenePlan(input, new AbortController().signal);
    const worker = onlyWorker();
    expect(worker.terminated).toBe(1);
    expect(worker.onmessage).toBeNull();
    expect(solveMock).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    await expect(pending).resolves.toEqual(planFor(input.items));
    expect(solveMock).toHaveBeenCalledTimes(1);
    expect(FakeWorker.instances).toHaveLength(1);
    expect(readCachedScenePlan(input.key)).toEqual(planFor(input.items));
  });

  const workerFailures: ReadonlyArray<
    readonly [string, (worker: FakeWorker, seq: number) => void]
  > = [
    ['error event', (worker) => worker.error()],
    ['messageerror', (worker) => worker.messageError()],
    ['error flag', (worker, seq) => worker.emit({ seq, error: true })],
    ['malformed plan', (worker, seq) => worker.emit({ seq, plan: { state: 'ready' } })],
    ['malformed envelope', (worker) => worker.emit('not-an-object')],
    ['future seq', (worker, seq) => worker.emit({ seq: seq + 10_000, plan: planFor([]) })],
  ];

  for (const [label, trigger] of workerFailures) {
    it(`falls back once after worker ${label} and keeps later tasks on the main thread`, async () => {
      vi.useFakeTimers();
      const input = canonicalSceneInput([layoutItem(`a-${label}`)]);
      const expected = planFor(input.items, [], 55);
      solveMock.mockImplementationOnce(() => expected);
      const pending = requestScenePlan(input, new AbortController().signal);
      const worker = onlyWorker();
      const seq = worker.posted[0]!.seq;

      trigger(worker, seq);
      expect(worker.terminated).toBe(1);
      expect(worker.onmessage).toBeNull();
      expect(solveMock).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      await expect(pending).resolves.toEqual(expected);
      expect(solveMock).toHaveBeenCalledTimes(1);
      expect(readCachedScenePlan(input.key)).toEqual(expected);

      const nextInput = canonicalSceneInput([layoutItem(`b-${label}`)]);
      const next = requestScenePlan(nextInput, new AbortController().signal);
      expect(FakeWorker.instances).toHaveLength(1);
      expect(solveMock).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      await expect(next).resolves.toEqual(planFor(nextInput.items));
      expect(solveMock).toHaveBeenCalledTimes(2);
      expect(readCachedScenePlan(nextInput.key)).toEqual(planFor(nextInput.items));
    });
  }

  it('terminates a timed-out worker and falls back exactly once', async () => {
    vi.useFakeTimers();
    const input = canonicalSceneInput([layoutItem('timeout')]);
    const expected = planFor(input.items, [], 77);
    solveMock.mockImplementationOnce(() => expected);
    const pending = requestScenePlan(input, new AbortController().signal);
    const worker = onlyWorker();
    const seq = worker.posted[0]!.seq;

    vi.advanceTimersByTime(2_499);
    expect(worker.terminated).toBe(0);
    expect(solveMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(worker.terminated).toBe(1);
    expect(worker.onmessage).toBeNull();
    worker.reply(seq, planFor(input.items, [], 999));

    vi.advanceTimersByTime(1);
    await expect(pending).resolves.toEqual(expected);
    expect(solveMock).toHaveBeenCalledTimes(1);
    expect(readCachedScenePlan(input.key)).toEqual(expected);
  });

  it('resolves null without caching when the main-thread fallback throws and stays usable afterwards', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', undefined);
    const input = canonicalSceneInput([layoutItem('a')]);
    solveMock.mockImplementationOnce(() => {
      throw new Error('synthetic solve failure');
    });

    const failed = requestScenePlan(input, new AbortController().signal);
    vi.advanceTimersByTime(1);
    await expect(failed).resolves.toBeNull();
    expect(readCachedScenePlan(input.key)).toBeUndefined();
    expect(solveMock).toHaveBeenCalledTimes(1);

    const retry = requestScenePlan(input, new AbortController().signal);
    vi.advanceTimersByTime(1);
    await expect(retry).resolves.toEqual(planFor(input.items));
    expect(solveMock).toHaveBeenCalledTimes(2);
    expect(readCachedScenePlan(input.key)).toEqual(planFor(input.items));
  });

  it('skips a yielding fallback task when its last subscriber aborts before the solve', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', undefined);
    const input = canonicalSceneInput([layoutItem('a')]);
    const controller = new AbortController();
    const pending = requestScenePlan(input, controller.signal);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    expect(solveMock).not.toHaveBeenCalled();

    controller.abort();
    await expect(pending).resolves.toBeNull();
    await Promise.resolve();
    expect(settled).toBe(true);
    vi.advanceTimersByTime(5);
    expect(solveMock).not.toHaveBeenCalled();
    expect(readCachedScenePlan(input.key)).toBeUndefined();

    const fresh = requestScenePlan(input, new AbortController().signal);
    expect(solveMock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await expect(fresh).resolves.toEqual(planFor(input.items));
    expect(solveMock).toHaveBeenCalledTimes(1);
    expect(readCachedScenePlan(input.key)).toEqual(planFor(input.items));
  });
});

/**
 * M5b optional local scene-plan schedule.
 *
 * One shared task per canonical key, one outstanding message per lazily created
 * Worker (classic IIFE in production builds for opaque-origin sandbox compatibility,
 * module in Vite dev), and a yielding main-thread fallback. Plain data only: no
 * network, credentials, persistence, logging, or timer-free retry loops.
 */
import type { LayoutItem } from './collageLayout';
import { solveCollageScene, type ScenePlan } from './collageScene';
import {
  readCachedScenePlan,
  rebaseScenePlan,
  writeCachedScenePlan,
  type CanonicalSceneInput,
} from './collageSceneCache';
import type { SceneSolverRequest } from './collageSolver.worker';

const WORKER_IDLE_MS = 20_000;
const SOLVE_TIMEOUT_MS = 2_500;

interface Subscriber {
  resolve: (plan: ScenePlan | null) => void;
  signal: AbortSignal;
  sourceIndices: number[];
  onAbort: () => void;
  task: Task | null;
  done: boolean;
}

interface Task {
  key: string;
  items: LayoutItem[];
  subscribers: Set<Subscriber>;
  active: boolean;
}

interface WorkerJob {
  seq: number;
  task: Task;
  timer: ReturnType<typeof setTimeout> | null;
}

interface FallbackJob {
  task: Task;
  timer: ReturnType<typeof setTimeout>;
}

const tasks = new Map<string, Task>();
const queue: Task[] = [];
let worker: Worker | null = null;
let workerDisabled = false;
let workerJob: WorkerJob | null = null;
let fallbackJob: FallbackJob | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let nextSeq = 1;
let epoch = 0;

/**
 * Resolve a canonical scene plan, or null when this caller aborts or the solve
 * fails. Returned plans are always rebased onto the caller's current order.
 */
export function requestScenePlan(
  input: CanonicalSceneInput,
  signal: AbortSignal,
): Promise<ScenePlan | null> {
  if (signal.aborted) return Promise.resolve(null);
  const cached = readCachedScenePlan(input.key);
  if (cached) return Promise.resolve(rebaseScenePlan(cached, input.sourceIndices));

  return new Promise<ScenePlan | null>((resolve) => {
    const subscriber: Subscriber = {
      resolve,
      signal,
      sourceIndices: [...input.sourceIndices],
      onAbort: () => undefined,
      task: null,
      done: false,
    };
    subscriber.onAbort = () => abortSubscriber(subscriber);

    let task = tasks.get(input.key);
    const isNew = !task;
    if (!task) {
      task = {
        key: input.key,
        items: [...input.items],
        subscribers: new Set(),
        active: true,
      };
      tasks.set(task.key, task);
    }
    subscriber.task = task;
    task.subscribers.add(subscriber);
    signal.addEventListener('abort', subscriber.onAbort, { once: true });

    if (signal.aborted) {
      abortSubscriber(subscriber);
      return;
    }
    if (isNew) {
      queue.push(task);
      pump();
    }
  });
}

/** Logout/revocation: synchronously stop the worker, queue and all subscribers. */
export function clearSceneSchedule(): void {
  epoch += 1;
  if (workerJob && workerJob.timer !== null) {
    clearTimeout(workerJob.timer);
    workerJob.timer = null;
  }
  if (fallbackJob) {
    clearTimeout(fallbackJob.timer);
    fallbackJob = null;
  }
  workerJob = null;
  queue.length = 0;
  workerDisabled = false;
  disposeWorker();

  const pending = [...tasks.values()];
  tasks.clear();
  for (const task of pending) {
    task.active = false;
    const subscribers = [...task.subscribers];
    task.subscribers.clear();
    for (const subscriber of subscribers) settle(subscriber, null);
  }
}

function isTaskActive(task: Task): boolean {
  return task.active && task.subscribers.size > 0 && tasks.get(task.key) === task;
}

function settle(subscriber: Subscriber, plan: ScenePlan | null): void {
  if (subscriber.done) return;
  subscriber.done = true;
  subscriber.task = null;
  subscriber.signal.removeEventListener('abort', subscriber.onAbort);
  subscriber.resolve(plan);
}

function abortSubscriber(subscriber: Subscriber): void {
  if (subscriber.done) return;
  const task = subscriber.task;
  if (task) task.subscribers.delete(subscriber);
  settle(subscriber, null);
  if (task && task.active && task.subscribers.size === 0) cancelTask(task);
}

function cancelTask(task: Task): void {
  if (!task.active) return;
  task.active = false;
  if (tasks.get(task.key) === task) tasks.delete(task.key);
  const queuedAt = queue.indexOf(task);
  if (queuedAt >= 0) queue.splice(queuedAt, 1);
  if (fallbackJob && fallbackJob.task === task) {
    clearTimeout(fallbackJob.timer);
    fallbackJob = null;
    pump();
  }
}

function finishTask(task: Task): void {
  task.active = false;
  if (tasks.get(task.key) === task) tasks.delete(task.key);
  const queuedAt = queue.indexOf(task);
  if (queuedAt >= 0) queue.splice(queuedAt, 1);
}

function commitTask(task: Task, plan: ScenePlan): void {
  if (!isTaskActive(task)) return;
  try {
    writeCachedScenePlan(task.key, plan);
  } catch {
    // The solved plan is still usable even if the bounded cache rejects it.
  }
  finishTask(task);
  const subscribers = [...task.subscribers];
  task.subscribers.clear();
  for (const subscriber of subscribers) {
    let rebased: ScenePlan | null;
    try {
      rebased = rebaseScenePlan(plan, subscriber.sourceIndices);
    } catch {
      rebased = null;
    }
    settle(subscriber, rebased);
  }
}

function failTask(task: Task): void {
  if (!task.active) return;
  finishTask(task);
  const subscribers = [...task.subscribers];
  task.subscribers.clear();
  for (const subscriber of subscribers) settle(subscriber, null);
}

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function terminateWorker(target: Worker): void {
  try {
    target.onmessage = null;
    target.onerror = null;
    target.onmessageerror = null;
  } catch {
    // The worker may already be unusable.
  }
  try {
    target.terminate();
  } catch {
    // Termination is best-effort during cleanup.
  }
}

function disposeWorker(): void {
  clearIdleTimer();
  const old = worker;
  worker = null;
  if (old) terminateWorker(old);
}

function scheduleIdleRelease(): void {
  if (!worker || workerJob || fallbackJob || queue.length > 0 || idleTimer !== null) return;
  const idleWorker = worker;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (worker === idleWorker && !workerJob && !fallbackJob && queue.length === 0) {
      disposeWorker();
    }
  }, WORKER_IDLE_MS);
}

function ensureWorker(): boolean {
  if (worker) return true;
  if (workerDisabled || typeof Worker !== 'function') {
    workerDisabled = true;
    return false;
  }
  let created: Worker | null = null;
  try {
    // Vite builds workers as classic IIFE scripts (worker.format: 'iife').
    // Avoid { type: 'module' } in production so opaque null-origin sandboxes
    // (e.g. Muse cvm-frame without allow-same-origin) do not reject blob workers.
    const instance = import.meta.env.DEV
      ? new Worker(new URL('./collageSolver.worker.ts', import.meta.url), {
          type: 'module',
        })
      : new Worker(new URL('./collageSolver.worker.ts', import.meta.url));
    created = instance;
    const handlerEpoch = epoch;
    instance.onmessage = (event) => {
      if (instance !== worker || handlerEpoch !== epoch) return;
      handleWorkerMessage(instance, event);
    };
    instance.onerror = () => {
      if (instance !== worker || handlerEpoch !== epoch) return;
      failWorker(instance);
    };
    instance.onmessageerror = () => {
      if (instance !== worker || handlerEpoch !== epoch) return;
      failWorker(instance);
    };
    worker = instance;
    return true;
  } catch {
    if (created) terminateWorker(created);
    worker = null;
    workerDisabled = true;
    return false;
  }
}

function pump(): void {
  while (!workerJob && !fallbackJob) {
    const task = queue.shift();
    if (!task) {
      scheduleIdleRelease();
      return;
    }
    if (!isTaskActive(task)) continue;
    if (!workerDisabled && ensureWorker()) {
      dispatchWorker(task);
      return;
    }
    scheduleFallback(task);
    return;
  }
}

function dispatchWorker(task: Task): void {
  const target = worker;
  if (!target) {
    scheduleFallback(task);
    return;
  }
  clearIdleTimer();
  const seq = nextSeq;
  nextSeq += 1;
  const job: WorkerJob = { seq, task, timer: null };
  workerJob = job;
  job.timer = setTimeout(() => {
    if (target === worker && workerJob === job) failWorker(target);
  }, SOLVE_TIMEOUT_MS);
  const message: SceneSolverRequest = { seq, items: task.items };
  try {
    target.postMessage(message);
  } catch {
    if (workerJob === job) failWorker(target);
  }
}

function failWorker(source: Worker): void {
  if (source !== worker) return;
  const job = workerJob;
  workerJob = null;
  if (job && job.timer !== null) {
    clearTimeout(job.timer);
    job.timer = null;
  }
  workerDisabled = true;
  disposeWorker();
  if (job && isTaskActive(job.task)) queue.unshift(job.task);
  pump();
}

function isScenePlan(value: unknown): value is ScenePlan {
  if (!value || typeof value !== 'object') return false;
  const plan = value as Partial<ScenePlan>;
  return (
    (plan.state === 'ready' || plan.state === 'degraded' || plan.state === 'empty') &&
    Array.isArray(plan.boards) &&
    plan.boards.every(
      (board) =>
        !!board &&
        typeof board === 'object' &&
        typeof board.topology === 'string' &&
        Array.isArray(board.placements),
    ) &&
    Array.isArray(plan.omissions) &&
    Array.isArray(plan.reasons) &&
    !!plan.audit &&
    typeof plan.audit === 'object'
  );
}

function handleWorkerMessage(source: Worker, event: MessageEvent): void {
  if (source !== worker) return;
  const job = workerJob;
  const data: unknown = event.data;
  if (!data || typeof data !== 'object') {
    failWorker(source);
    return;
  }
  const seq = (data as { seq?: unknown }).seq;
  if (typeof seq !== 'number' || !Number.isInteger(seq)) {
    failWorker(source);
    return;
  }
  if (!job) {
    // A late reply from an earlier request: ignore it, keep the live worker.
    if (seq >= 1 && seq < nextSeq) return;
    failWorker(source);
    return;
  }
  if (seq !== job.seq) {
    // Older replies belong to cancelled/stale work; future seqs are malformed.
    if (seq >= 1 && seq < job.seq) return;
    failWorker(source);
    return;
  }
  const reply = data as { plan?: unknown; error?: unknown };
  const plan = reply.plan;
  if (reply.error === true || !isScenePlan(plan)) {
    failWorker(source);
    return;
  }
  if (job.timer !== null) {
    clearTimeout(job.timer);
    job.timer = null;
  }
  workerJob = null;
  if (isTaskActive(job.task)) commitTask(job.task, plan);
  pump();
}

function scheduleFallback(task: Task): void {
  if (!isTaskActive(task)) {
    pump();
    return;
  }
  const timer = setTimeout(() => runFallback(task), 0);
  fallbackJob = { task, timer };
}

function runFallback(task: Task): void {
  if (!fallbackJob || fallbackJob.task !== task) return;
  fallbackJob = null;
  if (!isTaskActive(task)) {
    pump();
    return;
  }
  let plan: ScenePlan | null;
  try {
    plan = solveCollageScene(task.items);
  } catch {
    plan = null;
  }
  if (isTaskActive(task)) {
    if (plan) commitTask(task, plan);
    else failTask(task);
  }
  pump();
}

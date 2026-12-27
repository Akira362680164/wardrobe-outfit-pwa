/**
 * M5b local solver worker: receives only { seq, items } via structured clone
 * and runs the same pure solveCollageScene as the main-thread fallback.
 */
import type { LayoutItem } from './collageLayout';
import { solveCollageScene, type ScenePlan } from './collageScene';

export interface SceneSolverRequest {
  seq: number;
  items: LayoutItem[];
}

export type SceneSolverReply =
  | { seq: number; plan: ScenePlan }
  | { seq: number; error: true };

interface WorkerScope {
  onmessage: ((event: MessageEvent<SceneSolverRequest>) => void) | null;
  postMessage(message: SceneSolverReply): void;
}

const scope = globalThis as unknown as WorkerScope;

scope.onmessage = (event) => {
  const data: unknown = event.data;
  const request =
    data && typeof data === 'object' ? (data as { seq?: unknown; items?: unknown }) : null;
  const seq = typeof request?.seq === 'number' ? request.seq : -1;
  try {
    if (!request || typeof request.seq !== 'number' || !Array.isArray(request.items)) {
      scope.postMessage({ seq, error: true });
      return;
    }
    const plan = solveCollageScene(request.items as LayoutItem[]);
    scope.postMessage({ seq: request.seq, plan });
  } catch {
    scope.postMessage({ seq, error: true });
  }
};

import { ActionError, type ActionErrorPayload, type ErrorCode } from '../contract';

function mapHttpToErrorCode(status: number): ErrorCode {
  if (status === 401 || status === 403) return 'not_connected';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status === 409) return 'revision_conflict';
  if (status === 400 || status === 422) return 'validation';
  return 'server';
}

function isErrorCode(value: unknown): value is ErrorCode {
  return (
    value === 'not_connected' ||
    value === 'not_found' ||
    value === 'revision_conflict' ||
    value === 'mutation_conflict' ||
    value === 'mutation_in_progress' ||
    value === 'precondition_failed' ||
    value === 'rate_limited' ||
    value === 'validation' ||
    value === 'server' ||
    value === 'network'
  );
}

function makeCallId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `aw-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 10)}`;
}

export function resolveEndpointUrl(relativeOrAbsolute: string): string {
  if (typeof window === 'undefined') return relativeOrAbsolute;
  if (relativeOrAbsolute.startsWith('/')) {
    return `${window.location.origin}${relativeOrAbsolute}`;
  }
  const base = new URL(window.location.href);
  base.hash = '';
  base.search = '';
  return new URL(relativeOrAbsolute, base).toString();
}

export async function postAction<T>(
  endpoint: string,
  action: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const actionCallId = makeCallId();
  const url = resolveEndpointUrl(endpoint);

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': actionCallId,
      },
      body: JSON.stringify({ action, args, actionCallId }),
    });
  } catch (err) {
    throw new ActionError(
      'network',
      err instanceof Error && err.message ? `网络异常：${err.message}` : '网络连接失败，请稍后重试',
    );
  }

  let body: { data?: T; error?: Partial<ActionErrorPayload> | string } | null = null;
  try {
    body = (await response.json()) as { data?: T; error?: Partial<ActionErrorPayload> | string };
  } catch {
    body = null;
  }

  if (!response.ok) {
    if (body && body.error && typeof body.error === 'object') {
      const code = isErrorCode(body.error.code) ? body.error.code : mapHttpToErrorCode(response.status);
      const message =
        typeof body.error.message === 'string' && body.error.message.trim()
          ? body.error.message
          : `请求失败（HTTP ${response.status}）`;
      throw new ActionError(code, message, body.error.current);
    }
    const fallbackMessage =
      body && typeof body.error === 'string' && body.error.trim()
        ? body.error
        : `请求失败（HTTP ${response.status}）`;
    throw new ActionError(mapHttpToErrorCode(response.status), fallbackMessage);
  }

  if (body && body.error) {
    if (typeof body.error === 'object') {
      const code = isErrorCode(body.error.code) ? body.error.code : 'server';
      throw new ActionError(
        code,
        typeof body.error.message === 'string' ? body.error.message : '操作失败',
        body.error.current,
      );
    }
    throw new ActionError('server', String(body.error));
  }

  if (!body || !('data' in body)) {
    throw new ActionError('server', '服务返回格式异常，缺少 data 字段');
  }

  return body.data as T;
}

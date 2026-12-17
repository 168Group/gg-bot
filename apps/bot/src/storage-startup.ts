import { HttpError } from '../../../packages/core/src/access.js';
import { StorageRequestError, transientStorageFailure } from '../../../packages/db/src/pocketbase.js';

function canWaitForHost(error: unknown) {
  if (!(error instanceof StorageRequestError)) return false;
  // PocketBase emits a generic 400 if the route cannot load operations.js.
  // Only probe the fixed read-only readiness request. Never replay a rejected write.
  if (error.failure.httpStatus === 400) return error.failure.operation === 'ready' && error.code === 'STORAGE_ACCESS';
  if (!transientStorageFailure(error)) return false;
  // The adapter may classify an HTML access denial as a proxy protocol error.
  const status = error.failure.httpStatus;
  return status === undefined || status < 400 || status === 429 || status >= 500;
}

// Shared by initialization and acquisition. Never use this once a worker owns the guild.
export function storageStartup(waitMs: number, staffPocketHost: boolean) {
  const deadline = Date.now() + waitMs;
  const outageDeadline = deadline + 24 * 60 * 60 * 1000;
  return async function untilReady<T>(what: string, attempt: () => Promise<T>): Promise<T> {
    let warned = false;
    for (let failures = 0; ; failures++) {
      try { return await attempt(); }
      catch (error) {
        const transient = error instanceof StorageRequestError ? transientStorageFailure(error)
          : error instanceof HttpError ? error.statusCode === 503 : error instanceof Error && error.message.includes('already holds this guild lock');
        const now = Date.now();
        const extended = now >= deadline;
        const hostOutage = staffPocketHost && canWaitForHost(error);
        if (!transient && !hostOutage) throw error;
        if (extended && (!hostOutage || now >= outageDeadline)) throw error;
        if (!warned && hostOutage && (extended || (error instanceof StorageRequestError && error.failure.httpStatus === 400))) {
          warned = true;
          console.error('Staff worker offline. Check PocketHost hook logs and authenticated readiness before restarting the worker.');
        }
        const delay = extended ? Math.min(300000, outageDeadline - now) : Math.min(60000, 5000 * 2 ** Math.min(failures, 4));
        console.info(`${what}. Retrying in ${delay / 1000} seconds.`, error instanceof StorageRequestError ? JSON.stringify(error.failure) : '');
        await new Promise(resolve => setTimeout(resolve, delay));
      }
    }
  };
}

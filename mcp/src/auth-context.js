import { AsyncLocalStorage } from "node:async_hooks";

/** @typedef {{ accessToken?: string | null, cliToken?: string | null, workspaceId?: string | null, sub?: string | null, principal?: "oauth" }} AuthContext */

export const authContext = new AsyncLocalStorage();

/** @returns {AuthContext | undefined} */
export function getAuthContext() {
  return authContext.getStore();
}

/**
 * @param {AuthContext} ctx
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 * @template T
 */
export function runWithAuth(ctx, fn) {
  return authContext.run(ctx, fn);
}

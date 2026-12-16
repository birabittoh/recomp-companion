/** `path` without the app's base; a path outside it is returned as is. */
export function stripBase(path: string, base: string): string {
  if (!base) return path;
  if (path === base) return "/";
  return path.startsWith(`${base}/`) ? path.slice(base.length) : path;
}

/**
 * Served at the root of a mounted app's host: replaces the worker of the time the app lived
 * there, drops its shell caches and leaves.
 */
export const RETIRED_SW = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => /^rcomp-shell-[0-9a-f]+$/.test(k)).map((k) => caches.delete(k))))
    .then(() => self.registration.unregister())));
`;

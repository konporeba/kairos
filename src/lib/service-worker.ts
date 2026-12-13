// Native builds have no service worker; the web implementation lives in service-worker.web.ts.

export type ServiceWorkerControls = {
  /** Calls `cb` once a new version is installed and waiting; returns an unsubscribe. */
  onUpdateReady(cb: () => void): () => void;
  /** Activates the waiting version and reloads the page into it. */
  applyUpdate(): void;
};

const noop: ServiceWorkerControls = {
  onUpdateReady: () => () => {},
  applyUpdate: () => {},
};

export function registerServiceWorker(): ServiceWorkerControls {
  return noop;
}

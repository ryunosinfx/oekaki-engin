/**
 * Offline runtime support for the standalone page.
 *
 * The service worker under `src/sw.js` precaches the standalone HTML, CSS and
 * ESM modules. Once its cache is ready, reloads and module fetches work while
 * the browser is offline. This module registers the worker and exposes an
 * offline indicator for the header without touching the editor's data model.
 */

const SERVICE_WORKER_PATH = '../sw.js';

function getOfflinePill(root) {
  return typeof root.getElementById === 'function'
    ? root.getElementById('offline-pill')
    : root.querySelector('#offline-pill');
}

/**
 * Register the offline cache and keep the header indicator synchronized with
 * the browser's online/offline state.
 *
 * @param {{ root?: Document | ShadowRoot }} [options]
 * @returns {{
 *   supported: boolean,
 *   ready: Promise<{ supported: boolean, registration: ServiceWorkerRegistration | null, error?: string }>,
 *   updateIndicator: () => void
 * }}
 */
export function startOfflineMode({ root = document } = {}) {
  const pill = getOfflinePill(root);
  const supported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator;

  function updateIndicator() {
    if (!pill) return;
    const offline = navigator.onLine === false;
    pill.hidden = !offline;
    pill.textContent = offline ? 'オフライン動作中' : '';
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', updateIndicator);
    window.addEventListener('offline', updateIndicator);
  }
  updateIndicator();

  if (!supported) {
    return {
      supported: false,
      ready: Promise.resolve({ supported: false, registration: null }),
      updateIndicator,
    };
  }

  // While offline the active service worker already serves this page from its
  // cache. Avoid issuing a network registration request for sw.js.
  const ready = navigator.onLine === false
    ? Promise.resolve({ supported: true, registration: null })
    : (async () => {
      try {
        const serviceWorkerUrl = new URL(SERVICE_WORKER_PATH, import.meta.url).href;
        const registration = await navigator.serviceWorker.register(serviceWorkerUrl);
        await navigator.serviceWorker.ready;
        return { supported: true, registration };
      } catch (error) {
        console.warn('Canvas Studio offline cache registration failed:', error);
        return {
          supported: true,
          registration: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })();

  return { supported, ready, updateIndicator };
}

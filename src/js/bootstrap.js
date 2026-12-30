/**
 * Standalone page entry point. It mounts the editor's fixed markup from
 * index.html into the document. Embedders import widget-api.js instead, so
 * importing app.js never has side effects in a host application.
 */

import { mountStudio } from './app.js';
import { startOfflineMode } from './offline.js';

const studio = mountStudio({
  root: document,
  host: document,
  tabs: true,
  persistence: true,
});

// Register the precached offline runtime and expose readiness for diagnostics.
const offlineMode = startOfflineMode({ root: document });
studio.offlineMode = offlineMode;
studio.offlineReady = offlineMode.ready;

// Standalone page tests and diagnostics can wait for initial OPFS restoration
// and offline cache installation.
window.__canvasStudio = studio;

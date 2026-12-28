/**
 * Standalone page entry point. It mounts the editor's fixed markup from
 * index.html into the document. Embedders import widget-api.js instead, so
 * importing app.js never has side effects in a host application.
 */

import { mountStudio } from './app.js';

mountStudio({ root: document, host: document, tabs: true });

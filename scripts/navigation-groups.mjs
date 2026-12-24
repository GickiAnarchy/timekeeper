// Compatibility entry point for tests or older consumers. The implementation remains in
// index.js so the browser shell and this module cannot drift into two navigation behaviors.
export { setupNavigationGroups } from './index.js';

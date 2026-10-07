// Vercel serverless entry. The real server lives in dist/ (built from src/),
// so this only re-exports the app as a handler. require.main !== module here,
// so the app never calls listen and the sync scheduler never starts.
const app = require('../dist/index.js').default;

module.exports = app;

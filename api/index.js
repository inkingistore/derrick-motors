// Vercel serverless entry. The real server lives in dist/ (built from src/),
// so this only re-exports the app as a handler. require.main !== module here,
// so the app never calls listen and the sync scheduler never starts.
//
// TEMPORARY diagnostic: a failed deployment reports nothing usable through a
// project-scoped token, so boot and handler errors are returned in the
// response body until the cause is identified.
let app = null;
let bootError = null;

try {
  app = require('../dist/index.js').default;
} catch (err) {
  bootError = err;
}

module.exports = function handler(req, res) {
  if (bootError) {
    res.status(500);
    res.type('text/plain');
    res.send('BOOT FAILURE\n' + (bootError.stack || bootError.message || String(bootError)));
    return;
  }
  try {
    return app(req, res);
  } catch (err) {
    res.status(500);
    res.type('text/plain');
    res.send('HANDLER FAILURE\n' + (err.stack || err.message || String(err)));
  }
};

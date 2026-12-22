const { configuredApp } = require('../server');

const publicErrors = new Set([
  'DB_CA_INVALID','DATA_KEY_REQUIRED','DB_URL_REQUIRED','DB_URL_INVALID',
  'APP_ORIGIN_INVALID','ALLOWED_EMAILS_REQUIRED','GOOGLE_CLIENT_ID_REQUIRED',
]);
let handler;
module.exports = async function fleetApi(req, res) {
  // A warm function shares one bounded Postgres pool across requests.
  if (!handler) {
    try {
      handler = configuredApp(true);
    } catch (error) {
      res.writeHead(503, {'Cache-Control':'no-store','Content-Type':'application/json'});
      res.end(JSON.stringify({error:publicErrors.has(error.code) ? error.code : 'SERVER_CONFIG'}));
      return;
    }
  }
  return handler(req,res);
};

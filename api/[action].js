const { configuredApp } = require('../server');

let handler;
module.exports = async function fleetApi(req, res) {
  // A warm function shares one bounded Postgres pool across requests.
  if (!handler) {
    try {
      handler = configuredApp(true);
    } catch (error) {
      res.writeHead(503, {'Cache-Control':'no-store','Content-Type':'application/json'});
      res.end(JSON.stringify({error:['DB_CA_INVALID','DATA_KEY_REQUIRED'].includes(error.code) ? error.code : 'SERVER_CONFIG'}));
      return;
    }
  }
  return handler(req,res);
};

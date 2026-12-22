const { configuredApp } = require('../server');

let handler;
module.exports = async function fleetApi(req, res) {
  // A warm function shares one bounded Postgres pool across requests.
  if (!handler) {
    try {
      handler = configuredApp(true);
    } catch {
      res.writeHead(503, {'Cache-Control':'no-store','Content-Type':'application/json'});
      res.end(JSON.stringify({error:'Check the production origin, database URL and approved emails.'}));
      return;
    }
  }
  return handler(req,res);
};

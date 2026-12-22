const {copyFileSync, mkdirSync} = require('node:fs');
const {assets} = require('./server');

// Publish only the browser files. The API runs separately as a Vercel Function.
mkdirSync('dist', {recursive:true});
for (const name of assets) copyFileSync(name,'dist/' + name);

const {copyFileSync, mkdirSync} = require('node:fs');
const {assets,assetPath} = require('./server');

// Publish only the browser files. The API runs separately as a Vercel Function.
mkdirSync('dist', {recursive:true});
for (const name of assets) copyFileSync(assetPath(name),'dist/' + name);
copyFileSync('node_modules/@zxing/library/LICENSE','dist/barcode-LICENSE.txt');

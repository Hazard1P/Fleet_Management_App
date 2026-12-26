const {createCipheriv,createDecipheriv,randomBytes,X509Certificate} = require('node:crypto');
const {getCACertificates} = require('node:tls');

function configError(code) {
  return Object.assign(new Error(code), {code});
}

function databaseTLS(input = process.env.PG_CA_CERT) {
  const ssl = {rejectUnauthorized:true,minVersion:'TLSv1.2'};
  if (!input) return ssl;
  const roots = getCACertificates('default');
  try {
    let pem = input.trim().replace(/\\r\\n|\\n/g,'\n');
    if (!pem.startsWith('-----BEGIN')) {
      if (!/^[A-Za-z0-9+/=\s]+$/.test(pem)) throw Error();
      pem = Buffer.from(pem,'base64').toString('utf8').trim();
    }
    const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
    if (!blocks || blocks.join('').replace(/\s/g,'') !== pem.replace(/\s/g,'')) throw Error();
    for (const block of blocks) {
      const cert = new X509Certificate(block);
      if (!cert.ca || Date.now() < Date.parse(cert.validFrom) || Date.now() > Date.parse(cert.validTo)) throw Error();
    }
    ssl.ca = [...roots,...blocks];
    return ssl;
  } catch { throw configError('DB_CA_INVALID'); }
}

function recordProtection(secret = process.env.FLEET_DATA_KEY) {
  if (!/^[0-9a-f]{64}$/i.test(secret || '')) throw configError('DATA_KEY_REQUIRED');
  const key = Buffer.from(secret,'hex');
  return {
    seal(text,context) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm',key,nonce);
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      const bytes = Buffer.concat([nonce,cipher.update(text,'utf8'),cipher.final(),cipher.getAuthTag()]);
      return 'v1.' + bytes.toString('base64url');
    },
    open(value,context) {
      if (!value.startsWith('v1.')) throw configError('DATA_MIGRATION_REQUIRED');
      const encoded=value.slice(3);
      const bytes = Buffer.from(encoded,'base64url');
      // Buffer decoding tolerates non-alphabet characters. Require our exact envelope.
      if (bytes.length<28 || bytes.toString('base64url')!==encoded) throw configError('DATA_VERIFY_FAILED');
      const cipher = createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12),{authTagLength:16});
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      cipher.setAuthTag(bytes.subarray(-16));
      try {
        return Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]).toString('utf8');
      } catch { throw configError('DATA_VERIFY_FAILED'); }
    },
  };
}

module.exports = {databaseTLS,recordProtection};

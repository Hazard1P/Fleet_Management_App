const {randomUUID} = require('node:crypto');

const slots = new Set(['frontLeft','frontRight','rearLeft','rearRight','odometer','vin','keys']);
function jpeg(value,limit) {
  if (typeof value!=='string' || value.length>limit || !value.startsWith('/9j/')) return false;
  const bytes = Buffer.from(value,'base64');
  return bytes.length>32 && bytes.readUInt16BE(bytes.length-2)===0xffd9 && bytes.toString('base64')===value;
}

function photoStore(query,protection) {
  return async (owner,body,json)=>{
    const {id,slot,action,version,thumb,image} = body || {};
    if (typeof id!=='string' || !id || (!['list','inventory'].includes(action) && !slots.has(slot))) return json(400);
    const key = [owner,id];
    if (!(await query('SELECT 1 FROM calls WHERE owner=? AND id=?',key)).length) return json(404);
    const open = (row,field)=>protection.open(row[field],['photo',...key,row.slot,row.version,field]);
    if (action==='inventory') {
      const photos=await query('SELECT slot,version FROM photos WHERE owner=? AND id=?',key);
      return json(200,{photos});
    }
    if (action==='list') {
      const rows = await query('SELECT slot,version,thumb FROM photos WHERE owner=? AND id=?',key);
      return json(200,{photos:rows.map(row=>({...row,thumb:open(row,'thumb')}))});
    }
    if (typeof version!=='string') return json(400);
    const target = [...key,slot,version];
    if (action==='view') {
      const [row] = await query('SELECT slot,version,image FROM photos WHERE owner=? AND id=? AND slot=? AND version=?',target);
      return row ? json(200,{image:open(row,'image')}) : json(409);
    }
    if (action==='remove') {
      const rows = await query('DELETE FROM photos WHERE owner=? AND id=? AND slot=? AND version=? RETURNING slot',target);
      return json(rows.length ? 200 : 409);
    }
    if (action!=='save' || !jpeg(thumb,80000) || !jpeg(image,2400000)) return json(400);
    const next = randomUUID();
    const seal = (value,field)=>protection.seal(value,['photo',...key,slot,next,field]);
    const values = [next,seal(thumb,'thumb'),seal(image,'image')];
    const rows = version ?
      await query('UPDATE photos SET version=?,thumb=?,image=? WHERE owner=? AND id=? AND slot=? AND version=? RETURNING version',[...values,...target]) :
      await query('INSERT INTO photos(owner,id,slot,version,thumb,image) VALUES(?,?,?,?,?,?) ON CONFLICT(owner,id,slot) DO NOTHING RETURNING version',[...key,slot,...values]);
    return rows.length ? json(200,{version:next}) : json(409);
  };
}

function postgresPhotos(pool,protection) {
  return photoStore(async (sql,params)=>{
    let index = 0;
    const statement = sql.replace(/\b(calls|photos)\b/g,'fleet_private.$1').replace(/\?/g,()=>'$'+(++index));
    return (await pool.query(statement,params)).rows;
  },protection);
}
module.exports = {photoStore,postgresPhotos};

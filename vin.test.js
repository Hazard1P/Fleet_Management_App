const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=require('node:fs').readFileSync('vin.js','utf8');
const vin='1HGCM82633A004352';

test('barcode values must contain a complete VIN without ambiguous letters',()=>{
  const {barcodeVin}=vm.runInNewContext(source+';({barcodeVin})');
  for (const raw of [vin,'VIN: '+vin.toLowerCase(),'I'+vin,'1V'+vin]) assert.equal(barcodeVin(raw),vin);
  for (const raw of ['',vin.slice(1),'part '+vin,vin.replace('H','Q'),vin.replace('H','O'),'00000000000000000'])
    assert.equal(barcodeVin(raw),'');
});

test('unreadable, conflicting and stale VIN scans leave the call alone',async()=>{
  for (const [id,values] of [['A',[]],['A',[vin]],['A',[vin,'WBX73EF04P5X64914']],['B',[vin]]]) {
    let closed=false,asked=false;
    const context={
      window:{BarcodeDetector:true},
      BarcodeDetector:class {detect(){return values.map(rawValue=>({rawValue}));}},
      createImageBitmap:async()=>({close(){closed=true;}}),
      getInvoiceJob:()=>({id,vin:'previous'}),
      confirm:()=>{asked=true;return false;},
      document:{createElement(){throw Error('unavailable');}},
      status:{isConnected:true}
    };
    await vm.runInNewContext(source+";scanVin({size:40},'A',status)",context);
    assert.equal(closed,true);
    assert.equal(asked,id==='A' && values.length===1);
    if (asked) assert.equal(context.status.textContent,'Existing VIN kept.');
    assert.doesNotMatch(context.status.textContent,/Check against/);
  }
});

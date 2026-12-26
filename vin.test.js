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

test('vehicle lookup sends only the masked pattern and returns a minimal vehicle description',async()=>{
  const {vehicleLookup}=require('./vehicle-lookup');
  let requests=0;
  const request=async(url,options)=>{
    requests++;
    assert.equal(url,'https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/1HGCM826*3A?format=json');
    assert.equal(options.redirect,'error');
    return {ok:true,json:async()=>({Results:[{ErrorCode:'6',ModelYear:'2003',Make:'HONDA',Model:'Accord',VIN:vin}]})};
  };
  assert.equal((await vehicleLookup(vin,request)).status,400);
  assert.deepEqual(await vehicleLookup('1HGCM826*3A',request),{status:200,data:{vehicle:'2003 HONDA Accord'}});
  assert.equal(requests,1);
  assert.equal((await vehicleLookup('1HGCM826*3A',async()=>{throw Error()})).status,503);
});

test('VIN autofill respects opt-in, existing edits and active account',async()=>{
  for (const mode of ['off','auto','edited','changed account','changed VIN']) {
    const job={vin,vehicle:''};
    const account={user:{owner:'a'}};
    const message={dataset:{},isConnected:true};
    const input={value:'',dispatchEvent(){job.vehicle=this.value;}};
    let requests=0;
    const context={job,account,Event,getInvoiceJob:()=>job,
      document:{querySelector:s=>s==='#vinLookupStatus'?message:input},
      api:async(path,body)=>{
        requests++;
        assert.equal(body.pattern,'1HGCM826*3A');
        if (mode==='edited') job.vehicle='dispatch';
        if (mode==='changed account') account.user.owner='b';
        if (mode==='changed VIN') job.vin='WBX73EF04P5X64914';
        return {vehicle:'2003 HONDA Accord'};
      }};
    await vm.runInNewContext(source+(mode==='off'?'':";vinLookupOwner='a'")+';updateVinLookup(job)',context);
    assert.equal(requests,mode==='off'?0:1);
    assert.equal(job.vehicle,mode==='auto'?'2003 HONDA Accord':mode==='edited'?'dispatch':'');
  }
});

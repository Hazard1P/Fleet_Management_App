// Never forward a full VIN, operator identifier or call details to vPIC.
async function vehicleLookup(pattern,request=fetch) {
  if (typeof pattern!=='string' || !/^[A-HJ-NPR-Z0-9]{8}\*[A-HJ-NPR-Z0-9]{2}$/.test(pattern))
    return {status:400};
  try {
    const response=await request('https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/'+pattern+'?format=json',
      {redirect:'error',credentials:'omit',signal:AbortSignal.timeout(7000)});
    if (!response.ok) return {status:503};
    const rows=(await response.json()).Results;
    const row=rows?.[0];
    // Code 6 denotes an incomplete VIN, expected for a masked pattern.
    if (rows?.length!==1 || !/^(0|6)$/.test(String(row?.ErrorCode)) ||
        !/^\d{4}$/.test(row.ModelYear) || Number(row.ModelYear)<1981 ||
        Number(row.ModelYear)>new Date().getFullYear()+2 ||
        ![row.Make,row.Model].every(v=>typeof v==='string' && /^[\p{L}\d][\p{L}\d .&'()+/-]{0,59}$/u.test(v)))
      return {status:422};
    return {status:200,data:{vehicle:[row.ModelYear,row.Make,row.Model].join(' ')}};
  } catch { return {status:503}; }
}
module.exports={vehicleLookup};

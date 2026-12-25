// Keep pins inside the owner-scoped encrypted call. A bad pin must never
// prevent the rest of a dispatch or an operator's work from syncing.
function validateMapPins(call) {
  if (!Object.hasOwn(call,'pins')) return call;
  const sources=new Set([call.originalMessageId,call.messageId,
    ...(Array.isArray(call.mailIds)?call.mailIds:[])]);
  const pins={};
  for (const key of ['location','destination']) {
    const pin=call.pins?.[key];
    if (!pin || typeof call[key]!=='string' || !call[key].trim() || pin.address!==call[key]) continue;
    const {lat,lng,messageId,received}=pin;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
        Math.abs(lat)>90 || Math.abs(lng)>180 || (!lat && !lng)) continue;
    if (typeof messageId!=='string' || !messageId.trim() || !sources.has(messageId) ||
        !Number.isFinite(received) || received<0) continue;
    // A displayed coordinate pair must agree with the navigation target.
    const pair=pin.address.match(/^\s*([+-]?[\d.]+)\s*,\s*([+-]?[\d.]+)\s*$/);
    if (pair && (+pair[1]!==lat || +pair[2]!==lng)) continue;
    pins[key]={lat,lng,address:pin.address,coordinateOnly:pin.coordinateOnly===true,messageId,received};
  }
  if (Object.keys(pins).length) call.pins=pins;
  else delete call.pins;
  return call;
}
module.exports={validateMapPins};

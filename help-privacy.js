// Shared by the browser and the server. Never return the matched value.
function privateHelpText(value) {
  const text=value.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\s+/gu,' ');
  return [
    /@|https?:\/\/|www\.|\b(?:mailto|tel):/i,
    /\b[A-HJ-NPR-Z0-9]{17}\b/i, // VIN
    /(?:\d[\s().+\/-]*){7}/, // phones, card numbers and long references
    /\d{5,}|#\s*\d|\b\d{2,4}-\d{4,}\b/,
    /[+-]?\d{1,2}\.\d+\s*[, ]\s*[+-]?\d{1,3}\.\d+/,
    /\b[A-Z]\d[A-Z][ -]?\d[A-Z]\d\b/i,
    /\b\d{1,5}\s+(?:[\p{L}\d.'-]+\s+){1,5}(?:st|street|ave|avenue|road|rd|blvd|boulevard|drive|dr|way|hwy|highway|lane|ln|crescent|ct|court|place|pl)\b/iu,
    /\b(?:call|job|invoice|file|badge|claim|slip|auth(?:orization)?|plate|vin|pin|cvv)\s*(?:id|no\.?|number)?\s*(?:is\s+|[:#=-]\s*)?[a-z-]*\d/i,
    /\b(?:customer|owner|driver|name|phone|address|plate|vin|pickup|destination|bill to|ro info|vehicle info)\s*(?:[:#=]|is\s+\S)/i,
    /\b(?:password|passcode|secret|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|bearer|private key)\b/i,
    /[a-z0-9_-]{28,}/i
  ].some(pattern=>pattern.test(text));
}
if (typeof module!=='undefined') module.exports={privateHelpText};

// Compare locally with known call details. Never include these values in an API request.
function matchesCallDetail(question,jobs) {
  const normalize=value=>String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const text=normalize(question);
  return jobs.some(job=>[job.customer,job.phone,job.vin,job.location,job.destination,
    job.badgeNumber,job.fileNumber,job.payment?.invoiceNumber,job.payment?.authorization,job.payment?.slip]
    .some(value=>{
      const detail=normalize(value);
      return detail.length>=4 && text.includes(detail);
    }));
}

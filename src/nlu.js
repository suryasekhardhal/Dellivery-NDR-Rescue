// Rule-based and fully local, so no customer text leaves the server.
const R = {
  optout: /^\W*stop\W*$|\bstop (messag|send|bhej)|unsubscribe/i,
  abuse: /idiot|useless|go to hell|worst|bekaa?r|pagal|बेकार|பயனற்ற/i,
  promise: /discount|refund|% ?off|free delivery|छूट|रिफंड|தள்ளுபடி/i,
  offtopic: /match|cricket|score|recommend|phone batao|मैच|மேட்ச்/i,
  prepaid: /pay.*online|online pay|\bupi\b|prepaid|ऑनलाइन|ஆன்லைன/i,
  rto: /never ordered|don'?t want|return it|cancel|order hi nahi|nahi chahiye|wapas|वापस|रद्द|ऑर्डर नहीं|ரத்து|ஆர்டர் செய்யவில்லை|வேண்டாம்|திருப்பி/i,
  yes: /^\s*(yes|yeah|ok|haa?n|correct|sahi|हाँ|हां|सही|ஆம்|சரி)/i,
  no: /^\s*(no\b|nahi|galat|नहीं|गलत|இல்லை|தவறு)/i
};
export const is = (name, t) => R[name].test(t);

export function language(t, current) {
  if (/[\u0B80-\u0BFF]/.test(t)) return 'ta';
  if (/[\u0900-\u097F]/.test(t)) return 'hi';
  if (/\b(hai|hoon|nahi|tha|karo|lunga|jao|bhej|kal|parso|haan|tum|kya|aaj|chahiye)\b/i.test(t)) return 'hinglish';
  return /^\W*(stop|ok)\W*$/i.test(t) || !/[a-z]/i.test(t) ? current : 'en';
}
export function when(t) {
  const day = /day after tomorrow|\bparso|परसों|நாளை மறுநாள்/i.test(t) ? 2
    : /tomorrow|\bkal\b|कल|நாளை/i.test(t) ? 1
    : /\btoday\b|\baaj\b|आज|இன்று/i.test(t) ? 0 : undefined;
  const slot = /morning|subah|सुबह|காலை/i.test(t) ? 'morning'
    : /afternoon|dopahar|दोपहर|மதியம்/i.test(t) ? 'afternoon'
    : /evening|sha+m\b|शाम|மாலை/i.test(t) ? 'evening' : undefined;
  return { day, slot };
}
export function address(t) {
  const pincode = t.match(/(?<!\d)\d{5,7}(?!\d)/)?.[0];
  if (!pincode) return null;
  const body = t.replace(/^.*?(It is |Full address:|[.।]\s+(?=Flat|House|Plot|B-|\d))/i, '')
    .replace(/,?\s*(pin ?code|pin|पिनकोड|பின்கோடு)?\s*[:-]?\s*(?<!\d)\d{5,7}(?!\d).*$/i, '');
  const parts = body.split(',').map(s => s.trim()).filter(Boolean);
  const mark = /^(near|landmark)\s+|\s*(ke paas|के पास|அருகில்)$/i;
  const landmark = parts.find(p => mark.test(p))?.replace(mark, '');
  const line1 = parts.filter(p => !mark.test(p)).join(', ');
  return { pincode, landmark, line1: /\d/.test(line1) ? line1 : undefined };
}

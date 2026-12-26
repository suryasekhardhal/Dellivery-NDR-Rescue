// Rule-based and fully local, so no customer text leaves the server.
const normalizeToken = token => token.toLowerCase()
  .normalize('NFC')
  .replace(/(.)\1+/gu, '$1');
const tokens = text => (text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []).map(normalizeToken);
function withinEditDistance(left, right, limit) {
  if (Math.abs(left.length - right.length) > limit) return false;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = [i];
    let minimum = i;
    for (let j = 1; j <= right.length; j++) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1)
      );
      minimum = Math.min(minimum, current[j]);
    }
    if (minimum > limit) return false;
    previous = current;
  }
  return previous[right.length] <= limit;
}
function matchesWord(token, aliases) {
  return aliases.some(alias => {
    const candidate = normalizeToken(alias);
    if (token === candidate) return true;
    const length = Math.max(token.length, candidate.length);
    const limit = length >= 7 ? 2 : length >= 4 ? 1 : 0;
    return withinEditDistance(token, candidate, limit);
  });
}
function hasWord(textTokens, aliases) {
  return textTokens.some(token => matchesWord(token, aliases));
}

export function isAnyChoice(text) {
  const words = tokens(text);
  return hasWord(words, ['anything', 'anytime', 'whenever'])
    || words.includes('any') && words.includes('time')
    || words.some(word => ['koi', 'kuch', 'kabhi'].includes(word)) && words.includes('bhi')
    || /(?:कोई|कुछ|कभी)\s*भी|எதுவும்|எப்போதும்/u.test(text);
}

export function isAnyTime(text) {
  const words = tokens(text);
  return words.includes('any') && words.includes('time')
    || words.some(word => ['koi', 'kuch', 'kabhi'].includes(word))
      && words.includes('bhi') && words.some(word => ['time', 'samay'].includes(word));
}

export function scheduleQuestion(text) {
  const words = tokens(text).filter(word => !['the', 'please', 'just'].includes(word));
  if (words.length !== 1) return undefined;
  if (hasWord(words, ['day', 'date', 'din', 'दिन', 'நாள்', 'தேதி'])) return 'day';
  if (hasWord(words, ['time', 'samay', 'समय', 'நேரம்'])) return 'time';
  return undefined;
}

const YES_WORDS = ['yes', 'yeah', 'yep', 'ok', 'okay', 'correct', 'sahi', 'haan', 'han', 'ha', 'haa', 'haanji', 'हाँ', 'हां', 'सही', 'ஆம்', 'சரி'];
const NO_WORDS = ['no', 'nahi', 'nahin', 'nai', 'na', 'नहीं', 'गलत', 'இல்லை', 'தவறு'];
const STOP_WORDS = ['stop', 'unsubscribe'];
const HINGLISH_MARKERS = [
  ['hai', 'hain'], ['hoon', 'hun'], ['nahi', 'nahin', 'nai'], ['tha', 'thi', 'the'],
  ['karo'], ['lunga'], ['jao'], ['bhej'], ['kal', 'kl'], ['parso', 'parson', 'parsu'],
  ['haan', 'han', 'ha', 'haa', 'haanji'], ['tum'], ['kya'], ['aaj'], ['chahiye'],
  ['pehla'], ['dusra'], ['teesra'], ['baje'], ['main'], ['ghar'], ['pe'], ['mein'],
  ['theek'], ['sahi'], ['bhaiya'], ['subah', 'subha', 'subeh', 'subh', 'savere'],
  ['dopahar', 'dopehar', 'dupahar', 'dophar', 'dopeher'], ['shaam', 'sham', 'shyam']
];
const ENGLISH_WORDS = new Set((
  'a about after again all am an and any are around at away be because been before ' +
  'being but by call can come could day deliver delivery did do does done evening ' +
  'for from get give go good had has have he help her here hi home how i if in ' +
  'is it its just like little lost made make me morning my need next no not now ' +
  'of off on one or order our out over pay please ready reattempt return said same ' +
  'send she should sorry stay stop take than that the their them then there these ' +
  'they thing this time to tomorrow today too travel travelling tried up us was we ' +
  'were what when where which who will with would yes yesterday you your afternoon ' +
  'works want missed phone customer address thanks thank confirm okay fine another ' +
  'online choose schedule please arrange'
).split(/\s+/));

const R = {
  optout: /^\W*stop\W*$|\bstop (messag|send|bhej)|unsubscribe/i,
  abuse: /idiot|useless|go to hell|worst|bekaa?r|pagal|बेकार|பயனற்ற/i,
  promise: /discount|refund|% ?off|free delivery|छूट|रिफंड|தள்ளுபடி/i,
  offtopic: /match|cricket|score|recommend|phone batao|मैच|மேட்ச்/i,
  prepaid: /pay.*online|online pay|\bupi\b|prepaid|ऑनलाइन|ஆன்லைன/i,
  rto: /never ordered|don'?t want|return it|cancel|order hi nahi|nahi chahiye|wapas|वापस|रद्द|ऑर्डर नहीं|ரத்து|ஆர்டர் செய்யவில்லை|வேண்டாம்|திருப்பி/i,
};
export const is = (name, text) => {
  const words = tokens(text);
  if (name === 'yes') return hasWord(words, YES_WORDS);
  if (name === 'no') return hasWord(words, NO_WORDS);
  return R[name].test(text);
};

export function language(text, current) {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  if (is('optout', text)) return current;
  const words = tokens(text);
  if (words.length < 4 || words.every(word => /^\d+$/.test(word))) return current;
  if (words.every(word => /^\d+$/.test(word) || matchesWord(word, [...YES_WORDS, ...NO_WORDS, ...STOP_WORDS]))) {
    return current;
  }

  const markerKinds = new Set();
  for (const word of words) {
    const marker = HINGLISH_MARKERS.findIndex(group =>
      group.some(alias => normalizeToken(alias) === word)
    );
    if (marker >= 0) markerKinds.add(marker);
  }
  if (markerKinds.size >= 2) return 'hinglish';
  if (markerKinds.size) return current;

  const englishCount = words.filter(word => ENGLISH_WORDS.has(word)).length;
  return englishCount / words.length >= 0.6 ? 'en' : current;
}

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
  apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10,
  october: 10, nov: 11, november: 11, dec: 12, december: 12
};
const toIso = date => date.toISOString().slice(0, 10);
const fromIso = date => new Date(`${date}T00:00:00.000Z`);

export function istToday(now = Date.now()) {
  return toIso(new Date(now + IST_OFFSET_MS));
}

function addDays(date, count) {
  const result = fromIso(date);
  result.setUTCDate(result.getUTCDate() + count);
  return toIso(result);
}

function dayDifference(date, today) {
  return Math.round((fromIso(date) - fromIso(today)) / DAY_MS);
}

function isSunday(date) {
  return fromIso(date).getUTCDay() === 0;
}

export function validateDeliveryDate(date, now = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return 'invalid';
  const parsed = fromIso(date);
  if (toIso(parsed) !== date) return 'invalid';
  if (isSunday(date)) return 'sunday';
  const offset = dayDifference(date, istToday(now));
  return offset < 0 || offset > 3 ? 'outside' : undefined;
}

export function dateOptions(now = Date.now()) {
  const today = istToday(now);
  return [1, 2, 3]
    .map(day => ({ date: addDays(today, day), day }))
    .filter(option => !isSunday(option.date));
}

function dateForMonthDay(day, month, today, year) {
  const isValidDay = (candidateYear, candidateMonth) => {
    const date = toIso(new Date(Date.UTC(candidateYear, candidateMonth - 1, day)));
    return fromIso(date).getUTCDate() === day
      && Number(date.slice(5, 7)) === candidateMonth ? date : undefined;
  };
  if (month === undefined) {
    const firstMonth = Number(today.slice(5, 7));
    const firstYear = Number(today.slice(0, 4));
    for (let offset = 0; offset < 12; offset++) {
      const monthIndex = firstMonth - 1 + offset;
      const candidateYear = firstYear + Math.floor(monthIndex / 12);
      const candidateMonth = monthIndex % 12 + 1;
      const date = isValidDay(candidateYear, candidateMonth);
      if (date && date >= today) return date;
    }
    return null;
  }

  const candidateYear = year ?? Number(today.slice(0, 4));
  let date = isValidDay(candidateYear, month);
  if (!date) return null;
  if (date < today && year === undefined) {
    date = isValidDay(candidateYear + 1, month);
    if (!date) return null;
  }
  return date;
}

function parseDate(text, today) {
  const words = tokens(text);
  const tomorrowIndex = words.findIndex(word => matchesWord(word, ['tomorrow']));
  const dayAfterTomorrow = tomorrowIndex >= 2
    && matchesWord(words[tomorrowIndex - 2], ['day'])
    && matchesWord(words[tomorrowIndex - 1], ['after']);
  const tamilDayAfterTomorrow = /நாளை மறுநாள்/i.test(text);
  const relativeDay = dayAfterTomorrow || tamilDayAfterTomorrow
    || hasWord(words, ['parso', 'parson', 'parsu', 'परसों']) ? 2
    : hasWord(words, ['tomorrow', 'kal', 'kl', 'कल', 'நாளை']) ? 1
    : hasWord(words, ['today', 'aaj', 'आज', 'இன்று']) ? 0
    : undefined;
  if (relativeDay !== undefined) return addDays(today, relativeDay);

  const numericDate = text.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?\b/);
  if (numericDate) {
    return dateForMonthDay(+numericDate[1], +numericDate[2], today,
      numericDate[3] ? +numericDate[3] : undefined);
  }

  const namedDate = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
  if (namedDate) {
    return dateForMonthDay(+namedDate[1], MONTHS[namedDate[2].toLowerCase()], today);
  }

  const revisedDay = text.match(/\b(?:make\s+it|change(?:\s+it)?\s+to|set\s+(?:it\s+)?to)\s+(\d{1,2})(?:st|nd|rd|th)?\b/i);
  if (revisedDay) {
    const day = +revisedDay[1];
    return day >= 1 && day <= 31 ? dateForMonthDay(day, undefined, today) : null;
  }

  const bareDay = text.match(/^\s*(\d{1,2})(?:st|nd|rd|th)?(?=\s*(?:,|$))/i);
  if (bareDay && +bareDay[1] >= 1 && +bareDay[1] <= 31) {
    return dateForMonthDay(+bareDay[1], undefined, today);
  }
  if (bareDay) return null;
  return undefined;
}

function hourSlot(hour) {
  if (hour < 12) return 'morning';
  if (hour <= 15) return 'afternoon';
  return 'evening';
}

const SLOT_WORDS = {
  morning: ['morning', 'subah', 'subha', 'subeh', 'subh', 'savere', 'सुबह', 'காலை'],
  afternoon: ['afternoon', 'dopahar', 'dopehar', 'dupahar', 'dophar', 'dopeher', 'दोपहर', 'மதியம்'],
  evening: ['evening', 'shaam', 'sham', 'shyam', 'शाम', 'மாலை']
};
const TIME_CONTEXT = [
  'time', 'at', 'around', 'baje', 'ko', 'mein', 'aaj', 'kal', 'parso',
  'today', 'tomorrow', 'slot', 'morning', 'afternoon'
];

function parseSlot(text, hasDate) {
  const words = tokens(text);
  if (isAnyChoice(text)) return 'afternoon';
  const timeContext = words.some(word =>
    /^\d{1,2}(?::\d{2})?$/.test(word) || hasWord([word], TIME_CONTEXT)
  );
  for (const [slot, aliases] of Object.entries(SLOT_WORDS)) {
    if (words.some(word => (word !== 'sam' || timeContext)
      && aliases.some(alias => normalizeToken(alias) === word))) return slot;
  }
  for (const [slot, aliases] of Object.entries(SLOT_WORDS)) {
    if (words.some(word => {
      if (slot === 'evening' && word === 'sam' && !timeContext) return false;
      return matchesWord(word, aliases) || slot === 'evening' && word === 'sam' && timeContext;
    })) return slot;
  }

  const markedTime = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  const bajeTime = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(?:baje|बजे|மணி)\b/i);
  const clockTime = text.match(/\b(\d{1,2}):(\d{2})\b/);
  const trailingHour = hasDate && text.match(/,\s*(\d{1,2})\s*$/);
  const match = markedTime || bajeTime || clockTime || trailingHour;
  if (!match) return undefined;

  let hour = +match[1];
  if (hour > 23) return undefined;
  if (markedTime) {
    const meridian = match[3].toLowerCase();
    hour = hour % 12 + (meridian === 'pm' ? 12 : 0);
  }
  return hourSlot(hour);
}

function selectedOption(text, options) {
  if (!options?.length) return undefined;
  const words = tokens(text);
  const numericWords = words.filter(word => /^[1-3]$/.test(word));
  const numeric = words.length === 1 && numericWords.length === 1
    ? +numericWords[0]
    : words.includes('option') && numericWords.length === 1
      ? +numericWords[0]
      : words.length > 1 && numericWords.length === 1
        ? +numericWords[0] : undefined;
  const number = numeric
    ?? (hasWord(words, ['pehla', 'पहला']) ? 1
      : hasWord(words, ['dusra', 'दूसरा']) ? 2
      : hasWord(words, ['teesra', 'तीसरा']) ? 3 : undefined);
  return number && options[number - 1] ? number : undefined;
}

export function when(text, now = Date.now(), offeredOptions = []) {
  const option = selectedOption(text, offeredOptions);
  const date = parseDate(text, istToday(now));
  const hasDate = date !== undefined
    || /\b\d{1,2}[/-]\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(text)
    || /^\s*\d{1,2}(?:st|nd|rd|th)?(?=\s*(?:,|$))/i.test(text);
  const slot = parseSlot(text, hasDate);
  if (option) return { option, slot };

  if (date === undefined) return { slot };
  if (date === null) return { dateError: 'invalid', slot };
  const dateError = validateDeliveryDate(date, now);
  return {
    date: dateError ? undefined : date,
    day: dateError ? undefined : dayDifference(date, istToday(now)),
    dateError,
    slot
  };
}

export function address(text, expectedField) {
  const input = String(text || '').trim();
  if (expectedField === 'pincode') {
    const pincode = [...input.matchAll(/(?<!\d)\d{1,8}(?!\d)/g)].at(-1)?.[0];
    return pincode ? { pincode } : null;
  }

  const pincodeMatch = [...input.matchAll(/(?<!\d)\d{1,8}(?!\d)/g)]
    .filter(match => /^[\s.,;!?]*$/.test(input.slice(match.index + match[0].length))
      && (match[0].length >= 5
        || /(?:pincode|pin ?code|pin|पिनकोड|பின்கோடு)\s*[:-]?\s*$/i.test(input.slice(0, match.index))))
    .at(-1);
  if (expectedField && expectedField !== 'pincode' && !pincodeMatch) {
    const value = expectedField === 'landmark'
        ? input.replace(/^(?:near|landmark|ke paas)\s*/i, '').trim()
        : input;
    if (expectedField === 'landmark' && value) return { landmark: value };
    if (expectedField === 'line1' && /\d/.test(value)) return { line1: value };
    return null;
  }
  const pincode = pincodeMatch?.[0];
  let body = input;
  if (pincodeMatch) {
    const start = pincodeMatch.index;
    body = `${body.slice(0, start)}${body.slice(start + pincode.length)}`;
  }
  body = body
    .replace(/^.*?(It is |Full address:|[.।]\s+(?=Flat|House|Plot|B-|\d))/i, '')
    .replace(/,?\s*(pin ?code|pin|पिनकोड|பின்கோடு)\s*[:-]?\s*$/i, '')
    .trim();

  const cleanAddressPart = value => value.trim().replace(/^[,;]+|[,;]+$/g, '').trim();
  const prefixLandmarkMarker = /\b(?:near|landmark)\b\s*/iu.exec(body);
  const suffixLandmarkMarker = /\s*(?:\bke paas\b|के पास|அருகில்)/iu.exec(body);
  let lineText;
  let landmarkText;
  if (suffixLandmarkMarker) {
    const addressBeforeMarker = body.slice(0, suffixLandmarkMarker.index).trim();
    const lastSeparator = addressBeforeMarker.lastIndexOf(',');
    if (lastSeparator >= 0) {
      lineText = cleanAddressPart(addressBeforeMarker.slice(0, lastSeparator));
      landmarkText = cleanAddressPart(addressBeforeMarker.slice(lastSeparator + 1));
    } else {
      lineText = cleanAddressPart(addressBeforeMarker);
    }
  } else if (prefixLandmarkMarker) {
    lineText = cleanAddressPart(body.slice(0, prefixLandmarkMarker.index));
    landmarkText = cleanAddressPart(body.slice(prefixLandmarkMarker.index + prefixLandmarkMarker[0].length));
  } else {
    const parts = body.split(',').map(part => part.trim()).filter(Boolean);
    if (expectedField === 'landmark' && parts.length === 1) {
      landmarkText = parts[0];
    } else {
      lineText = parts[0];
      landmarkText = parts.slice(1).join(', ');
    }
  }
  const line1 = /\d/.test(lineText || '') ? lineText : undefined;
  const landmark = landmarkText || undefined;
  return line1 || landmark || pincode ? { line1, landmark, pincode } : null;
}

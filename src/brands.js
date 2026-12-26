import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const configFile = fileURLToPath(new URL('../config/brands.json', import.meta.url));
const languages = new Set(['en', 'hinglish', 'hi', 'ta']);
const actions = new Set(['reattempt', 'address', 'prepaid', 'rto']);
const tones = new Set(['formal', 'friendly']);
const fields = new Set([
  'languages', 'allowed_actions', 'tone', 'greeting_name', 'max_reminders'
]);

function invalid(message) {
  throw new Error(`Invalid brand configuration: ${message}`);
}

function validateList(brand, field, values, allowed, required) {
  if (!Array.isArray(values) || (required && values.length === 0)) {
    invalid(`"${brand}.${field}" must be a ${required ? 'non-empty ' : ''}array`);
  }
  const seen = new Set();
  for (const value of values) {
    if (!allowed.has(value)) {
      invalid(`"${brand}.${field}" contains unsupported value ${JSON.stringify(value)}`);
    }
    if (seen.has(value)) invalid(`"${brand}.${field}" contains duplicate value ${JSON.stringify(value)}`);
    seen.add(value);
  }
  return [...values];
}

function validateEntry(name, entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    invalid(`"${name}" must be an object`);
  }
  for (const field of Object.keys(entry)) {
    if (!fields.has(field)) invalid(`"${name}" has unknown field "${field}"`);
  }
  for (const field of fields) {
    if (!Object.hasOwn(entry, field)) invalid(`"${name}" is missing required field "${field}"`);
  }
  if (!tones.has(entry.tone)) {
    invalid(`"${name}.tone" must be "formal" or "friendly"`);
  }
  if (typeof entry.greeting_name !== 'string' || !entry.greeting_name.trim()) {
    invalid(`"${name}.greeting_name" must be a non-empty string`);
  }
  if (!Number.isSafeInteger(entry.max_reminders) || entry.max_reminders < 0) {
    invalid(`"${name}.max_reminders" must be a non-negative integer`);
  }
  return Object.freeze({
    languages: Object.freeze(validateList(name, 'languages', entry.languages, languages, true)),
    allowed_actions: Object.freeze(validateList(
      name, 'allowed_actions', entry.allowed_actions, actions, false
    )),
    tone: entry.tone,
    greeting_name: entry.greeting_name.trim(),
    max_reminders: entry.max_reminders
  });
}

export function loadBrandConfig(path = configFile) {
  let contents;
  try {
    contents = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Error(`Unable to read brand configuration at ${path}: ${error.message}`, {
      cause: error
    });
  }

  let parsed;
  try {
    parsed = JSON.parse(contents);
  } catch (error) {
    throw new Error(`Invalid brand configuration at ${path}: ${error.message}`, {
      cause: error
    });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    invalid('the root value must be an object keyed by brand name');
  }
  if (!Object.hasOwn(parsed, 'default')) invalid('a "default" entry is required');

  const normalizedNames = new Set();
  const validated = Object.create(null);
  for (const [name, entry] of Object.entries(parsed)) {
    if (!name.trim() || name !== name.trim()) invalid(`brand name ${JSON.stringify(name)} is invalid`);
    const normalizedName = name.toLowerCase();
    if (normalizedNames.has(normalizedName)) {
      invalid(`brand name "${name}" duplicates a case-insensitive brand name`);
    }
    normalizedNames.add(normalizedName);
    validated[name] = validateEntry(name, entry);
  }
  return Object.freeze(validated);
}

export const brandConfigs = loadBrandConfig();
const configsByName = new Map(
  Object.entries(brandConfigs)
    .filter(([name]) => name !== 'default')
    .map(([name, config]) => [name.toLowerCase(), config])
);

export function getBrandConfig(brandName) {
  return (typeof brandName === 'string' && configsByName.get(brandName.trim().toLowerCase()))
    || brandConfigs.default;
}

// Builds a sample request body from a JSON schema, so each form starts with something sendable.
import { latestId, resourceForField } from './ids.js';

const ID_PATTERN = '^[A-Za-z0-9_-]+$';

// Sample values for the string patterns the ICT10 API uses.
const PATTERN_SAMPLES = {
  '^\\+91[6-9]\\d{9}$': '+919876543210',
  '^[A-Z0-9-]{2,20}$': 'DEMO-01',
  '^[A-Z0-9-]{2,12}$': 'DEMO1',
  '^[A-Z0-9-]{3,30}$': 'DEMO-SKU-1',
  '^\\d{6}$': '123456',
  '^[1-9]\\d{5}$': '500001',
  '^#[0-9a-fA-F]{6}$': '#4F46E5',
  '^\\d{4}-\\d{2}-\\d{2}$': null, // filled with a date below
  '^[0-9]{2}[A-Z0-9]{13}$': '36ABCDE1234F1Z5',
  '^[a-z0-9_.]+$': 'demo.event',
  '^[A-Za-z0-9]{6,30}$': 'DEMOREF123',
  '^([01]\\d|2[0-3]):[0-5]\\d$': '18:30',
  '^\\d{9,18}$': '000123456789',
  '^[A-Z]{4}0[A-Z0-9]{6}$': 'DEMO0001234',
  '^[\\w.-]{2,256}@[a-zA-Z]{2,64}$': 'demo@okdemo',
};

const days = (n) => new Date(Date.now() + n * 86400000);

function stringSample(schema, name, ids) {
  if (schema.enum?.length) return schema.enum[0];
  if (schema.default !== undefined) return schema.default;
  if (schema.pattern === ID_PATTERN || /Id$/.test(name)) return latestId(ids, resourceForField(name) || name);
  if (schema.pattern && schema.pattern in PATTERN_SAMPLES) {
    return PATTERN_SAMPLES[schema.pattern] ?? days(7).toISOString().slice(0, 10);
  }
  if (schema.format === 'email' || /email/i.test(name)) return 'demo@example.com';
  if (schema.format === 'date-time') return days(7).toISOString();
  if (schema.format === 'date' || /date$|Date$|^dob$/.test(name)) return days(7).toISOString().slice(0, 10);
  if (schema.format === 'uri' || /url$|Url$/.test(name)) return 'https://example.com';
  if (/^name$|Name$/.test(name)) return 'Demo name';
  const text = `Demo ${name || 'text'}`;
  return schema.maxLength && text.length > schema.maxLength ? text.slice(0, schema.maxLength) : text;
}

function numberSample(schema, name) {
  if (schema.enum?.length) return schema.enum[0];
  if (schema.default !== undefined) return schema.default;
  let n = /paise$/i.test(name) ? 10000 : 1;
  if (schema.minimum !== undefined && n < schema.minimum) n = schema.minimum;
  if (schema.maximum !== undefined && n > schema.maximum) n = schema.maximum;
  return n;
}

/**
 * Sample value for a schema. mode "required" fills only required properties (falling back to
 * every property when an object names none), mode "all" fills every property.
 */
export function sampleFor(schema, { mode = 'required', ids = {}, name = '', depth = 0 } = {}) {
  if (!schema || depth > 6) return null;
  if (schema.example !== undefined) return schema.example;
  const variants = schema.oneOf || schema.anyOf;
  if (variants?.length) return sampleFor(variants[0], { mode, ids, name, depth: depth + 1 });
  if (schema.allOf?.length) {
    return schema.allOf.reduce((acc, s) => ({ ...acc, ...sampleFor(s, { mode, ids, name, depth: depth + 1 }) }), {});
  }
  const type = schema.type || (schema.properties ? 'object' : schema.items ? 'array' : undefined);
  switch (type) {
    case 'object': {
      const props = schema.properties || {};
      const required = schema.required || [];
      const keys = mode === 'all' || !required.length ? Object.keys(props) : required;
      const out = {};
      for (const k of keys) if (props[k]) out[k] = sampleFor(props[k], { mode, ids, name: k, depth: depth + 1 });
      return out;
    }
    case 'array': {
      if (schema.items?.enum?.length) return [schema.items.enum[0]];
      const item = sampleFor(schema.items || {}, { mode, ids, name: name.replace(/Ids$/, 'Id').replace(/s$/, ''), depth: depth + 1 });
      if (item === '' || item === null) return [];
      return Array.from({ length: Math.max(1, schema.minItems || 1) }, () => item);
    }
    case 'integer':
    case 'number':
      return numberSample(schema, name);
    case 'boolean':
      return schema.default ?? true;
    case 'string':
      return stringSample(schema, name, ids);
    default:
      return schema.default ?? null;
  }
}

/** Short type label for a parameter, such as "integer 1-100" or "one of: draft, open". */
export function describeSchema(schema = {}) {
  if (schema.enum) return `one of: ${schema.enum.join(', ')}`;
  const bits = [schema.type || 'any'];
  if (schema.format) bits.push(schema.format);
  if (schema.minimum !== undefined || schema.maximum !== undefined) bits.push(`${schema.minimum ?? ''}-${schema.maximum ?? ''}`);
  if (schema.maxLength) bits.push(`max ${schema.maxLength}`);
  return bits.join(' ');
}

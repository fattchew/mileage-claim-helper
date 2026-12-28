// server.mjs — Zero-dependency Node.js 22 HTTP server with persistent /data storage & multi-provider AI proxy
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = path.resolve(process.env.DATA_DIR || '/data');
const PUBLIC_DIR = path.resolve(process.env.PUBLIC_DIR || path.join(__dirname, 'public'));

const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const TEMPLATE_PATH = path.join(DATA_DIR, 'template.xlsx');
const BUILTIN_TEMPLATE_PATH = path.join(PUBLIC_DIR, 'templates', 'MILEAGE CLAIM.xlsx');

const MAX_CONFIG_BYTES = 64 * 1024;
const MAX_TEMPLATE_BYTES = 10 * 1024 * 1024;
const MAX_AI_BYTES = 25 * 1024 * 1024;

const ALLOWED_PROVIDERS = new Set(['gemini', 'openai', 'anthropic', 'custom']);
const MODEL_PATTERN = /^[a-zA-Z0-9._:/-]{2,120}$/;

const PROVIDER_DEFAULT_MODELS = {
  gemini: 'gemini-4-hydrogen',
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-sonnet-4-5',
  custom: '',
};

const DEFAULT_SETTINGS = {
  provider: 'gemini',
  model: 'gemini-4-hydrogen',
  apiKey: '',
  apiKeys: {
    gemini: '',
    openai: '',
    anthropic: '',
    custom: '',
  },
  customBaseUrl: '',
  officeName: 'My Office',
  officeKeywords: 'Work, Office',
  houseName: 'My Home',
  houseKeywords: 'Home',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'Cache-Control': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' https://generativelanguage.googleapis.com; object-src 'none'; base-uri 'self'; frame-ancestors 'none';",
};

function sendJson(res, statusCode, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
  });
  res.end(body);
}

function sendText(res, statusCode, text) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
  });
  res.end(body);
}

function envDefaults() {
  const out = { apiKeys: {} };
  const rawProv = typeof process.env.AI_PROVIDER === 'string' ? process.env.AI_PROVIDER.trim().toLowerCase() : '';
  if (ALLOWED_PROVIDERS.has(rawProv)) {
    out.provider = rawProv;
  }
  const rawModel = typeof process.env.AI_MODEL === 'string'
    ? process.env.AI_MODEL.trim()
    : (typeof process.env.GEMINI_MODEL === 'string' ? process.env.GEMINI_MODEL.trim() : '');
  if (MODEL_PATTERN.test(rawModel)) {
    out.model = rawModel;
  }
  if (typeof process.env.GEMINI_API_KEY === 'string' && process.env.GEMINI_API_KEY.trim()) {
    out.apiKeys.gemini = process.env.GEMINI_API_KEY.trim();
  }
  if (typeof process.env.OPENAI_API_KEY === 'string' && process.env.OPENAI_API_KEY.trim()) {
    out.apiKeys.openai = process.env.OPENAI_API_KEY.trim();
  }
  if (typeof process.env.ANTHROPIC_API_KEY === 'string' && process.env.ANTHROPIC_API_KEY.trim()) {
    out.apiKeys.anthropic = process.env.ANTHROPIC_API_KEY.trim();
  }
  if (typeof process.env.CUSTOM_API_KEY === 'string' && process.env.CUSTOM_API_KEY.trim()) {
    out.apiKeys.custom = process.env.CUSTOM_API_KEY.trim();
  }
  if (typeof process.env.CUSTOM_BASE_URL === 'string' && process.env.CUSTOM_BASE_URL.trim()) {
    out.customBaseUrl = process.env.CUSTOM_BASE_URL.trim();
  }
  if (typeof process.env.OFFICE_NAME === 'string' && process.env.OFFICE_NAME.trim()) {
    out.officeName = process.env.OFFICE_NAME.trim();
  }
  if (typeof process.env.OFFICE_KEYWORDS === 'string' && process.env.OFFICE_KEYWORDS.trim()) {
    out.officeKeywords = process.env.OFFICE_KEYWORDS.trim();
  }
  if (typeof process.env.HOUSE_NAME === 'string' && process.env.HOUSE_NAME.trim()) {
    out.houseName = process.env.HOUSE_NAME.trim();
  }
  if (typeof process.env.HOUSE_KEYWORDS === 'string' && process.env.HOUSE_KEYWORDS.trim()) {
    out.houseKeywords = process.env.HOUSE_KEYWORDS.trim();
  }
  return out;
}

function sanitizeString(value, maxLen, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function sanitizeBaseUrl(value, fallback = '') {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, 300);
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    return trimmed.replace(/\/+$/, '');
  } catch {
    return fallback;
  }
}

function mergeSettings(raw, env) {
  const baseKeys = {
    gemini: env.apiKeys?.gemini || '',
    openai: env.apiKeys?.openai || '',
    anthropic: env.apiKeys?.anthropic || '',
    custom: env.apiKeys?.custom || '',
  };

  const rawProv = typeof raw?.provider === 'string' ? raw.provider.trim().toLowerCase() : '';
  const provider = ALLOWED_PROVIDERS.has(rawProv)
    ? rawProv
    : (ALLOWED_PROVIDERS.has(env.provider) ? env.provider : DEFAULT_SETTINGS.provider);

  // Merge per-provider API keys (backwards-compatible with legacy single `apiKey`)
  const hasApiKeysObj = raw?.apiKeys && typeof raw.apiKeys === 'object';
  const apiKeys = { ...baseKeys };
  for (const key of ['gemini', 'openai', 'anthropic', 'custom']) {
    if (hasApiKeysObj && typeof raw.apiKeys[key] === 'string') {
      apiKeys[key] = raw.apiKeys[key].trim().slice(0, 512);
    }
  }
  if (!hasApiKeysObj && typeof raw?.apiKey === 'string') {
    apiKeys[provider] = raw.apiKey.trim().slice(0, 512);
  } else if (hasApiKeysObj && typeof raw?.apiKey === 'string' && !raw.apiKeys[provider]) {
    apiKeys[provider] = raw.apiKey.trim().slice(0, 512);
  }

  const candidateModel = typeof raw?.model === 'string' ? raw.model.trim() : '';
  const envModel = typeof env.model === 'string' ? env.model.trim() : '';
  const model = MODEL_PATTERN.test(candidateModel)
    ? candidateModel
    : (MODEL_PATTERN.test(envModel) ? envModel : (PROVIDER_DEFAULT_MODELS[provider] || DEFAULT_SETTINGS.model));

  const customBaseUrl = typeof raw?.customBaseUrl === 'string'
    ? sanitizeBaseUrl(raw.customBaseUrl, '')
    : sanitizeBaseUrl(env.customBaseUrl || '', '');

  return {
    provider,
    model,
    apiKey: apiKeys[provider] || '',
    apiKeys,
    customBaseUrl,
    officeName: sanitizeString(raw?.officeName, 200, env.officeName || DEFAULT_SETTINGS.officeName),
    officeKeywords: sanitizeString(raw?.officeKeywords, 500, env.officeKeywords || DEFAULT_SETTINGS.officeKeywords),
    houseName: sanitizeString(raw?.houseName, 200, env.houseName || DEFAULT_SETTINGS.houseName),
    houseKeywords: sanitizeString(raw?.houseKeywords, 500, env.houseKeywords || DEFAULT_SETTINGS.houseKeywords),
  };
}

function sanitizeTemplateName(headerVal) {
  if (typeof headerVal !== 'string' || !headerVal.trim()) return 'template.xlsx';
  let decoded = headerVal;
  try { decoded = decodeURIComponent(headerVal); } catch { /* keep raw */ }
  const base = path.basename(decoded.replace(/\\/g, '/')).replace(/[^\w.\- ()]/g, '_').trim();
  if (!base) return 'template.xlsx';
  return base.toLowerCase().endsWith('.xlsx') ? base.slice(0, 120) : `${base.slice(0, 115)}.xlsx`;
}

async function fileExists(filePath) {
  try {
    await fsp.access(filePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function readStoredConfig() {
  try {
    const raw = await fsp.readFile(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    if (err?.code === 'ENOENT') return {};
    throw err;
  }
}

async function writeAtomic(targetPath, data, mode) {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const tmpPath = `${targetPath}.tmp`;
  await fsp.writeFile(tmpPath, data, { mode });
  await fsp.rename(tmpPath, targetPath);
}

function formatWriteError(err) {
  if (err?.code === 'EACCES' || err?.code === 'EROFS' || err?.code === 'EPERM') {
    return `Cannot write to ${DATA_DIR} (${err.code}). Ensure the mounted host folder is writable by UID 568 / GID 568 (TrueNAS 'apps' user).`;
  }
  return err?.message || 'Failed to save data to container volume.';
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;

    req.on('data', (chunk) => {
      if (tooLarge) return;
      total += chunk.length;
      if (total > maxBytes) {
        tooLarge = true;
        const err = new Error(`Payload exceeds maximum size of ${maxBytes} bytes.`);
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function getEffectiveConfig() {
  const stored = await readStoredConfig();
  const env = envDefaults();
  const settings = mergeSettings(stored, env);
  return { stored, settings };
}

function buildTaskSpec(task, settings) {
  if (task === 'waze') {
    return {
      prompt: [
        'You are reading a Waze mobile navigation screenshot for a Malaysian monthly mileage claim.',
        'Extract the following fields accurately and return ONLY valid JSON matching the schema:',
        '1. destination_name: The destination company/place name shown in Waze. IMPORTANT: If the user manually edited/drew/typed a text annotation on top of the screenshot to name the company, prioritize that user-added company name. Strip trailing city/state like ", Kuala Lumpur, Wilayah Persekutuan Kuala Lumpur" unless needed for clarity.',
        `2. is_office: true if the destination is "Work" or matches any of these office keywords: ${settings.officeKeywords || 'Work, Office'}.`,
        `3. is_house: true if the destination is "Home" or matches any of these house keywords: ${settings.houseKeywords || 'Home'}.`,
        '4. distance_km: Numeric distance in km shown on the Waze route card (e.g. "26 km" -> 26).',
        '5. departure_time: 24-hour "HH:MM" when the screenshot was taken. Read the phone status bar clock at the top-left (using AM/PM context from the Waze ETA) OR compute ETA minus duration_min.',
        '6. eta_time: 24-hour "HH:MM" from the Waze ETA (e.g. "10:04 AM" -> "10:04", "1:44 PM" -> "13:44").',
        '7. duration_min: Integer drive duration in minutes (e.g. "54 min" -> 54, "1 hr 10 min" -> 70).',
        '8. remark: Leave empty "" for normal company destinations. ONLY fill remark if the Waze destination has NO company name (only a street address) or if the user added a branch/location note.',
      ].join('\n'),
      schema: {
        type: 'object',
        properties: {
          destination_name: { type: 'string' },
          is_office: { type: 'boolean' },
          is_house: { type: 'boolean' },
          distance_km: { type: 'number' },
          departure_time: { type: 'string' },
          eta_time: { type: 'string' },
          duration_min: { type: 'integer' },
          remark: { type: 'string' },
        },
        required: ['destination_name', 'is_office', 'is_house', 'distance_km', 'departure_time', 'eta_time', 'duration_min', 'remark'],
        additionalProperties: false,
      },
    };
  }

  if (task === 'parking') {
    return {
      prompt: [
        'You are reading Malaysian car park receipt(s) (either a single photo or a multi-page PDF of receipts).',
        'Extract EVERY parking receipt found in this file into the receipts array and return ONLY valid JSON matching the schema:',
        '- date: "YYYY-MM-DD" (convert DD/MM/YYYY or DD-MMM-YYYY to YYYY-MM-DD)',
        '- time: 24-hour "HH:MM" (entry or payment time; empty string if unreadable)',
        '- location: Building, mall, or parking operator name',
        '- amount: Total paid in RM as a number (e.g. 7.00 -> 7)',
        '- note: Brief note if useful (e.g. page number or receipt ref), otherwise ""',
      ].join('\n'),
      schema: {
        type: 'object',
        properties: {
          receipts: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                date: { type: 'string' },
                time: { type: 'string' },
                location: { type: 'string' },
                amount: { type: 'number' },
                note: { type: 'string' },
              },
              required: ['date', 'time', 'location', 'amount', 'note'],
              additionalProperties: false,
            },
          },
        },
        required: ['receipts'],
        additionalProperties: false,
      },
    };
  }

  if (task === 'tng_pdf') {
    return {
      prompt: [
        'You are reading a Malaysian Touch n Go (TnG) transaction history PDF statement.',
        'Extract EVERY toll and parking transaction into the transactions array (ignore reload/top-up rows) and return ONLY valid JSON matching the schema:',
        '- date: "YYYY-MM-DD"',
        '- time: 24-hour "HH:MM:SS" (or "HH:MM")',
        '- sector: "Toll" or "Parking"',
        '- entry_location: Entry plaza/location (or "")',
        '- exit_location: Exit plaza/location',
        '- amount: Positive numeric RM amount (e.g. 3.98)',
      ].join('\n'),
      schema: {
        type: 'object',
        properties: {
          transactions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                date: { type: 'string' },
                time: { type: 'string' },
                sector: { type: 'string' },
                entry_location: { type: 'string' },
                exit_location: { type: 'string' },
                amount: { type: 'number' },
              },
              required: ['date', 'time', 'sector', 'entry_location', 'exit_location', 'amount'],
              additionalProperties: false,
            },
          },
        },
        required: ['transactions'],
        additionalProperties: false,
      },
    };
  }

  return null;
}

function parseJsonText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('AI provider returned empty output.');
  try {
    return JSON.parse(trimmed);
  } catch {
    const cleaned = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start >= 0 && end > start) {
        return JSON.parse(cleaned.slice(start, end + 1));
      }
      throw new Error('Could not parse JSON from AI response.');
    }
  }
}

async function fetchWithRetry(url, options, retries = 3) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(url, options);
    if ((res.status === 429 || res.status === 503) && attempt < retries) {
      lastErr = new Error(`Provider rate-limited (${res.status}).`);
      await new Promise((r) => setTimeout(r, 1500 * Math.pow(2, attempt)));
      continue;
    }
    return res;
  }
  throw lastErr || new Error('AI provider request failed.');
}

function extractGeminiText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }
  const outputs = data?.outputs || data?.steps || [];
  for (let i = outputs.length - 1; i >= 0; i--) {
    const item = outputs[i];
    if (typeof item?.text === 'string' && item.text.trim()) return item.text.trim();
    if (Array.isArray(item?.content)) {
      for (let j = item.content.length - 1; j >= 0; j--) {
        if (typeof item.content[j]?.text === 'string' && item.content[j].text.trim()) {
          return item.content[j].text.trim();
        }
      }
    }
  }
  throw new Error('Gemini response did not contain text output.');
}

function extractOpenAiText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }
  const outputs = Array.isArray(data?.output) ? data.output : [];
  for (let i = outputs.length - 1; i >= 0; i--) {
    const content = Array.isArray(outputs[i]?.content) ? outputs[i].content : [];
    for (let j = content.length - 1; j >= 0; j--) {
      if (typeof content[j]?.text === 'string' && content[j].text.trim()) {
        return content[j].text.trim();
      }
    }
  }
  throw new Error('OpenAI response did not contain text output.');
}

function extractErrorMessage(rawText, fallback) {
  try {
    const parsed = JSON.parse(rawText);
    return parsed?.error?.message || parsed?.message || rawText.slice(0, 400);
  } catch {
    return (rawText || fallback).slice(0, 400);
  }
}

async function callGemini({ settings, spec, mimeType, base64 }) {
  if (!settings.apiKey) throw new Error('Please set your Gemini API key in Settings first.');
  const isPdf = mimeType === 'application/pdf';
  const mediaPart = isPdf
    ? { type: 'document', data: base64, mime_type: 'application/pdf' }
    : { type: 'image', data: base64, mime_type: mimeType };

  const res = await fetchWithRetry('https://generativelanguage.googleapis.com/v1/interactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': settings.apiKey,
    },
    body: JSON.stringify({
      model: settings.model || PROVIDER_DEFAULT_MODELS.gemini,
      store: false,
      input: [{ type: 'text', text: spec.prompt }, mediaPart],
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: spec.schema,
      },
    }),
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`Gemini API error (${res.status}): ${extractErrorMessage(text, res.statusText)}`);
  return parseJsonText(extractGeminiText(JSON.parse(text)));
}

async function callOpenAi({ settings, spec, mimeType, base64, filename }) {
  if (!settings.apiKey) throw new Error('Please set your OpenAI API key in Settings first.');
  const isPdf = mimeType === 'application/pdf';
  const mediaPart = isPdf
    ? {
        type: 'input_file',
        filename: filename || 'document.pdf',
        file_data: `data:application/pdf;base64,${base64}`,
      }
    : {
        type: 'input_image',
        image_url: `data:${mimeType};base64,${base64}`,
      };

  const res = await fetchWithRetry('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey}`,
    },
    body: JSON.stringify({
      model: settings.model || PROVIDER_DEFAULT_MODELS.openai,
      input: [
        {
          role: 'user',
          content: [{ type: 'input_text', text: spec.prompt }, mediaPart],
        },
      ],
      text: {
        format: {
          type: 'json_schema',
          name: 'extraction_result',
          strict: true,
          schema: spec.schema,
        },
      },
    }),
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`OpenAI API error (${res.status}): ${extractErrorMessage(text, res.statusText)}`);
  return parseJsonText(extractOpenAiText(JSON.parse(text)));
}

async function callAnthropic({ settings, spec, mimeType, base64 }) {
  if (!settings.apiKey) throw new Error('Please set your Anthropic (Claude) API key in Settings first.');
  const isPdf = mimeType === 'application/pdf';
  const mediaBlock = isPdf
    ? {
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: base64 },
      }
    : {
        type: 'image',
        source: { type: 'base64', media_type: mimeType, data: base64 },
      };

  const schemaPrompt = `${spec.prompt}\n\nJSON Schema:\n${JSON.stringify(spec.schema)}\n\nRespond with ONLY the JSON object (no markdown fences or extra text).`;

  const res = await fetchWithRetry('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': settings.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: settings.model || PROVIDER_DEFAULT_MODELS.anthropic,
      max_tokens: 4096,
      messages: [
        {
          role: 'user',
          content: [mediaBlock, { type: 'text', text: schemaPrompt }],
        },
      ],
    }),
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`Anthropic API error (${res.status}): ${extractErrorMessage(text, res.statusText)}`);
  const data = JSON.parse(text);
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const textBlock = [...blocks].reverse().find((b) => b?.type === 'text' && typeof b.text === 'string');
  if (!textBlock) throw new Error('Anthropic response did not contain text output.');
  return parseJsonText(textBlock.text);
}

async function callCustomOpenAiCompatible({ settings, spec, mimeType, base64 }) {
  if (!settings.customBaseUrl) {
    throw new Error('Please set your Custom Base URL in Settings (e.g. http://192.168.1.10:11434/v1).');
  }
  if (!settings.model) {
    throw new Error('Please set a Model ID in Settings for your Custom provider.');
  }
  if (mimeType === 'application/pdf') {
    throw new Error('Custom OpenAI-compatible endpoints usually accept images only. For PDFs, switch to Gemini, OpenAI, or Claude (or upload .xls/.csv for TnG).');
  }

  const endpoint = `${settings.customBaseUrl}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (settings.apiKey) {
    headers.Authorization = `Bearer ${settings.apiKey}`;
  }

  const prompt = `${spec.prompt}\n\nJSON Schema:\n${JSON.stringify(spec.schema)}\n\nRespond with ONLY valid JSON.`;
  const baseBody = {
    model: settings.model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } },
        ],
      },
    ],
  };

  let res = await fetchWithRetry(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...baseBody, response_format: { type: 'json_object' } }),
  });

  // Some local OpenAI-compatible servers reject response_format — retry once without it
  if (res.status === 400 || res.status === 422) {
    res = await fetchWithRetry(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(baseBody),
    });
  }

  const text = await res.text();
  if (!res.ok) throw new Error(`Custom AI API error (${res.status}): ${extractErrorMessage(text, res.statusText)}`);
  const data = JSON.parse(text);
  const content = data?.choices?.[0]?.message?.content;
  const outText = Array.isArray(content)
    ? content.map((c) => c?.text || '').join('')
    : String(content || '');
  return parseJsonText(outText);
}

async function handleGetConfig(_req, res) {
  try {
    const { stored, settings } = await getEffectiveConfig();
    const hasCustomTemplate = await fileExists(TEMPLATE_PATH);
    sendJson(res, 200, {
      settings,
      configured: settings.provider === 'custom'
        ? Boolean(settings.customBaseUrl && settings.model)
        : Boolean(settings.apiKey),
      hasCustomTemplate,
      customTemplateName: hasCustomTemplate ? (stored.customTemplateName || 'template.xlsx') : '',
      storageMode: 'server',
      dataDir: DATA_DIR,
    });
  } catch (err) {
    sendJson(res, 500, { error: err?.message || 'Failed to read configuration.' });
  }
}

async function handlePutConfig(req, res) {
  try {
    const buf = await readBody(req, MAX_CONFIG_BYTES);
    let body;
    try {
      body = JSON.parse(buf.toString('utf8'));
    } catch {
      sendJson(res, 400, { error: 'Invalid JSON body.' });
      return;
    }

    const stored = await readStoredConfig();
    const env = envDefaults();
    const nextSettings = mergeSettings(body, env);
    const payload = {
      ...nextSettings,
      customTemplateName: stored.customTemplateName || '',
      updatedAt: new Date().toISOString(),
    };

    await writeAtomic(CONFIG_PATH, JSON.stringify(payload, null, 2) + '\n', 0o600);
    const hasCustomTemplate = await fileExists(TEMPLATE_PATH);

    sendJson(res, 200, {
      ok: true,
      settings: nextSettings,
      configured: nextSettings.provider === 'custom'
        ? Boolean(nextSettings.customBaseUrl && nextSettings.model)
        : Boolean(nextSettings.apiKey),
      hasCustomTemplate,
      customTemplateName: hasCustomTemplate ? (payload.customTemplateName || 'template.xlsx') : '',
      storageMode: 'server',
      dataDir: DATA_DIR,
    });
  } catch (err) {
    const code = err?.statusCode || 500;
    sendJson(res, code, { error: code === 500 ? formatWriteError(err) : err.message });
  }
}

async function handleAiAnalyze(req, res) {
  try {
    const buf = await readBody(req, MAX_AI_BYTES);
    let body;
    try {
      body = JSON.parse(buf.toString('utf8'));
    } catch {
      sendJson(res, 400, { error: 'Invalid JSON body.' });
      return;
    }

    const { task, mimeType, base64, filename } = body || {};
    const { settings } = await getEffectiveConfig();
    const spec = buildTaskSpec(task, settings);
    if (!spec) {
      sendJson(res, 400, { error: 'Invalid task. Expected waze, parking, or tng_pdf.' });
      return;
    }
    if (!base64 || typeof base64 !== 'string') {
      sendJson(res, 400, { error: 'Missing base64 file data.' });
      return;
    }

    const safeMime = typeof mimeType === 'string' && mimeType.trim() ? mimeType.trim() : 'image/jpeg';
    let data;
    if (settings.provider === 'openai') {
      data = await callOpenAi({ settings, spec, mimeType: safeMime, base64, filename });
    } else if (settings.provider === 'anthropic') {
      data = await callAnthropic({ settings, spec, mimeType: safeMime, base64 });
    } else if (settings.provider === 'custom') {
      data = await callCustomOpenAiCompatible({ settings, spec, mimeType: safeMime, base64 });
    } else {
      data = await callGemini({ settings, spec, mimeType: safeMime, base64 });
    }

    sendJson(res, 200, { ok: true, provider: settings.provider, model: settings.model, data });
  } catch (err) {
    const code = err?.statusCode || 502;
    sendJson(res, code, { error: err?.message || 'AI analysis failed.' });
  }
}

async function handleGetTemplate(_req, res) {
  try {
    const useCustom = await fileExists(TEMPLATE_PATH);
    const targetPath = useCustom ? TEMPLATE_PATH : BUILTIN_TEMPLATE_PATH;
    const data = await fsp.readFile(targetPath);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Length': data.length,
      'X-Template-Source': useCustom ? 'custom' : 'builtin',
    });
    res.end(data);
  } catch (err) {
    sendJson(res, 500, { error: err?.message || 'Failed to read Excel template.' });
  }
}

async function handlePutTemplate(req, res) {
  try {
    const buf = await readBody(req, MAX_TEMPLATE_BYTES);
    if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) {
      sendJson(res, 400, { error: 'Invalid .xlsx file (missing ZIP/OOXML signature).' });
      return;
    }

    const customTemplateName = sanitizeTemplateName(req.headers['x-template-name']);
    await writeAtomic(TEMPLATE_PATH, buf, 0o644);

    const stored = await readStoredConfig();
    const env = envDefaults();
    const currentSettings = mergeSettings(stored, env);
    await writeAtomic(
      CONFIG_PATH,
      JSON.stringify({ ...currentSettings, customTemplateName, updatedAt: new Date().toISOString() }, null, 2) + '\n',
      0o600
    );

    sendJson(res, 200, { ok: true, hasCustomTemplate: true, customTemplateName });
  } catch (err) {
    const code = err?.statusCode || 500;
    sendJson(res, code, { error: code === 500 ? formatWriteError(err) : err.message });
  }
}

async function handleDeleteTemplate(_req, res) {
  try {
    try {
      await fsp.unlink(TEMPLATE_PATH);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }

    const stored = await readStoredConfig();
    if (Object.keys(stored).length > 0) {
      const env = envDefaults();
      const currentSettings = mergeSettings(stored, env);
      await writeAtomic(
        CONFIG_PATH,
        JSON.stringify({ ...currentSettings, customTemplateName: '', updatedAt: new Date().toISOString() }, null, 2) + '\n',
        0o600
      );
    }

    sendJson(res, 200, { ok: true, hasCustomTemplate: false, customTemplateName: '' });
  } catch (err) {
    sendJson(res, 500, { error: formatWriteError(err) });
  }
}

async function handleStatic(reqUrl, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(reqUrl.pathname || '/');
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }

  if (pathname === '/') pathname = '/index.html';
  const rel = pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, rel);

  if (!fullPath.startsWith(PUBLIC_DIR + path.sep) && fullPath !== PUBLIC_DIR) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  try {
    const stat = await fsp.stat(fullPath);
    if (!stat.isFile()) {
      sendText(res, 404, 'Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = await fsp.readFile(fullPath);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': contentType,
      'Content-Length': data.length,
    });
    res.end(data);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      sendText(res, 404, 'Not Found');
    } else {
      sendText(res, 500, 'Internal Server Error');
    }
  }
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://localhost:${PORT}`);
  const method = (req.method || 'GET').toUpperCase();
  const pathname = reqUrl.pathname;

  if (pathname === '/healthz' && method === 'GET') {
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === '/api/config') {
    if (method === 'GET') return handleGetConfig(req, res);
    if (method === 'PUT') return handlePutConfig(req, res);
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  if (pathname === '/api/ai/analyze') {
    if (method === 'POST') return handleAiAnalyze(req, res);
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  if (pathname === '/api/template') {
    if (method === 'GET') return handleGetTemplate(req, res);
    if (method === 'PUT') return handlePutTemplate(req, res);
    if (method === 'DELETE') return handleDeleteTemplate(req, res);
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  if (method === 'GET' || method === 'HEAD') {
    return handleStatic(reqUrl, res);
  }

  sendText(res, 405, 'Method Not Allowed');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Mileage Claim Helper listening on http://0.0.0.0:${PORT} (DATA_DIR=${DATA_DIR})`);
});

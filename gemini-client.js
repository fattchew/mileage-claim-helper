// gemini-client.js — Multi-provider AI client (routes via server /api/ai/analyze when available,
// with direct browser Gemini v1/interactions fallback for static local mode).

const INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1/interactions';

export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

async function callServerAnalyze({ task, file, mimeType }) {
  const base64 = await fileToBase64(file);
  const res = await fetch('api/ai/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      task,
      mimeType,
      base64,
      filename: file.name || '',
    }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `AI analysis error (${res.status})`);
  }
  return payload.data;
}

function extractOutputText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }
  const outputs = data?.outputs || data?.steps || [];
  for (let i = outputs.length - 1; i >= 0; i--) {
    const item = outputs[i];
    if (typeof item?.text === 'string' && item.text.trim()) {
      return item.text.trim();
    }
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

async function callGeminiDirect({ apiKey, model, input, schema, retries = 3 }) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('Please set your Gemini API key in Settings first.');
  }

  const body = {
    model: model || 'gemini-4-hydrogen',
    store: false,
    input,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema,
    },
  };

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(INTERACTIONS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey.trim(),
      },
      body: JSON.stringify(body),
    });

    if (res.status === 429 || res.status === 503) {
      const waitMs = 1500 * Math.pow(2, attempt);
      lastErr = new Error(`Gemini API rate-limited (${res.status}). Retrying...`);
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
    }

    if (!res.ok) {
      let detail = '';
      try {
        const errJson = await res.json();
        detail = errJson?.error?.message || JSON.stringify(errJson);
      } catch {
        detail = await res.text();
      }
      throw new Error(`Gemini API error (${res.status}): ${detail}`);
    }

    const data = await res.json();
    const text = extractOutputText(data);
    try {
      return JSON.parse(text);
    } catch {
      const cleaned = text.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      return JSON.parse(cleaned);
    }
  }
  throw lastErr || new Error('Gemini API request failed.');
}

function ensureStaticSupported(settings) {
  if ((settings.provider || 'gemini') !== 'gemini') {
    throw new Error('OpenAI, Claude, and Custom providers require the Docker container server (v1.3.0+). Switch back to Gemini for static browser-only mode.');
  }
}

export async function analyzeWazeScreenshot(file, settings) {
  const mimeType = file.type || (file.name?.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg');

  if (settings.serverStorage) {
    return callServerAnalyze({ task: 'waze', file, mimeType });
  }

  ensureStaticSupported(settings);
  const base64 = await fileToBase64(file);

  const prompt = [
    'You are reading a Waze mobile navigation screenshot for a Malaysian monthly mileage claim.',
    'Extract the following fields accurately:',
    '1. destination_name: The destination company/place name shown in Waze. IMPORTANT: If the user manually edited/drew/typed a text annotation on top of the screenshot to name the company, prioritize that user-added company name. Strip trailing city/state like ", Kuala Lumpur, Wilayah Persekutuan Kuala Lumpur" unless needed for clarity.',
    `2. is_office: true if the destination is "Work" or matches any of these office keywords: ${settings.officeKeywords || 'Work, Office'}.`,
    `3. is_house: true if the destination is "Home" or matches any of these house keywords: ${settings.houseKeywords || 'Home'}.`,
    '4. distance_km: Numeric distance in km shown on the Waze route card (e.g. "26 km" -> 26).',
    '5. departure_time: 24-hour "HH:MM" when the screenshot was taken. Read the phone status bar clock at the top-left (using AM/PM context from the Waze ETA) OR compute ETA minus duration_min.',
    '6. eta_time: 24-hour "HH:MM" from the Waze ETA (e.g. "10:04 AM" -> "10:04", "1:44 PM" -> "13:44").',
    '7. duration_min: Integer drive duration in minutes (e.g. "54 min" -> 54, "1 hr 10 min" -> 70).',
    '8. remark: Leave empty "" for normal company destinations. ONLY fill remark if the Waze destination has NO company name (only a street address) or if the user added a branch/location note.',
  ].join('\n');

  const schema = {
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
  };

  return callGeminiDirect({
    apiKey: settings.apiKey,
    model: settings.model,
    input: [
      { type: 'text', text: prompt },
      { type: 'image', data: base64, mime_type: mimeType },
    ],
    schema,
  });
}

export async function analyzeParkingFile(file, settings) {
  const isPdf = file.type === 'application/pdf' || file.name?.toLowerCase().endsWith('.pdf');
  const mimeType = isPdf ? 'application/pdf' : (file.type || 'image/jpeg');

  if (settings.serverStorage) {
    const res = await callServerAnalyze({ task: 'parking', file, mimeType });
    return Array.isArray(res?.receipts) ? res.receipts : [];
  }

  ensureStaticSupported(settings);
  const base64 = await fileToBase64(file);

  const prompt = [
    'You are reading Malaysian car park receipt(s) (either a single photo or a multi-page PDF of receipts).',
    'Extract EVERY parking receipt found in this file into the receipts array:',
    '- date: "YYYY-MM-DD" (convert DD/MM/YYYY or DD-MMM-YYYY to YYYY-MM-DD)',
    '- time: 24-hour "HH:MM" (entry or payment time; empty string if unreadable)',
    '- location: Building, mall, or parking operator name',
    '- amount: Total paid in RM as a number (e.g. 7.00 -> 7)',
    '- note: Brief note if useful (e.g. page number or receipt ref), otherwise ""',
  ].join('\n');

  const schema = {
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
        },
      },
    },
    required: ['receipts'],
  };

  const mediaPart = isPdf
    ? { type: 'document', data: base64, mime_type: 'application/pdf' }
    : { type: 'image', data: base64, mime_type: mimeType };

  const res = await callGeminiDirect({
    apiKey: settings.apiKey,
    model: settings.model,
    input: [{ type: 'text', text: prompt }, mediaPart],
    schema,
  });

  return Array.isArray(res?.receipts) ? res.receipts : [];
}

export async function analyzeTngPdf(file, settings) {
  if (settings.serverStorage) {
    const res = await callServerAnalyze({ task: 'tng_pdf', file, mimeType: 'application/pdf' });
    return Array.isArray(res?.transactions) ? res.transactions : [];
  }

  ensureStaticSupported(settings);
  const base64 = await fileToBase64(file);

  const prompt = [
    'You are reading a Malaysian Touch n Go (TnG) transaction history PDF statement.',
    'Extract EVERY toll and parking transaction into the transactions array (ignore reload/top-up rows):',
    '- date: "YYYY-MM-DD"',
    '- time: 24-hour "HH:MM:SS" (or "HH:MM")',
    '- sector: "Toll" or "Parking"',
    '- entry_location: Entry plaza/location (or "")',
    '- exit_location: Exit plaza/location',
    '- amount: Positive numeric RM amount (e.g. 3.98)',
  ].join('\n');

  const schema = {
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
        },
      },
    },
    required: ['transactions'],
  };

  const res = await callGeminiDirect({
    apiKey: settings.apiKey,
    model: settings.model,
    input: [
      { type: 'text', text: prompt },
      { type: 'document', data: base64, mime_type: 'application/pdf' },
    ],
    schema,
  });

  return Array.isArray(res?.transactions) ? res.transactions : [];
}

export async function runWithConcurrency(items, limit, worker, onProgress) {
  const results = new Array(items.length);
  let nextIdx = 0;
  let completed = 0;

  async function runner() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
      completed++;
      if (onProgress) onProgress(completed, items.length);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runner());
  await Promise.all(workers);
  return results;
}

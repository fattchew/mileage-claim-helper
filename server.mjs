// server.mjs — Zero-dependency Node.js 22 HTTP server with persistent /data storage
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

const ALLOWED_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
]);

const DEFAULT_SETTINGS = {
  apiKey: '',
  model: 'gemini-4-hydrogen',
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
  const out = {};
  if (typeof process.env.GEMINI_API_KEY === 'string' && process.env.GEMINI_API_KEY.trim()) {
    out.apiKey = process.env.GEMINI_API_KEY.trim();
  }
  if (typeof process.env.GEMINI_MODEL === 'string' && ALLOWED_MODELS.has(process.env.GEMINI_MODEL.trim())) {
    out.model = process.env.GEMINI_MODEL.trim();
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

function sanitizeSettings(raw, base) {
  const apiKey = typeof raw?.apiKey === 'string' ? raw.apiKey.trim().slice(0, 512) : (base.apiKey || '');
  const candidateModel = typeof raw?.model === 'string' ? raw.model.trim() : '';
  const model = ALLOWED_MODELS.has(candidateModel) ? candidateModel : (base.model || DEFAULT_SETTINGS.model);
  return {
    apiKey,
    model,
    officeName: sanitizeString(raw?.officeName, 200, base.officeName || DEFAULT_SETTINGS.officeName),
    officeKeywords: sanitizeString(raw?.officeKeywords, 500, base.officeKeywords || DEFAULT_SETTINGS.officeKeywords),
    houseName: sanitizeString(raw?.houseName, 200, base.houseName || DEFAULT_SETTINGS.houseName),
    houseKeywords: sanitizeString(raw?.houseKeywords, 500, base.houseKeywords || DEFAULT_SETTINGS.houseKeywords),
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

async function handleGetConfig(_req, res) {
  try {
    const stored = await readStoredConfig();
    const env = envDefaults();
    const merged = sanitizeSettings(stored, { ...DEFAULT_SETTINGS, ...env });
    const hasCustomTemplate = await fileExists(TEMPLATE_PATH);
    sendJson(res, 200, {
      settings: merged,
      configured: Boolean(merged.apiKey),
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
    const nextSettings = sanitizeSettings(body, { ...DEFAULT_SETTINGS, ...env });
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
      configured: Boolean(nextSettings.apiKey),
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
    // Validate ZIP/XLSX magic bytes: PK\x03\x04
    if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) {
      sendJson(res, 400, { error: 'Invalid .xlsx file (missing ZIP/OOXML signature).' });
      return;
    }

    const customTemplateName = sanitizeTemplateName(req.headers['x-template-name']);
    await writeAtomic(TEMPLATE_PATH, buf, 0o644);

    const stored = await readStoredConfig();
    const env = envDefaults();
    const currentSettings = sanitizeSettings(stored, { ...DEFAULT_SETTINGS, ...env });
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
      const currentSettings = sanitizeSettings(stored, { ...DEFAULT_SETTINGS, ...env });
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

  // Strict path traversal guard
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

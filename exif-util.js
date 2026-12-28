// exif-util.js — Extract date (YYYY-MM-DD) & time (HH:MM) from JPEG EXIF, filename, or lastModified.

export async function extractImageTimestamp(file) {
  // 1. Try JPEG EXIF DateTimeOriginal (0x9003) or DateTime (0x0132)
  try {
    const exif = await readJpegExifDate(file);
    if (exif) {
      return { ...exif, source: 'exif' };
    }
  } catch {
    // Ignore EXIF errors and fall through
  }

  // 2. Try filename patterns: Screenshot_20261115_093022_Waze.jpg, IMG_20261115-093022, 2026-11-15, etc.
  const name = file.name || '';
  const fromName = parseTimestampFromFilename(name);
  if (fromName) {
    return { ...fromName, source: 'filename' };
  }

  // 3. Fallback to file.lastModified
  if (file.lastModified) {
    const d = new Date(file.lastModified);
    if (!Number.isNaN(d.getTime())) {
      return {
        date: formatDateLocal(d),
        time: formatTimeLocal(d),
        source: 'lastModified',
      };
    }
  }

  const now = new Date();
  return { date: formatDateLocal(now), time: '09:00', source: 'fallback' };
}

export function parseTimestampFromFilename(name) {
  // Pattern 1: YYYYMMDD[_-]?HHmmss (e.g. Screenshot_20261115_093022_Waze.jpg, IMG-20261115-WA0001)
  let m = name.match(/(20\d{2})[-_]?(\d{2})[-_]?(\d{2})[T_\-\s](\d{2})[:._-]?(\d{2})(?:[:._-]?(\d{2}))?/);
  if (m) {
    const [, y, mo, d, h, mi] = m;
    if (isValidYMD(y, mo, d) && Number(h) <= 23 && Number(mi) <= 59) {
      return { date: `${y}-${mo}-${d}`, time: `${h}:${mi}` };
    }
  }

  // Pattern 2: YYYY-MM-DD or YYYYMMDD only
  m = name.match(/(20\d{2})[-_]?(\d{2})[-_]?(\d{2})/);
  if (m) {
    const [, y, mo, d] = m;
    if (isValidYMD(y, mo, d)) {
      return { date: `${y}-${mo}-${d}`, time: null };
    }
  }

  return null;
}

function isValidYMD(y, mo, d) {
  const yr = Number(y), m = Number(mo), day = Number(d);
  return yr >= 2000 && yr <= 2099 && m >= 1 && m <= 12 && day >= 1 && day <= 31;
}

function formatDateLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatTimeLocal(d) {
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

async function readJpegExifDate(file) {
  const slice = file.slice(0, 131072); // First 128 KB is enough for EXIF APP1
  const buf = await slice.arrayBuffer();
  const view = new DataView(buf);
  if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
    return null; // Not a JPEG
  }

  let offset = 2;
  while (offset + 4 < view.byteLength) {
    const marker = view.getUint16(offset, false);
    offset += 2;
    if (marker === 0xffe1) {
      // APP1 segment
      const segLen = view.getUint16(offset, false);
      const exifHeader = readAscii(view, offset + 2, 6);
      if (exifHeader === 'Exif\0\0') {
        const tiffStart = offset + 8;
        const littleEndian = view.getUint16(tiffStart, false) === 0x4949;
        const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);
        const result = scanIfdForDate(view, tiffStart, tiffStart + ifd0Offset, littleEndian);
        if (result) return result;
      }
      offset += segLen;
    } else if ((marker & 0xff00) !== 0xff00) {
      break;
    } else if (marker === 0xffda || marker === 0xffd9) {
      break;
    } else {
      const len = view.getUint16(offset, false);
      offset += len;
    }
  }
  return null;
}

function scanIfdForDate(view, tiffStart, ifdOffset, le) {
  if (ifdOffset + 2 > view.byteLength) return null;
  const count = view.getUint16(ifdOffset, le);
  let fallbackDateTime = null;

  for (let i = 0; i < count; i++) {
    const entry = ifdOffset + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    const tag = view.getUint16(entry, le);

    if (tag === 0x8769) {
      // ExifIFDPointer
      const subOffset = view.getUint32(entry + 8, le);
      const subRes = scanIfdForDate(view, tiffStart, tiffStart + subOffset, le);
      if (subRes) return subRes;
    } else if (tag === 0x9003 || tag === 0x0132) {
      // DateTimeOriginal (0x9003) or DateTime (0x0132): "YYYY:MM:DD HH:MM:SS"
      const numChars = view.getUint32(entry + 4, le);
      const valOffset = numChars <= 4 ? entry + 8 : tiffStart + view.getUint32(entry + 8, le);
      if (valOffset + 19 <= view.byteLength) {
        const str = readAscii(view, valOffset, 19);
        const parsed = parseExifDateString(str);
        if (parsed) {
          if (tag === 0x9003) return parsed;
          fallbackDateTime = parsed;
        }
      }
    }
  }
  return fallbackDateTime;
}

function parseExifDateString(str) {
  const m = str.match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2})/);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  if (!isValidYMD(y, mo, d)) return null;
  return { date: `${y}-${mo}-${d}`, time: `${h}:${mi}` };
}

function readAscii(view, start, length) {
  let out = '';
  for (let i = 0; i < length && start + i < view.byteLength; i++) {
    out += String.fromCharCode(view.getUint8(start + i));
  }
  return out;
}

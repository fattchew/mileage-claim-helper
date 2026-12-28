// tng-parser.js — Parse Touch 'n Go .xls (BIFF8), .xlsx, and .csv statements via SheetJS.

export async function parseTngSpreadsheet(file) {
  if (typeof window.XLSX === 'undefined') {
    throw new Error('SheetJS (XLSX) library failed to load. Please check your internet connection.');
  }

  const buf = await file.arrayBuffer();
  const workbook = window.XLSX.read(buf, { type: 'array', cellDates: false });
  const sheetName = workbook.SheetNames.includes('Export')
    ? 'Export'
    : workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  const rows = window.XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });

  // Locate header row containing Exit Date / Date and Trans. Amount / Amount
  let headerIdx = -1;
  let colMap = null;

  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const row = rows[i].map((c) => String(c || '').trim().toLowerCase());
    const dateCol = row.findIndex((h) => h.includes('exit date') || h === 'date' || h.includes('trans. date') || h.includes('transaction date'));
    const amtCol = row.findIndex((h) => h.includes('trans. amount') || h.includes('amount'));
    if (dateCol >= 0 && amtCol >= 0) {
      headerIdx = i;
      colMap = {
        date: dateCol,
        time: row.findIndex((h) => h === 'time' || h === 'exit time'),
        sector: row.findIndex((h) => h.includes('sector') || h.includes('type') || h.includes('description')),
        entry: row.findIndex((h) => h.includes('entry')),
        exit: row.findIndex((h) => h.includes('exit location') || h.includes('location') || h.includes('plaza')),
        amount: amtCol,
      };
      break;
    }
  }

  if (headerIdx < 0 || !colMap) {
    throw new Error('Could not find TnG header row (Exit Date / Trans. Amount) in spreadsheet.');
  }

  const transactions = [];
  for (let r = headerIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.every((v) => v === '' || v == null)) continue;

    const rawDate = row[colMap.date];
    const rawTime = colMap.time >= 0 ? row[colMap.time] : '';
    const parsedDT = parseTngDateTime(rawDate, rawTime);
    if (!parsedDT) continue;

    const rawAmt = row[colMap.amount];
    const amount = parseAmount(rawAmt);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    const sectorRaw = colMap.sector >= 0 ? String(row[colMap.sector] || '').trim() : '';
    const sectorLower = sectorRaw.toLowerCase();
    // Ignore reloads / top-ups
    if (sectorLower.includes('reload') || sectorLower.includes('top up') || sectorLower.includes('top-up')) {
      continue;
    }

    const sector = sectorLower.includes('park') ? 'Parking' : 'Toll';
    const entryLocation = colMap.entry >= 0 ? String(row[colMap.entry] || '').trim() : '';
    const exitLocation = colMap.exit >= 0 ? String(row[colMap.exit] || '').trim() : '';
    const label = exitLocation || entryLocation || sectorRaw || 'TnG';

    transactions.push({
      id: `tng_${r}_${parsedDT.date}_${parsedDT.time}`,
      date: parsedDT.date,
      time: parsedDT.time,
      timestampMin: timeToMinutes(parsedDT.time),
      sector,
      entryLocation,
      exitLocation,
      amount: round2(amount),
      label,
      source: 'tng',
      ignored: false,
    });
  }

  // Sort chronologically
  transactions.sort((a, b) => (a.date + ' ' + a.time).localeCompare(b.date + ' ' + b.time));
  return transactions;
}

export function normalizeTngPdfTransactions(rawTxns) {
  return rawTxns
    .map((t, idx) => {
      const parsedDT = parseTngDateTime(t.date, t.time);
      const amount = Math.abs(Number(t.amount) || 0);
      if (!parsedDT || amount <= 0) return null;
      const sector = String(t.sector || '').toLowerCase().includes('park') ? 'Parking' : 'Toll';
      return {
        id: `tng_pdf_${idx}_${parsedDT.date}_${parsedDT.time}`,
        date: parsedDT.date,
        time: parsedDT.time,
        timestampMin: timeToMinutes(parsedDT.time),
        sector,
        entryLocation: String(t.entry_location || '').trim(),
        exitLocation: String(t.exit_location || '').trim(),
        amount: round2(amount),
        label: String(t.exit_location || t.entry_location || sector).trim(),
        source: 'tng-pdf',
        ignored: false,
      };
    })
    .filter(Boolean)
    .sort((a, b) => (a.date + ' ' + a.time).localeCompare(b.date + ' ' + b.time));
}

function parseTngDateTime(rawDate, rawTime) {
  if (rawDate == null || rawDate === '') return null;

  // Excel serial date number
  if (typeof rawDate === 'number' && rawDate > 20000) {
    const ms = Math.round((rawDate - 25569) * 86400 * 1000);
    const d = new Date(ms);
    const date = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
    const time = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
    return { date, time };
  }

  const combined = `${String(rawDate).trim()} ${String(rawTime || '').trim()}`.trim();

  // DD/MM/YYYY HH:mm:ss (exact TnG Portal format: "30/11/2026 10:01:14")
  let m = combined.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const [, d, mo, y, h = '00', mi = '00', s = '00'] = m;
    return {
      date: `${y}-${pad2(mo)}-${pad2(d)}`,
      time: `${pad2(h)}:${pad2(mi)}:${pad2(s)}`,
    };
  }

  // YYYY-MM-DD HH:mm:ss
  m = combined.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const [, y, mo, d, h = '00', mi = '00', s = '00'] = m;
    return {
      date: `${y}-${pad2(mo)}-${pad2(d)}`,
      time: `${pad2(h)}:${pad2(mi)}:${pad2(s)}`,
    };
  }

  return null;
}

function parseAmount(val) {
  if (typeof val === 'number') return Math.abs(val);
  const cleaned = String(val || '').replace(/[^0-9.\-]/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? Math.abs(n) : NaN;
}

export function timeToMinutes(timeStr) {
  if (!timeStr) return null;
  const m = String(timeStr).match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

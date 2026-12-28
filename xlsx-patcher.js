// xlsx-patcher.js — Patch MILEAGE CLAIM.xlsx directly via JSZip + XML DOM
// Preserves 100% of original styles, merged cells, borders, fonts, column widths, and SUM formulas.

const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const MAX_ROWS = 77; // Odd rows 3, 5, ..., 155
const CLEAR_COLS = ['B', 'C', 'G', 'H', 'I', 'J', 'K'];
const DEFAULT_STYLES = { B: '14', C: '14', G: '14', H: '14', I: '14', J: '15', K: '14' };

export async function exportToMileageExcel(templateArrayBuffer, trips) {
  if (typeof window.JSZip === 'undefined') {
    throw new Error('JSZip library failed to load. Please check your internet connection.');
  }

  const zip = await window.JSZip.loadAsync(templateArrayBuffer);
  const sheetFile = zip.file('xl/worksheets/sheet1.xml');
  if (!sheetFile) {
    throw new Error('Invalid Excel template: xl/worksheets/sheet1.xml not found.');
  }

  const sheetXmlStr = await sheetFile.async('string');
  const parser = new DOMParser();
  const doc = parser.parseFromString(sheetXmlStr, 'application/xml');
  const sheetData = doc.getElementsByTagNameNS(MAIN_NS, 'sheetData')[0];
  if (!sheetData) {
    throw new Error('Invalid Excel template: <sheetData> not found.');
  }

  // Index existing <row> elements by row number
  const rowMap = new Map();
  for (const rowEl of Array.from(sheetData.getElementsByTagNameNS(MAIN_NS, 'row'))) {
    const r = Number(rowEl.getAttribute('r'));
    if (r) rowMap.set(r, rowEl);
  }

  // 1. Clear old values in B, C, G, H, I, J, K on odd rows 3..155 (preserving styles & A numbering)
  for (let i = 0; i < MAX_ROWS; i++) {
    const r = 3 + i * 2;
    const rowEl = rowMap.get(r);
    if (!rowEl) continue;
    for (const col of CLEAR_COLS) {
      const cell = findCell(rowEl, `${col}${r}`);
      if (cell) clearCellValue(cell);
    }
  }

  // 2. Write new trip entries onto odd rows 3, 5, 7, ...
  const exportTrips = trips.slice(0, MAX_ROWS);
  let totalKm = 0;
  let totalToll = 0;
  let totalParking = 0;

  for (let i = 0; i < exportTrips.length; i++) {
    const trip = exportTrips[i];
    const r = 3 + i * 2;
    const rowEl = rowMap.get(r);
    if (!rowEl) continue;

    if (trip.from) setInlineString(doc, rowEl, `B${r}`, String(trip.from), DEFAULT_STYLES.B);
    if (trip.destination) setInlineString(doc, rowEl, `C${r}`, String(trip.destination), DEFAULT_STYLES.C);

    const km = Number(trip.km) || 0;
    if (km > 0) {
      setNumeric(doc, rowEl, `G${r}`, km, DEFAULT_STYLES.G);
      totalKm += km;
    }

    const toll = round2(Number(trip.toll) || 0);
    if (toll > 0) {
      setNumeric(doc, rowEl, `H${r}`, toll, DEFAULT_STYLES.H);
      totalToll += toll;
    }

    const parking = round2(Number(trip.parking) || 0);
    if (parking > 0) {
      setNumeric(doc, rowEl, `I${r}`, parking, DEFAULT_STYLES.I);
      totalParking += parking;
    }

    const serialDate = dateToExcelSerial(trip.date);
    if (serialDate != null) {
      setNumeric(doc, rowEl, `J${r}`, serialDate, DEFAULT_STYLES.J);
    }

    if (trip.remark && trip.remark.trim()) {
      setInlineString(doc, rowEl, `K${r}`, trip.remark.trim(), DEFAULT_STYLES.K);
    }
  }

  // 3. Update cached <v> values on Total row 157 while preserving <f>SUM(...)</f>
  const totalRow = rowMap.get(157);
  if (totalRow) {
    updateFormulaCachedValue(doc, totalRow, 'G157', round2(totalKm));
    updateFormulaCachedValue(doc, totalRow, 'H157', round2(totalToll));
    updateFormulaCachedValue(doc, totalRow, 'I157', round2(totalParking));
  }

  const serializer = new XMLSerializer();
  const updatedSheetXml = serializer.serializeToString(doc);
  zip.file('xl/worksheets/sheet1.xml', updatedSheetXml);

  // 4. Remove stale calcChain.xml so Excel recalculates cleanly without warnings
  if (zip.file('xl/calcChain.xml')) {
    zip.remove('xl/calcChain.xml');
    const ctFile = zip.file('[Content_Types].xml');
    if (ctFile) {
      const ctXml = await ctFile.async('string');
      const cleanedCt = ctXml.replace(/<Override[^>]*calcChain\.xml[^>]*\/>/gi, '');
      zip.file('[Content_Types].xml', cleanedCt);
    }
  }

  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

function findCell(rowEl, ref) {
  for (const c of Array.from(rowEl.getElementsByTagNameNS(MAIN_NS, 'c'))) {
    if (c.getAttribute('r') === ref) return c;
  }
  return null;
}

function getOrCreateCell(doc, rowEl, ref, defaultStyle) {
  let cell = findCell(rowEl, ref);
  if (cell) return cell;

  cell = doc.createElementNS(MAIN_NS, 'c');
  cell.setAttribute('r', ref);
  if (defaultStyle) cell.setAttribute('s', defaultStyle);

  // Insert in column order (A, B, C, ..., K)
  const targetCol = colIndex(ref);
  const existing = Array.from(rowEl.getElementsByTagNameNS(MAIN_NS, 'c'));
  const insertBefore = existing.find((c) => colIndex(c.getAttribute('r') || '') > targetCol);
  if (insertBefore) {
    rowEl.insertBefore(cell, insertBefore);
  } else {
    rowEl.appendChild(cell);
  }
  return cell;
}

function clearCellValue(cell) {
  cell.removeAttribute('t');
  while (cell.firstChild) {
    cell.removeChild(cell.firstChild);
  }
}

function setInlineString(doc, rowEl, ref, value, defaultStyle) {
  const cell = getOrCreateCell(doc, rowEl, ref, defaultStyle);
  clearCellValue(cell);
  cell.setAttribute('t', 'inlineStr');
  const isEl = doc.createElementNS(MAIN_NS, 'is');
  const tEl = doc.createElementNS(MAIN_NS, 't');
  if (/^\s|\s$/.test(value)) {
    tEl.setAttribute('xml:space', 'preserve');
  }
  tEl.textContent = value;
  isEl.appendChild(tEl);
  cell.appendChild(isEl);
}

function setNumeric(doc, rowEl, ref, value, defaultStyle) {
  const cell = getOrCreateCell(doc, rowEl, ref, defaultStyle);
  clearCellValue(cell);
  const vEl = doc.createElementNS(MAIN_NS, 'v');
  vEl.textContent = String(value);
  cell.appendChild(vEl);
}

function updateFormulaCachedValue(doc, rowEl, ref, value) {
  const cell = findCell(rowEl, ref);
  if (!cell) return;
  let vEl = cell.getElementsByTagNameNS(MAIN_NS, 'v')[0];
  if (!vEl) {
    vEl = doc.createElementNS(MAIN_NS, 'v');
    cell.appendChild(vEl);
  }
  vEl.textContent = String(value);
}

export function dateToExcelSerial(dateStr) {
  if (!dateStr) return null;
  const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  return Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
}

function colIndex(ref) {
  const letters = ref.replace(/[0-9]/g, '');
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

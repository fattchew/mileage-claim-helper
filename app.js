// app.js — Main controller for Monthly Mileage Claim Helper

import { extractImageTimestamp } from './exif-util.js';
import {
  analyzeWazeScreenshot,
  analyzeParkingFile,
  analyzeTngPdf,
  runWithConcurrency,
} from './gemini-client.js';
import { parseTngSpreadsheet, normalizeTngPdfTransactions } from './tng-parser.js';
import { buildChainedTrips, rechainTrips, matchTollsAndParking, recomputeLegTotals } from './matcher.js';
import { exportToMileageExcel } from './xlsx-patcher.js';

const SETTINGS_KEY = 'mileage_claim_helper_settings_v1';

const CUSTOM_MODEL_VALUE = '__custom__';

const PROVIDER_PRESETS = {
  gemini: {
    label: 'Gemini API Key',
    placeholder: 'AQ.Ab... or AIza...',
    defaultModel: 'gemini-4-hydrogen',
    models: [
      { value: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen (Recommended — balanced)' },
      { value: 'gemini-helium', label: 'gemini-helium (High-efficiency reasoning & vision)' },
      { value: 'gemini-4-neon', label: 'gemini-4-neon (Higher accuracy for blurry receipts)' },
      { value: 'gemini-4-carbon', label: 'gemini-4-carbon (Max accuracy, slower)' },
      { value: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite (Fast & low cost)' },
      { value: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite (Ultra-fast, lowest cost)' },
    ],
  },
  openai: {
    label: 'OpenAI API Key',
    placeholder: 'sk-...',
    defaultModel: 'gpt-4.1-mini',
    models: [
      { value: 'gpt-4.1-mini', label: 'gpt-4.1-mini (Recommended — fast & accurate)' },
      { value: 'gpt-4.1', label: 'gpt-4.1 (High accuracy)' },
      { value: 'gpt-4o-mini', label: 'gpt-4o-mini (Low cost)' },
      { value: 'gpt-4o', label: 'gpt-4o (Flagship multimodal)' },
    ],
  },
  anthropic: {
    label: 'Anthropic (Claude) API Key',
    placeholder: 'sk-ant-...',
    defaultModel: 'claude-sonnet-4-5',
    models: [
      { value: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5 (Recommended)' },
      { value: 'claude-haiku-4-5', label: 'claude-haiku-4-5 (Fast & low cost)' },
      { value: 'claude-opus-4-5', label: 'claude-opus-4-5 (Max accuracy)' },
    ],
  },
  custom: {
    label: 'API Key (Optional for local servers)',
    placeholder: 'Bearer token / API key (leave blank for Ollama)',
    defaultModel: '',
    models: [],
  },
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

const state = {
  settings: loadSettings(),
  serverStorage: false,
  hasCustomTemplate: false,
  customTemplateBuffer: null,
  customTemplateName: '',
  wazeFiles: [],      // File/Blob objects with .name
  tngFile: null,      // File object
  parkingFiles: [],   // File objects
  tngTxns: [],        // Parsed TnG transactions
  parkingReceipts: [],// Extracted parking receipts
  trips: [],          // Chained trip legs
  dayStarts: {},      // { 'YYYY-MM-DD': 'office' | 'house' }
  unmatchedTolls: [],
  unmatchedParking: [],
};

// DOM refs
const el = {
  statusBanner: document.getElementById('statusBanner'),
  limitWarning: document.getElementById('limitWarning'),
  btnSettings: document.getElementById('btnSettings'),
  btnExport: document.getElementById('btnExport'),
  btnClearFiles: document.getElementById('btnClearFiles'),
  btnAnalyze: document.getElementById('btnAnalyze'),
  btnAddLeg: document.getElementById('btnAddLeg'),
  btnRechain: document.getElementById('btnRechain'),
  btnRematch: document.getElementById('btnRematch'),
  dropWaze: document.getElementById('dropWaze'),
  dropTng: document.getElementById('dropTng'),
  dropParking: document.getElementById('dropParking'),
  inputWaze: document.getElementById('inputWaze'),
  inputTng: document.getElementById('inputTng'),
  inputParking: document.getElementById('inputParking'),
  badgeWaze: document.getElementById('badgeWaze'),
  badgeTng: document.getElementById('badgeTng'),
  badgeParking: document.getElementById('badgeParking'),
  progressWrap: document.getElementById('progressWrap'),
  progressFill: document.getElementById('progressFill'),
  progressText: document.getElementById('progressText'),
  kpiLegs: document.getElementById('kpiLegs'),
  kpiKm: document.getElementById('kpiKm'),
  kpiToll: document.getElementById('kpiToll'),
  kpiParking: document.getElementById('kpiParking'),
  kpiUnmatched: document.getElementById('kpiUnmatched'),
  tripsBody: document.getElementById('tripsBody'),
  unmatchedSection: document.getElementById('unmatchedSection'),
  unmatchedList: document.getElementById('unmatchedList'),
  settingsDialog: document.getElementById('settingsDialog'),
  settingsForm: document.getElementById('settingsForm'),
  btnCloseSettings: document.getElementById('btnCloseSettings'),
  btnCancelSettings: document.getElementById('btnCancelSettings'),
  btnToggleKey: document.getElementById('btnToggleKey'),
  setProvider: document.getElementById('setProvider'),
  setApiKey: document.getElementById('setApiKey'),
  lblApiKey: document.getElementById('lblApiKey'),
  setModel: document.getElementById('setModel'),
  customModelWrap: document.getElementById('customModelWrap'),
  setCustomModel: document.getElementById('setCustomModel'),
  customBaseUrlWrap: document.getElementById('customBaseUrlWrap'),
  setCustomBaseUrl: document.getElementById('setCustomBaseUrl'),
  setOfficeName: document.getElementById('setOfficeName'),
  setOfficeKeywords: document.getElementById('setOfficeKeywords'),
  setHouseName: document.getElementById('setHouseName'),
  setHouseKeywords: document.getElementById('setHouseKeywords'),
  setTemplateFile: document.getElementById('setTemplateFile'),
  templateStatus: document.getElementById('templateStatus'),
  btnResetTemplate: document.getElementById('btnResetTemplate'),
  storageNote: document.getElementById('storageNote'),
  lightboxDialog: document.getElementById('lightboxDialog'),
  lightboxTitle: document.getElementById('lightboxTitle'),
  lightboxImg: document.getElementById('lightboxImg'),
  btnCloseLightbox: document.getElementById('btnCloseLightbox'),
};

function normalizeSettings(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const provider = PROVIDER_PRESETS[obj.provider] ? obj.provider : 'gemini';
  const apiKeys = {
    gemini: '',
    openai: '',
    anthropic: '',
    custom: '',
    ...(obj.apiKeys && typeof obj.apiKeys === 'object' ? obj.apiKeys : {}),
  };
  if (!obj.apiKeys && typeof obj.apiKey === 'string' && obj.apiKey) {
    apiKeys[provider] = obj.apiKey;
  } else if (typeof obj.apiKey === 'string' && obj.apiKey && !apiKeys[provider]) {
    apiKeys[provider] = obj.apiKey;
  }
  const model = typeof obj.model === 'string' && obj.model.trim()
    ? obj.model.trim()
    : PROVIDER_PRESETS[provider].defaultModel;
  return {
    ...DEFAULT_SETTINGS,
    ...obj,
    provider,
    model,
    apiKeys,
    apiKey: apiKeys[provider] || '',
    customBaseUrl: typeof obj.customBaseUrl === 'string' ? obj.customBaseUrl.trim() : '',
  };
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return raw ? normalizeSettings(JSON.parse(raw)) : normalizeSettings(DEFAULT_SETTINGS);
  } catch {
    return normalizeSettings(DEFAULT_SETTINGS);
  }
}

function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
}

function showBanner(msg, type = 'info') {
  el.statusBanner.textContent = msg;
  el.statusBanner.className = `banner${type === 'info' ? '' : ` banner-${type}`}`;
  el.statusBanner.classList.remove('hidden');
}

function hideBanner() {
  el.statusBanner.classList.add('hidden');
}

function setProgress(pct, text) {
  el.progressWrap.classList.remove('hidden');
  el.progressFill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  el.progressText.textContent = text;
}

function hideProgress() {
  el.progressWrap.classList.add('hidden');
}

// Wire up Drop Zones
function setupDropZone(zoneEl, inputEl, onFiles) {
  zoneEl.addEventListener('click', () => inputEl.click());
  zoneEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      inputEl.click();
    }
  });
  inputEl.addEventListener('change', async () => {
    if (inputEl.files?.length) {
      await onFiles(Array.from(inputEl.files));
      inputEl.value = '';
    }
  });
  zoneEl.addEventListener('dragover', (e) => {
    e.preventDefault();
    zoneEl.classList.add('dragover');
  });
  zoneEl.addEventListener('dragleave', () => zoneEl.classList.remove('dragover'));
  zoneEl.addEventListener('drop', async (e) => {
    e.preventDefault();
    zoneEl.classList.remove('dragover');
    if (e.dataTransfer?.files?.length) {
      await onFiles(Array.from(e.dataTransfer.files));
    }
  });
}

setupDropZone(el.dropWaze, el.inputWaze, async (files) => {
  hideBanner();
  const extracted = [];
  for (const f of files) {
    if (f.name.toLowerCase().endsWith('.zip')) {
      try {
        const zip = await window.JSZip.loadAsync(f);
        const entries = Object.values(zip.files).filter(
          (entry) => !entry.dir && /\.(jpe?g|png|webp)$/i.test(entry.name) && !entry.name.startsWith('__MACOSX')
        );
        for (const entry of entries) {
          const blob = await entry.async('blob');
          const mime = entry.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
          const fileObj = new File([blob], entry.name.split('/').pop(), {
            type: mime,
            lastModified: entry.date ? entry.date.getTime() : Date.now(),
          });
          extracted.push(fileObj);
        }
      } catch (err) {
        showBanner(`Failed to unzip ${f.name}: ${err.message}`, 'error');
      }
    } else if (f.type.startsWith('image/') || /\.(jpe?g|png|webp)$/i.test(f.name)) {
      extracted.push(f);
    }
  }
  state.wazeFiles.push(...extracted);
  updateFileBadges();
});

setupDropZone(el.dropTng, el.inputTng, async (files) => {
  hideBanner();
  const f = files[0];
  if (!f) return;
  state.tngFile = f;

  // Parse spreadsheet (.xls/.xlsx/.csv) immediately for instant feedback
  if (!f.name.toLowerCase().endsWith('.pdf')) {
    try {
      state.tngTxns = await parseTngSpreadsheet(f);
      showBanner(`Parsed ${state.tngTxns.length} Touch 'n Go transactions from ${f.name}.`, 'success');
      if (state.trips.length > 0) {
        runMatching();
      }
    } catch (err) {
      state.tngTxns = [];
      showBanner(`TnG parse error: ${err.message}`, 'error');
    }
  }
  updateFileBadges();
});

setupDropZone(el.dropParking, el.inputParking, async (files) => {
  hideBanner();
  const valid = files.filter((f) => f.type.startsWith('image/') || f.name.toLowerCase().endsWith('.pdf'));
  state.parkingFiles.push(...valid);
  updateFileBadges();
});

function updateFileBadges() {
  el.badgeWaze.textContent = `${state.wazeFiles.length} file${state.wazeFiles.length === 1 ? '' : 's'}`;
  el.badgeWaze.classList.toggle('has-files', state.wazeFiles.length > 0);

  if (state.tngFile) {
    const suffix = state.tngTxns.length ? ` (${state.tngTxns.length} txns)` : '';
    el.badgeTng.textContent = `${state.tngFile.name}${suffix}`;
    el.badgeTng.classList.add('has-files');
  } else {
    el.badgeTng.textContent = 'No file';
    el.badgeTng.classList.remove('has-files');
  }

  el.badgeParking.textContent = `${state.parkingFiles.length} file${state.parkingFiles.length === 1 ? '' : 's'}`;
  el.badgeParking.classList.toggle('has-files', state.parkingFiles.length > 0);

  const hasWork = state.wazeFiles.length > 0 || state.parkingFiles.length > 0 || (state.tngFile && state.tngFile.name.toLowerCase().endsWith('.pdf'));
  el.btnAnalyze.disabled = !hasWork;
}

el.btnClearFiles.addEventListener('click', () => {
  state.wazeFiles = [];
  state.tngFile = null;
  state.parkingFiles = [];
  state.tngTxns = [];
  state.parkingReceipts = [];
  updateFileBadges();
  hideBanner();
});

// Analyze & Match
el.btnAnalyze.addEventListener('click', async () => {
  hideBanner();
  const provider = state.settings.provider || 'gemini';
  const needsAi =
    state.wazeFiles.length > 0 ||
    state.parkingFiles.length > 0 ||
    (state.tngFile && state.tngFile.name.toLowerCase().endsWith('.pdf'));

  if (needsAi) {
    if (provider === 'custom' && (!state.settings.customBaseUrl.trim() || !state.settings.model.trim())) {
      showBanner('Please configure your Custom Base URL and Model ID in Settings first.', 'warn');
      openSettings();
      return;
    }
    if (provider !== 'custom' && !(state.settings.apiKey || '').trim()) {
      showBanner(`Please enter your ${PROVIDER_PRESETS[provider]?.label || 'API key'} in Settings first.`, 'warn');
      openSettings();
      return;
    }
  }

  const aiSettings = { ...state.settings, serverStorage: state.serverStorage };

  el.btnAnalyze.disabled = true;
  try {
    const totalTasks =
      state.wazeFiles.length +
      state.parkingFiles.length +
      (state.tngFile?.name.toLowerCase().endsWith('.pdf') ? 1 : 0);
    let doneTasks = 0;

    // 1. Analyze Waze Screenshots
    const wazeResults = [];
    if (state.wazeFiles.length > 0) {
      setProgress(5, `Analyzing ${state.wazeFiles.length} Waze screenshot(s)...`);
      const results = await runWithConcurrency(
        state.wazeFiles,
        3,
        async (file) => {
          const ts = await extractImageTimestamp(file);
          const ai = await analyzeWazeScreenshot(file, aiSettings);
          return {
            ...ai,
            fileDate: ts.date,
            fileTime: ts.time,
            date: ts.date,
            thumbnailUrl: URL.createObjectURL(file),
            sourceFilename: file.name,
          };
        },
        (done) => {
          doneTasks++;
          setProgress((doneTasks / Math.max(1, totalTasks)) * 100, `Analyzed Waze screenshot ${done}/${state.wazeFiles.length}...`);
        }
      );
      wazeResults.push(...results);
    }

    // 2. Analyze TnG PDF if applicable
    if (state.tngFile && state.tngFile.name.toLowerCase().endsWith('.pdf')) {
      setProgress((doneTasks / Math.max(1, totalTasks)) * 100, 'Reading Touch n Go PDF statement...');
      const rawPdfTxns = await analyzeTngPdf(state.tngFile, aiSettings);
      state.tngTxns = normalizeTngPdfTransactions(rawPdfTxns);
      doneTasks++;
    }

    // 3. Analyze Parking Receipts
    if (state.parkingFiles.length > 0) {
      const parkBatches = await runWithConcurrency(
        state.parkingFiles,
        3,
        async (file) => {
          const receipts = await analyzeParkingFile(file, aiSettings);
          const thumb = file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
          return receipts.map((r) => ({ ...r, thumbnailUrl: thumb }));
        },
        (done) => {
          doneTasks++;
          setProgress((doneTasks / Math.max(1, totalTasks)) * 100, `Analyzed parking receipt ${done}/${state.parkingFiles.length}...`);
        }
      );
      state.parkingReceipts = parkBatches.flat();
    }

    if (wazeResults.length > 0) {
      state.trips = buildChainedTrips(wazeResults, state.settings, state.dayStarts);
    }

    runMatching();
    hideProgress();
    showBanner(`Done! Ready to review ${state.trips.length} trip leg(s).`, 'success');
  } catch (err) {
    hideProgress();
    showBanner(err.message || 'Analysis failed.', 'error');
  } finally {
    updateFileBadges();
  }
});

function runMatching() {
  const { unmatchedTolls, unmatchedParking } = matchTollsAndParking(
    state.trips,
    state.tngTxns,
    state.parkingReceipts,
    state.settings
  );
  state.unmatchedTolls = unmatchedTolls;
  state.unmatchedParking = unmatchedParking;
  renderAll();
}

// Manual Add / Re-chain / Re-match
el.btnAddLeg.addEventListener('click', () => {
  const lastTrip = state.trips[state.trips.length - 1];
  const date = lastTrip?.date || new Date().toISOString().slice(0, 10);
  const from = lastTrip ? lastTrip.destination : state.settings.officeName;
  state.trips.push({
    id: `leg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    date,
    departureTime: '09:00',
    etaTime: '09:30',
    depMin: 540,
    etaMin: 570,
    from,
    destination: '',
    km: 0,
    toll: 0,
    parking: 0,
    remark: '',
    matchedTolls: [],
    matchedParking: [],
    thumbnailUrl: null,
    sourceFilename: '',
  });
  renderAll();
});

el.btnRechain.addEventListener('click', () => {
  rechainTrips(state.trips, state.settings, state.dayStarts);
  renderAll();
  showBanner('Re-chained all trip From columns based on each day start.', 'info');
});

el.btnRematch.addEventListener('click', () => {
  runMatching();
  showBanner('Re-matched TnG tolls and parking receipts to current trips.', 'info');
});

// Render Table, KPIs, and Unmatched Drawer
function renderAll() {
  renderKpis();
  renderTripsTable();
  renderUnmatched();
  el.btnExport.disabled = state.trips.length === 0;
  el.limitWarning.classList.toggle('hidden', state.trips.length <= 77);
}

function renderKpis() {
  const totalKm = state.trips.reduce((s, t) => s + (Number(t.km) || 0), 0);
  const totalToll = state.trips.reduce((s, t) => s + (Number(t.toll) || 0), 0);
  const totalParking = state.trips.reduce((s, t) => s + (Number(t.parking) || 0), 0);
  const unmatchedCount =
    state.unmatchedTolls.filter((x) => !x.ignored).length +
    state.unmatchedParking.filter((x) => !x.ignored).length;

  el.kpiLegs.textContent = String(state.trips.length);
  el.kpiKm.textContent = `${round2(totalKm)} km`;
  el.kpiToll.textContent = `RM ${totalToll.toFixed(2)}`;
  el.kpiParking.textContent = `RM ${totalParking.toFixed(2)}`;
  el.kpiUnmatched.textContent = String(unmatchedCount);
}

function renderTripsTable() {
  el.tripsBody.innerHTML = '';
  if (state.trips.length === 0) {
    el.tripsBody.innerHTML = `<tr class="empty-row"><td colspan="9">Drop your Waze screenshots, TnG statement, and parking receipts above — or click <strong>+ Add Leg</strong> to enter a trip manually.</td></tr>`;
    return;
  }

  let currentDate = null;
  state.trips.forEach((leg, idx) => {
    if (leg.date !== currentDate) {
      currentDate = leg.date;
      const startType = state.dayStarts[currentDate] || 'office';
      const dayTr = document.createElement('tr');
      dayTr.className = 'day-header-row';
      dayTr.innerHTML = `
        <td colspan="9">
          <div class="day-header-bar">
            <span>📅 ${escapeHtml(currentDate)}</span>
            <button type="button" class="day-toggle-btn ${startType === 'house' ? 'is-house' : ''}" data-date="${escapeHtml(currentDate)}">
              Start: ${startType === 'house' ? '🏠 House' : '🏢 Office'} ⇄
            </button>
          </div>
        </td>
      `;
      dayTr.querySelector('.day-toggle-btn').addEventListener('click', () => {
        const cur = state.dayStarts[leg.date] || 'office';
        state.dayStarts[leg.date] = cur === 'office' ? 'house' : 'office';
        rechainTrips(state.trips, state.settings, state.dayStarts);
        renderAll();
      });
      el.tripsBody.appendChild(dayTr);
    }

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="col-no">${idx + 1}</td>
      <td class="col-img"></td>
      <td class="col-from"><input class="cell-input" data-field="from" value="${escapeAttr(leg.from)}" /></td>
      <td class="col-dest"><input class="cell-input" data-field="destination" value="${escapeAttr(leg.destination)}" /></td>
      <td class="col-km"><input class="cell-input cell-num" type="number" step="1" min="0" data-field="km" value="${leg.km || ''}" /></td>
      <td class="col-toll">
        <input class="cell-input cell-num" type="number" step="0.01" min="0" data-field="toll" value="${leg.toll ? Number(leg.toll).toFixed(2) : ''}" />
        <div class="chips" data-chips="toll"></div>
      </td>
      <td class="col-park">
        <input class="cell-input cell-num" type="number" step="0.01" min="0" data-field="parking" value="${leg.parking ? Number(leg.parking).toFixed(2) : ''}" />
        <div class="chips" data-chips="parking"></div>
      </td>
      <td class="col-remark"><input class="cell-input" data-field="remark" placeholder="Optional" value="${escapeAttr(leg.remark)}" /></td>
      <td class="col-act"><button type="button" class="icon-btn" title="Delete leg">🗑</button></td>
    `;

    // Thumbnail preview button
    const imgTd = tr.querySelector('.col-img');
    if (leg.thumbnailUrl) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'thumb-btn';
      btn.title = leg.sourceFilename || 'View Waze screenshot';
      btn.innerHTML = `<img src="${leg.thumbnailUrl}" alt="Waze screenshot" />`;
      btn.addEventListener('click', () => openLightbox(leg.thumbnailUrl, `${leg.date} — ${leg.destination}`));
      imgTd.appendChild(btn);
    }

    // Inline edits
    tr.querySelectorAll('.cell-input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const field = inp.dataset.field;
        if (field === 'km' || field === 'toll' || field === 'parking') {
          leg[field] = parseFloat(inp.value) || 0;
        } else {
          leg[field] = inp.value;
        }
        renderKpis();
      });
    });

    // Toll chips (click to toggle personal toll on/off)
    const tollChips = tr.querySelector('[data-chips="toll"]');
    for (const t of leg.matchedTolls || []) {
      const chip = document.createElement('span');
      chip.className = `chip${t.enabled === false ? ' disabled' : ''}`;
      chip.title = `${t.time} ${t.label} (click to include/exclude)`;
      chip.textContent = `${t.time.slice(0, 5)} RM${Number(t.amount).toFixed(2)}`;
      chip.addEventListener('click', () => {
        t.enabled = t.enabled === false;
        recomputeLegTotals(leg);
        renderAll();
      });
      tollChips.appendChild(chip);
    }

    // Parking chips
    const parkChips = tr.querySelector('[data-chips="parking"]');
    for (const p of leg.matchedParking || []) {
      const chip = document.createElement('span');
      chip.className = `chip${p.enabled === false ? ' disabled' : ''}`;
      chip.title = `${p.location} (click to include/exclude)`;
      chip.textContent = `${(p.location || 'Park').slice(0, 14)} RM${Number(p.amount).toFixed(2)}`;
      chip.addEventListener('click', () => {
        p.enabled = p.enabled === false;
        recomputeLegTotals(leg);
        renderAll();
      });
      parkChips.appendChild(chip);
    }

    // Delete leg
    tr.querySelector('.col-act .icon-btn').addEventListener('click', () => {
      state.trips.splice(idx, 1);
      renderAll();
    });

    el.tripsBody.appendChild(tr);
  });
}

function renderUnmatched() {
  const activeTolls = state.unmatchedTolls.filter((x) => !x.ignored);
  const activePark = state.unmatchedParking.filter((x) => !x.ignored);
  const all = [
    ...activeTolls.map((item) => ({ kind: 'toll', item })),
    ...activePark.map((item) => ({ kind: 'parking', item })),
  ];

  el.unmatchedSection.classList.toggle('hidden', all.length === 0);
  el.unmatchedList.innerHTML = '';

  for (const { kind, item } of all) {
    const div = document.createElement('div');
    div.className = 'unmatched-item';
    const legOptions = state.trips
      .map((l, i) => `<option value="${i}">#${i + 1} (${l.date}) ${escapeHtml(l.destination || l.from)}</option>`)
      .join('');

    div.innerHTML = `
      <div class="unmatched-meta">
        <span class="tag ${kind === 'toll' ? 'tag-toll' : 'tag-park'}">${kind}</span>
        <strong>${escapeHtml(item.date)} ${escapeHtml(item.time || '')}</strong>
        <span>${escapeHtml(item.label || item.location || '')}</span>
        <strong>RM ${Number(item.amount).toFixed(2)}</strong>
      </div>
      <div class="header-actions">
        <select class="cell-input" style="width:auto;max-width:240px;">
          <option value="">Assign to leg...</option>
          ${legOptions}
        </select>
        <button type="button" class="btn btn-ghost btn-sm">Ignore</button>
      </div>
    `;

    const sel = div.querySelector('select');
    sel.addEventListener('change', () => {
      if (sel.value === '') return;
      const leg = state.trips[Number(sel.value)];
      if (!leg) return;
      if (kind === 'toll') {
        leg.matchedTolls.push({ ...item, enabled: true });
        state.unmatchedTolls = state.unmatchedTolls.filter((x) => x !== item);
      } else {
        leg.matchedParking.push({ ...item, enabled: true });
        state.unmatchedParking = state.unmatchedParking.filter((x) => x !== item);
      }
      recomputeLegTotals(leg);
      renderAll();
    });

    div.querySelector('button').addEventListener('click', () => {
      item.ignored = true;
      renderAll();
    });

    el.unmatchedList.appendChild(div);
  }
}

// Export Excel
el.btnExport.addEventListener('click', async () => {
  hideBanner();
  try {
    let tplBuf = state.customTemplateBuffer;
    if (!tplBuf) {
      const tplUrl = state.serverStorage ? 'api/template' : 'templates/MILEAGE%20CLAIM.xlsx';
      const res = await fetch(tplUrl);
      if (!res.ok) throw new Error(`Could not load Excel template (${res.status})`);
      tplBuf = await res.arrayBuffer();
    }

    const blob = await exportToMileageExcel(tplBuf, state.trips);
    const firstDate = state.trips[0]?.date || new Date().toISOString().slice(0, 10);
    const ym = firstDate.slice(0, 7);
    const filename = `MILEAGE CLAIM_${ym}.xlsx`;

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);

    showBanner(`Exported ${filename} (${Math.min(state.trips.length, 77)} legs) preserving all template styles and formulas.`, 'success');
  } catch (err) {
    showBanner(`Export failed: ${err.message}`, 'error');
  }
});

// Settings Dialog
let draftApiKeys = { ...DEFAULT_SETTINGS.apiKeys };
let draftProvider = 'gemini';

function renderProviderFields(provider, preferredModel = '') {
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.gemini;
  el.lblApiKey.textContent = preset.label;
  el.setApiKey.placeholder = preset.placeholder;
  el.setApiKey.value = draftApiKeys[provider] || '';
  el.customBaseUrlWrap.classList.toggle('hidden', provider !== 'custom');

  el.setModel.innerHTML = '';
  for (const m of preset.models) {
    const opt = document.createElement('option');
    opt.value = m.value;
    opt.textContent = m.label;
    el.setModel.appendChild(opt);
  }
  const customOpt = document.createElement('option');
  customOpt.value = CUSTOM_MODEL_VALUE;
  customOpt.textContent = 'Custom model ID...';
  el.setModel.appendChild(customOpt);

  const match = preset.models.find((m) => m.value === preferredModel);
  if (match) {
    el.setModel.value = match.value;
    el.setCustomModel.value = '';
    el.customModelWrap.classList.add('hidden');
  } else if (preferredModel || provider === 'custom') {
    el.setModel.value = CUSTOM_MODEL_VALUE;
    el.setCustomModel.value = preferredModel || '';
    el.customModelWrap.classList.remove('hidden');
  } else {
    el.setModel.value = preset.defaultModel || CUSTOM_MODEL_VALUE;
    el.setCustomModel.value = '';
    el.customModelWrap.classList.toggle('hidden', el.setModel.value !== CUSTOM_MODEL_VALUE);
  }
}

function openSettings() {
  draftProvider = state.settings.provider || 'gemini';
  draftApiKeys = { ...DEFAULT_SETTINGS.apiKeys, ...(state.settings.apiKeys || {}) };
  if (state.settings.apiKey && !draftApiKeys[draftProvider]) {
    draftApiKeys[draftProvider] = state.settings.apiKey;
  }
  el.setProvider.value = draftProvider;
  el.setCustomBaseUrl.value = state.settings.customBaseUrl || '';
  renderProviderFields(draftProvider, state.settings.model || '');
  el.setOfficeName.value = state.settings.officeName;
  el.setOfficeKeywords.value = state.settings.officeKeywords;
  el.setHouseName.value = state.settings.houseName;
  el.setHouseKeywords.value = state.settings.houseKeywords;
  el.settingsDialog.showModal();
}

el.setProvider.addEventListener('change', () => {
  // Preserve typed key for previous provider before switching
  draftApiKeys[draftProvider] = el.setApiKey.value.trim();
  draftProvider = el.setProvider.value;
  renderProviderFields(draftProvider, PROVIDER_PRESETS[draftProvider]?.defaultModel || '');
});

el.setModel.addEventListener('change', () => {
  const isCustom = el.setModel.value === CUSTOM_MODEL_VALUE;
  el.customModelWrap.classList.toggle('hidden', !isCustom);
  if (isCustom) el.setCustomModel.focus();
});

el.btnSettings.addEventListener('click', openSettings);
el.btnCloseSettings.addEventListener('click', () => el.settingsDialog.close());
el.btnCancelSettings.addEventListener('click', () => el.settingsDialog.close());

el.btnToggleKey.addEventListener('click', () => {
  const isPass = el.setApiKey.type === 'password';
  el.setApiKey.type = isPass ? 'text' : 'password';
  el.btnToggleKey.textContent = isPass ? 'Hide' : 'Show';
});

function updateTemplateStatusUI() {
  if (state.hasCustomTemplate && state.customTemplateName) {
    el.templateStatus.textContent = state.serverStorage
      ? `Saved in container volume: ${state.customTemplateName}`
      : `Using custom template: ${state.customTemplateName}`;
    el.btnResetTemplate.classList.remove('hidden');
  } else {
    el.templateStatus.innerHTML = 'Using built-in template: <code>templates/MILEAGE CLAIM.xlsx</code>';
    el.btnResetTemplate.classList.add('hidden');
  }
}

async function initServerConfig() {
  try {
    const res = await fetch('api/config', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data?.storageMode !== 'server') return;

    state.serverStorage = true;
    if (data.settings) {
      state.settings = normalizeSettings(data.settings);
      saveSettings();
    }
    state.hasCustomTemplate = Boolean(data.hasCustomTemplate);
    state.customTemplateName = data.customTemplateName || '';

    if (el.storageNote) {
      el.storageNote.innerHTML = `Saved persistently in container volume (<code>${escapeHtml(data.dataDir || '/data')}/config.json</code>). Survives updates and migrations.`;
    }
    updateTemplateStatusUI();
  } catch {
    // Running in static/localStorage mode (e.g. start.bat) — keep browser defaults
  }
}

el.setTemplateFile.addEventListener('change', async () => {
  const f = el.setTemplateFile.files?.[0];
  if (!f) return;
  const buf = await f.arrayBuffer();

  if (state.serverStorage) {
    try {
      const res = await fetch('api/template', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'X-Template-Name': encodeURIComponent(f.name),
        },
        body: buf,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
      state.hasCustomTemplate = true;
      state.customTemplateName = data.customTemplateName || f.name;
      state.customTemplateBuffer = null; // Fetch persisted copy from /api/template
      updateTemplateStatusUI();
      showBanner(`Custom template "${state.customTemplateName}" saved to container volume.`, 'success');
    } catch (err) {
      showBanner(`Failed to save custom template: ${err.message}`, 'error');
    }
  } else {
    state.customTemplateBuffer = buf;
    state.hasCustomTemplate = true;
    state.customTemplateName = f.name;
    updateTemplateStatusUI();
  }
  el.setTemplateFile.value = '';
});

el.btnResetTemplate.addEventListener('click', async () => {
  if (state.serverStorage) {
    try {
      const res = await fetch('api/template', { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Reset failed (${res.status})`);
    } catch (err) {
      showBanner(`Failed to reset template: ${err.message}`, 'error');
      return;
    }
  }
  state.customTemplateBuffer = null;
  state.hasCustomTemplate = false;
  state.customTemplateName = '';
  updateTemplateStatusUI();
  showBanner('Reset to built-in Excel template.', 'info');
});

el.settingsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const provider = el.setProvider.value;
  draftApiKeys[provider] = el.setApiKey.value.trim();
  const selectedModel = el.setModel.value === CUSTOM_MODEL_VALUE
    ? el.setCustomModel.value.trim()
    : el.setModel.value;
  const model = selectedModel || PROVIDER_PRESETS[provider]?.defaultModel || '';

  if (provider === 'custom' && (!el.setCustomBaseUrl.value.trim() || !model)) {
    showBanner('Custom provider requires both a Base URL and a Model ID.', 'warn');
    return;
  }

  const nextSettings = normalizeSettings({
    provider,
    model,
    apiKeys: { ...draftApiKeys },
    apiKey: draftApiKeys[provider] || '',
    customBaseUrl: el.setCustomBaseUrl.value.trim(),
    officeName: el.setOfficeName.value.trim() || DEFAULT_SETTINGS.officeName,
    officeKeywords: el.setOfficeKeywords.value.trim() || DEFAULT_SETTINGS.officeKeywords,
    houseName: el.setHouseName.value.trim() || DEFAULT_SETTINGS.houseName,
    houseKeywords: el.setHouseKeywords.value.trim() || DEFAULT_SETTINGS.houseKeywords,
  });

  if (state.serverStorage) {
    try {
      const res = await fetch('api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nextSettings),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Save failed (${res.status})`);
      state.settings = normalizeSettings(data.settings || nextSettings);
      saveSettings();
      el.settingsDialog.close();
      showBanner('Settings saved persistently to container volume (/data/config.json).', 'success');
    } catch (err) {
      showBanner(`Failed to save settings: ${err.message}`, 'error');
    }
  } else {
    state.settings = nextSettings;
    saveSettings();
    el.settingsDialog.close();
    showBanner('Settings saved.', 'success');
  }
});

// Lightbox Dialog
function openLightbox(src, title) {
  el.lightboxImg.src = src;
  el.lightboxTitle.textContent = title || 'Preview';
  el.lightboxDialog.showModal();
}
el.btnCloseLightbox.addEventListener('click', () => el.lightboxDialog.close());
el.lightboxDialog.addEventListener('click', (e) => {
  if (e.target === el.lightboxDialog) el.lightboxDialog.close();
});

// Utilities
function round2(n) { return Math.round(n * 100) / 100; }
function escapeHtml(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) {
  return escapeHtml(s);
}

// Initial render & load persistent server config if available
updateFileBadges();
updateTemplateStatusUI();
renderAll();
initServerConfig();

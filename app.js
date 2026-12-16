/**
 * School Dismissal Management System (SDMS) — Classroom Monitor Frontend
 * Hosted on GitHub Pages; connects directly to Firebase Realtime Database.
 */

const FIREBASE_CONFIG = {
  apiKey: "AIzaSyAD7OJEAZjcLBhAi0CNtQyIVfSK1j1zM0Q",
  authDomain: "dismissal-bd37a.firebaseapp.com",
  databaseURL: "https://dismissal-bd37a-default-rtdb.firebaseio.com",
  projectId: "dismissal-bd37a",
  storageBucket: "dismissal-bd37a.firebasestorage.app",
  messagingSenderId: "80521146789",
  appId: "1:80521146789:web:0e69562af974816a0c384c"
};

const CONFIG = {
  STORAGE_KEY: 'sdms_last_selection',

  // Dynamic squarish tile sizing parameters (in pixels)
  TILE_MAX_SIZE: 215,
  TILE_MIN_SIZE: 136, // Floor below which tiles stop shrinking & scroll vertically
  TILE_ASPECT_RATIO: 0.92, // height / width ratio for squarish proportions
  TILE_GAP: 10,
  TILE_PADDING: 10
};

// Exact left-to-right panel order on the Start Screen
const GRADE_PANELS = ['preK', 'K', '1', '2', '3', '4', '5'];

const STATE = {
  view: 'start', // 'start' | 'monitor'
  filterType: 'grade', // 'grade' | 'class'
  filterValue: '',
  students: [],
  activeBuses: [],
  busStatuses: {},
  mruBuses: [],
  knownVisibleIds: new Set(),
  recentNewIds: new Set(),
  knownActiveBuses: new Set(),
  knownBusStatuses: {},
  recentNewBuses: new Set(),
  hasLoadedInitialStudents: false,
  hasLoadedInitialBuses: false,
  hasInitializedMonitorTracking: false,
  soundEnabled: true,
  audioCtx: null,
  isFirebaseConnected: false,
  hasEverConnected: false
};

let db = null;

/* ==========================================================================
   INITIALIZATION & REALTIME LISTENERS
   ========================================================================== */
document.addEventListener('DOMContentLoaded', () => {
  bindHeaderEvents();
  setupResizeObservers();

  // Unlock Web Audio on first user interaction when start screen is auto-skipped
  ['pointerdown', 'keydown'].forEach((evt) => {
    document.addEventListener(evt, unlockAudioContext, { once: true });
  });

  const savedSelection = loadLastSelection();
  if (savedSelection) {
    openMonitorView(savedSelection.filterType, savedSelection.filterValue, savedSelection.displayTitle);
  } else {
    renderAll();
  }

  initFirebaseRealtime();

  // Refresh whole-minute counters every 5 seconds
  setInterval(() => {
    if (STATE.view === 'monitor') {
      updateWholeMinuteBadges();
    }
  }, 5000);
});

function showStatusBanner(message) {
  const banner = document.getElementById('demo-banner');
  if (!banner) return;
  banner.textContent = message;
  banner.classList.remove('hidden');
}

function hideStatusBanner() {
  const banner = document.getElementById('demo-banner');
  if (banner) banner.classList.add('hidden');
}

function bindHeaderEvents() {
  document.getElementById('btn-back-start').addEventListener('click', () => {
    STATE.view = 'start';
    STATE.hasInitializedMonitorTracking = false;
    STATE.knownVisibleIds.clear();
    STATE.recentNewIds.clear();
    STATE.knownActiveBuses.clear();
    STATE.knownBusStatuses = {};
    STATE.recentNewBuses.clear();

    try {
      localStorage.removeItem(CONFIG.STORAGE_KEY);
    } catch (e) {}

    document.getElementById('btn-back-start').classList.add('hidden');
    document.getElementById('header-title').textContent = 'DISMISSAL';
    document.getElementById('header-subtitle').classList.add('hidden');

    document.getElementById('screen-monitor').classList.add('hidden');
    document.getElementById('screen-start').classList.remove('hidden');
    renderStartScreen();
  });

  document.getElementById('btn-sound-toggle').addEventListener('click', () => {
    STATE.soundEnabled = !STATE.soundEnabled;
    const btn = document.getElementById('btn-sound-toggle');
    btn.textContent = STATE.soundEnabled ? '🔔 Chime On' : '🔇 Muted';
    btn.classList.toggle('muted', !STATE.soundEnabled);
    if (STATE.soundEnabled) {
      unlockAudioContext();
      playPleasantNotificationChime();
    }
  });
}

function setupResizeObservers() {
  const busesList = document.getElementById('buses-list');
  const valetGrid = document.getElementById('valet-grid');
  const pickupGrid = document.getElementById('pickup-grid');

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver((entries) => {
      if (STATE.view !== 'monitor') return;
      for (const entry of entries) {
        if (entry.target === busesList) {
          updateBusesPanelWidth();
        } else {
          applyDynamicTileSizing(entry.target);
        }
      }
    });
    ro.observe(busesList);
    ro.observe(valetGrid);
    ro.observe(pickupGrid);
  } else {
    window.addEventListener('resize', () => {
      if (STATE.view === 'monitor') {
        updateBusesPanelWidth();
        applyDynamicTileSizing(valetGrid);
        applyDynamicTileSizing(pickupGrid);
      }
    });
  }
}

/* ==========================================================================
   FIREBASE REALTIME DATABASE SYNC & LOCATION WRITES
   ========================================================================== */
function initFirebaseRealtime() {
  try {
    if (!firebase.apps.length) {
      firebase.initializeApp(FIREBASE_CONFIG);
    }
    db = firebase.database();

    firebase.auth().onAuthStateChanged((user) => {
      if (user) {
        attachDatabaseListeners();
      }
    });

    firebase.auth().signInAnonymously().catch((err) => {
      console.error('Firebase Anonymous Auth error:', err);
      showStatusBanner('Authentication notice: Enable Anonymous sign-in in Firebase Console > Authentication > Sign-in method.');
      updateSyncBadge(false, 'Auth Error');
    });
  } catch (err) {
    console.error('Firebase initialization error:', err);
    showStatusBanner('Connection error — please refresh the page.');
    updateSyncBadge(false, 'Syncing...');
  }
}

function attachDatabaseListeners() {
  // 1. Live WebSocket connection monitor
  db.ref('.info/connected').on('value', (snap) => {
    const connected = Boolean(snap.val());
    STATE.isFirebaseConnected = connected;
    if (connected) {
      STATE.hasEverConnected = true;
      hideStatusBanner();
      updateSyncBadge(true, 'Live • Synced');
    } else if (STATE.hasEverConnected) {
      updateSyncBadge(false, 'Reconnecting...');
    }
  });

  // 2. Students roster & live status listener
  db.ref('students').on(
    'value',
    (snap) => {
      const rawMap = snap.val();
      const parsedStudents = [];

      if (rawMap && typeof rawMap === 'object') {
        Object.keys(rawMap).forEach((key) => {
          const item = rawMap[key];
          if (!item || typeof item !== 'object') return;

          const first = String(item.first || '').trim();
          const last = String(item.last || '').trim();
          if (!first && !last) return;

          const rowIndex = Number(item.rowIndex) || Number(String(key).replace(/^r_/, '')) || 0;
          if (!rowIndex) return;

          parsedStudents.push({
            rowIndex: rowIndex,
            first: first,
            last: last,
            classInfo: String(item.classInfo || '').trim(),
            status: String(item.status || 'waiting').trim() || 'waiting',
            grade: String(item.grade || '').trim(),
            time: item.time || 0,
            mode: String(item.mode || '').trim(),
            location: String(item.location || '').trim()
          });
        });
      }

      STATE.students = parsedStudents;
      STATE.hasLoadedInitialStudents = true;
      hideStatusBanner();
      updateSyncBadge(true, 'Live • Synced');
      renderAll();
    },
    (err) => {
      console.error('Firebase /students listener error:', err);
      showStatusBanner('Temporary sync delay — retrying automatically...');
      updateSyncBadge(false, 'Syncing...');
    }
  );

  // 3. Active buses & status ('On Deck' / 'Loading Now') listener
  db.ref('buses/active').on(
    'value',
    (snap) => {
      const rawActive = snap.val();
      const busEntries = [];

      if (rawActive && typeof rawActive === 'object') {
        Object.keys(rawActive).forEach((key) => {
          const entry = rawActive[key];
          if (!entry || typeof entry !== 'object') return;
          const name = String(entry.name || decodeBusKey(key)).trim();
          if (!name) return;

          busEntries.push({
            name: name,
            status: String(entry.status || 'On Deck').trim() || 'On Deck',
            order: typeof entry.order === 'number' ? entry.order : 9999
          });
        });
      }

      busEntries.sort((a, b) => a.order - b.order);

      const nextActiveBuses = [];
      const nextBusStatuses = {};
      busEntries.forEach((b) => {
        nextActiveBuses.push(b.name);
        nextBusStatuses[b.name] = b.status;
      });

      STATE.activeBuses = nextActiveBuses;
      STATE.busStatuses = nextBusStatuses;
      STATE.hasLoadedInitialBuses = true;

      if (STATE.view === 'monitor') {
        renderMonitorScreen();
      }
    },
    (err) => {
      console.error('Firebase /buses/active listener error:', err);
    }
  );

  // 4. Recent (MRU) buses listener for dynamic Called Buses panel width
  db.ref('buses/mru').on(
    'value',
    (snap) => {
      const rawMru = snap.val();
      let list = [];
      if (Array.isArray(rawMru)) {
        list = rawMru;
      } else if (rawMru && typeof rawMru === 'object') {
        list = Object.values(rawMru);
      }
      STATE.mruBuses = list.map((s) => String(s || '').trim()).filter(Boolean);

      if (STATE.view === 'monitor') {
        updateBusesPanelWidth();
      }
    },
    (err) => {
      console.error('Firebase /buses/mru listener error:', err);
    }
  );
}

function decodeBusKey(key) {
  try {
    return decodeURIComponent(String(key || '').replace(/%2E/gi, '.'));
  } catch (e) {
    return String(key || '');
  }
}

function updateSyncBadge(isHealthy, customText) {
  const badge = document.getElementById('sync-badge');
  if (!badge) return;

  if (isHealthy) {
    badge.className = 'sync-badge sync-live';
    badge.textContent = customText || 'Live • Synced';
  } else {
    badge.className = 'sync-badge sync-warn';
    badge.textContent = customText || 'Syncing...';
  }
}

function sendLocationUpdate(rowIndex, locationValue) {
  if (!db || !rowIndex) return;

  db.ref(`students/r_${rowIndex}`)
    .update({ location: String(locationValue || '') })
    .catch((err) => {
      console.error('Firebase location update failed:', err);
      showStatusBanner('Temporary sync delay — retrying automatically...');
      updateSyncBadge(false, 'Syncing...');
    });
}

/* ==========================================================================
   SCREEN 1: 7-PANEL START SCREEN (preK, K, 1, 2, 3, 4, 5)
   ========================================================================== */
function extractClassPrefix(classInfo) {
  const raw = String(classInfo || '').trim();
  if (!raw) return '';
  const sepIdx = raw.indexOf(' - ');
  return (sepIdx !== -1 ? raw.slice(0, sepIdx) : raw).trim();
}

function getTeachersForGrade(grade) {
  const teacherSet = new Set();
  const targetGrade = String(grade).trim().toLowerCase();

  STATE.students.forEach((st) => {
    if (String(st.grade || '').trim().toLowerCase() === targetGrade) {
      const teacher = extractClassPrefix(st.classInfo);
      if (teacher) teacherSet.add(teacher);
    }
  });
  return Array.from(teacherSet).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

function countActiveStudentsForTeacher(teacherName) {
  return STATE.students.filter((st) => {
    if (st.status !== 'Needed at Valet' && st.status !== 'Needed at Pick Up Door') {
      return false;
    }
    return extractClassPrefix(st.classInfo) === teacherName;
  }).length;
}

function renderStartScreen() {
  const container = document.getElementById('grade-panels-container');
  container.innerHTML = '';

  GRADE_PANELS.forEach((grade) => {
    const panel = document.createElement('section');
    panel.className = `grade-panel grade-panel-${grade}`;

    // Grade Header
    const header = document.createElement('div');
    header.className = 'grade-panel-header';
    const h2 = document.createElement('h2');
    h2.textContent = grade;
    header.appendChild(h2);

    // Teacher Buttons List for this Grade Level
    const teacherList = document.createElement('div');
    teacherList.className = 'teacher-buttons-list';

    const teachers = getTeachersForGrade(grade);
    if (teachers.length === 0) {
      const note = document.createElement('div');
      note.className = 'no-teachers-note';
      note.textContent = STATE.students.length === 0 ? 'Loading classes...' : 'No classes listed';
      teacherList.appendChild(note);
    } else {
      teachers.forEach((teacher) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'teacher-btn';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'teacher-btn-name';
        nameSpan.textContent = teacher;
        btn.appendChild(nameSpan);

        const activeCount = countActiveStudentsForTeacher(teacher);
        if (activeCount > 0) {
          const dot = document.createElement('span');
          dot.className = 'teacher-active-dot';
          dot.textContent = activeCount;
          btn.appendChild(dot);
        }

        btn.addEventListener('click', () => {
          const gradeLabel = grade === 'preK' || grade === 'K' ? grade : `Grade ${grade}`;
          openMonitorView('class', teacher, `${teacher} (${gradeLabel})`);
        });

        teacherList.appendChild(btn);
      });
    }

    // Bottom 'Whole Grade' Button
    const wholeGradeBtn = document.createElement('button');
    wholeGradeBtn.type = 'button';
    wholeGradeBtn.className = `whole-grade-btn whole-grade-${grade}`;
    wholeGradeBtn.textContent = 'Whole Grade';
    wholeGradeBtn.addEventListener('click', () => {
      const gradeLabel = grade === 'preK' || grade === 'K' ? `${grade} — Whole Grade` : `Grade ${grade} — Whole Grade`;
      openMonitorView('grade', grade, gradeLabel);
    });

    panel.append(header, teacherList, wholeGradeBtn);
    container.appendChild(panel);
  });
}

function saveLastSelection(filterType, filterValue, displayTitle) {
  try {
    localStorage.setItem(
      CONFIG.STORAGE_KEY,
      JSON.stringify({ filterType, filterValue, displayTitle })
    );
  } catch (e) {}
}

function loadLastSelection() {
  try {
    const raw = localStorage.getItem(CONFIG.STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      (parsed.filterType === 'class' || parsed.filterType === 'grade') &&
      typeof parsed.filterValue === 'string' &&
      parsed.filterValue.trim() !== ''
    ) {
      return {
        filterType: parsed.filterType,
        filterValue: parsed.filterValue,
        displayTitle: typeof parsed.displayTitle === 'string' ? parsed.displayTitle : parsed.filterValue
      };
    }
  } catch (e) {}
  return null;
}

function openMonitorView(filterType, filterValue, displayTitle) {
  unlockAudioContext();
  saveLastSelection(filterType, filterValue, displayTitle);

  STATE.view = 'monitor';
  STATE.filterType = filterType;
  STATE.filterValue = filterValue;
  STATE.hasInitializedMonitorTracking = false;
  STATE.knownVisibleIds.clear();
  STATE.recentNewIds.clear();
  STATE.knownActiveBuses.clear();
  STATE.knownBusStatuses = {};
  STATE.recentNewBuses.clear();

  document.getElementById('btn-back-start').classList.remove('hidden');
  document.getElementById('header-title').textContent = 'DISMISSAL';

  const subtitle = document.getElementById('header-subtitle');
  subtitle.textContent = displayTitle || filterValue;
  subtitle.classList.remove('hidden');

  document.getElementById('screen-start').classList.add('hidden');
  document.getElementById('screen-monitor').classList.remove('hidden');

  renderMonitorScreen();
}

/* ==========================================================================
   SCREEN 2: THREE-PANEL MONITOR (BUSES, NEEDED AT VALET, NEEDED AT PICK UP DOOR)
   ========================================================================== */
function isBusLoadingNow(busName) {
  const status = String((STATE.busStatuses && STATE.busStatuses[busName]) || '').trim().toLowerCase();
  return status === 'loading now';
}

function renderMonitorScreen() {
  const matchingStudents = STATE.students.filter((st) => {
    if (STATE.filterType === 'grade') {
      return String(st.grade || '').trim().toLowerCase() === String(STATE.filterValue).trim().toLowerCase();
    }
    if (STATE.filterType === 'class') {
      return extractClassPrefix(st.classInfo) === STATE.filterValue;
    }
    return true;
  });

  const valetStudents = matchingStudents
    .filter((st) => st.status === 'Needed at Valet')
    .sort(compareStudentsByLastThenFirst);

  const pickupStudents = matchingStudents
    .filter((st) => st.status === 'Needed at Pick Up Door')
    .sort(compareStudentsByLastThenFirst);

  // Track newly appeared student tiles, newly added buses, and buses switching to 'Loading Now'
  const currentVisibleIds = new Set();
  valetStudents.forEach((s) => currentVisibleIds.add(s.rowIndex));
  pickupStudents.forEach((s) => currentVisibleIds.add(s.rowIndex));

  const currentBusSet = new Set(STATE.activeBuses);
  const currentBusStatuses = {};
  STATE.activeBuses.forEach((busStr) => {
    currentBusStatuses[busStr] = isBusLoadingNow(busStr) ? 'Loading Now' : 'On Deck';
  });

  const hasLoadedInitialData = STATE.hasLoadedInitialStudents && STATE.hasLoadedInitialBuses;

  if (!hasLoadedInitialData) {
    // Wait until initial Firebase snapshots complete before seeding tracking sets
  } else if (!STATE.hasInitializedMonitorTracking) {
    STATE.knownVisibleIds = currentVisibleIds;
    STATE.knownActiveBuses = currentBusSet;
    STATE.knownBusStatuses = currentBusStatuses;
    STATE.hasInitializedMonitorTracking = true;
  } else {
    let shouldChime = false;

    currentVisibleIds.forEach((rowIdx) => {
      if (!STATE.knownVisibleIds.has(rowIdx)) {
        shouldChime = true;
        STATE.recentNewIds.add(rowIdx);
        setTimeout(() => {
          STATE.recentNewIds.delete(rowIdx);
        }, 2000);
      }
    });

    currentBusSet.forEach((busStr) => {
      const isNewBus = !STATE.knownActiveBuses.has(busStr);
      const justStartedLoading =
        currentBusStatuses[busStr] === 'Loading Now' &&
        STATE.knownBusStatuses[busStr] !== 'Loading Now';

      if (isNewBus || justStartedLoading) {
        shouldChime = true;
        STATE.recentNewBuses.add(busStr);
        setTimeout(() => {
          STATE.recentNewBuses.delete(busStr);
        }, 2000);
      }
    });

    STATE.knownVisibleIds = currentVisibleIds;
    STATE.knownActiveBuses = currentBusSet;
    STATE.knownBusStatuses = currentBusStatuses;

    if (shouldChime) {
      playPleasantNotificationChime();
    }
  }

  updateBusesPanelWidth();
  renderCalledBusesPanel();

  document.getElementById('count-valet').textContent = valetStudents.length;
  document.getElementById('count-pickup').textContent = pickupStudents.length;

  renderStudentTilesPanel('valet-grid', valetStudents, 'No students currently needed at Valet.');
  renderStudentTilesPanel('pickup-grid', pickupStudents, 'No students currently needed at Pick Up Door.');
}

function updateBusesPanelWidth() {
  const panelEl = document.getElementById('panel-buses');
  const listEl = document.getElementById('buses-list');
  if (!panelEl || !listEl) return;

  // 1. Size tile row height & font so 40 tiles (20 rows of 2) fit without scrolling
  const TARGET_ROWS = 20;
  const vPadding = 16; // 8px top + 8px bottom
  const rowGap = 4;    // 4px vertical gap between rows
  const listHeight = listEl.getBoundingClientRect().height;

  let rowHeight = 38;
  if (listHeight > 0) {
    const availableH = listHeight - vPadding - (TARGET_ROWS - 1) * rowGap;
    rowHeight = Math.max(22, Math.floor(availableH / TARGET_ROWS));
  }

  const fontPx = Math.max(10.5, Math.min(16, +(rowHeight * 0.37).toFixed(2)));
  const badgeFontPx = Math.max(8.5, Math.min(11, +(rowHeight * 0.25).toFixed(2)));

  panelEl.style.setProperty('--bus-row-height', `${rowHeight}px`);
  panelEl.style.setProperty('--bus-font-size', `${fontPx}px`);
  panelEl.style.setProperty('--bus-badge-size', `${badgeFontPx}px`);

  // 2. Size panel width for 2 columns of the widest bus string + inline badge
  const candidateStrings = [...STATE.mruBuses, ...STATE.activeBuses];
  const canvas = updateBusesPanelWidth._canvas || (updateBusesPanelWidth._canvas = document.createElement('canvas'));
  const ctx = canvas.getContext('2d');
  ctx.font = `800 ${fontPx}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;

  let maxTextWidth = 90;
  candidateStrings.forEach((str) => {
    const w = ctx.measureText(String(str || '')).width;
    if (w > maxTextWidth) maxTextWidth = w;
  });

  ctx.font = `800 ${badgeFontPx}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif`;
  const badgeWidth = Math.ceil(ctx.measureText('LOADING NOW').width + 18); // pill padding + gap

  const singleTileWidth = Math.ceil(maxTextWidth + badgeWidth + 24);
  const twoColPanelWidth = singleTileWidth * 2 + 6 + 16 + 3; // col gap + list padding + panel border
  const maxAllowedWidth = Math.max(340, Math.floor(window.innerWidth * 0.44));
  const computedPanelWidth = Math.max(320, Math.min(maxAllowedWidth, twoColPanelWidth));

  panelEl.style.width = `${computedPanelWidth}px`;
}

function renderCalledBusesPanel() {
  const listEl = document.getElementById('buses-list');
  document.getElementById('count-buses').textContent = STATE.activeBuses.length;
  listEl.innerHTML = '';

  if (STATE.activeBuses.length === 0) {
    listEl.innerHTML = '<div class="empty-buses">No buses called yet</div>';
    return;
  }

  STATE.activeBuses.forEach((busText) => {
    const pill = document.createElement('div');
    const isNewBus = STATE.recentNewBuses.has(busText);
    const isLoading = isBusLoadingNow(busText);

    pill.className = [
      'bus-pill',
      isLoading ? 'bus-loading' : '',
      isNewBus ? 'bus-new-pulse' : ''
    ].filter(Boolean).join(' ');

    const nameEl = document.createElement('div');
    nameEl.className = 'bus-pill-name';
    nameEl.textContent = busText;
    pill.appendChild(nameEl);

    if (isLoading) {
      const statusEl = document.createElement('div');
      statusEl.className = 'bus-status-badge';
      statusEl.textContent = 'Loading Now';
      pill.appendChild(statusEl);
    }

    listEl.appendChild(pill);
  });
}

function renderStudentTilesPanel(gridId, students, emptyMessage) {
  const gridEl = document.getElementById(gridId);
  gridEl.innerHTML = '';

  if (students.length === 0) {
    gridEl.style.gridTemplateColumns = '1fr';
    gridEl.style.gridAutoRows = 'auto';
    gridEl.style.overflowY = 'hidden';
    gridEl.innerHTML = `<div class="empty-panel-state">${emptyMessage}</div>`;
    return;
  }

  students.forEach((st) => {
    const tile = createStudentTileElement(st);
    gridEl.appendChild(tile);
  });

  applyDynamicTileSizing(gridEl);
}

function applyDynamicTileSizing(gridEl) {
  const count = gridEl.querySelectorAll('.student-tile').length;
  if (count === 0) return;

  const rect = gridEl.getBoundingClientRect();
  const availW = Math.max(160, rect.width - CONFIG.TILE_PADDING * 2);
  const availH = Math.max(160, rect.height - CONFIG.TILE_PADDING * 2);
  const gap = CONFIG.TILE_GAP;
  const minSize = CONFIG.TILE_MIN_SIZE;
  const maxSize = CONFIG.TILE_MAX_SIZE;
  const ratio = CONFIG.TILE_ASPECT_RATIO;

  const maxPossibleCols = Math.max(1, Math.floor((availW + gap) / (minSize + gap)));
  let bestCols = 1;
  let bestSize = 0;

  for (let cols = 1; cols <= maxPossibleCols; cols++) {
    const rows = Math.ceil(count / cols);
    const wPerTile = (availW - gap * (cols - 1)) / cols;
    const hPerTile = (availH - gap * (rows - 1)) / rows;
    const candidateSize = Math.min(wPerTile, hPerTile / ratio, maxSize);

    if (candidateSize > bestSize) {
      bestSize = candidateSize;
      bestCols = cols;
    }
  }

  if (bestSize >= minSize) {
    const tileH = Math.round(bestSize * ratio);
    gridEl.style.gridTemplateColumns = `repeat(${bestCols}, minmax(0, 1fr))`;
    gridEl.style.gridAutoRows = `${tileH}px`;
    gridEl.style.overflowY = 'hidden';
  } else {
    const floorCols = maxPossibleCols;
    const floorTileH = Math.round(minSize * ratio);
    gridEl.style.gridTemplateColumns = `repeat(${floorCols}, minmax(0, 1fr))`;
    gridEl.style.gridAutoRows = `${floorTileH}px`;
    gridEl.style.overflowY = 'auto';
  }
}

function createStudentTileElement(student) {
  const isOnWay = student.location === 'On the Way';
  const isNew = STATE.recentNewIds.has(student.rowIndex);

  const tile = document.createElement('div');
  tile.className = [
    'student-tile',
    isOnWay ? 'tile-on-way' : '',
    isNew ? 'tile-new-pulse' : ''
  ].filter(Boolean).join(' ');
  tile.dataset.rowIndex = student.rowIndex;

  const topRow = document.createElement('div');
  topRow.className = 'tile-top';

  const namesCol = document.createElement('div');
  namesCol.className = 'tile-names';

  const firstEl = document.createElement('span');
  firstEl.className = 'tile-name-first';
  firstEl.textContent = student.first;

  const lastEl = document.createElement('span');
  lastEl.className = 'tile-name-last';
  lastEl.textContent = student.last;

  namesCol.append(firstEl, lastEl);

  const wholeMins = getWholeElapsedMinutes(student.time);
  const minBadge = document.createElement('span');
  minBadge.className = getMinuteBadgeClass(wholeMins);
  minBadge.dataset.isoTime = student.time || '';
  minBadge.textContent = `${wholeMins}m`;

  topRow.append(namesCol, minBadge);

  const bottomRow = document.createElement('div');
  bottomRow.className = 'tile-checkboxes';

  const options = [
    { value: 'Bus', label: 'Bus', checkedClass: 'checked-bus' },
    { value: 'Aftercare', label: 'Aftercare', checkedClass: 'checked-aftercare' },
    { value: 'On the Way', label: 'On the Way', checkedClass: 'checked-onway' },
    { value: 'Absent', label: 'Absent', checkedClass: 'checked-absent' },
    { value: 'Safety Patrol', label: 'Safety Patrol', checkedClass: 'checked-safety-patrol' }
  ];

  options.forEach((opt) => {
    const isChecked = student.location === opt.value;
    const label = document.createElement('label');
    label.className = `loc-option ${isChecked ? opt.checkedClass : ''}`.trim();

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = isChecked;

    cb.addEventListener('change', () => {
      const nextLocation = cb.checked ? opt.value : '';
      student.location = nextLocation;

      renderMonitorScreen();
      sendLocationUpdate(student.rowIndex, nextLocation);
    });

    const text = document.createElement('span');
    text.textContent = opt.label;

    label.append(cb, text);
    bottomRow.appendChild(label);
  });

  tile.append(topRow, bottomRow);
  return tile;
}

/* ==========================================================================
   WHOLE-MINUTE COUNTER HELPERS
   ========================================================================== */
function getTimestampMs(timeInput) {
  if (!timeInput) return 0;
  if (typeof timeInput === 'number') {
    return isFinite(timeInput) && timeInput > 0 ? timeInput : 0;
  }

  const str = String(timeInput).trim();
  if (!str || str === '0') return 0;

  if (/^\d+$/.test(str)) {
    const num = Number(str);
    return isFinite(num) && num > 0 ? num : 0;
  }

  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(str)
    ? str.replace(' ', 'T')
    : str;

  const parsed = Date.parse(normalized);
  if (!isNaN(parsed)) return parsed;

  const match = str.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (match) {
    let hours = Number(match[1]);
    const mins = Number(match[2]);
    const secs = Number(match[3] || 0);
    const meridiem = (match[4] || '').toUpperCase();
    if (meridiem === 'PM' && hours < 12) hours += 12;
    if (meridiem === 'AM' && hours === 12) hours = 0;
    const d = new Date();
    d.setHours(hours, mins, secs, 0);
    return d.getTime();
  }

  return 0;
}

function getWholeElapsedMinutes(timeInput) {
  const startMs = getTimestampMs(timeInput);
  if (!startMs) return 0;
  const elapsedSec = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
  return Math.floor(elapsedSec / 60);
}

function getMinuteBadgeClass(wholeMinutes) {
  if (wholeMinutes >= 10) return 'tile-minutes min-alert';
  if (wholeMinutes >= 5) return 'tile-minutes min-warn';
  return 'tile-minutes';
}

function updateWholeMinuteBadges() {
  document.querySelectorAll('.tile-minutes').forEach((badge) => {
    const mins = getWholeElapsedMinutes(badge.dataset.isoTime);
    badge.textContent = `${mins}m`;
    badge.className = getMinuteBadgeClass(mins);
  });
}

/* ==========================================================================
   PLEASANT WEB AUDIO NOTIFICATION CHIME
   ========================================================================== */
function unlockAudioContext() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!STATE.audioCtx) {
      STATE.audioCtx = new AudioContextClass();
    }
    if (STATE.audioCtx.state === 'suspended') {
      STATE.audioCtx.resume();
    }
  } catch (e) {}
}

function playPleasantNotificationChime() {
  if (!STATE.soundEnabled) return;
  try {
    unlockAudioContext();
    const ctx = STATE.audioCtx;
    if (!ctx) return;

    const now = ctx.currentTime;
    const notes = [
      { freq: 659.25, start: 0.0, duration: 0.45, gain: 0.14 },
      { freq: 880.00, start: 0.14, duration: 0.65, gain: 0.16 }
    ];

    notes.forEach((n) => {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.start);

      gainNode.gain.setValueAtTime(0.0001, now + n.start);
      gainNode.gain.exponentialRampToValueAtTime(n.gain, now + n.start + 0.02);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.duration);

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);

      osc.start(now + n.start);
      osc.stop(now + n.start + n.duration + 0.05);
    });
  } catch (e) {}
}

/* ==========================================================================
   SHARED RENDER & SORTING
   ========================================================================== */
function renderAll() {
  if (STATE.view === 'start') {
    renderStartScreen();
  } else {
    renderMonitorScreen();
  }
}

function compareStudentsByLastThenFirst(a, b) {
  const lastCmp = a.last.localeCompare(b.last, undefined, { sensitivity: 'base' });
  if (lastCmp !== 0) return lastCmp;
  return a.first.localeCompare(b.first, undefined, { sensitivity: 'base' });
}

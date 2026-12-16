/**
 * School Dismissal Management System (SDMS) — Classroom & Hallway Receiver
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
  DEFAULT_ALERT_THRESHOLD_SECONDS: 600, // 10 minutes
  GRADES_ORDER: ['PreK', 'K', '1', '2', '3', '4', '5'],
  LOCATION_OPTIONS: ['On the Way', 'Bus', 'Aftercare', 'Absent', 'Safety Patrol'],
  STORAGE_SELECTION_KEY: 'sdms_last_selection',
  STORAGE_SOUND_KEY: 'sdms_chime_enabled'
};

const STATE = {
  alertThresholdSeconds: CONFIG.DEFAULT_ALERT_THRESHOLD_SECONDS,
  students: [],
  activeBuses: [],
  mruBuses: [],
  // selection: null | { type: 'class', grade: '3', classInfo: 'Smith - 104' } | { type: 'grade', grade: '3' }
  selection: null,
  soundEnabled: true,
  audioCtx: null,
  hasLoadedInitialStudents: false,
  hasLoadedInitialBuses: false,
  knownQueueStudentIds: new Set(),
  knownBusSignatures: new Set(),
  isFirebaseConnected: false,
  hasEverConnected: false
};

let db = null;

/* ==========================================================================
   INITIALIZATION
   ========================================================================== */
document.addEventListener('DOMContentLoaded', () => {
  loadSavedPreferences();
  bindHeaderEvents();
  initFirebaseRealtime();

  // Live 1-second timer for wait counters and 10-minute escalation colors
  setInterval(tickLiveTimers, 1000);
});

function loadSavedPreferences() {
  try {
    const savedSound = localStorage.getItem(CONFIG.STORAGE_SOUND_KEY);
    if (savedSound === 'false') {
      STATE.soundEnabled = false;
    }

    const savedSelection = localStorage.getItem(CONFIG.STORAGE_SELECTION_KEY);
    if (savedSelection) {
      const parsed = JSON.parse(savedSelection);
      if (parsed && (parsed.type === 'class' || parsed.type === 'grade')) {
        STATE.selection = parsed;
      }
    }
  } catch (e) {
    // Ignore storage access errors
  }

  updateSoundButtonUI();
}

function saveSelection(selection) {
  STATE.selection = selection;
  try {
    if (selection) {
      localStorage.setItem(CONFIG.STORAGE_SELECTION_KEY, JSON.stringify(selection));
    } else {
      localStorage.removeItem(CONFIG.STORAGE_SELECTION_KEY);
    }
  } catch (e) {}
}

function bindHeaderEvents() {
  const backBtn = document.getElementById('btn-back-start');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      saveSelection(null);
      STATE.knownQueueStudentIds.clear();
      renderView();
    });
  }

  const soundBtn = document.getElementById('btn-sound-toggle');
  if (soundBtn) {
    soundBtn.addEventListener('click', () => {
      unlockAudioContext();
      STATE.soundEnabled = !STATE.soundEnabled;
      try {
        localStorage.setItem(CONFIG.STORAGE_SOUND_KEY, String(STATE.soundEnabled));
      } catch (e) {}
      updateSoundButtonUI();
      if (STATE.soundEnabled) {
        playNotificationChime();
      }
    });
  }

  // Unlock browser Web Audio on first user interaction anywhere on the page
  document.addEventListener('pointerdown', unlockAudioContext, { once: true });
}

function updateSoundButtonUI() {
  const soundBtn = document.getElementById('btn-sound-toggle');
  if (!soundBtn) return;
  soundBtn.textContent = STATE.soundEnabled ? '🔔 Chime On' : '🔕 Chime Off';
  soundBtn.classList.toggle('muted', !STATE.soundEnabled);
}

/* ==========================================================================
   WEB AUDIO NOTIFICATION CHIME
   ========================================================================== */
function unlockAudioContext() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!STATE.audioCtx) {
      STATE.audioCtx = new AudioCtx();
    }
    if (STATE.audioCtx.state === 'suspended') {
      STATE.audioCtx.resume();
    }
  } catch (e) {}
}

function playNotificationChime() {
  if (!STATE.soundEnabled) return;
  try {
    unlockAudioContext();
    if (!STATE.audioCtx) return;

    const now = STATE.audioCtx.currentTime;
    const notes = [587.33, 880]; // D5 -> A5 gentle two-tone chime

    notes.forEach((freq, idx) => {
      const osc = STATE.audioCtx.createOscillator();
      const gain = STATE.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);

      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.45);

      osc.connect(gain);
      gain.connect(STATE.audioCtx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.48);
    });
  } catch (e) {
    // Browser blocked autoplay before user click
  }
}

/* ==========================================================================
   FIREBASE REALTIME DATABASE CONNECTION & LISTENERS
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
      updateSyncBadge(false, 'Auth Error');
      showBanner('Authentication notice: Enable Anonymous sign-in in Firebase Console > Authentication.');
    });
  } catch (err) {
    console.error('Firebase initialization error:', err);
    updateSyncBadge(false, 'Connection Error');
    showBanner('Unable to initialize Firebase — please refresh the page.');
  }
}

function attachDatabaseListeners() {
  // 1. Connection status indicator
  db.ref('.info/connected').on('value', (snap) => {
    const connected = Boolean(snap.val());
    STATE.isFirebaseConnected = connected;
    if (connected) {
      STATE.hasEverConnected = true;
      hideBanner();
      updateSyncBadge(true, 'Live • Synced');
    } else if (STATE.hasEverConnected) {
      updateSyncBadge(false, 'Reconnecting...');
    }
  });

  // 2. Configurable alert threshold (default 600s)
  db.ref('config/alertThresholdSeconds').on('value', (snap) => {
    const val = Number(snap.val());
    if (!isNaN(val) && val > 0) {
      STATE.alertThresholdSeconds = val;
      tickLiveTimers();
    }
  });

  // 3. Students roster & live status listener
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
      hideBanner();
      updateSyncBadge(true, 'Live • Synced');

      checkNewStudentsAndNotify();
      renderView();
    },
    (err) => {
      console.error('Firebase /students listener error:', err);
      updateSyncBadge(false, 'Sync Error');
      showBanner('Temporary sync delay — reconnecting automatically...');
    }
  );

  // 4. Active buses listener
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
            status: normalizeBusStatus(entry.status),
            order: typeof entry.order === 'number' ? entry.order : 9999
          });
        });
      }

      busEntries.sort((a, b) => a.order - b.order);
      STATE.activeBuses = busEntries;

      checkNewBusesAndNotify();
      updateBusesPanelWidth();
      if (STATE.selection) {
        renderMonitorScreen();
      }
    },
    (err) => {
      console.error('Firebase /buses/active listener error:', err);
    }
  );

  // 5. MRU buses listener (used to size Called Buses column smoothly)
  db.ref('buses/mru').on('value', (snap) => {
    const rawMru = snap.val();
    let list = [];
    if (Array.isArray(rawMru)) {
      list = rawMru;
    } else if (rawMru && typeof rawMru === 'object') {
      list = Object.values(rawMru);
    }
    STATE.mruBuses = list.map((s) => String(s || '').trim()).filter(Boolean);
    updateBusesPanelWidth();
  });
}

function checkNewStudentsAndNotify() {
  if (!STATE.selection) {
    STATE.hasLoadedInitialStudents = true;
    return;
  }

  const matchingQueue = getFilteredQueueStudents();
  const currentIds = new Set(matchingQueue.map((s) => s.rowIndex));

  if (STATE.hasLoadedInitialStudents) {
    let hasNewStudent = false;
    currentIds.forEach((id) => {
      if (!STATE.knownQueueStudentIds.has(id)) {
        hasNewStudent = true;
      }
    });
    if (hasNewStudent) {
      playNotificationChime();
    }
  }

  STATE.knownQueueStudentIds = currentIds;
  STATE.hasLoadedInitialStudents = true;
}

function checkNewBusesAndNotify() {
  const currentSignatures = new Set(
    STATE.activeBuses.map((b) => `${b.name}::${b.status}`)
  );

  if (STATE.hasLoadedInitialBuses && STATE.selection) {
    let shouldChime = false;
    currentSignatures.forEach((sig) => {
      if (!STATE.knownBusSignatures.has(sig)) {
        shouldChime = true;
      }
    });
    if (shouldChime) {
      playNotificationChime();
    }
  }

  STATE.knownBusSignatures = currentSignatures;
  STATE.hasLoadedInitialBuses = true;
}

function updateBusesPanelWidth() {
  const allNames = [
    ...STATE.activeBuses.map((b) => b.name),
    ...STATE.mruBuses
  ];
  const longestLen = allNames.reduce((max, str) => Math.max(max, str.length), 10);
  const clampedCh = Math.max(12, Math.min(26, longestLen + 4));
  document.documentElement.style.setProperty('--bus-col-ch', `${clampedCh}ch`);
}

function updateSyncBadge(isLive, label) {
  const badge = document.getElementById('sync-badge');
  if (!badge) return;
  badge.textContent = label;
  badge.classList.toggle('sync-live', isLive);
  badge.classList.toggle('sync-warn', !isLive);
}

function showBanner(msg) {
  const banner = document.getElementById('demo-banner');
  if (!banner) return;
  banner.textContent = msg;
  banner.classList.remove('hidden');
}

function hideBanner() {
  const banner = document.getElementById('demo-banner');
  if (banner) banner.classList.add('hidden');
}

/* ==========================================================================
   VIEW ROUTING & START SCREEN (7 GRADE PANELS)
   ========================================================================== */
function renderView() {
  const startScreen = document.getElementById('screen-start');
  const monitorScreen = document.getElementById('screen-monitor');
  const backBtn = document.getElementById('btn-back-start');
  const titleEl = document.getElementById('header-title');
  const subtitleEl = document.getElementById('header-subtitle');

  if (!STATE.selection) {
    startScreen.classList.remove('hidden');
    monitorScreen.classList.add('hidden');
    backBtn.classList.add('hidden');
    titleEl.textContent = 'DISMISSAL';
    subtitleEl.classList.add('hidden');
    subtitleEl.textContent = '';
    renderStartScreen();
  } else {
    startScreen.classList.add('hidden');
    monitorScreen.classList.remove('hidden');
    backBtn.classList.remove('hidden');

    if (STATE.selection.type === 'grade') {
      titleEl.textContent = formatGradeTitle(STATE.selection.grade);
      subtitleEl.textContent = 'All Classes';
      subtitleEl.classList.remove('hidden');
    } else {
      titleEl.textContent = formatTeacherDisplay(STATE.selection.classInfo);
      subtitleEl.textContent = formatGradeTitle(STATE.selection.grade);
      subtitleEl.classList.remove('hidden');
    }

    renderMonitorScreen();
  }
}

function renderStartScreen() {
  const container = document.getElementById('grade-panels-container');
  if (!container) return;
  container.innerHTML = '';

  // Group classes by grade across the 7 standard grade panels
  const gradeBuckets = {};
  CONFIG.GRADES_ORDER.forEach((g) => {
    gradeBuckets[g.toLowerCase()] = {
      label: g,
      classes: new Set()
    };
  });

  STATE.students.forEach((st) => {
    const rawGrade = String(st.grade || '').trim();
    if (!rawGrade) return;
    const key = rawGrade.toLowerCase();
    if (!gradeBuckets[key]) {
      gradeBuckets[key] = { label: rawGrade, classes: new Set() };
    }
    if (st.classInfo) {
      gradeBuckets[key].classes.add(st.classInfo);
    }
  });

  const orderedKeys = [
    ...CONFIG.GRADES_ORDER.map((g) => g.toLowerCase()),
    ...Object.keys(gradeBuckets).filter(
      (k) => !CONFIG.GRADES_ORDER.some((g) => g.toLowerCase() === k)
    )
  ];

  orderedKeys.forEach((gKey) => {
    const bucket = gradeBuckets[gKey];
    if (!bucket) return;

    const panel = document.createElement('section');
    panel.className = 'grade-panel';

    const header = document.createElement('div');
    header.className = 'grade-panel-header';

    const gradeTitle = document.createElement('h2');
    gradeTitle.textContent = formatGradeTitle(bucket.label);

    const allGradeBtn = document.createElement('button');
    allGradeBtn.type = 'button';
    allGradeBtn.className = 'btn-grade-all';
    allGradeBtn.textContent = 'All';
    allGradeBtn.title = `Monitor all ${formatGradeTitle(bucket.label)} students`;
    allGradeBtn.addEventListener('click', () => {
      unlockAudioContext();
      saveSelection({ type: 'grade', grade: bucket.label });
      STATE.knownQueueStudentIds = new Set(getFilteredQueueStudents().map((s) => s.rowIndex));
      renderView();
    });

    header.append(gradeTitle, allGradeBtn);
    panel.appendChild(header);

    const classList = document.createElement('div');
    classList.className = 'teacher-list';

    const sortedClasses = Array.from(bucket.classes).sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: 'base' })
    );

    if (sortedClasses.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-classes';
      empty.textContent = STATE.students.length === 0 ? 'Loading classes...' : 'No classes';
      classList.appendChild(empty);
    } else {
      sortedClasses.forEach((classInfo) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'teacher-btn';
        btn.textContent = formatTeacherDisplay(classInfo);
        btn.addEventListener('click', () => {
          unlockAudioContext();
          saveSelection({
            type: 'class',
            grade: bucket.label,
            classInfo: classInfo
          });
          STATE.knownQueueStudentIds = new Set(getFilteredQueueStudents().map((s) => s.rowIndex));
          renderView();
        });
        classList.appendChild(btn);
      });
    }

    panel.appendChild(classList);
    container.appendChild(panel);
  });
}

/* ==========================================================================
   CLASSROOM DISMISSAL MONITOR SCREEN (BUSES, VALET, PICKUP DOOR)
   ========================================================================== */
function matchesSelection(student) {
  if (!STATE.selection) return false;
  if (STATE.selection.type === 'grade') {
    return (
      String(student.grade || '').trim().toLowerCase() ===
      String(STATE.selection.grade || '').trim().toLowerCase()
    );
  }
  return (
    String(student.classInfo || '').trim().toLowerCase() ===
    String(STATE.selection.classInfo || '').trim().toLowerCase()
  );
}

function getFilteredQueueStudents() {
  return STATE.students.filter(
    (st) =>
      matchesSelection(st) &&
      (st.status === 'Needed at Valet' || st.status === 'Needed at Pick Up Door')
  );
}

function renderMonitorScreen() {
  renderBusesPanel();
  renderStudentQueues();
}

function renderBusesPanel() {
  const listEl = document.getElementById('buses-list');
  const countEl = document.getElementById('count-buses');
  if (!listEl || !countEl) return;

  countEl.textContent = STATE.activeBuses.length;
  listEl.innerHTML = '';

  if (STATE.activeBuses.length === 0) {
    listEl.innerHTML = '<div class="empty-panel">No buses called yet</div>';
    return;
  }

  // Check which bus numbers belong to students in this selected classroom/grade
  const classroomBusModes = new Set(
    STATE.students
      .filter((st) => matchesSelection(st) && st.mode)
      .map((st) => String(st.mode).trim().toLowerCase())
  );

  STATE.activeBuses.forEach((bus) => {
    const isLoading = bus.status === 'Loading Now';
    const busLower = bus.name.toLowerCase();
    const hasClassRiders = Array.from(classroomBusModes).some(
      (mode) => mode && (busLower === mode || busLower.startsWith(`${mode}-`) || busLower.startsWith(`${mode} `))
    );

    const card = document.createElement('div');
    card.className = [
      'bus-card',
      isLoading ? 'loading-now' : 'on-deck',
      hasClassRiders ? 'has-class-riders' : ''
    ]
      .filter(Boolean)
      .join(' ');

    const nameEl = document.createElement('div');
    nameEl.className = 'bus-card-name';
    nameEl.textContent = bus.name;

    const statusEl = document.createElement('div');
    statusEl.className = `bus-card-status ${isLoading ? 'status-loading' : 'status-deck'}`;
    statusEl.textContent = bus.status;

    card.append(nameEl, statusEl);
    listEl.appendChild(card);
  });
}

function renderStudentQueues() {
  const valetGrid = document.getElementById('valet-grid');
  const pickupGrid = document.getElementById('pickup-grid');
  const valetCountEl = document.getElementById('count-valet');
  const pickupCountEl = document.getElementById('count-pickup');
  if (!valetGrid || !pickupGrid) return;

  const matching = getFilteredQueueStudents();

  const valetStudents = matching
    .filter((st) => st.status === 'Needed at Valet')
    .sort(compareByOldestFirst);

  const pickupStudents = matching
    .filter((st) => st.status === 'Needed at Pick Up Door')
    .sort(compareByOldestFirst);

  valetCountEl.textContent = valetStudents.length;
  pickupCountEl.textContent = pickupStudents.length;

  renderQueueGrid(valetGrid, valetStudents, 'No students needed at Valet');
  renderQueueGrid(pickupGrid, pickupStudents, 'No students needed at Pick Up Door');
}

function renderQueueGrid(container, students, emptyMessage) {
  container.innerHTML = '';

  if (students.length === 0) {
    container.innerHTML = `<div class="empty-panel">${emptyMessage}</div>`;
    return;
  }

  const showGrade = STATE.selection && STATE.selection.type === 'grade';

  students.forEach((st) => {
    const tile = document.createElement('article');
    tile.className = 'student-tile';
    tile.dataset.rowIndex = st.rowIndex;

    const secs = getElapsedSeconds(st.time);
    const alertColor = computeEscalationColor(secs);
    tile.style.borderLeftColor = alertColor;

    // Top row: Student Name + Live Timer Pill
    const topRow = document.createElement('div');
    topRow.className = 'tile-top-row';

    const nameBlock = document.createElement('div');
    nameBlock.className = 'tile-name-block';

    const nameEl = document.createElement('div');
    nameEl.className = 'tile-student-name';
    nameEl.textContent = `${st.first} ${st.last}`;
    nameBlock.appendChild(nameEl);

    if (showGrade && st.classInfo) {
      const classSub = document.createElement('div');
      classSub.className = 'tile-class-sub';
      classSub.textContent = formatTeacherDisplay(st.classInfo);
      nameBlock.appendChild(classSub);
    }

    const timerBadge = document.createElement('span');
    timerBadge.className = 'tile-timer-badge';
    timerBadge.style.backgroundColor = alertColor;
    timerBadge.textContent = formatMMSS(secs);

    topRow.append(nameBlock, timerBadge);
    tile.appendChild(topRow);

    // Teacher Location / Status Quick-Action Buttons
    const actionsRow = document.createElement('div');
    actionsRow.className = 'tile-location-actions';

    const currentLoc = normalizeStudentLocation(st.location);

    CONFIG.LOCATION_OPTIONS.forEach((opt) => {
      const isSelected = currentLoc === opt;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `loc-chip ${isSelected ? 'active' : ''}`;
      btn.dataset.loc = opt;
      btn.textContent = opt;

      btn.addEventListener('click', () => {
        const nextLoc = isSelected ? '' : opt;
        st.location = nextLoc;
        renderStudentQueues();
        writeStudentLocation(st.rowIndex, nextLoc);
      });

      actionsRow.appendChild(btn);
    });

    tile.appendChild(actionsRow);
    container.appendChild(tile);
  });
}

function writeStudentLocation(rowIndex, locationValue) {
  if (!db || !rowIndex) return;
  db.ref(`students/r_${rowIndex}`)
    .update({ location: String(locationValue || '') })
    .catch((err) => {
      console.error('Failed to update student location:', err);
      showBanner('Connection hiccup updating student status — retrying...');
    });
}

/* ==========================================================================
   HELPERS & LIVE TIMERS
   ========================================================================== */
function tickLiveTimers() {
  if (!STATE.selection) return;

  document.querySelectorAll('.student-tile[data-row-index]').forEach((tile) => {
    const rowIdx = Number(tile.dataset.rowIndex);
    const st = STATE.students.find((s) => s.rowIndex === rowIdx);
    if (!st) return;

    const secs = getElapsedSeconds(st.time);
    const color = computeEscalationColor(secs);
    tile.style.borderLeftColor = color;

    const timerEl = tile.querySelector('.tile-timer-badge');
    if (timerEl) {
      timerEl.style.backgroundColor = color;
      timerEl.textContent = formatMMSS(secs);
    }
  });
}

function normalizeBusStatus(rawStatus) {
  const val = String(rawStatus || '').trim();
  if (!val) return 'On Deck';
  if (val.toLowerCase() === 'loading now') return 'Loading Now';
  if (val.toLowerCase() === 'on deck') return 'On Deck';
  return val;
}

function normalizeStudentLocation(rawLocation) {
  const val = String(rawLocation || '').trim().toLowerCase();
  if (val === 'on the way') return 'On the Way';
  if (val === 'bus') return 'Bus';
  if (val === 'aftercare') return 'Aftercare';
  if (val === 'absent') return 'Absent';
  if (val === 'safety patrol') return 'Safety Patrol';
  return '';
}

function decodeBusKey(key) {
  try {
    return decodeURIComponent(String(key || '').replace(/%2E/gi, '.'));
  } catch (e) {
    return String(key || '');
  }
}

function formatGradeTitle(grade) {
  const g = String(grade || '').trim();
  if (!g) return 'Classes';
  if (g.toLowerCase() === 'prek') return 'PreK';
  if (g.toLowerCase() === 'k') return 'Kindergarten';
  return `Grade ${g}`;
}

function formatTeacherDisplay(classInfo) {
  const parts = String(classInfo || '').split(' - ');
  return parts[0] ? parts[0].trim() : String(classInfo || '').trim();
}

function compareByOldestFirst(a, b) {
  const tA = getTimestampMs(a.time);
  const tB = getTimestampMs(b.time);
  if (tA !== tB) return tA - tB;
  return a.last.localeCompare(b.last, undefined, { sensitivity: 'base' });
}

function computeEscalationColor(elapsedSeconds) {
  const threshold = Math.max(1, STATE.alertThresholdSeconds);
  const t = Math.max(0, Math.min(1, elapsedSeconds / threshold));

  const stops = [
    { pos: 0.0, rgb: [22, 163, 74] },
    { pos: 0.4, rgb: [234, 179, 8] },
    { pos: 0.75, rgb: [249, 115, 22] },
    { pos: 1.0, rgb: [220, 38, 38] }
  ];

  for (let i = 0; i < stops.length - 1; i++) {
    const start = stops[i];
    const end = stops[i + 1];
    if (t >= start.pos && t <= end.pos) {
      const localT = (t - start.pos) / (end.pos - start.pos);
      const r = Math.round(start.rgb[0] + (end.rgb[0] - start.rgb[0]) * localT);
      const g = Math.round(start.rgb[1] + (end.rgb[1] - start.rgb[1]) * localT);
      const b = Math.round(start.rgb[2] + (end.rgb[2] - start.rgb[2]) * localT);
      return `rgb(${r}, ${g}, ${b})`;
    }
  }
  return 'rgb(220, 38, 38)';
}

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
  return isNaN(parsed) ? 0 : parsed;
}

function getElapsedSeconds(timeInput) {
  const parsed = getTimestampMs(timeInput);
  if (!parsed) return 0;

  const startDate = new Date(parsed);
  const year = startDate.getFullYear();
  const month = startDate.getMonth();
  const day = startDate.getDate();

  const twoPmMs = new Date(year, month, day, 14, 0, 0, 0).getTime();
  const scheduleStartMs = parsed < twoPmMs
    ? new Date(year, month, day, 12, 5, 0, 0).getTime()
    : new Date(year, month, day, 15, 5, 0, 0).getTime();

  const effectiveStartMs = Math.max(parsed, scheduleStartMs);
  return Math.max(0, Math.floor((Date.now() - effectiveStartMs) / 1000));
}

function formatMMSS(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

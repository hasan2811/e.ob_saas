/**
 * @NotOnlyCurrentDoc
 */
// ==========================================
// KONFIGURASI ID (Prioritas Runtime Config dari Pemanggil Library -> Properti Skrip -> Fallback)
// ==========================================
const _PROPS = PropertiesService.getScriptProperties();

let SPREADSHEET_ID = _PROPS.getProperty('SPREADSHEET_ID') || 'YOUR_PRIMARY_SPREADSHEET_ID';
// Opsional: isi dengan ID Spreadsheet Read-Replica (IMPORTRANGE) jika menggunakan node GAS Read-Only terpisah
let READ_REPLICA_SPREADSHEET_ID = _PROPS.getProperty('READ_REPLICA_SPREADSHEET_ID') || '';
let FOLDER_ID = _PROPS.getProperty('FOLDER_ID') || 'YOUR_DRIVE_FOLDER_ID';
let SCRIPT_NAME = _PROPS.getProperty('SCRIPT_NAME') || 'HSE Observations App';
// Nomor WhatsApp Support & Konsultasi (format internasional tanpa '+', mis. 6281366303014)
let SUPPORT_WHATSAPP_NUMBER = _PROPS.getProperty('SUPPORT_WHATSAPP_NUMBER') || '6281366303014';
// Konfigurasi Tanggal Mulai Project (Week 1 dimulai pada PROJECT_START_DATE, lalu bertambah tiap 7 hari)
// Kosongkan PROJECT_START_DATE = '' jika ingin memakai ISO Week kalender standar (1-52).
let PROJECT_START_DATE = _PROPS.getProperty('PROJECT_START_DATE') || '2026-05-04';

function applyRuntimeConfig_(runtimeConfig) {
  if (!runtimeConfig || typeof runtimeConfig !== 'object') return;
  if (runtimeConfig.spreadsheetId) SPREADSHEET_ID = String(runtimeConfig.spreadsheetId).trim();
  if (runtimeConfig.readReplicaSpreadsheetId !== undefined) {
    READ_REPLICA_SPREADSHEET_ID = String(runtimeConfig.readReplicaSpreadsheetId || '').trim();
  }
  if (runtimeConfig.folderId) FOLDER_ID = String(runtimeConfig.folderId).trim();
  if (runtimeConfig.scriptName) SCRIPT_NAME = String(runtimeConfig.scriptName).trim();
  if (runtimeConfig.supportWhatsapp) SUPPORT_WHATSAPP_NUMBER = String(runtimeConfig.supportWhatsapp).trim();
  if (runtimeConfig.projectStartDate !== undefined) {
    PROJECT_START_DATE = String(runtimeConfig.projectStartDate || '').trim();
  }
}

function getCachePrefix_() {
  return String(getReadSpreadsheetId() || SPREADSHEET_ID || 'default').slice(-16);
}

function computeProjectWeekServer(dateObj) {
  const validDate = (dateObj instanceof Date && !isNaN(dateObj.getTime())) ? dateObj : new Date();
  if (PROJECT_START_DATE) {
    const m = String(PROJECT_START_DATE).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) {
      const tz = Session.getScriptTimeZone();
      const localYmd = Utilities.formatDate(validDate, tz, "yyyy-MM-dd").split('-');
      const obsUtc = Date.UTC(Number(localYmd[0]), Number(localYmd[1]) - 1, Number(localYmd[2]));
      const startUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
      const diffDays = Math.floor((obsUtc - startUtc) / 86400000);
      return Math.max(1, Math.floor(diffDays / 7) + 1);
    }
  }
  return Number(Utilities.formatDate(validDate, Session.getScriptTimeZone(), "w"));
}
const FEED_CACHE_CHUNK_SIZE = 90000; // < 100 KB limit per CacheService key
const FEED_CACHE_TTL_SEC = 21600;    // 6 jam

function getReadSpreadsheetId() {
  return READ_REPLICA_SPREADSHEET_ID || SPREADSHEET_ID;
}

function getEffectiveFeedCacheTtl() {
  return READ_REPLICA_SPREADSHEET_ID ? 30 : FEED_CACHE_TTL_SEC;
}

function getFeedVersionInfo() {
  if (READ_REPLICA_SPREADSHEET_ID) {
    // Pada node Read-Replica, etag berotasi tiap 30 detik agar perubahan IMPORTRANGE cepat tersinkron
    const bucket = Math.floor(Date.now() / 30000);
    return { etag: 'rep_' + bucket, lastUpdated: bucket * 30000 };
  }
  const pfx = getCachePrefix_();
  // Hemat kuota PropertiesService (50.000/hari): cek CacheService terlebih dahulu
  const cache = CacheService.getScriptCache();
  try {
    const cachedVer = cache.get('FEED_VERSION_CACHE_' + pfx);
    if (cachedVer) return JSON.parse(cachedVer);
  } catch (e) {}

  const props = PropertiesService.getScriptProperties();
  const allProps = props.getProperties();
  let etag = allProps['FEED_VERSION_' + pfx] || '';
  let lastUpdated = Number(allProps['FEED_LAST_UPDATED_' + pfx] || '0');
  if (!etag) {
    lastUpdated = Date.now();
    etag = lastUpdated.toString(36) + '_init';
    props.setProperties({
      ['FEED_VERSION_' + pfx]: etag,
      ['FEED_LAST_UPDATED_' + pfx]: String(lastUpdated)
    });
  }
  const info = { etag: etag, lastUpdated: lastUpdated };
  try {
    cache.put('FEED_VERSION_CACHE_' + pfx, JSON.stringify(info), FEED_CACHE_TTL_SEC);
  } catch (e) {}
  return info;
}

function invalidateFeedCache() {
  const pfx = getCachePrefix_();
  const props = PropertiesService.getScriptProperties();
  const now = Date.now();
  const newEtag = now.toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  props.setProperties({
    ['FEED_VERSION_' + pfx]: newEtag,
    ['FEED_LAST_UPDATED_' + pfx]: String(now)
  });

  try {
    const cache = CacheService.getScriptCache();
    const metaRaw = cache.get('FEED_CACHE_META_' + pfx);
    const keysToRemove = ['FEED_CACHE_META_' + pfx, 'SETTINGS_CACHE_' + pfx, 'FEED_VERSION_CACHE_' + pfx];
    if (metaRaw) {
      const meta = JSON.parse(metaRaw);
      const count = Number(meta.count || 0);
      for (let i = 0; i < count; i++) {
        keysToRemove.push('FEED_CHUNK_' + pfx + '_' + i);
      }
    }
    cache.removeAll(keysToRemove);
    cache.put('FEED_VERSION_CACHE_' + pfx, JSON.stringify({ etag: newEtag, lastUpdated: now }), FEED_CACHE_TTL_SEC);
  } catch (e) {
    console.warn("Cache invalidation warning:", e);
  }
  return { etag: newEtag, lastUpdated: now };
}

// ==========================================
// ROUTING GET & POST
// ==========================================
function doGet(e, runtimeConfig) {
  try {
    applyRuntimeConfig_(runtimeConfig);
    const params = (e && e.parameter) ? e.parameter : {};
    const action = params.action ? String(params.action).trim() : '';
    if (action === 'getFeed') {
      return getFeedData(params);
    }
    if (action === 'getDetail') {
      return getObservationDetail(params.id);
    }
    if (action === 'getSettings') {
      return createJsonResponse({ status: "Success", settings: getMasterSettings() });
    }

    try {
      let html = HtmlService.createHtmlOutputFromFile('index')
        .setTitle(SCRIPT_NAME)
        .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1.0, user-scalable=no');
      return html;
    } catch (htmlErr) {
      return createJsonResponse({
        status: "Success",
        service: SCRIPT_NAME,
        message: "API endpoint is active. Use ?action=getFeed or ?action=getSettings."
      });
    }
  } catch (err) {
    console.error("doGet Error:", err);
    return createJsonResponse({ status: "Error", message: err.toString() });
  }
}

function doPost(e, runtimeConfig) {
  const lock = LockService.getScriptLock();
  try {
    applyRuntimeConfig_(runtimeConfig);
    if (!e || !e.postData || !e.postData.contents) {
      return createJsonResponse({ status: "Error", message: "No post data received" });
    }

    const request = JSON.parse(e.postData.contents);

    // Login tidak perlu menahan ScriptLock agar tidak antre di belakang upload foto
    if (request.action === 'login') {
      return createJsonResponse(handleLogin(request.code, request.deviceId));
    }

    // Upload foto ke Google Drive DI LUAR LockService agar lock hanya ditahan < 500ms
    const reqData = request.data || {};
    if (request.action === 'newReport' && reqData.image && String(reqData.image).length > 20) {
      const dateObj = reqData.date ? new Date(reqData.date) : new Date();
      const validDate = isNaN(dateObj.getTime()) ? new Date() : dateObj;
      const dateString = Utilities.formatDate(validDate, Session.getScriptTimeZone(), "yyyyMMdd");
      const preObsId = `OBS_${dateString}_${generateRandomString(6)}`;
      const preUrl = processAndSaveImage(reqData.image, reqData.mimeType || "image/jpeg", preObsId);
      if (String(preUrl).indexOf("ERROR:") === 0) {
        return createJsonResponse({ status: "Error", message: "Failed to save photo to Google Drive. Check Drive quota/permissions." });
      }
      reqData._preObsId = preObsId;
      reqData._preImageUrl = preUrl;
    } else if (request.action === 'updateReport' && reqData.closeImage && String(reqData.closeImage).length > 20) {
      const dateString = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyyMMdd");
      const preCloseUrl = processAndSaveImage(reqData.closeImage, reqData.mimeType || "image/jpeg", `ACTION_${dateString}_${generateRandomString(6)}`);
      if (String(preCloseUrl).indexOf("ERROR:") === 0) {
        return createJsonResponse({ status: "Error", message: "Failed to upload action photo to Google Drive." });
      }
      reqData._preCloseImageUrl = preCloseUrl;
    } else if (request.action === 'editReport' && reqData.image && String(reqData.image).length > 20) {
      const targetId = String(reqData.observationId || 'EDIT').trim();
      const preEditUrl = processAndSaveImage(reqData.image, reqData.mimeType || "image/jpeg", `${targetId}_EDIT_${generateRandomString(4)}`);
      if (String(preEditUrl).indexOf("ERROR:") === 0) {
        return createJsonResponse({ status: "Error", message: "Failed to upload edited photo to Google Drive." });
      }
      reqData._preImageUrl = preEditUrl;
    }

    lock.waitLock(25000);

    if (request.action === 'newReport') {
      const res = processSubmission(reqData);
      SpreadsheetApp.flush();
      if (res && res.status === 'Success') invalidateFeedCache();
      return createJsonResponse(res);
    } else if (request.action === 'editReport') {
      const res = editObservationRecord(reqData);
      SpreadsheetApp.flush();
      if (res && res.status === 'Success') invalidateFeedCache();
      return createJsonResponse(res);
    } else if (request.action === 'sendReminder') {
      const res = logReminderAction(reqData);
      SpreadsheetApp.flush();
      if (res && res.status === 'Success') invalidateFeedCache();
      return createJsonResponse(res);
    } else if (request.action === 'deleteReport') {
      const res = deleteObservationRecord(reqData);
      SpreadsheetApp.flush();
      if (res && res.status === 'Success') invalidateFeedCache();
      return createJsonResponse(res);
    } else if (request.action === 'updateReport') {
      const res = updateObservation(reqData);
      SpreadsheetApp.flush();
      if (res && res.status === 'Success') invalidateFeedCache();
      return createJsonResponse(res);
    }

    return createJsonResponse({ status: "Error", message: "Invalid action: " + String(request.action || '') });
  } catch (error) {
    console.error("doPost Error:", error);
    return createJsonResponse({ status: "Error", message: "Server error: " + error.toString() });
  } finally {
    try {
      if (lock.hasLock()) {
        lock.releaseLock();
      }
    } catch (unlockErr) { }
  }
}

function createJsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

function extractCleanNameServer(rawStr) {
  if (!rawStr) return '';
  return String(rawStr).split(' (')[0].split(' - ')[0].trim().toLowerCase();
}

function isSamePersonServer(nameA, nameB) {
  const cleanA = extractCleanNameServer(nameA);
  const cleanB = extractCleanNameServer(nameB);
  if (!cleanA || !cleanB) return false;
  return cleanA === cleanB;
}

function sanitizeSheetText(val) {
  if (val === null || val === undefined) return "";
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (/^[=+\-@]/.test(trimmed)) {
    return "'" + trimmed;
  }
  return trimmed;
}

// ==========================================
// 1. FUNGSI LOGIN / OTENTIKASI & BRUTE-FORCE SHIELD
// ==========================================
function formatLockoutDurationServer(ms) {
  if (ms <= 0) return "0 detik";
  const totalSec = Math.ceil(ms / 1000);
  const years = Math.floor(totalSec / (365 * 86400));
  if (years >= 1) {
    const remDays = Math.floor((totalSec % (365 * 86400)) / 86400);
    return remDays > 0 ? `${years} Tahun ${remDays} Hari` : `${years} Tahun`;
  }
  const days = Math.floor(totalSec / 86400);
  if (days >= 1) {
    const remHours = Math.floor((totalSec % 86400) / 3600);
    return remHours > 0 ? `${days} Hari ${remHours} Jam` : `${days} Hari`;
  }
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours >= 1) return `${hours} Jam ${mins} Menit`;
  if (mins >= 1) return `${mins} Menit ${secs} Detik`;
  return `${secs} Detik`;
}

function handleLogin(accessCode, deviceId) {
  const props = PropertiesService.getScriptProperties();
  const safeDeviceId = String(deviceId || 'UNKNOWN_DEVICE').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'UNKNOWN_DEVICE';
  const propKey = 'LOGIN_GUARD_' + getCachePrefix_() + '_' + safeDeviceId;
  const now = Date.now();

  let guardState = { fails: 0, lockUntil: 0 };
  try {
    const rawGuard = props.getProperty(propKey);
    if (rawGuard) {
      guardState = JSON.parse(rawGuard);
    }
  } catch (e) {
    guardState = { fails: 0, lockUntil: 0 };
  }

  if (guardState.lockUntil && now < guardState.lockUntil) {
    const remainingMs = guardState.lockUntil - now;
    const readableTime = formatLockoutDurationServer(remainingMs);
    return {
      status: "Locked",
      message: `Akses diblokir sementara karena terlalu banyak percobaan gagal. Coba lagi dalam ${readableTime}.`,
      lockUntil: guardState.lockUntil,
      fails: guardState.fails
    };
  }

  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sheet = ss.getSheetByName('user');

  if (!sheet) {
    sheet = ss.insertSheet('user');
    sheet.getRange(1, 1, 1, 4).setValues([['Access_Code', 'Name', 'Jabatan', 'Company']]).setFontWeight('bold');
    sheet.appendRow(['12345', 'Demo User', 'HSE Inspector', 'PT. Demo Contractor']);
  }

  const data = sheet.getDataRange().getValues();
  let matchedUser = null;
  const allUsers = [];

  for (let i = 1; i < data.length; i++) {
    const code = String(data[i][0] || '').trim();
    const uName = String(data[i][1] || '').trim();
    const uJabatan = String(data[i][2] || '').trim();
    const uCompany = String(data[i][3] || '').trim();

    if (uName) {
      allUsers.push({ name: uName, jabatan: uJabatan, company: uCompany });
    }

    if (!matchedUser && accessCode && code === String(accessCode).trim()) {
      matchedUser = { name: uName, jabatan: uJabatan, company: uCompany };
    }
  }

  if (matchedUser) {
    if (guardState.fails > 0 || guardState.lockUntil > 0) {
      props.deleteProperty(propKey);
    }
    return { status: "Success", user: matchedUser, userList: allUsers, settings: getMasterSettings() };
  } else {
    guardState.fails = (Number(guardState.fails) || 0) + 1;
    let lockDurationMs = 0;

    if (guardState.fails === 3) {
      lockDurationMs = 1 * 60 * 60 * 1000;
    } else if (guardState.fails === 4) {
      lockDurationMs = 10 * 24 * 60 * 60 * 1000;
    } else if (guardState.fails >= 5) {
      lockDurationMs = 10 * 365 * 24 * 60 * 60 * 1000;
    }

    if (lockDurationMs > 0) {
      guardState.lockUntil = now + lockDurationMs;
      props.setProperty(propKey, JSON.stringify(guardState));
      const readableTime = formatLockoutDurationServer(lockDurationMs);
      return {
        status: "Locked",
        message: `Percobaan gagal ke-${guardState.fails}! Perangkat diblokir selama ${readableTime}.`,
        lockUntil: guardState.lockUntil,
        fails: guardState.fails
      };
    } else {
      props.setProperty(propKey, JSON.stringify(guardState));
      const sisaPercobaan = 3 - guardState.fails;
      return {
        status: "Error",
        message: `Kode Akses salah! Sisa ${sisaPercobaan} percobaan sebelum akun diblokir 1 jam.`,
        fails: guardState.fails,
        lockUntil: 0
      };
    }
  }
}

// ==========================================
// 1B. FUNGSI PENGATURAN DROPDOWN DINAMIS (MASTER_SETTINGS)
// ==========================================
function getMasterSettings(targetSpreadsheetId) {
  const ssId = targetSpreadsheetId || getReadSpreadsheetId();
  const isCustomTarget = Boolean(targetSpreadsheetId && targetSpreadsheetId !== getReadSpreadsheetId());
  const cacheKey = 'SETTINGS_CACHE_' + getCachePrefix_();
  const cache = CacheService.getScriptCache();
  if (!isCustomTarget) {
    try {
      const cachedRaw = cache.get(cacheKey);
      if (cachedRaw) return JSON.parse(cachedRaw);
    } catch (e) { }
  }

  const ss = SpreadsheetApp.openById(ssId);
  let sheet = ss.getSheetByName('Master_Settings');

  const defaultSettings = {
    contractors: ['CSA-Subcont name#01', 'CSA-Subcont name#02', 'MEP-Subcont name#01', 'Indopora'],
    locations: ['Area Gate Utama', 'Gedung A - Lantai 1', 'Workshop MEP', 'Area Piling / Excavation', 'Site Office'],
    findingTypes: ['Unsafe Actions', 'Unsafe Conditions', 'Positive Observations'],
    hazardTypes: [
      'Confined Space', 'Electrical', 'Energy Isolation', 'Environmental handling',
      'Ground Disturbance', 'Hand or Power Tools', 'Hazardous Material / Waste',
      'Hot Work', 'Housekeeping', 'Lifting Operation', 'Material Handling',
      'Mobile Equipment', 'PPE', 'Slip, Trip, and Fall', 'Traffic Management',
      'WAH-Scaffolding/Temporary Work', 'Working at Height', 'Others'
    ],
    severities: ['Minor', 'Major', 'Serious', 'Positive Observation'],
    supportWhatsapp: SUPPORT_WHATSAPP_NUMBER,
    projectStartDate: PROJECT_START_DATE
  };

  if (!sheet) {
    sheet = ss.insertSheet('Master_Settings');
    const headers = ['Contractor', 'Location', 'Type_of_Finding', 'Type_of_Hazard', 'Severity'];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);

    const maxLen = Math.max(
      defaultSettings.contractors.length,
      defaultSettings.locations.length,
      defaultSettings.findingTypes.length,
      defaultSettings.hazardTypes.length,
      defaultSettings.severities.length
    );
    const rows = [];
    for (let i = 0; i < maxLen; i++) {
      rows.push([
        defaultSettings.contractors[i] || '',
        defaultSettings.locations[i] || '',
        defaultSettings.findingTypes[i] || '',
        defaultSettings.hazardTypes[i] || '',
        defaultSettings.severities[i] || ''
      ]);
    }
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
    return defaultSettings;
  }

  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return defaultSettings;

  const headers = data[0].map(h => String(h).trim().toLowerCase());
  const idxContractor = headers.indexOf('contractor');
  const idxLocation = headers.indexOf('location');
  const idxFinding = headers.indexOf('type_of_finding');
  const idxHazard = headers.indexOf('type_of_hazard');
  const idxSeverity = headers.indexOf('severity');

  const res = { contractors: [], locations: [], findingTypes: [], hazardTypes: [], severities: [] };
  for (let i = 1; i < data.length; i++) {
    if (idxContractor > -1 && data[i][idxContractor]) res.contractors.push(String(data[i][idxContractor]).trim());
    if (idxLocation > -1 && data[i][idxLocation]) res.locations.push(String(data[i][idxLocation]).trim());
    if (idxFinding > -1 && data[i][idxFinding]) res.findingTypes.push(String(data[i][idxFinding]).trim());
    if (idxHazard > -1 && data[i][idxHazard]) res.hazardTypes.push(String(data[i][idxHazard]).trim());
    if (idxSeverity > -1 && data[i][idxSeverity]) res.severities.push(String(data[i][idxSeverity]).trim());
  }

  const resultSettings = {
    contractors: res.contractors.length > 0 ? res.contractors : defaultSettings.contractors,
    locations: res.locations.length > 0 ? res.locations : defaultSettings.locations,
    findingTypes: res.findingTypes.length > 0 ? res.findingTypes : defaultSettings.findingTypes,
    hazardTypes: res.hazardTypes.length > 0 ? res.hazardTypes : defaultSettings.hazardTypes,
    severities: res.severities.length > 0 ? res.severities : defaultSettings.severities,
    supportWhatsapp: SUPPORT_WHATSAPP_NUMBER,
    projectStartDate: PROJECT_START_DATE
  };
  if (!isCustomTarget) {
    try {
      cache.put(cacheKey, JSON.stringify(resultSettings), 600);
    } catch (e) { }
  }
  return resultSettings;
}

// ==========================================
// 2. FUNGSI BUAT LAPORAN BARU (DYNAMIC COLUMNS)
// ==========================================
function processSubmission(data) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sheet = ss.getSheetByName('Data_Observations');

  const defaultHeaders = [
    'Timestamp',
    'Observation_ID',
    'Date',
    'Week',
    'Location',
    'General_Contractor',
    'Type_of_Finding',
    'Type_of_Hazard',
    'Finding_Description',
    'Photo_of_Finding_URL',
    'Finding_Severity',
    'Corrective_Action',
    'Due_Date',
    'Status',
    'Close_Out_Evidence_URL',
    'Reported_By',
    'Assigned_To',
    'Rating'
  ];

  if (!sheet) {
    sheet = ss.insertSheet('Data_Observations');
    sheet.getRange(1, 1, 1, defaultHeaders.length).setValues([defaultHeaders]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }

  let headerRow = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0];
  const missingHeaders = defaultHeaders.filter(colName => headerRow.indexOf(colName) === -1);
  if (missingHeaders.length > 0) {
    const startCol = sheet.getLastColumn() + 1;
    sheet.getRange(1, startCol, 1, missingHeaders.length).setValues([missingHeaders]).setFontWeight('bold');
    headerRow = headerRow.concat(missingHeaders);
  }
  const colMap = {};
  headerRow.forEach((name, idx) => {
    colMap[String(name).trim()] = idx;
  });

  const dateObj = data.date ? new Date(data.date) : new Date();
  const validDate = isNaN(dateObj.getTime()) ? new Date() : dateObj;
  const dateString = Utilities.formatDate(validDate, Session.getScriptTimeZone(), "yyyyMMdd");
  const isoWeek = computeProjectWeekServer(validDate);
  const randomStr = generateRandomString(6);
  const obsId = data._preObsId || `OBS_${dateString}_${randomStr}`;

  let imageUrl = data._preImageUrl || "";
  if (!imageUrl) {
    if (data.image && String(data.image).length > 20) {
      imageUrl = processAndSaveImage(data.image, data.mimeType || "image/jpeg", obsId);
      if (String(imageUrl).indexOf("ERROR:") === 0) {
        return { status: "Error", message: "Failed to save photo to Google Drive. Check Drive quota/permissions." };
      }
    } else {
      return { status: "Error", message: "Evidence photo is required." };
    }
  }

  const reporterIdentity = `${data.reporterName || 'Unknown'} (${data.reporterJabatan || 'Staff'} - ${data.reporterCompany || 'Contractor'})`;
  const isPositiveClosed = String(data.findingType || '').trim().toLowerCase().indexOf('positive') > -1;
  const initialStatus = isPositiveClosed ? 'Closed' : 'Open';

  const rowData = new Array(headerRow.length).fill("");

  function setVal(colName, val) {
    if (colMap[colName] !== undefined) {
      rowData[colMap[colName]] = val !== undefined ? val : "";
    }
  }

  setVal('Timestamp', new Date());
  setVal('Observation_ID', obsId);
  setVal('Date', data.date || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm"));
  setVal('Week', isoWeek);
  setVal('Location', sanitizeSheetText(data.location || "SITE AREA"));
  setVal('General_Contractor', sanitizeSheetText(data.contractor || ""));
  setVal('Type_of_Finding', sanitizeSheetText(data.findingType || ""));
  setVal('Type_of_Hazard', sanitizeSheetText(data.hazardType || ""));
  setVal('Finding_Description', sanitizeSheetText(data.description || ""));
  setVal('Photo_of_Finding_URL', imageUrl);
  setVal('Finding_Severity', sanitizeSheetText(data.severity || "Minor"));
  setVal('Corrective_Action', sanitizeSheetText(data.correctiveAction || ""));
  setVal('Due_Date', data.dueDate || "");
  setVal('Status', initialStatus);
  setVal('Close_Out_Evidence_URL', isPositiveClosed ? imageUrl : "");
  setVal('Reported_By', sanitizeSheetText(reporterIdentity));
  setVal('Assigned_To', sanitizeSheetText(data.assignedTo || ""));
  setVal('Rating', isPositiveClosed ? 5 : "");

  sheet.appendRow(rowData);
  return {
    status: "Success",
    observationId: obsId,
    imageUrl: imageUrl,
    autoStatus: initialStatus,
    week: isoWeek
  };
}

// ==========================================
// 3. FUNGSI FOLLOW-UP (TAKE ACTION, REOPEN & CONFIRM + RATING)
// ==========================================
function updateObservation(data) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = ss.getSheetByName('Data_Observations');
  if (!sheet) return { status: "Error", message: "Sheet Data_Observations not found" };

  let lastCol = sheet.getLastColumn();
  let headerRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  if (headerRow.indexOf('Rating') === -1) {
    sheet.getRange(1, lastCol + 1).setValue('Rating').setFontWeight('bold');
  }

  const allData = sheet.getDataRange().getValues();
  if (allData.length <= 1) return { status: "Error", message: "No data available" };

  const headers = allData[0];
  const colMap = {};
  headers.forEach((name, idx) => {
    colMap[String(name).trim()] = idx + 1;
  });

  const obsIdCol = colMap['Observation_ID'];
  const statusCol = colMap['Status'];
  const actionCol = colMap['Corrective_Action'];
  const evidenceCol = colMap['Close_Out_Evidence_URL'];
  const assignedCol = colMap['Assigned_To'];
  const reporterCol = colMap['Reported_By'];
  const ratingCol = colMap['Rating'];

  if (!obsIdCol || !statusCol || !actionCol) {
    return { status: "Error", message: "Missing required header columns" };
  }

  const targetId = String(data.observationId || '').trim();
  const actionBy = String(data.actionBy || "User").trim();

  for (let i = 1; i < allData.length; i++) {
    if (String(allData[i][obsIdCol - 1]).trim() === targetId) {
      const rowNum = i + 1;
      const rawCurrentStatus = String(allData[i][statusCol - 1] || 'Open').trim().toLowerCase();
      const currentStatus = (rawCurrentStatus.indexOf('pending') > -1 || rawCurrentStatus.indexOf('progress') > -1) ? 'in_progress' : (rawCurrentStatus.indexOf('close') > -1 ? 'closed' : 'open');
      const requestedStatus = String(data.newStatus || 'In Progress').trim();
      const reqLower = requestedStatus.toLowerCase();

      const rowAssignee = assignedCol ? String(allData[i][assignedCol - 1] || '') : '';
      const rowReporter = reporterCol ? String(allData[i][reporterCol - 1] || '') : '';

      if (currentStatus === 'closed') {
        return { status: "Error", message: "Observation is already Closed and locked." };
      }

      const isReqInProgress = (reqLower === 'in progress' || reqLower === 'pending');
      if (!isReqInProgress && reqLower !== 'closed' && reqLower !== 'open') {
        return { status: "Error", message: "Invalid target status: " + requestedStatus };
      }

      if (isReqInProgress) {
        if (currentStatus !== 'open') {
          return { status: "Error", message: "Take Action is only allowed when status is Open." };
        }
        if (rowAssignee && !isSamePersonServer(rowAssignee, actionBy)) {
          return { status: "Error", message: "Unauthorized: Only Assigned Person can Take Action." };
        }
        if (!data.closeImage || String(data.closeImage).length <= 20) {
          return { status: "Error", message: "Close-out evidence photo is required to Take Action." };
        }
      } else if (reqLower === 'closed' || reqLower === 'open') {
        if (currentStatus !== 'in_progress') {
          return { status: "Error", message: "Only In Progress observations can be Confirmed or Reopened." };
        }
        if (rowReporter && !isSamePersonServer(rowReporter, actionBy)) {
          return { status: "Error", message: "Unauthorized: Only the original Observer can verify, rate, or reopen." };
        }
      }

      const rowValues = allData[i].slice();
      let uploadedEvidenceUrl = data._preCloseImageUrl || "";
      if (!uploadedEvidenceUrl && data.closeImage && String(data.closeImage).length > 20 && evidenceCol) {
        const dateString = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyyMMdd");
        const randomStr = generateRandomString(6);
        uploadedEvidenceUrl = processAndSaveImage(data.closeImage, data.mimeType || "image/jpeg", `ACTION_${dateString}_${randomStr}`);
        if (String(uploadedEvidenceUrl).indexOf("ERROR:") === 0) {
          return { status: "Error", message: "Failed to upload action photo to Google Drive." };
        }
      }
      if (uploadedEvidenceUrl && evidenceCol) {
        rowValues[evidenceCol - 1] = uploadedEvidenceUrl;
      } else if (reqLower === 'open' && evidenceCol) {
        rowValues[evidenceCol - 1] = "";
      }

      const canonicalStatus = isReqInProgress ? 'In Progress' : (reqLower === 'closed' ? 'Closed' : 'Open');
      rowValues[statusCol - 1] = canonicalStatus;

      let savedRating = "";
      if (reqLower === 'closed' && data.rating && ratingCol) {
        savedRating = Math.min(5, Math.max(1, Number(data.rating) || 5));
        rowValues[ratingCol - 1] = savedRating;
      } else if (reqLower === 'open' && ratingCol) {
        rowValues[ratingCol - 1] = "";
      }

      const currentAction = String(allData[i][actionCol - 1] || "").trim();
      const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd MMM yyyy, hh:mm a");
      const actionNote = String(data.actionNote || "No remarks provided").trim();
      const updatedActionText = `${currentAction}\n\n[UPDATE ${today} by ${actionBy}]: ${actionNote}`.trim();
      rowValues[actionCol - 1] = sanitizeSheetText(updatedActionText);

      sheet.getRange(rowNum, 1, 1, headers.length).setValues([rowValues]);

      return {
        status: "Success",
        message: "Observation Updated Successfully!",
        updatedAction: updatedActionText,
        closeImageUrl: uploadedEvidenceUrl,
        newStatus: canonicalStatus,
        rating: savedRating
      };
    }
  }

  return { status: "Error", message: "Observation ID not found" };
}

// ==========================================
// 4. FUNGSI PENDUKUNG (IMAGE & FEED)
// ==========================================
function processAndSaveImage(base64Data, mimeType, fileNamePrefix) {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const folder = DriveApp.getFolderById(FOLDER_ID);
      const strippedPrefix = String(base64Data).replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
      const cleanBase64 = strippedPrefix.replace(/\s/g, '');
      const decodedFile = Utilities.base64Decode(cleanBase64);
      const blob = Utilities.newBlob(decodedFile, mimeType || "image/jpeg", `${fileNamePrefix}.jpg`);
      const file = folder.createFile(blob);

      try {
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      } catch (shareError) {
        Logger.log("Sharing error (ignored): " + shareError);
      }

      return `https://drive.google.com/thumbnail?id=${file.getId()}&sz=w1000`;
    } catch (e) {
      const msg = String(e || '');
      if (attempt < maxAttempts - 1 && msg.indexOf('short time') > -1) {
        Utilities.sleep(1000 * Math.pow(2, attempt));
        continue;
      }
      console.error("processAndSaveImage Error:", e);
      return "ERROR: " + e.toString();
    }
  }
}

function loadAllFeedRowsCached(forceRefresh) {
  const versionInfo = getFeedVersionInfo();
  const pfx = getCachePrefix_();
  const metaKey = 'FEED_CACHE_META_' + pfx;
  const chunkPrefix = 'FEED_CHUNK_' + pfx + '_';
  const cache = CacheService.getScriptCache();

  if (!forceRefresh) {
    try {
      const metaRaw = cache.get(metaKey);
      if (metaRaw) {
        const meta = JSON.parse(metaRaw);
        if (meta && meta.etag === versionInfo.etag && meta.count > 0) {
          const keys = [];
          for (let i = 0; i < meta.count; i++) keys.push(chunkPrefix + i);
          const chunkMap = cache.getAll(keys);
          let combined = '';
          let complete = true;
          for (let i = 0; i < meta.count; i++) {
            const part = chunkMap[chunkPrefix + i];
            if (part === undefined || part === null) {
              complete = false;
              break;
            }
            combined += part;
          }
          if (complete && combined) {
            return { rows: JSON.parse(combined), versionInfo: versionInfo, fromCache: true };
          }
        }
      }
    } catch (cacheErr) {
      console.warn("Cache read fallback to Sheet:", cacheErr);
    }
  }

  const ss = SpreadsheetApp.openById(getReadSpreadsheetId());
  const sheet = ss.getSheetByName('Data_Observations');
  if (!sheet) return { rows: [], versionInfo: versionInfo, fromCache: false };

  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return { rows: [], versionInfo: versionInfo, fromCache: false };

  const headers = data[0].map(h => String(h).trim());
  const rows = data.slice(1);

  const jsonArray = [];
  // Baca dari bawah ke atas (data terbaru di urutan teratas)
  for (let r = rows.length - 1; r >= 0; r--) {
    const row = rows[r];
    let obj = {};
    headers.forEach((header, index) => {
      if (!header) return;
      let val = row[index];
      if (val instanceof Date) {
        val = Utilities.formatDate(val, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss");
      }
      obj[header] = val !== undefined && val !== null ? val : "";
    });
    if (obj.Observation_ID) {
      jsonArray.push(obj);
    }
  }

  try {
    const serialized = JSON.stringify(jsonArray);
    const totalChunks = Math.ceil(serialized.length / FEED_CACHE_CHUNK_SIZE) || 1;
    const toStore = {};
    for (let i = 0; i < totalChunks; i++) {
      toStore[chunkPrefix + i] = serialized.slice(i * FEED_CACHE_CHUNK_SIZE, (i + 1) * FEED_CACHE_CHUNK_SIZE);
    }
    toStore[metaKey] = JSON.stringify({ etag: versionInfo.etag, count: totalChunks });
    cache.putAll(toStore, getEffectiveFeedCacheTtl());
  } catch (writeCacheErr) {
    console.warn("Cache write skipped:", writeCacheErr);
  }

  return { rows: jsonArray, versionInfo: versionInfo, fromCache: false };
}

function projectSummaryItem(item) {
  const rawAction = String(item.Corrective_Action || '');
  let summaryAction = rawAction;
  if (rawAction.length > 350) {
    const parts = rawAction.split(/\r?\n\r?\n(?=\[UPDATE )/);
    summaryAction = parts.length > 1
      ? parts[0].slice(0, 120) + '\n\n' + parts[parts.length - 1].slice(0, 220)
      : rawAction.slice(0, 350);
  }
  return {
    Observation_ID: item.Observation_ID,
    Date: item.Date || '',
    Week: item.Week || '',
    Location: item.Location || '',
    General_Contractor: item.General_Contractor || '',
    Type_of_Finding: item.Type_of_Finding || '',
    Type_of_Hazard: item.Type_of_Hazard || '',
    Finding_Description: String(item.Finding_Description || '').slice(0, 220),
    Photo_of_Finding_URL: item.Photo_of_Finding_URL || '',
    Finding_Severity: item.Finding_Severity || '',
    Corrective_Action: summaryAction,
    Due_Date: item.Due_Date || '',
    Status: item.Status || 'Open',
    Close_Out_Evidence_URL: item.Close_Out_Evidence_URL || '',
    Reported_By: item.Reported_By || '',
    Assigned_To: item.Assigned_To || '',
    Rating: item.Rating || '',
    _projected: true
  };
}

function getObservationDetail(obsId) {
  const targetId = String(obsId || '').trim();
  if (!targetId) {
    return createJsonResponse({ status: "Error", message: "Observation ID required" });
  }
  const { rows, versionInfo } = loadAllFeedRowsCached(false);
  const found = rows.find(r => String(r.Observation_ID) === targetId);
  if (!found) {
    return createJsonResponse({ status: "Error", message: "Observation not found" });
  }
  return createJsonResponse({
    status: "Success",
    etag: versionInfo.etag,
    lastUpdated: versionInfo.lastUpdated,
    item: found
  });
}

function getFeedData(params) {
  params = params || {};
  const versionInfo = getFeedVersionInfo();
  const clientEtag = params.etag ? String(params.etag).trim() : '';
  const clientSince = params.since ? Number(params.since) : 0;
  const cursor = params.cursor ? String(params.cursor).trim() : '';
  const limit = params.limit ? Math.min(Math.max(parseInt(params.limit, 10) || 25, 1), 500) : 0;
  const fieldsMode = params.fields ? String(params.fields).trim().toLowerCase() : 'full';
  const forceRefresh = params.force === '1' || params.force === 'true';

  // Delta Sync short-circuit: tanpa membaca Spreadsheet sama sekali
  if (!cursor && !forceRefresh) {
    if (clientEtag && clientEtag === versionInfo.etag) {
      return createJsonResponse({
        status: "not_modified",
        etag: versionInfo.etag,
        lastUpdated: versionInfo.lastUpdated
      });
    }
    if (clientSince > 0 && versionInfo.lastUpdated > 0 && clientSince >= versionInfo.lastUpdated) {
      return createJsonResponse({
        status: "not_modified",
        etag: versionInfo.etag,
        lastUpdated: versionInfo.lastUpdated
      });
    }
  }

  const { rows, fromCache } = loadAllFeedRowsCached(forceRefresh);

  let startIdx = 0;
  if (cursor) {
    const foundIdx = rows.findIndex(r => String(r.Observation_ID) === cursor);
    if (foundIdx > -1) {
      startIdx = foundIdx + 1;
    }
  }

  const sliced = limit > 0 ? rows.slice(startIdx, startIdx + limit) : rows.slice(startIdx);
  const hasMore = limit > 0 ? (startIdx + limit < rows.length) : false;
  const nextCursor = (hasMore && sliced.length > 0) ? String(sliced[sliced.length - 1].Observation_ID) : '';

  const outputItems = fieldsMode === 'summary' ? sliced.map(projectSummaryItem) : sliced;

  return createJsonResponse({
    status: "Success",
    etag: versionInfo.etag,
    lastUpdated: versionInfo.lastUpdated,
    fromCache: fromCache,
    total: rows.length,
    next_cursor: nextCursor,
    has_more: hasMore,
    items: outputItems
  });
}

// ==========================================
// 5. FUNGSI TAMBAHAN: EDIT, REMINDER & DELETE
// ==========================================
function editObservationRecord(data) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = ss.getSheetByName('Data_Observations');
  if (!sheet) return { status: "Error", message: "Sheet not found" };

  let lastCol = sheet.getLastColumn();
  let headerRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  if (headerRow.indexOf('Location') === -1) {
    sheet.getRange(1, lastCol + 1).setValue('Location').setFontWeight('bold');
  }

  const allData = sheet.getDataRange().getValues();
  const headers = allData[0];
  const colMap = {};
  headers.forEach((name, idx) => { colMap[String(name).trim()] = idx + 1; });

  const obsIdCol = colMap['Observation_ID'];
  const reporterCol = colMap['Reported_By'];
  const statusCol = colMap['Status'];
  const targetId = String(data.observationId || '').trim();
  const editedBy = String(data.editedBy || 'User').trim();

  for (let i = 1; i < allData.length; i++) {
    if (String(allData[i][obsIdCol - 1]).trim() === targetId) {
      const rowNum = i + 1;
      const rowReporter = reporterCol ? String(allData[i][reporterCol - 1] || '') : '';
      const rowStatus = statusCol ? String(allData[i][statusCol - 1] || '').trim().toLowerCase() : '';

      if (rowStatus.indexOf('close') > -1) {
        return { status: "Error", message: "Closed observations cannot be edited." };
      }
      if (rowReporter && !isSamePersonServer(rowReporter, editedBy)) {
        return { status: "Error", message: "Unauthorized: Only the original Observer can edit this observation." };
      }

      const dateObj = data.date ? new Date(data.date) : new Date();
      const validDate = isNaN(dateObj.getTime()) ? new Date() : dateObj;
      const computedWeek = computeProjectWeekServer(validDate);

      const rowValues = allData[i].slice();
      function setRowVal(colName, val) {
        if (colMap[colName]) {
          rowValues[colMap[colName] - 1] = val;
        }
      }

      setRowVal('Date', data.date || "");
      setRowVal('Week', computedWeek);
      setRowVal('Location', sanitizeSheetText(data.location || "SITE AREA"));
      setRowVal('General_Contractor', sanitizeSheetText(data.contractor || ""));
      setRowVal('Type_of_Finding', sanitizeSheetText(data.findingType || ""));
      setRowVal('Type_of_Hazard', sanitizeSheetText(data.hazardType || ""));
      setRowVal('Finding_Description', sanitizeSheetText(data.description || ""));
      setRowVal('Assigned_To', sanitizeSheetText(data.assignedTo || ""));
      setRowVal('Finding_Severity', sanitizeSheetText(data.severity || ""));
      setRowVal('Due_Date', data.dueDate || "");

      let newPhotoUrl = "";
      if (data.image && String(data.image).length > 20 && colMap['Photo_of_Finding_URL']) {
        const uploadedUrl = processAndSaveImage(data.image, data.mimeType || "image/jpeg", `${targetId}_EDIT_${generateRandomString(4)}`);
        if (String(uploadedUrl).indexOf("ERROR:") !== 0) {
          newPhotoUrl = uploadedUrl;
          setRowVal('Photo_of_Finding_URL', uploadedUrl);
        }
      }

      if (colMap['Corrective_Action']) {
        const existingFull = String(allData[i][colMap['Corrective_Action'] - 1] || "");
        const parts = existingFull.split(/\r?\n\r?\n\[UPDATE /);
        parts[0] = String(data.correctiveAction || "").trim();
        const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd MMM yyyy, hh:mm a");
        const updatedText = `${parts.join('\n\n[UPDATE ')}\n\n[UPDATE ${today} by ${editedBy}]: Observation details edited.`.trim();
        setRowVal('Corrective_Action', sanitizeSheetText(updatedText));
      }

      sheet.getRange(rowNum, 1, 1, headers.length).setValues([rowValues]);

      return { status: "Success", message: "Observation updated!", imageUrl: newPhotoUrl };
    }
  }
  return { status: "Error", message: "Observation ID not found" };
}

function logReminderAction(data) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = ss.getSheetByName('Data_Observations');
  if (!sheet) return { status: "Error", message: "Sheet not found" };

  const allData = sheet.getDataRange().getValues();
  const headers = allData[0];
  const colMap = {};
  headers.forEach((name, idx) => { colMap[String(name).trim()] = idx + 1; });

  const obsIdCol = colMap['Observation_ID'];
  const actionCol = colMap['Corrective_Action'];
  const targetId = String(data.observationId || '').trim();

  for (let i = 1; i < allData.length; i++) {
    if (String(allData[i][obsIdCol - 1]).trim() === targetId) {
      const rowNum = i + 1;
      const currentAction = String(allData[i][actionCol - 1] || "").trim();
      const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "dd MMM yyyy, hh:mm a");
      const updatedActionText = `${currentAction}\n\n[UPDATE ${today} by ${data.remindedBy || 'HSE'}]: Reminder sent to PIC for immediate follow-up.`.trim();
      sheet.getRange(rowNum, actionCol).setValue(sanitizeSheetText(updatedActionText));
      return { status: "Success", message: "Reminder logged!" };
    }
  }
  return { status: "Error", message: "Observation ID not found" };
}

function deleteObservationRecord(data) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const sheet = ss.getSheetByName('Data_Observations');
  if (!sheet) return { status: "Error", message: "Sheet not found" };

  const allData = sheet.getDataRange().getValues();
  const headers = allData[0];
  const obsIdCol = headers.indexOf('Observation_ID') + 1;
  const reporterCol = headers.indexOf('Reported_By') + 1;
  const targetId = String(data.observationId || '').trim();
  const deletedBy = String(data.deletedBy || 'User').trim();

  for (let i = 1; i < allData.length; i++) {
    if (String(allData[i][obsIdCol - 1]).trim() === targetId) {
      const rowReporter = reporterCol > 0 ? String(allData[i][reporterCol - 1] || '') : '';
      if (rowReporter && !isSamePersonServer(rowReporter, deletedBy)) {
        return { status: "Error", message: "Unauthorized: Only the original Observer can delete this observation." };
      }
      sheet.deleteRow(i + 1);
      return { status: "Success", message: "Observation deleted!" };
    }
  }
  return { status: "Error", message: "Observation ID not found" };
}

function generateRandomString(length) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

// ==========================================
// 6. HELPER OTORISASI MANUAL (JALANKAN SEKALI DI EDITOR)
// ==========================================
function authorizePermissions() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  const folder = DriveApp.getFolderById(FOLDER_ID);
  Logger.log("Authorized Spreadsheet: " + ss.getName() + " | Folder: " + folder.getName());
}

// ==========================================
// 7. INISIALISASI & VERIFIKASI STRUKTUR DATABASE
// ==========================================
function setupDatabaseStructure(targetSpreadsheetId) {
  const ssId = targetSpreadsheetId || SPREADSHEET_ID;
  const ss = SpreadsheetApp.openById(ssId);

  // 1. Pastikan sheet 'user' eksis
  let userSheet = ss.getSheetByName('user');
  if (!userSheet) {
    userSheet = ss.insertSheet('user');
    userSheet.getRange(1, 1, 1, 4).setValues([['Access_Code', 'Name', 'Jabatan', 'Company']]).setFontWeight('bold');
    userSheet.setFrozenRows(1);
    userSheet.appendRow(['12345', 'Demo User', 'HSE Inspector', 'PT. Demo Contractor']);
  }

  // 2. Pastikan sheet 'Master_Settings' eksis & terisi default
  getMasterSettings(ssId);

  // 3. Pastikan sheet 'Data_Observations' eksis dengan header baku terbaru
  let obsSheet = ss.getSheetByName('Data_Observations');
  const expectedHeaders = [
    'Timestamp',
    'Observation_ID',
    'Date',
    'Week',
    'Location',
    'General_Contractor',
    'Type_of_Finding',
    'Type_of_Hazard',
    'Finding_Description',
    'Photo_of_Finding_URL',
    'Finding_Severity',
    'Corrective_Action',
    'Due_Date',
    'Status',
    'Close_Out_Evidence_URL',
    'Reported_By',
    'Assigned_To',
    'Rating'
  ];

  if (!obsSheet) {
    obsSheet = ss.insertSheet('Data_Observations');
    obsSheet.getRange(1, 1, 1, expectedHeaders.length).setValues([expectedHeaders]).setFontWeight('bold');
    obsSheet.setFrozenRows(1);
  } else {
    const currentHeaders = obsSheet.getRange(1, 1, 1, Math.max(1, obsSheet.getLastColumn())).getValues()[0];
    const missingHeaders = expectedHeaders.filter(colName => currentHeaders.indexOf(colName) === -1);
    if (missingHeaders.length > 0) {
      const nextCol = obsSheet.getLastColumn() + 1;
      obsSheet.getRange(1, nextCol, 1, missingHeaders.length).setValues([missingHeaders]).setFontWeight('bold');
    }
  }

  SpreadsheetApp.flush();
  Logger.log("Database structure verified! Tabs ready: user, Master_Settings, Data_Observations.");
}

/**
 * Jalankan fungsi ini SEKALI di GAS Editor pada Spreadsheet Read-Replica
 * setelah mengisi READ_REPLICA_SPREADSHEET_ID untuk membuat rumus IMPORTRANGE otomatis.
 */
function setupReadReplicaSheet() {
  if (!READ_REPLICA_SPREADSHEET_ID) {
    throw new Error("Isi READ_REPLICA_SPREADSHEET_ID terlebih dahulu sebelum menjalankan setupReadReplicaSheet().");
  }
  const repSs = SpreadsheetApp.openById(READ_REPLICA_SPREADSHEET_ID);
  const masterUrl = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`;

  const tabs = [
    { name: 'Data_Observations', range: 'Data_Observations!A:R' },
    { name: 'Master_Settings', range: 'Master_Settings!A:E' }
  ];

  tabs.forEach(t => {
    let sh = repSs.getSheetByName(t.name);
    if (!sh) sh = repSs.insertSheet(t.name);
    sh.clearContents();
    sh.getRange('A1').setFormula(`=IMPORTRANGE("${masterUrl}", "${t.range}")`);
  });

  SpreadsheetApp.flush();
  Logger.log("Read-Replica IMPORTRANGE siap! Buka Spreadsheet Replica lalu klik 'Allow access' pada sel A1 di tiap tab.");
}
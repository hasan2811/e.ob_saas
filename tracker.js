/**
 * ============================================================================
 * e.Obs | HSSE Live Dashboard - Google Apps Script Backend (Code.gs)
 * ============================================================================
 * REST API Read-Only (doGet) khusus untuk Single-Page HSSE Analytics Dashboard
 * yang terhubung langsung ke Google Sheets ("Data_Observations").
 * Dilengkapi CacheService (TTL 20 detik) untuk performa cepat & proteksi kuota.
 * ============================================================================
 */

const _PROPS = PropertiesService.getScriptProperties();

const CONFIG = {
    // Prioritas: runtimeConfig pemanggil Library -> Properti Skrip -> Default
    SPREADSHEET_ID: _PROPS.getProperty('SPREADSHEET_ID') || 'YOUR_TRACKER_SPREADSHEET_ID',
    SHEET_NAME: _PROPS.getProperty('SHEET_NAME') || 'Data_Observations',
    SHEET_GID: 1008973007,
    TIMEZONE: _PROPS.getProperty('TIMEZONE') || 'Asia/Dubai',
    CACHE_KEY: 'EOBS_DATA_OBSERVATIONS_V1',
    CACHE_TTL_SECONDS: 20
};

function applyRuntimeConfig_(runtimeConfig) {
    if (!runtimeConfig || typeof runtimeConfig !== 'object') return;
    if (runtimeConfig.spreadsheetId) CONFIG.SPREADSHEET_ID = String(runtimeConfig.spreadsheetId).trim();
    if (runtimeConfig.sheetName) CONFIG.SHEET_NAME = String(runtimeConfig.sheetName).trim();
    if (runtimeConfig.timezone) CONFIG.TIMEZONE = String(runtimeConfig.timezone).trim();
}

function getCacheBaseKey_() {
    const suffix = String(CONFIG.SPREADSHEET_ID || 'default').slice(-16);
    return CONFIG.CACHE_KEY + '_' + suffix;
}

const DEFAULT_HEADERS = [
    'Timestamp',
    'Observation_ID',
    'Date',
    'Week',
    'Location',
    'General_Contractor',
    'Type_of_Finding',
    'Type_of_Hazard',
    'Finding_Description',
    'Photo_of_Finding',
    'Finding_Severity',
    'Status',
    'Due_Date',
    'Closed_Date'
];

/**
 * Helper: Mendapatkan instance Spreadsheet aktif atau berdasarkan ID.
 */
function getSpreadsheet_() {
    if (CONFIG.SPREADSHEET_ID && CONFIG.SPREADSHEET_ID !== 'YOUR_TRACKER_SPREADSHEET_ID') {
        return SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    }
    try {
        const active = SpreadsheetApp.getActiveSpreadsheet();
        if (active) return active;
    } catch (e) {
        // Fallback ke openById jika script standalone
    }
    return SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
}

/**
 * Helper: Mendapatkan sheet "Data_Observations" (prioritas nama sheet,
 * lalu fallback ke gid=1008973007, atau buat baru jika belum ada).
 */
function getOrCreateSheet_() {
    const ss = getSpreadsheet_();
    let sheet = ss.getSheetByName(CONFIG.SHEET_NAME);

    if (!sheet && CONFIG.SHEET_GID) {
        const sheets = ss.getSheets();
        for (let i = 0; i < sheets.length; i++) {
            if (sheets[i].getSheetId() === CONFIG.SHEET_GID) {
                sheet = sheets[i];
                break;
            }
        }
    }

    if (!sheet) {
        sheet = ss.insertSheet(CONFIG.SHEET_NAME);
        sheet.getRange(1, 1, 1, DEFAULT_HEADERS.length).setValues([DEFAULT_HEADERS]);
        sheet.getRange(1, 1, 1, DEFAULT_HEADERS.length)
            .setBackground('#059669')
            .setFontColor('#ffffff')
            .setFontWeight('bold');
        sheet.setFrozenRows(1);
    }
    return sheet;
}

/**
 * Inisialisasi struktur kolom sheet (opsional, jalankan manual 1x bila perlu).
 */
function setupDatabaseStructure(targetSpreadsheetId) {
    if (targetSpreadsheetId) {
        CONFIG.SPREADSHEET_ID = String(targetSpreadsheetId).trim();
    }
    const sheet = getOrCreateSheet_();
    const lastCol = Math.max(sheet.getLastColumn(), 1);
    const existingHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].filter(Boolean);

    if (existingHeaders.length === 0) {
        sheet.getRange(1, 1, 1, DEFAULT_HEADERS.length).setValues([DEFAULT_HEADERS]);
    } else {
        const missing = DEFAULT_HEADERS.filter(function (h) {
            return existingHeaders.indexOf(h) === -1;
        });
        if (missing.length > 0) {
            sheet.getRange(1, existingHeaders.length + 1, 1, missing.length).setValues([missing]);
        }
    }

    const totalCols = sheet.getLastColumn();
    sheet.getRange(1, 1, 1, totalCols)
        .setBackground('#059669')
        .setFontColor('#ffffff')
        .setFontWeight('bold');
    sheet.setFrozenRows(1);
    SpreadsheetApp.flush();
    return 'Struktur sheet Data_Observations siap untuk Live Dashboard.';
}

/**
 * Helper: Membuat respons JSON standar untuk Web App.
 */
function jsonResponse_(obj) {
    return ContentService
        .createTextOutput(JSON.stringify(obj))
        .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Helper: Format tanggal menjadi YYYY-MM-DD berdasarkan timezone server.
 */
function formatDateYMD_(dateInput) {
    if (!dateInput) return '';
    if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
        return dateInput.trim();
    }
    const d = new Date(dateInput);
    if (isNaN(d.getTime())) return String(dateInput);
    return Utilities.formatDate(d, CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

/**
 * Helper: Menghitung nomor minggu ISO-8601 jika kolom Week kosong.
 */
function getISOWeekNumber_(dateInput) {
    const d = dateInput ? new Date(dateInput) : new Date();
    if (isNaN(d.getTime())) return '';
    const utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const dayNum = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
    return Math.ceil((((utc - yearStart) / 86400000) + 1) / 7);
}

/**
 * Helper: Membaca seluruh baris sheet dengan dukungan CacheService (TTL 20 detik).
 * Mendukung bypass cache saat refresh manual (?nocache=1).
 */
function getAllRecordsWithCache_(bypassCache) {
    const cache = CacheService.getScriptCache();
    const baseKey = getCacheBaseKey_();

    if (!bypassCache) {
        try {
            const metaRaw = cache.get(baseKey + '_META');
            if (metaRaw) {
                const meta = JSON.parse(metaRaw);
                if (meta && meta.count > 0) {
                    const keys = [];
                    for (let i = 0; i < meta.count; i++) keys.push(baseKey + '_CHUNK_' + i);
                    const chunkMap = cache.getAll(keys);
                    let combined = '';
                    let complete = true;
                    for (let i = 0; i < meta.count; i++) {
                        const part = chunkMap[baseKey + '_CHUNK_' + i];
                        if (part === undefined || part === null) {
                            complete = false;
                            break;
                        }
                        combined += part;
                    }
                    if (complete && combined) {
                        const parsed = JSON.parse(combined);
                        if (Array.isArray(parsed)) {
                            return { records: parsed, fromCache: true };
                        }
                    }
                }
            }
        } catch (e) {
            // Abaikan jika cache rusak, lanjut baca dari sheet
        }
    }

    const sheet = getOrCreateSheet_();
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();

    if (lastRow <= 1 || lastCol === 0) {
        return { records: [], fromCache: false };
    }

    const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
    const headers = values[0].map(function (h) { return String(h || '').trim(); });
    const todayStr = formatDateYMD_(new Date());
    const records = [];

    for (let r = 1; r < values.length; r++) {
        const row = values[r];
        const hasData = row.some(function (cell) {
            return cell !== '' && cell !== null && cell !== undefined;
        });
        if (!hasData) continue;

        const obj = {};
        for (let c = 0; c < headers.length; c++) {
            const key = headers[c];
            if (!key) continue;
            let val = row[c];

            if (val instanceof Date) {
                if (key === 'Timestamp') {
                    val = Utilities.formatDate(val, CONFIG.TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
                } else {
                    val = Utilities.formatDate(val, CONFIG.TIMEZONE, 'yyyy-MM-dd');
                }
            }
            obj[key] = val === null || val === undefined ? '' : val;
        }

        if (!obj.Status) {
            obj.Status = 'Open';
        }
        if (!obj.Week && obj.Date) {
            obj.Week = getISOWeekNumber_(obj.Date);
        }

        const statusLower = String(obj.Status).trim().toLowerCase();
        const dueStr = String(obj.Due_Date || '').trim().slice(0, 10);
        obj.isOverdue = Boolean(dueStr && statusLower !== 'closed' && dueStr < todayStr);

        records.push(obj);
    }

    records.reverse();

    // Simpan ke CacheService dengan chunking 90KB agar aman dari limit 100KB/key
    try {
        const CHUNK_SIZE = 90000;
        const serialized = JSON.stringify(records);
        const totalChunks = Math.ceil(serialized.length / CHUNK_SIZE) || 1;
        const toStore = {};
        for (let i = 0; i < totalChunks; i++) {
            toStore[baseKey + '_CHUNK_' + i] = serialized.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
        }
        toStore[baseKey + '_META'] = JSON.stringify({ count: totalChunks });
        cache.putAll(toStore, CONFIG.CACHE_TTL_SECONDS);
    } catch (e) {
        // Abaikan jika gagal menulis cache
    }

    return { records: records, fromCache: false };
}

/**
 * ============================================================================
 * HTTP GET Handler: Membaca seluruh data observasi untuk Live Dashboard
 * Mendukung ?action=list, ?nocache=1, serta parameter filter opsional.
 * ============================================================================
 */
function doGet(e, runtimeConfig) {
    try {
        applyRuntimeConfig_(runtimeConfig);
        const params = (e && e.parameter) ? e.parameter : {};
        const bypassCache = params.nocache === '1' || params.refresh === '1';
        const result = getAllRecordsWithCache_(bypassCache);

        const hasFilters = Boolean(
            params.contractor || params.location || params.findingType ||
            params.hazard || params.severity || params.status ||
            params.week || params.overdue || params.dateFrom || params.dateTo
        );

        const filtered = hasFilters
            ? result.records.filter(function (obj) {
                if (params.contractor && String(obj.General_Contractor) !== params.contractor) return false;
                if (params.location && String(obj.Location) !== params.location) return false;
                if (params.findingType && String(obj.Type_of_Finding) !== params.findingType) return false;
                if (params.hazard && String(obj.Type_of_Hazard) !== params.hazard) return false;
                if (params.severity && String(obj.Finding_Severity).toLowerCase() !== String(params.severity).toLowerCase()) return false;
                if (params.status && String(obj.Status).toLowerCase() !== String(params.status).toLowerCase()) return false;
                if (params.week && String(obj.Week) !== String(params.week)) return false;
                if (params.overdue === 'true' && !obj.isOverdue) return false;
                if (params.dateFrom && obj.Date && String(obj.Date).slice(0, 10) < params.dateFrom) return false;
                if (params.dateTo && obj.Date && String(obj.Date).slice(0, 10) > params.dateTo) return false;
                return true;
            })
            : result.records;

        return jsonResponse_({
            ok: true,
            count: filtered.length,
            cached: result.fromCache,
            data: filtered,
            serverTime: new Date().toISOString()
        });
    } catch (err) {
        return jsonResponse_({
            ok: false,
            error: 'Gagal membaca data dashboard: ' + err.message
        });
    }
}
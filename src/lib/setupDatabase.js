import {
    getSpreadsheetMeta,
    batchUpdateSpreadsheet,
    getSheetValues,
    updateSheetValues
} from './googleClient.js';
import { DEFAULT_SETTINGS } from './tenant.js';

export const OBSERVATION_HEADERS = [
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

export const AUDIT_LEDGER_HEADERS = [
    'seq',
    'obs_id',
    'event_type',
    'timestamp_utc',
    'actor_id',
    'ua_uc_type',
    'location',
    'risk_level',
    'description',
    'photo_url',
    'photo_sha256',
    'previous_hash',
    'current_hash'
];

function boldHeaderRowRequest(sheetId, columnCount) {
    return {
        repeatCell: {
            range: {
                sheetId,
                startRowIndex: 0,
                endRowIndex: 1,
                startColumnIndex: 0,
                endColumnIndex: columnCount
            },
            cell: {
                userEnteredFormat: {
                    textFormat: { bold: true }
                }
            },
            fields: 'userEnteredFormat.textFormat.bold'
        }
    };
}

/**
 * Ensures `user`, `Master_Settings`, and `Data_Observations` exist with standard headers and default seed data.
 * Mirrors `setupDatabaseStructure()` from legacy code.js via Google Sheets REST API v4.
 */
export async function ensureSpreadsheetStructure(env, spreadsheetId) {
    const meta = await getSpreadsheetMeta(env, spreadsheetId);
    const existingSheets = new Map();
    for (const s of meta.sheets || []) {
        if (s.properties && s.properties.title) {
            existingSheets.set(s.properties.title, s.properties.sheetId);
        }
    }

    const requiredTabs = ['user', 'Master_Settings', 'Data_Observations', 'Audit_Ledger'];
    const addRequests = [];
    for (const title of requiredTabs) {
        if (!existingSheets.has(title)) {
            addRequests.push({
                addSheet: {
                    properties: {
                        title,
                        gridProperties: { frozenRowCount: 1 }
                    }
                }
            });
        }
    }

    const createdTabs = [];
    if (addRequests.length > 0) {
        const batchRes = await batchUpdateSpreadsheet(env, spreadsheetId, addRequests);
        for (const reply of batchRes.replies || []) {
            if (reply.addSheet && reply.addSheet.properties) {
                const props = reply.addSheet.properties;
                existingSheets.set(props.title, props.sheetId);
                createdTabs.push(props.title);
            }
        }
    }

    const formatRequests = [];

    // 1. Setup 'user' if newly created or empty
    const userValues = await getSheetValues(env, spreadsheetId, 'user!A1:D2');
    if (userValues.length === 0) {
        await updateSheetValues(env, spreadsheetId, 'user!A1:D2', [
            ['Access_Code', 'Name', 'Jabatan', 'Company'],
            ['12345', 'Demo User', 'HSE Inspector', 'PT. Demo Contractor']
        ]);
        formatRequests.push(boldHeaderRowRequest(existingSheets.get('user'), 4));
    }

    // 2. Setup 'Master_Settings' if newly created or empty
    const masterValues = await getSheetValues(env, spreadsheetId, 'Master_Settings!A1:E2');
    if (masterValues.length === 0) {
        const maxLen = Math.max(
            DEFAULT_SETTINGS.contractors.length,
            DEFAULT_SETTINGS.locations.length,
            DEFAULT_SETTINGS.findingTypes.length,
            DEFAULT_SETTINGS.hazardTypes.length,
            DEFAULT_SETTINGS.severities.length
        );
        const rows = [['Contractor', 'Location', 'Type_of_Finding', 'Type_of_Hazard', 'Severity']];
        for (let i = 0; i < maxLen; i++) {
            rows.push([
                DEFAULT_SETTINGS.contractors[i] || '',
                DEFAULT_SETTINGS.locations[i] || '',
                DEFAULT_SETTINGS.findingTypes[i] || '',
                DEFAULT_SETTINGS.hazardTypes[i] || '',
                DEFAULT_SETTINGS.severities[i] || ''
            ]);
        }
        await updateSheetValues(env, spreadsheetId, `Master_Settings!A1:E${rows.length}`, rows);
        formatRequests.push(boldHeaderRowRequest(existingSheets.get('Master_Settings'), 5));
    }

    // 3. Setup 'Data_Observations' or append missing standard columns
    const obsHeaderRows = await getSheetValues(env, spreadsheetId, 'Data_Observations!1:1');
    if (obsHeaderRows.length === 0 || !obsHeaderRows[0] || obsHeaderRows[0].length === 0) {
        await updateSheetValues(env, spreadsheetId, 'Data_Observations!A1:R1', [OBSERVATION_HEADERS]);
        formatRequests.push(boldHeaderRowRequest(existingSheets.get('Data_Observations'), OBSERVATION_HEADERS.length));
    } else {
        const currentHeaders = obsHeaderRows[0].map((h) => String(h || '').trim());
        const missing = OBSERVATION_HEADERS.filter((h) => !currentHeaders.includes(h));
        if (missing.length > 0) {
            const merged = [...currentHeaders, ...missing];
            await updateSheetValues(env, spreadsheetId, 'Data_Observations!1:1', [merged]);
            formatRequests.push(boldHeaderRowRequest(existingSheets.get('Data_Observations'), merged.length));
        }
    }

    // 4. Setup 'Audit_Ledger' (append-only cryptographic chain)
    const auditHeaderRows = await getSheetValues(env, spreadsheetId, 'Audit_Ledger!1:1');
    if (auditHeaderRows.length === 0 || !auditHeaderRows[0] || auditHeaderRows[0].length === 0) {
        await updateSheetValues(env, spreadsheetId, 'Audit_Ledger!A1:M1', [AUDIT_LEDGER_HEADERS]);
        formatRequests.push(boldHeaderRowRequest(existingSheets.get('Audit_Ledger'), AUDIT_LEDGER_HEADERS.length));
    }

    if (formatRequests.length > 0) {
        await batchUpdateSpreadsheet(env, spreadsheetId, formatRequests);
    }

    return {
        spreadsheetId,
        spreadsheetTitle: (meta.properties && meta.properties.title) || '',
        createdTabs,
        verifiedTabs: requiredTabs
    };
}

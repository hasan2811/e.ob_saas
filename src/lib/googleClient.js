const ACCESS_TOKEN_KV_KEY = 'google_access_token';
const RETRY_DELAYS_MS = [500, 1000, 2000];

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Exchanges GOOGLE_REFRESH_TOKEN for an access_token and caches it in KV_IAPPS (TTL 50 min).
 */
export async function getAccessToken(env, forceRefresh = false) {
    if (!env.KV_IAPPS) {
        throw new Error('Binding KV_IAPPS belum dikonfigurasi.');
    }

    if (!forceRefresh) {
        const cached = await env.KV_IAPPS.get(ACCESS_TOKEN_KV_KEY);
        if (cached) return cached;
    }

    const clientId = String(env.GOOGLE_CLIENT_ID || '').trim();
    const clientSecret = String(env.GOOGLE_CLIENT_SECRET || '').trim();
    const refreshToken = String(env.GOOGLE_REFRESH_TOKEN || '').trim();

    if (!clientId || !clientSecret || !refreshToken) {
        throw new Error('GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, atau GOOGLE_REFRESH_TOKEN belum dikonfigurasi.');
    }

    const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token'
    });

    const resp = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
    });

    const data = await resp.json();
    if (!resp.ok || !data.access_token) {
        const errMsg = data.error_description || data.error || `HTTP ${resp.status}`;
        throw new Error(`Gagal refresh Google access token: ${errMsg}`);
    }

    const ttl = Math.min(3000, Math.max(60, (Number(data.expires_in) || 3600) - 600));
    await env.KV_IAPPS.put(ACCESS_TOKEN_KV_KEY, data.access_token, { expirationTtl: ttl });
    return data.access_token;
}

/**
 * Fetch with exponential backoff for Google API 429 / 503 transient errors.
 */
export async function fetchWithRetry(url, options = {}) {
    let lastResponse = null;
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
        const resp = await fetch(url, options);
        if (resp.status !== 429 && resp.status !== 503) {
            return resp;
        }
        lastResponse = resp;
        if (attempt < RETRY_DELAYS_MS.length) {
            await sleep(RETRY_DELAYS_MS[attempt]);
        }
    }
    return lastResponse;
}

/**
 * Calls a Google REST API endpoint with automatic OAuth token injection, 401 refresh, and 429/503 retry.
 */
export async function googleFetch(env, url, options = {}) {
    let token = await getAccessToken(env, false);
    const buildOpts = (t) => ({
        ...options,
        headers: {
            ...(options.headers || {}),
            Authorization: `Bearer ${t}`
        }
    });

    let resp = await fetchWithRetry(url, buildOpts(token));
    if (resp.status === 401) {
        token = await getAccessToken(env, true);
        resp = await fetchWithRetry(url, buildOpts(token));
    }
    return resp;
}

/**
 * Reads a range from Google Sheets API v4 and returns the 2D array of values.
 */
export async function getSheetValues(env, spreadsheetId, range) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`;
    const resp = await googleFetch(env, url, { method: 'GET' });
    const data = await resp.json();
    if (!resp.ok) {
        const msg = (data && data.error && data.error.message) || `Sheets API HTTP ${resp.status}`;
        throw new Error(msg);
    }
    return Array.isArray(data.values) ? data.values : [];
}

/**
 * Fetches spreadsheet sheet metadata (sheetId, title).
 */
export async function getSpreadsheetMeta(env, spreadsheetId) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,properties.title,sheets.properties(sheetId,title)`;
    const resp = await googleFetch(env, url, { method: 'GET' });
    const data = await resp.json();
    if (!resp.ok) {
        const msg = (data && data.error && data.error.message) || `Sheets API HTTP ${resp.status}`;
        throw new Error(msg);
    }
    return data;
}

/**
 * Executes a spreadsheets.batchUpdate request.
 */
export async function batchUpdateSpreadsheet(env, spreadsheetId, requests) {
    if (!requests || requests.length === 0) return {};
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`;
    const resp = await googleFetch(env, url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests })
    });
    const data = await resp.json();
    if (!resp.ok) {
        const msg = (data && data.error && data.error.message) || `Sheets batchUpdate HTTP ${resp.status}`;
        throw new Error(msg);
    }
    return data;
}

/**
 * Writes a 2D array of values to a range using USER_ENTERED.
 */
export async function updateSheetValues(env, spreadsheetId, range, values) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;
    const resp = await googleFetch(env, url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ range, majorDimension: 'ROWS', values })
    });
    const data = await resp.json();
    if (!resp.ok) {
        const msg = (data && data.error && data.error.message) || `Sheets update HTTP ${resp.status}`;
        throw new Error(msg);
    }
    return data;
}

/**
 * Appends rows to a sheet range using USER_ENTERED and INSERT_ROWS.
 */
export async function appendSheetValues(env, spreadsheetId, range, values, valueInputOption = 'USER_ENTERED') {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:append?valueInputOption=${encodeURIComponent(valueInputOption)}&insertDataOption=INSERT_ROWS`;
    const resp = await googleFetch(env, url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ range, majorDimension: 'ROWS', values })
    });
    const data = await resp.json();
    if (!resp.ok) {
        const msg = (data && data.error && data.error.message) || `Sheets append HTTP ${resp.status}`;
        throw new Error(msg);
    }
    return data;
}

/**
 * Deletes a single 1-based row from a named sheet tab.
 */
export async function deleteSheetRow(env, spreadsheetId, sheetTitle, rowNumber1Based) {
    const meta = await getSpreadsheetMeta(env, spreadsheetId);
    const target = (meta.sheets || []).find((s) => s.properties && s.properties.title === sheetTitle);
    if (!target) {
        throw new Error(`Sheet '${sheetTitle}' tidak ditemukan.`);
    }
    return batchUpdateSpreadsheet(env, spreadsheetId, [
        {
            deleteDimension: {
                range: {
                    sheetId: target.properties.sheetId,
                    dimension: 'ROWS',
                    startIndex: rowNumber1Based - 1,
                    endIndex: rowNumber1Based
                }
            }
        }
    ]);
}

/**
 * Clears values in a sheet range (e.g. before rewriting a variable-length table).
 */
export async function clearSheetRange(env, spreadsheetId, range) {
    const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:clear`;
    const resp = await googleFetch(env, url, { method: 'POST' });
    const data = await resp.json();
    if (!resp.ok) {
        const msg = (data && data.error && data.error.message) || `Sheets clear HTTP ${resp.status}`;
        throw new Error(msg);
    }
    return data;
}

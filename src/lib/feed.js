import { getSheetValues } from './googleClient.js';

const FEED_CACHE_TTL_SEC = 25;

function getFeedVersionKey(clientId) {
    return `feed_ver:${clientId}`;
}

function getFeedCacheRequest(clientId) {
    return new Request(`https://cache.internal/v1/${encodeURIComponent(clientId)}/feed_rows`, { method: 'GET' });
}

/**
 * Returns { etag, lastUpdated } for a tenant's observation feed, initializing if absent.
 */
export async function getFeedVersionInfo(env, clientId) {
    const key = getFeedVersionKey(clientId);
    try {
        const raw = await env.KV_IAPPS.get(key);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.etag) return parsed;
        }
    } catch { }

    const initInfo = {
        etag: `v_${Date.now().toString(36)}`,
        lastUpdated: Date.now()
    };
    try {
        await env.KV_IAPPS.put(key, JSON.stringify(initInfo));
    } catch { }
    return initInfo;
}

/**
 * Bumps feed version and purges the isolated edge cache for a tenant after a write.
 */
export async function invalidateTenantFeedCache(env, clientId) {
    const nextInfo = {
        etag: `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        lastUpdated: Date.now()
    };
    try {
        await env.KV_IAPPS.put(getFeedVersionKey(clientId), JSON.stringify(nextInfo));
    } catch { }

    const cache = typeof caches !== 'undefined' ? caches.default : null;
    if (cache) {
        try {
            await cache.delete(getFeedCacheRequest(clientId));
        } catch { }
    }
    return nextInfo;
}

/**
 * Loads all rows from Data_Observations (newest first), with isolated per-tenant edge cache.
 */
export async function loadTenantFeedRows(env, tenant, forceRefresh = false, ctx = null) {
    const versionInfo = await getFeedVersionInfo(env, tenant.client_id);
    const cache = typeof caches !== 'undefined' ? caches.default : null;
    const cacheReq = getFeedCacheRequest(tenant.client_id);

    if (cache && !forceRefresh) {
        try {
            const cachedResp = await cache.match(cacheReq);
            if (cachedResp) {
                const cachedData = await cachedResp.json();
                if (cachedData && cachedData.etag === versionInfo.etag && Array.isArray(cachedData.rows)) {
                    return { rows: cachedData.rows, versionInfo, fromCache: true };
                }
            }
        } catch { }
    }

    const values = await getSheetValues(env, tenant.spreadsheetId, 'Data_Observations!A:Z');
    if (values.length <= 1) {
        return { rows: [], versionInfo, fromCache: false };
    }

    const headers = values[0].map((h) => String(h || '').trim());
    const dataRows = values.slice(1);
    const jsonArray = [];

    // Bottom-to-top so newest observations appear first
    for (let r = dataRows.length - 1; r >= 0; r--) {
        const row = dataRows[r] || [];
        const obj = {};
        for (let c = 0; c < headers.length; c++) {
            const header = headers[c];
            if (!header) continue;
            const val = row[c];
            obj[header] = val !== undefined && val !== null ? val : '';
        }
        if (obj.Observation_ID) {
            jsonArray.push(obj);
        }
    }

    if (cache) {
        const payload = new Response(JSON.stringify({ etag: versionInfo.etag, rows: jsonArray }), {
            headers: {
                'Content-Type': 'application/json',
                'Cache-Control': `public, max-age=${FEED_CACHE_TTL_SEC}`
            }
        });
        if (ctx && ctx.waitUntil) {
            ctx.waitUntil(cache.put(cacheReq, payload));
        } else {
            await cache.put(cacheReq, payload);
        }
    }

    return { rows: jsonArray, versionInfo, fromCache: false };
}

/**
 * Projects a full observation record into summary format for feed list rendering.
 */
export function projectSummaryItem(item) {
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

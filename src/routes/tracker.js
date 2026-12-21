import { jsonResponse } from '../lib/http.js';
import { getTenant } from '../lib/tenant.js';
import { verifyJwt } from '../lib/jwt.js';
import { loadTenantFeedRows } from '../lib/feed.js';

function formatYmdUtc(dateObj) {
    const y = dateObj.getUTCFullYear();
    const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/**
 * Multi-tenant read-only analytics endpoint for /tracker.html (replaces legacy tracker.js GAS).
 * Resolves tenant from ?client= / ?client_id= / X-Client-Id / Bearer JWT.
 */
export async function handleTrackerRequest(request, env, ctx) {
    const url = new URL(request.url);
    const params = url.searchParams;

    let clientId = String(
        params.get('client') ||
        params.get('client_id') ||
        request.headers.get('X-Client-Id') ||
        ''
    ).trim();

    if (!clientId) {
        const authHeader = request.headers.get('Authorization') || '';
        const match = authHeader.match(/^Bearer\s+(.+)$/i);
        if (match) {
            const claims = await verifyJwt(match[1], env.JWT_SECRET);
            if (claims && claims.client_id) clientId = claims.client_id;
        }
    }

    const { tenant, error, status } = await getTenant(env, clientId);
    if (error) {
        return jsonResponse({ ok: false, error }, status, { 'Cache-Control': 'no-store' });
    }

    const bypassCache =
        params.get('nocache') === '1' ||
        params.get('refresh') === '1' ||
        params.get('force') === '1';

    try {
        if (tenant.mode === 'gas' && (tenant.trackerGasUrl || tenant.gasUrl)) {
            const useMainGasFallback = !tenant.trackerGasUrl || tenant.trackerGasUrl === tenant.gasUrl;
            if (useMainGasFallback) {
                const feedUrl = new URL(tenant.gasUrl);
                feedUrl.searchParams.set('action', 'getFeed');
                feedUrl.searchParams.set('fields', 'full');
                if (bypassCache) feedUrl.searchParams.set('force', '1');
                const gasResp = await fetch(feedUrl.toString(), { method: 'GET', redirect: 'follow' });
                const gasJson = await gasResp.json();
                const rawItems = Array.isArray(gasJson && gasJson.items) ? gasJson.items : [];
                const todayStr = formatYmdUtc(new Date());
                const enrichedGas = rawItems.map((item) => {
                    const statusStr = item.Status || 'Open';
                    const statusLower = String(statusStr).trim().toLowerCase();
                    const dueStr = String(item.Due_Date || '').trim().slice(0, 10);
                    return {
                        ...item,
                        Status: statusStr,
                        isOverdue: Boolean(dueStr && statusLower !== 'closed' && dueStr < todayStr)
                    };
                });
                return jsonResponse({
                    ok: true,
                    client_id: tenant.client_id,
                    companyName: tenant.companyName || tenant.client_id,
                    count: enrichedGas.length,
                    cached: Boolean(gasJson && gasJson.fromCache),
                    data: enrichedGas,
                    serverTime: new Date().toISOString()
                }, 200, { 'Cache-Control': 'private, no-store', 'X-Tenant-Mode': 'gas-feed-adapter' });
            }

            const targetUrl = new URL(tenant.trackerGasUrl);
            for (const [k, v] of params.entries()) {
                if (k !== 'client' && k !== 'client_id' && v !== '') {
                    targetUrl.searchParams.set(k, String(v));
                }
            }
            const gasResp = await fetch(targetUrl.toString(), { method: 'GET', redirect: 'follow' });
            const text = await gasResp.text();
            return jsonResponse(text, gasResp.ok ? 200 : 502, {
                'Cache-Control': 'private, no-store',
                'X-Tenant-Mode': 'gas'
            });
        }

        const { rows, fromCache } = await loadTenantFeedRows(env, tenant, bypassCache, ctx);
        const todayStr = formatYmdUtc(new Date());

        const enriched = rows.map((item) => {
            const statusStr = item.Status || 'Open';
            const statusLower = String(statusStr).trim().toLowerCase();
            const dueStr = String(item.Due_Date || '').trim().slice(0, 10);
            const isOverdue = Boolean(dueStr && statusLower !== 'closed' && dueStr < todayStr);
            return {
                ...item,
                Status: statusStr,
                isOverdue
            };
        });

        const contractor = params.get('contractor') || '';
        const location = params.get('location') || '';
        const findingType = params.get('findingType') || '';
        const hazard = params.get('hazard') || '';
        const severity = params.get('severity') || '';
        const statusFilter = params.get('status') || '';
        const week = params.get('week') || '';
        const overdue = params.get('overdue') || '';
        const dateFrom = params.get('dateFrom') || '';
        const dateTo = params.get('dateTo') || '';

        const hasFilters = Boolean(
            contractor || location || findingType || hazard ||
            severity || statusFilter || week || overdue || dateFrom || dateTo
        );

        const filtered = hasFilters
            ? enriched.filter((obj) => {
                if (contractor && String(obj.General_Contractor) !== contractor) return false;
                if (location && String(obj.Location) !== location) return false;
                if (findingType && String(obj.Type_of_Finding) !== findingType) return false;
                if (hazard && String(obj.Type_of_Hazard) !== hazard) return false;
                if (severity && String(obj.Finding_Severity).toLowerCase() !== severity.toLowerCase()) return false;
                if (statusFilter && String(obj.Status).toLowerCase() !== statusFilter.toLowerCase()) return false;
                if (week && String(obj.Week) !== String(week)) return false;
                if (overdue === 'true' && !obj.isOverdue) return false;
                if (dateFrom && obj.Date && String(obj.Date).slice(0, 10) < dateFrom) return false;
                if (dateTo && obj.Date && String(obj.Date).slice(0, 10) > dateTo) return false;
                return true;
            })
            : enriched;

        return jsonResponse({
            ok: true,
            client_id: tenant.client_id,
            companyName: tenant.companyName || tenant.client_id,
            count: filtered.length,
            cached: fromCache,
            data: filtered,
            serverTime: new Date().toISOString()
        }, 200, { 'Cache-Control': 'private, no-store' });
    } catch (err) {
        return jsonResponse({
            ok: false,
            error: 'Gagal membaca data dashboard: ' + (err.message || err)
        }, 502, { 'Cache-Control': 'no-store' });
    }
}

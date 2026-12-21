import { jsonResponse } from '../lib/http.js';
import { authenticateRequest } from '../lib/auth.js';
import { getMasterSettingsForTenant } from '../lib/tenant.js';
import { getFeedVersionInfo, loadTenantFeedRows, projectSummaryItem } from '../lib/feed.js';

/**
 * Handles authenticated GET /api/gateway requests (getSettings, getFeed, getDetail)
 * using Google Sheets REST API with strict per-tenant cache isolation.
 */
export async function handleGatewayGet(request, env, ctx) {
    const { tenant, error, status } = await authenticateRequest(request, env);
    if (error) {
        return jsonResponse({ status: 'Error', message: error }, status, { 'Cache-Control': 'no-store' });
    }

    const reqUrl = new URL(request.url);
    const params = reqUrl.searchParams;
    const action = String(params.get('action') || '').trim();
    const forceRefresh =
        params.get('force') === '1' ||
        params.get('force') === 'true' ||
        params.get('nocache') === '1';

    try {
        if (tenant.mode === 'gas' && tenant.gasUrl) {
            const targetUrl = new URL(tenant.gasUrl);
            for (const [k, v] of params.entries()) {
                if (v !== undefined && v !== null && v !== '') {
                    targetUrl.searchParams.set(k, String(v));
                }
            }
            const gasResp = await fetch(targetUrl.toString(), { method: 'GET', redirect: 'follow' });
            let text = await gasResp.text();
            if (gasResp.ok && action === 'getSettings' && (tenant.projectStartDate || tenant.supportWhatsapp)) {
                try {
                    const parsed = JSON.parse(text);
                    if (parsed && parsed.settings) {
                        if (tenant.projectStartDate) parsed.settings.projectStartDate = tenant.projectStartDate;
                        if (tenant.supportWhatsapp) parsed.settings.supportWhatsapp = tenant.supportWhatsapp;
                        text = JSON.stringify(parsed);
                    }
                } catch { }
            }
            return jsonResponse(text, gasResp.ok ? 200 : 502, {
                'Cache-Control': 'private, no-store',
                'X-Tenant-Id': tenant.client_id,
                'X-Tenant-Mode': 'gas'
            });
        }

        if (action === 'getSettings') {
            const settings = await getMasterSettingsForTenant(env, tenant, forceRefresh);
            return jsonResponse({ status: 'Success', settings }, 200, {
                'Cache-Control': 'private, no-store',
                'X-Tenant-Id': tenant.client_id
            });
        }

        if (action === 'getDetail') {
            const targetId = String(params.get('id') || '').trim();
            if (!targetId) {
                return jsonResponse({ status: 'Error', message: 'Observation ID required' }, 400, { 'Cache-Control': 'no-store' });
            }
            const { rows, versionInfo } = await loadTenantFeedRows(env, tenant, forceRefresh, ctx);
            const found = rows.find((r) => String(r.Observation_ID) === targetId);
            if (!found) {
                return jsonResponse({ status: 'Error', message: 'Observation not found' }, 404, { 'Cache-Control': 'no-store' });
            }
            return jsonResponse({
                status: 'Success',
                etag: versionInfo.etag,
                lastUpdated: versionInfo.lastUpdated,
                item: found
            }, 200, {
                'Cache-Control': 'private, no-store',
                'X-Tenant-Id': tenant.client_id
            });
        }

        if (action === 'getFeed') {
            const versionInfo = await getFeedVersionInfo(env, tenant.client_id);
            const clientEtag = String(params.get('etag') || '').trim();
            const clientSince = Number(params.get('since') || 0);
            const cursor = String(params.get('cursor') || '').trim();
            const limitParam = params.get('limit');
            const limit = limitParam ? Math.min(Math.max(parseInt(limitParam, 10) || 25, 1), 500) : 0;
            const fieldsMode = String(params.get('fields') || 'full').trim().toLowerCase();

            if (!cursor && !forceRefresh) {
                if (clientEtag && clientEtag === versionInfo.etag) {
                    return jsonResponse({
                        status: 'not_modified',
                        etag: versionInfo.etag,
                        lastUpdated: versionInfo.lastUpdated
                    }, 200, { 'Cache-Control': 'private, no-store', 'X-Tenant-Id': tenant.client_id });
                }
                if (clientSince > 0 && versionInfo.lastUpdated > 0 && clientSince >= versionInfo.lastUpdated) {
                    return jsonResponse({
                        status: 'not_modified',
                        etag: versionInfo.etag,
                        lastUpdated: versionInfo.lastUpdated
                    }, 200, { 'Cache-Control': 'private, no-store', 'X-Tenant-Id': tenant.client_id });
                }
            }

            const { rows, fromCache } = await loadTenantFeedRows(env, tenant, forceRefresh, ctx);

            let startIdx = 0;
            if (cursor) {
                const foundIdx = rows.findIndex((r) => String(r.Observation_ID) === cursor);
                if (foundIdx > -1) startIdx = foundIdx + 1;
            }

            const sliced = limit > 0 ? rows.slice(startIdx, startIdx + limit) : rows.slice(startIdx);
            const hasMore = limit > 0 ? startIdx + limit < rows.length : false;
            const nextCursor = hasMore && sliced.length > 0 ? String(sliced[sliced.length - 1].Observation_ID) : '';
            const outputItems = fieldsMode === 'summary' ? sliced.map(projectSummaryItem) : sliced;

            return jsonResponse({
                status: 'Success',
                etag: versionInfo.etag,
                lastUpdated: versionInfo.lastUpdated,
                fromCache,
                total: rows.length,
                next_cursor: nextCursor,
                has_more: hasMore,
                items: outputItems
            }, 200, {
                'Cache-Control': 'private, no-store',
                'X-Tenant-Id': tenant.client_id
            });
        }

        return jsonResponse({
            status: 'Error',
            message: `Invalid GET action: ${action || '(empty)'}`
        }, 400, { 'Cache-Control': 'no-store' });
    } catch (err) {
        return jsonResponse({
            status: 'Error',
            message: 'Gagal membaca data dari Google Sheets: ' + (err.message || err)
        }, 502, { 'Cache-Control': 'no-store' });
    }
}

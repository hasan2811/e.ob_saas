import { jsonResponse } from '../lib/http.js';
import { getTenant } from '../lib/tenant.js';
import { verifyJwt } from '../lib/jwt.js';
import { loadTenantFeedRows } from '../lib/feed.js';
import { checkRateLimit } from '../lib/rateLimit.js';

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

/**
 * POST /api/tracker-ai
 * Analyzes aggregated Tracker statistics via Groq AI using tenant's BYO groqApiKey (or server key for Pro).
 */
export async function handleTrackerAiAnalysis(request, env) {
    const rl = await checkRateLimit(request, env, 'tracker_ai', 15, 3600);
    if (!rl.allowed) {
        return jsonResponse({ ok: false, error: rl.message }, 429, { 'Cache-Control': 'no-store' });
    }

    let body = {};
    try {
        body = JSON.parse((await request.text()) || '{}');
    } catch {
        return jsonResponse({ ok: false, error: 'JSON body tidak valid.' }, 400, { 'Cache-Control': 'no-store' });
    }

    const url = new URL(request.url);
    let clientId = String(
        body.client_id ||
        url.searchParams.get('client') ||
        url.searchParams.get('client_id') ||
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

    const groqKey = String(tenant.groqApiKey || (tenant.tier !== 'free' ? env.GROQ_API_KEY : '') || '').trim();
    if (!groqKey) {
        return jsonResponse({
            ok: false,
            error: 'Groq API Key belum diatur untuk project ini. Pada Mode Gratis, masukkan Groq API Key Anda saat pendaftaran.'
        }, 400, { 'Cache-Control': 'no-store' });
    }

    const summary = body.summary || {};
    if (!summary || Number(summary.total || 0) === 0) {
        return jsonResponse({
            ok: false,
            error: 'Belum ada data observasi untuk dianalisis.'
        }, 400, { 'Cache-Control': 'no-store' });
    }

    const systemPrompt = [
        'Anda adalah Chief HSSE Advisor & Senior Safety Data Analyst.',
        'Tugas Anda: menganalisis ringkasan statistik observasi K3/HSE proyek dan menghasilkan JSON valid dengan tepat 4 field:',
        '1. "executiveSummary": Ringkasan eksekutif kondisi keselamatan proyek dalam 2-3 kalimat padat dan profesional (Bahasa Indonesia).',
        '2. "trendAnalysis": Analisis pola tren Unsafe vs Positive, tingkat penutupan CAPA (closure rate), dan temuan overdue (2-3 kalimat).',
        '3. "riskFocus": Area lokasi, kategori bahaya (hazard), dan kontraktor yang paling membutuhkan perhatian segera (2 kalimat).',
        '4. "recommendations": Array berisi tepat 4 rekomendasi tindakan strategis yang konkret, teknis, dan langsung bisa dieksekusi manajemen/kontraktor.'
    ].join('\n');

    const userPrompt = `Project: ${tenant.companyName || tenant.client_id}\nData Ringkasan Tracker:\n${JSON.stringify(summary)}`;

    try {
        const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${groqKey}`
            },
            body: JSON.stringify({
                model: 'openai/gpt-oss-120b',
                temperature: 0.25,
                max_tokens: 800,
                response_format: { type: 'json_object' },
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ]
            })
        });

        const data = await resp.json();
        if (!resp.ok) {
            return jsonResponse({
                ok: false,
                error: (data && data.error && data.error.message) || `Groq API HTTP ${resp.status}`
            }, resp.status || 502, { 'Cache-Control': 'no-store' });
        }

        const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        const parsed = JSON.parse(content || '{}');

        return jsonResponse({
            ok: true,
            usedByoKey: Boolean(tenant.groqApiKey),
            analysis: {
                executiveSummary: String(parsed.executiveSummary || '').trim(),
                trendAnalysis: String(parsed.trendAnalysis || '').trim(),
                riskFocus: String(parsed.riskFocus || '').trim(),
                recommendations: Array.isArray(parsed.recommendations)
                    ? parsed.recommendations.map((r) => String(r || '').trim()).filter(Boolean).slice(0, 5)
                    : []
            },
            generatedAt: new Date().toISOString()
        }, 200, { 'Cache-Control': 'no-store' });
    } catch (err) {
        return jsonResponse({
            ok: false,
            error: 'Gagal menghubungi Groq AI: ' + (err.message || err)
        }, 502, { 'Cache-Control': 'no-store' });
    }
}

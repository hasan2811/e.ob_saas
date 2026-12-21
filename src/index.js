/**
 * Cloudflare Worker: Static Assets (./public) + API Gateway (/api/login, /api/gateway & /api/data)
 * Handles Multi-Tenant Google REST API, Edge Cache, Legacy GAS Fallback & Groq AI HSE Assist.
 */

import { jsonResponse, handleOptions } from './lib/http.js';
import { getTenant } from './lib/tenant.js';
import { authenticateRequest } from './lib/auth.js';
import { ensureSpreadsheetStructure } from './lib/setupDatabase.js';
import { handleLoginRequest } from './routes/login.js';
import { handleGatewayGet } from './routes/gateway.js';
import { handleGatewayPost } from './routes/gatewayWrite.js';
import { handleImageProxy } from './routes/img.js';
import {
    handleProvisionTenant,
    handleProvisionFreeGas,
    handleCreateInvite,
    handleListInvites,
    handleCheckInvite
} from './routes/provision.js';
import {
    handleTenantAdminOverview,
    handleTenantAdminSaveUsers,
    handleTenantAdminSaveSettings
} from './routes/tenantAdmin.js';
import { handleTrackerRequest, handleTrackerAiAnalysis } from './routes/tracker.js';
import {
    handleAuditVerify,
    handleAuditVerifyPhoto,
    handleAuditCheckpoints,
    runDailyAuditCheckpoints
} from './routes/audit.js';
import { handleTenantManifest, handleTenantAppHtml } from './routes/tenantPwa.js';
export { TenantAuditSequencer } from './do/auditSequencer.js';

const DEFAULT_TIMEOUT_MS = 20000;
let roundRobinCursor = Math.floor(Math.random() * 100);

function getGasConfig(env) {
    const primary = String(env.GAS_PRIMARY_URL || '').trim();
    const rawNodes = String(env.GAS_NODES || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);

    const readNodes = rawNodes.length > 0 ? rawNodes : (primary ? [primary] : []);
    const writeNode = primary || readNodes[0] || '';
    return { writeNode, readNodes };
}

function buildTargetUrl(baseUrl, searchParams) {
    const url = new URL(baseUrl);
    if (searchParams) {
        for (const [key, value] of searchParams.entries()) {
            if (value !== undefined && value !== null && value !== '') {
                url.searchParams.set(key, String(value));
            }
        }
    }
    return url.toString();
}

async function fetchWithTimeout(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, {
            ...options,
            redirect: 'follow',
            signal: controller.signal
        });
    } finally {
        clearTimeout(timer);
    }
}

function isValidJsonPayload(text) {
    const trimmed = String(text || '').trim();
    return trimmed.startsWith('{') || trimmed.startsWith('[');
}

function isGasQuotaError(text) {
    const t = String(text || '');
    return t.includes('Service invoked too many times') ||
        t.includes('too many scripts running simultaneously') ||
        t.includes('Exceeded maximum execution time') ||
        t.includes('Service using too much computer time');
}


async function handleGroqAiAssist(payload, env) {
    const apiKey = String(env.GROQ_API_KEY || '').trim();
    if (!apiKey) {
        return jsonResponse({ status: 'Error', message: 'GROQ_API_KEY belum dikonfigurasi di Cloudflare environment.' }, 500, { 'Cache-Control': 'no-store' });
    }

    const description = String(payload.description || '').trim();
    if (description.length < 5) {
        return jsonResponse({ status: 'Error', message: 'Detail observasi minimal 5 karakter.' }, 400, { 'Cache-Control': 'no-store' });
    }

    const findingTypes = Array.isArray(payload.findingTypes) && payload.findingTypes.length
        ? payload.findingTypes
        : ['Unsafe Actions', 'Unsafe Conditions', 'Positive Observations'];
    const hazardTypes = Array.isArray(payload.hazardTypes) && payload.hazardTypes.length
        ? payload.hazardTypes
        : ['PPE', 'Working at Height', 'Electrical', 'Housekeeping', 'Others'];
    const severities = Array.isArray(payload.severities) && payload.severities.length
        ? payload.severities
        : ['Minor', 'Major', 'Serious', 'Positive Observation'];

    const systemPrompt = [
        'Anda adalah Senior HSE Expert & Master Workplace Hazard Observer yang kritis, tajam, dan on-point.',
        'Tugas Anda: menganalisis temuan observasi lapangan, memperbaiki tata bahasa/typo teks observasi, dan mengembalikan JSON valid dengan tepat 5 field:',
        '1. "refinedDescription": Perbaiki ejaan/typo, tanda baca, dan tata bahasa dari teks observasi asli agar rapi, jelas, profesional secara K3/HSE tanpa mengubah makna maupun bahasa aslinya (maksimal 480 karakter).',
        '2. "findingType": PILIH PERSIS salah satu dari daftar ini: ' + JSON.stringify(findingTypes),
        '3. "hazardType": PILIH PERSIS salah satu dari daftar ini: ' + JSON.stringify(hazardTypes),
        '4. "severity": PILIH PERSIS salah satu dari daftar ini: ' + JSON.stringify(severities),
        '5. "recommendationAction": Tuliskan rekomendasi tindakan perbaikan/pencegahan yang spesifik, teknis, kritis, dan langsung dapat dieksekusi di lapangan (maksimal 360 karakter, gunakan bahasa yang sama dengan deskripsi observasi).',
        'Aturan penilaian:',
        '- Jika observasi berupa perilaku/praktik aman atau apresiasi positif, pilih findingType yang mengandung Positive dan severity Positive Observation.',
        '- Bedakan Unsafe Actions (perilaku/kelalaian pekerja/APD/prosedur) vs Unsafe Conditions (kondisi fisik area/alat/housekeeping/proteksi).',
        '- Untuk severity: Serious (potensi fatalitas/cedera berat seperti kerja di ketinggian tanpa harness, listrik terbuka, confined space, lifting kritis), Major (potensi cedera sedang/LTI), Minor (potensi cedera ringan/housekeeping minor).'
    ].join('\n');

    const userPrompt = [
        payload.contractor ? `Contractor: ${payload.contractor}` : '',
        payload.location ? `Location: ${payload.location}` : '',
        `Observation Detail: ${description}`
    ].filter(Boolean).join('\n');

    try {
        const resp = await fetchWithTimeout(
            'https://api.groq.com/openai/v1/chat/completions',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`
                },
                body: JSON.stringify({
                    model: 'openai/gpt-oss-120b',
                    temperature: 0.2,
                    max_tokens: 600,
                    response_format: { type: 'json_object' },
                    messages: [
                        { role: 'system', content: systemPrompt },
                        { role: 'user', content: userPrompt }
                    ]
                })
            },
            20000
        );

        const data = await resp.json();
        if (!resp.ok) {
            return jsonResponse({ status: 'Error', message: (data && data.error && data.error.message) || 'Groq API error' }, resp.status || 502, { 'Cache-Control': 'no-store' });
        }

        const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        const parsed = JSON.parse(content || '{}');

        return jsonResponse({
            status: 'Success',
            result: {
                refinedDescription: String(parsed.refinedDescription || '').trim().slice(0, 500),
                findingType: String(parsed.findingType || '').trim(),
                hazardType: String(parsed.hazardType || '').trim(),
                severity: String(parsed.severity || '').trim(),
                recommendationAction: String(parsed.recommendationAction || '').trim().slice(0, 400)
            }
        }, 200, { 'Cache-Control': 'no-store' });
    } catch (err) {
        return jsonResponse({ status: 'Error', message: 'Gagal menghubungi Groq AI: ' + (err.message || err) }, 502, { 'Cache-Control': 'no-store' });
    }
}

async function handleApiGateway(request, env, ctx) {
    if (request.method === 'OPTIONS') {
        return handleOptions();
    }

    const reqUrl = new URL(request.url);
    const headerClientId = request.headers.get('X-Client-Id') || reqUrl.searchParams.get('client_id') || '';

    if (request.method === 'POST') {
        const rawBody = await request.text();
        let parsedBody = null;
        try {
            parsedBody = JSON.parse(rawBody || '{}');
        } catch (e) { }

        if (parsedBody && parsedBody.action === 'aiAssist') {
            let effectiveEnv = env;
            if (!env.GAS_PRIMARY_URL) {
                const auth = await authenticateRequest(request, env);
                if (auth.error) {
                    return jsonResponse({ status: 'Error', message: auth.error }, auth.status, { 'Cache-Control': 'no-store' });
                }
                const tenantKey = String(auth.tenant.groqApiKey || '').trim();
                const fallbackKey = auth.tenant.tier !== 'free' ? env.GROQ_API_KEY : '';
                effectiveEnv = { ...env, GROQ_API_KEY: tenantKey || fallbackKey };
            }
            return await handleGroqAiAssist(parsedBody.data || parsedBody, effectiveEnv);
        }

        if (parsedBody && parsedBody.action === 'login' && (parsedBody.client_id || headerClientId)) {
            return await handleLoginRequest(parsedBody, env, headerClientId);
        }

        if (/^Bearer\s+/i.test(request.headers.get('Authorization') || '')) {
            return await handleGatewayPost(request, parsedBody || {}, env);
        }

        const { writeNode } = getGasConfig(env);
        if (!writeNode) {
            return jsonResponse({
                status: 'Error',
                message: 'Gateway misconfigured: set GAS_PRIMARY_URL or gunakan client_id untuk mode REST API.'
            }, 500);
        }

        try {
            const resp = await fetchWithTimeout(
                writeNode,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                    body: rawBody || '{}'
                },
                25000
            );
            const text = await resp.text();
            if (!resp.ok || !isValidJsonPayload(text)) {
                return jsonResponse({ status: 'Error', message: 'Primary GAS node returned an invalid response.' }, 502, { 'Cache-Control': 'no-store' });
            }
            return jsonResponse(text, 200, { 'Cache-Control': 'no-store' });
        } catch (err) {
            return jsonResponse({ status: 'Error', message: 'Primary GAS timeout: ' + (err.message || err) }, 504, { 'Cache-Control': 'no-store' });
        }
    }

    if (request.method === 'GET' && /^Bearer\s+/i.test(request.headers.get('Authorization') || '')) {
        return handleGatewayGet(request, env, ctx);
    }

    const { writeNode, readNodes } = getGasConfig(env);
    if (!writeNode && readNodes.length === 0) {
        return jsonResponse({
            status: 'Error',
            message: 'Gateway misconfigured: set GAS_PRIMARY_URL (and optional GAS_NODES) in Cloudflare Worker environment variables.'
        }, 500);
    }

    if (request.method === 'GET') {
        const reqUrl = new URL(request.url);
        const params = reqUrl.searchParams;
        const action = params.get('action') || '';
        const force = params.get('force') || '';
        const isBypass = force === '1' || force === 'true' || action === 'getDetail';

        const cache = typeof caches !== 'undefined' ? caches.default : null;
        const cacheKey = new Request(reqUrl.toString(), { method: 'GET' });
        if (cache && !isBypass) {
            const cachedResp = await cache.match(cacheKey);
            if (cachedResp) return cachedResp;
        }

        const totalNodes = readNodes.length;
        const startIndex = roundRobinCursor % totalNodes;
        roundRobinCursor = (roundRobinCursor + 1) % 1000000;

        let lastError = 'All GAS read nodes failed';
        for (let attempt = 0; attempt < totalNodes; attempt++) {
            const nodeIndex = (startIndex + attempt) % totalNodes;
            const targetUrl = buildTargetUrl(readNodes[nodeIndex], params);
            try {
                const resp = await fetchWithTimeout(targetUrl, { method: 'GET' }, DEFAULT_TIMEOUT_MS);
                const text = await resp.text();

                if (!resp.ok || !isValidJsonPayload(text) || isGasQuotaError(text)) {
                    lastError = `Node ${nodeIndex + 1} invalid/quota response (HTTP ${resp.status})`;
                    continue;
                }

                const cacheControl = isBypass
                    ? 'public, max-age=0, s-maxage=5, stale-while-revalidate=30'
                    : 'public, max-age=0, s-maxage=30, stale-while-revalidate=300';

                const finalResp = jsonResponse(text, 200, {
                    'Cache-Control': cacheControl,
                    'Vary': 'Accept-Encoding',
                    'X-Gateway-Node': `node-${nodeIndex + 1}`
                });

                if (cache && !isBypass && ctx && ctx.waitUntil) {
                    ctx.waitUntil(cache.put(cacheKey, finalResp.clone()));
                }
                return finalResp;
            } catch (err) {
                lastError = `Node ${nodeIndex + 1} error: ${err.message || err}`;
            }
        }

        return jsonResponse({ status: 'Error', message: lastError }, 502, { 'Cache-Control': 'no-store' });
    }

    return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
}

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        if (url.pathname === '/api/login') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'POST') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            let body = {};
            try {
                body = JSON.parse((await request.text()) || '{}');
            } catch {
                return jsonResponse({ status: 'Error', message: 'JSON body tidak valid.' }, 400);
            }
            const headerClientId = request.headers.get('X-Client-Id') || url.searchParams.get('client_id') || '';
            return handleLoginRequest(body, env, headerClientId);
        }
        if (url.pathname === '/api/setup-db') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'POST') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            const adminKey = String(env.ADMIN_SECRET || env.JWT_SECRET || '').trim();
            const providedKey = String(request.headers.get('X-Admin-Key') || '').trim();
            if (!adminKey || providedKey !== adminKey) {
                return jsonResponse({ status: 'Error', message: 'Unauthorized' }, 401);
            }
            let body = {};
            try {
                body = JSON.parse((await request.text()) || '{}');
            } catch {
                return jsonResponse({ status: 'Error', message: 'JSON body tidak valid.' }, 400);
            }
            let targetSpreadsheetId = String(body.spreadsheetId || '').trim();
            if (!targetSpreadsheetId && body.client_id) {
                const { tenant, error, status } = await getTenant(env, body.client_id);
                if (error) return jsonResponse({ status: 'Error', message: error }, status);
                targetSpreadsheetId = tenant.spreadsheetId;
            }
            if (!targetSpreadsheetId) {
                return jsonResponse({ status: 'Error', message: 'spreadsheetId atau client_id wajib diisi.' }, 400);
            }
            try {
                const result = await ensureSpreadsheetStructure(env, targetSpreadsheetId);
                return jsonResponse({ status: 'Success', result }, 200, { 'Cache-Control': 'no-store' });
            } catch (err) {
                return jsonResponse({ status: 'Error', message: 'Gagal setup database: ' + (err.message || err) }, 502, { 'Cache-Control': 'no-store' });
            }
        }
        if (url.pathname === '/api/admin/invites') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method === 'GET') return handleListInvites(request, env);
            if (request.method === 'POST') return handleCreateInvite(request, env);
            return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
        }
        if (url.pathname === '/api/invites/check') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'GET') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            return handleCheckInvite(request, env);
        }
        if (url.pathname === '/api/tenant-admin/overview') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'GET') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            return handleTenantAdminOverview(request, env);
        }
        if (url.pathname === '/api/tenant-admin/users') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'POST') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            return handleTenantAdminSaveUsers(request, env);
        }
        if (url.pathname === '/api/tenant-admin/settings') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'POST') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            return handleTenantAdminSaveSettings(request, env);
        }
        if (url.pathname === '/api/audit/verify') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'GET') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            return handleAuditVerify(request, env);
        }
        if (url.pathname === '/api/audit/verify-photo') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'GET') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            return handleAuditVerifyPhoto(request, env);
        }
        if (url.pathname === '/api/audit/checkpoints') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'GET') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            return handleAuditCheckpoints(request, env);
        }
        if (url.pathname === '/api/provision') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'POST') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            return handleProvisionTenant(request, env);
        }
        if (url.pathname === '/api/provision-free') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'POST') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            return handleProvisionFreeGas(request, env);
        }
        if (url.pathname === '/api/img') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'GET') {
                return jsonResponse({ status: 'Error', message: 'Method not allowed' }, 405);
            }
            return handleImageProxy(request, env, ctx);
        }
        if (url.pathname === '/api/tracker-ai') {
            if (request.method === 'OPTIONS') return handleOptions();
            if (request.method !== 'POST') {
                return jsonResponse({ ok: false, error: 'Method not allowed' }, 405);
            }
            return handleTrackerAiAnalysis(request, env);
        }
        if (url.pathname === '/api/tracker') {
            if (request.method === 'OPTIONS') return handleOptions();
            const hasTenantContext = Boolean(
                url.searchParams.get('client') ||
                url.searchParams.get('client_id') ||
                request.headers.get('X-Client-Id') ||
                /^Bearer\s+/i.test(request.headers.get('Authorization') || '')
            );
            if (hasTenantContext) {
                return handleTrackerRequest(request, env, ctx);
            }
            const trackerUrl = String(env.TRACKER_GAS_URL || env.GAS_PRIMARY_URL || '').trim();
            if (!trackerUrl) {
                return jsonResponse({ status: 'Error', message: 'TRACKER_GAS_URL belum dikonfigurasi.' }, 500);
            }
            return handleApiGateway(request, { ...env, GAS_PRIMARY_URL: trackerUrl, GAS_NODES: trackerUrl }, ctx);
        }
        if (url.pathname === '/api/gateway' || url.pathname === '/api/data') {
            return handleApiGateway(request, env, ctx);
        }

        if (request.method === 'GET') {
            const manifestMatch = url.pathname.match(/^\/([a-z0-9_-]+)\/manifest\.webmanifest$/i);
            if (manifestMatch) {
                const { tenant } = await getTenant(env, manifestMatch[1]);
                if (tenant) return handleTenantManifest(tenant);
            }

            const trackerPathMatch = url.pathname.match(/^\/([a-z0-9_-]+)\/tracker$/i);
            if (trackerPathMatch) {
                const { tenant } = await getTenant(env, trackerPathMatch[1]);
                if (tenant) {
                    return Response.redirect(`${url.origin}/tracker?client=${encodeURIComponent(tenant.client_id)}`, 302);
                }
            }

            const slugMatch = url.pathname.match(/^\/([a-z0-9_-]+)\/?$/i);
            const reserved = new Set(['admin', 'tracker', 'api', 'icons', 'index', 'sw', 'manifest']);
            if (slugMatch && !reserved.has(slugMatch[1].toLowerCase())) {
                const { tenant } = await getTenant(env, slugMatch[1]);
                if (tenant) {
                    return handleTenantAppHtml(request, env, tenant);
                }
            }
        }

        return env.ASSETS.fetch(request);
    },
    async scheduled(event, env, ctx) {
        ctx.waitUntil(runDailyAuditCheckpoints(env));
    }
};

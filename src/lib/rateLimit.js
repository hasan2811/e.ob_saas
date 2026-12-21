/**
 * Simple KV-backed IP rate limiter to prevent brute-force attacks on license keys & free provisioning.
 */
export function getClientIp(request) {
    const cfIp = request.headers.get('CF-Connecting-IP');
    if (cfIp) return cfIp.trim();
    const xff = request.headers.get('X-Forwarded-For');
    if (xff) return xff.split(',')[0].trim();
    return 'local';
}

export async function checkRateLimit(request, env, scope, maxHits, windowSeconds) {
    if (!env.KV_IAPPS) return { allowed: true, remaining: maxHits };
    const ip = getClientIp(request);
    const key = `rl:${scope}:${ip}`;

    let current = 0;
    try {
        const raw = await env.KV_IAPPS.get(key);
        if (raw) current = Number(raw) || 0;
    } catch { }

    if (current >= maxHits) {
        return {
            allowed: false,
            remaining: 0,
            message: `Terlalu banyak percobaan dari IP Anda. Silakan coba lagi dalam ${Math.ceil(windowSeconds / 60)} menit.`
        };
    }

    try {
        await env.KV_IAPPS.put(key, String(current + 1), { expirationTtl: Math.max(60, windowSeconds) });
    } catch { }

    return { allowed: true, remaining: Math.max(0, maxHits - (current + 1)) };
}

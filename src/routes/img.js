import { fetchDriveImage } from '../lib/driveClient.js';

/**
 * Handles GET /api/img?id=<FILE_ID> as a caching, firewall-friendly proxy for private Drive photos.
 */
export async function handleImageProxy(request, env, ctx) {
    const url = new URL(request.url);
    const fileId = String(url.searchParams.get('id') || '').trim();

    if (!/^[A-Za-z0-9_-]{10,128}$/.test(fileId)) {
        return new Response('Invalid file ID', { status: 400 });
    }

    const cache = typeof caches !== 'undefined' ? caches.default : null;
    const cacheKey = new Request(`https://cache.internal/v1/img/${encodeURIComponent(fileId)}`, { method: 'GET' });
    if (cache) {
        const cached = await cache.match(cacheKey);
        if (cached) return cached;
    }

    try {
        const driveResp = await fetchDriveImage(env, fileId);
        if (!driveResp || !driveResp.ok) {
            const status = driveResp ? driveResp.status : 400;
            return new Response('Image not found', { status: status === 404 ? 404 : 502 });
        }

        const contentType = driveResp.headers.get('Content-Type') || 'image/jpeg';
        const imgResp = new Response(driveResp.body, {
            status: 200,
            headers: {
                'Content-Type': contentType,
                'Cache-Control': 'public, max-age=86400',
                'Access-Control-Allow-Origin': '*'
            }
        });

        if (cache && ctx && ctx.waitUntil) {
            ctx.waitUntil(cache.put(cacheKey, imgResp.clone()));
        }
        return imgResp;
    } catch {
        return new Response('Failed to load image', { status: 502 });
    }
}

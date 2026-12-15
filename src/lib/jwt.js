const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64UrlEncode(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str) {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

async function importHmacKey(secret) {
    return crypto.subtle.importKey(
        'raw',
        encoder.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign', 'verify']
    );
}

/**
 * Signs a JWT payload using HMAC-SHA256 via Web Crypto API.
 */
export async function signJwt(payload, secret, ttlSeconds = 86400) {
    if (!secret || secret.length < 16) {
        throw new Error('JWT_SECRET belum dikonfigurasi atau terlalu pendek.');
    }
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'HS256', typ: 'JWT' };
    const fullPayload = { ...payload, iat: now, exp: now + ttlSeconds };

    const headerPart = base64UrlEncode(encoder.encode(JSON.stringify(header)));
    const payloadPart = base64UrlEncode(encoder.encode(JSON.stringify(fullPayload)));
    const signingInput = `${headerPart}.${payloadPart}`;

    const key = await importHmacKey(secret);
    const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(signingInput));
    const sigPart = base64UrlEncode(new Uint8Array(sigBuffer));

    return `${signingInput}.${sigPart}`;
}

/**
 * Verifies an HMAC-SHA256 JWT and returns its decoded payload, or null if invalid/expired.
 */
export async function verifyJwt(token, secret) {
    if (!token || !secret) return null;
    const parts = String(token).trim().split('.');
    if (parts.length !== 3) return null;

    const [headerPart, payloadPart, sigPart] = parts;
    const signingInput = `${headerPart}.${payloadPart}`;

    try {
        const key = await importHmacKey(secret);
        const sigBytes = base64UrlDecode(sigPart);
        const valid = await crypto.subtle.verify('HMAC', key, sigBytes, encoder.encode(signingInput));
        if (!valid) return null;

        const payload = JSON.parse(decoder.decode(base64UrlDecode(payloadPart)));
        const now = Math.floor(Date.now() / 1000);
        if (payload.exp && now >= Number(payload.exp)) {
            return null;
        }
        return payload;
    } catch {
        return null;
    }
}

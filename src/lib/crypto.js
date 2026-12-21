const encoder = new TextEncoder();
const decoder = new TextDecoder();
const ENC_PREFIX = 'enc:v1:';

function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
}

function base64ToBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
}

async function deriveAesKey(env) {
    const masterSecret = String(env.AUDIT_SECRET_KEY || env.JWT_SECRET || '').trim();
    if (!masterSecret) {
        throw new Error('Master encryption secret missing.');
    }
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(masterSecret));
    return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/**
 * Encrypts a sensitive string using AES-256-GCM (`enc:v1:<iv_b64>:<cipher_b64>`).
 */
export async function encryptSecret(plaintext, env) {
    const clean = String(plaintext || '').trim();
    if (!clean) return '';
    if (clean.startsWith(ENC_PREFIX)) return clean;

    const key = await deriveAesKey(env);
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(clean));
    return `${ENC_PREFIX}${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(cipherBuf))}`;
}

/**
 * Decrypts an `enc:v1:...` secret, or returns plaintext unchanged for backward compatibility.
 */
export async function decryptSecret(stored, env) {
    const clean = String(stored || '').trim();
    if (!clean) return '';
    if (!clean.startsWith(ENC_PREFIX)) return clean;

    const parts = clean.slice(ENC_PREFIX.length).split(':');
    if (parts.length !== 2) return '';

    const key = await deriveAesKey(env);
    const iv = base64ToBytes(parts[0]);
    const cipherBytes = base64ToBytes(parts[1]);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipherBytes);
    return decoder.decode(plainBuf);
}

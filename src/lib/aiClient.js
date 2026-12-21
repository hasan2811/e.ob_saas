import { decryptSecret } from './crypto.js';

export const SUPPORTED_AI_PROVIDERS = ['groq', 'gemini', 'openai'];

export function inferAiProvider(rawProvider, apiKey) {
    const p = String(rawProvider || '').trim().toLowerCase();
    if (SUPPORTED_AI_PROVIDERS.includes(p)) return p;
    const k = String(apiKey || '').trim();
    if (k.startsWith('AIza')) return 'gemini';
    if (k.startsWith('gsk_')) return 'groq';
    if (k.startsWith('sk-')) return 'openai';
    return 'groq';
}

export async function resolveTenantAiConfig(tenant, env) {
    const rawStored = String((tenant && (tenant.aiApiKey || tenant.groqApiKey)) || '').trim();
    if (rawStored) {
        const decrypted = await decryptSecret(rawStored, env);
        return {
            provider: inferAiProvider(tenant && tenant.aiProvider, decrypted),
            apiKey: decrypted,
            isByo: true
        };
    }
    const fallbackKey = tenant && tenant.tier === 'free' ? '' : String((env && env.GROQ_API_KEY) || '').trim();
    return {
        provider: 'groq',
        apiKey: fallbackKey,
        isByo: false
    };
}

/**
 * Calls Groq, Google Gemini, or OpenAI and returns a parsed JSON object.
 */
export async function callAiJson({ provider, apiKey, systemPrompt, userPrompt, temperature = 0.2, maxTokens = 800, timeoutMs = 20000 }) {
    const cleanProvider = inferAiProvider(provider, apiKey);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        if (cleanProvider === 'gemini') {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
            const resp = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    systemInstruction: { parts: [{ text: systemPrompt }] },
                    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
                    generationConfig: {
                        temperature,
                        maxOutputTokens: maxTokens,
                        responseMimeType: 'application/json'
                    }
                })
            });
            const data = await resp.json();
            if (!resp.ok) {
                const msg = (data && data.error && data.error.message) || `Gemini API HTTP ${resp.status}`;
                throw new Error(msg);
            }
            const text = data && data.candidates && data.candidates[0] && data.candidates[0].content &&
                data.candidates[0].content.parts && data.candidates[0].content.parts[0] &&
                data.candidates[0].content.parts[0].text;
            return JSON.parse(text || '{}');
        }

        const isOpenAi = cleanProvider === 'openai';
        const endpoint = isOpenAi
            ? 'https://api.openai.com/v1/chat/completions'
            : 'https://api.groq.com/openai/v1/chat/completions';
        const model = isOpenAi ? 'gpt-4o-mini' : 'openai/gpt-oss-120b';

        const resp = await fetch(endpoint, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${apiKey}`
            },
            signal: controller.signal,
            body: JSON.stringify({
                model,
                temperature,
                max_tokens: maxTokens,
                response_format: { type: 'json_object' },
                messages: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ]
            })
        });
        const data = await resp.json();
        if (!resp.ok) {
            const msg = (data && data.error && data.error.message) || `${cleanProvider.toUpperCase()} API HTTP ${resp.status}`;
            throw new Error(msg);
        }
        const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        return JSON.parse(content || '{}');
    } finally {
        clearTimeout(timer);
    }
}

// api/proxy/[...path].ts
import type { VercelRequest, VercelResponse } from '@vercel/node';

const LOYVERSE_BASE = 'https://api.loyverse.com/v1.0';

// عدّل إلى دومين واجهتك الحقيقي:
const ALLOWED_ORIGINS = [
  'https://https://loyverse-pos-git-main-wranch12s-projects.vercel.app/', // ضع رابط تطبيقك على Vercel
  'http://localhost:5173',            // أثناء التطوير (اختياري)
];

function pickOrigin(req: VercelRequest) {
  const origin = (req.headers.origin as string) || '';
  return ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const origin = pickOrigin(req);

  // Preflight
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    res.status(204).end();
    return;
  }

  const parts = Array.isArray(req.query.path) ? req.query.path : [req.query.path].filter(Boolean);
  const path = parts.length ? parts.join('/') : '';
  const query = req.url && req.url.includes('?') ? `?${req.url.split('?')[1]}` : '';
  const target = `${LOYVERSE_BASE}/${path}${query}`;

  const token = process.env.LOYVERSE_TOKEN;
  if (!token) {
    res.status(500).json({ error: 'LOYVERSE_TOKEN is not set on the server.' });
    return;
  }

  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    let body: string | undefined;

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
      body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    }

    const upstream = await fetch(target, { method: req.method, headers, body });
    const text = await upstream.text();
    const contentType = upstream.headers.get('content-type') || 'application/json; charset=utf-8';

    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Content-Type', contentType);
    res.status(upstream.status).send(text);
  } catch (e: any) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.status(502).json({ error: 'Proxy fetch failed', details: String(e?.message || e) });
  }
}

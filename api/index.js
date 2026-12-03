import handleRequest from '../server.js';

export default async function handler(req, res) {
  if (req.url && req.url.startsWith('/api/ping')) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      ok: true,
      url: req.url,
      node: process.version,
      vercel: Boolean(process.env.VERCEL),
      hasTursoUrl: Boolean((process.env.TURSO_DATABASE_URL || '').trim()),
      hasTursoToken: Boolean((process.env.TURSO_AUTH_TOKEN || '').trim())
    }));
    return;
  }

  try {
    return await handleRequest(req, res);
  } catch (error) {
    console.error('[Vercel API Error]', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        error: error?.message || 'Erro interno na API.',
        code: error?.code || 'FUNCTION_ERROR'
      }));
    }
  }
}

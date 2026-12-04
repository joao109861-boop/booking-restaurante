let cachedHandler = null;

export default async function handler(req, res) {
  try {
    if (req.url && req.url.startsWith('/api/ping')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: true,
        url: req.url,
        node: process.version,
        vercel: Boolean(process.env.VERCEL),
        lambda: Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME),
        hasTursoUrl: Boolean((process.env.TURSO_DATABASE_URL || '').trim()),
        hasTursoToken: Boolean((process.env.TURSO_AUTH_TOKEN || '').trim())
      }));
      return;
    }

    if (!cachedHandler) {
      const mod = await import('../server.js');
      cachedHandler = mod.default;
    }
    return await cachedHandler(req, res);
  } catch (error) {
    console.error('[Vercel API Error]', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        error: error?.message || 'Erro interno na API.',
        code: error?.code || 'FUNCTION_ERROR',
        stack: String(error?.stack || '').split('\n').slice(0, 6)
      }));
    }
  }
}

export const config = {
  api: {
    bodyParser: false
  }
};

export default async function handler(req, res) {
  try {
    const mod = await import('../server.js');
    return await mod.default(req, res);
  } catch (error) {
    console.error('[Vercel API Error]', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        error: error?.message || 'Erro interno ao iniciar API.',
        code: error?.code || 'FUNCTION_ERROR'
      }));
    }
  }
}

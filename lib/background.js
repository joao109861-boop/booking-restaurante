/**
 * Executa tarefas não-críticas (BI, notificações, pontos, métricas) fora do caminho da resposta HTTP.
 *
 * - Na Vercel: usa waitUntil (@vercel/functions) para a função continuar viva após responder.
 * - Local/testes: executa de forma síncrona (determinismo dos testes automatizados).
 */
let cachedWaitUntil = null;
let waitUntilLoaded = false;

async function loadWaitUntil() {
  if (waitUntilLoaded) return cachedWaitUntil;
  waitUntilLoaded = true;
  try {
    const mod = await import('@vercel/functions');
    if (typeof mod?.waitUntil === 'function') cachedWaitUntil = mod.waitUntil;
  } catch {
    cachedWaitUntil = null;
  }
  return cachedWaitUntil;
}

export async function runInBackground(label, ...tasks) {
  const fns = tasks.flat().filter(fn => typeof fn === 'function');
  if (!fns.length) return;
  const runAll = () => Promise.allSettled(fns.map(fn => Promise.resolve().then(fn))).then(results => {
    for (const r of results) {
      if (r.status === 'rejected') console.warn(`[bg:${label}]`, r.reason?.message || r.reason);
    }
  });

  if (!process.env.VERCEL) {
    await runAll();
    return;
  }
  const waitUntil = await loadWaitUntil();
  if (waitUntil) {
    waitUntil(runAll());
  } else {
    await runAll();
  }
}

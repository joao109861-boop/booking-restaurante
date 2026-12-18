import { defaultEveAuth, eveChannel } from "eve/channels/eve";
import {
  localDev,
  none,
  TooManyRequestsError,
  vercelOidc,
} from "eve/channels/auth";

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_MESSAGES = 20;
const rateBuckets = new Map<string, number[]>();

function isRateLimited(callerKey: string): boolean {
  const now = Date.now();
  const recent = (rateBuckets.get(callerKey) || []).filter(
    (ts) => now - ts < RATE_WINDOW_MS,
  );
  if (recent.length >= RATE_MAX_MESSAGES) {
    rateBuckets.set(callerKey, recent);
    return true;
  }
  recent.push(now);
  rateBuckets.set(callerKey, recent);

  if (rateBuckets.size > 500) {
    for (const [k, list] of rateBuckets.entries()) {
      if (!list.some((ts) => now - ts < RATE_WINDOW_MS)) {
        rateBuckets.delete(k);
      }
    }
  }
  return false;
}

export default eveChannel({
  auth: [
    // Permite chamadas autenticadas entre CLI/deployments Vercel.
    vercelOidc(),
    // Aberto em localhost durante `eve dev`.
    localDev(),
    // Permite acesso do Chat Web público no navegador (mantendo /eve/v1/info restrito).
    none(),
  ],
  cors: true,
  onMessage(ctx) {
    const auth = defaultEveAuth(ctx);
    const eveMeta = ctx.eve as unknown as Record<string, unknown>;
    const callerObj = (eveMeta?.caller ?? {}) as Record<string, unknown>;
    const reqHeaders = (eveMeta?.headers ?? {}) as Record<string, unknown>;
    const forwardedIp =
      typeof reqHeaders["x-forwarded-for"] === "string"
        ? reqHeaders["x-forwarded-for"].split(",")[0]?.trim()
        : typeof reqHeaders["x-real-ip"] === "string"
          ? reqHeaders["x-real-ip"]
          : "";
    const principalKey = String(callerObj.principalId ?? "anonymous");
    const bucketKey = forwardedIp
      ? `${principalKey}:${forwardedIp}`
      : principalKey;

    if (isRateLimited(bucketKey)) {
      throw new TooManyRequestsError({ retryAfter: 60 });
    }
    return { auth };
  },
});

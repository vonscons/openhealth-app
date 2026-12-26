// The agent for the public site, as one web handler. api/*.js pass every request here.
// Without a shared session store it refuses to analyze, because Stop Access could then miss another instance.
import { canonicalBytes } from "../core/index.js";
import { askClaude } from "./hosted-model.mjs";
import { createService, errorAnswer, HttpError } from "./service.mjs";
import { redisStore, StoreError } from "./store.mjs";

const MAX_BYTES = 100_000; // the sample packet has 18,000
const MODEL_CALLS_PER_DAY = 200;
const SESSIONS_PER_DAY = 5_000;
const POLL_MS = 1_000;

/** The names Vercel sets for an Upstash database, then the names Upstash itself uses. */
const storeFrom = (env, sessionsPerDay) => {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL, token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? redisStore({ url, token, sessionsPerDay }) : null;
};
/** A typing mistake must not lift the limit. */
const dailyLimit = (env) => (/^\d+$/.test(env.MODEL_CALLS_PER_DAY ?? "") ? Number(env.MODEL_CALLS_PER_DAY) : MODEL_CALLS_PER_DAY);

/** Any error here makes the fixed rules write the report. */
const limitedModel = (env, store) => async (system, prompt, signal) => {
  if (!env.ANTHROPIC_API_KEY) throw new Error("No online model is set up");
  if (await store.countModelCall() > dailyLimit(env)) throw new Error("The daily limit is reached");
  return askClaude(env.ANTHROPIC_API_KEY, system, prompt, signal);
};

export function createHostedAgent(env, { sessionsPerDay = SESSIONS_PER_DAY, store = storeFrom(env, sessionsPerDay), ask = store && limitedModel(env, store), pollMs = POLL_MS } = {}) {
  const handle = store && createService({ ask, store, maxBytes: MAX_BYTES, pollMs });
  const reply = (status, body) => new Response(canonicalBytes(body), {
    status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });

  return async function fetch(request) {
    try {
      const path = new URL(request.url).pathname.replace(/^\/api(?=\/)/, "");
      if (!store) throw new StoreError();
      if (request.method === "GET" && path === "/health") {
        // The page asks before it sends, so a packet never leaves for an agent that can't be stopped or takes no more today.
        if (!await store.isReady()) throw new HttpError(503, "The daily session limit is reached");
        return reply(200, { ok: true });
      }
      // Browsers name the calling page on every POST. Only the page on this same address may call.
      // Vercel builds request.url from the scheme and host the browser used (x-forwarded-proto and x-forwarded-host).
      if (request.headers.get("origin") !== new URL(request.url).origin) throw new HttpError(403, "Origin refused");
      const { chat, ...answer } = await handle({
        method: request.method, path, contentType: request.headers.get("content-type"),
        sessionId: request.headers.get("x-session-id"), body: request.body, signal: request.signal,
      });
      // `chat` stays here. It holds the model's raw words, which would let strangers use the key for their own questions.
      return reply(200, answer);
    } catch (e) {
      // Only the kind of error. A message could quote a packet.
      if (!(e instanceof HttpError)) console.error(`Agent error: ${e.name}`);
      return reply(...errorAnswer(e));
    }
  };
}

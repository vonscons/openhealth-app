// Which session IDs were used or revoked. Nothing else is kept: no packet, no report, no address.
// Both stores answer the same calls:
//   read(id)              null, "used" or the time of revocation
//   claim(id)             null when this caller got the session, else what read() gives, or "full". Atomic
//   finish(id)            null when the report may go out, else the time of revocation. Atomic
//   revoke(id, at, open)  the first time of revocation, or "full". `open`: this instance is working on the session
//   isFull(pending)       true when no new session fits
// Session IDs never expire. If one did, a revoked session could be used again.

/** For the agent on one computer. A restart forgets everything. */
export function memoryStore(maxSessions) {
  const sessions = new Map();
  const revokedAt = (id) => (sessions.get(id) === "used" ? null : sessions.get(id) ?? null);
  return {
    read: async (id) => sessions.get(id) ?? null,
    async claim(id) {
      const state = sessions.get(id) ?? null;
      if (!state) sessions.set(id, "used");
      return state;
    },
    finish: async (id) => revokedAt(id),
    async revoke(id, at, open) {
      const time = revokedAt(id) ?? at;
      // When full, an unknown ID needs no entry, because every unknown ID is refused. One that is running still gets it.
      if (sessions.has(id) || open || sessions.size < maxSessions) sessions.set(id, time);
      return time;
    },
    isFull: (pending) => sessions.size + pending >= maxSessions,
  };
}

export class StoreError extends Error {
  constructor(cause) { super("The session list cannot be reached", { cause }); this.name = "StoreError"; }
}

// Redis runs each script as one step. Upstash may answer a plain read from a copy that is a moment behind,
// so claim, finish and revoke always write: writes go to the primary, and there a revocation can't be missed.
// Strangers can invent IDs, and IDs are kept for good. So each day only ARGV[1] new ones are written, counted in KEYS[2].
// An ID that is already there never meets that limit: whoever sent a packet can always revoke it.
const NEW_ID = "if (tonumber(redis.call('GET', KEYS[2])) or 0) >= tonumber(ARGV[1]) then return 'full' end if redis.call('INCR', KEYS[2]) == 1 then redis.call('EXPIRE', KEYS[2], 172800) end";
export const SCRIPTS = {
  claim: `local s = redis.call('GET', KEYS[1]) if s then return s end ${NEW_ID} redis.call('SET', KEYS[1], 'used') return false`,
  finish: "local s = redis.call('GET', KEYS[1]) if s == 'used' or s == 'done' then redis.call('SET', KEYS[1], 'done') return false end return s or 'unknown'",
  revoke: `local s = redis.call('GET', KEYS[1]) if s and s ~= 'used' and s ~= 'done' then return s end if not s then ${NEW_ID} end redis.call('SET', KEYS[1], ARGV[2]) return ARGV[2]`,
  count: "local n = redis.call('INCR', KEYS[1]) if n == 1 then redis.call('EXPIRE', KEYS[1], 172800) end return n",
};
const TIMEOUT_MS = 3_000;

/** For many server instances: Upstash Redis over its REST address. Any trouble is a StoreError, so the callers refuse. */
export function redisStore({ url, token, sessionsPerDay }) {
  async function command(...args) {
    try {
      const response = await fetch(url, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(args), signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error",
      });
      const { result, error } = await response.json();
      if (!response.ok || error !== undefined || result === undefined) throw new Error(`Status ${response.status}`);
      return result;
    } catch (cause) { throw new StoreError(cause); }
  }
  const run = (name, keys, ...args) => command("EVAL", SCRIPTS[name], String(keys.length), ...keys, ...args);
  const session = (id) => `openhealth:session:${id}`;
  const today = (what) => `openhealth:${what}:${new Date().toISOString().slice(0, 10)}`; // by UTC date
  const plain = (state) => (state === "done" ? "used" : state);
  return {
    read: async (id) => plain(await command("GET", session(id))),
    claim: async (id) => plain(await run("claim", [session(id), today("new")], String(sessionsPerDay))),
    finish: (id) => run("finish", [session(id)]),
    revoke: (id, at) => run("revoke", [session(id), today("new")], String(sessionsPerDay), at),
    isFull: () => false, // claim() decides
    /** True while the store answers and takes new sessions today. */
    isReady: async () => Number(await command("GET", today("new"))) < sessionsPerDay,
    /** Counts one question to the model and returns how many there were today. */
    countModelCall: () => run("count", [today("model")]),
  };
}

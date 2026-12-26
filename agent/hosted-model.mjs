// Asks Claude through the official API. Only the hosted agent uses this. The key stays on the server.
const MODEL = "claude-haiku-5-5";
const TIMEOUT_MS = 40_000; // two questions must fit into the function's time, see vercel.json
const MAX_TOKENS = 4_000; // six short sentences need far less

/** Resolves {model, text}, like askModel in model.mjs. */
export async function askClaude(apiKey, system, prompt, signal) {
  const { default: Anthropic } = await import("@anthropic-ai/sdk"); // loaded on first use, so /health stays quick
  const client = new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: 0, logLevel: "off" });
  const reply = await client.messages.create({
    model: MODEL, max_tokens: MAX_TOKENS, system, messages: [{ role: "user", content: prompt }], output_config: { effort: "low" },
  }, { signal });
  if (reply.stop_reason !== "end_turn") throw new Error(`The model stopped early: ${reply.stop_reason}`);
  return { model: reply.model, text: reply.content.filter((block) => block.type === "text").map((block) => block.text).join("") };
}

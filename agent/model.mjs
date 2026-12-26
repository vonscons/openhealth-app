// Asks the locally installed model program for prose. No tools, an empty working folder, the prompt on stdin.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PROGRAM = process.env.MODEL_PROGRAM || "claude";
const TIMEOUT_MS = 60_000;
const ARGS = ["-p", "--model", "haiku", "--safe-mode", "--tools", "", "--strict-mcp-config", "--disable-slash-commands",
  "--no-session-persistence", "--output-format", "json", "--system-prompt"];

/** Resolves {model, text}. Rejects if the program is missing, fails, times out or does not name its model. */
export async function askModel(system, prompt, signal) {
  const cwd = await mkdtemp(join(tmpdir(), "openhealth-agent-"));
  try {
    const out = await new Promise((resolve, reject) => {
      const child = spawn(PROGRAM, [...ARGS, system], { cwd, signal, timeout: TIMEOUT_MS, stdio: ["pipe", "pipe", "ignore"] });
      const chunks = [];
      child.stdout.on("data", (c) => chunks.push(c));
      child.stdin.on("error", () => {}); // an early exit is reported by "close" or "error" below
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(Buffer.concat(chunks).toString("utf8")) : reject(new Error(`Model program ended with code ${code}`))));
      child.stdin.end(prompt);
    });
    const reply = JSON.parse(out);
    const models = Object.keys(reply.modelUsage ?? {});
    if (reply.is_error || typeof reply.result !== "string" || !models.length) throw new Error("Model program returned no usable answer");
    return { model: models.join("+"), text: reply.result };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

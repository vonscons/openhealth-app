// A local copy of Gnosis for demos and tests. Nothing here can reach real Gnosis with a transaction.
//
// Anvil's own fork mode stops working the moment the internet drops. So this copies the state of the real Kleros
// contract once, then runs a chain that needs no network at all.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { createTestClient, defineChain, encodeAbiParameters, formatEther, http, keccak256, parseAbi, parseEther, publicActions, toHex, walletActions } from "viem";

export const path = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
export const KLEROS = "0x9C1dA9A04925bDfDedf0f6421bC7EEa8305F9002";
export const KLEROS_CODE = "0x87e1bfeb31ac4fa857a08471847122ec338f3cf2"; // the version both contracts were tested with
const IMPLEMENTATION_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
export const COURT = 21n;
export const FEES = { 1: parseEther("0.75"), 3: parseEther("2.25") };
/// Not Gnosis's 100, so a signature made in the demo is worthless on real Gnosis.
export const CHAIN_ID = 31337;
export const PORT = 8545;
const STATE = path("build/fork-state.json");
const klerosAbi = parseAbi(["function arbitrationCost(bytes) view returns (uint256)", "function createDispute(uint256, bytes) payable returns (uint256)"]);

export const extraData = (jurors) => encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [COURT, BigInt(jurors)]);
export const artifact = (name) => {
  const { abi, bytecode } = JSON.parse(readFileSync(path(`out/${name}.sol/${name}.json`)));
  return { abi, bytecode: bytecode.object };
};
/// Changes when a contract changes, so the page can tell that a test result is out of date.
export function contractsHash() {
  const hash = createHash("sha256");
  for (const f of readdirSync(path("contracts")).sort()) hash.update(f).update(readFileSync(path(`contracts/${f}`)));
  return hash.digest("hex");
}

export function client(port = PORT) {
  const url = `http://127.0.0.1:${port}`;
  const chain = defineChain({ id: CHAIN_ID, name: "OpenHealth local", nativeCurrency: { name: "Test xDAI", symbol: "xDAI", decimals: 18 }, rpcUrls: { default: { http: [url] } } });
  return createTestClient({ chain, mode: "anvil", pollingInterval: 100, transport: http(url, { timeout: 60_000, retryCount: 0 }) }).extend(publicActions).extend(walletActions);
}

/// Starts the real program, not the npm wrapper, so that stopping it stops everything it started.
export async function startAnvil(args, port = PORT) {
  const folder = path("node_modules/@foundry-rs/");
  const found = readdirSync(folder).filter((d) => d.startsWith("anvil-")).map((d) => `${folder}${d}/bin/anvil`).find(existsSync);
  if (!found) throw new Error("Anvil is not installed. Run: npm install");
  const c = client(port);
  if (await c.getChainId().then(() => true, () => false)) throw new Error(`Port ${port} is already in use. Stop the program that uses it, then try again.`);
  const child = spawn(found, ["--host", "127.0.0.1", "--port", String(port), "--chain-id", String(CHAIN_ID), "--accounts", "0", "--quiet", ...args], { stdio: ["ignore", "ignore", "pipe"] });
  let errors = "";
  child.stderr.on("data", (d) => { errors = (errors + d).slice(-2000); });
  const stop = () => child.kill();
  process.once("exit", stop); // also when this program is stopped halfway
  const ended = new Promise((done) => child.once("exit", () => { process.off("exit", stop); done(); }));
  for (let i = 0; ; i++) {
    if (child.exitCode !== null || child.signalCode) throw new Error(`The local chain stopped: ${errors.trim() || "no reason given"}`);
    if (await c.getChainId().then((id) => id === CHAIN_ID, () => false) && child.exitCode === null) break;
    if (i > 150) { stop(); throw new Error("The local chain did not start in time"); }
    await new Promise((r) => setTimeout(r, 200));
  }
  return { c, stop, ended, child };
}

export async function mined(c, hash) {
  const receipt = await c.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Transaction ${hash} failed on the local chain`);
  return receipt;
}
/// An address made up for this run, which the local chain lets us use without any key.
export async function standIn(c, xdai = "100") {
  const address = `0x${keccak256(toHex(crypto.getRandomValues(new Uint8Array(32)))).slice(26)}`;
  await c.setBalance({ address, value: parseEther(xdai) });
  await c.impersonateAccount({ address });
  return address;
}

export async function assertCourt(c, jurors) {
  const slot = await c.getStorageAt({ address: KLEROS, slot: IMPLEMENTATION_SLOT });
  if (!slot?.toLowerCase().endsWith(KLEROS_CODE.slice(2))) throw new Error("The Kleros contract runs another version than the one these contracts were tested with");
  const cost = await c.readContract({ address: KLEROS, abi: klerosAbi, functionName: "arbitrationCost", args: [extraData(jurors)] });
  if (cost !== FEES[jurors]) throw new Error(`Kleros asks ${formatEther(cost)} xDAI for ${jurors} juror(s) in court ${COURT}. Expected exactly ${formatEther(FEES[jurors])}.`);
  return cost;
}

/// Copies what the real Kleros contract needs to take a dispute, and saves it.
export async function copyGnosis(rpc) {
  const upstream = createTestClient({ mode: "anvil", transport: http(rpc, { timeout: 15_000 }) }).extend(publicActions);
  const id = await upstream.getChainId();
  if (id !== 100) throw new Error(`${new URL(rpc).host} is chain ${id}, not Gnosis`);
  const port = PORT + 1;
  const { c, stop, ended } = await startAnvil(["--fork-url", rpc], port);
  try {
    const block = await c.getBlock();
    const before = await c.snapshot();
    for (const jurors of [1, 3]) {
      const fee = await assertCourt(c, jurors);
      const account = await standIn(c);
      await mined(c, await c.writeContract({ account, address: KLEROS, abi: klerosAbi, functionName: "createDispute", args: [2n, extraData(jurors)], value: fee }));
    }
    const dump = async () => JSON.parse(gunzipSync(Buffer.from((await c.request({ method: "anvil_dumpState" })).slice(2), "hex")));
    const touched = (await dump()).accounts; // which accounts and slots a dispute reads or writes
    await c.revert({ id: before });
    const accounts = {};
    for (const [address, { storage }] of Object.entries(touched)) {
      const [code = "0x", balance, nonce] = await Promise.all([c.getCode({ address }), c.getBalance({ address }), c.getTransactionCount({ address })]);
      if (code === "0x") continue; // the made-up wallets
      accounts[address] = { nonce, balance: toHex(balance), code, storage: {} };
      await Promise.all(Object.keys(storage).map(async (slot) => { accounts[address].storage[slot] = await c.getStorageAt({ address, slot }); }));
    }
    await c.mine({ blocks: 1 });
    const state = { ...(await dump()), accounts };
    mkdirSync(path("build"), { recursive: true });
    const saved = { copiedAt: new Date().toISOString(), gnosisBlock: String(block.number), state };
    writeFileSync(`${STATE}.new`, JSON.stringify(saved));
    renameSync(`${STATE}.new`, STATE); // never leaves half a file behind
  } finally { stop(); await ended; }
}
export function savedCopy() {
  try { const { copiedAt, gnosisBlock } = JSON.parse(readFileSync(STATE)); return { copiedAt, gnosisBlock }; } catch { return null; }
}
export const savedState = () => JSON.parse(readFileSync(STATE)).state;

/// The chain the demo runs on. It never contacts the internet.
export async function startLocal(port = PORT) {
  const file = path(`build/fork-start-${port}.json`);
  writeFileSync(file, JSON.stringify(savedState()));
  try {
    const local = await startAnvil(["--load-state", file, "--block-time", "5", "--mixed-mining"], port);
    await local.c.mine({ blocks: 1 });
    return local;
  } finally { rmSync(file, { force: true }); }
}

/// Puts both contracts on the local chain, against the copied Kleros contract.
export async function deployBoth(c, { patient, agent, jurors }) {
  const fee = await assertCourt(c, jurors);
  const account = await standIn(c);
  const deploy = async (name, args) => (await mined(c, await c.deployContract({ account, ...artifact(name), args }))).contractAddress;
  const promise = await deploy("HealthPromise", [KLEROS, extraData(jurors), "local demo: case/metaevidence.json", patient, agent]);
  const leak = await deploy("OpenHealthLeakageCourt", [KLEROS, extraData(jurors), "local demo: case/leakage-metaevidence.json", fee]);
  await c.stopImpersonatingAccount({ address: account });
  return { promise, leak };
}

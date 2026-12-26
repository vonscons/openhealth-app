// Checks published evidence without the secret packet. Anyone can run it.
//   npm run verify                    every check, and the signature if there is one
//   npm run verify -- 0xAgentAddress  also requires that this address signed the manifest
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { getAddress, verifyMessage } from "viem";
import { citationProblems } from "../agent/analyze.mjs";
import { assertPublishedPacket, manifestMessage, reportProblems, sha256Hex, SIGNATURE_SCHEMA } from "../core/index.js";

function must(ok, message) { if (!ok) throw new Error(message); }

/** Throws unless `signature` is a personal_sign over this manifest hash. Returns the signer. */
export async function checkSignature(signature, manifestHash, expectedSigner) {
  must(signature?.schema === SIGNATURE_SCHEMA, "signature.json: unknown schema");
  must(signature.sha256 === manifestHash, "signature.json is for another manifest");
  const address = getAddress(signature.address);
  must(await verifyMessage({ address, message: manifestMessage(manifestHash), signature: signature.signature }), "signature.json: the signature is not from the address it names");
  must(!expectedSigner || address === getAddress(expectedSigner), `Signed by ${address}, not by the agent`);
  return address;
}

export async function verifyCase(dir, expectedSigner) {
  const read = (name) => new Uint8Array(readFileSync(new URL(name, dir)));
  const text = (name) => new TextDecoder().decode(read(name));
  const manifestHash = await sha256Hex(read("manifest.json"));
  const manifest = JSON.parse(text("manifest.json"));
  const done = [];
  for (const name of ["wire.jsonl", "scan.txt", "chat.jsonl", "report.json", "receipt.json"])
    must(manifest.files.some((f) => f.name === name), `The manifest does not list ${name}`);
  for (const f of manifest.files) {
    must(/^[\w-]+\.(jsonl|json|txt)$/.test(f.name), "manifest.json: odd file name");
    must((await sha256Hex(read(f.name))) === f.sha256, `${f.name} does not match the manifest`);
  }
  done.push(`${manifest.files.length} files match the manifest`);

  const request = text("wire.jsonl").trim().split("\n").map((l) => JSON.parse(l)).find((l) => l.event === "request");
  const receipt = JSON.parse(text("receipt.json")), report = JSON.parse(text("report.json"));
  must(request.sha256 === manifest.packetHash && receipt.receivedSha256 === request.sha256, "The receipt hash is not the wire hash");
  done.push("the hash in the agent's receipt equals the hash in the wire log");
  const published = request.publishedCopy;
  await assertPublishedPacket(published);
  must(published.merkleRoot === manifest.merkleRoot, "The Merkle root is not the one in the manifest");
  done.push(`Merkle root rebuilt from ${published.leaves.length} published leaves, only the last one redacted`);
  const reportHash = await sha256Hex(read("report.json"));
  must(reportHash === manifest.reportHash && reportHash === receipt.reportSha256, "The report is not the one in the receipt");
  const known = { ...published, leaves: published.leaves.slice(0, -1) };
  const problems = [...reportProblems(report, known, manifest.packetHash), ...citationProblems(report.findings ?? [], known)];
  must(!problems.length, `Report: ${problems.join("; ")}`);
  done.push(`report valid: ${report.findings.length} findings, each citing the first and last reading of its marker`);

  if (existsSync(new URL("signature.json", dir))) done.push(`manifest signed by ${await checkSignature(JSON.parse(text("signature.json")), manifestHash, expectedSigner)}`);
  else { must(!expectedSigner, "signature.json is missing"); done.push("NOT SIGNED YET: signature.json is missing"); }
  return { manifestHash, done };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { manifestHash, done } = await verifyCase(new URL("../evidence/case-1/", import.meta.url), process.argv[2]);
    console.log([`manifest.json SHA-256 ${manifestHash}`, ...done.map((d) => `  ${d}`)].join("\n"));
  } catch (e) {
    console.error(`FAILED: ${e.message}`);
    process.exitCode = 1;
  }
}

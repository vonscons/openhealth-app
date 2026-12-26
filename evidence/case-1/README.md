# Case 1 evidence

With these files you can check case 1 in contract `0xc975481E7D51c400f85644385A4c655733197084` on Gnosis, Kleros dispute 1161. **All data is synthetic.** OH-SUBJ-002 is not a real person.

The files come from the one run that followed the hire on 26 December 2026. This page and `signature.json` were added after that run.

> Both wallets belong to the same team, which wrote the arguments of both sides.

## Check it yourself

```sh
npm ci
npm run verify -- 0xC26CB07f6AeEaFd559d5038C37EC2Ce5Ba57f160
```

Then compare with the contract: `packetHash`, `reportHash`, and `receivedAt` in the receipt, which must be later than the hire.

| File | What it shows |
|---|---|
| `wire.jsonl` | What the Airlock held back, what it sent to the agent, and the hash of the answer |
| `scan.txt` | The search for the patient's identity in the packet and in the text sent to the AI model |
| `chat.jsonl` | Each prompt the agent sent to the model, and each answer |
| `report.json` | The report. Its SHA-256 is `reportHash` on chain |
| `receipt.json` | The agent's own hash of the bytes it received |
| `revocation-test.jsonl` | A separate session: consent ends mid-analysis, and the agent stops |
| `manifest.json` | The SHA-256 of every file above |
| `signature.json` | The agent wallet's signature over the manifest hash. |

## One value is hidden

- The last leaf of the packet is a canary: 128 random bits. If it appears elsewhere, the packet leaked.
- Publishing it would make it useless, so `publishedCopy` in `wire.jsonl` shows `{"redacted": true, "leafHash": ...}` instead.
- **You can rebuild the Merkle root** from the published leaves.
- **You cannot rebuild `packetHash`**, because that covers the hidden value too. Compare three copies instead: the wire log, the receipt and the contract.
- `CANARY-OH-002-7F3A` is a display label, not the secret.

## What this does not prove

- The Airlock and the agent ran on one computer, run by the same team. The logs are their own record. The signature shows who stands behind them, not that they are complete.
- The agent called a hosted AI model through a local program. `chat.jsonl` holds the full text the agent gave that program, not the program's own network traffic.
- The scan finds identity values the vault knows, written as they are. It does not find misspelled or encoded ones.
- The report uses the first and last reading of six markers. The code calculated the changes, and the model wrote the sentences.
- The report check blocks known wording and wrong numbers. It cannot understand every sentence, so read the report.
- The report format and its rules are in `core/README.md` and `core/report.js`. The report is not medical advice.

## How such a run is made

Here the command stops at once, because case 1 is already signed. So it can't replace these files by accident.

1. `npm run case -- --prepare` makes the packet, sends nothing and prints its fingerprint.
2. The patient hires with that fingerprint.
3. **Within 5 minutes of the hire**, run `npm run case -- --keep-packet`. The patient must hand over the packet in that time. The command sends exactly that packet and writes these files. The script refuses to replace a prepared packet by accident.
4. The agent records the SHA-256 of `report.json` on chain, signs `manifest.json`, and only then shares the files.

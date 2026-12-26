# Core interfaces, version 1 (frozen)

`core/` turns a health record into the copy that an agent gets, and checks the report that comes back. All data is synthetic.

The same code runs in browsers and in Node 22 or newer, with WebCrypto. Only `core/pdf/` has a dependency, pdf.js, and `core/index.js` does not load it.

```js
import { buildPacket, scanOutbound, redactPacket, assertReport } from "../../core/index.js";
import vault from "../../fixtures/OH-SUBJ-002.json";
```

## Functions

| Function | Returns |
|---|---|
| `canonicalJson(value)`, `canonicalBytes(value)` | Sorted keys, no whitespace, UTF-8 |
| `sha256Hex(bytes)` | `0x` + 64 hex digits, async |
| `leafHash(leaf)`, `merkleRoot(leaves)` | `0x` + 64 hex digits, async |
| `splitIdentity(vault)` | `{identity, dayZero, clinical}`. `dayZero` stays on the device and turns relative days back into dates |
| `identityTerms(vault)` | `[field, text]` pairs the scan looks for. Never log them |
| `buildPacket(vault)` | `{packet, bytes, packetHash, canary}`, async, with a new canary each time |
| `shareGroups(vault)` | `[{id, label, count, names, blocked}]`: the groups this vault has. Each entry is in exactly one |
| `buildChosenPacket(vault, groupIds)` | `{packet, bytes, packetHash, canary, records, dayZero}`, async. `records[i]` is the entry behind `leaves[i]` |
| `hasSharingRule(record)` | False for an entry that stops the packet |
| `scanOutbound(bytes, vault)` | `{ok, scannedBytes, searched, leakedBytes, fields: [{field, searched, matches, bytes}]}` |
| `redactPacket(packet)` | The copy that may be shown or published, async |
| `assertPacket(packet)` | Throws if the packet is malformed or its root is wrong, async |
| `assertPublishedPacket(packet)` | The same for a published copy: only the last leaf may be redacted, async |
| `reportProblems(report, packet, packetHash)` | List of problems, empty when valid |
| `assertReport(report, packet, packetHash)` | Throws if there is any problem |
| `manifestMessage(sha256)` | The exact text the agent wallet signs for an evidence manifest |
| `canaryOf(packet)` | The secret canary of a full packet, for checking that it appears nowhere else |
| `CANARY_LABEL` | Display label. It is not the secret |

`splitIdentity`, `buildPacket` and `buildChosenPacket` throw if a medication is on neither drug list in `core/airlock.js`, or if an entry has an unknown `kind`. So an unknown drug name stops the packet.

## Choosing what to share

Group ids, in order: `glucose`, `lipids`, `weight`, `medications`, `allergies`, `labs` (Other Labs), `other`. Labs and weight go by fixed lists of exact names in `core/share.js`. Anything else is in `other`, including another spelling of a listed marker. So show the `names` of that group, and leave it off until the person turns it on.

`buildChosenPacket` numbers leaves and days from the chosen entries only. Use the `dayZero` it returns, never the `dayZero` of the whole vault. Pass the whole vault to `scanOutbound`.

**Keep these on the device**: `records` holds identity, such as dates, authors and the original drug names. `canary` and the last leaf of `packet` are the secret canary. Never log or show them. Send only `bytes`, and only to the agent: they include the canary, so that a leaked packet can be recognized.

Errors carry a `code`:

| Code | Meaning |
|---|---|
| `nothing-chosen` | The choice is empty |
| `unknown-group` | The choice names an id that `shareGroups(vault)` does not list, such as identity |
| `no-sharing-rule` | A chosen entry has no rule. `blocked` above 0 shows this in advance |
| `not-synthetic` | The vault is not marked synthetic |

## Opening a lab report (PDF)

```js
import { openLabReport } from "../../core/pdf/open.js";     // for the page, without pdf.js
import { vaultFromDraft } from "../../core/pdf/layout.js";
const draft = await openLabReport(file, () => new Worker(trustedUrl, { type: "module" }));
const vault = vaultFromDraft(draft, confirmedRowIds);
```

- **Build**: bundle `core/pdf/worker.js` as its own file on the page's origin. pdf.js runs only there. Each call starts one worker and ends it after the answer or after 10 seconds.
- **Policy**: the app's Content-Security-Policy stays as it is. Without `worker-src` the browser uses `script-src 'self'`, which allows this worker. `require-trusted-types-for 'script'` needs one `trustedTypes.createPolicy` whose `createScriptURL` always returns the fixed worker address.
- **Network**: a policy in a `<meta>` tag does not reach a worker. `core/pdf/offline.js` therefore removes `fetch` and the other network calls on its list before pdf.js loads. A host that can send headers should also send `Content-Security-Policy: default-src 'none'` with the worker file.
- **Draft**: `{document: {laboratory, patient, dateOfBirth, recordNumber, handle, orderedBy, pages}, rows, unread}`.
  - Row: `{id, name, value, printed, unit, collectedAt, page, line, box}`. `box` is `{x, y, width, height}` in points from the bottom left of an A4 page, 595 by 842.
  - Unread line: `{page, line, text, reason, box}`. `reason` is `not-in-layout`, `name`, `value`, `unit`, `date`, `duplicate` or `position`.
- `vaultFromDraft` takes only confirmed rows, unchanged. It throws `nothing-confirmed` or `unknown-row`. In the app a person can open every row and the unread lines, and pressing Lock confirms all rows.

The one supported layout, "OpenHealth Sample Lab Report, layout 1": one visit per page. Every page has the synthetic mark, the layout name, seven labels (Laboratory, Patient, Date of birth, Record number, Test subject, Ordered by, Collected) and one table with Test, Result and Unit. `Collected` looks like `14 Aug 2026, 08:15 +07:00`. A result is a plain number. `node fixtures/generate-lab-report.mjs` writes the sample.

| Code | The file is refused because |
|---|---|
| `too-large` | It is over 2 MB |
| `not-a-pdf`, `damaged` | It isn't a PDF, or can't be read |
| `password` | It is locked |
| `too-many-pages`, `too-much-text` | Over 10 pages, or over 5,000 pieces of text or 100,000 characters |
| `no-text` | A page has no text, such as a scan |
| `unexpected-content` | A page has anything the layout does not draw: pictures, transparency, clipping, layers, links, notes, form fields, other colors, fonts or sizes |
| `hidden-text` | It uses invisible text, such as a scan with a hidden text layer |
| `no-synthetic-mark` | A page lacks the mark |
| `unknown-layout` | It is another layout |
| `mixed-documents` | The pages name different patients, laboratories or records |
| `nothing-read` | No result could be read |
| `timeout`, `reader-failed` | It took over 10 seconds, or the file or the worker could not be opened |

The reader refuses what it doesn't know. It doesn't see the page as a person does, so the person's own comparison with the document stays the last check.

## Sending

Send only when `scanOutbound(...).ok` is true, and send exactly `bytes`.

The scan ignores case, accents, invisible characters and full-width forms. It finds IDs and numbers of 7 or more characters, also with up to 3 separators between two characters, such as spaces, dashes and dots. It can't find:

- identity that is not in the vault, such as a relative's name in an entry
- nicknames, initials, misspellings, translations, and look-alike letters from another alphabet
- values under 3 characters, which includes many Chinese names
- a part of an ID, address or phone number, such as a number without its country code
- a name run together with other letters, or IDs in base64 or another code
- dates in forms other than the 11 listed in `core/airlock.js`
- a person recognized by an unusual combination of results

## Packet `openhealth.packet/1`

`{schema, handle: "OH-SUBJ-002", synthetic: true, tier: 1, merkleRoot, leaves[]}`

- Leaf: `{id: "L001", kind, name, value, unit, day}`. `kind` is `lab`, `medication`, `allergy`, `vital` or `session`. `value` is a number or a string. `day` counts from the first record.
- Leaf hash: SHA-256 of `0x00` + canonical leaf. Node: SHA-256 of `0x01` + left + right. Order is by `id`. An odd node is paired with itself.
- `packetHash`: SHA-256 of the canonical packet bytes.
- The last leaf is the canary, 16 random bytes in hex. Keep it in memory or in the ignored `.session/` folder. Never show, log or commit it. It leaves the device only inside the packet bytes for the agent.
- Published copies replace that leaf with `{redacted: true, leafHash}`. The Merkle root can still be recomputed. `packetHash` cannot.

## Report `openhealth.report/1`

`{schema, caseHandle, synthetic: true, nonDiagnostic: true, findings: [{text, leafIds[], values[]}], model, receivedSha256}`

- `values[i]` is the exact packet value of `leafIds[i]`.
- Every number in `text` must be a cited value, a day, the days between two cited entries, or a change between two cited values of the same marker. A stated day must be a cited day, and "from X to Y" must be the first and last cited value. "Rose" or "fell" must match the cited values.
- One finding covers one marker. `text` may not judge a value (healthy, normal, high, improved), give sizes in words (doubled, slightly), use a negation, diagnose or suggest treatment.
- `text` must name its own marker, in upper or lower case. Every other word must be on the short list in `core/report.js`, so a sentence can't name another marker, even one that nobody listed. When the model breaks a rule twice, fixed rules write the report.
- These are word lists. They catch known wording, not every possible meaning.
- The agent compares its main markers. A packet without them gets up to 6 other comparisons, such as body weight. Values with different units are never compared.
- If nothing can be compared, each finding cites and names one entry, and ends with the fixed sentence "No comparison was possible." The check allows that sentence. That report has up to 6 findings, and `model` is `no model`.
- `model` is the name the model program reported, or `no model` for the rule-based fallback.
- The report file is the canonical JSON of the report. `reportHash` is the SHA-256 of that file.

## Agent service

Start with `npm run agent`. It listens on `http://127.0.0.1:8787` only and keeps nothing on disk. Browser pages may call it from port 5174 on `127.0.0.1` or `localhost`.

| Call | Send | Get |
|---|---|---|
| `POST /analyze` | Body: the exact packet bytes. Headers: `Content-Type: application/json`, `X-Session-Id`: 16 to 64 characters from `A-Z a-z 0-9 _ -` | `{report, receipt, chat[]}` |
| `POST /revoke` | `{"sessionId": "..."}` | `{sessionId, revokedAt}` |
| `GET /health` | | `{ok: true}` |

- Receipt `openhealth.receipt/1`: `{schema, sessionId, receivedSha256, receivedBytes, receivedAt, completedAt, reportSha256, model}`. Compare `receivedSha256` with your own `packetHash`.
- Errors are `{error}` with status 400 (bad packet), 403 (origin refused, or consent revoked), 404 (unknown path), 409 (session busy or already used), 413 (body too large), 415 (not JSON), 499 (hosted agent only: the caller closed the connection), 500 (internal error) or 503 (session limit reached).
- A session ID works for one packet. A second `/analyze` with it returns 409, also when a browser repeats a request by itself.
- The service remembers up to 10,000 session IDs and then refuses new ones. It never forgets one to make room.
- After `/revoke`, every `/analyze` for that session returns 403. An analysis that is still running is stopped and its result is dropped.
- Revocations live in memory. Restarting the agent forgets them, so use a new session ID for every packet.
- `chat[]` holds each prompt and answer. The canary is never sent to the model.
- The agent program runs on this computer, but the model does not. The prompt holds de-identified values and goes to the model provider.

### Hosted agent

`api/*.js` run the same service on Vercel through `agent/hosted.mjs`. Setup: `docs/deploy-vercel.md`. What differs:

- Paths start with `/api`. Only the page on the same address may call: `Origin` must equal the address of the request, scheme included.
- The answer to `/analyze` is `{report, receipt}`, without `chat[]`. The model's raw words would let strangers use the key for their own questions.
- Used and revoked sessions live in a shared store (`agent/store.mjs`) and never expire. Claiming a session, releasing a report and revoking are atomic writes there. Without the store every call gets 503, `/health` too.
- At most 5,000 new session IDs a day are written. After that `/health`, new packets and revocations of unknown IDs get 503. This daily limit never blocks revoking a session that was already claimed.
- A body may have 100,000 bytes. After the daily limit of questions to the model, fixed rules write the report.
- The page starts in `web/hosted.js`, and only on the address `SITE` in `scripts/build-web.mjs`. On any other address the main page doesn't start the app. `/demo/` still plays there.
- `web/vault/agent.js` exports `HOSTED` and `ONLINE_MODEL`. The build sets them, so the screens can say where the agent runs and whether a model is used.

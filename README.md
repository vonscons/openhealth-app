# OpenHealth

**Your health data. You choose what AI sees.**

You control the key, you control the data. OpenHealth is a health vault in your browser: your own passkey or password opens the locked record. You choose parts of a lab report and see the exact copy before an AI gets it: in the demo, 18 of 38 values. An AI agent can keep that copy, so you choose first.

> Hackathon prototype. Invented patient and data. Not audited. Not medical advice.

- **[Live demo](https://myopenhealth.vercel.app/demo/)**: 90 seconds, no login
- **[The app](https://myopenhealth.vercel.app)**: Get Sample PDF, then Open PDF
- **[Slides](https://byjed.com/openhealth)**
- **[The court case](https://klerosboard.com/100/cases/1161)**: Kleros dispute 1161, ruled and paid

Built at ETHChiangmai & Longevity Hackathon 2026. Tracks: Privacy & Data Sovereignty, and Kleros.

## What it does

1. **Open.** Your browser reads the sample lab report, 38 values in a PDF.
2. **Lock.** It encrypts the record. Your passkey or password opens it.
3. **Choose.** You pick the parts. The patient's name is left out, and dates become day numbers.
4. **Send or save.** In the recorded demo run 18 values were sent and 20 stayed.

You can save the copy as a text file for your own AI. Or send it to our sample **Report Agent**. On the website it writes a short report by fixed rules, without an AI model.

[How it works and how we check it](docs/how-it-works.md)

## The court case is separate

The app doesn't use the contracts yet.

- **The promise:** an agent locks 3 xDAI, and the patient pays 1. If they disagree, the Kleros court decides who gets the money. Gnosis: `0xc975481E7D51c400f85644385A4c655733197084`.
- **One real case:** on 26 December 2026 one juror in the Kleros AI court (court 21) ruled "promise kept". The contract paid the agent 4 xDAI. Both wallets were ours, and we wrote the arguments of both sides.
- **The leak contract:** a second one would make a leaked copy cost money.

## What is real and what is simulated

**Real**
- The browser reads the PDF and doesn't store or send it. The record is encrypted there.
- The device's passkey approves each copy before it goes to an agent.
- The app leaves out names, IDs and dates, and searches the exact bytes for them before sending.
- The app refuses a report if a number or a source doesn't match the copy.
- After you press Stop, the Report Agent refuses that session.
- Case 1, dispute 1161: xDAI on Gnosis, a juror drawn by Kleros, a final ruling, a payout.
- 12 of the 79 contract tests use the real Kleros contract, copied from Gnosis.

**Simulated**
- The patient and every health value
- The device check in the live demo, marked "Demo approval"
- The money and the Kleros rulings in the contract tests
- The disagreement in case 1: we staged it

## What it can't do

- It reads one PDF layout, our own invented sample. It refuses any other lab report.
- Stop doesn't take back what an agent already received.
- Lab values alone can sometimes identify a person.
- The search finds personal details as the record spells them. It misses nicknames, misspellings and unusual combinations of results.
- The Report Agent has no deposit. Your browser checks your approval, and the agent doesn't.
- The leak contract, once used, can show that a copy leaked, not who leaked it.
- You trust the program that the website delivers.

## Not done

- The app isn't connected to the contracts, and their signing page isn't in this repository.
- The leak contract has run on a local copy of Gnosis, not on a public network.
- Device approval was tried with Touch ID in Chrome on a Mac, not in Safari or on phones.

## See the data as JSON

- [The whole record](fixtures/OH-SUBJ-002.json) of the invented patient, with name and birth date
- [The copy that was sent](web/vault/demo/recorded-run.json), under `packet`: 18 values, day numbers, no name
- In the case: [what went to the agent](evidence/case-1/wire.jsonl), [what the AI model got](evidence/case-1/chat.jsonl), and [the report](evidence/case-1/report.json)

In the app: Details, then Exact Data.

## Run it yourself

You need Node.js 22+.

```sh
npm ci
npm run agent    # first terminal: the Report Agent, on this computer
npm run app      # second terminal: open http://localhost:5174
```

Fixed rules write the report. If the `claude` command is installed, an online AI model from Anthropic writes it instead and receives values from the copy.

**The checks:**

```sh
npm run test:core && npm run test:app
npm run verify                           # the published files of case 1
npm test                                 # both contracts, needs internet
npx playwright install chromium && npm run test:hosted
```

## Before the event, and at the event

- **Before:** the idea, research and design notes.
- **Built at the event:** the app, the demo, the Report Agent and the contracts. First commit: 26 December 2026, 12:18 in Chiang Mai. AI coding tools helped.
- **New value:** you give an AI a chosen part of a lab report, and separately a court can settle a dispute about an agent's promise.

## Made by others

Kleros (court, and workshop prompt for a first contract), Gnosis, Vercel, Upstash, Anthropic Claude, PDF.js, noble post-quantum, viem, Foundry, Playwright, and the fonts Plus Jakarta Sans and IBM Plex. The rest is in `package.json`.

## Team

- **Dr. Dominik Dotzauer:** Medical doctor, focused on behaviour change
- **Jed Tabaczynski:** Technology lead, worked on EHRs for the NHS

## More

[The formats](core/README.md), [how to host it](docs/deploy-vercel.md), and [what the case files don't prove](evidence/case-1/README.md).

## Licence

Not chosen yet. You can read and run the code. Ask before you reuse it.

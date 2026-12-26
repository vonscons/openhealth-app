# OpenHealth

**You choose which health data an AI agent gets.** OpenHealth runs in your own browser, between your health summary and any AI. It opens only its own invented test data for now.

It locks a record in the browser, builds a copy from the parts you choose, without name, birth date or real dates, and shows that copy before anything is sent. OpenHealth itself needs no agent and no AI. To show the whole way, this repository includes one **Report Agent**. It reads the copy and writes a short report. For your own AI, use Save File.

**The Kleros part is separate from the app.** Two contracts describe a deposit behind an agent's promise and a bond against leaking the copy, with Kleros as the court. The first one is on Gnosis at `0xc975481E7D51c400f85644385A4c655733197084`, with one real case: Kleros dispute 1161, opened on 26 December 2026. The second has only run on a local copy of Gnosis. The app doesn't use them yet, and the page that signs them isn't in this repository.

[How it works and how we check it](docs/how-it-works.md)

Built for the ETH Chiang Mai competition, December 2026.

> Hackathon prototype. Synthetic data only. Not audited. Not medical advice.

## Try it

You need Node.js 22 or newer.

```sh
npm ci
npm run agent    # first terminal: the Report Agent, on this computer
npm run app      # second terminal: open http://localhost:5174
```

Lock the sample summary, or open our sample lab report as a PDF first: More, Get Sample PDF, then Open File. Unlock it, choose the parts, check the copy, send it, read the report, stop the agent's access. Fixed rules write the report. Only if the `claude` command is installed on your computer does an online AI model write it, and then values from the copy go to that model.

**The checks:**

```sh
npm run test:core && npm run test:app    # core, agent and app
npm run verify                           # the published run of case 1, without its secret part
npm test                                 # both contracts on a local copy of Gnosis, needs internet
npx playwright install chromium && npm run test:hosted    # the hosted build in a browser
```

## What is real and what is simulated

| Real | Simulated |
|---|---|
| The sample lab report, a PDF, is read in the browser. The PDF is not stored or sent | |
| The record is encrypted in the browser, and the password can be locked with a passkey | The patient and every health value |
| Each copy that goes to an agent needs an approval by the device's passkey | Money in the contract tests: test xDAI |
| Names, IDs and dates are left out, and the exact bytes are searched for them before sending | Kleros rulings in the contract tests: the tests play the court |
| The report is refused if a number or a source doesn't match the copy | The dispute in case 1: both wallets are ours, and we wrote the arguments of both sides |
| After Stop the Report Agent refuses that session | |
| 12 of the 79 contract tests run against the real Kleros contract, copied from Gnosis | |
| Case 1 on Gnosis: real xDAI, a real Kleros dispute and a juror drawn by Kleros | |

## What it can't do

- It reads one PDF layout: our own invented sample report. Any other lab report is refused.
- Stop doesn't take back what an agent already received.
- Lab values alone can sometimes point to a person. The copy leaves out names and dates, but we don't call it anonymous.
- The search finds personal details written as they are in the record. It misses nicknames, misspellings and unusual combinations of results.
- No deposit stands behind the Report Agent. The leak contract, once used, can show that a copy got out, not who leaked it.
- The approval is checked in the patient's own browser. The Report Agent doesn't check it.
- You trust the program that the website delivers, as with every web app.

## Not done

- The leak contract isn't deployed on a public network.
- The app has no link to the contracts, and the signing page isn't published.
- No outside audit.
- Device approval was tried with Touch ID in Chrome on a Mac, not in Safari or on phones.
- The website runs on Vercel. How it is set up: `docs/deploy-vercel.md`.

## Where things are

- `web/vault/`: the patient app
- `core/`: de-identification, hashes, report rules. `core/README.md` describes the formats
- `agent/`, `api/`: the Report Agent, for one computer and for Vercel
- `contracts/`, `test/`: `HealthPromise.sol`, `OpenHealthLeakageCourt.sol` and their tests
- `web/hosted.js`: where the hosted app starts
- `evidence/case-1/`: the files of the rehearsal run, and what they don't prove

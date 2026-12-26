# Put the app on Vercel

The address is **https://myopenhealth.vercel.app**. The files for it: `vercel.json`, `api/`, `agent/hosted.mjs`, `scripts/build-web.mjs`.

OpenHealth itself needs no agent and no AI. The site also runs one **Report Agent**, so that visitors can try sending a copy. It reads the copy and writes a short report. It starts with fixed rules: no AI model, no key, no cost per report.

## Decide first

- **Where the copy goes.** The Report Agent receives the packet on a server on the internet. On your own computer it stays local. The app says which one it is.
- **Plan.** Vercel's free Hobby plan is for non-commercial use.

Records locked on `localhost` don't appear on the hosted site. Download the locked file and open it there with its recovery password.

## One address

A passkey belongs to one address. The app only starts on the one above. On a preview or any other address the page shows a link to the real one, and nothing can be locked there. The address is set once, as `SITE` in `scripts/build-web.mjs`. Changing it later makes every passkey made so far useless on the new address. On your own computer `npm run app` stays on `http://localhost:5174`.

## Steps

**Every push to `main` of the connected repository deploys the site.** So do steps 1 to 4 before the first push.

Create the Vercel project and connect the repository. The build settings come from `vercel.json`.

1. **Eviction off, first of all.** Vercel, **Storage**: create an **Upstash for Redis** database on the free plan, one region, no read regions. Leave **eviction off** and check it in the Upstash console. With eviction on, a full database deletes old entries, and a stopped session could be used again. Upstash doesn't let the agent read this setting, so only you can check it.
2. **Storage**: connect the database to the project, for **Production** only. Vercel then sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`. Previews refuse to analyze.
3. **Settings, Domains**: check that `myopenhealth.vercel.app` is listed.
4. **Firewall**: add a rate limit rule for paths starting with `/api/`, for example 60 requests a minute per IP address. Hobby includes one such rule.
5. Push to `main`. After a later change of settings use **Deployments, Redeploy**, because settings only apply to a new deployment.

Without the store the agent refuses everything, because Stop could not reach every server instance.

## Check it

```sh
SITE=https://myopenhealth.vercel.app
curl -sI $SITE/                    # Content-Security-Policy, Strict-Transport-Security
curl -s  $SITE/api/health          # {"ok":true}, or an error while the store is missing
curl -sI $SITE/agent/hosted.mjs    # 404
curl -s -X POST $SITE/api/revoke   # {"error":"Origin refused"}
```

Then in a browser: lock the sample summary, make a copy, send it, press Stop while the agent works. Then send another copy and read the report. The report says that fixed rules wrote it. Do it once on a phone too.

If sending from the page gives "Origin refused", the address in the request is not the one in the browser. Vercel fills it from the `x-forwarded-proto` and `x-forwarded-host` headers, so it holds `https` and your domain. Another proxy in front of Vercel can change that.

Before a deployment, `npm run test:app` and `npm run test:hosted` check the same things on your computer.

## What is stored and logged

- The store holds random session IDs with `used`, `done` or the time of revocation, and daily counts. No packet, no report. Session IDs are never deleted, so a revoked one can't work again. About 100 bytes each.
- The functions log only the kind of an error. Vercel itself logs the time, address and status of requests.

## What a stranger can still do

The check of the calling page stops other websites, not a script. A script can:

- **Use up the day.** The agent writes at most 5,000 new session IDs a day, sent or revoked. After that it takes nothing new until midnight UTC, and the page says the agent isn't answering before anything is sent. Sessions that already sent a packet can still be stopped.
- **Use up the month.** The free database allows 500,000 commands. A report uses about 5, plus one per second of waiting, and refused calls count too. When they run out the agent refuses everything, **Stop as well**. The page then says that the stop is not confirmed.

The rate limit rule slows down one address, not many. No stranger can read a packet, a report or another session this way. Filling the store at the full daily limit adds about half a megabyte a day.

## Take it down

1. Vercel: **Settings, General, Delete Project**, or pause it to keep it.
2. Upstash: delete the database, after the site is gone.
3. Claude Console: delete the key, if you made one.

Locked records and passkeys stay in each visitor's browser until they remove them.

## Appendix: let an AI model write the sentences

Optional. Claude Haiku then writes the report's sentences, and you pay for it. The first and last values of up to six markers go to Anthropic, so the app's wording must say that too.

1. In the Claude Console create a key only for this project and set a monthly spend limit.
2. Vercel, **Settings, Environment Variables**, for **Production** only:

   | Name | What it does |
   |---|---|
   | `ANTHROPIC_API_KEY` | Turns the model on. Mark it as secret |
   | `MODEL_CALLS_PER_DAY` | Questions to the model per UTC day, 200 if not set. One report needs one or two |

3. Redeploy. The report now names the model.

The daily limit caps the cost, not the number of visitors. A stranger can use it up, and then fixed rules write. To go back, delete the key and redeploy.

# How OpenHealth Works

Checked against the code on 26 December 2026.

**You choose which health data an AI agent gets.** OpenHealth is a health vault that runs in your browser. It locks your record, builds a copy from the parts you choose, and shows you that copy before it goes. For now it opens only its own invented test data.

The copy has no name and no real dates. Dates become day numbers. A copy that you send also holds a share code and a hidden marker that can help show a leak. A saved file holds neither.

## Save It or Send It

| | Works with | Can you stop it? |
|---|---|---|
| **Save the copy** and give it to an AI you already use | An AI that reads a text file | No. A saved copy can't be stopped |
| **Send it** to an agent that supports OpenHealth | Our Report Agent | Yes. The agent may keep what it already got |

## What Happens Where

| Step | Where it runs |
|---|---|
| Read the document | Your browser |
| Lock and unlock the record | Your browser, opened by your passkey or password |
| Choose parts, take out name and dates, build the copy | Your browser |
| Search the copy for personal details that should not be in it | Your browser |
| Answer about the copy | The AI or agent you chose. **Outside your browser, and with that copy** |

OpenHealth needs no server for its own work, and we never receive the document. The website only delivers the program and runs the Report Agent, which gets a copy when you press Send.

## How a Website Can Work Without Uploading

A website is a program that your browser downloads and runs. Choosing a file gives it to that program. It isn't an upload. Data leaves when the program sends it.

**You can check this yourself:**

1. The page carries a rule that the browser enforces: this program may connect to one address. On the website that is the website's own address, where the Report Agent runs. On your own computer it is the agent on that computer.
2. The part that reads PDFs has its network access removed before it opens a file.
3. The code is public, in this repository.
4. You can watch the browser's network view. Or turn the Wi-Fi off once the page has loaded, press **Use Sample**, then lock and unlock the record. Opening a PDF needs the connection, because the reader is loaded at that moment.

**What stays:** you trust the program that the website delivers, as with every web app. A dishonest website could deliver another program. Public code lowers that risk. It doesn't remove it.

## How the Values Are Checked

A PDF from a lab usually holds real text with a position for every piece. The app reads that text, for now on its own sample layout. No AI guesses it.

| Safeguard | What it does |
|---|---|
| **Exact match** | A test, value, unit and date must fit the known layout exactly |
| **No guessing** | Anything unclear goes on a list of lines that were not read |
| **Refusal** | Two different results for one test at one time: neither is taken. Hidden text, pictures or odd fonts: the file is refused |
| **Place on the page** | The reader notes the page and position of every value. The app doesn't show it next to the original yet |
| **You confirm** | You can open every value (Show All) and the lines that were not read. Pressing Lock accepts the values. Nothing is stored before |

**Measured:** on our own invented sample report, 38 of 38 values are right, and the one unclear line is listed.

**What that doesn't prove:** it's one layout, made by us. It says nothing about other labs, scans or phone photos. No reader is right every time, so your own comparison with the page stays the last check.

## State on 26 December 2026

| Part | State |
|---|---|
| Lock, unlock, choose parts, build the copy, check, send, save as a file, get a report, stop | Works in Chrome |
| Open the sample PDF | Works in the app and in the demo. Only our own sample layout |
| Other PDF layouts, scans, photos | Not supported |
| Copy for a doctor, with real dates and names | Planned, not built |
| Safari and real phones | Not tested yet |

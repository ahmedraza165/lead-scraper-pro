# Lead Scraper Pro — Buying-Intent Edition (v2.0)

A Chrome extension that takes a prompt like **"Dental clinics in Sydney"** and returns only the businesses that have **public, dated proof they need AI automation**, with verified contact details. It exports a CSV.

Businesses with no evidence are skipped. They never reach the CSV.

## How it works

```
prompt ─► Google Maps search ─► for each business:
            1. open listing → phone, website, address, rating
            2. Reviews tab → sort by Newest → last 20 reviews
            3. keep reviews from the last 12 months
            4. find automation pain (AI or offline keyword rules)
               └─ none found → SKIP (no website visit, no cost)
            5. website: homepage + team/about + contact page
               → emails, owner/director name, chat & booking tools
            6. verify email (syntax → DNS MX → company domain, optional MillionVerifier)
               └─ no usable email → SKIP
            7. de-duplicate (phone / domain / email)
            8. intent score 1-10
          stop when the target (default 40) is reached
          not enough? → re-search nearby suburbs automatically
```

## Intent signals

Each signal maps to something D2 Media sells:

| Category | Example complaint | Fix |
|---|---|---|
| Phone not answered | "called five times, nobody answered" | AI voice agent / receptionist |
| Slow / no reply | "emailed twice, never heard back" | AI chatbot, instant lead response |
| No follow-up | "promised to call back, never did" | Automated follow-ups |
| Booking problems | "they lost my booking" | Automated booking and reminders |
| After hours | "no one available after hours" | 24/7 AI agent |
| Admin errors | "lost my paperwork" | Workflow automation |
| Front desk overloaded | "reception was swamped" | AI receptionist |

Every evidence item carries the **exact quote, reviewer, star rating and date**, plus the Google Maps link. In AI mode, a quote the model returns that does not appear word for word in the review is thrown away.

### Intent score (1-10)

| Rule | Points |
|---|---|
| 1 complaint review / 2 / 3+ | 4 / 6 / 7 |
| A serious or repeated failure (AI severity 3) | +1 |
| Latest complaint within 90 days | +1 |
| 2+ different problem types | +1 |
| Website has no chat widget and no online booking | +1 |

The score is capped at 10. The breakdown is exported in the `score_breakdown` column.

## Install

1. `chrome://extensions` → **Developer mode** on → **Load unpacked** → select this folder.
2. **Be signed in to Google in that Chrome window.** Google Maps hides reviews ("limited view") in some signed-out or automated browsers. The extension detects this and stops with a message.
3. Right-click the icon → **Options**:
   - AI provider + key (optional). Without a key, the offline keyword analyzer is used.
   - Model override (optional). The default is `claude-opus-5-5` at low effort. `claude-haiku-5-5` is the cheapest option.
   - MillionVerifier key (optional) for mailbox-level email checks.

Keys stay in the browser's local storage and are never written to files. `.env.example` lists the same keys for reference.

## Run

1. Click the icon, type e.g. `Real estate agencies in Brisbane`, and set the number of leads wanted (40) and the max businesses to check.
2. Click **Find Leads**. It opens Google Maps and works through the list. Don't use that tab while it runs.
3. When it finishes, click **Export Leads CSV**, then **Cost Report**.

## CSV columns

`business_name, contact_name, contact_title, email, email_status (valid|risky|invalid), email_check, phone, website, intent_score, intent_evidence, evidence_source_link, evidence_date, evidence_count, intent_signals, score_breakdown, source, address, google_rating, review_count, category, search_query, scraped_at`

### Email status meaning

- **valid**: the email is on the business's own website domain, and that domain has a mail server (MX). With MillionVerifier, it also means the mailbox exists.
- **risky**: the address works at the DNS level but is a personal mailbox (gmail, bigpond…), is on a different domain from the website, or is catch-all or unknown.
- **invalid**: bad syntax or no mail server. These emails are never used. The next candidate email is tried instead.

## Cost

- Scraping runs in your own browser, so it costs **$0**.
- AI: one call per business, and only when a recent review passes a keyword pre-filter. Token usage is read from each API response and priced with the table in `lib/intent.js`.
- MillionVerifier (optional): about $0.0037 per email.
- The **Cost Report** shows the funnel (checked, skipped by reason, qualified), the total cost and the **cost per lead**.

## Tests

```bash
node tests/intent.test.js   # date parsing, evidence, scoring, email checks, CSV
```

## Files

```
background/service-worker.js   pipeline (search → evidence gate → website → email → score)
content/google-maps-scraper.js listings, details, newest reviews
content/website-scraper.js     emails, owner, tech (chat/booking detection)
lib/intent.js                  intent rules, AI prompt + quote validation, scoring, email verify, cost
lib/ai-analysis.js             Claude / OpenAI / Gemini client with token usage
lib/export.js                  task CSV, cost report, other exports
```

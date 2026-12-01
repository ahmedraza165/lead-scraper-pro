# Lead Scraper Pro

A Chrome extension that scrapes Google Maps listings, enriches each business with contact details and website research, and analyzes their Google reviews for pain points that suggest automation/AI opportunities.

Built for sales and outbound teams who want qualified leads with context — not raw dumps.

> Bring your own API key. Works offline via a local keyword analyzer if you'd rather not use an LLM.

## What it does

- Scrapes business listings from any Google Maps search (name, phone, address, rating, review count, category, website, maps URL).
- For each result, opens the detail panel and pulls the top reviews.
- Researches each business's website in parallel for emails, social links, and tech signals.
- Analyzes reviews with your choice of **Claude (Anthropic)**, **GPT (OpenAI)**, or **Gemini (Google)** to surface:
  - Positive and negative themes
  - Operational pain points (responsiveness, availability, follow-up, technology, staffing)
  - Sentiment score (1–10)
  - Whether the business is a good fit for voice AI or workflow automation
- Scores each lead and exports the full set to CSV or JSON.

## Installation

1. Clone or download this directory.
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the `google-maps-lead-scraper/` folder.
5. Pin the extension to your toolbar for quick access.

## Setup

### 1. Pick an AI provider and get an API key

You only need **one** of these. Pick whichever fits your budget/stack:

| Provider | Default model | Where to get a key | Notes |
|---|---|---|---|
| **Anthropic (Claude)** | `claude-sonnet-4-20250514` | [console.anthropic.com](https://console.anthropic.com/) | Highest quality review analysis. Key starts with `sk-ant-`. |
| **OpenAI (GPT)** | `gpt-4o-mini` | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) | Cheapest per-token. Key starts with `sk-`. |
| **Google (Gemini)** | `gemini-1.5-flash` | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) | Generous free tier. Key starts with `AIza`. |

All three providers are charged by you, not by this extension. Keys are stored locally in Chrome only.

### 2. Configure the extension

1. Right-click the extension icon → **Options**.
2. Select your **AI Provider** from the dropdown.
3. Paste the matching API key into its field (only the selected provider's key is used).
4. Confirm **AI-Powered Analysis** is toggled on (it's on by default in v1.2+).
5. Adjust scraping limits and delays if needed (defaults are sensible).
6. Click **Save Settings**.

### 3. Verify the key works

Click **Test API Key** in the options page. It sends a tiny request to your selected provider and reports back:
- **✓ key works** — you're good to scrape.
- **✗ Failed: 401/403** — the key is invalid or revoked. Double-check you copied the full key.
- **✗ Failed: 429** — rate-limited or out of credit. Add billing/credits at the provider.
- **✗ Network error** — connectivity issue, not a key problem.

### 4. (Optional) Use local analysis instead

If you don't want to use any AI API, just toggle **AI-Powered Analysis** off in the options page. The extension will use an offline keyword-based analyzer — no API key, no network calls for analysis. Results are cruder than AI mode but still surface the main pain-point categories.

The extension also falls back to local analysis automatically if the AI API fails or returns an error, so you never lose a run.

## Usage

1. Go to [Google Maps](https://www.google.com/maps) and run a search (e.g., *"dental clinics in Austin"*).
2. Wait for the results list to populate in the left panel.
3. Click the extension icon (or open the side panel) and hit **Start Scraping**.
4. Watch progress: listing scrape → detail + review pass → website research.
5. When it finishes, review leads, delete any that aren't a fit, and export.

### Tips

- The extension scrolls the Maps results list for you — don't scroll manually while it's running.
- If the tab becomes unresponsive, stop the scrape and refresh the Maps page.
- Results auto-save every 10 leads, so a crash won't lose your work.
- Website research is parallelized 2 at a time; expect ~1–2 minutes per 10 leads on the enrichment pass.

## Privacy & data

- All data is stored locally in the browser (`chrome.storage.local` and IndexedDB). Nothing is sent to any server except:
  - Your chosen AI provider's API (only when AI analysis is enabled, and only the review text + prompt).
  - The public websites of the businesses you scrape (for email / tech signal extraction).
- API keys are stored locally in the extension's settings and never leave your machine except in outbound calls to the selected provider.
- Use **Clear All Data** in the options page to wipe local storage at any time.

## Cost expectations (AI mode)

Rough per-run estimates for 50 leads × 20 reviews each (~3–5K input tokens + ~500 output per business):

| Provider / Model | Estimated cost | Notes |
|---|---|---|
| Claude Sonnet 4 | $0.30 – $0.80 | Highest-quality output. |
| GPT-4o-mini | $0.02 – $0.05 | Cheapest paid option. |
| Gemini 1.5 Flash | Free – $0.05 | Free tier covers most casual use. |

Costs scale linearly with leads × reviews per lead. If cost is a concern, lower the **max reviews** slider in options, pick a cheaper model, or switch to local analysis.

## Troubleshooting

**"Not on Google Maps" error**
Make sure the active tab is `google.com/maps` before clicking Start.

**"Could not connect to Google Maps tab"**
Refresh the Maps page and try again. The content script needs to inject fresh after extension reloads.

**AI analysis looks like local analysis**
Either your API key isn't saved, it's invalid, or the request failed (check DevTools → extension service worker → Console). The extension falls back to local analysis on any AI failure.

**Scrape stops early**
Google Maps throttles aggressive scrolling. Increase the min/max delay sliders in options.

## File structure

```
google-maps-lead-scraper/
├── manifest.json              # MV3 manifest
├── background/
│   └── service-worker.js      # Orchestrates the scrape pipeline
├── content/
│   ├── google-maps-scraper.js # DOM scraping on Maps pages
│   ├── website-scraper.js     # Contact/tech extraction on business sites
│   └── linkedin-scraper.js    # LinkedIn profile scraping
├── lib/
│   ├── ai-analysis.js         # Claude + local review analyzer
│   ├── lead-scoring.js        # Fit scoring
│   ├── export.js              # CSV/JSON export
│   ├── storage.js             # IndexedDB helpers
│   └── utils.js
├── popup/                     # Toolbar popup UI
├── sidepanel/                 # Full side panel UI
├── options/                   # Settings page
└── assets/                    # Icons
```

## Development

No build step — this is plain JS/HTML/CSS. Edit files, then click the refresh icon on the extension card in `chrome://extensions` to reload.

To debug the service worker: `chrome://extensions` → the extension card → **service worker** link → opens DevTools.

## Version

Current: **1.3.0**

- 1.3.0 — Test API Key button, key sanitization, fixed scroll/extraction to respect `maxResults` and detect end-of-list reliably
- 1.2.0 — AI analysis on by default, multi-provider support (Anthropic / OpenAI / Google), cleaner options UI, README
- 1.1.0 — Side panel, improved scoring
- 1.0.0 — Initial release

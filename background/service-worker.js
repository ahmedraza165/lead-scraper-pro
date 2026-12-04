// Background service worker - orchestrates the buying-intent lead pipeline:
//   prompt -> Google Maps search -> newest reviews -> intent evidence
//   -> (only businesses WITH evidence) website research -> email verify
//   -> intent score -> stop at target -> CSV + cost report

importScripts('../lib/ai-analysis.js', '../lib/intent.js', '../lib/site-fetch.js');

let isRunning = false;
let shouldStop = false;
let currentResults = [];
let currentRun = null;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message.type) {
    case 'START_FULL_SCRAPE':
      startFullScrape(message.settings);
      break;

    case 'STOP_SCRAPE':
      shouldStop = true;
      break;

    case 'GET_STATUS':
      sendResponse({ isRunning, resultCount: currentResults.length, run: currentRun });
      return true;

    case 'CLEAR_DATA':
      clearData();
      break;

    case 'GET_RESULTS':
      sendResponse({ results: currentResults, run: currentRun });
      return true;

    case 'DELETE_LEAD':
      currentResults = currentResults.filter(r => r.mapsUrl !== message.mapsUrl);
      chrome.storage.local.set({ lastResults: currentResults });
      break;

    case 'UPDATE_LEAD': {
      const idx = currentResults.findIndex(r => r.mapsUrl === message.lead.mapsUrl);
      if (idx !== -1) {
        currentResults[idx] = { ...currentResults[idx], ...message.lead };
        chrome.storage.local.set({ lastResults: currentResults });
      }
      break;
    }
  }
});

// ============================================================
// Main pipeline
// ============================================================
async function startFullScrape(rawSettings) {
  if (isRunning) return;
  isRunning = true;
  shouldStop = false;
  currentResults = [];

  const settings = {
    targetLeads: 40,
    maxScan: 150,
    reviewMonths: 0,
    maxReviews: 10,
    requireEmail: false,
    aiAnalysis: true,
    ...rawSettings
  };

  const { provider, apiKey } = getAIProviderConfig(settings);
  const ai = settings.aiAnalysis !== false && apiKey
    ? new AIClient({ provider, apiKey, model: settings.aiModel || undefined })
    : null;
  const cost = LeadIntent.newCostTracker(settings.verifyPrice ?? 0.0037);

  currentRun = {
    query: settings.query || '',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    analysisMode: ai ? `AI (${ai.provider}: ${ai.model})` : 'keyword (offline)',
    verifyMode: settings.millionVerifierKey ? 'MillionVerifier + DNS' : 'DNS/MX check',
    searches: [],
    scanned: 0,
    qualified: 0,
    skippedNoRecentReviews: 0,
    skippedNoEvidence: 0,
    skippedNoEmail: 0,
    skippedDuplicate: 0,
    cost: null,
    status: 'running'
  };

  const seenPlaces = new Set();
  const seenLeads = new Set();
  // Website checks run in the background (up to 4 at once) while the Maps
  // tab moves on to the next business.
  const pending = new Set();
  const PARALLEL = 4;
  const enough = () => currentResults.length >= settings.targetLeads;

  try {
    const tab = await getMapsTab(settings);
    if (!tab) throw new Error('Could not open a Google Maps tab');

    // Build the search list. If the user started on a Maps results page
    // without typing a prompt, scrape that page as-is.
    const parsed = LeadIntent.parseQuery(settings.query || '');
    const queries = settings.query ? [settings.query] : [null];
    let expanded = false;

    for (let qi = 0; qi < queries.length; qi++) {
      if (shouldStop || currentResults.length >= settings.targetLeads || currentRun.scanned >= settings.maxScan) break;

      const q = queries[qi];
      if (q) {
        progress(`Searching Google Maps: "${q}"`);
        await navigateTab(tab.id, `https://www.google.com/maps/search/${encodeURIComponent(q)}?hl=en`);
      }
      await injectMapsScript(tab.id);
      currentRun.searches.push(q || '(current Maps page)');

      progress(`Loading listings for "${q || 'current page'}"...`);
      const scrapeResponse = await sendTabMessageWithTimeout(tab.id, {
        type: 'START_SCRAPE',
        maxResults: Math.min(120, settings.maxScan - currentRun.scanned + 20)
      }, 180000);

      const listings = scrapeResponse?.success ? scrapeResponse.results : [];
      if (!listings.length) console.warn('No listings for', q);

      for (let i = 0; i < listings.length; i++) {
        if (shouldStop || enough() || currentRun.scanned >= settings.maxScan) break;
        while (pending.size >= PARALLEL) await Promise.race(pending);
        if (enough()) break;

        const lead = listings[i];
        const placeKey = (lead.mapsUrl || '').split('?')[0].replace(/\/data=.*$/, '') || `${lead.name}|${lead.address}`;
        if (seenPlaces.has(placeKey)) { currentRun.skippedDuplicate++; continue; }
        seenPlaces.add(placeKey);

        progress(`Checking ${currentRun.scanned + 1}: ${lead.name}`);
        const job = await processListing(tab.id, i, lead, settings, ai, cost, seenLeads);
        currentRun.scanned++;
        broadcastRun();
        if (job) {
          const p = job.catch(err => console.warn('Lead failed', lead.name, err)).finally(() => { pending.delete(p); broadcastRun(); });
          pending.add(p);
        }

        await delay(randomDelay(250, 500));
      }

      // Let running website checks finish before deciding to widen the search
      await Promise.all(pending);

      // Not enough leads yet: widen the search with nearby areas (once)
      if (!expanded && qi === queries.length - 1 && settings.query &&
          currentResults.length < settings.targetLeads && currentRun.scanned < settings.maxScan && !shouldStop) {
        expanded = true;
        const variants = await areaVariants(parsed, ai, cost);
        queries.push(...variants);
      }
    }

    currentResults.sort((a, b) => (b.intentScore - a.intentScore) || (a.evidence[0]?.daysAgo - b.evidence[0]?.daysAgo));
    finishRun(cost, shouldStop ? 'stopped' : 'complete');
    chrome.storage.local.set({ lastResults: currentResults, lastRun: currentRun });
    saveToIndexedDB(currentResults);
    broadcastMessage({ type: 'SCRAPE_COMPLETE', results: currentResults, run: currentRun });
  } catch (error) {
    console.error(error);
    finishRun(cost, 'error: ' + error.message);
    chrome.storage.local.set({ lastResults: currentResults, lastRun: currentRun });
    broadcastMessage({ type: 'SCRAPE_ERROR', error: error.message, run: currentRun });
  }

  isRunning = false;
}

// One listing: reviews -> evidence gate -> website -> email gate -> score
async function processListing(tabId, index, lead, settings, ai, cost, seenLeads) {
  const resp = await sendTabMessageWithTimeout(tabId, {
    type: 'GET_DETAIL_AND_REVIEWS',
    index,
    includeReviews: true,
    maxReviews: settings.maxReviews,
    sortMode: settings.reviewSort || 'lowest',
    expectedName: lead.name || ''
  }, 60000);
  if (!resp?.success) return;
  // Panel did not show this business: skip rather than mix up details
  if (resp.details?.mismatch) { currentRun.skippedDuplicate++; return; }
  if (resp.details) mergeDetails(lead, resp.details);
  if (resp.sortBlocked) currentRun.sortBlocked = true;
  if (resp.sortApplied) currentRun.sortApplied = resp.sortApplied;

  // Google sometimes serves a "limited view" (no Reviews tab) to signed-out
  // or automated browsers. Fail fast with a clear message instead of
  // checking hundreds of businesses with no reviews.
  if (resp.reviewsTabFound === false) {
    currentRun.noReviewsTab = (currentRun.noReviewsTab || 0) + 1;
    if (currentRun.noReviewsTab >= 3 && currentRun.noReviewsTab === currentRun.scanned + 1) {
      throw new Error('Google Maps is hiding reviews in this browser ("limited view"). Sign in to your Google account in this Chrome window, open maps.google.com once, then run again.');
    }
  }

  // 1) Review evidence (any age unless an evidence window is set)
  const recent = LeadIntent.recentReviews(resp.reviews || [], settings.reviewMonths);
  if (!recent.length) currentRun.skippedNoRecentReviews++;

  let evidence = [];
  const candidates = LeadIntent.prefilter(recent);
  if (candidates.length) {
    if (ai) {
      try {
        const out = await ai.complete(LeadIntent.buildEvidencePrompt(candidates, lead.category || 'local business'));
        cost.addAI(out.model, out.inputTokens, out.outputTokens);
        evidence = LeadIntent.validateAIEvidence(AIClient.parseJSON(out.text), candidates);
      } catch (err) {
        console.warn('AI failed, using keyword analysis:', err.message);
        evidence = LeadIntent.extractEvidenceLocal(candidates);
      }
    } else {
      evidence = LeadIntent.extractEvidenceLocal(candidates);
    }
  }
  lead.evidence = evidence.length ? LeadIntent.hydrateEvidence(evidence, recent) : [];
  if (!lead.website && !lead.phone) { currentRun.skippedNoEvidence++; return null; }

  // Steps 2-5 do not need the Maps tab: run them in the background
  return finishLead(lead, settings, cost, seenLeads);
}

async function finishLead(lead, settings, cost, seenLeads) {
  // 2) Website research: contacts, owner name, chat/booking tools
  if (lead.website) {
    progress(`Checking website: ${lead.website}`);
    try {
      const data = await researchWebsiteDeep(lead.website);
      if (data) { mergeWebsiteData(lead, data); lead.websiteResearched = true; }
    } catch (err) { console.warn('Website failed', lead.website, err); }
  }

  // Website signals: what is missing that an AI agent would handle
  const ws = LeadIntent.websiteSignals(lead);
  if (!lead.website) lead.evidence.push(LeadIntent.websiteEvidence(lead, 'noWebsite'));
  else if (ws.researched && !ws.hasChat && !ws.hasOnlineBooking) lead.evidence.push(LeadIntent.websiteEvidence(lead, 'none'));
  else if (ws.researched && !ws.hasChat) lead.evidence.push(LeadIntent.websiteEvidence(lead, 'noChat'));
  else if (ws.researched && !ws.hasOnlineBooking) lead.evidence.push(LeadIntent.websiteEvidence(lead, 'noBooking'));
  if (!lead.evidence.length) { currentRun.skippedNoEvidence++; return; }

  // 3) Email: pick best candidate, verify, fall back to next if invalid
  const site = LeadIntent.websiteDomain(lead.website || '');
  for (const candidate of LeadIntent.rankEmails(lead).slice(0, 3)) {
    const v = await LeadIntent.verifyEmail(candidate, {
      websiteDomain: site,
      millionVerifierKey: settings.millionVerifierKey,
      onPaidCheck: () => cost.addVerification()
    });
    if (v.status !== 'invalid') {
      lead.email = candidate; lead.emailStatus = v.status; lead.emailCheck = `${v.method}: ${v.reason}`;
      break;
    }
    if (!lead.email) { lead.emailStatus = 'invalid'; lead.emailCheck = `${v.method}: ${v.reason}`; }
  }
  if (lead.email && lead.emailStatus === 'invalid') { lead.email = ''; }
  if (!lead.email) { lead.emailStatus = lead.emailStatus || 'not found'; }
  // Lenient by default: keep any lead we can contact (email or phone)
  if ((settings.requireEmail && !lead.email) || (!lead.email && !lead.phone)) {
    currentRun.skippedNoEmail++; return;
  }

  // 4) De-duplicate (same phone / website / email across searches)
  const keys = [lead.phone && lead.phone.replace(/\D/g, ''), site, lead.email].filter(Boolean);
  if (keys.some(k => seenLeads.has(k))) { currentRun.skippedDuplicate++; return; }
  keys.forEach(k => seenLeads.add(k));

  // 5) Score
  const { score, breakdown } = LeadIntent.scoreIntent(lead.evidence, LeadIntent.websiteSignals(lead));
  lead.intentScore = score;
  lead.intentBreakdown = breakdown;
  lead.scoring = { score, tier: score >= 8 ? 'A' : score >= 6 ? 'B' : score >= 4 ? 'C' : 'D' };
  const hasReviewEv = lead.evidence.some(e => e.kind !== 'website');
  lead.source = 'Google Maps' + (hasReviewEv ? ' (listing + reviews)' : ' (listing)') + (lead.websiteResearched ? ' + business website' : '');
  lead.searchQuery = currentRun.searches[currentRun.searches.length - 1];

  if (currentResults.length >= settings.targetLeads) return;
  currentResults.push(lead);
  currentRun.qualified = currentResults.length;
  chrome.storage.local.set({ lastResults: currentResults });
}

async function areaVariants(parsed, ai, cost) {
  if (ai && parsed.location) {
    try {
      const out = await ai.complete(LeadIntent.areasPrompt(parsed), 500);
      cost.addAI(out.model, out.inputTokens, out.outputTokens);
      const areas = AIClient.parseJSON(out.text)?.areas;
      if (Array.isArray(areas) && areas.length) {
        return areas.slice(0, 8).map(a => `${parsed.industry} in ${a}, ${parsed.location}`);
      }
    } catch (e) { /* fall back */ }
  }
  return LeadIntent.fallbackVariants(parsed);
}

function finishRun(cost, status) {
  currentRun.finishedAt = new Date().toISOString();
  currentRun.status = status;
  currentRun.qualified = currentResults.length;
  const total = cost.total();
  currentRun.cost = {
    aiCalls: cost.aiCalls,
    inputTokens: cost.inputTokens,
    outputTokens: cost.outputTokens,
    aiCostUsd: round4(cost.aiCostUsd),
    paidVerifications: cost.paidVerifications,
    verifyCostUsd: round4(cost.verifyCostUsd),
    scrapingCostUsd: 0,
    totalUsd: round4(total),
    costPerLeadUsd: currentResults.length ? round4(total / currentResults.length) : null
  };
}

const round4 = n => Math.round(n * 10000) / 10000;

function progress(status) {
  broadcastMessage({
    type: 'SCRAPE_PROGRESS',
    current: currentResults.length,
    total: currentRun?.targetLeads || 40,
    status,
    run: currentRun
  });
}

function broadcastRun() {
  chrome.storage.local.set({ lastRun: currentRun });
}

// ============================================================
// Tab helpers
// ============================================================
async function getMapsTab(settings) {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && /google\.[a-z.]+\/maps/.test(active.url || '')) return active;
  if (!settings.query) {
    throw new Error('Type a search (e.g. "Dental clinics in Sydney") or open a Google Maps results page');
  }
  return chrome.tabs.create({ url: 'https://www.google.com/maps?hl=en', active: true });
}

function navigateTab(tabId, url) {
  return new Promise((resolve) => {
    const timer = setTimeout(done, 30000);
    function done() {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      setTimeout(resolve, 3500); // let Maps render the results feed
    }
    function listener(id, info) {
      if (id === tabId && info.status === 'complete') done();
    }
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.update(tabId, { url });
  });
}

async function injectMapsScript(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/google-maps-scraper.js'] });
  } catch (e) {
    console.warn('Content script injection note:', e.message);
  }
  await delay(500);
}

// ============================================================
// Data merging helpers
// ============================================================

// Merge Google Maps detail panel data into a lead
function mergeDetails(lead, details) {
  // Prefer detail panel data for these fields (more accurate)
  if (details.phone) lead.phone = details.phone;
  if (details.fullAddress) {
    lead.fullAddress = details.fullAddress;
    parseAddress(lead);
  }
  if (details.website) lead.website = details.website;
  if (details.hours) lead.hours = details.hours;
  if (details.rating) lead.rating = details.rating;
  if (details.reviewCount) lead.reviewCount = details.reviewCount;
  if (details.category) lead.category = details.category;
  if (details.placeId) lead.placeId = details.placeId;
  if (details.plusCode) lead.plusCode = details.plusCode;
  if (details.mapsUrl) lead.mapsUrl = details.mapsUrl;
  if (details.detailName && !lead.name) lead.name = details.detailName;
}

// Merge website research data - only fill in missing fields, don't overwrite Google Maps data
// Reject "owner names" that are really business names, places or job words
function looksLikePersonName(name, lead) {
  if (!name) return false;
  const n = name.trim();
  const words = n.split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  if (!words.every(w => /^(dr\.?|[A-Z][a-zA-Z'’-]*[a-z][a-zA-Z'’-]*|[A-Z]\.?)$/i.test(w) && /^[A-Z]/.test(w.replace(/^dr\.?$/i, 'Dr')))) return false;
  const bad = /\b(dental|dentist|dentistry|surgery|clinic|clinics|centre|center|medical|health|practice|group|studio|studios|fitness|gym|realty|real|estate|property|properties|agency|team|services|solutions|company|pty|ltd|sydney|melbourne|brisbane|perth|adelaide|australia|street|road|our|the|and|about|contact|home|welcome|meet|book|online|principal|director|owner|manager|founder)\b/i;
  if (bad.test(n)) return false;
  const bizWords = new Set(String(lead.name || '').toLowerCase().split(/\W+/).filter(w => w.length > 3));
  if (words.some(w => bizWords.has(w.toLowerCase()))) return false;
  return true;
}

function mergeWebsiteData(lead, data) {
  if (data.ownerName && !looksLikePersonName(data.ownerName, lead)) { data.ownerName = null; data.ownerTitle = null; }
  if (data.ownerName && !lead.ownerName) lead.ownerName = data.ownerName;
  if (data.ownerTitle && !lead.ownerTitle) lead.ownerTitle = data.ownerTitle;
  if (data.ownerEmail && !lead.ownerEmail) lead.ownerEmail = data.ownerEmail;
  if (data.ownerLinkedIn && !lead.ownerLinkedIn) lead.ownerLinkedIn = data.ownerLinkedIn;
  if (data.teamSize && !lead.teamSize) lead.teamSize = data.teamSize;
  if (data.teamMembers?.length > 0 && !lead.teamMembers?.length) lead.teamMembers = data.teamMembers;
  if (data.contactEmail && !lead.contactEmail) lead.contactEmail = data.contactEmail;
  if (data.allEmails?.length) lead.allEmails = [...new Set([...(lead.allEmails || []), ...data.allEmails])];
  if (data.mailtoEmails?.length) lead.mailtoEmails = [...new Set([...(lead.mailtoEmails || []), ...data.mailtoEmails])];
  if (data.contactFormUrl && !lead.contactFormUrl) lead.contactFormUrl = data.contactFormUrl;
  if (data.companyLinkedIn && !lead.companyLinkedIn) lead.companyLinkedIn = data.companyLinkedIn;
  if (data.technologies?.length > 0) {
    lead.technologies = [...new Set([...(lead.technologies || []), ...data.technologies])];
  }
  if (data.yearFounded && !lead.yearFounded) lead.yearFounded = data.yearFounded;
  if (data.services?.length > 0 && !lead.services?.length) lead.services = data.services;
  if (data.socialLinks && Object.keys(data.socialLinks).length > 0) {
    lead.socialLinks = { ...(lead.socialLinks || {}), ...data.socialLinks };
  }
  // Fill in phone from website if Google Maps didn't have it
  if (data.phone && !lead.phone) lead.phone = data.phone;
}

// ============================================================
// Website research - visits homepage + subpages (team, about, contact)
// ============================================================

async function researchWebsiteDeep(url) {
  if (!url.startsWith('http')) url = 'https://' + url;

  // Fast path: download pages directly (about 1-3 s per site)
  let fast = null;
  try { fast = await SiteFetch.research(url); } catch (e) { fast = null; }
  if (fast && fast.allEmails.length) return fast;

  // Slow path only for JavaScript-built or fetch-blocked sites: homepage in a tab
  if (fast && !fast.jsHeavy) return fast;
  const slow = await scrapeOnePage(url, 'homepage');
  if (!slow) return fast;
  if (fast) {
    slow.technologies = [...new Set([...(slow.technologies || []), ...fast.technologies])];
    if (!slow.ownerName && fast.ownerName) { slow.ownerName = fast.ownerName; slow.ownerTitle = fast.ownerTitle; }
    if (!slow.phone && fast.phone) slow.phone = fast.phone;
  }
  return slow;
}

async function researchWebsiteTabs(url) {

  // Research homepage
  const homepageData = await scrapeOnePage(url, 'homepage');
  if (!homepageData) return null;

  const result = { ...homepageData };
  const subpages = homepageData.subpageUrls || {};

  // Visit ONE subpage — prefer team > about (best for owner info)
  const subpageUrl = subpages.team || subpages.about;
  if (subpageUrl && !shouldStop) {
    const subData = await scrapeOnePage(subpageUrl, 'team');
    if (subData) {
      if (subData.ownerName) { result.ownerName = subData.ownerName; result.ownerTitle = subData.ownerTitle; }
      if (subData.ownerEmail) result.ownerEmail = subData.ownerEmail;
      if (subData.ownerLinkedIn) result.ownerLinkedIn = subData.ownerLinkedIn;
      if (subData.teamSize) result.teamSize = subData.teamSize;
      if (subData.teamMembers?.length > 0) result.teamMembers = subData.teamMembers;
      if (subData.companyLinkedIn) result.companyLinkedIn = subData.companyLinkedIn;
      if (subData.contactEmail && !result.contactEmail) result.contactEmail = subData.contactEmail;
      result.allEmails = [...(result.allEmails || []), ...(subData.allEmails || [])];
      result.technologies = [...new Set([...(result.technologies || []), ...(subData.technologies || [])])];
    }
  }

  // Contact page — the most likely place for a business email
  if (subpages.contact && subpages.contact !== subpageUrl && !shouldStop) {
    const contactData = await scrapeOnePage(subpages.contact, 'contact');
    if (contactData) {
      if (contactData.contactEmail && !result.contactEmail) result.contactEmail = contactData.contactEmail;
      result.allEmails = [...(result.allEmails || []), ...(contactData.allEmails || [])];
      result.technologies = [...new Set([...(result.technologies || []), ...(contactData.technologies || [])])];
    }
  }

  // Still no email: try the common contact URLs directly
  if (!result.contactEmail && !(result.allEmails || []).length && !shouldStop) {
    const origin = new URL(url).origin;
    for (const p of ['/contact-us', '/contact']) {
      if (subpages.contact && subpages.contact.replace(/\/$/, '').endsWith(p)) continue;
      const d = await scrapeOnePage(origin + p, 'contact');
      if (d && (d.contactEmail || d.allEmails?.length)) {
        result.contactEmail = d.contactEmail || d.allEmails[0];
        result.allEmails = [...(result.allEmails || []), ...(d.allEmails || [])];
        break;
      }
    }
  }

  result.allEmails = [...new Set(result.allEmails || [])];
  return result;
}

// Open a page in a background tab, inject scraper, extract data, close tab
function scrapeOnePage(url, mode = 'full') {
  return new Promise(async (resolve) => {
    let tabId = null;
    let started = false;
    let finished = false;

    const finish = (data) => {
      if (finished) return;
      finished = true;
      clearTimeout(hardTimeout);
      clearTimeout(softTimer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      if (tabId) chrome.tabs.remove(tabId).catch(() => {});
      resolve(data);
    };

    // Scrape once the page is complete, or after 7s with whatever has
    // rendered (heavy sites often never reach "complete" quickly).
    const scrape = () => {
      if (started || finished) return;
      started = true;
      setTimeout(() => {
        chrome.scripting.executeScript({ target: { tabId }, files: ['content/website-scraper.js'] })
          .then(() => chrome.tabs.sendMessage(tabId, { type: 'RESEARCH_WEBSITE', mode }))
          .then(response => finish(response?.success ? response.data : null))
          .catch(() => finish(null));
      }, 800);
    };

    const onUpdated = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') scrape();
    };

    const hardTimeout = setTimeout(() => finish(null), 16000);
    const softTimer = setTimeout(scrape, 7000);

    try {
      chrome.tabs.onUpdated.addListener(onUpdated);
      const tab = await chrome.tabs.create({ url, active: false });
      tabId = tab.id;
    } catch (err) {
      finish(null);
    }
  });
}


// ============================================================
// Address parsing (Australia first, then US)
// ============================================================
function parseAddress(lead) {
  const addr = lead.fullAddress || lead.address || '';
  if (!addr) return;

  // "1/23 King St, Sydney NSW 2000" or "... Sydney NSW 2000, Australia"
  let m = addr.match(/^(.*?),\s*([^,]+?)\s+(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\s+(\d{4})/i);
  if (m) {
    lead.address = m[1].trim();
    lead.city = m[2].trim();
    lead.state = m[3].toUpperCase();
    lead.zip = m[4];
    return;
  }
  // US: "123 Main St, City, ST 12345"
  m = addr.match(/^(.+),\s*([^,]+),\s*([A-Z]{2})\s*(\d{5}(?:-\d{4})?)?\s*$/);
  if (m) {
    lead.address = m[1].trim();
    lead.city = m[2].trim();
    lead.state = m[3].trim();
    lead.zip = m[4]?.trim() || '';
  }
}

function getAIProviderConfig(settings) {
  const provider = settings.aiProvider || 'anthropic';
  let apiKey = null;
  if (provider === 'openai') apiKey = settings.openaiKey;
  else if (provider === 'google') apiKey = settings.googleKey;
  else apiKey = settings.anthropicKey;
  return { provider, apiKey: apiKey || null };
}


// ============================================================
// IndexedDB persistence
// ============================================================

function saveToIndexedDB(results) {
  const request = indexedDB.open('LeadScraperDB', 1);
  request.onupgradeneeded = (event) => {
    const db = event.target.result;
    if (!db.objectStoreNames.contains('leads')) {
      const store = db.createObjectStore('leads', { keyPath: 'id', autoIncrement: true });
      store.createIndex('name', 'name', { unique: false });
      store.createIndex('scrapedAt', 'scrapedAt', { unique: false });
    }
    if (!db.objectStoreNames.contains('sessions')) {
      db.createObjectStore('sessions', { keyPath: 'id', autoIncrement: true });
    }
  };
  request.onsuccess = (event) => {
    const db = event.target.result;
    const tx = db.transaction(['leads', 'sessions'], 'readwrite');
    tx.objectStore('sessions').add({
      date: new Date().toISOString(),
      count: results.length
    });
    const store = tx.objectStore('leads');
    for (const lead of results) {
      store.add(lead);
    }
  };
}

// ============================================================
// Clear data
// ============================================================

function clearData() {
  chrome.storage.local.remove(['lastResults', 'lastRun']);
  currentRun = null;
  const request = indexedDB.open('LeadScraperDB', 1);
  request.onsuccess = (event) => {
    const db = event.target.result;
    if (db.objectStoreNames.contains('leads')) {
      db.transaction('leads', 'readwrite').objectStore('leads').clear();
    }
  };
  currentResults = [];
}

// ============================================================
// Helpers
// ============================================================

function sendTabMessage(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) {
        console.warn('sendTabMessage error:', chrome.runtime.lastError.message);
        resolve(null);
      } else {
        resolve(response);
      }
    });
  });
}

// sendTabMessage with a hard timeout — prevents hanging forever if content script crashes
function sendTabMessageWithTimeout(tabId, message, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      console.warn(`Message timed out after ${timeoutMs}ms:`, message.type);
      resolve(null);
    }, timeoutMs);

    sendTabMessage(tabId, message).then((response) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

function broadcastMessage(message) {
  chrome.runtime.sendMessage(message).catch(() => {});
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function randomDelay(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
});

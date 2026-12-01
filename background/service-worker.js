// Background service worker - orchestrates scraping pipeline

importScripts('../lib/ai-analysis.js');

let isRunning = false;
let shouldStop = false;
let currentResults = [];

// Listen for messages from popup, content scripts, and side panel
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message.type) {
    case 'START_FULL_SCRAPE':
      startFullScrape(message.settings);
      break;

    case 'STOP_SCRAPE':
      shouldStop = true;
      isRunning = false;
      break;

    case 'GET_STATUS':
      sendResponse({ isRunning, resultCount: currentResults.length });
      return true;

    case 'EXPORT':
      // Handled directly in popup/sidepanel (they have DOM access)
      break;

    case 'CLEAR_DATA':
      clearData();
      break;

    case 'GET_RESULTS':
      sendResponse({ results: currentResults });
      return true;

    case 'DELETE_LEAD':
      currentResults = currentResults.filter(r => r.mapsUrl !== message.mapsUrl);
      chrome.storage.local.set({ lastResults: currentResults });
      break;

    case 'UPDATE_LEAD':
      const idx = currentResults.findIndex(r => r.mapsUrl === message.lead.mapsUrl);
      if (idx !== -1) {
        currentResults[idx] = { ...currentResults[idx], ...message.lead };
        chrome.storage.local.set({ lastResults: currentResults });
      }
      break;
  }
});

// ============================================================
// Main scraping pipeline
// ============================================================
async function startFullScrape(settings) {
  if (isRunning) return;
  isRunning = true;
  shouldStop = false;
  currentResults = [];

  try {
    // Step 1: Verify we're on Google Maps
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url.includes('google.com/maps')) {
      broadcastMessage({ type: 'SCRAPE_ERROR', error: 'Not on Google Maps' });
      isRunning = false;
      return;
    }

    // Step 2: Inject content script (needed after extension reload or first install)
    broadcastMessage({
      type: 'SCRAPE_PROGRESS', current: 0, total: settings.maxResults,
      status: 'Preparing...'
    });

    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content/google-maps-scraper.js']
      });
    } catch (injectErr) {
      // May fail if already injected or if page blocks it — that's OK, try messaging anyway
      console.warn('Content script injection note:', injectErr.message);
    }

    await delay(500);

    // Step 3: Scrape listing cards
    broadcastMessage({
      type: 'SCRAPE_PROGRESS', current: 0, total: settings.maxResults,
      status: 'Scrolling to load listings...'
    });

    const scrapeResponse = await sendTabMessage(tab.id, {
      type: 'START_SCRAPE',
      maxResults: settings.maxResults
    });

    if (!scrapeResponse) {
      broadcastMessage({
        type: 'SCRAPE_ERROR',
        error: 'Could not connect to Google Maps tab. Please refresh the Google Maps page and try again.'
      });
      isRunning = false;
      return;
    }

    if (!scrapeResponse.success || shouldStop) {
      broadcastMessage({
        type: 'SCRAPE_ERROR',
        error: scrapeResponse.error || (shouldStop ? 'Stopped by user' : 'Scraping failed — check that you have search results visible on the map')
      });
      isRunning = false;
      return;
    }

    currentResults = scrapeResponse.results;
    const total = currentResults.length;

    // Step 4: SINGLE LOOP — click each listing once, get details + reviews together
    for (let i = 0; i < total; i++) {
      if (shouldStop) break;

      broadcastMessage({
        type: 'SCRAPE_PROGRESS', current: i + 1, total,
        status: `Details${settings.analyzeReviews ? ' + reviews' : ''}: ${i + 1}/${total} — ${currentResults[i].name}`
      });

      try {
        const resp = await sendTabMessageWithTimeout(tab.id, {
          type: 'GET_DETAIL_AND_REVIEWS',
          index: i,
          includeReviews: settings.analyzeReviews,
          maxReviews: 20
        }, 25000); // 25s timeout per listing

        if (resp?.success) {
          if (resp.details) mergeDetails(currentResults[i], resp.details);
          if (resp.reviews && resp.reviews.length > 0) {
            currentResults[i].reviews = resp.reviews;
            const { provider, apiKey } = getAIProviderConfig(settings);
            const useAI = settings.aiAnalysis !== false && !!apiKey;
            if (useAI) {
              const analyzer = new ReviewAnalyzer({ provider, apiKey });
              currentResults[i].analysis = await analyzer.analyzeWithAI(
                resp.reviews,
                currentResults[i].category || 'business'
              );
            } else {
              currentResults[i].analysis = analyzeReviewsLocally(resp.reviews);
            }
          }
        }
      } catch (err) {
        console.error(`Failed for ${currentResults[i].name}:`, err);
      }

      // Save progress every 10 leads so data isn't lost on crash
      if (i % 10 === 9) {
        chrome.storage.local.set({ lastResults: currentResults });
      }

      // Tighter delay when we're not doing reviews — the per-listing work is
      // much shorter, so Google Maps is less likely to throttle.
      const fastPath = !settings.analyzeReviews;
      await delay(fastPath ? randomDelay(400, 800) : randomDelay(800, 1500));
    }

    // Save after details+reviews pass
    chrome.storage.local.set({ lastResults: currentResults });

    // Step 5: Research websites — 2 at a time in parallel
    if (settings.researchWebsites && !shouldStop) {
      const websiteLeads = currentResults
        .map((lead, i) => ({ lead, i }))
        .filter(({ lead }) => lead.website);

      for (let batch = 0; batch < websiteLeads.length; batch += 2) {
        if (shouldStop) break;

        const chunk = websiteLeads.slice(batch, batch + 2);

        broadcastMessage({
          type: 'SCRAPE_PROGRESS',
          current: Math.min(batch + 2, websiteLeads.length),
          total: websiteLeads.length,
          status: `Researching websites: ${Math.min(batch + 2, websiteLeads.length)}/${websiteLeads.length}`
        });

        // Run 2 website researches in parallel
        const promises = chunk.map(async ({ lead, i }) => {
          try {
            const data = await researchWebsiteDeep(lead.website);
            if (data) mergeWebsiteData(currentResults[i], data);
          } catch (err) {
            console.error(`Website failed for ${lead.website}:`, err);
          }
        });

        await Promise.all(promises);

        // Save progress every batch
        chrome.storage.local.set({ lastResults: currentResults });

        await delay(randomDelay(500, 1000));
      }
    }

    // Step 6: Score all leads
    currentResults = currentResults.map(lead => {
      lead.scoring = scoreLead(lead);
      return lead;
    });

    currentResults.sort((a, b) => (b.scoring?.score || 0) - (a.scoring?.score || 0));

    chrome.storage.local.set({ lastResults: currentResults });
    saveToIndexedDB(currentResults);

    broadcastMessage({ type: 'SCRAPE_COMPLETE', results: currentResults });

  } catch (error) {
    broadcastMessage({ type: 'SCRAPE_ERROR', error: error.message });
  }

  isRunning = false;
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
function mergeWebsiteData(lead, data) {
  if (data.ownerName && !lead.ownerName) lead.ownerName = data.ownerName;
  if (data.ownerTitle && !lead.ownerTitle) lead.ownerTitle = data.ownerTitle;
  if (data.ownerEmail && !lead.ownerEmail) lead.ownerEmail = data.ownerEmail;
  if (data.ownerLinkedIn && !lead.ownerLinkedIn) lead.ownerLinkedIn = data.ownerLinkedIn;
  if (data.teamSize && !lead.teamSize) lead.teamSize = data.teamSize;
  if (data.teamMembers?.length > 0 && !lead.teamMembers?.length) lead.teamMembers = data.teamMembers;
  if (data.contactEmail && !lead.contactEmail) lead.contactEmail = data.contactEmail;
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
    }
  }

  return result;
}

// Open a page in a background tab, inject scraper, extract data, close tab
function scrapeOnePage(url, mode = 'full') {
  return new Promise(async (resolve) => {
    let tabId = null;

    // 10s hard timeout — if the page is slow, move on
    const timeout = setTimeout(() => {
      if (tabId) chrome.tabs.remove(tabId).catch(() => {});
      resolve(null);
    }, 10000);

    try {
      const tab = await chrome.tabs.create({ url, active: false });
      tabId = tab.id;

      const onUpdated = (updatedTabId, changeInfo) => {
        if (updatedTabId !== tabId || changeInfo.status !== 'complete') return;
        chrome.tabs.onUpdated.removeListener(onUpdated);

        // 600ms for JS to render, then scrape
        setTimeout(() => {
          chrome.scripting.executeScript({
            target: { tabId },
            files: ['content/website-scraper.js']
          }).then(() => {
            return chrome.tabs.sendMessage(tabId, { type: 'RESEARCH_WEBSITE', mode });
          }).then((response) => {
            clearTimeout(timeout);
            chrome.tabs.remove(tabId).catch(() => {});
            resolve(response?.success ? response.data : null);
          }).catch(() => {
            clearTimeout(timeout);
            chrome.tabs.remove(tabId).catch(() => {});
            resolve(null);
          });
        }, 600);
      };

      chrome.tabs.onUpdated.addListener(onUpdated);
    } catch (err) {
      clearTimeout(timeout);
      if (tabId) chrome.tabs.remove(tabId).catch(() => {});
      resolve(null);
    }
  });
}

// ============================================================
// Address parsing
// ============================================================

function parseAddress(lead) {
  const addr = lead.fullAddress || lead.address || '';
  if (!addr) return;

  // Try: "123 Main St, City, ST 12345"
  let match = addr.match(/^(.+),\s*([^,]+),\s*([A-Z]{2})\s*(\d{5}(?:-\d{4})?)\s*$/);
  if (!match) {
    // Try: "123 Main St, City, ST"
    match = addr.match(/^(.+),\s*([^,]+),\s*([A-Z]{2})\s*$/);
  }
  if (!match) {
    // Try: "City, ST 12345"
    match = addr.match(/^(.+),\s*([A-Z]{2})\s*(\d{5}(?:-\d{4})?)\s*$/);
    if (match) {
      lead.city = match[1].trim();
      lead.state = match[2].trim();
      lead.zip = match[3]?.trim() || '';
      return;
    }
  }

  if (match) {
    lead.address = match[1].trim();
    lead.city = match[2].trim();
    lead.state = match[3].trim();
    lead.zip = match[4]?.trim() || '';
  }
}

// ============================================================
// Review analysis
// ============================================================

function getAIProviderConfig(settings) {
  const provider = settings.aiProvider || 'anthropic';
  let apiKey = null;
  if (provider === 'openai') apiKey = settings.openaiKey;
  else if (provider === 'google') apiKey = settings.googleKey;
  else apiKey = settings.anthropicKey;
  return { provider, apiKey: apiKey || null };
}

function analyzeReviewsLocally(reviews) {
  const analysis = {
    positiveThemes: [],
    negativeThemes: [],
    painPoints: [],
    responsivenessIssues: false,
    availabilityIssues: false,
    followupIssues: false,
    technologyIssues: false,
    staffingIssues: false,
    sentimentScore: 0,
    voiceAIFit: false,
    automationFit: false,
    summary: ''
  };

  if (!reviews || reviews.length === 0) return analysis;

  const painKeywords = {
    responsiveness: ['slow', 'no response', 'didn\'t respond', 'never responded', 'didn\'t call back', 'no call back', 'waiting for', 'unreachable', 'hard to get ahold', 'never heard back', 'ignored', 'unresponsive', 'took forever', 'days to respond', 'weeks to respond'],
    availability: ['after hours', 'closed', 'unavailable', 'voicemail', 'busy', 'hard to reach', 'missed call', 'never available', 'couldn\'t reach', 'office hours only', 'no one answered', 'no answer', 'always busy'],
    followup: ['follow up', 'follow-up', 'forgot', 'dropped the ball', 'fell through', 'never called back', 'ghosted', 'abandoned', 'no update', 'never followed', 'lost my file', 'no followup'],
    technology: ['outdated', 'old school', 'paperwork', 'manual', 'fax', 'old system', 'ancient', 'no online', 'can\'t do online', 'not tech', 'old fashioned'],
    staffing: ['understaffed', 'short staffed', 'overwhelmed', 'overworked', 'too busy', 'turnover', 'new person every', 'keeps losing staff', 'different person every time', 'high turnover']
  };

  const positiveKeywords = {
    professional: ['professional', 'knowledgeable', 'expert', 'experienced'],
    responsive: ['responsive', 'quick response', 'fast response', 'answered immediately', 'prompt'],
    friendly: ['friendly', 'kind', 'patient', 'caring', 'helpful', 'courteous'],
    efficient: ['efficient', 'smooth', 'seamless', 'easy process', 'streamlined'],
    trustworthy: ['honest', 'trustworthy', 'reliable', 'dependable', 'transparent']
  };

  let positiveCount = 0;
  let negativeCount = 0;

  for (const review of reviews) {
    const text = (review.text || '').toLowerCase();
    const rating = review.rating || 3;

    if (rating >= 4) positiveCount++;
    if (rating <= 2) negativeCount++;

    // Pain points in low-rated reviews
    if (rating <= 3) {
      for (const [category, keywords] of Object.entries(painKeywords)) {
        if (keywords.some(kw => text.includes(kw))) {
          analysis[`${category}Issues`] = true;
          if (!analysis.painPoints.includes(category)) {
            analysis.painPoints.push(category);
          }
        }
      }
    }

    // Positive themes in high-rated reviews
    if (rating >= 4) {
      for (const [theme, keywords] of Object.entries(positiveKeywords)) {
        if (keywords.some(kw => text.includes(kw)) && !analysis.positiveThemes.includes(theme)) {
          analysis.positiveThemes.push(theme);
        }
      }
    }
  }

  const total = reviews.length;
  const scored = positiveCount + negativeCount;
  analysis.sentimentScore = scored > 0 ? Math.round((positiveCount / scored) * 10) : 5;
  analysis.negativeThemes = [...analysis.painPoints];
  analysis.voiceAIFit = analysis.responsivenessIssues || analysis.availabilityIssues;
  analysis.automationFit = analysis.followupIssues || analysis.technologyIssues;

  if (analysis.painPoints.length > 0) {
    const painMap = {
      responsiveness: 'slow response times',
      availability: 'availability/after-hours issues',
      followup: 'follow-up problems',
      technology: 'outdated systems',
      staffing: 'staffing challenges'
    };
    const descriptions = analysis.painPoints.map(p => painMap[p]);
    analysis.summary = `Reviews indicate ${descriptions.join(', ')}. ${negativeCount} of ${total} reviews mention these issues.`;
  } else if (negativeCount === 0) {
    analysis.summary = 'Mostly positive reviews with no clear pain points identified.';
  } else {
    analysis.summary = `${negativeCount} negative reviews found but no specific operational patterns identified.`;
  }

  return analysis;
}

// ============================================================
// Lead scoring
// ============================================================

function scoreLead(lead) {
  let score = 0;
  const breakdown = {};

  // Review count (10-200 ideal)
  if (lead.reviewCount >= 10 && lead.reviewCount <= 200) {
    breakdown.reviewCount = 15; score += 15;
  } else if (lead.reviewCount > 200) {
    breakdown.reviewCount = 8; score += 8;
  }

  // Rating (3.0-4.5 ideal)
  if (lead.rating >= 3.0 && lead.rating <= 4.5) {
    breakdown.rating = 20; score += 20;
  } else if (lead.rating > 4.5) {
    breakdown.rating = 14; score += 14;
  } else if (lead.rating > 0 && lead.rating < 3.0) {
    breakdown.rating = 10; score += 10;
  }

  // Team size (5-50 ideal)
  if (lead.teamSize >= 5 && lead.teamSize <= 50) {
    breakdown.teamSize = 15; score += 15;
  } else if (lead.teamSize > 50) {
    breakdown.teamSize = 8; score += 8;
  } else if (lead.teamSize > 0) {
    breakdown.teamSize = 5; score += 5;
  }

  // Has website
  if (lead.website) {
    breakdown.hasWebsite = 10; score += 10;
  }

  // Has owner info (more info = higher score)
  const ownerFields = [lead.ownerName, lead.ownerEmail, lead.ownerLinkedIn].filter(Boolean).length;
  if (ownerFields >= 2) {
    breakdown.hasOwnerInfo = 15; score += 15;
  } else if (ownerFields === 1) {
    breakdown.hasOwnerInfo = 9; score += 9;
  }

  // Has pain points
  if (lead.analysis?.painPoints?.length > 0) {
    const pts = Math.min(lead.analysis.painPoints.length, 3);
    breakdown.hasPainPoints = Math.round(25 * (pts / 3));
    score += breakdown.hasPainPoints;

    if (lead.analysis.voiceAIFit) { breakdown.voiceAIFit = 10; score += 10; }
    if (lead.analysis.automationFit) { breakdown.automationFit = 10; score += 10; }
  }

  const finalScore = Math.min(Math.round(score), 100);
  let tier = 'D';
  if (finalScore >= 80) tier = 'A';
  else if (finalScore >= 60) tier = 'B';
  else if (finalScore >= 40) tier = 'C';

  return { score: finalScore, breakdown, tier };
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
  chrome.storage.local.remove(['lastResults']);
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

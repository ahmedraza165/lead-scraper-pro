// Google Maps content script - extracts business listings, details and reviews
// Guarded so a second injection (manifest + executeScript) is a no-op.
if (!window.__leadScraperMapsLoaded) {
window.__leadScraperMapsLoaded = true;


class GoogleMapsScraper {
  constructor() {
    this.results = [];
  }

  async waitForElement(selector, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      const interval = setInterval(() => {
        const element = document.querySelector(selector);
        if (element) {
          clearInterval(interval);
          resolve(element);
        } else if (Date.now() - startTime > timeout) {
          clearInterval(interval);
          reject(new Error(`Timeout waiting for ${selector}`));
        }
      }, 100);
    });
  }

  // Try multiple selectors, return first match
  queryFirst(parent, selectors) {
    for (const sel of selectors) {
      try {
        const el = parent.querySelector(sel);
        if (el) return el;
      } catch (e) { continue; }
    }
    return null;
  }

  // Return the unique, real listing container elements currently in the DOM.
  // Using a single selector prevents double-counting (Nv2PK container + its
  // child a.hfpxzc anchor would otherwise both match a combined selector).
  getListingElements() {
    const root = document;
    let elements = Array.from(root.querySelectorAll('[class*="Nv2PK"]'));
    if (elements.length === 0) elements = Array.from(root.querySelectorAll('a.hfpxzc'));
    if (elements.length === 0) elements = Array.from(root.querySelectorAll('[class*="lI9IFe"]'));
    return elements;
  }

  // Extract basic data from a listing card in the results panel
  extractBusinessData(element) {
    try {
      // Business name - try multiple selectors
      const nameEl = this.queryFirst(element, [
        '[class*="fontHeadlineSmall"]',
        '[class*="qBF1Pd"]',
        'a[aria-label]',
        '.fontHeadlineSmall'
      ]);
      const name = nameEl?.textContent?.trim() || nameEl?.getAttribute('aria-label')?.trim();
      if (!name) return null;

      // Rating
      const ratingEl = this.queryFirst(element, [
        '[class*="MW4etd"]',
        'span[role="img"]',
        '[class*="ZkP5Je"]'
      ]);
      const ratingText = ratingEl?.textContent?.trim() ||
        ratingEl?.getAttribute('aria-label')?.match(/([\d.]+)/)?.[1];

      // Review count
      const reviewEl = this.queryFirst(element, [
        '[class*="UY7F9"]',
        'span[aria-label*="review"]'
      ]);
      const reviewText = reviewEl?.textContent || reviewEl?.getAttribute('aria-label') || '';
      const reviewCount = parseInt((reviewText.match(/[\d,]+/) || ['0'])[0].replace(/,/g, '')) || 0;

      // Category and other info from the info spans
      const infoSpans = element.querySelectorAll('[class*="W4Efsd"]');
      let category = '';
      let address = '';
      let phone = '';
      let statusText = '';

      for (const span of infoSpans) {
        const text = (span.textContent || '').trim();
        // Phone detection
        const phoneMatch = text.match(/(\+?1?\s*\(?[0-9]{3}\)?[-.\s]?[0-9]{3}[-.\s]?[0-9]{4})/);
        if (phoneMatch) {
          phone = phoneMatch[1].trim();
        }
        // Category is usually the first short text without numbers
        if (!category && text.length < 50 && !/\d{3}/.test(text) && !text.includes('·')) {
          const firstSpan = span.querySelector('span > span');
          if (firstSpan) category = firstSpan.textContent.trim();
        }
        // Address usually has street indicators or comma-separated parts
        if (/\d+\s+\w+/.test(text) && /,/.test(text)) {
          address = text.replace(phone, '').replace(/[·•]/g, '').replace(/\s+/g, ' ').trim();
        }
        // Open/closed status
        if (/open|closed|hours/i.test(text)) {
          statusText = text.trim();
        }
      }

      // Google Maps URL - try the main link
      const nameLink = this.queryFirst(element, [
        'a[href*="/maps/place/"]',
        'a[data-item-id]',
        'a.hfpxzc'
      ]);
      const mapsUrl = nameLink?.href || '';

      // Website - may or may not be visible on the card
      const websiteBtn = this.queryFirst(element, [
        'a[data-value="Website"]',
        'a[aria-label*="Website"]',
        'a[href]:not([href*="google"])'
      ]);
      const website = websiteBtn?.href || null;

      return {
        name,
        rating: parseFloat(ratingText) || null,
        reviewCount,
        category: category || '',
        address,
        phone,
        website,
        mapsUrl,
        statusText,
        scrapedAt: new Date().toISOString()
      };
    } catch (error) {
      console.error('Error extracting business data:', error);
      return null;
    }
  }

  async scrollAndLoad(maxResults = 100) {
    // Find the scrollable results panel
    const feedSelectors = [
      '[role="feed"]',
      'div[aria-label*="Results"]',
      '.m6QErb.DxyBCb',
      '.m6QErb'
    ];

    let resultsContainer = null;
    for (const selector of feedSelectors) {
      try {
        resultsContainer = await this.waitForElement(selector, 5000);
        if (resultsContainer) break;
      } catch (e) { continue; }
    }

    if (!resultsContainer) {
      throw new Error('Could not find results container. Make sure you are on a Google Maps search results page.');
    }

    let previousCount = 0;
    let peakCount = 0;
    let staleRounds = 0;
    // Allow many stale rounds — Google Maps loads batches of ~20 and can take
    // several seconds between batches; we need patience. Stop only when we
    // see the real end-of-list text or hit maxResults.
    const maxStaleRounds = 30;
    let reachedEnd = false;

    while (staleRounds < maxStaleRounds && !reachedEnd) {
      // Scroll strategy escalates with stale rounds:
      //   fresh rounds      → smooth incremental scroll (mimics user behavior)
      //   mildly stale      → jump to container bottom (scrollHeight)
      //   deeply stale      → scroll the last listing into view, which is the
      //                       most reliable way to trigger Google's lazy load.
      if (staleRounds > 4) {
        const all = this.getListingElements();
        const last = all[all.length - 1];
        if (last) {
          last.scrollIntoView({ block: 'end', behavior: 'instant' });
        } else {
          resultsContainer.scrollTop = resultsContainer.scrollHeight;
        }
      } else if (staleRounds > 1) {
        resultsContainer.scrollTop = resultsContainer.scrollHeight;
      } else {
        const scrollDistance = 600 + Math.random() * 600;
        resultsContainer.scrollBy({ top: scrollDistance, behavior: 'smooth' });
      }

      // Wait for Google to load the next batch
      await this.delay(1200 + Math.random() * 800);

      // Count currently loaded unique listings (same helper used at extraction
      // time, so the "target reached" check reflects real businesses).
      const currentCount = this.getListingElements().length;

      if (currentCount >= maxResults) break;

      // Safety: if the count ever drops significantly below the peak, something
      // destructive happened (e.g. navigation reset the panel). Stop before we
      // lose more listings.
      if (peakCount >= 5 && currentCount < peakCount * 0.5) {
        console.warn('Listing count dropped unexpectedly — aborting scroll');
        break;
      }
      if (currentCount > peakCount) peakCount = currentCount;

      // End-of-list detection by text. Google Maps renders the literal string
      // "You've reached the end of the list." at the bottom of the feed.
      // Matching is forgiving of curly apostrophes, missing "the", and variants.
      const containerText = resultsContainer.innerText || '';
      if (/you.{0,2}ve reached the end|end of (?:the )?list|no more results|no results found/i.test(containerText)) {
        reachedEnd = true;
        break;
      }

      // Track stale rounds — if count hasn't changed, loading might be in-progress
      if (currentCount === previousCount) {
        staleRounds++;
        // Give progressively more time on deep stale rounds.
        if (staleRounds > 3) {
          await this.delay(1000);
        }
      } else {
        staleRounds = 0;
      }
      previousCount = currentCount;

      chrome.runtime.sendMessage({
        type: 'SCRAPE_PROGRESS',
        current: currentCount,
        total: maxResults,
        status: staleRounds > 0
          ? `Loaded ${currentCount}, waiting for more...`
          : `Loading listings: ${currentCount}/${maxResults}...`
      }).catch(() => {});
    }

    // Final count of real listings
    const finalCount = this.getListingElements().length;
    chrome.runtime.sendMessage({
      type: 'SCRAPE_PROGRESS',
      current: finalCount,
      total: maxResults,
      status: reachedEnd
        ? `Reached end of list — ${finalCount} listings loaded`
        : `Loaded ${finalCount} listings`
    }).catch(() => {});
    return finalCount;
  }

  async scrapeListings(maxResults = 100) {
    this.results = [];

    await this.scrollAndLoad(maxResults);

    // Use the deduped listing-element helper.
    const listings = this.getListingElements();

    // Iterate over every loaded listing, but stop early once we have
    // enough *valid* records. This avoids the old bug where the loop
    // consumed maxResults DOM slots — some of which were duplicates
    // or non-business rows — and returned fewer records than asked.
    for (let i = 0; i < listings.length && this.results.length < maxResults; i++) {
      const data = this.extractBusinessData(listings[i]);
      if (data && data.name) {
        if (!this.results.some(r => r.name === data.name && r.mapsUrl === data.mapsUrl)) {
          this.results.push(data);
        }
      }

      chrome.runtime.sendMessage({
        type: 'SCRAPE_PROGRESS',
        current: this.results.length,
        total: maxResults,
        status: `Extracting: ${this.results.length}/${maxResults}`
      }).catch(() => {});
    }

    return this.results;
  }

  // Extract detail panel info (does NOT click or navigate — reads whatever panel is open)
  extractDetailPanel() {
    const details = {};

    const titleEl = this.queryFirst(document, ['h1.DUwDvf', 'h1[class*="fontHeadlineLarge"]', 'h1']);
    if (titleEl) details.detailName = titleEl.textContent.trim();

    const catEl = this.queryFirst(document, ['button[jsaction*="category"]', '[class*="DkEaL"]', 'span[class*="mgr77e"]']);
    if (catEl) details.category = catEl.textContent.trim();

    const infoRows = document.querySelectorAll('[data-item-id]');
    for (const row of infoRows) {
      const itemId = row.getAttribute('data-item-id') || '';
      const textEl = row.querySelector('.Io6YTe, .rogA2c, [class*="Io6YTe"]');
      const text = textEl?.textContent?.trim() || '';
      if (!text) continue;

      if (itemId.includes('address') || itemId.includes('laddress')) {
        details.fullAddress = text;
      } else if (itemId.includes('phone') || itemId.startsWith('phone:')) {
        details.phone = text;
      } else if (itemId.includes('authority') || itemId.includes('website')) {
        details.website = text.startsWith('http') ? text : 'https://' + text;
      } else if (itemId.includes('oh') || itemId.includes('hours')) {
        const hoursTable = row.querySelector('table');
        if (hoursTable) {
          details.hours = [...hoursTable.querySelectorAll('tr')]
            .map(hr => hr.textContent.replace(/\s+/g, ' ').trim()).join('; ');
        } else {
          details.hours = text;
        }
      } else if (itemId.includes('oloc') || itemId.includes('plus')) {
        details.plusCode = text;
      }
    }

    const detailRating = this.queryFirst(document, ['div.F7nice span[aria-hidden]', '[class*="F7nice"] span']);
    if (detailRating) {
      const r = parseFloat(detailRating.textContent);
      if (r > 0 && r <= 5) details.rating = r;
    }

    const detailReviews = this.queryFirst(document, ['button[aria-label*="reviews"]', 'span[aria-label*="review"]']);
    if (detailReviews) {
      const label = detailReviews.getAttribute('aria-label') || detailReviews.textContent || '';
      const count = parseInt((label.match(/[\d,]+/) || ['0'])[0].replace(/,/g, ''));
      if (count > 0) details.reviewCount = count;
    }

    const currentUrl = window.location.href;
    const chijMatch = currentUrl.match(/!1s(0x[a-f0-9]+:0x[a-f0-9]+)/i) || currentUrl.match(/place_id[=:]([^&/]+)/);
    if (chijMatch) details.placeId = chijMatch[1];
    details.mapsUrl = currentUrl;

    return details;
  }

  // Navigate back to the results list
  async goBack() {
    const backBtn = this.queryFirst(document, [
      'button[aria-label="Back"]', 'button[jsaction*="back"]',
      '[class*="hYBOP"] button'
    ]);
    if (backBtn) {
      backBtn.click();
    } else {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    }
    await this.delay(1000 + Math.random() * 300);
  }

  // Combined: click listing, extract details + reviews in ONE pass, then go back
  async getDetailAndReviews(index, includeReviews = true, maxReviews = 20, sortNewest = true, expectedName = '') {
    const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const want = norm(expectedName);
    const listings = this.getListingElements();

    // Click the card whose name matches; fall back to the index
    let card = want ? listings.find(el => norm(el.querySelector('a[aria-label]')?.getAttribute('aria-label')) === want) : null;
    if (!card) card = listings[index];
    if (!card) return { details: { mismatch: true }, reviews: [] };
    (card.querySelector('a') || card).click();

    // Wait until the detail panel really shows this business
    const titleNow = () => norm(this.queryFirst(document, ['h1.DUwDvf', 'h1[class*="fontHeadlineLarge"]', 'h1'])?.textContent);
    let ok = !want;
    for (let t = 0; t < 40 && !ok; t++) {
      await this.delay(200);
      ok = titleNow() === want;
    }
    await this.delay(500);
    if (!ok) {
      await this.goBack();
      return { details: { mismatch: true }, reviews: [] };
    }

    // Extract details from the Overview tab
    const details = this.extractDetailPanel();

    // Extract reviews if requested
    let reviews = [];
    if (includeReviews) {
      reviews = await this.extractReviewsFast(maxReviews, sortNewest);
    }

    // Go back to results list
    await this.goBack();

    return { details, reviews, reviewsTabFound: includeReviews ? this.lastReviewsTabFound !== false : null,
      sortApplied: this.lastSortApplied || 'relevant', sortBlocked: !!this.sortBlocked };
  }

  // Review extraction: switch to "Newest", scroll enough to load maxReviews,
  // expand truncated text, de-duplicate by review id.
  async extractReviewsFast(maxReviews = 20, sortNewest = true) {
    const reviews = [];

    // Only a tab that is really labelled "Reviews" (tab index 1 is "About"
    // when Google serves the limited view without reviews).
    const reviewsTab = [...document.querySelectorAll('[role="tab"], button[data-tab-index]')]
      .find(el => /^reviews\b/i.test((el.getAttribute('aria-label') || el.textContent || '').trim())
        || /^reviews$/i.test((el.textContent || '').trim()));
    this.lastReviewsTabFound = !!reviewsTab;
    if (!reviewsTab) return reviews;

    reviewsTab.click();
    // Wait for the reviews panel (Sort button or cards), then nudge it so cards render
    for (let t = 0; t < 25 && !document.querySelector('[data-review-id], button[aria-label="Sort reviews"]'); t++) await this.delay(200);
    await this.delay(300);

    // sortNewest may be true/false (legacy) or a mode: 'lowest' | 'newest' | 'relevant'
    const mode = sortNewest === true ? 'newest' : (sortNewest || 'relevant');
    // Signed-out Maps blocks sorting; after the first refusal stop trying
    this.lastSortApplied = (mode === 'relevant' || this.sortBlocked) ? 'relevant' : (await this.sortReviews(mode) ? mode : 'relevant');

    const reviewContainer = this.findReviewScroller();
    if (reviewContainer && !document.querySelector('[data-review-id]')) {
      for (let t = 0; t < 10 && !document.querySelector('[data-review-id]'); t++) {
        reviewContainer.scrollTop = reviewContainer.scrollHeight;
        await this.delay(300);
      }
    }
    const rounds = Math.ceil(maxReviews / 5) + 2;
    if (reviewContainer) {
      let last = -1;
      for (let i = 0; i < rounds; i++) {
        reviewContainer.scrollTop = reviewContainer.scrollHeight;
        await this.delay(550);
        const n = this.uniqueReviewElements().length;
        if (n >= maxReviews) break;
        if (n === last && i > 2) break; // no more reviews loading
        last = n;
      }
    }

    // Expand truncated reviews
    const moreButtons = document.querySelectorAll('button[aria-label="See more"], button.w8nwRe');
    for (const btn of moreButtons) { try { btn.click(); } catch (e) {} }
    if (moreButtons.length > 0) await this.delay(300);

    for (const el of this.uniqueReviewElements().slice(0, maxReviews)) {
      const textEl = this.queryFirst(el, ['.wiI7pd', '[class*="wiI7pd"]', '[class*="MyEned"]']);
      const text = textEl?.textContent?.trim();
      if (!text) continue;

      const ratingEl = this.queryFirst(el, ['[role="img"][aria-label*="star" i]', '[class*="kvMYJc"]']);
      const ratingMatch = (ratingEl?.getAttribute('aria-label') || '').match(/(\d)/);
      const dateEl = this.queryFirst(el, ['.rsqaWe', '[class*="rsqaWe"]', '[class*="xRkPPb"]', '[class*="dehysf"]']);
      const authorEl = this.queryFirst(el, ['.d4r55', '[class*="d4r55"]', '[class*="WNxzHc"]']);

      reviews.push({
        reviewId: el.getAttribute('data-review-id') || '',
        text,
        rating: ratingMatch ? parseInt(ratingMatch[1]) : null,
        date: dateEl?.textContent?.trim() || '',
        author: authorEl?.textContent?.trim() || ''
      });
    }

    return reviews;
  }

  // Top-level review cards only (inner buttons also carry data-review-id)
  uniqueReviewElements() {
    const seen = new Set();
    const out = [];
    for (const el of document.querySelectorAll('div.jftiEf[data-review-id], div[data-review-id][class*="jftiEf"]')) {
      const id = el.getAttribute('data-review-id');
      if (id && !seen.has(id)) { seen.add(id); out.push(el); }
    }
    if (out.length) return out;
    // Fallback if Google renames the card class
    for (const el of document.querySelectorAll('[data-review-id]')) {
      const id = el.getAttribute('data-review-id');
      if (id && !seen.has(id) && el.querySelector('[class*="wiI7pd"], [class*="MyEned"]')) { seen.add(id); out.push(el); }
    }
    return out;
  }

  // The scrollable panel that actually holds the review cards. Google keeps a
  // hidden results list with the same classes, so pick by content.
  findReviewScroller() {
    // Anchor on a review card, or on the Sort button when cards are not
    // rendered yet (they load only after scrolling past the summary).
    const card = document.querySelector('[data-review-id]')
      || document.querySelector('button[aria-label="Sort reviews"], button[aria-label*="Sort" i]');
    for (let el = card?.parentElement; el; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) return el;
    }
    const panels = [...document.querySelectorAll('.m6QErb')].filter(el => el.querySelector('[data-review-id]'));
    return panels[0] || null;
  }

  // Signed-out Google Maps answers "Sort" with a sign-in dialog; close it.
  dismissSignInPrompt() {
    const btn = [...document.querySelectorAll('button, [role="button"]')]
      .find(b => /^(dismiss|not now|no thanks)$/i.test((b.textContent || '').trim()) && b.offsetParent !== null);
    if (btn) { btn.click(); return true; }
    return false;
  }

  // mode: 'lowest' (complaints first) or 'newest'
  async sortReviews(mode = 'lowest') {
    const sortBtn = this.queryFirst(document, [
      'button[aria-label="Sort reviews"]', 'button[aria-label*="Sort" i]', 'button[data-value="Sort"]'
    ]);
    if (!sortBtn) return false;
    sortBtn.click();
    await this.delay(1000);
    if (this.dismissSignInPrompt()) {
      this.sortBlocked = true;
      await this.delay(500);
      return false;
    }
    const want = mode === 'newest' ? /^newest$/i : /^lowest rating$/i;
    const items = [...document.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="menu"] *, .fxNQSd')]
      .filter(el => el.offsetParent !== null);
    const target = items.find(el => want.test((el.textContent || '').trim()));
    if (!target) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return false;
    }
    (target.closest('[role="menuitemradio"], [role="menuitem"]') || target).click();
    await this.delay(1800);
    return true;
  }

  // Backwards compatible name
  async sortReviewsNewest() { return this.sortReviews('newest'); }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Initialize scraper
const scraper = new GoogleMapsScraper();

// Listen for messages from background worker
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message.type) {
    case 'START_SCRAPE':
      scraper.scrapeListings(message.maxResults)
        .then(results => sendResponse({ success: true, results }))
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true;

    // Combined: click listing, get details + reviews in one pass, go back
    case 'GET_DETAIL_AND_REVIEWS':
      scraper.getDetailAndReviews(message.index, message.includeReviews, message.maxReviews || 20, message.sortMode || (message.sortNewest !== false), message.expectedName || '')
        .then(r => sendResponse({ success: true, ...r }))
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true;
  }
});

}

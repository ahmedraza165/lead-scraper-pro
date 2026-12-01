// Google Maps content script - extracts business listings from search results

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
  async getDetailAndReviews(index, includeReviews = true, maxReviews = 20) {
    // Use the same deduped helper as scrapeListings so `index` stays aligned.
    const listings = this.getListingElements();
    if (index >= listings.length) return { details: {}, reviews: [] };

    // Click into listing
    const clickTarget = listings[index].querySelector('a') || listings[index];
    clickTarget.click();
    await this.delay(1800 + Math.random() * 500);

    // Extract details from the Overview tab
    const details = this.extractDetailPanel();

    // Extract reviews if requested
    let reviews = [];
    if (includeReviews) {
      reviews = await this.extractReviewsFast(maxReviews);
    }

    // Go back to results list
    await this.goBack();

    return { details, reviews };
  }

  // Fast review extraction — fewer scrolls, no sorting, just grab what's there
  async extractReviewsFast(maxReviews = 20) {
    const reviews = [];

    // Click reviews tab
    const reviewsTab = this.queryFirst(document, [
      'button[aria-label*="Reviews"]', 'button[data-tab-index="1"]',
      '[role="tab"][aria-label*="review" i]'
    ]);
    if (!reviewsTab) return reviews;

    reviewsTab.click();
    await this.delay(1200);

    // Quick scroll — 4 rounds instead of 8, shorter waits
    const reviewContainer = document.querySelector('.m6QErb.DxyBCb') || document.querySelector('.m6QErb');
    if (reviewContainer) {
      for (let i = 0; i < 4; i++) {
        reviewContainer.scrollTop = reviewContainer.scrollHeight;
        await this.delay(500);
      }
    }

    // Expand truncated reviews (batch click, no individual waits)
    const moreButtons = document.querySelectorAll('button[aria-label="See more"], [class*="w8nwRe"]');
    for (const btn of moreButtons) { try { btn.click(); } catch (e) {} }
    if (moreButtons.length > 0) await this.delay(200);

    // Extract
    const reviewElements = document.querySelectorAll('[data-review-id], [class*="jftiEf"]');
    for (let i = 0; i < Math.min(reviewElements.length, maxReviews); i++) {
      const el = reviewElements[i];
      const textEl = this.queryFirst(el, ['[class*="wiI7pd"]', '[class*="MyEned"]']);
      const text = textEl?.textContent?.trim();
      if (!text) continue;

      const ratingEl = this.queryFirst(el, ['[class*="kvMYJc"]', '[role="img"][aria-label*="star"]']);
      const ratingMatch = (ratingEl?.getAttribute('aria-label') || '').match(/(\d)/);
      const dateEl = this.queryFirst(el, ['[class*="rsqaWe"]', '[class*="dehysf"]']);
      const authorEl = this.queryFirst(el, ['[class*="d4r55"]', '[class*="WNxzHc"]']);

      reviews.push({
        text,
        rating: ratingMatch ? parseInt(ratingMatch[1]) : null,
        date: dateEl?.textContent?.trim() || '',
        author: authorEl?.textContent?.trim() || ''
      });
    }

    return reviews;
  }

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
      scraper.getDetailAndReviews(message.index, message.includeReviews, message.maxReviews || 20)
        .then(({ details, reviews }) => sendResponse({ success: true, details, reviews }))
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true;
  }
});

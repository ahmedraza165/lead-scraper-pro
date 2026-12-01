// LinkedIn content script - extracts company and personal profile data
// NOTE: LinkedIn has strict anti-scraping measures. This script works on
// publicly visible profile pages only and should be used with caution.

class LinkedInScraper {
  extractCompanyProfile() {
    const data = {
      companyName: null,
      companyLinkedIn: window.location.href,
      industry: null,
      companySize: null,
      headquarters: null,
      followers: null,
      description: null
    };

    try {
      // Company name
      data.companyName = document.querySelector(
        'h1[class*="org-top-card"], h1[class*="top-card-layout__title"]'
      )?.textContent?.trim();

      // Industry
      data.industry = document.querySelector(
        '[class*="org-top-card-summary-info-list"] > li:first-child, [class*="industry"]'
      )?.textContent?.trim();

      // Company size
      const sizeEl = document.querySelector(
        '[class*="org-top-card-summary-info-list"] > li:nth-child(2), [class*="company-size"]'
      );
      if (sizeEl) {
        const sizeText = sizeEl.textContent?.trim();
        const sizeMatch = sizeText?.match(/([\d,]+(?:-[\d,]+)?)\s*employees/i);
        data.companySize = sizeMatch ? sizeMatch[1] : sizeText;
      }

      // Headquarters
      data.headquarters = document.querySelector(
        '[class*="org-top-card-summary-info-list"] > li:nth-child(3)'
      )?.textContent?.trim();

      // Followers
      const followersEl = document.querySelector('[class*="follower"], [class*="org-top-card-summary"]');
      if (followersEl) {
        const followersMatch = followersEl.textContent?.match(/([\d,]+)\s*followers/i);
        data.followers = followersMatch ? parseInt(followersMatch[1].replace(/,/g, '')) : null;
      }

      // Description
      data.description = document.querySelector(
        '[class*="org-top-card-summary__tagline"], [class*="top-card-layout__summary"]'
      )?.textContent?.trim();
    } catch (error) {
      console.error('LinkedIn company extraction error:', error);
    }

    return data;
  }

  extractPersonalProfile() {
    const data = {
      name: null,
      headline: null,
      linkedInUrl: window.location.href,
      location: null,
      followers: null,
      connections: null,
      currentCompany: null,
      currentTitle: null,
      recentPost: null
    };

    try {
      // Name
      data.name = document.querySelector(
        'h1[class*="text-heading-xlarge"], h1[class*="top-card-layout__title"]'
      )?.textContent?.trim();

      // Headline
      data.headline = document.querySelector(
        '[class*="text-body-medium"][class*="break-words"], [class*="top-card__subline"]'
      )?.textContent?.trim();

      // Location
      data.location = document.querySelector(
        '[class*="text-body-small"][class*="inline"], [class*="top-card--list"] > li'
      )?.textContent?.trim();

      // Current experience
      const expSection = document.querySelector('[id="experience"], [class*="experience"]');
      if (expSection) {
        const firstRole = expSection.querySelector('[class*="display-flex"]');
        if (firstRole) {
          data.currentTitle = firstRole.querySelector('span[aria-hidden="true"]')?.textContent?.trim();
          data.currentCompany = firstRole.querySelector('[class*="t-14"]')?.textContent?.trim();
        }
      }

      // Follower/connection count
      const statsText = document.body.innerText;
      const followersMatch = statsText.match(/([\d,]+)\s*followers/i);
      const connectionsMatch = statsText.match(/([\d,]+)\+?\s*connections/i);
      data.followers = followersMatch ? parseInt(followersMatch[1].replace(/,/g, '')) : null;
      data.connections = connectionsMatch ? parseInt(connectionsMatch[1].replace(/,/g, '')) : null;
    } catch (error) {
      console.error('LinkedIn personal extraction error:', error);
    }

    return data;
  }
}

// Listen for messages
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const scraper = new LinkedInScraper();

  if (message.type === 'SCRAPE_LINKEDIN_COMPANY') {
    sendResponse({ success: true, data: scraper.extractCompanyProfile() });
  }

  if (message.type === 'SCRAPE_LINKEDIN_PERSON') {
    sendResponse({ success: true, data: scraper.extractPersonalProfile() });
  }
});

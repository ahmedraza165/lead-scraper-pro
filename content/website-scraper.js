// Website research content script - extracts owner info, contacts, tech stack
// Handles both homepage scraping and targeted subpage scraping

class WebsiteResearcher {
  constructor() {
    this.data = {};
  }

  // Full research of the current page
  async research(mode = 'full') {
    this.data = {
      ownerName: null,
      ownerTitle: null,
      ownerEmail: null,
      ownerLinkedIn: null,
      teamSize: null,
      teamMembers: [],
      contactEmail: null,
      contactFormUrl: null,
      companyLinkedIn: null,
      technologies: [],
      yearFounded: null,
      services: [],
      socialLinks: {},
      subpageUrls: {},
      scrapedAt: new Date().toISOString()
    };

    try {
      // Always run these
      this.findAllEmails();
      this.findSocialLinks();
      this.detectTechnologies();
      this.findYearFounded();
      this.findContactForm();

      if (mode === 'full' || mode === 'homepage') {
        this.findSubpageLinks();
        this.findServices();
        this.extractOwnerFromPage();
        this.findTeamMembers();
      }

      if (mode === 'team' || mode === 'about') {
        this.extractOwnerFromPage();
        this.findTeamMembers();
        this.extractStructuredPeople();
      }

      if (mode === 'contact') {
        // Contact page - emails and form already found above
        this.findContactForm();
      }

      // Assign emails with priority
      this.assignEmails();

    } catch (error) {
      console.error('Research error:', error);
    }

    return this.data;
  }

  // --- Email extraction (most important) ---

  findAllEmails() {
    const pageText = document.body?.innerText || '';
    const html = document.documentElement?.innerHTML || '';

    // Extract from visible text, href="mailto:", and raw HTML
    const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

    const textEmails = pageText.match(emailRegex) || [];
    const htmlEmails = html.match(emailRegex) || [];

    // Also check mailto links explicitly
    const mailtoLinks = document.querySelectorAll('a[href^="mailto:"]');
    const mailtoEmails = [...mailtoLinks].map(a => {
      const href = a.href.replace('mailto:', '').split('?')[0].trim();
      return href;
    });

    const allEmails = [...new Set([...textEmails, ...htmlEmails, ...mailtoEmails])];

    // Filter junk
    this.data._allEmails = allEmails.filter(email => {
      const lower = email.toLowerCase();
      return !lower.includes('example.com') &&
             !lower.includes('domain.com') &&
             !lower.includes('yourname@') &&
             !lower.includes('email@') &&
             !lower.includes('name@') &&
             !lower.includes('sentry.') &&
             !lower.includes('wordpress.') &&
             !lower.includes('wixpress') &&
             !lower.includes('googleapis') &&
             !lower.includes('gravatar') &&
             !lower.includes('schema.org') &&
             !lower.includes('.png') &&
             !lower.includes('.jpg') &&
             !lower.includes('.svg') &&
             !lower.includes('.webp') &&
             !lower.endsWith('.js') &&
             !lower.endsWith('.css') &&
             !/^\d+@/.test(lower) &&
             email.length < 60 &&
             email.length > 5;
    });
  }

  assignEmails() {
    const emails = this.data._allEmails || [];
    if (emails.length === 0) return;

    // Contact email: prioritize generic addresses
    const genericPrefixes = ['info', 'contact', 'hello', 'office', 'admin', 'support', 'inquir', 'sales', 'help'];
    this.data.contactEmail = emails.find(e =>
      genericPrefixes.some(p => e.toLowerCase().startsWith(p + '@'))
    ) || emails[0];

    // Owner email: try to match against owner name
    if (this.data.ownerName) {
      const nameParts = this.data.ownerName.toLowerCase().split(/\s+/);
      const firstName = nameParts[0];
      const lastName = nameParts[nameParts.length - 1];

      const ownerEmail = emails.find(e => {
        const local = e.toLowerCase().split('@')[0];
        return (firstName && local.includes(firstName)) ||
               (lastName && lastName.length > 2 && local.includes(lastName)) ||
               (firstName && lastName && local.includes(firstName[0] + lastName));
      });

      if (ownerEmail && ownerEmail !== this.data.contactEmail) {
        this.data.ownerEmail = ownerEmail;
      } else if (ownerEmail) {
        this.data.ownerEmail = ownerEmail;
      }
    }

    // If no contact email but we have any email, use the first one
    if (!this.data.contactEmail && emails.length > 0) {
      this.data.contactEmail = emails[0];
    }

    // Keep every email found so the pipeline can verify alternatives
    this.data.allEmails = emails.slice(0, 10);
    delete this.data._allEmails;
  }

  // --- Owner & Team extraction ---

  extractOwnerFromPage() {
    const pageText = document.body?.innerText || '';

    // Title keywords that indicate an owner/decision maker
    const titleKeywords = [
      'owner', 'principal', 'broker/owner', 'broker owner', 'broker-owner',
      'ceo', 'founder', 'co-founder', 'president', 'managing director',
      'managing broker', 'managing partner', 'partner', 'director',
      'chief executive', 'proprietor', 'chairman'
    ];

    const titlePattern = titleKeywords.join('|');

    // Pattern 1: "Title: Name" or "Title - Name"
    const titleFirstPatterns = [
      new RegExp(`(?:${titlePattern})[:\\s–—-]+([A-Z][a-z]+(?:\\s+[A-Z][a-z]+){1,2})`, 'gi'),
    ];

    // Pattern 2: "Name, Title" or "Name - Title"
    const nameFirstPatterns = [
      new RegExp(`([A-Z][a-z]+(?:\\s+[A-Z][a-z]+){1,2})[,\\s–—|/-]+(?:${titlePattern})`, 'gi'),
    ];

    // Try title-first patterns
    for (const pattern of titleFirstPatterns) {
      for (const match of pageText.matchAll(pattern)) {
        const name = match[1]?.trim();
        if (name && name.length > 3 && name.length < 40 && !this.isCommonWord(name)) {
          this.data.ownerName = name;
          this.data.ownerTitle = match[0].replace(name, '').replace(/[,:\s–—|-]+/g, ' ').trim();
          return;
        }
      }
    }

    // Try name-first patterns
    for (const pattern of nameFirstPatterns) {
      for (const match of pageText.matchAll(pattern)) {
        const name = match[1]?.trim();
        if (name && name.length > 3 && name.length < 40 && !this.isCommonWord(name)) {
          this.data.ownerName = name;
          this.data.ownerTitle = match[0].replace(name, '').replace(/[,:\s–—|-]+/g, ' ').trim();
          return;
        }
      }
    }

    // Pattern 3: Structured data - look for heading + subtitle pairs (common on about/team pages)
    const cards = document.querySelectorAll(
      '[class*="team"] [class*="card"], [class*="team"] [class*="member"], ' +
      '[class*="about"] [class*="bio"], [class*="staff"] [class*="item"], ' +
      '[class*="leader"], [class*="principal"], [class*="founder"]'
    );

    for (const card of cards) {
      const heading = card.querySelector('h2, h3, h4, h5, strong, [class*="name"]');
      const subtitle = card.querySelector('p, span, [class*="title"], [class*="position"], [class*="role"]');
      if (heading && subtitle) {
        const name = heading.textContent.trim();
        const title = subtitle.textContent.trim();
        const titleLower = title.toLowerCase();
        if (titleKeywords.some(kw => titleLower.includes(kw)) && name.length > 3 && name.length < 40) {
          this.data.ownerName = name;
          this.data.ownerTitle = title;
          return;
        }
      }
    }

    // Pattern 4: First person in a team grid who has an owner-like title
    const allHeadings = document.querySelectorAll('h2, h3, h4, h5');
    for (const h of allHeadings) {
      const name = h.textContent.trim();
      const next = h.nextElementSibling;
      if (next) {
        const title = next.textContent.trim().toLowerCase();
        if (titleKeywords.some(kw => title.includes(kw)) && name.length > 3 && name.length < 40 && !this.isCommonWord(name)) {
          this.data.ownerName = name;
          this.data.ownerTitle = next.textContent.trim();
          return;
        }
      }
    }
  }

  isCommonWord(text) {
    const common = [
      'about us', 'our team', 'contact us', 'learn more', 'read more',
      'see more', 'get started', 'meet the', 'our story', 'home page',
      'view all', 'load more', 'next page'
    ];
    return common.some(w => text.toLowerCase().includes(w));
  }

  findTeamMembers() {
    // Look for team/staff grids by trying many common patterns
    const containerSelectors = [
      '[class*="team"]', '[id*="team"]',
      '[class*="agent"]', '[id*="agent"]',
      '[class*="staff"]', '[id*="staff"]',
      '[class*="member"]', '[class*="people"]',
      '[class*="leadership"]', '[class*="advisor"]'
    ];

    let members = [];

    for (const sel of containerSelectors) {
      const containers = document.querySelectorAll(sel);
      for (const container of containers) {
        // Look for repeated card-like children
        const cards = container.querySelectorAll(
          '[class*="card"], [class*="item"], [class*="member"], [class*="person"], ' +
          '[class*="col"], li, article, [class*="agent"]'
        );

        if (cards.length > 1) {
          for (const card of cards) {
            const nameEl = card.querySelector('h2, h3, h4, h5, strong, [class*="name"]');
            const titleEl = card.querySelector(
              'p, [class*="title"], [class*="position"], [class*="role"], [class*="designation"], span'
            );
            if (nameEl) {
              const name = nameEl.textContent.trim();
              if (name.length > 2 && name.length < 50 && !this.isCommonWord(name)) {
                members.push({
                  name,
                  title: titleEl?.textContent?.trim() || ''
                });
              }
            }
          }
          if (members.length > 1) break;
        }
      }
      if (members.length > 1) break;
    }

    // Fallback: count images in team-like sections
    if (members.length <= 1) {
      for (const sel of containerSelectors) {
        const container = document.querySelector(sel);
        if (container) {
          const imgs = container.querySelectorAll('img[alt]');
          const names = [...imgs]
            .map(img => img.alt.trim())
            .filter(alt => /^[A-Z][a-z]+\s+[A-Z]/.test(alt) && alt.length < 40);
          if (names.length > 1) {
            members = names.map(n => ({ name: n, title: '' }));
            break;
          }
        }
      }
    }

    if (members.length > 0) {
      this.data.teamMembers = members.slice(0, 50);
      this.data.teamSize = members.length;
    }
  }

  // Extract structured person data (schema.org, JSON-LD, microdata)
  extractStructuredPeople() {
    // Check JSON-LD
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of scripts) {
      try {
        const data = JSON.parse(script.textContent);
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          if (item['@type'] === 'Person' || item['@type'] === 'LocalBusiness') {
            if (item.name && !this.data.ownerName) {
              this.data.ownerName = item.name;
            }
            if (item.jobTitle && !this.data.ownerTitle) {
              this.data.ownerTitle = item.jobTitle;
            }
            if (item.email && !this.data.ownerEmail) {
              this.data.ownerEmail = item.email.replace('mailto:', '');
            }
            if (item.founder?.name && !this.data.ownerName) {
              this.data.ownerName = item.founder.name;
              this.data.ownerTitle = 'Founder';
            }
            if (item.employee) {
              const employees = Array.isArray(item.employee) ? item.employee : [item.employee];
              if (!this.data.teamSize || employees.length > this.data.teamSize) {
                this.data.teamSize = employees.length;
              }
            }
            if (item.foundingDate && !this.data.yearFounded) {
              this.data.yearFounded = parseInt(item.foundingDate);
            }
          }
        }
      } catch (e) { continue; }
    }
  }

  // --- Contact form ---

  findContactForm() {
    // Direct form detection
    const formSelectors = [
      'form[action*="contact"]', 'form[id*="contact"]', 'form[class*="contact"]',
      '#contact-form', '.contact-form', '#wpcf7-form',
      'form[action*="mail"]', 'form[action*="submit"]', 'form[action*="formspree"]',
      'form[action*="hubspot"]', 'form[action*="mailchimp"]',
      'form:has(input[type="email"])', 'form:has(textarea)'
    ];

    for (const sel of formSelectors) {
      try {
        const form = document.querySelector(sel);
        if (form) {
          this.data.contactFormUrl = window.location.href;
          return;
        }
      } catch (e) { continue; }
    }

    // Look for contact page link
    const allLinks = document.querySelectorAll('a');
    for (const a of allLinks) {
      const href = (a.href || '').toLowerCase();
      const text = (a.textContent || '').toLowerCase().trim();
      if ((text === 'contact' || text === 'contact us' || text === 'get in touch') ||
          href.includes('/contact')) {
        this.data.subpageUrls.contact = a.href;
        if (!this.data.contactFormUrl) {
          this.data.contactFormUrl = a.href;
        }
        break;
      }
    }
  }

  // --- Technology detection ---

  detectTechnologies() {
    const technologies = [];
    const html = document.documentElement?.innerHTML?.toLowerCase() || '';
    const scripts = [...document.scripts].map(s => (s.src || '').toLowerCase()).join(' ');
    const meta = [...document.querySelectorAll('meta')].map(m => (m.content || '').toLowerCase()).join(' ');
    const allContent = html + ' ' + scripts + ' ' + meta;

    const techSignals = {
      // CRMs
      'Follow Up Boss': ['followupboss', 'fub.com'],
      'BoomTown': ['boomtownroi', 'boomtown'],
      'kvCORE': ['kvcore', 'kunversion'],
      'Chime': ['chime.me', 'chimeinc'],
      'LionDesk': ['liondesk'],
      'Sierra Interactive': ['sierrainteractive'],
      'Real Geeks': ['realgeeks'],
      'HubSpot': ['hubspot', 'hs-scripts', 'hs-analytics', 'hbspt'],
      'Salesforce': ['salesforce', 'pardot', 'force.com'],
      'Zoho': ['zoho.com', 'zohocdn'],
      'Pipedrive': ['pipedrive'],
      'Keap/Infusionsoft': ['keap.com', 'infusionsoft'],
      'ActiveCampaign': ['activecampaign'],
      'Mailchimp': ['mailchimp', 'chimpstatic'],
      // Scheduling
      'Calendly': ['calendly.com', 'assets.calendly'],
      'Acuity Scheduling': ['acuityscheduling'],
      'Square Appointments': ['squareup.com/appointments'],
      'Setmore': ['setmore'],
      'HotDoc': ['hotdoc.com.au'],
      'HealthEngine': ['healthengine.com.au'],
      'Cliniko': ['cliniko.com'],
      'Nookal': ['nookal.com'],
      'Halaxy': ['halaxy.com'],
      'Mindbody': ['mindbodyonline', 'mindbody.io'],
      'Fresha': ['fresha.com'],
      'Timely': ['gettimely.com'],
      'SimplyBook': ['simplybook.me', 'simplybook.it'],
      'Zenoti': ['zenoti.com'],
      'OpenTable': ['opentable.com'],
      'ResDiary': ['resdiary.com'],
      'Glofox': ['glofox.com'],
      // Chat / Communication
      'Intercom': ['intercom', 'intercomcdn'],
      'Drift': ['drift.com', 'driftt'],
      'LiveChat': ['livechatinc', 'livechat'],
      'Zendesk': ['zendesk', 'zdassets'],
      'Tawk.to': ['tawk.to', 'embed.tawk'],
      'Crisp': ['crisp.chat'],
      'Tidio': ['tidio.co', 'tidiochat'],
      'Freshdesk': ['freshdesk', 'freshchat'],
      'Facebook Messenger Chat': ['fb-customerchat', 'xfbml.customerchat'],
      'HubSpot Chat': ['hs-messages-iframe', 'usemessages.com'],
      'Chatbot': ['chatbot.com', 'manychat', 'botpress', 'voiceflow'],
      // Real Estate
      'Zillow Premier Agent': ['zillow', 'zillowstatic'],
      'Realtor.com': ['realtor.com/'],
      'IDX Broker': ['idxbroker'],
      'Showcase IDX': ['showcaseidx'],
      'iHomefinder': ['ihomefinder'],
      'Diverse Solutions': ['dsidx'],
      // Insurance
      'Applied Epic': ['appliedepic', 'applied.com'],
      'HawkSoft': ['hawksoft'],
      'EZLynx': ['ezlynx'],
      'Agency Zoom': ['agencyzoom'],
      // Healthcare
      'Dentrix': ['dentrix'],
      'Weave': ['getweave', 'weaveapi'],
      'NexHealth': ['nexhealth'],
      'Kareo': ['kareo'],
      'SimplePractice': ['simplepractice'],
      // Website builders
      'WordPress': ['wp-content', 'wp-includes', 'wordpress.org'],
      'Wix': ['wix.com', 'parastorage.com', 'wixsite'],
      'Squarespace': ['squarespace', 'sqsp.com'],
      'Webflow': ['webflow.com', 'webflow.io'],
      'GoDaddy Website Builder': ['godaddy.com/website-builder', 'secureserver.net'],
      'Shopify': ['shopify.com', 'cdn.shopify'],
      // Analytics
      'Google Analytics': ['google-analytics', 'googletagmanager', 'gtag(', 'ga('],
      'Facebook Pixel': ['fbevents', 'connect.facebook.net'],
      'Hotjar': ['hotjar.com', 'static.hotjar'],
      'Google Ads': ['googleads', 'adservice.google'],
      // Reviews
      'Birdeye': ['birdeye.com'],
      'Podium': ['podium.com'],
      'Google Reviews Widget': ['elfsight.com/google-review']
    };

    for (const [tech, signals] of Object.entries(techSignals)) {
      if (signals.some(signal => allContent.includes(signal))) {
        technologies.push(tech);
      }
    }

    // Generic online booking link ("Book online", "Book now") on the page
    const bookingLink = [...document.querySelectorAll('a[href], button')].some(el =>
      /^\s*(book (online|now|an appointment|a table|appointment)|make a booking|schedule (online|now))\s*$/i.test(el.textContent || ''));
    if (bookingLink) technologies.push('Online Booking Link');

    this.data.technologies = technologies;
  }

  // --- Social links ---

  findSocialLinks() {
    const socialLinks = {};

    // Method 1: Check actual <a> tags (most reliable)
    const links = document.querySelectorAll('a[href]');
    for (const a of links) {
      const href = a.href || '';
      const hrefLower = href.toLowerCase();

      // Skip share/intent/login links
      if (/sharer|share\?|intent|login|signup|auth/i.test(href)) continue;

      if (hrefLower.includes('linkedin.com/company/') && !socialLinks.linkedinCompany) {
        socialLinks.linkedinCompany = href.split('?')[0];
      } else if (hrefLower.includes('linkedin.com/in/') && !socialLinks.linkedinPerson) {
        socialLinks.linkedinPerson = href.split('?')[0];
      } else if (hrefLower.includes('facebook.com/') && !socialLinks.facebook && !hrefLower.includes('facebook.com/sharer')) {
        socialLinks.facebook = href.split('?')[0];
      } else if (hrefLower.includes('instagram.com/') && !socialLinks.instagram) {
        socialLinks.instagram = href.split('?')[0];
      } else if ((hrefLower.includes('twitter.com/') || hrefLower.includes('x.com/')) && !socialLinks.twitter) {
        socialLinks.twitter = href.split('?')[0];
      } else if (hrefLower.includes('youtube.com/') && !socialLinks.youtube) {
        socialLinks.youtube = href.split('?')[0];
      } else if (hrefLower.includes('yelp.com/biz/') && !socialLinks.yelp) {
        socialLinks.yelp = href.split('?')[0];
      }
    }

    this.data.socialLinks = socialLinks;
    this.data.companyLinkedIn = socialLinks.linkedinCompany || null;
    this.data.ownerLinkedIn = socialLinks.linkedinPerson || null;
  }

  // --- Year founded ---

  findYearFounded() {
    const pageText = document.body?.innerText || '';
    const currentYear = new Date().getFullYear();

    // Direct year patterns
    const directPatterns = [
      /(?:founded|established|since|est\.?|started)\s*(?:in\s*)?(\d{4})/gi,
      /(?:serving\s+.*?\s+since)\s*(\d{4})/gi,
      /(?:in\s+business\s+since)\s*(\d{4})/gi,
    ];

    for (const pattern of directPatterns) {
      for (const match of pageText.matchAll(pattern)) {
        const year = parseInt(match[1]);
        if (year > 1900 && year <= currentYear) {
          this.data.yearFounded = year;
          return;
        }
      }
    }

    // "Over X years" pattern
    const yearsPattern = /(?:over|more than)\s+(\d+)\s+years/gi;
    for (const match of pageText.matchAll(yearsPattern)) {
      const years = parseInt(match[1]);
      if (years > 0 && years < 200) {
        this.data.yearFounded = currentYear - years;
        return;
      }
    }

    // JSON-LD foundingDate
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of scripts) {
      try {
        const data = JSON.parse(script.textContent);
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) {
          if (item.foundingDate) {
            const year = parseInt(item.foundingDate);
            if (year > 1900 && year <= currentYear) {
              this.data.yearFounded = year;
              return;
            }
          }
        }
      } catch (e) { continue; }
    }

    // Copyright year as last resort (only if reasonable)
    const copyrightMatch = pageText.match(/©\s*(?:Copyright\s*)?(\d{4})/i);
    if (copyrightMatch) {
      const year = parseInt(copyrightMatch[1]);
      if (year > 1990 && year < currentYear - 1) {
        this.data.yearFounded = year;
      }
    }
  }

  // --- Services ---

  findServices() {
    const services = new Set();

    // Method 1: Look for services section by heading
    const allHeadings = document.querySelectorAll('h1, h2, h3');
    for (const h of allHeadings) {
      const text = h.textContent.toLowerCase();
      if (/service|what we (do|offer)|our (expertise|specialties|solutions)/i.test(text)) {
        // Get the next sibling list or container
        let next = h.nextElementSibling;
        for (let i = 0; i < 5 && next; i++) {
          const items = next.querySelectorAll('li, h3, h4, [class*="item"], [class*="service"]');
          if (items.length > 0) {
            for (const item of items) {
              const t = item.textContent.trim();
              if (t.length > 3 && t.length < 100) services.add(t);
            }
            break;
          }
          // If no list items, check if the element itself is a service
          const t = next.textContent.trim();
          if (t.length > 3 && t.length < 100 && next.tagName !== 'SCRIPT') {
            services.add(t);
          }
          next = next.nextElementSibling;
        }
        if (services.size > 0) break;
      }
    }

    // Method 2: Look for section with class/id containing "service"
    if (services.size === 0) {
      const serviceSections = document.querySelectorAll(
        '[id*="service" i], [class*="service" i], [id*="offering" i], [class*="offering" i]'
      );
      for (const section of serviceSections) {
        const items = section.querySelectorAll('li, h3, h4, [class*="title"], [class*="item"]');
        for (const item of items) {
          const t = item.textContent.trim();
          if (t.length > 3 && t.length < 100) services.add(t);
        }
        if (services.size > 0) break;
      }
    }

    // Method 3: Navigation links that look like services
    if (services.size === 0) {
      const navLinks = document.querySelectorAll('nav a, [role="navigation"] a, .menu a');
      for (const a of navLinks) {
        const href = (a.href || '').toLowerCase();
        if (href.includes('/service') || href.includes('/solution') || href.includes('/practice-area')) {
          const t = a.textContent.trim();
          if (t.length > 3 && t.length < 60) services.add(t);
        }
      }
    }

    this.data.services = [...services].slice(0, 10);
  }

  // --- Subpage link discovery ---

  findSubpageLinks() {
    const linkMap = {
      about: ['about', 'about-us', 'our-story', 'who-we-are'],
      team: ['team', 'our-team', 'meet-the-team', 'agents', 'our-agents', 'staff', 'leadership', 'meet-us', 'advisors'],
      contact: ['contact', 'contact-us', 'get-in-touch', 'reach-us'],
      services: ['services', 'what-we-do', 'solutions', 'offerings', 'practice-areas']
    };

    const allLinks = document.querySelectorAll('a[href]');

    for (const [pageType, keywords] of Object.entries(linkMap)) {
      for (const a of allLinks) {
        const href = (a.href || '').toLowerCase();
        const text = (a.textContent || '').toLowerCase().trim();

        // Must be same domain
        try {
          if (new URL(a.href).hostname !== window.location.hostname) continue;
        } catch (e) { continue; }

        if (keywords.some(kw => href.includes('/' + kw) || text === kw || text === kw.replace(/-/g, ' '))) {
          if (!this.data.subpageUrls[pageType]) {
            this.data.subpageUrls[pageType] = a.href;
          }
          break;
        }
      }
    }
  }

  // --- Phone numbers ---

  findPhoneNumbers() {
    const pageText = document.body?.innerText || '';
    const phones = [];

    // Tel links
    const telLinks = document.querySelectorAll('a[href^="tel:"]');
    for (const a of telLinks) {
      phones.push(a.href.replace('tel:', '').trim());
    }

    // Regex from text
    const phoneRegex = /(\+?1?\s*\(?[0-9]{3}\)?[-.\s]?[0-9]{3}[-.\s]?[0-9]{4})/g;
    const textPhones = pageText.match(phoneRegex) || [];
    phones.push(...textPhones.map(p => p.trim()));

    return [...new Set(phones)];
  }
}

// Listen for research requests
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'RESEARCH_WEBSITE') {
    const researcher = new WebsiteResearcher();
    researcher.research(message.mode || 'full')
      .then(data => sendResponse({ success: true, data }))
      .catch(error => sendResponse({ success: false, error: error.message }));
    return true;
  }
});

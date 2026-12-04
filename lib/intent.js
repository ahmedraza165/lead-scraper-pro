// Buying-intent engine: finds evidence that a business needs AI automation,
// turns it into a 1-10 intent score, verifies emails and tracks run cost.
// Plain script (no modules) so it works in the service worker via
// importScripts() and in Node tests via vm.

(function (root) {
  // ------------------------------------------------------------------
  // Intent categories — each maps to something D2 Media sells
  // ------------------------------------------------------------------
  const CATEGORIES = {
    unanswered_calls: {
      label: 'Phone not answered / unreachable',
      fix: 'AI voice agent / receptionist',
      patterns: [
        /no(?:body| one)\s+(?:ever\s+)?(?:answer|pick)/i,
        /(?:never|didn'?t|did not|don'?t|do not|doesn'?t|wouldn'?t|won'?t)\s+(?:ever\s+)?(?:answer|pick(?:ed)? up)/i,
        /(?:couldn'?t|could not|can'?t|cannot|unable to)\s+(?:get\s+(?:through|hold|in touch)|reach|contact|speak to|get anyone)/i,
        /(?:went|goes|sent)\s+(?:straight\s+)?to\s+voice\s?mail/i,
        /phone\s+(?:just\s+)?(?:rang|rings|ringing)\s+out/i,
        /(?:called|rang|phoned)\s+(?:them\s+)?(?:\d+|several|multiple|many|numerous|countless|two|three|four|five|six|ten)\s+times/i,
        /(?:on|put on)\s+hold\s+for/i,
        /impossible to (?:get|reach|contact|call)/i,
        /hard to (?:get hold|get through|reach|contact)/i,
        /unreachable/i
      ]
    },
    slow_response: {
      label: 'Slow or no reply to enquiries',
      fix: 'AI chatbot / instant lead response',
      patterns: [
        /(?:never|didn'?t|did not|still haven'?t|have not|haven'?t|no one)\s+(?:ever\s+)?(?:responded|replied|got back|gotten back|get back|heard back|respond|reply)/i,
        /no\s+(?:response|reply|answer)\s+(?:to|from|after|whatsoever)/i,
        /(?:emails?|messages?|enquir(?:y|ies)|inquir(?:y|ies)|texts?)\s+(?:were|was|went|got|are|is)\s+(?:ignored|unanswered|unreturned)/i,
        /(?:days|weeks)\s+(?:to|before they|for them to)\s+(?:respond|reply|get back|call back)/i,
        /left\s+(?:\w+\s+){0,3}(?:messages?|voicemails?)/i,
        /ignored\s+(?:my|our|all)\s+(?:emails?|messages?|calls?)/i
      ]
    },
    no_follow_up: {
      label: 'No follow-up / callback',
      fix: 'Automated follow-ups',
      patterns: [
        /(?:never|didn'?t|did not|no one|nobody)\s+(?:ever\s+)?(?:called|rang|phoned|followed)\s+(?:me\s+|us\s+)?(?:back|up)/i,
        /(?:promised|said they would|supposed to|told me they(?:'?d| would))\s+(?:\w+\s+){0,3}(?:call|ring|email|get back|follow)/i,
        /no\s+(?:follow[\s-]?up|call\s?back)/i,
        /still\s+waiting\s+(?:for|on)\s+(?:a\s+)?(?:call|reply|response|quote|update)/i,
        /dropped\s+the\s+ball/i,
        /ghosted/i
      ]
    },
    booking_scheduling: {
      label: 'Booking / scheduling problems',
      fix: 'Automated booking & reminders',
      patterns: [
        /(?:booking|appointment|reservation)\s+(?:was\s+)?(?:lost|missing|not\s+(?:in|on)\s+(?:the|their)\s+system|mixed up|messed up|cancell?ed without)/i,
        /double[\s-]?booked/i,
        /(?:no record of|didn'?t have|did not have)\s+(?:my|our|the)\s+(?:booking|appointment|reservation)/i,
        /(?:couldn'?t|could not|can'?t|cannot|unable to|impossible to)\s+(?:book|make an appointment|get an appointment|schedule|reschedule)/i,
        /(?:cancell?ed|rescheduled)\s+(?:my|our|the)\s+appointment\s+(?:without|at the last)/i,
        /no\s+(?:reminder|confirmation)/i,
        /online\s+booking\s+(?:doesn'?t|does not|didn'?t|did not|never|isn'?t)/i,
        /(?:wait(?:ed|ing)?)\s+(?:\w+\s+){0,2}(?:weeks|months)\s+(?:for|to get)\s+(?:an?\s+)?(?:appointment|booking|call)/i
      ]
    },
    after_hours: {
      label: 'Unavailable after hours',
      fix: '24/7 AI agent',
      patterns: [
        /after\s+hours/i,
        /(?:outside|out of)\s+(?:business|office|opening)\s+hours/i,
        /(?:on|over) the weekend\s+(?:no one|nobody|couldn'?t)/i,
        /(?:closed|shut)\s+(?:when|during)\s+(?:they|it)\s+(?:should|said)/i
      ]
    },
    admin_errors: {
      label: 'Admin errors / manual processes',
      fix: 'Workflow automation',
      patterns: [
        /(?:lost|misplaced)\s+(?:my|our|the)\s+(?:paperwork|file|forms?|documents?|records?|application|order)/i,
        /(?:wrong|incorrect)\s+(?:invoice|bill|charge|quote|information|details)/i,
        /(?:miscommunication|mix[\s-]?up|disorganis|disorganiz)/i,
        /(?:paperwork|admin)\s+(?:is|was)\s+(?:a\s+)?(?:mess|nightmare|disaster)/i,
        /(?:had to|have to)\s+(?:fill (?:in|out)|repeat)\s+(?:the same|everything|it all)\s+(?:again|twice)/i
      ]
    },
    front_desk_overloaded: {
      label: 'Front desk overwhelmed',
      fix: 'AI receptionist',
      patterns: [
        /(?:reception|front desk|receptionist|staff)\s+(?:\w+\s+){0,2}(?:overwhelmed|swamped|too busy|understaffed|run off their feet)/i,
        /(?:understaffed|short[\s-]staffed)/i,
        /(?:only|just)\s+one\s+(?:person|receptionist|staff member)\s+(?:on|at|answering)/i
      ]
    }
  };

  // Cheap pre-filter: reviews that could possibly contain an automation pain.
  // Anything that fails this never reaches the paid AI call.
  const PREFILTER = /call|phone|rang|ring|answer|voicemail|voice mail|reply|respond|response|email|message|text|book|appointment|reservation|schedul|wait|hold|follow|contact|reach|reception|front desk|admin|paperwork|lost|forgot|hours|weekend|understaff|staff|ignored|ghost/i;

  // ------------------------------------------------------------------
  // Dates: Google Maps shows relative dates ("3 months ago")
  // ------------------------------------------------------------------
  function parseRelativeDate(text, now = new Date()) {
    if (!text) return null;
    const t = text.toLowerCase().replace(/^edited\s+/, '').replace(/\s+on\s+\w+$/, '').trim();
    if (/just now|moments? ago|today/.test(t)) return new Date(now);
    if (/yesterday/.test(t)) return new Date(now.getTime() - 864e5);
    const m = t.match(/(a|an|one|\d+)\s+(minute|hour|day|week|month|year)s?\s+ago/);
    if (m) {
      const n = /^\d+$/.test(m[1]) ? parseInt(m[1], 10) : 1;
      const d = new Date(now);
      switch (m[2]) {
        case 'minute': d.setMinutes(d.getMinutes() - n); break;
        case 'hour': d.setHours(d.getHours() - n); break;
        case 'day': d.setDate(d.getDate() - n); break;
        case 'week': d.setDate(d.getDate() - 7 * n); break;
        case 'month': d.setMonth(d.getMonth() - n); break;
        case 'year': d.setFullYear(d.getFullYear() - n); break;
      }
      return d;
    }
    // Absolute dates ("12 March 2026", "2026-03-12")
    const abs = Date.parse(text);
    return isNaN(abs) ? null : new Date(abs);
  }

  function isoDate(d) {
    return d ? d.toISOString().slice(0, 10) : '';
  }

  function daysAgo(d, now = new Date()) {
    return d ? Math.floor((now - d) / 864e5) : Infinity;
  }

  // Attach parsed dates and keep only reviews inside the recency window
  // months <= 0 (default) keeps reviews of any age; the date is still
  // recorded on each evidence item and newer complaints score higher.
  function recentReviews(reviews, months = 0, now = new Date()) {
    const all = (reviews || []).map((r, i) => ({ ...r, idx: i, dateObj: parseRelativeDate(r.date, now) }));
    if (!months || months <= 0) return all;
    const cutoff = new Date(now);
    cutoff.setMonth(cutoff.getMonth() - months);
    return all.filter(r => r.dateObj && r.dateObj >= cutoff);
  }

  // Evidence from the business website itself: no live chat and no online
  // booking means every enquiry still depends on staff answering phones/email.
  const WEBSITE_GAP = 'No chat widget or online booking on website';
  const GAPS = {
    none: { label: WEBSITE_GAP, points: 4,
      quote: 'Website checked: no live chat widget and no online booking system found; enquiries rely on phone and email' },
    noChat: { label: 'No chat widget on website', points: 3,
      quote: 'Website checked: online booking found but no live chat or chatbot; questions outside business hours go unanswered' },
    noBooking: { label: 'No online booking on website', points: 3,
      quote: 'Website checked: live chat found but no online booking; appointments are taken by phone or email' },
    noWebsite: { label: 'No website', points: 4,
      quote: 'No website listed on Google Maps; customers can only phone, with no chat, booking or enquiry form' }
  };
  // gap: 'none' | 'noChat' | 'noBooking' | 'noWebsite'
  function websiteEvidence(lead, gap = 'none', now = new Date()) {
    const g = GAPS[gap] || GAPS.none;
    return {
      kind: 'website',
      gap,
      category: g.label,
      quote: g.quote,
      author: gap === 'noWebsite' ? 'Google Maps listing' : 'Website check',
      rating: null,
      severity: 1,
      link: gap === 'noWebsite' ? (lead.mapsUrl || '') : (lead.website || ''),
      date: isoDate(now),
      daysAgo: 0
    };
  }

  function prefilter(reviews) {
    return reviews.filter(r => (r.rating != null && r.rating <= 3) || PREFILTER.test(r.text || ''));
  }

  // ------------------------------------------------------------------
  // Local (offline) evidence extraction — regex per category
  // ------------------------------------------------------------------
  function sentenceAround(text, index) {
    const start = Math.max(text.lastIndexOf('.', index - 1), text.lastIndexOf('!', index - 1), text.lastIndexOf('?', index - 1)) + 1;
    const endCandidates = ['.', '!', '?'].map(c => text.indexOf(c, index)).filter(i => i !== -1);
    const end = endCandidates.length ? Math.min(...endCandidates) + 1 : text.length;
    let s = text.slice(start, end).trim();
    if (s.length > 240) s = s.slice(0, 237) + '...';
    return s;
  }

  function extractEvidenceLocal(reviews) {
    const evidence = [];
    for (const r of reviews) {
      const text = r.text || '';
      // 5-star reviews are skipped to avoid "they always answer quickly"
      // false positives; 1-4 star reviews can carry a complaint.
      if (r.rating != null && r.rating > 4) continue;
      for (const [cat, def] of Object.entries(CATEGORIES)) {
        const hit = def.patterns.map(p => text.match(p)).find(Boolean);
        if (hit) {
          evidence.push({
            reviewIdx: r.idx,
            category: cat,
            quote: sentenceAround(text, hit.index),
            severity: r.rating != null && r.rating <= 2 ? 2 : 1,
            method: 'keyword'
          });
          break; // one category per review is enough evidence
        }
      }
    }
    return evidence;
  }

  // ------------------------------------------------------------------
  // AI evidence extraction prompt + validation
  // ------------------------------------------------------------------
  function buildEvidencePrompt(reviews, businessType) {
    const cats = Object.entries(CATEGORIES).map(([k, v]) => `- ${k}: ${v.label}`).join('\n');
    const list = reviews.map(r =>
      `[${r.idx}] (${r.rating ?? '?'} stars, ${r.date || 'no date'}) ${String(r.text).slice(0, 1200)}`
    ).join('\n\n');
    return `You qualify leads for an agency that sells AI automation: AI voice agents/receptionists, chatbots, automated booking and reminders, automated follow-ups and workflow automation.

Below are recent Google reviews of a ${businessType}. Find reviews where a customer describes a problem that this automation would fix. Allowed categories:
${cats}

Rules:
- Only include a review if the complaint is about communication, availability, booking, follow-up or admin. Ignore complaints about the quality of the core service, price, results, or rudeness that is not about communication.
- "quote" must be copied word for word from the review (one or two sentences, max 220 characters).
- severity: 1 = minor mention, 2 = clear complaint, 3 = repeated/serious failure or the customer left because of it.
- If no review qualifies, return an empty list. Do not guess.

Reviews:
${list}

Return ONLY JSON: {"evidence":[{"review":<number in brackets>,"category":"<category>","quote":"<exact words>","severity":1}]}`;
  }

  const norm = s => String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

  // Accuracy guard: drop anything the model invented
  function validateAIEvidence(parsed, reviews) {
    const byIdx = new Map(reviews.map(r => [r.idx, r]));
    const out = [];
    for (const e of (parsed?.evidence || [])) {
      const r = byIdx.get(Number(e.review));
      if (!r || !CATEGORIES[e.category]) continue;
      const quote = String(e.quote || '').replace(/\.\.\.$/, '').trim();
      if (quote.length < 8 || !norm(r.text).includes(norm(quote))) continue; // quote must be real
      out.push({
        reviewIdx: r.idx,
        category: e.category,
        quote: quote.length > 240 ? quote.slice(0, 237) + '...' : quote,
        severity: Math.min(3, Math.max(1, parseInt(e.severity, 10) || 1)),
        method: 'ai'
      });
    }
    // one evidence item per review
    const seen = new Set();
    return out.filter(e => (seen.has(e.reviewIdx) ? false : seen.add(e.reviewIdx)));
  }

  // Join evidence back to its review (author, date, rating)
  function hydrateEvidence(evidence, reviews, now = new Date()) {
    const byIdx = new Map(reviews.map(r => [r.idx, r]));
    return evidence.map(e => {
      const r = byIdx.get(e.reviewIdx) || {};
      return {
        ...e,
        rating: r.rating ?? null,
        author: r.author || '',
        reviewId: r.reviewId || '',
        rawDate: r.date || '',
        date: isoDate(r.dateObj),
        daysAgo: daysAgo(r.dateObj, now)
      };
    }).sort((a, b) => a.daysAgo - b.daysAgo);
  }

  // ------------------------------------------------------------------
  // Intent score 1-10
  // ------------------------------------------------------------------
  function scoreIntent(evidence, websiteSignals = null) {
    if (!evidence || evidence.length === 0) return { score: 0, breakdown: ['no evidence'] };
    const breakdown = [];
    const reviewEv = evidence.filter(e => e.kind !== 'website');
    if (!reviewEv.length) {
      // Website gap only: weaker signal, scored 3-6
      const g = GAPS[evidence[0].gap] || GAPS.none;
      let score = g.points;
      breakdown.push(`${g.label.toLowerCase()} (+${g.points})`);
      const w = websiteSignals || {};
      if (w.reviewCount >= 100) { score += 1; breakdown.push(`busy business, ${w.reviewCount} Google reviews (+1)`); }
      if (w.rating && w.rating < 4.3) { score += 1; breakdown.push(`Google rating ${w.rating} below 4.3 (+1)`); }
      if (w.hasPhone && w.hasEmail) { score += 1; breakdown.push('phone and email both public, no automation (+1)'); }
      return { score: Math.min(10, score), breakdown };
    }
    evidence = reviewEv.concat(evidence.filter(e => e.kind === 'website'));
    const n = reviewEv.length;
    let score = n >= 3 ? 7 : n === 2 ? 6 : 4;
    breakdown.push(`${n} complaint review${n > 1 ? 's' : ''} (+${score})`);

    if (evidence.some(e => e.severity >= 3)) { score += 1; breakdown.push('serious/repeated failure (+1)'); }
    const ages = reviewEv.map(e => e.daysAgo).filter(d => d != null && isFinite(d));
    const newest = ages.length ? Math.min(...ages) : Infinity;
    if (newest <= 90) { score += 1; breakdown.push('latest complaint within 90 days (+1)'); }
    const cats = new Set(reviewEv.map(e => e.category));
    if (cats.size >= 2) { score += 1; breakdown.push(`${cats.size} different problem types (+1)`); }
    if (websiteSignals && websiteSignals.researched && !websiteSignals.hasChat && !websiteSignals.hasOnlineBooking) {
      score += 1; breakdown.push('website has no chat widget or online booking (+1)');
    }
    return { score: Math.min(10, score), breakdown };
  }

  // Chat/booking tools detected on the website (names from website-scraper.js)
  const CHAT_TOOLS = ['Intercom', 'Drift', 'LiveChat', 'Zendesk', 'Tawk.to', 'Crisp', 'Tidio', 'Freshdesk', 'Podium', 'Birdeye', 'Facebook Messenger Chat', 'HubSpot Chat', 'Chatbot'];
  const BOOKING_TOOLS = ['Calendly', 'Acuity Scheduling', 'Square Appointments', 'Setmore', 'HotDoc', 'HealthEngine', 'Cliniko', 'Nookal', 'Halaxy', 'Mindbody', 'Fresha', 'Timely', 'SimplyBook', 'Zenoti', 'OpenTable', 'ResDiary', 'Glofox', 'NexHealth', 'ServiceM8', 'Tradify', 'Jobber', 'Housecall Pro', 'Centaur', 'Online Booking Link'];

  function websiteSignals(lead) {
    const tech = lead.technologies || [];
    return {
      researched: !!lead.websiteResearched,
      hasChat: tech.some(t => CHAT_TOOLS.includes(t)),
      hasOnlineBooking: tech.some(t => BOOKING_TOOLS.includes(t)),
      reviewCount: lead.reviewCount || 0,
      rating: lead.rating || null,
      hasPhone: !!lead.phone,
      hasEmail: !!lead.email
    };
  }

  // ------------------------------------------------------------------
  // Email verification
  // ------------------------------------------------------------------
  const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
  const FREE_MAIL = /@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|bigpond|optusnet|iinet|tpg|internode|westnet)\./i;

  function rootDomain(host) {
    const h = String(host || '').toLowerCase().replace(/^www\./, '');
    const parts = h.split('.');
    // keep 3 labels for second-level ccTLDs like .com.au / .co.uk
    if (parts.length >= 3 && /^(com|net|org|edu|gov|co|asn|id)$/.test(parts[parts.length - 2])) {
      return parts.slice(-3).join('.');
    }
    return parts.slice(-2).join('.');
  }

  function websiteDomain(url) {
    try { return rootDomain(new URL(url.startsWith('http') ? url : 'https://' + url).hostname); } catch (e) { return ''; }
  }

  async function dnsHasRecord(domain, type, fetchFn) {
    try {
      const r = await fetchFn(`https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=${type}`);
      if (!r.ok) return null;
      const j = await r.json();
      return Array.isArray(j.Answer) && j.Answer.some(a => a.type === (type === 'MX' ? 15 : 1));
    } catch (e) { return null; }
  }

  // Returns { status: valid|risky|invalid, method, reason }
  async function verifyEmail(email, opts = {}) {
    const fetchFn = opts.fetch || fetch;
    const e = String(email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(e)) return { status: 'invalid', method: 'syntax', reason: 'bad syntax' };

    if (opts.millionVerifierKey) {
      try {
        const r = await fetchFn(`https://api.millionverifier.com/api/v3/?api=${encodeURIComponent(opts.millionVerifierKey)}&email=${encodeURIComponent(e)}&timeout=10`);
        const j = await r.json();
        if (opts.onPaidCheck) opts.onPaidCheck();
        const map = { ok: 'valid', catch_all: 'risky', unknown: 'risky', invalid: 'invalid', disposable: 'invalid' };
        if (j && j.result) return { status: map[j.result] || 'risky', method: 'millionverifier', reason: j.result };
      } catch (err) { /* fall through to DNS check */ }
    }

    const domain = e.split('@')[1];
    const mx = await dnsHasRecord(domain, 'MX', fetchFn);
    if (mx === false) {
      const a = await dnsHasRecord(domain, 'A', fetchFn);
      if (a === false || a === null) return { status: 'invalid', method: 'dns', reason: 'domain has no mail server' };
      return { status: 'risky', method: 'dns', reason: 'no MX record (A record only)' };
    }
    if (mx === null) return { status: 'risky', method: 'dns', reason: 'DNS lookup failed' };
    if (FREE_MAIL.test(e)) return { status: 'risky', method: 'dns', reason: 'free mailbox, not company domain' };
    if (opts.websiteDomain && rootDomain(domain) !== opts.websiteDomain) {
      return { status: 'risky', method: 'dns', reason: 'domain differs from website' };
    }
    return { status: 'valid', method: 'dns', reason: 'company domain accepts mail (MX)' };
  }

  // Order candidate emails: owner first, then on-domain, then generic
  function rankEmails(lead) {
    const site = websiteDomain(lead.website || '');
    const all = [...new Set([lead.ownerEmail, lead.contactEmail, ...(lead.allEmails || [])]
      .filter(Boolean).map(x => x.toLowerCase()))];
    const onSite = x => site && (x.endsWith('@' + site) || x.endsWith('.' + site));
    // An address on another company's domain (web agency, platform, supplier)
    // is not the business's contact. Free-mail (gmail etc.) is allowed as risky.
    // Off-domain addresses are kept only when the site links them as a contact
    // (franchise or group email); plain-text credits are dropped.
    const linked = new Set((lead.mailtoEmails || []).map(x => x.toLowerCase()));
    const usable = all.filter(x => !site || onSite(x) || FREE_MAIL.test(x) || linked.has(x));
    const score = x => (x === (lead.ownerEmail || '').toLowerCase() ? 0 : 2)
      + (onSite(x) ? 0 : 3)
      + (FREE_MAIL.test(x) ? 1 : 0)
      + (/^(noreply|no-reply|donotreply|privacy|accounts?|billing|careers|jobs|recruitment|hr)@/.test(x) ? 4 : 0);
    return usable.sort((a, b) => score(a) - score(b));
  }

  // ------------------------------------------------------------------
  // Query handling: "Dental clinics in Sydney" -> variants for more results
  // ------------------------------------------------------------------
  function parseQuery(q) {
    const s = String(q || '').trim().replace(/\s+/g, ' ');
    const m = s.match(/^(.*?)\s+(?:in|near|around|at)\s+(.+)$/i);
    return m ? { industry: m[1].trim(), location: m[2].trim(), raw: s } : { industry: s, location: '', raw: s };
  }

  function fallbackVariants(parsed) {
    const { industry, location } = parsed;
    if (!location) return ['north', 'south', 'east', 'west'].map(d => `${industry} ${d}`);
    return [
      `${industry} in ${location} CBD`,
      `${industry} in North ${location}`,
      `${industry} in South ${location}`,
      `${industry} in East ${location}`,
      `${industry} in West ${location}`,
      `${industry} in Inner ${location}`
    ];
  }

  function areasPrompt(parsed) {
    return `List 8 suburbs or districts spread across ${parsed.location} that each have many local businesses. Return ONLY JSON: {"areas":["...", "..."]}`;
  }

  // ------------------------------------------------------------------
  // Cost tracking (USD per 1M tokens). Override in Options if prices change.
  // ------------------------------------------------------------------
  const PRICES = {
    'claude-opus-5-5': [4, 20],
    'claude-sonnet-5-5': [2, 10],
    'claude-haiku-5-5': [0.10, 0.50],
    'claude-haiku-4-5': [1, 5],
    'claude-sonnet-4-6': [3, 15],
    'gpt-4o-mini': [0.15, 0.60],
    'gpt-4.1-mini': [0.40, 1.60],
    'gemini-2.5-flash-lite': [0.10, 0.40],
    'gemini-2.5-flash': [0.30, 2.50]
  };

  function tokenCost(model, inTok, outTok) {
    const p = PRICES[model];
    if (!p) return 0;
    return (inTok * p[0] + outTok * p[1]) / 1e6;
  }

  function newCostTracker(verifyPrice = 0.0037) {
    return {
      aiCalls: 0, inputTokens: 0, outputTokens: 0, aiCostUsd: 0,
      paidVerifications: 0, verifyCostUsd: 0, verifyPrice,
      addAI(model, inTok, outTok) {
        this.aiCalls++; this.inputTokens += inTok || 0; this.outputTokens += outTok || 0;
        this.aiCostUsd += tokenCost(model, inTok || 0, outTok || 0);
      },
      addVerification() { this.paidVerifications++; this.verifyCostUsd += this.verifyPrice; },
      total() { return this.aiCostUsd + this.verifyCostUsd; }
    };
  }

  root.LeadIntent = {
    CATEGORIES, PRICES, CHAT_TOOLS, BOOKING_TOOLS,
    parseRelativeDate, isoDate, recentReviews, prefilter,
    extractEvidenceLocal, buildEvidencePrompt, validateAIEvidence, hydrateEvidence,
    scoreIntent, websiteSignals, websiteEvidence, WEBSITE_GAP,
    verifyEmail, rankEmails, rootDomain, websiteDomain,
    parseQuery, fallbackVariants, areasPrompt,
    tokenCost, newCostTracker
  };
})(typeof self !== 'undefined' ? self : globalThis);

// Fast website research without opening tabs.
// Downloads the homepage plus likely contact/about/team pages in parallel and
// reads emails, phone numbers, an owner/director name and the chat/booking
// tools the site uses. Works in the service worker and in Node (tests).
(function (root) {
  const TECH = {
    // Online booking
    'Calendly': ['calendly.com'], 'Acuity Scheduling': ['acuityscheduling'], 'Square Appointments': ['squareup.com/appointments', 'square.site/book'],
    'Setmore': ['setmore'], 'HotDoc': ['hotdoc.com.au'], 'HealthEngine': ['healthengine.com.au'], 'Cliniko': ['cliniko.com'],
    'Nookal': ['nookal.com'], 'Halaxy': ['halaxy.com'], 'Mindbody': ['mindbodyonline', 'mindbody.io'], 'Fresha': ['fresha.com'],
    'Timely': ['gettimely.com'], 'SimplyBook': ['simplybook.me', 'simplybook.it'], 'Zenoti': ['zenoti.com'], 'OpenTable': ['opentable.com'],
    'ResDiary': ['resdiary.com'], 'Glofox': ['glofox.com'], 'NexHealth': ['nexhealth'], 'ServiceM8': ['servicem8.com'],
    'Tradify': ['tradifyhq.com'], 'Jobber': ['getjobber.com'], 'Housecall Pro': ['housecallpro.com'], 'Centaur': ['centaurportal.com'],
    // Chat / messaging
    'Intercom': ['widget.intercom.io', 'intercomcdn'], 'Drift': ['js.driftt.com', 'drift.com/'], 'LiveChat': ['livechatinc.com'],
    'Zendesk': ['zdassets.com', 'static.zdassets'], 'Tawk.to': ['embed.tawk.to'], 'Crisp': ['client.crisp.chat'], 'Tidio': ['code.tidio.co'],
    'Freshdesk': ['freshchat', 'wchat.freshchat'], 'Podium': ['podium.com'], 'Birdeye': ['birdeye.com'],
    'Facebook Messenger Chat': ['fb-customerchat', 'xfbml.customerchat'], 'HubSpot Chat': ['usemessages.com', 'hs-messages-iframe'],
    'Chatbot': ['chatbot.com', 'manychat', 'botpress', 'voiceflow', 'landbot.io', 'chatbase.co', 'elfsight.com/ai-chatbot'],
    // CRM / marketing (context only)
    'HubSpot': ['js.hs-scripts.com', 'hs-analytics'], 'Mailchimp': ['chimpstatic'], 'ActiveCampaign': ['activehosted.com'],
    'WordPress': ['wp-content'], 'Wix': ['parastorage.com', 'wixsite'], 'Squarespace': ['squarespace'], 'Shopify': ['cdn.shopify']
  };
  const BOOKING_LINK = /<a\b[^>]*>\s*(?:<[^>]+>\s*)*(book (online|now|an appointment|a table|appointment)|make a booking|schedule (online|now))\s*</i;

  const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}/gi;
  const BAD_EMAIL = /\.(png|jpe?g|gif|svg|webp|css|js)$|@(sentry|wixpress|example|domain|email|yourdomain|sentry-next)\.|^(name|your|user|email|info@example)/i;

  const OWNER_TITLES = 'Owner|Co-Owner|Founder|Co-Founder|Director|Managing Director|Principal|Principal Dentist|Practice Owner|Practice Principal|Principal Solicitor|Principal Lawyer|Licensee|Licensee in Charge|CEO|General Manager|Practice Manager|Head Coach|Head Physiotherapist|Clinic Director|Proprietor';
  const NAME = "(?:Dr\\.?\\s+)?[A-Z][a-z'’-]+(?:\\s+[A-Z][a-z'’-]+){1,2}";
  const OWNER_RES = [
    new RegExp(`(${NAME})\\s*[,|–—-]?\\s*(?:<[^>]+>\\s*)*\\(?(${OWNER_TITLES})\\b`, 'g'),
    new RegExp(`\\b(${OWNER_TITLES})\\s*[:|–—-]?\\s*(?:<[^>]+>\\s*)*(${NAME})`, 'g')
  ];

  // Cloudflare "email protection" hides addresses as hex: data-cfemail="..."
  function cfDecode(hex) {
    try {
      const key = parseInt(hex.slice(0, 2), 16);
      let out = '';
      for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
      return out;
    } catch { return ''; }
  }

  function decode(html) {
    html = html.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
    html = html.replace(/data-cfemail=["']([0-9a-f]+)["']/gi, (_, h) => ` >${cfDecode(h)}< `)
      .replace(/\/cdn-cgi\/l\/email-protection#([0-9a-f]+)/gi, (_, h) => 'mailto:' + cfDecode(h));
    return html
      .replace(/&#64;|&#x40;|%40|\[at\]|\(at\)|\s+at\s+(?=[a-z0-9-]+\s*(?:\.|dot))/gi, '@')
      .replace(/\[dot\]|\(dot\)/gi, '.')
      .replace(/&amp;/g, '&');
  }

  function textOf(html) {
    return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  }

  function extract(html, pageUrl) {
    const d = decode(html);
    const emails = new Set();
    const mailto = new Set();
    for (const m of d.matchAll(/mailto:([^"'?\s>]+)/gi)) {
      let e = m[1]; try { e = decodeURIComponent(e); } catch {}
      e = e.toLowerCase();
      emails.add(e); mailto.add(e);
    }
    for (const m of textOf(d).matchAll(EMAIL_RE)) emails.add(m[0].toLowerCase());
    const phones = [...d.matchAll(/href=["']tel:([^"']+)["']/gi)].map(m => decodeURIComponent(m[1]).trim());

    const lower = html.toLowerCase();
    const tech = Object.entries(TECH).filter(([, sigs]) => sigs.some(s => lower.includes(s))).map(([k]) => k);
    if (BOOKING_LINK.test(html)) tech.push('Online Booking Link');

    let owner = null;
    const text = textOf(html);
    for (const re of OWNER_RES) {
      re.lastIndex = 0;
      const m = re.exec(text);
      if (m) {
        const [a, b] = [m[1], m[2]];
        const isTitleFirst = new RegExp(`^(${OWNER_TITLES})$`).test(a);
        owner = { name: (isTitleFirst ? b : a).trim(), title: (isTitleFirst ? a : b).trim() };
        break;
      }
    }

    const links = {};
    for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      const label = textOf(m[2]).trim().toLowerCase();
      let href;
      try { href = new URL(m[1], pageUrl).href; } catch { continue; }
      if (!href.startsWith(new URL(pageUrl).origin)) continue;
      if (!links.contact && /contact/.test(label + href)) links.contact = href;
      if (!links.team && /(our team|meet the team|team|our people|staff|dentists|doctors|agents)/.test(label)) links.team = href;
      if (!links.about && /about/.test(label + href)) links.about = href;
    }

    const okEmail = e => /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(e) && !BAD_EMAIL.test(e);
    return {
      emails: [...emails].filter(okEmail),
      mailto: [...mailto].filter(okEmail),
      phones,
      tech,
      owner,
      links
    };
  }

  async function get(url, fetchFn, ms) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try {
      const r = await fetchFn(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'Accept': 'text/html' } });
      if (!r.ok || !/html/i.test(r.headers.get('content-type') || 'text/html')) return null;
      const html = await r.text();
      return { url: r.url || url, html: html.slice(0, 1500000) };
    } catch { return null; } finally { clearTimeout(t); }
  }

  // Returns the same shape researchWebsiteDeep() used to return.
  async function research(url, { fetch: fetchFn = root.fetch.bind(root), timeoutMs = 8000 } = {}) {
    if (!/^https?:/i.test(url)) url = 'https://' + url;
    const home = await get(url, fetchFn, timeoutMs);
    if (!home) return null;
    const first = extract(home.html, home.url);
    const origin = new URL(home.url).origin;
    const extra = new Set([first.links.contact, first.links.team, first.links.about,
      origin + '/contact', origin + '/contact-us', origin + '/about', origin + '/about-us', origin + '/our-team',
      origin + '/team', origin + '/contact/', origin + '/privacy-policy'].filter(Boolean));
    const pages = (await Promise.all([...extra].slice(0, 9).map(u => get(u, fetchFn, timeoutMs)))).filter(Boolean);

    const all = [first, ...pages.map(p => extract(p.html, p.url))];
    const emails = [...new Set(all.flatMap(x => x.emails))];
    const technologies = [...new Set(all.flatMap(x => x.tech))];
    const owner = all.map(x => x.owner).find(Boolean) || null;
    return {
      url: home.url,
      contactEmail: emails[0] || null,
      allEmails: emails.slice(0, 10),
      mailtoEmails: [...new Set(all.flatMap(x => x.mailto))],
      phone: all.flatMap(x => x.phones)[0] || null,
      technologies,
      ownerName: owner?.name || null,
      ownerTitle: owner?.title || null,
      pagesRead: 1 + pages.length,
      jsHeavy: home.html.length < 3000 || (/__next|data-reactroot|ng-version|wix/i.test(home.html) && textOf(home.html).length < 800)
    };
  }

  root.SiteFetch = { research, extract, TECH };
})(typeof self !== 'undefined' ? self : globalThis);

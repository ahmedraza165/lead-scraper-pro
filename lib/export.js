// Export utilities - CSV, JSON, clipboard

class DataExporter {
  static HEADERS = [
    'business_name', 'phone', 'website', 'address', 'city', 'state', 'zip',
    'rating', 'review_count', 'category', 'hours', 'google_maps_url', 'place_id',
    'owner_name', 'owner_title', 'owner_email', 'owner_linkedin',
    'team_size', 'contact_email', 'contact_form_url',
    'company_linkedin', 'facebook', 'instagram', 'twitter', 'yelp',
    'technologies', 'year_founded', 'services',
    'pain_point_summary', 'negative_review_themes', 'positive_themes',
    'sentiment_score', 'voice_ai_fit', 'automation_fit',
    'lead_score', 'lead_tier', 'scraped_date'
  ];

  static leadToRow(lead) {
    const social = lead.socialLinks || {};
    return [
      lead.name || '',
      lead.phone || '',
      lead.website || '',
      lead.fullAddress || lead.address || '',
      lead.city || '',
      lead.state || '',
      lead.zip || '',
      lead.rating ?? '',
      lead.reviewCount ?? '',
      lead.category || '',
      lead.hours || '',
      lead.mapsUrl || '',
      lead.placeId || '',
      lead.ownerName || '',
      lead.ownerTitle || '',
      lead.ownerEmail || '',
      lead.ownerLinkedIn || '',
      lead.teamSize ?? '',
      lead.contactEmail || '',
      lead.contactFormUrl || '',
      lead.companyLinkedIn || '',
      social.facebook || '',
      social.instagram || '',
      social.twitter || '',
      social.yelp || '',
      (lead.technologies || []).join('; '),
      lead.yearFounded ?? '',
      (lead.services || []).join('; '),
      lead.analysis?.summary || '',
      (lead.analysis?.negativeThemes || []).join('; '),
      (lead.analysis?.positiveThemes || []).join('; '),
      lead.analysis?.sentimentScore ?? '',
      lead.analysis?.voiceAIFit ? 'Yes' : 'No',
      lead.analysis?.automationFit ? 'Yes' : 'No',
      lead.scoring?.score ?? '',
      lead.scoring?.tier || '',
      lead.scrapedAt || ''
    ];
  }

  static toCSV(leads) {
    if (!leads || leads.length === 0) return '';

    const rows = leads.map(lead => DataExporter.leadToRow(lead));

    return [
      DataExporter.HEADERS.join(','),
      ...rows.map(row =>
        row.map(cell => `"${String(cell).replace(/"/g, '""')}"`)
          .join(',')
      )
    ].join('\n');
  }

  static toJSON(leads) {
    if (!leads || leads.length === 0) return '[]';

    const cleaned = leads.map(lead => {
      const row = DataExporter.leadToRow(lead);
      const obj = {};
      DataExporter.HEADERS.forEach((header, i) => {
        obj[header] = row[i];
      });
      return obj;
    });

    return JSON.stringify(cleaned, null, 2);
  }

  static downloadCSV(leads, filename = 'leads.csv') {
    const csv = DataExporter.toCSV(leads);
    DataExporter.downloadBlob(csv, filename, 'text/csv;charset=utf-8;');
  }

  static downloadJSON(leads, filename = 'leads.json') {
    const json = DataExporter.toJSON(leads);
    DataExporter.downloadBlob(json, filename, 'application/json');
  }

  static downloadBlob(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  static async copyToClipboard(leads, format = 'csv') {
    const content = format === 'json'
      ? DataExporter.toJSON(leads)
      : DataExporter.toCSV(leads);
    await navigator.clipboard.writeText(content);
    return true;
  }

  static toTSV(leads) {
    if (!leads || leads.length === 0) return '';

    const rows = leads.map(lead => DataExporter.leadToRow(lead));

    return [
      DataExporter.HEADERS.join('\t'),
      ...rows.map(row => row.map(cell => String(cell).replace(/\t/g, ' ')).join('\t'))
    ].join('\n');
  }

  // --- D2 Media task format: one row per qualified lead ---
  static TASK_HEADERS = [
    'business_name', 'contact_name', 'contact_title', 'email', 'email_status', 'email_check',
    'phone', 'website', 'intent_score', 'intent_evidence', 'evidence_source_link',
    'evidence_date', 'evidence_count', 'intent_signals', 'score_breakdown', 'source',
    'address', 'google_rating', 'review_count', 'category', 'search_query', 'scraped_at'
  ];

  static leadToTaskRow(lead) {
    const ev = lead.evidence || [];
    const labels = (globalThis.LeadIntent && LeadIntent.CATEGORIES) || {};
    const evidenceText = ev.slice(0, 3).map(e =>
      `[${e.date || e.rawDate}] ${e.rating ? e.rating + '★ ' : ''}${e.author || 'Reviewer'}: "${e.quote}"`
    ).join(' | ');
    return [
      lead.name || '',
      lead.ownerName || '',
      lead.ownerTitle || '',
      lead.email || '',
      lead.emailStatus || '',
      lead.emailCheck || '',
      lead.phone || '',
      lead.website || '',
      lead.intentScore ?? '',
      evidenceText,
      ev[0]?.link || lead.mapsUrl || '',
      ev[0]?.date || '',
      ev.length,
      [...new Set(ev.map(e => labels[e.category]?.label || e.category))].join('; '),
      (lead.intentBreakdown || []).join('; '),
      lead.source || 'Google Maps',
      lead.fullAddress || lead.address || '',
      lead.rating ?? '',
      lead.reviewCount ?? '',
      lead.category || '',
      lead.searchQuery || '',
      lead.scrapedAt || ''
    ];
  }

  static toTaskCSV(leads) {
    const esc = c => `"${String(c).replace(/"/g, '""')}"`;
    return '﻿' + [
      DataExporter.TASK_HEADERS.join(','),
      ...(leads || []).map(l => DataExporter.leadToTaskRow(l).map(esc).join(','))
    ].join('\n');
  }

  static slug(text) {
    return String(text || 'leads').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'leads';
  }

  static downloadTaskCSV(leads, run) {
    DataExporter.downloadBlob(DataExporter.toTaskCSV(leads), `${DataExporter.slug(run?.query)}-leads.csv`, 'text/csv;charset=utf-8;');
  }

  // Run summary: funnel + cost per lead
  static toCostReport(run) {
    if (!run) return 'No run recorded yet.';
    const c = run.cost || {};
    const mins = run.finishedAt ? ((new Date(run.finishedAt) - new Date(run.startedAt)) / 60000).toFixed(1) : '?';
    return [
      `Search: ${run.query}`,
      `Started: ${run.startedAt}   Finished: ${run.finishedAt || '-'}   (${mins} min)   Status: ${run.status}`,
      `Analysis: ${run.analysisMode}   Email verification: ${run.verifyMode}`,
      `Google Maps searches: ${(run.searches || []).join(' | ')}`,
      '',
      'FUNNEL',
      `  Businesses checked:              ${run.scanned}`,
      `  No reviews read (signal from website): ${run.skippedNoRecentReviews}`,
      `  Skipped - no automation pain:    ${run.skippedNoEvidence}`,
      `  Skipped - no usable email:       ${run.skippedNoEmail}`,
      `  Skipped - duplicates:            ${run.skippedDuplicate}`,
      `  Qualified leads:                 ${run.qualified}`,
      '',
      'COST (USD)',
      `  AI calls: ${c.aiCalls ?? 0}  (${c.inputTokens ?? 0} input / ${c.outputTokens ?? 0} output tokens)  = $${(c.aiCostUsd ?? 0).toFixed(4)}`,
      `  Paid email verifications: ${c.paidVerifications ?? 0}  = $${(c.verifyCostUsd ?? 0).toFixed(4)}`,
      `  Scraping (runs in your own browser):  $0.0000`,
      `  TOTAL: $${(c.totalUsd ?? 0).toFixed(4)}`,
      `  COST PER LEAD: ${c.costPerLeadUsd != null ? '$' + c.costPerLeadUsd.toFixed(4) : 'n/a'}`
    ].join('\n');
  }

  static downloadCostReport(run) {
    DataExporter.downloadBlob(DataExporter.toCostReport(run), `${DataExporter.slug(run?.query)}-cost-report.txt`, 'text/plain;charset=utf-8;');
  }

  // --- Instantly.ai-ready export ---
  // Exactly 10 columns in the order expected by Instantly's CSV importer.
  // Every row has every column (empty string when data is missing) so the
  // importer never misaligns rows.
  static INSTANTLY_HEADERS = [
    'first_name', 'last_name', 'email', 'phone', 'job_title',
    'company', 'website', 'owner', 'location', 'linkedin'
  ];

  static splitName(fullName) {
    const n = (fullName || '').trim().replace(/\s+/g, ' ');
    if (!n) return { first: '', last: '' };
    const parts = n.split(' ');
    if (parts.length === 1) return { first: parts[0], last: '' };
    return { first: parts[0], last: parts.slice(1).join(' ') };
  }

  static formatLocation(lead) {
    const city = (lead.city || '').trim();
    const state = (lead.state || '').trim();
    if (city && state) return `${city}, ${state}`;
    return city || state || '';
  }

  static leadToInstantlyRow(lead) {
    const { first, last } = DataExporter.splitName(lead.ownerName);
    const email = lead.email || lead.ownerEmail || lead.contactEmail || '';
    return [
      first,
      last,
      email,
      lead.phone || '',
      lead.ownerTitle || '',
      lead.name || '',
      lead.website || '',
      lead.ownerName || '',
      DataExporter.formatLocation(lead),
      lead.ownerLinkedIn || ''
    ];
  }

  static toInstantlyCSV(leads) {
    if (!leads || leads.length === 0) return '';

    const rows = leads.map(lead => DataExporter.leadToInstantlyRow(lead));

    return [
      DataExporter.INSTANTLY_HEADERS.join(','),
      ...rows.map(row =>
        row.map(cell => `"${String(cell).replace(/"/g, '""')}"`)
          .join(',')
      )
    ].join('\n');
  }

  static downloadInstantlyCSV(leads, filename = 'leads-instantly.csv') {
    const csv = DataExporter.toInstantlyCSV(leads);
    DataExporter.downloadBlob(csv, filename, 'text/csv;charset=utf-8;');
  }

  // --- Apollo.io-ready export ---
  // Column names match Apollo's CSV importer auto-mapping. Like the Instantly
  // export, every row has every column (empty when missing) so the importer
  // never misaligns.
  static APOLLO_HEADERS = [
    'first_name', 'last_name', 'email', 'title', 'company',
    'company_website', 'linkedin_url', 'phone', 'city', 'state'
  ];

  static leadToApolloRow(lead) {
    const { first, last } = DataExporter.splitName(lead.ownerName);
    const email = lead.email || lead.ownerEmail || lead.contactEmail || '';
    return [
      first,
      last,
      email,
      lead.ownerTitle || '',
      lead.name || '',
      lead.website || '',
      lead.ownerLinkedIn || '',
      lead.phone || '',
      (lead.city || '').trim(),
      (lead.state || '').trim()
    ];
  }

  static toApolloCSV(leads) {
    if (!leads || leads.length === 0) return '';

    const rows = leads.map(lead => DataExporter.leadToApolloRow(lead));

    return [
      DataExporter.APOLLO_HEADERS.join(','),
      ...rows.map(row =>
        row.map(cell => `"${String(cell).replace(/"/g, '""')}"`)
          .join(',')
      )
    ].join('\n');
  }

  static downloadApolloCSV(leads, filename = 'leads-apollo.csv') {
    const csv = DataExporter.toApolloCSV(leads);
    DataExporter.downloadBlob(csv, filename, 'text/csv;charset=utf-8;');
  }
}

// Side panel - displays scraped results with filtering, sorting, and detail views

let allLeads = [];
let filteredLeads = [];
let selectedIds = new Set();

const resultsContainer = document.getElementById('results-container');
const emptyState = document.getElementById('empty-state');
const searchInput = document.getElementById('search-input');
const tierFilter = document.getElementById('tier-filter');
const sortBy = document.getElementById('sort-by');
const selectAllCheckbox = document.getElementById('select-all-checkbox');
const selectedCount = document.getElementById('selected-count');
const exportSelectedInstantly = document.getElementById('export-selected-instantly');
const exportSelectedApollo = document.getElementById('export-selected-apollo');
const exportSelectedCsv = document.getElementById('export-selected-csv');
const exportSelectedJson = document.getElementById('export-selected-json');
const deleteSelected = document.getElementById('delete-selected');
const detailPanel = document.getElementById('detail-panel');
const detailName = document.getElementById('detail-name');
const detailScore = document.getElementById('detail-score');
const detailContent = document.getElementById('detail-content');
const closeDetail = document.getElementById('close-detail');

// Load results
function loadResults() {
  chrome.storage.local.get(['lastResults'], (result) => {
    if (result.lastResults && result.lastResults.length > 0) {
      allLeads = result.lastResults;
      applyFilters();
    }
  });
}

// Apply search, tier filter, and sort
function applyFilters() {
  const search = searchInput.value.toLowerCase();
  const tier = tierFilter.value;
  const sort = sortBy.value;

  filteredLeads = allLeads.filter(lead => {
    const matchesSearch = !search ||
      (lead.name || '').toLowerCase().includes(search) ||
      (lead.address || '').toLowerCase().includes(search) ||
      (lead.category || '').toLowerCase().includes(search) ||
      (lead.ownerName || '').toLowerCase().includes(search);

    const matchesTier = tier === 'all' || lead.scoring?.tier === tier;

    return matchesSearch && matchesTier;
  });

  // Sort
  filteredLeads.sort((a, b) => {
    switch (sort) {
      case 'score':
        return (b.scoring?.score || 0) - (a.scoring?.score || 0);
      case 'name':
        return (a.name || '').localeCompare(b.name || '');
      case 'rating':
        return (b.rating || 0) - (a.rating || 0);
      case 'reviews':
        return (b.reviewCount || 0) - (a.reviewCount || 0);
      default:
        return 0;
    }
  });

  renderResults();
}

// Render lead cards
function renderResults() {
  if (filteredLeads.length === 0) {
    resultsContainer.innerHTML = '';
    emptyState.classList.remove('hidden');
    resultsContainer.appendChild(emptyState);
    return;
  }

  emptyState.classList.add('hidden');
  resultsContainer.innerHTML = filteredLeads.map((lead, index) => {
    const id = lead.mapsUrl || index;
    const isSelected = selectedIds.has(id);
    const score = lead.intentScore ?? lead.scoring?.score ?? 0;
    const tier = lead.scoring?.tier || 'D';
    const tierClass = `score-${tier.toLowerCase()}`;

    const tags = [];
    if (lead.evidence?.length > 0) {
      tags.push(`<span class="tag tag-pain">${lead.evidence.length} complaint${lead.evidence.length > 1 ? 's' : ''}</span>`);
    }
    if (lead.email) {
      tags.push(`<span class="tag tag-owner">email ${escapeHtml(lead.emailStatus || '')}</span>`);
    }
    if (lead.technologies?.length > 0) {
      tags.push(`<span class="tag tag-tech">${lead.technologies.length} tech</span>`);
    }
    if (lead.ownerName) {
      tags.push(`<span class="tag tag-owner">Owner found</span>`);
    }

    return `
      <div class="lead-card ${isSelected ? 'selected' : ''}" data-index="${index}" data-id="${id}">
        <input type="checkbox" ${isSelected ? 'checked' : ''} data-id="${id}">
        <div class="lead-info">
          <div class="lead-name">${escapeHtml(lead.name || 'Unknown')}</div>
          <div class="lead-meta">
            <span class="rating">${lead.rating ? lead.rating.toFixed(1) + ' stars' : 'No rating'}</span>
            <span>${lead.reviewCount || 0} reviews</span>
            ${lead.phone ? `<span>${escapeHtml(lead.phone)}</span>` : ''}
          </div>
          ${lead.category ? `<div class="lead-category">${escapeHtml(lead.category)}</div>` : ''}
          ${tags.length > 0 ? `<div class="lead-tags">${tags.join('')}</div>` : ''}
        </div>
        <div class="score-badge ${tierClass}">${score}</div>
      </div>
    `;
  }).join('');

  // Attach click handlers
  resultsContainer.querySelectorAll('.lead-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.type === 'checkbox') {
        handleCheckbox(e);
        return;
      }
      const index = parseInt(card.dataset.index);
      showDetail(filteredLeads[index]);
    });
  });

  updateSelectedUI();
}

// Handle checkbox toggle
function handleCheckbox(e) {
  e.stopPropagation();
  const id = e.target.dataset.id;
  if (e.target.checked) {
    selectedIds.add(id);
  } else {
    selectedIds.delete(id);
  }
  updateSelectedUI();
}

// Update selected count and buttons
function updateSelectedUI() {
  const count = selectedIds.size;
  selectedCount.textContent = `${count} selected`;
  exportSelectedInstantly.disabled = count === 0;
  exportSelectedApollo.disabled = count === 0;
  exportSelectedCsv.disabled = count === 0;
  exportSelectedJson.disabled = count === 0;
  deleteSelected.disabled = count === 0;
  selectAllCheckbox.checked = count > 0 && count === filteredLeads.length;

  // Update card styles
  resultsContainer.querySelectorAll('.lead-card').forEach(card => {
    const checkbox = card.querySelector('input[type="checkbox"]');
    if (selectedIds.has(card.dataset.id)) {
      card.classList.add('selected');
      checkbox.checked = true;
    } else {
      card.classList.remove('selected');
      checkbox.checked = false;
    }
  });
}

// Show detail panel
function showDetail(lead) {
  detailName.textContent = lead.name || 'Unknown';

  const score = lead.intentScore ?? lead.scoring?.score ?? 0;
  const tier = lead.scoring?.tier || 'D';
  detailScore.textContent = `${score}/10`;
  detailScore.className = `score-badge score-${tier.toLowerCase()}`;

  const labels = (window.LeadIntent && LeadIntent.CATEGORIES) || {};
  detailContent.innerHTML = `
    ${lead.evidence?.length ? `
    <div class="detail-section">
      <h3>Buying-Intent Evidence</h3>
      ${lead.evidence.map(e => `
        <div class="pain-summary">
          <strong>${escapeHtml(labels[e.category]?.label || e.category)}</strong>
          — ${escapeHtml(e.date || e.rawDate)} · ${e.rating ? e.rating + '★' : ''} ${escapeHtml(e.author || '')}<br>
          "${escapeHtml(e.quote)}"
        </div>`).join('')}
      ${detailRow('Source', lead.mapsUrl, true)}
      ${detailRow('Score breakdown', (lead.intentBreakdown || []).join('; '))}
    </div>` : ''}

    <div class="detail-section">
      <h3>Contact Information</h3>
      ${detailRow('Email', lead.email ? `${lead.email} (${lead.emailStatus})` : null)}
      ${detailRow('Email check', lead.emailCheck)}
      ${detailRow('Phone', lead.phone)}
      ${detailRow('Website', lead.website, true)}
      ${detailRow('Address', lead.fullAddress || lead.address)}
      ${detailRow('City', lead.city)}
      ${detailRow('State', lead.state)}
      ${detailRow('ZIP', lead.zip)}
      ${detailRow('Google Maps', lead.mapsUrl, true)}
      ${detailRow('Hours', lead.hours)}
    </div>

    <div class="detail-section">
      <h3>Owner / Decision Maker</h3>
      ${detailRow('Name', lead.ownerName)}
      ${detailRow('Title', lead.ownerTitle)}
      ${detailRow('Email', lead.ownerEmail)}
      ${detailRow('LinkedIn', lead.ownerLinkedIn, true)}
      ${detailRow('Team Size', lead.teamSize)}
      ${detailRow('Contact Email', lead.contactEmail)}
      ${detailRow('Company LinkedIn', lead.companyLinkedIn, true)}
    </div>

    <div class="detail-section">
      <h3>Business Details</h3>
      ${detailRow('Category', lead.category)}
      ${detailRow('Rating', lead.rating ? `${lead.rating} stars` : null)}
      ${detailRow('Reviews', lead.reviewCount)}
      ${detailRow('Year Founded', lead.yearFounded)}
      ${detailRow('Services', (lead.services || []).join(', ') || null)}
    </div>

    ${lead.technologies?.length > 0 ? `
    <div class="detail-section">
      <h3>Technologies Detected</h3>
      <div class="lead-tags">
        ${lead.technologies.map(t => `<span class="tag tag-tech">${escapeHtml(t)}</span>`).join('')}
      </div>
    </div>
    ` : ''}

    ${lead.socialLinks ? `
    <div class="detail-section">
      <h3>Social Media</h3>
      ${Object.entries(lead.socialLinks || {}).map(([platform, url]) =>
        detailRow(platform.charAt(0).toUpperCase() + platform.slice(1), url, true)
      ).join('')}
    </div>
    ` : ''}

    ${lead.analysis ? `
    <div class="detail-section">
      <h3>Review Analysis</h3>
      ${lead.analysis.summary ? `<div class="pain-summary">${escapeHtml(lead.analysis.summary)}</div>` : ''}
      ${detailRow('Sentiment Score', lead.analysis.sentimentScore ? `${lead.analysis.sentimentScore}/10` : null)}
      ${detailRow('Responsiveness Issues', lead.analysis.responsivenessIssues ? 'Yes' : 'No')}
      ${detailRow('Availability Issues', lead.analysis.availabilityIssues ? 'Yes' : 'No')}
      ${detailRow('Follow-up Issues', lead.analysis.followupIssues ? 'Yes' : 'No')}
      ${detailRow('Technology Issues', lead.analysis.technologyIssues ? 'Yes' : 'No')}
      ${detailRow('Voice AI Fit', lead.analysis.voiceAIFit ? 'Yes' : 'No')}
      ${detailRow('Automation Fit', lead.analysis.automationFit ? 'Yes' : 'No')}
      ${lead.analysis.negativeThemes?.length > 0 ? `
        <div class="lead-tags" style="margin-top: 8px;">
          ${lead.analysis.negativeThemes.map(t => `<span class="tag tag-pain">${escapeHtml(t)}</span>`).join('')}
        </div>
      ` : ''}
    </div>
    ` : ''}

    ${lead.scoring ? `
    <div class="detail-section">
      <h3>Lead Score Breakdown</h3>
      ${Object.entries(lead.scoring.breakdown || {}).map(([factor, pts]) =>
        detailRow(factor.replace(/([A-Z])/g, ' $1').trim(), `+${pts} pts`)
      ).join('')}
    </div>
    ` : ''}
  `;

  detailPanel.classList.remove('hidden');
  requestAnimationFrame(() => {
    detailPanel.classList.add('visible');
  });
}

function detailRow(label, value, isLink = false) {
  if (value == null || value === '' || value === undefined) return '';
  const displayValue = isLink
    ? `<a href="${escapeHtml(String(value))}" target="_blank" rel="noopener">${escapeHtml(String(value))}</a>`
    : escapeHtml(String(value));
  return `
    <div class="detail-row">
      <span class="detail-label">${escapeHtml(label)}</span>
      <span class="detail-value">${displayValue}</span>
    </div>
  `;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Event listeners
searchInput.addEventListener('input', applyFilters);
tierFilter.addEventListener('change', applyFilters);
sortBy.addEventListener('change', applyFilters);

selectAllCheckbox.addEventListener('change', (e) => {
  if (e.target.checked) {
    filteredLeads.forEach((lead, i) => {
      selectedIds.add(lead.mapsUrl || i);
    });
  } else {
    selectedIds.clear();
  }
  updateSelectedUI();
});

closeDetail.addEventListener('click', () => {
  detailPanel.classList.remove('visible');
  setTimeout(() => detailPanel.classList.add('hidden'), 200);
});

// Export selected leads
exportSelectedInstantly.addEventListener('click', () => {
  const selected = getSelectedLeads();
  if (selected.length > 0) {
    DataExporter.downloadInstantlyCSV(selected);
  }
});

exportSelectedApollo.addEventListener('click', () => {
  const selected = getSelectedLeads();
  if (selected.length > 0) {
    DataExporter.downloadApolloCSV(selected);
  }
});

exportSelectedCsv.addEventListener('click', () => {
  const selected = getSelectedLeads();
  if (selected.length > 0) {
    chrome.storage.local.get(['lastRun'], r => DataExporter.downloadTaskCSV(selected, r.lastRun));
  }
});

exportSelectedJson.addEventListener('click', () => {
  const selected = getSelectedLeads();
  if (selected.length > 0) {
    DataExporter.downloadJSON(selected);
  }
});

deleteSelected.addEventListener('click', () => {
  if (!confirm(`Delete ${selectedIds.size} selected leads?`)) return;

  allLeads = allLeads.filter(lead => !selectedIds.has(lead.mapsUrl));
  selectedIds.clear();
  chrome.storage.local.set({ lastResults: allLeads });
  applyFilters();
});

function getSelectedLeads() {
  return allLeads.filter(lead => selectedIds.has(lead.mapsUrl));
}

// Listen for updates from background
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'SCRAPE_COMPLETE') {
    allLeads = message.results;
    applyFilters();
  }
});

// Listen for storage changes
chrome.storage.onChanged.addListener((changes) => {
  if (changes.lastResults) {
    allLeads = changes.lastResults.newValue || [];
    applyFilters();
  }
});

// Initial load
loadResults();

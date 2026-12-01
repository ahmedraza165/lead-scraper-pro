document.addEventListener('DOMContentLoaded', () => {
  const startBtn = document.getElementById('start-btn');
  const stopBtn = document.getElementById('stop-btn');
  const maxResultsSlider = document.getElementById('max-results');
  const maxResultsValue = document.getElementById('max-results-value');
  const researchWebsites = document.getElementById('research-websites');
  const analyzeReviews = document.getElementById('analyze-reviews');
  const progressSection = document.getElementById('progress-section');
  const progressFill = document.getElementById('progress-fill');
  const progressText = document.getElementById('progress-text');
  const resultsSection = document.getElementById('results-section');
  const notMapsWarning = document.getElementById('not-maps-warning');
  const totalCount = document.getElementById('total-count');
  const tierACount = document.getElementById('tier-a-count');
  const tierBCount = document.getElementById('tier-b-count');
  const viewResultsBtn = document.getElementById('view-results-btn');
  const exportInstantlyBtn = document.getElementById('export-instantly-btn');
  const exportApolloBtn = document.getElementById('export-apollo-btn');
  const exportCsvBtn = document.getElementById('export-csv-btn');
  const exportJsonBtn = document.getElementById('export-json-btn');
  const copyBtn = document.getElementById('copy-btn');
  const settingsLink = document.getElementById('settings-link');
  const clearDataLink = document.getElementById('clear-data-link');

  let isOnMaps = false;

  // Check if current tab is Google Maps
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const url = tabs[0]?.url || '';
    isOnMaps = url.includes('google.com/maps') || url.includes('maps.google.com');

    if (!isOnMaps) {
      notMapsWarning.classList.remove('hidden');
      startBtn.disabled = true;
    }
  });

  // Max results slider
  maxResultsSlider.addEventListener('input', () => {
    maxResultsValue.textContent = maxResultsSlider.value;
  });

  // Load saved settings
  chrome.storage.local.get(['settings'], (result) => {
    if (result.settings) {
      maxResultsSlider.value = result.settings.maxResults || 50;
      maxResultsValue.textContent = maxResultsSlider.value;
      researchWebsites.checked = result.settings.researchWebsites !== false;
      analyzeReviews.checked = result.settings.analyzeReviews !== false;
    }
  });

  // Check for existing results
  chrome.storage.local.get(['lastResults'], (result) => {
    if (result.lastResults && result.lastResults.length > 0) {
      showResults(result.lastResults);
    }
  });

  // Check if a scrape is already running (e.g. popup was closed and re-opened)
  chrome.runtime.sendMessage({ type: 'GET_STATUS' }, (status) => {
    if (status?.isRunning) {
      startBtn.classList.add('hidden');
      stopBtn.classList.remove('hidden');
      progressSection.classList.remove('hidden');
      progressText.textContent = `Scraping in progress... (${status.resultCount} found so far)`;
    }
  });

  // Start scraping
  startBtn.addEventListener('click', () => {
    // Merge popup fields into the saved settings so we don't clobber
    // options-page values (aiAnalysis, API keys, aiProvider, maxDelay, etc.)
    chrome.storage.local.get(['settings'], (result) => {
      const merged = {
        ...(result.settings || {}),
        maxResults: parseInt(maxResultsSlider.value),
        researchWebsites: researchWebsites.checked,
        analyzeReviews: analyzeReviews.checked
      };

      chrome.storage.local.set({ settings: merged });

      startBtn.classList.add('hidden');
      stopBtn.classList.remove('hidden');
      progressSection.classList.remove('hidden');
      resultsSection.classList.add('hidden');
      progressFill.style.width = '0%';
      progressText.textContent = 'Starting scrape...';

      chrome.runtime.sendMessage({
        type: 'START_FULL_SCRAPE',
        settings: merged
      });
    });
  });

  // Stop scraping
  stopBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'STOP_SCRAPE' });
    stopBtn.classList.add('hidden');
    startBtn.classList.remove('hidden');
    progressText.textContent = 'Stopped.';
  });

  // Listen for progress updates
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'SCRAPE_PROGRESS') {
      const percent = Math.round((message.current / message.total) * 100);
      progressFill.style.width = `${percent}%`;
      progressText.textContent = message.status || `Scraping ${message.current}/${message.total} businesses...`;
    }

    if (message.type === 'SCRAPE_COMPLETE') {
      stopBtn.classList.add('hidden');
      startBtn.classList.remove('hidden');
      progressText.textContent = 'Complete!';
      progressFill.style.width = '100%';

      showResults(message.results);

      // Save results
      chrome.storage.local.set({ lastResults: message.results });
    }

    if (message.type === 'SCRAPE_ERROR') {
      stopBtn.classList.add('hidden');
      startBtn.classList.remove('hidden');
      progressText.textContent = `Error: ${message.error}`;
      progressFill.style.width = '0%';
    }
  });

  function showResults(results) {
    resultsSection.classList.remove('hidden');
    totalCount.textContent = results.length;

    const tierA = results.filter(r => r.scoring?.tier === 'A').length;
    const tierB = results.filter(r => r.scoring?.tier === 'B').length;
    tierACount.textContent = tierA;
    tierBCount.textContent = tierB;
  }

  // View results in side panel
  viewResultsBtn.addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      chrome.sidePanel.open({ tabId: tabs[0].id });
    });
  });

  // Export for Instantly (10-column CSV)
  exportInstantlyBtn.addEventListener('click', () => {
    chrome.storage.local.get(['lastResults'], (result) => {
      if (result.lastResults && result.lastResults.length > 0) {
        DataExporter.downloadInstantlyCSV(result.lastResults);
      }
    });
  });

  // Export for Apollo (10-column CSV mapped to Apollo's importer)
  exportApolloBtn.addEventListener('click', () => {
    chrome.storage.local.get(['lastResults'], (result) => {
      if (result.lastResults && result.lastResults.length > 0) {
        DataExporter.downloadApolloCSV(result.lastResults);
      }
    });
  });

  // Export CSV
  exportCsvBtn.addEventListener('click', () => {
    chrome.storage.local.get(['lastResults'], (result) => {
      if (result.lastResults && result.lastResults.length > 0) {
        DataExporter.downloadCSV(result.lastResults);
      }
    });
  });

  // Export JSON
  exportJsonBtn.addEventListener('click', () => {
    chrome.storage.local.get(['lastResults'], (result) => {
      if (result.lastResults && result.lastResults.length > 0) {
        DataExporter.downloadJSON(result.lastResults);
      }
    });
  });

  // Copy to clipboard
  copyBtn.addEventListener('click', async () => {
    chrome.storage.local.get(['lastResults'], async (result) => {
      if (result.lastResults && result.lastResults.length > 0) {
        await DataExporter.copyToClipboard(result.lastResults);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2000);
      }
    });
  });

  // Settings
  settingsLink.addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  });

  // Clear data
  clearDataLink.addEventListener('click', (e) => {
    e.preventDefault();
    if (confirm('Clear all scraped data?')) {
      chrome.runtime.sendMessage({ type: 'CLEAR_DATA' });
      resultsSection.classList.add('hidden');
      progressSection.classList.add('hidden');
    }
  });

});

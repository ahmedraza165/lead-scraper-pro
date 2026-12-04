document.addEventListener('DOMContentLoaded', () => {
  const $ = id => document.getElementById(id);
  const startBtn = $('start-btn');
  const stopBtn = $('stop-btn');
  const query = $('query');
  const targetLeads = $('target-leads');
  const maxScan = $('max-scan');
  const requireEmail = $('require-email');
  const progressSection = $('progress-section');
  const progressFill = $('progress-fill');
  const progressText = $('progress-text');
  const resultsSection = $('results-section');

  const bindRange = (el, out) => el.addEventListener('input', () => { $(out).textContent = el.value; });
  bindRange(targetLeads, 'target-leads-value');
  bindRange(maxScan, 'max-scan-value');

  chrome.storage.local.get(['settings', 'lastResults', 'lastRun'], (r) => {
    const s = r.settings || {};
    query.value = s.query || '';
    targetLeads.value = s.targetLeads || 40;
    $('target-leads-value').textContent = targetLeads.value;
    maxScan.value = s.maxScan || 150;
    $('max-scan-value').textContent = maxScan.value;
    requireEmail.checked = s.requireEmail === true;
    if (r.lastRun) showResults(r.lastResults || [], r.lastRun);
  });

  chrome.runtime.sendMessage({ type: 'GET_STATUS' }, (status) => {
    if (status?.isRunning) {
      setRunning(true);
      progressText.textContent = `Running... ${status.resultCount} leads found`;
    }
  });

  function setRunning(on) {
    startBtn.classList.toggle('hidden', on);
    stopBtn.classList.toggle('hidden', !on);
    if (on) progressSection.classList.remove('hidden');
  }

  startBtn.addEventListener('click', () => {
    chrome.storage.local.get(['settings'], (result) => {
      const merged = {
        ...(result.settings || {}),
        query: query.value.trim(),
        targetLeads: parseInt(targetLeads.value, 10),
        maxScan: parseInt(maxScan.value, 10),
        requireEmail: requireEmail.checked
      };
      chrome.storage.local.set({ settings: merged });
      setRunning(true);
      resultsSection.classList.add('hidden');
      progressFill.style.width = '0%';
      progressText.textContent = 'Starting...';
      chrome.runtime.sendMessage({ type: 'START_FULL_SCRAPE', settings: merged });
    });
  });

  stopBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'STOP_SCRAPE' });
    progressText.textContent = 'Stopping after the current business...';
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'SCRAPE_PROGRESS') {
      const target = parseInt(targetLeads.value, 10) || 40;
      progressFill.style.width = `${Math.min(100, Math.round((message.current / target) * 100))}%`;
      progressText.textContent = `${message.current}/${target} leads found  —  ${message.status}`;
    }
    if (message.type === 'SCRAPE_COMPLETE') {
      setRunning(false);
      progressFill.style.width = '100%';
      progressText.textContent = message.run?.status === 'stopped' ? 'Stopped.' : 'Complete!';
      showResults(message.results, message.run);
    }
    if (message.type === 'SCRAPE_ERROR') {
      setRunning(false);
      progressText.textContent = `Error: ${message.error}`;
    }
  });

  function showResults(results, run) {
    resultsSection.classList.remove('hidden');
    $('total-count').textContent = results.length;
    const cpl = run?.cost?.costPerLeadUsd;
    $('cpl').textContent = cpl != null ? '$' + cpl.toFixed(3) : '-';
  }

  const withResults = fn => () => chrome.storage.local.get(['lastResults', 'lastRun'], r => fn(r.lastResults || [], r.lastRun));

  $('export-task-btn').addEventListener('click', withResults((leads, run) => leads.length && DataExporter.downloadTaskCSV(leads, run)));
  $('export-cost-btn').addEventListener('click', withResults((_l, run) => DataExporter.downloadCostReport(run)));
  $('export-csv-btn').addEventListener('click', withResults(leads => leads.length && DataExporter.downloadCSV(leads)));
  $('export-json-btn').addEventListener('click', withResults(leads => leads.length && DataExporter.downloadJSON(leads)));
  $('export-instantly-btn').addEventListener('click', withResults(leads => leads.length && DataExporter.downloadInstantlyCSV(leads)));

  $('view-results-btn').addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      chrome.sidePanel.open({ tabId: tabs[0].id });
    });
  });

  $('settings-link').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });

  $('clear-data-link').addEventListener('click', (e) => {
    e.preventDefault();
    if (confirm('Clear all scraped data?')) {
      chrome.runtime.sendMessage({ type: 'CLEAR_DATA' });
      resultsSection.classList.add('hidden');
      progressSection.classList.add('hidden');
    }
  });
});

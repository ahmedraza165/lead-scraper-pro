// Options page logic

document.addEventListener('DOMContentLoaded', () => {
  const maxResults = document.getElementById('max-results');
  const maxResultsValue = document.getElementById('max-results-value');
  const minDelay = document.getElementById('min-delay');
  const minDelayValue = document.getElementById('min-delay-value');
  const maxDelay = document.getElementById('max-delay');
  const maxDelayValue = document.getElementById('max-delay-value');
  const maxReviews = document.getElementById('max-reviews');
  const maxReviewsValue = document.getElementById('max-reviews-value');
  const researchWebsites = document.getElementById('research-websites');
  const analyzeReviews = document.getElementById('analyze-reviews');
  const aiAnalysis = document.getElementById('ai-analysis');
  const aiProvider = document.getElementById('ai-provider');
  const anthropicKey = document.getElementById('anthropic-key');
  const openaiKey = document.getElementById('openai-key');
  const googleKey = document.getElementById('google-key');
  const aiModel = document.getElementById('ai-model');
  const mvKey = document.getElementById('mv-key');
  const reviewMonths = document.getElementById('review-months');
  const reviewMonthsValue = document.getElementById('review-months-value');
  reviewMonths.addEventListener('input', () => { reviewMonthsValue.textContent = reviewMonths.value; });
  const saveBtn = document.getElementById('save-btn');
  const savedNotice = document.getElementById('saved-notice');
  const clearBtn = document.getElementById('clear-btn');
  const testAiBtn = document.getElementById('test-ai-btn');
  const testAiResult = document.getElementById('test-ai-result');
  const fastModeBtn = document.getElementById('fast-mode-btn');
  const totalLeads = document.getElementById('total-leads');
  const totalSessions = document.getElementById('total-sessions');

  // Slider display updates
  maxResults.addEventListener('input', () => {
    maxResultsValue.textContent = maxResults.value;
  });

  minDelay.addEventListener('input', () => {
    minDelayValue.textContent = minDelay.value + 's';
    if (parseInt(minDelay.value) >= parseInt(maxDelay.value)) {
      maxDelay.value = parseInt(minDelay.value) + 1;
      maxDelayValue.textContent = maxDelay.value + 's';
    }
  });

  maxDelay.addEventListener('input', () => {
    maxDelayValue.textContent = maxDelay.value + 's';
    if (parseInt(maxDelay.value) <= parseInt(minDelay.value)) {
      minDelay.value = parseInt(maxDelay.value) - 1;
      minDelayValue.textContent = minDelay.value + 's';
    }
  });

  maxReviews.addEventListener('input', () => {
    maxReviewsValue.textContent = maxReviews.value;
  });

  // Load saved settings
  chrome.storage.local.get(['settings'], (result) => {
    const s = result.settings || {};
    maxResults.value = s.maxResults || 50;
    maxResultsValue.textContent = maxResults.value;
    minDelay.value = s.minDelay || 2;
    minDelayValue.textContent = minDelay.value + 's';
    maxDelay.value = s.maxDelay || 5;
    maxDelayValue.textContent = maxDelay.value + 's';
    maxReviews.value = s.maxReviews || 30;
    maxReviewsValue.textContent = maxReviews.value;
    researchWebsites.checked = s.researchWebsites !== false;
    analyzeReviews.checked = s.analyzeReviews !== false;
    aiAnalysis.checked = s.aiAnalysis !== false;
    aiProvider.value = s.aiProvider || 'anthropic';
    anthropicKey.value = s.anthropicKey || '';
    openaiKey.value = s.openaiKey || '';
    googleKey.value = s.googleKey || '';
    aiModel.value = s.aiModel || '';
    mvKey.value = s.millionVerifierKey || '';
    reviewMonths.value = s.reviewMonths ?? 0;
    reviewMonthsValue.textContent = reviewMonths.value;
  });

  // Load stats
  chrome.storage.local.get(['lastResults'], (result) => {
    totalLeads.textContent = result.lastResults?.length || 0;
  });

  // Count sessions from IndexedDB
  try {
    const request = indexedDB.open('LeadScraperDB', 1);
    request.onsuccess = (event) => {
      const db = event.target.result;
      if (db.objectStoreNames.contains('sessions')) {
        const tx = db.transaction('sessions', 'readonly');
        const countReq = tx.objectStore('sessions').count();
        countReq.onsuccess = () => {
          totalSessions.textContent = countReq.result;
        };
      }
      if (db.objectStoreNames.contains('leads')) {
        const tx = db.transaction('leads', 'readonly');
        const countReq = tx.objectStore('leads').count();
        countReq.onsuccess = () => {
          const storedCount = countReq.result;
          if (storedCount > parseInt(totalLeads.textContent)) {
            totalLeads.textContent = storedCount;
          }
        };
      }
    };
  } catch (e) {
    // IndexedDB not available
  }

  // Save settings
  saveBtn.addEventListener('click', () => {
    const settings = {
      maxResults: parseInt(maxResults.value),
      minDelay: parseInt(minDelay.value),
      maxDelay: parseInt(maxDelay.value),
      maxReviews: parseInt(maxReviews.value),
      researchWebsites: researchWebsites.checked,
      analyzeReviews: analyzeReviews.checked,
      aiAnalysis: aiAnalysis.checked,
      aiProvider: aiProvider.value,
      anthropicKey: sanitizeKey(anthropicKey.value),
      openaiKey: sanitizeKey(openaiKey.value),
      googleKey: sanitizeKey(googleKey.value)
    };

    settings.aiModel = aiModel.value.trim();
    settings.millionVerifierKey = sanitizeKey(mvKey.value);
    settings.reviewMonths = parseInt(reviewMonths.value, 10);

    chrome.storage.local.get(['settings'], (prev) => chrome.storage.local.set({ settings: { ...(prev.settings || {}), ...settings } }, () => {
      savedNotice.classList.add('visible');
      setTimeout(() => savedNotice.classList.remove('visible'), 2000);
    }));
  });

  // Strip non-ASCII and trim — defends against invisible chars (zero-width space,
  // smart quotes) that get copied along with keys and break fetch() headers.
  function sanitizeKey(raw) {
    return (raw || '').trim().replace(/[^\x20-\x7E]/g, '');
  }

  // Test AI API key — sends a minimal request to the selected provider
  testAiBtn.addEventListener('click', async () => {
    const provider = aiProvider.value;
    const rawKey =
      provider === 'openai' ? openaiKey.value
      : provider === 'google' ? googleKey.value
      : anthropicKey.value;
    const key = sanitizeKey(rawKey);

    testAiResult.className = 'test-result';
    if (!key) {
      testAiResult.textContent = `No ${provider} API key entered`;
      testAiResult.classList.add('error');
      return;
    }

    // Warn if we stripped hidden characters during sanitization.
    if (rawKey.trim().length !== key.length) {
      testAiResult.textContent =
        'Key contained hidden/non-ASCII characters — please clear the field and re-paste from the provider console.';
      testAiResult.classList.add('error');
      return;
    }

    testAiBtn.disabled = true;
    testAiResult.textContent = 'Testing…';

    try {
      const { ok, detail } = await testProvider(provider, key);
      if (ok) {
        testAiResult.textContent = `✓ ${provider} key works`;
        testAiResult.classList.add('success');
      } else {
        testAiResult.textContent = `✗ Failed: ${detail}`;
        testAiResult.classList.add('error');
      }
    } catch (err) {
      testAiResult.textContent = `✗ Network error: ${err.message}`;
      testAiResult.classList.add('error');
    } finally {
      testAiBtn.disabled = false;
    }
  });

  async function testProvider(provider, apiKey) {
    if (provider === 'openai') {
      const r = await fetch('https://api.openai.com/v1/models', {
        headers: { 'Authorization': `Bearer ${apiKey}` }
      });
      if (r.ok) return { ok: true };
      return { ok: false, detail: `${r.status} ${r.statusText}` };
    }
    if (provider === 'google') {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`
      );
      if (r.ok) return { ok: true };
      return { ok: false, detail: `${r.status} ${r.statusText}` };
    }
    // Anthropic — no lightweight list endpoint, send a 10-token message.
    // anthropic-dangerous-direct-browser-access is required because we're
    // calling from a browser/extension context, not a server.
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model: aiModel.value.trim().startsWith('claude-') ? aiModel.value.trim() : 'claude-opus-5-5',
        max_tokens: 200,
        messages: [{ role: 'user', content: 'hi' }]
      })
    });
    if (r.ok) return { ok: true };
    return { ok: false, detail: `${r.status} ${r.statusText}` };
  }

  // Fast Mode preset — tuned for Instantly / Apollo CSV export
  fastModeBtn.addEventListener('click', () => {
    researchWebsites.checked = true;
    analyzeReviews.checked = false;
    aiAnalysis.checked = false;
    savedNotice.textContent = 'Preset applied — click Save Settings';
    savedNotice.classList.add('visible');
    setTimeout(() => {
      savedNotice.classList.remove('visible');
      savedNotice.textContent = 'Settings saved!';
    }, 2500);
  });

  // Clear all data
  clearBtn.addEventListener('click', () => {
    if (!confirm('This will delete ALL scraped leads and session data. Are you sure?')) return;

    chrome.storage.local.remove(['lastResults']);
    chrome.runtime.sendMessage({ type: 'CLEAR_DATA' });

    totalLeads.textContent = '0';
    totalSessions.textContent = '0';

    savedNotice.textContent = 'Data cleared!';
    savedNotice.classList.add('visible');
    setTimeout(() => {
      savedNotice.classList.remove('visible');
      savedNotice.textContent = 'Settings saved!';
    }, 2000);
  });
});

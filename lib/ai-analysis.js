// Thin multi-provider LLM client used for intent extraction.
// Every call returns token usage so the run can report its real cost.
// Supports Anthropic (Claude), OpenAI (GPT) and Google (Gemini).

const DEFAULT_MODELS = {
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-4o-mini',
  google: 'gemini-2.5-flash-lite'
};

class AIClient {
  constructor({ provider = 'anthropic', apiKey, model } = {}) {
    this.provider = provider;
    this.apiKey = apiKey;
    this.model = model || DEFAULT_MODELS[provider];
  }

  // Returns { text, inputTokens, outputTokens, model }
  async complete(prompt, maxTokens = 2000) {
    if (this.provider === 'openai') return this._openai(prompt, maxTokens);
    if (this.provider === 'google') return this._google(prompt, maxTokens);
    return this._anthropic(prompt, maxTokens);
  }

  // Parse the first JSON object in a model reply
  static parseJSON(text) {
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch (e) { return null; }
  }

  async _anthropic(prompt, maxTokens) {
    // Claude 5-generation models: thinking is adaptive and always on; keep
    // effort low for this simple classification so thinking tokens stay small.
    const isGen5 = /^claude-(opus|sonnet|haiku|fable)-5/.test(this.model);
    const body = {
      model: this.model,
      max_tokens: maxTokens,
      messages: [{ role: 'user', content: prompt }]
    };
    const headers = {
      'Content-Type': 'application/json',
      'x-api-key': this.apiKey,
      'anthropic-version': '2023-06-01',
      // Required when calling from a browser/extension rather than a server.
      'anthropic-dangerous-direct-browser-access': 'true'
    };
    if (isGen5) body.output_config = { effort: 'low' };
    // Server-side refusal fallback (Opus 5.5 / Sonnet 5.5)
    if (/^claude-(opus-5-5|sonnet-5-5)/.test(this.model)) {
      headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
      body.fallbacks = 'default';
    }

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', headers, body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`Anthropic API error: ${response.status}`);
    const data = await response.json();
    if (data.stop_reason === 'refusal') throw new Error('Anthropic refusal');
    const textBlock = (data.content || []).find(b => b.type === 'text');
    return {
      text: textBlock?.text || '',
      inputTokens: data.usage?.input_tokens || 0,
      outputTokens: data.usage?.output_tokens || 0,
      model: this.model
    };
  }

  async _openai(prompt, maxTokens) {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: prompt }],
        response_format: { type: 'json_object' }
      })
    });
    if (!response.ok) throw new Error(`OpenAI API error: ${response.status}`);
    const data = await response.json();
    return {
      text: data.choices?.[0]?.message?.content || '',
      inputTokens: data.usage?.prompt_tokens || 0,
      outputTokens: data.usage?.completion_tokens || 0,
      model: this.model
    };
  }

  async _google(prompt, maxTokens) {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens: maxTokens }
        })
      }
    );
    if (!response.ok) throw new Error(`Google API error: ${response.status}`);
    const data = await response.json();
    return {
      text: data.candidates?.[0]?.content?.parts?.[0]?.text || '',
      inputTokens: data.usageMetadata?.promptTokenCount || 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount || 0,
      model: this.model
    };
  }
}

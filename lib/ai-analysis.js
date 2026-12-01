// AI-powered review analysis with local fallback
// Supports Anthropic (Claude), OpenAI (GPT), and Google (Gemini).

class ReviewAnalyzer {
  constructor(config = {}) {
    // Backward compat: a bare string is treated as an Anthropic key.
    if (typeof config === 'string') {
      this.provider = 'anthropic';
      this.apiKey = config;
      this.model = null;
    } else {
      this.provider = config.provider || 'anthropic';
      this.apiKey = config.apiKey || null;
      this.model = config.model || null;
    }
  }

  // Local keyword-based analysis (no API required)
  analyzeLocally(reviews) {
    const analysis = {
      positiveThemes: [],
      negativeThemes: [],
      painPoints: [],
      responsivenessIssues: false,
      availabilityIssues: false,
      followupIssues: false,
      technologyIssues: false,
      staffingIssues: false,
      sentimentScore: 0,
      voiceAIFit: false,
      automationFit: false,
      summary: ''
    };

    if (!reviews || reviews.length === 0) return analysis;

    const painKeywords = {
      responsiveness: [
        'slow', 'no response', 'didn\'t respond', 'never responded',
        'didn\'t call back', 'no call back', 'waiting for', 'unreachable',
        'hard to get ahold', 'never heard back', 'ignored', 'unresponsive',
        'took forever', 'days to respond', 'weeks to respond'
      ],
      availability: [
        'after hours', 'closed', 'unavailable', 'voicemail', 'busy',
        'hard to reach', 'missed call', 'never available', 'couldn\'t reach',
        'office hours only', 'no one answered', 'no answer', 'always busy'
      ],
      followup: [
        'follow up', 'follow-up', 'forgot', 'dropped', 'fell through',
        'never called back', 'ghosted', 'abandoned', 'no update',
        'never followed', 'lost my file', 'forgot about', 'no followup'
      ],
      technology: [
        'website', 'outdated', 'old school', 'paperwork', 'manual',
        'fax', 'old system', 'ancient', 'no online', 'can\'t do online',
        'technology', 'old fashioned', 'not tech'
      ],
      staffing: [
        'understaffed', 'short staffed', 'overwhelmed', 'overworked',
        'too busy', 'turnover', 'new person', 'keeps losing staff',
        'different person every time', 'high turnover', 'not enough staff'
      ]
    };

    const positiveKeywords = {
      professional: ['professional', 'knowledgeable', 'expert', 'experienced'],
      responsive: ['responsive', 'quick response', 'fast response', 'answered immediately'],
      friendly: ['friendly', 'kind', 'patient', 'caring', 'helpful'],
      efficient: ['efficient', 'smooth', 'seamless', 'easy process'],
      trustworthy: ['honest', 'trustworthy', 'reliable', 'dependable']
    };

    let positiveCount = 0;
    let negativeCount = 0;
    let neutralCount = 0;

    for (const review of reviews) {
      const text = (review.text || '').toLowerCase();
      const rating = review.rating || 3;

      // Sentiment counting
      if (rating >= 4) positiveCount++;
      else if (rating <= 2) negativeCount++;
      else neutralCount++;

      // Check for pain keywords in low-rated reviews
      if (rating <= 3) {
        for (const [category, keywords] of Object.entries(painKeywords)) {
          if (keywords.some(kw => text.includes(kw))) {
            const key = `${category}Issues`;
            analysis[key] = true;
            if (!analysis.painPoints.includes(category)) {
              analysis.painPoints.push(category);
            }
          }
        }
      }

      // Check for positive themes in high-rated reviews
      if (rating >= 4) {
        for (const [theme, keywords] of Object.entries(positiveKeywords)) {
          if (keywords.some(kw => text.includes(kw))) {
            if (!analysis.positiveThemes.includes(theme)) {
              analysis.positiveThemes.push(theme);
            }
          }
        }
      }
    }

    // Calculate sentiment score (1-10)
    const total = reviews.length;
    if (total > 0) {
      const weightedScore = (positiveCount * 10 + neutralCount * 5 + negativeCount * 1) / total;
      analysis.sentimentScore = Math.round(weightedScore);
    }

    // Determine fit scores
    analysis.negativeThemes = [...analysis.painPoints];
    analysis.voiceAIFit = analysis.responsivenessIssues || analysis.availabilityIssues;
    analysis.automationFit = analysis.followupIssues || analysis.technologyIssues;

    // Generate summary
    if (analysis.painPoints.length > 0) {
      const painDescriptions = {
        responsiveness: 'slow response times',
        availability: 'availability/after-hours issues',
        followup: 'follow-up problems',
        technology: 'outdated technology/systems',
        staffing: 'staffing challenges'
      };
      const descriptions = analysis.painPoints.map(p => painDescriptions[p]);
      analysis.summary = `Reviews indicate ${descriptions.join(', ')}. ${negativeCount} of ${total} reviews mention these issues.`;
    } else if (negativeCount === 0) {
      analysis.summary = 'Mostly positive reviews with no clear pain points identified.';
    } else {
      analysis.summary = `${negativeCount} negative reviews found but no specific operational patterns identified.`;
    }

    return analysis;
  }

  // AI-powered analysis — routes to the configured provider, falls back to local on any error.
  async analyzeWithAI(reviews, businessType = 'business') {
    if (!this.apiKey) {
      return this.analyzeLocally(reviews);
    }

    const reviewsText = reviews.map((r, i) =>
      `Review ${i + 1} (${r.rating || '?'} stars, ${r.date || 'no date'}): ${r.text}`
    ).join('\n\n');

    const prompt = `Analyze these Google reviews for a ${businessType} business.

Reviews:
${reviewsText}

Return ONLY valid JSON (no other text):
{
  "positiveThemes": ["theme1", "theme2"],
  "negativeThemes": ["theme1", "theme2"],
  "responsivenessIssues": true/false,
  "availabilityIssues": true/false,
  "followupIssues": true/false,
  "technologyIssues": true/false,
  "staffingIssues": true/false,
  "sentimentScore": 1-10,
  "painPointSummary": "One sentence summary",
  "voiceAIFit": true/false,
  "automationFit": true/false
}`;

    try {
      let text = '';
      if (this.provider === 'openai') {
        text = await this._callOpenAI(prompt);
      } else if (this.provider === 'google') {
        text = await this._callGoogle(prompt);
      } else {
        text = await this._callAnthropic(prompt);
      }

      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          ...parsed,
          summary: parsed.painPointSummary || parsed.summary || '',
          painPoints: parsed.negativeThemes || []
        };
      }
    } catch (error) {
      console.error(`AI analysis error (${this.provider}):`, error);
    }

    return this.analyzeLocally(reviews);
  }

  async _callAnthropic(prompt) {
    const model = this.model || 'claude-sonnet-4-20250514';
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        // Required when calling from a browser/extension rather than a server.
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({
        model,
        max_tokens: 1000,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    if (!response.ok) throw new Error(`Anthropic API error: ${response.status}`);
    const data = await response.json();
    return data.content?.[0]?.text || '';
  }

  async _callOpenAI(prompt) {
    const model = this.model || 'gpt-4o-mini';
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.apiKey}`
      },
      body: JSON.stringify({
        model,
        max_tokens: 1000,
        messages: [{ role: 'user', content: prompt }],
        response_format: { type: 'json_object' }
      })
    });
    if (!response.ok) throw new Error(`OpenAI API error: ${response.status}`);
    const data = await response.json();
    return data.choices?.[0]?.message?.content || '';
  }

  async _callGoogle(prompt) {
    const model = this.model || 'gemini-1.5-flash';
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            maxOutputTokens: 1000
          }
        })
      }
    );
    if (!response.ok) throw new Error(`Google API error: ${response.status}`);
    const data = await response.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }
}

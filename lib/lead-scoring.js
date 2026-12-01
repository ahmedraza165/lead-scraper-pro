// Lead scoring algorithm

class LeadScorer {
  constructor(config = {}) {
    this.weights = {
      reviewCount: 15,
      rating: 20,
      teamSize: 15,
      hasWebsite: 10,
      hasOwnerInfo: 15,
      hasPainPoints: 25,
      ...config.weights
    };
  }

  score(lead) {
    let score = 0;
    const breakdown = {};

    // Review count (10-200 is the sweet spot)
    if (lead.reviewCount >= 10 && lead.reviewCount <= 200) {
      breakdown.reviewCount = this.weights.reviewCount;
      score += this.weights.reviewCount;
    } else if (lead.reviewCount > 200) {
      // Large businesses still get some credit
      breakdown.reviewCount = Math.round(this.weights.reviewCount * 0.5);
      score += breakdown.reviewCount;
    } else if (lead.reviewCount > 0) {
      // Small but active
      breakdown.reviewCount = Math.round(this.weights.reviewCount * 0.3);
      score += breakdown.reviewCount;
    }

    // Rating (3.0-4.5 = room to improve = opportunity)
    if (lead.rating >= 3.0 && lead.rating <= 4.5) {
      breakdown.rating = this.weights.rating;
      score += this.weights.rating;
    } else if (lead.rating > 4.5) {
      // Great rating - less pain to sell into
      breakdown.rating = Math.round(this.weights.rating * 0.7);
      score += breakdown.rating;
    } else if (lead.rating > 0 && lead.rating < 3.0) {
      // Very low rating - might be too risky
      breakdown.rating = Math.round(this.weights.rating * 0.5);
      score += breakdown.rating;
    }

    // Team size (5-50 is ideal)
    if (lead.teamSize >= 5 && lead.teamSize <= 50) {
      breakdown.teamSize = this.weights.teamSize;
      score += this.weights.teamSize;
    } else if (lead.teamSize > 50) {
      breakdown.teamSize = Math.round(this.weights.teamSize * 0.5);
      score += breakdown.teamSize;
    } else if (lead.teamSize > 0) {
      breakdown.teamSize = Math.round(this.weights.teamSize * 0.3);
      score += breakdown.teamSize;
    }

    // Has website
    if (lead.website) {
      breakdown.hasWebsite = this.weights.hasWebsite;
      score += this.weights.hasWebsite;
    }

    // Has owner info (name, email, or LinkedIn)
    const ownerInfoCount = [lead.ownerName, lead.ownerEmail, lead.ownerLinkedIn]
      .filter(Boolean).length;
    if (ownerInfoCount >= 2) {
      breakdown.hasOwnerInfo = this.weights.hasOwnerInfo;
      score += this.weights.hasOwnerInfo;
    } else if (ownerInfoCount === 1) {
      breakdown.hasOwnerInfo = Math.round(this.weights.hasOwnerInfo * 0.6);
      score += breakdown.hasOwnerInfo;
    }

    // Has pain points from review analysis
    if (lead.analysis?.painPoints?.length > 0) {
      const painPointCount = lead.analysis.painPoints.length;
      const painScore = Math.min(painPointCount / 3, 1) * this.weights.hasPainPoints;
      breakdown.hasPainPoints = Math.round(painScore);
      score += breakdown.hasPainPoints;

      // Bonus: Voice AI fit (responsiveness/availability issues)
      if (lead.analysis.voiceAIFit) {
        breakdown.voiceAIFit = 10;
        score += 10;
      }

      // Bonus: Automation fit (follow-up/technology issues)
      if (lead.analysis.automationFit) {
        breakdown.automationFit = 10;
        score += 10;
      }
    }

    const finalScore = Math.min(Math.round(score), 100);

    return {
      score: finalScore,
      breakdown,
      tier: this.getTier(finalScore)
    };
  }

  getTier(score) {
    if (score >= 80) return 'A';
    if (score >= 60) return 'B';
    if (score >= 40) return 'C';
    return 'D';
  }

  // Rank and sort leads by score
  rankLeads(leads) {
    return leads
      .map(lead => ({
        ...lead,
        scoring: this.score(lead)
      }))
      .sort((a, b) => b.scoring.score - a.scoring.score);
  }

  // Get scoring explanation for a lead
  explain(lead) {
    const scoring = this.score(lead);
    const lines = [];

    for (const [factor, points] of Object.entries(scoring.breakdown)) {
      const label = factor
        .replace(/([A-Z])/g, ' $1')
        .replace(/^./, str => str.toUpperCase())
        .trim();
      lines.push(`${label}: +${points} pts`);
    }

    lines.push(`Total: ${scoring.score}/100 (Tier ${scoring.tier})`);
    return lines.join('\n');
  }
}

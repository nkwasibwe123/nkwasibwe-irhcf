"use strict";

const CREATOR_PLATFORMS = Object.freeze(["youtube"]);
const REVENUE_SPLIT = Object.freeze({ developerPercent: 90, userPercent: 10 });

const PIPELINE = Object.freeze([
  { id: "market_research", agent: "Research Agent", output: "Demand evidence, audience questions, competitor gap analysis, source links" },
  { id: "venture_strategy", agent: "Strategy Agent", output: "Channel positioning, audience, language, differentiation, sustainable publishing plan" },
  { id: "fact_and_rights_review", agent: "Research & Rights Agents", output: "Fact checks, source notes, licenses, originality and disclosure review" },
  { id: "script", agent: "Script Agent", output: "Original script, hook, narrative, citations and call to action" },
  { id: "audio_visual", agent: "Media Production Agents", output: "Narration, visuals, music with rights, captions, edit and thumbnail" },
  { id: "quality_gate", agent: "Quality Agent", output: "Audio/video checks, factual checks, accessibility, policy and duplication checks" },
  { id: "creator_approval", agent: "Hand of God", output: "User review and explicit publishing approval" },
  { id: "publish", agent: "Publishing Agent", output: "OAuth-authorized upload, selected privacy status, metadata and verified video ID" },
  { id: "growth_analysis", agent: "Growth Agent", output: "Views, watch time, retention, subscriber changes and next experiments" },
  { id: "revenue_reconciliation", agent: "Finance Agent", output: "Settled revenue evidence, costs, deductions, split calculation and audit record" }
]);

function clean(value, max = 500) {
  return String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);
}

function buildCreatorVenturePlan({
  userId,
  platform = "youtube",
  ventureName,
  niche,
  audience,
  language = "English",
  region = "Global",
  channelIntent = "new_channel",
  publishingCadence = "1 quality video per week"
} = {}) {
  const normalizedPlatform = clean(platform, 30).toLowerCase();
  if (!CREATOR_PLATFORMS.includes(normalizedPlatform)) {
    throw new Error("This creator venture platform is not enabled yet.");
  }
  const name = clean(ventureName, 160);
  const topic = clean(niche, 500);
  const targetAudience = clean(audience, 500);
  if (!name || !topic || !targetAudience || !userId) {
    throw new Error("User, venture name, niche and target audience are required.");
  }
  if (!["new_channel", "existing_channel"].includes(channelIntent)) {
    throw new Error("Channel intent must be new_channel or existing_channel.");
  }

  return {
    userId,
    platform: normalizedPlatform,
    ventureName: name,
    niche: topic,
    audience: targetAudience,
    language: clean(language, 80) || "English",
    region: clean(region, 80) || "Global",
    channelIntent,
    publishingCadence: clean(publishingCadence, 160) || "1 quality video per week",
    status: channelIntent === "new_channel" ? "awaiting_user_channel_setup" : "awaiting_oauth_connection",
    pipeline: PIPELINE.map((stage, index) => ({
      ...stage,
      order: index + 1,
      status: "blocked"
    })),
    policies: {
      originalContentRequired: true,
      verifyFactsAndSources: true,
      verifyRightsAndLicenses: true,
      noMassProducedRepetitiveSpam: true,
      explicitApprovalBeforeFirstPublicUpload: true,
      oauthUserConsentRequired: true,
      neverStoreGooglePassword: true,
      noGuaranteedRevenue: true,
      onlySettledRevenueCanBeDistributed: true
    },
    revenueSplit: { ...REVENUE_SPLIT },
    createdAt: new Date().toISOString()
  };
}

function calculateRevenueSplit({
  grossMinor,
  refundsMinor = 0,
  platformFeesMinor = 0,
  productionCostsMinor = 0,
  taxesMinor = 0,
  currency,
  settlement
} = {}) {
  const amounts = { grossMinor, refundsMinor, platformFeesMinor, productionCostsMinor, taxesMinor };
  for (const [key, value] of Object.entries(amounts)) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(key + " must be a non-negative integer in the currency's minor unit.");
    }
  }
  if (!currency || !/^[A-Z]{3}$/.test(String(currency))) {
    throw new Error("A valid three-letter currency code is required.");
  }
  if (refundsMinor + platformFeesMinor + productionCostsMinor + taxesMinor > grossMinor) {
    throw new Error("Deductions cannot exceed gross revenue.");
  }
  if (
    !settlement ||
    settlement.status !== "settled" ||
    typeof settlement.provider !== "string" ||
    !settlement.provider.trim() ||
    typeof settlement.providerReference !== "string" ||
    !settlement.providerReference.trim() ||
    !settlement.verifiedAt ||
    Number.isNaN(Date.parse(settlement.verifiedAt))
  ) {
    throw new Error("A provider settlement record with a reference and verification timestamp is required.");
  }
  const deductionsMinor = refundsMinor + platformFeesMinor + productionCostsMinor + taxesMinor;
  const distributableMinor = grossMinor - deductionsMinor;
  const distributableBig = BigInt(distributableMinor);
  const developerShareMinor = Number((distributableBig * 90n + 50n) / 100n);
  const userShareMinor = distributableMinor - developerShareMinor;
  return {
    currency,
    grossMinor,
    deductions: { refundsMinor, platformFeesMinor, productionCostsMinor, taxesMinor, totalMinor: deductionsMinor },
    distributableMinor,
    split: { developerPercent: 90, developerShareMinor, userPercent: 10, userShareMinor },
    settlement: {
      status: "settled",
      provider: settlement.provider.trim().slice(0, 80),
      providerReference: settlement.providerReference.trim().slice(0, 200),
      verifiedAt: new Date(settlement.verifiedAt).toISOString()
    },
    payoutReady: false,
    payoutPolicy: "This is an auditable calculation only. Payout requires separate authorization, verified destinations, provider confirmation, and applicable legal/tax review."
  };
}

function canPublish({
  oauthAuthorized = false,
  rightsReviewPassed = false,
  qualityReviewPassed = false,
  userApproved = false,
  privacyStatus
} = {}) {
  const blockers = [];
  if (!oauthAuthorized) blockers.push("youtube_oauth_not_authorized");
  if (!rightsReviewPassed) blockers.push("rights_review_incomplete");
  if (!qualityReviewPassed) blockers.push("quality_review_incomplete");
  if (!userApproved) blockers.push("explicit_user_approval_required");
  if (!["private", "unlisted", "public"].includes(privacyStatus)) blockers.push("privacy_status_not_selected");
  return { allowed: blockers.length === 0, blockers };
}

module.exports = {
  CREATOR_PLATFORMS,
  REVENUE_SPLIT,
  PIPELINE,
  buildCreatorVenturePlan,
  calculateRevenueSplit,
  canPublish
};

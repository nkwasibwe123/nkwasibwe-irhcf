"use strict";

const PRODUCT_FAMILIES = Object.freeze([
  "ai_assistant", "software_development", "research_knowledge", "design_image",
  "video", "audio_music_voice", "browser_download", "social_messaging",
  "productivity_office", "automation_agents", "cloud_developer", "commerce_payments",
  "learning_career", "security_identity", "data_analytics", "accessibility_localization"
]);

const clean = (value, max = 500) => String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);
const slug = (value) => clean(value, 120).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

function normalizeEvidenceSource(source = {}) {
  const url = clean(source.url, 2000);
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error("Evidence source must have a valid URL."); }
  if (parsed.protocol !== "https:") throw new Error("Evidence source URL must use HTTPS.");
  return {
    url: parsed.toString(),
    sourceType: ["official_docs", "official_product", "official_api", "official_security", "official_pricing", "public_repository", "independent_review", "community_feedback"].includes(source.sourceType) ? source.sourceType : "independent_review",
    title: clean(source.title || parsed.hostname, 240),
    checkedAt: source.checkedAt ? new Date(source.checkedAt).toISOString() : null,
    notes: clean(source.notes, 1000),
    confidence: Math.max(0, Math.min(1, Number(source.confidence ?? 0.5)))
  };
}

function normalizeSoftwareProduct(input = {}) {
  const name = clean(input.name, 160);
  const family = slug(input.family);
  const officialUrl = clean(input.officialUrl, 2000);
  if (!name) throw new Error("Software product name is required.");
  if (!PRODUCT_FAMILIES.includes(family)) throw new Error("Unsupported software product family.");
  let parsed;
  try { parsed = new URL(officialUrl); } catch { throw new Error("Official product URL must be valid."); }
  if (parsed.protocol !== "https:") throw new Error("Official product URL must use HTTPS.");
  const capabilities = [...new Set((Array.isArray(input.capabilities) ? input.capabilities : []).map(slug).filter(Boolean))];
  if (!capabilities.length) throw new Error("At least one capability must be recorded.");
  return {
    key: slug(input.key || name),
    name, publisher: clean(input.publisher, 160), family, officialUrl: parsed.toString(),
    platforms: [...new Set((Array.isArray(input.platforms) ? input.platforms : []).map(v => clean(v, 50)).filter(Boolean))],
    pricingModel: clean(input.pricingModel || "unknown", 80),
    regionNotes: clean(input.regionNotes, 1000),
    apiAvailability: ["official_api", "limited_api", "no_public_api", "unknown"].includes(input.apiAvailability) ? input.apiAvailability : "unknown",
    capabilities,
    limitations: (Array.isArray(input.limitations) ? input.limitations : []).map(v => clean(v, 500)).filter(Boolean).slice(0, 30),
    sources: (Array.isArray(input.sources) ? input.sources : []).map(normalizeEvidenceSource),
    lastCheckedAt: input.lastCheckedAt ? new Date(input.lastCheckedAt).toISOString() : null,
    status: "DISCOVERED"
  };
}

function validateComparisonSet(products, { minimum = 5, family, capability } = {}) {
  const entries = Array.isArray(products) ? products.map(normalizeSoftwareProduct) : [];
  const unique = new Map(entries.map(product => [product.key, product]));
  const items = [...unique.values()];
  const issues = [];
  if (items.length < minimum) issues.push("INSUFFICIENT_DISTINCT_PRODUCTS");
  if (family && items.some(product => product.family !== slug(family))) issues.push("MIXED_PRODUCT_FAMILIES");
  if (capability && items.filter(product => product.capabilities.includes(slug(capability))).length < minimum) {
    issues.push("NOT_ALL_PRODUCTS_SUPPORT_TARGET_CAPABILITY");
  }
  const sourceCount = items.filter(product => product.sources.some(source => source.sourceType.startsWith("official_") || source.sourceType === "public_repository")).length;
  if (sourceCount < Math.min(minimum, items.length)) issues.push("INSUFFICIENT_PRIMARY_EVIDENCE");
  return {
    valid: issues.length === 0,
    issues,
    distinctProductCount: items.length,
    productsWithPrimaryEvidence: sourceCount,
    products: items
  };
}

module.exports = { PRODUCT_FAMILIES, slug, normalizeEvidenceSource, normalizeSoftwareProduct, validateComparisonSet };

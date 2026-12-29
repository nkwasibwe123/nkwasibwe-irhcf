"use strict";

function getResendSender(env = process.env) {
  return String(env.RESEND_FROM_EMAIL || env.AUTH_EMAIL_FROM || "").trim();
}

function getSenderDomain(value) {
  const sender = String(value || "").trim();
  if (!sender || /[\r\n]/.test(sender)) return "";
  const bracketed = sender.match(/<([^<>]+)>/);
  const address = bracketed ? bracketed[1].trim() : sender;
  const match = address.match(/^[^@\s<>]+@([a-z0-9.-]+)$/i);
  if (!match) return "";
  const domain = match[1].toLowerCase();
  if (domain.length > 253 || domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return "";
  return domain;
}

function isVerifiedResendSender(env = process.env) {
  if (String(env.RESEND_SENDER_DOMAIN_VERIFIED || "").toLowerCase() !== "true") return false;
  const domain = getSenderDomain(getResendSender(env));
  return Boolean(domain) && domain !== "resend.dev" && !domain.endsWith(".resend.dev");
}

module.exports = { getResendSender, getSenderDomain, isVerifiedResendSender };

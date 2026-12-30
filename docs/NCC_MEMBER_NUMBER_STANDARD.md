# NCC Member Number Rules

## Visual identity
The approved NCC card artwork is the visual source of truth. Do not redesign, rearrange, recolor, or remove its elements. Preserve the navy/royal-blue face, gold accents, chip, contactless mark, NCC / Nkwasibwe Communication Card title, Nkwasibwe IRHCF logo, number position, cardholder name, validity field, FREE CARD mark, service tagline, and partner-mark area. Partner logos must only be shown when the relevant brand-use and commercial agreements are approved.

## Ten-digit Rwanda member number
- Exactly 10 numeric digits.
- First three digits: Rwanda country calling code, `250`.
- Remaining seven digits: generated using a cryptographically secure random generator.
- Enforce a database UNIQUE constraint and retry on collision.
- Never derive the identifier from sex, date/year of birth, name, phone number, national ID, or other personal attributes.
- The number is a public-facing NCC membership identifier, not a phone number, bank account, payment-card PAN, or proof of payment capability.
- Display with spacing for readability, e.g. `250 4827 193`; spaces are visual only and are not part of the identifier.
- The example is illustrative and must never be issued as a real member number.

## Privacy and cardholder data
Store profile attributes separately under the authenticated user account and expose only the minimum fields required for the card display. Do not print sex, birth year, date of birth, national ID, PIN, CVV, or authentication secrets on the card. The cardholder name and expiry/validity are presentation fields, not encoded into the number.

## Honest capability labels
A free NCC membership card is not a payment card. Payment-card numbers and credentials must be provisioned by a licensed card issuer. MTN, Airtel, Visa, and Mastercard marks must not imply a live integration or authorization until contracts and approvals are in place.
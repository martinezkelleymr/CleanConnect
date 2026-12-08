---
name: bilingual-content
description: "Write CleanConnect's English and Spanish UI copy, notifications and help content in plain language, and manage string catalogs. Use for any user-facing text."
---

# Bilingual content (EN/ES)

- Every string goes in `src/i18n/en.json` and `src/i18n/es.json` with the same keys (`booking.confirm.title`). No hard-coded UI text.
- Plain language, about grade 8. Use second person ("you" / "usted" for customers; "tú" is acceptable in pro-facing copy if the product strategist approves; be consistent).
- Spanish runs ~20–30% longer. Design for it, and test layouts in ES.
- Money: US format `$1,234.56` in both languages (US market; don't use `1.234,56`). Dates: `Tue, Jan 6 · 10:00 AM` / `mar., 6 ene. · 10:00 a. m.` via `Intl.DateTimeFormat`.
- Tone: warm, direct and trustworthy. Avoid jargon ("turnover" for hosts is fine; explain it for homeowners).
- Get a review by a native Spanish speaker before release. Plan Portuguese and Haitian Creole later (keep keys language-neutral).
- Notifications: say who, what and when, plus one action ("Maria is on her way · Arrives 10:20").

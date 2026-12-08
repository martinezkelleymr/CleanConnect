---
name: definition-of-done
description: "The CleanConnect Definition of Done and review checklist every agent applies before handing work back to the orchestrator or proposing it for approval."
---

# Definition of Done

Before you report work as done, check every item. Report each unmet item as a gap; don't hide it.

1. **Fits the decisions** in `docs/decisions.md` (PWA on Netlify, no other servers; Approve → main; Netlify Free; fine-grained PAT) and the architecture in `docs/03-architecture.md`.
2. **Tests:** unit / RLS / function / E2E tests added or updated for the change, and passing locally. Say which ones you ran.
3. **Security:** no secrets in client code or logs; RLS covers new tables; inputs validated in functions; the path allow-list is respected.
4. **Accessibility:** semantic markup, labels, contrast, focus, target size; axe clean.
5. **Bilingual:** EN and ES strings for every user-facing text.
6. **Performance:** no new render-blocking assets; images optimized; mobile budgets kept.
7. **Docs:** the docs or ADRs affected are updated in the same change.
8. **Small and reversible:** one feature per proposal (it saves Netlify deploy credits); migrations are additive.
9. **Hand-off:** finish with a short report: what changed (files), how it was verified, open risks, and **what you need from which other expert**. The orchestrator routes that; do not contact other agents yourself.

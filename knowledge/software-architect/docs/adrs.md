# Architecture Decision Records (ADRs)

Sources:
- https://adr.github.io/
- https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions (Michael Nygard's original format)
- https://github.com/joelparkerhenderson/architecture-decision-record
- Internal: docs/decisions.md (D1–D5)

- An ADR records **one** significant decision: its **context** (forces, constraints), the **decision** (in active voice: "We will…"), its **status** (proposed, accepted, superseded by…), and its **consequences** (good and bad).
- Keep them short, numbered, immutable once accepted; change direction with a new ADR that supersedes the old one.
- "Significant" = affects structure, non-functional qualities, dependencies, interfaces or construction techniques (e.g. charge type for payments, where agent jobs run).
- In CleanConnect: fixed decisions live in `docs/decisions.md`; changing one needs the project lead's approval and a new entry. Include options considered and the Free-plan cost impact.

# Coding standards

Judgement calls a reviewer checks in every diff. Lint, typecheck and Prettier enforce the mechanical rules.

## Names

Spell names out in full words: `remainingCount`, `remainingTime`, `runningChildren`, never `nRemaining`, `tRemaining` or `n`. A name says what the value holds in the domain's terms (see `GLOSSARY.md`). When no honest name fits, the design is unclear.

## Comments

Comments are rare and short. Write one only for what the name and types cannot say, such as an interface contract or a non-obvious constraint. Rationale, design and decisions go in `docs/architecture/` or an ADR, linked from the comment if needed.

## Reuse

Before adding logic, look for code that already does it, and call that. When two callers need the same logic, extract one shared helper for both rather than a second copy.

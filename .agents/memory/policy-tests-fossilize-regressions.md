---
name: Policy tests can fossilize regressions
description: A test that asserts code shape (exact call-site counts, "only one place does X") can make a bug look like deliberate, protected design across many later sessions.
---

A characterization-style test asserted "TOTP submission must happen from exactly one call site" as if it were an intentional invariant. In reality an earlier session's fix (for a second/repeated challenge) had been dropped by a later rewrite, and this test then locked the regression in place — every subsequent session saw a passing test suite and a confident-sounding design comment ("this function never resumes authentication") and had no reason to suspect a bug.

**Why:** Tests that assert *shape* (call counts, "only once", string presence/absence) rather than *behavior* look authoritative but can just as easily encode a mistake as a correct design. Long session histories (dozens of sessions touching one file) make this more likely, not less — each rewrite trusts the last session's tests.

**How to apply:** When a bug report matches a symptom that a much older session log claims was already fixed, check whether a later rewrite removed the mechanism — don't assume current code (or its passing tests) reflects the right design just because it's consistent with itself. Verify against real logs/evidence, then update both the code and the test that encoded the stale policy.

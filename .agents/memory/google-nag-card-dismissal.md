---
name: Google nag-card dismissal (Selenium)
description: How to reliably auto-dismiss Google's post-login "complete your profile" nag cards (recovery phone/email, home address, etc.) in Selenium automation.
---

Detect and dismiss **any** `gds.google.com/web/*` page (except `/landing`, a pure redirect hub) as a skippable nag card, rather than enumerating an allowlist of known card names (e.g. just `recoveryoptions` and `homeaddress`). Track "already attempted" by the **full URL**, not by a card-type label — Google can paginate several cards of the same family (`cardIndex=0` → `1` → `2`), and marking the type as done after one click silently strands the account on the next card in that sequence.

When searching for the Skip/Cancel/Not-now button, recursively pierce every element's `shadowRoot` (Google's account UI wraps many buttons in Web Components, invisible to a top-level `document.querySelectorAll`) and match button text by substring/contains rather than strict equality — real wording varies ("Skip" vs "Skip for now" vs "Not now"). Guard against false positives by rejecting candidate text longer than ~40 chars (so a paragraph that merely mentions "skip" isn't clicked).

**Why:** A hardcoded two-name allowlist with exact-text matching and "mark type as seen after one click" left real accounts stuck in an `unknown` result — the click silently found nothing (button was inside a shadow root) or had no effect, and the once-per-type guard then blocked any retry even on the very next settle pass.

**How to apply:** Anytime a checker/automation flow needs to dismiss an optional Google interstitial after login (2FA, TOTP, recovery prompts, profile-completion nags), generalize the URL match instead of enumerating exact known card names, track dismissal by exact URL (bounded by an overall time deadline as the real infinite-loop guard), and always pierce shadow DOM when hunting for the dismiss control.

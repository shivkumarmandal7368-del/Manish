---
name: Google device prompt priority
description: Rules for distinguishing Google device approval from TOTP method selection and reporting successful mailbox access.
---

Google Prompt/device-approval content (for example, "Check your phone" or "Tap Yes") must be detected from rendered page text before classifying generic Google challenge or sign-in URL patterns. A device prompt is not a TOTP method-selection page.

**Why:** Google can use overlapping URL shapes for device approval, challenge selection, and TOTP. Treating URL shape as authoritative led to clicking the Authenticator method while Google was still asking for device approval.

**How to apply:** On a device prompt, use "Try another way" once and wait for an actual method-selection page before selecting Google Authenticator. Do not re-enter generic challenge handling or repeatedly select Authenticator. Return Open only after visible Gmail inbox or Compose evidence verifies the mailbox loaded; an accounts.google.com page is unresolved, not Open.
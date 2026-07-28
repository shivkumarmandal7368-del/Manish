---
name: Google device prompt priority
description: Rules for distinguishing Google device approval from TOTP method selection and reporting successful mailbox access.
---

Google Prompt/device-approval content (for example, "Check your phone" or "Tap Yes") must normally be detected from rendered page text before classifying generic Google challenge or sign-in URL patterns. An unavailable device method is an exception: inspect every rendered method first, and prefer a selectable Google Authenticator option.

**Why:** Google can use overlapping URL shapes for device approval, challenge selection, and TOTP. Treating URL shape as authoritative led to clicking the Authenticator method while Google was still asking for device approval; treating an unavailable device method as a page-wide hard block can hide a usable Authenticator choice.

**How to apply:** A visible TOTP code field outranks all device-prompt and method-selection rules; submit a fresh code before inspecting any final result. On an active device prompt, use "Try another way" once and wait for an actual method-selection page before selecting Google Authenticator. If the prompt is marked unavailable, do not let it override a selectable Authenticator option. Do not re-enter generic challenge handling or repeatedly select Authenticator. Return Open only after visible Gmail inbox or Compose evidence verifies the mailbox loaded; an accounts.google.com page is unresolved, not Open.
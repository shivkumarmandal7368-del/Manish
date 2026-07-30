"""Deterministic policy checks for Google post-password challenge handling."""
import importlib.util
from pathlib import Path
import re
import unittest


MODULE_PATH = Path(__file__).resolve().parents[1] / "gmail_uc_checker.py"
SPEC = importlib.util.spec_from_file_location("gmail_uc_checker", MODULE_PATH)
assert SPEC and SPEC.loader
CHECKER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECKER)


def methods(**overrides):
    baseline = {
        "authenticatorPresent": False,
        "authenticatorSelectable": False,
        "anySelectableMethod": False,
        "devicePresent": False,
        "selectableDeviceMethod": False,
        "selectableNonDeviceMethod": False,
        "explicitBlock": False,
    }
    baseline.update(overrides)
    return baseline


class ChallengeSurfaceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = MODULE_PATH.read_text()
        start = cls.source.index("    # ── Step 4: the only post-password login flow")
        end = cls.source.index('\n\nif __name__ == "__main__":', start)
        cls.post_password_flow = cls.source[start:end]

    def test_visible_totp_input_always_wins_over_authenticator_selection_copy(self):
        page = (
            "Get a verification code from the Google Authenticator app. "
            "Enter the verification code, then select Next."
        )
        self.assertEqual(
            CHECKER.classify_challenge_surface(
                page,
                methods(
                    authenticatorPresent=True,
                    authenticatorSelectable=True,
                    anySelectableMethod=True,
                    selectableNonDeviceMethod=True,
                ),
                has_visible_totp_input=True,
            ),
            "totp_input",
        )

    def test_active_device_prompt_uses_try_another_way_flow(self):
        page = "Check your phone and tap Yes on the Google prompt."
        self.assertEqual(
            CHECKER.classify_challenge_surface(
                page,
                methods(
                    anySelectableMethod=True,
                    devicePresent=True,
                    selectableDeviceMethod=True,
                ),
            ),
            "device_prompt",
        )

    def test_unavailable_device_does_not_hide_selectable_authenticator(self):
        page = (
            "Tap Yes on your phone or tablet. Unavailable because of too many attempts. "
            "Get a verification code from the Google Authenticator app."
        )
        self.assertEqual(
            CHECKER.classify_challenge_surface(
                page,
                methods(
                    authenticatorPresent=True,
                    authenticatorSelectable=True,
                    anySelectableMethod=True,
                    devicePresent=True,
                    selectableNonDeviceMethod=True,
                ),
            ),
            "challenge_selection",
        )

    def test_no_selectable_methods_stays_in_selection_for_final_unavailable_result(self):
        page = "Tap Yes on your phone or tablet. Try again later."
        self.assertEqual(
            CHECKER.classify_challenge_surface(
                page,
                methods(devicePresent=True, explicitBlock=True),
            ),
            "challenge_selection",
        )

    def test_post_password_flow_only_uses_the_three_supported_challenge_urls(self):
        self.assertIn('"/challenge/dp"', self.post_password_flow)
        self.assertIn('"/challenge/selection"', self.post_password_flow)
        self.assertIn('"/challenge/totp"', self.post_password_flow)
        self.assertNotIn("challenge/ipp", self.post_password_flow)
        self.assertNotIn("challenge/sk", self.post_password_flow)

    def test_try_another_way_and_authenticator_are_each_single_click_actions(self):
        self.assertEqual(
            self.post_password_flow.count("_click_try_another_way()"),
            1,
        )
        self.assertEqual(
            self.post_password_flow.count("_click_authenticator_option()"),
            1,
        )
        self.assertIn("if _tried_another_way:", self.post_password_flow)
        self.assertIn("if _clicked_authenticator:", self.post_password_flow)

    def test_selection_waits_for_the_authenticator_card_before_its_one_click(self):
        wait_call = self.post_password_flow.index("_wait_for_authenticator_option()")
        click_call = self.post_password_flow.index("_click_authenticator_option()")
        self.assertLess(wait_call, click_call)
        self.assertIn("data-challengetype", self.source)
        self.assertIn("Google updates the URL before asynchronously mounting its", self.source)

    def test_totp_can_repeat_while_on_challenge_or_after_a_step_up_bounce_back(self):
        self.assertIn("if _is_totp_challenge_url(url):", self.post_password_flow)
        # Two call sites: the original in-loop retry (while still on the
        # challenge) and the post-settle recovery path below, which fires
        # only if Google bounces back to a brand new TOTP challenge (a
        # step-up re-verification, e.g. a spreauth continue URL) after
        # briefly showing the mailbox.
        self.assertEqual(
            self.post_password_flow.count("_enter_fresh_totp("),
            2,
        )
        self.assertIn("if not _is_totp_challenge_url(url):", self.post_password_flow)
        self.assertIn('return _complete_post_password_flow("left TOTP challenge")', self.post_password_flow)

    def test_step_up_totp_bounce_back_reuses_the_shared_attempt_budget(self):
        # The recovery path must gate on the SAME _totp_attempt /
        # _max_totp_attempts counters as the in-loop retry, so a genuinely
        # stuck account (wrong secret, permanent block) still terminates
        # instead of looping forever.
        self.assertIn("nonlocal _totp_attempt", self.post_password_flow)
        self.assertIn("_is_totp_challenge_url(_final_url)", self.post_password_flow)
        self.assertIn("_totp_attempt < _max_totp_attempts", self.post_password_flow)
        bounce_check = self.post_password_flow.index("_is_totp_challenge_url(_final_url)")
        second_totp_call = self.post_password_flow.index("_enter_fresh_totp(", bounce_check)
        self.assertGreater(second_totp_call, bounce_check)

    def test_totp_retries_no_more_than_three_times_before_unknown(self):
        self.assertIn("_max_totp_attempts = 3", self.post_password_flow)
        self.assertIn("if _totp_attempt >= _max_totp_attempts:", self.post_password_flow)
        self.assertIn(
            '"reason": "Google kept the TOTP challenge after 3 submitted codes"',
            self.post_password_flow,
        )
        self.assertIn("_has_totp_rejection_message(text)", self.post_password_flow)

    def test_signin_continue_is_waited_not_classified_as_final_result(self):
        self.assertIn("def _wait_for_signin_continue_redirect(", self.post_password_flow)
        self.assertIn("accounts.google.com/signin/continue", self.post_password_flow)
        self.assertIn(
            "_final_url, _final_text = _wait_for_signin_continue_redirect(",
            self.post_password_flow,
        )

    def test_totp_uplevel_selection_is_sent_to_delete_category(self):
        self.assertEqual(
            CHECKER.browser_result_category({
                "status": "verification_required",
                "reason": "Google redirected to uplevelingstep/selection after TOTP",
            }),
            "delete",
        )
        self.assertIn(
            'if "uplevelingstep/selection" in url.lower():',
            self.source,
        )
        self.assertNotIn(
            'if "uplevelingstep/selection" in _final_url.lower():',
            self.post_password_flow,
        )

    def test_optional_google_nag_cards_are_dismissed_generically_and_fast(self):
        # Regression: hardcoding "recoveryoptions" and "homeaddress" as the
        # only two skippable cards left real accounts stuck (reported as
        # unknown) whenever the exact click target wasn't found on that one
        # card — e.g. a Skip button rendered inside a shadow root, or worded
        # "Skip for now" instead of "Skip". Any gds.google.com/web/* nag
        # (other than the /landing redirect hub) must be treated as
        # skippable, tracked by exact URL so a multi-step sequence of cards
        # each still gets a fresh click instead of being ignored after the
        # first card of that type was seen.
        self.assertIn('"gds.google.com/web/" in _opt_low', self.post_password_flow)
        self.assertNotIn("gds.google.com/web/recoveryoptions", self.post_password_flow)
        self.assertNotIn("gds.google.com/web/homeaddress", self.post_password_flow)
        # landing page still treated as an intermediate redirect, not a card
        self.assertIn("gds.google.com/web/landing", self.post_password_flow)
        # tracked by exact URL (supports multi-card sequences), not card type
        self.assertIn("seen.add(_opt_url)", self.post_password_flow)
        self.assertIn("_opt_url not in seen", self.post_password_flow)
        # click search pierces shadow DOM (Google's Material Web Components
        # wrap many buttons in a shadow root that querySelectorAll can't see)
        self.assertIn("shadowRoot", self.post_password_flow)
        # label matching is substring-based, not exact-only, so wording
        # variants ("Skip for now") still match a shorter candidate ("skip")
        self.assertIn("text.indexOf(label)", self.post_password_flow)
        # helper called twice (before settle + after settle); definition in source
        self.assertGreaterEqual(self.source.count("_skip_optional_google_cards("), 3)
        # inside _complete_post_password_flow specifically: called twice
        self.assertEqual(self.post_password_flow.count("_skip_optional_google_cards(_optional_pages_seen)"), 2)
        # Continue redirects are bounded and the visible-action fallback keeps
        # its own quick URL-change wait.
        self.assertIn("_wait_for_url_change(previous_url, timeout=9)", self.post_password_flow)
        self.assertIn("_wait_for_url_change(_opt_url, timeout=8)", self.post_password_flow)
        self.assertNotRegex(
            self.post_password_flow,
            re.compile(r"driver\.get\([^)]*mail\.google\.com"),
        )
        self.assertNotIn("time.sleep(2)", self.post_password_flow)
        self.assertIn("final_only=True", self.post_password_flow)

    def test_optional_google_nag_cards_prefer_the_continue_url_over_clicking(self):
        # Regression: even with generic URL matching + a shadow-DOM-aware
        # click search, a real recoveryoptions card still had no clickable
        # match — Google's actual button markup on that card wasn't covered
        # by any label/DOM guess. Every gds.google.com/web/* card carries
        # its own `continue` query param (the URL Google uses to resume
        # sign-in regardless of how the card is dismissed), so jump straight
        # there first and only fall back to clicking if that's unavailable
        # or had no effect.
        self.assertIn("def _extract_gds_continue_url(", self.post_password_flow)
        self.assertIn("_continue_url = _extract_gds_continue_url(_opt_url)", self.post_password_flow)
        # Scheduling location.replace avoids ChromeDriver turning a successful
        # asynchronous redirect into a renderer-timeout exception.
        self.assertIn("window.location.replace(target)", self.post_password_flow)
        self.assertNotIn("driver.get(_continue_url)", self.post_password_flow)
        continue_nav = self.post_password_flow.index(
            "_continue_url = _extract_gds_continue_url(_opt_url)"
        )
        click_fallback = self.post_password_flow.index(
            "if _click_optional_page_action(_OPTIONAL_CARD_SKIP_LABELS):", continue_nav
        )
        self.assertLess(continue_nav, click_fallback)
        # Unmatched cards now log the actual visible controls instead of
        # failing silently, so a future stuck account can be diagnosed
        # directly from logs instead of guessing at labels again.
        self.assertIn("_dump_clickable_labels()", self.post_password_flow)

    def test_optional_google_nag_card_redirect_does_not_add_full_settle_wait(self):
        # A successful recovery/home-address bypass already waits explicitly
        # for /signin/continue to resolve. It should get a short visual settle
        # instead of the normal extra 3–4s post-TOTP sleep.
        self.assertIn(
            "def _navigate_optional_gds_continue_url(",
            self.post_password_flow,
        )
        self.assertIn("window.setTimeout(function()", self.post_password_flow)
        self.assertIn("window.location.replace(target)", self.post_password_flow)
        self.assertIn("if _handled_optional_card:", self.post_password_flow)
        self.assertIn("rand_sleep(450, 750)", self.post_password_flow)
        self.assertIn("else:\n                rand_sleep(3000, 4000)", self.post_password_flow)

    def test_google_signin_navigation_is_eager_and_bounded(self):
        self.assertIn('options.page_load_strategy = "eager"', self.source)
        self.assertIn("driver.set_page_load_timeout(30)", self.source)
        self.assertIn(
            "Sign-in navigation reached 30s load limit; checking rendered form",
            self.source,
        )

    def test_mobile_gmail_url_is_opened_after_final_page_settles(self):
        self.assertIn("def is_mobile_gmail_url(url: str) -> bool:", self.source)
        self.assertIn('parsed.path.lower().startswith("/mail/mu")', self.source)
        self.assertIn(
            "if at_mailbox and (is_mobile_mailbox or has_compose or has_inbox_text):",
            self.source,
        )

    def test_recaptcha_url_is_unknown_after_the_common_final_settle(self):
        self.assertIn('if "challenge/recaptcha" in url.lower():', self.source)
        self.assertIn('"reason": "Google presented a reCAPTCHA challenge"', self.source)
        self.assertIn(
            "return _complete_post_password_flow(\"left TOTP challenge\")",
            self.post_password_flow,
        )
        settle_wait = self.post_password_flow.index("rand_sleep(3000, 4000)")
        final_state_refresh = self.post_password_flow.index(
            "_final_url, _final_text = page_state()", settle_wait
        )
        screenshot = self.post_password_flow.index(
            "_final_screenshot = screenshot_b64()", final_state_refresh
        )
        classifier = self.post_password_flow.index(
            "_final_result = classify(", screenshot
        )
        self.assertLess(settle_wait, final_state_refresh)
        self.assertLess(final_state_refresh, screenshot)
        self.assertLess(screenshot, classifier)

    def test_every_post_totp_final_screenshot_waits_for_url_to_settle(self):
        self.assertIn("rand_sleep(3000, 4000)", self.post_password_flow)
        settle_wait = self.post_password_flow.index("rand_sleep(3000, 4000)")
        final_state_refresh = self.post_password_flow.index(
            "_final_url, _final_text = page_state()", settle_wait
        )
        screenshot = self.post_password_flow.index(
            "_final_screenshot = screenshot_b64()", final_state_refresh
        )
        self.assertLess(settle_wait, final_state_refresh)
        self.assertLess(final_state_refresh, screenshot)


if __name__ == "__main__":
    unittest.main()
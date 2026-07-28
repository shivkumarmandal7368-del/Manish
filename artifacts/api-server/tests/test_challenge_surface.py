"""Deterministic policy checks for Google post-password challenge handling."""
import importlib.util
from pathlib import Path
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


if __name__ == "__main__":
    unittest.main()
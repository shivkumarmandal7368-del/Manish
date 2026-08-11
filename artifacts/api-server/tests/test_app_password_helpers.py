"""Deterministic checks for App Password parsing helpers."""
import importlib.util
from pathlib import Path
import unittest


MODULE_PATH = Path(__file__).resolve().parents[1] / "gmail_uc_checker.py"
SPEC = importlib.util.spec_from_file_location("gmail_uc_checker", MODULE_PATH)
assert SPEC and SPEC.loader
CHECKER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECKER)


class AppPasswordHelperTests(unittest.TestCase):
    def test_normalizes_google_grouped_app_password(self):
        self.assertEqual(
            CHECKER.normalize_app_password("abcd efgh ijkl mnop"),
            "abcdefghijklmnop",
        )

    def test_rejects_non_app_password_values(self):
        self.assertIsNone(CHECKER.normalize_app_password("not-a-password"))
        self.assertIsNone(CHECKER.normalize_app_password("abcd efgh ijkl"))
        self.assertIsNone(CHECKER.normalize_app_password("specificpassword"))

    def test_resolve_app_password_label_uses_random_indian_name_by_default(self):
        label = CHECKER.resolve_app_password_label("Vanguard MX")
        self.assertIn(label, CHECKER.INDIAN_APP_NAMES)

    def test_resolve_app_password_label_honors_custom_name(self):
        self.assertEqual(
            CHECKER.resolve_app_password_label("My Custom App"),
            "My Custom App",
        )

    def test_detects_app_passwords_page(self):
        self.assertTrue(
            CHECKER.is_app_passwords_page(
                "https://myaccount.google.com/apppasswords",
                "App passwords help you sign in",
            )
        )
        self.assertFalse(
            CHECKER.is_app_passwords_page(
                "https://mail.google.com/mail/u/0/#inbox",
                "inbox compose",
            )
        )

    def test_sign_in_redirect_is_not_app_passwords_page(self):
        sign_in_url = (
            "https://accounts.google.com/v3/signin/identifier"
            "?continue=https%3A%2F%2Fmyaccount.google.com%2Fapppasswords"
            "&flowName=GlifWebSignIn&flowEntry=ServiceLogin"
        )
        self.assertTrue(CHECKER.is_google_sign_in_page(sign_in_url, "Sign in\nEmail or phone"))
        self.assertFalse(
            CHECKER.is_app_passwords_page(sign_in_url, "Sign in\nEmail or phone")
        )
        self.assertTrue(
            CHECKER.should_force_credential_login(
                "app_password", sign_in_url, "Sign in\nEmail or phone",
            )
        )
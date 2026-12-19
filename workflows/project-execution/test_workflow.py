"""Dependency-light tests for the request contract and safety boundary."""
import unittest

from main import STAGES, validate_request


class ValidateRequestTests(unittest.TestCase):
    def test_accepts_valid_request_and_normalizes_text(self):
        result = validate_request({
            "requestId": "demo-1",
            "description": "  Build a demo  ",
            "requirements": [{"id": "R1", "text": "  Login works  "}],
        })
        self.assertEqual(result["description"], "Build a demo")
        self.assertEqual(result["requirements"][0]["text"], "Login works")

    def test_rejects_empty_requirements(self):
        with self.assertRaisesRegex(ValueError, "non-empty list"):
            validate_request({
                "requestId": "demo-1",
                "description": "Build a demo",
                "requirements": [],
            })

    def test_rejects_duplicate_requirement_ids(self):
        with self.assertRaisesRegex(ValueError, "duplicate"):
            validate_request({
                "requestId": "demo-1",
                "description": "Build a demo",
                "requirements": [
                    {"id": "R1", "text": "First"},
                    {"id": "R1", "text": "Second"},
                ],
            })

    def test_stage_contract_preserves_repair_and_verification(self):
        self.assertEqual(
            STAGES,
            ("understand", "plan", "execute", "test", "repair", "verify", "deliver"),
        )


if __name__ == "__main__":
    unittest.main()

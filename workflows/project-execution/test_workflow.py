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


class FlowOrchestrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_flow_submits_once_suspends_and_requires_verified_completion(self):
        from main import execute_project_with_irhcf

        calls = []
        statuses = [
            {
                "taskId": 81, "status": "RUNNING", "progress": 45,
                "progressMessage": "Testing", "verification": {"verified": False}
            },
            {
                "taskId": 81, "status": "COMPLETED", "progress": 100,
                "progressMessage": "Verified",
                "verification": {
                    "verified": True,
                    "reason": "All requirements passed.",
                    "requirementCoverage": {"verified": True, "total": 2, "implemented": 2}
                }
            }
        ]

        class FakeContext:
            async def step(self, name, fn, *args):
                calls.append((name, fn.__name__, args))
                if fn.__name__ == "submit_task_from_environment":
                    return {"taskId": 81, "created": True, "status": "PLANNED"}
                if fn.__name__ == "fetch_task_status_from_environment":
                    return statuses.pop(0)
                raise AssertionError("unexpected flow step: " + fn.__name__)

            async def sleep(self, duration):
                calls.append(("sleep", duration))

        result = await execute_project_with_irhcf.func(FakeContext(), {
            "requestId": "flow-test-81",
            "userId": "user-81",
            "description": "Create a site",
            "requirements": [
                {"id": "R1", "text": "Responsive layout"},
                {"id": "R2", "text": "Accessible navigation"}
            ]
        })

        self.assertTrue(result["success"])
        self.assertEqual(result["taskId"], 81)
        self.assertEqual(result["verification"]["requirementCoverage"]["verified"], True)
        self.assertEqual(sum(1 for item in calls if len(item) > 1 and item[1] == "submit_task_from_environment"), 1)
        self.assertIn(("sleep", "10s"), calls)

    async def test_flow_rejects_completed_task_without_persisted_verification(self):
        from main import execute_project_with_irhcf

        class FakeContext:
            async def step(self, name, fn, *args):
                if fn.__name__ == "submit_task_from_environment":
                    return {"taskId": 82}
                return {
                    "taskId": 82, "status": "COMPLETED", "progress": 100,
                    "verification": {
                        "verified": False,
                        "requirementCoverage": {"verified": False}
                    }
                }

            async def sleep(self, duration):
                raise AssertionError("completed task must not sleep")

        with self.assertRaisesRegex(RuntimeError, "without complete persisted verification"):
            await execute_project_with_irhcf.func(FakeContext(), {
                "requestId": "flow-test-82",
                "userId": "user-82",
                "description": "Create a site",
                "requirements": [{"id": "R1", "text": "Must pass"}]
            })

    async def test_flow_rejects_unknown_and_failed_states(self):
        from main import execute_project_with_irhcf

        class FakeContext:
            async def step(self, name, fn, *args):
                if fn.__name__ == "submit_task_from_environment":
                    return {"taskId": 83}
                return {"taskId": 83, "status": "FAILED", "verification": {}}

            async def sleep(self, duration):
                raise AssertionError("terminal task must not sleep")

        with self.assertRaisesRegex(RuntimeError, "terminal state FAILED"):
            await execute_project_with_irhcf.func(FakeContext(), {
                "requestId": "flow-test-83",
                "userId": "user-83",
                "description": "Create a site",
                "requirements": [{"id": "R1", "text": "Must pass"}]
            })


    async def test_flow_uses_bounded_exponential_polling_backoff(self):
        from main import execute_project_with_irhcf

        sleeps = []
        statuses = [
            {"taskId": 84, "status": "RUNNING", "verification": {}},
            {"taskId": 84, "status": "RUNNING", "verification": {}},
            {
                "taskId": 84, "status": "COMPLETED", "progress": 100,
                "verification": {
                    "verified": True,
                    "requirementCoverage": {"verified": True}
                }
            }
        ]

        class FakeContext:
            async def step(self, name, fn, *args):
                if fn.__name__ == "submit_task_from_environment":
                    return {"taskId": 84}
                return statuses.pop(0)

            async def sleep(self, duration):
                sleeps.append(duration)

        result = await execute_project_with_irhcf.func(FakeContext(), {
            "requestId": "flow-test-84",
            "userId": "user-84",
            "description": "Build a verified project",
            "requirements": [{"id": "R1", "text": "Must pass"}]
        })
        self.assertTrue(result["success"])
        self.assertEqual(sleeps, ["10s", "20s"])


if __name__ == "__main__":
    unittest.main()

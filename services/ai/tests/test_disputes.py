import os
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from payflow_ai.disputes import Selections, router


class DisputeAssistantRouteTest(unittest.TestCase):
    @patch("payflow_ai.disputes.select_case_review")
    def test_internal_auth_and_grounded_outputs(self, select):
        app = FastAPI()
        app.include_router(router)
        secret = "synthetic-dispute-assistant-transport-key"
        headers = {"Authorization": "Bearer " + secret}
        payload = {"category": "delivery", "status": "in_review", "evidence": [{"slot": 0, "kind": "invoice"}],
                   "missing": ["delivery"], "options": ["review_evidence"]}
        route = "/internal/disputes/assist"
        with patch.dict(os.environ, {"OVERVIEW_INSIGHTS_SECRET": secret}), TestClient(app) as client:
            self.assertEqual(client.post(route, json=payload).status_code, 401)
            self.assertEqual(client.post(route, headers={**headers, "Origin": "http://localhost"}, json=payload).status_code, 403)
            select.assert_not_awaited()
            select.return_value = Selections(evidence=[0], missing=["delivery"], checklist=["review_evidence"], strategy="request_evidence")
            self.assertEqual(client.post(route, headers=headers, json=payload).status_code, 200)
            select.return_value = Selections(evidence=[2], missing=[], checklist=["review_evidence"], strategy="request_evidence")
            self.assertEqual(client.post(route, headers=headers, json=payload).status_code, 502)

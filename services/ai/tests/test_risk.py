import os
from unittest import TestCase
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from payflow_ai.main import app
from payflow_ai.risk import RiskExplanation


class RiskExplanationTests(TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.url = "/internal/risk/explanation"
        self.secret = "synthetic-risk-service-shared-secret"
        self.authorization = {"Authorization": f"Bearer {self.secret}"}
        self.payload = {"signals": [{"factor": "late", "level": "unavailable", "actions": ["verify_history"]}]}

    def test_requires_internal_auth_and_accepts_only_grounded_selections(self):
        allowed = RiskExplanation(selections=[{"factor": "late", "action": "verify_history"}])
        with patch.dict(os.environ, {"RISK_INSIGHTS_SECRET": self.secret}), patch(
            "payflow_ai.risk.explain_risk", new=AsyncMock(return_value=allowed)
        ) as agent:
            self.assertEqual(self.client.post(self.url, json=self.payload).status_code, 401)
            browser = {**self.authorization, "Origin": "http://localhost:3000"}
            self.assertEqual(self.client.post(self.url, headers=browser, json=self.payload).status_code, 403)
            fabricated_score = {**self.payload, "score": 75}
            self.assertEqual(self.client.post(self.url, headers=self.authorization, json=fabricated_score).status_code, 422)
            self.assertEqual(self.client.post(self.url, headers=self.authorization, json=self.payload).json(), allowed.model_dump())
            agent.assert_awaited_once()

    def test_rejects_invented_or_duplicate_choices_from_agent(self):
        unsupported = RiskExplanation(selections=[{"factor": "late", "action": "route_dispute"}])
        repeated = RiskExplanation(selections=[{"factor": "late", "action": "verify_history"}] * 2)
        with patch.dict(os.environ, {"RISK_INSIGHTS_SECRET": self.secret}):
            for response in (unsupported, repeated):
                with patch("payflow_ai.risk.explain_risk", new=AsyncMock(return_value=response)):
                    self.assertEqual(self.client.post(self.url, headers=self.authorization, json=self.payload).status_code, 502)

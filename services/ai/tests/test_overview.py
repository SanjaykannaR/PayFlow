import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from payflow_ai.main import app
from payflow_ai.overview import Insights


SECRET = "synthetic-insights-transport-secret-for-tests"
PAYLOAD = {"signals": [{"topic": "overdue", "value": "5001", "unit": "paise"}]}


class OverviewInsightsTest(unittest.TestCase):
    @patch.dict("os.environ", {"OVERVIEW_INSIGHTS_SECRET": SECRET})
    @patch("payflow_ai.main.generate_insights")
    def test_requires_service_auth_and_only_accepts_aggregate_signals(self, generate):
        suggestions = [{"topic": "overdue", "summary": "Review the largest overdue balances."}]
        generate.return_value = Insights(suggestions=suggestions)
        path = "/internal/analytics/insights"
        with TestClient(app) as client:
            headers = {"Authorization": f"Bearer {SECRET}"}
            self.assertEqual(client.post(path, json=PAYLOAD).status_code, 401)
            self.assertEqual(client.post(path, headers={**headers, "Origin": "http://localhost"}, json=PAYLOAD).status_code, 403)
            self.assertEqual(client.post(path, headers=headers, json={**PAYLOAD, "customer": "synthetic"}).status_code, 422)
            response = client.post(path, headers=headers, json=PAYLOAD)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json(), {"suggestions": suggestions})
        generate.assert_awaited_once()

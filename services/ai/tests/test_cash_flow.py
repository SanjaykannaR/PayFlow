import os
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from payflow_ai.cash_flow import CashChoices, CashSignals, grounded_choices, router
from payflow_ai.provider import DraftingUnavailable


class CashForecastChoicesTest(unittest.TestCase):
    def test_priorities_and_topics_must_be_supplied_and_distinct(self):
        payload = CashSignals.model_validate({
            "days": 30,
            "topics": ["timing_gap", "collection_assumptions"],
            "openingPaise": "10000",
            "incomingPaise": "4500",
            "outgoingPaise": "22000",
            "minimumPaise": "-7500",
            "candidates": [{"slot": 0, "daysOverdue": 5, "balancePaise": "4500", "hasExpectedDate": False}],
        })
        grounded = CashChoices(topics=["timing_gap"], priorities=[0])
        self.assertEqual(grounded_choices(grounded, payload), grounded)
        for result in [
            CashChoices(topics=["projected_buffer"], priorities=[0]),
            CashChoices(topics=["timing_gap"], priorities=[1]),
            CashChoices(topics=["timing_gap"], priorities=[]),
            CashChoices(topics=["timing_gap", "timing_gap"], priorities=[0]),
        ]:
            with self.subTest(result=result), self.assertRaises(DraftingUnavailable):
                grounded_choices(result, payload)

    @patch("payflow_ai.cash_flow.explain_cash_flow")
    def test_internal_route_requires_service_authentication_and_checks_model_output(self, explain):
        app = FastAPI()
        app.include_router(router)
        secret = "synthetic-test-cash-flow-service-secret"
        payload = {
            "days": 7, "topics": ["missing_balance"], "openingPaise": None,
            "incomingPaise": "0", "outgoingPaise": "5000", "minimumPaise": None, "candidates": [],
        }
        endpoint = "/internal/analytics/cash-flow"
        headers = {"Authorization": "Bearer " + secret}
        with patch.dict(os.environ, {"OVERVIEW_INSIGHTS_SECRET": secret}), TestClient(app) as client:
            self.assertEqual(client.post(endpoint, json=payload).status_code, 401)
            self.assertEqual(client.post(endpoint, headers={**headers, "Origin": "http://localhost"}, json=payload).status_code, 403)
            explain.assert_not_awaited()
            explain.return_value = CashChoices(topics=["missing_balance"], priorities=[])
            result = client.post(endpoint, headers=headers, json=payload)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json(), {"topics": ["missing_balance"], "priorities": []})
            explain.return_value = CashChoices(topics=["timing_gap"], priorities=[])
            self.assertEqual(client.post(endpoint, headers=headers, json=payload).status_code, 502)

import os
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from pydantic import ValidationError

from payflow_ai.action_center import ActionRecommendation, ActionSignals, action_recommendation


def example():
    return ActionSignals(
        category="unmatched_bank",
        priority="high",
        reasons=["Financial exposure"],
        options=("Compare the bank reference with receipts.", "Review eligible invoice allocations."),
    )


class ActionRecommendationTests(unittest.IsolatedAsyncioTestCase):
    def test_input_rejects_extra_fields_and_requires_two_options(self):
        with self.assertRaises(ValidationError):
            ActionSignals.model_validate({**example().model_dump(), "customer": "Synthetic customer"})
        with self.assertRaises(ValidationError):
            ActionSignals.model_validate({**example().model_dump(), "options": ["Only one option"]})
        with self.assertRaises(ValidationError):
            ActionRecommendation(choice="transfer_funds")

    async def test_service_auth_and_bounded_selection(self):
        secret = "synthetic-action-recommendation-test-secret"
        with patch.dict(os.environ, {"RISK_INSIGHTS_SECRET": secret}):
            with self.assertRaises(HTTPException) as error:
                await action_recommendation(example(), authorization="Bearer invalid")
            self.assertEqual(error.exception.status_code, 401)
            with self.assertRaises(HTTPException) as error:
                await action_recommendation(example(), authorization="Bearer " + secret, origin="https://browser.example.test")
            self.assertEqual(error.exception.status_code, 403)
            mock = AsyncMock(return_value=ActionRecommendation(choice="option_2"))
            with patch("payflow_ai.action_center.recommend_action", mock):
                result = await action_recommendation(example(), authorization="Bearer " + secret)
            self.assertEqual(result.choice, "option_2")
            mock.assert_awaited_once_with(example())

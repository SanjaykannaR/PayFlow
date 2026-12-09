import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, call, patch
from uuid import uuid4

from fastapi.testclient import TestClient

from payflow_ai.collections import DraftingUnavailable, ReminderPlan, Usage, draft_reminder
from payflow_ai.main import app


def tool_result(**fields):
    return SimpleNamespace(isError=False, structuredContent=fields)


class DraftingTest(unittest.IsolatedAsyncioTestCase):
    @patch("payflow_ai.collections.generate_plan")
    async def test_saves_structured_plan_then_requests_review(self, generate):
        draft_id = uuid4()
        session = AsyncMock()
        session.call_tool.side_effect = [
            tool_result(invoiceNumber="SECRET-INVOICE", customerName="Synthetic Customer", dueDate="2026-12-20",
                        balancePaise="5001", eligibility="eligible", language="ta", tone="formal", duplicate=False),
            tool_result(items=[{"invoiceNumber": "SECRET-INVOICE"}]),
            tool_result(late=2, settled=3),
            tool_result(category="high", score=79),
            tool_result(items=[{"status": "sent", "subject": "SECRET MESSAGE"}]),
            tool_result(open=0, missed=1),
            tool_result(draftId=str(draft_id), revision=1, recommendedOn="2026-12-28"),
            tool_result(draftId=str(draft_id), revision=1, state="pending"),
        ]
        plan = ReminderPlan(tone="formal", variant="documents", followUpDays=7)
        generate.return_value = (plan, Usage(promptTokens=50, completionTokens=10))
        result = await draft_reminder(session)
        self.assertEqual(result.draftId, draft_id)
        self.assertTrue(result.reviewRequested)
        self.assertEqual(result.usage.promptTokens, 50)
        self.assertEqual(session.call_tool.await_args_list, [
            call("get_invoice_details", {}), call("get_overdue_invoices", {}),
            call("get_customer_payment_history", {}), call("get_customer_risk_assessment", {}),
            call("get_communication_history", {}), call("get_payment_promises", {}),
            call("create_reminder_draft", plan.model_dump()), call("create_approval_request", {}),
        ])
        signals = generate.await_args.args[1]
        self.assertEqual(signals["late_count"], 2)
        self.assertNotIn("SECRET", str(signals))

    @patch("payflow_ai.collections.generate_plan")
    async def test_workflow_defers_review_until_its_approval_step(self, generate):
        draft_id = uuid4()
        session = AsyncMock()
        session.call_tool.side_effect = [
            tool_result(invoiceNumber="WF-1", customerName="Synthetic Customer", dueDate="2026-12-20",
                        balancePaise="2500001", eligibility="eligible", language="en", tone="formal", duplicate=False),
            tool_result(items=[]), tool_result(late=0, settled=0), tool_result(category="insufficient"),
            tool_result(items=[]), tool_result(open=0, missed=0),
            tool_result(draftId=str(draft_id), revision=1, recommendedOn="2026-12-28"),
            tool_result(draftId=str(draft_id), revision=1, state="workflow_managed"),
        ]
        generate.return_value = (ReminderPlan(tone="formal", variant="standard", followUpDays=3),
                                 Usage(promptTokens=15, completionTokens=4))
        result = await draft_reminder(session)
        self.assertEqual(result.draftId, draft_id)
        self.assertFalse(result.reviewRequested)
        self.assertEqual(result.usage.promptTokens, 15)

    @patch("payflow_ai.collections.generate_plan")
    async def test_disputed_invoice_requests_internal_review_without_model(self, generate):
        session = AsyncMock()
        session.call_tool.side_effect = [
            tool_result(language="en", tone=None, eligibility="disputed", duplicate=False),
            tool_result(state="dispute_review"),
        ]
        result = await draft_reminder(session)
        self.assertTrue(result.reviewRequested)
        self.assertIsNone(result.draftId)
        generate.assert_not_awaited()
        self.assertEqual(session.call_tool.await_args_list, [call("get_invoice_details", {}), call("create_approval_request", {})])

    async def test_rejected_tool_fails_closed(self):
        session = AsyncMock()
        session.call_tool.return_value = SimpleNamespace(isError=True, structuredContent=None)
        with self.assertRaises(DraftingUnavailable):
            await draft_reminder(session)
        session.call_tool.assert_awaited_once()


class DraftRouteTest(unittest.TestCase):
    @patch("payflow_ai.main.run_drafting")
    def test_requires_capability_and_rejects_browser_origins(self, run):
        with TestClient(app) as client:
            self.assertEqual(client.get("/health").json(), {"status": "ok"})
            self.assertEqual(client.post("/internal/collections/draft").status_code, 401)
            self.assertEqual(client.post("/internal/collections/draft", headers={"Origin": "http://localhost"}).status_code, 403)
        run.assert_not_awaited()

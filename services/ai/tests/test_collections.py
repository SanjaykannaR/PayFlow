import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, call, patch
from uuid import uuid4

from fastapi.testclient import TestClient

from payflow_ai.collections import IneligibleInvoice, Reminder, draft_reminder
from payflow_ai.main import app


def tool_result(**fields):
    return SimpleNamespace(isError=False, structuredContent=fields)


class DraftingTest(unittest.IsolatedAsyncioTestCase):
    @patch("payflow_ai.collections.generate_reminder")
    async def test_saves_only_the_validated_draft(self, generate):
        draft_id = uuid4()
        session = AsyncMock()
        session.call_tool.side_effect = [
            tool_result(invoiceNumber="INV-1", customerName="Synthetic Customer", dueDate="2026-12-20",
                        balancePaise="5001", eligibility="eligible"),
            tool_result(draftId=str(draft_id), revision=1),
        ]
        generate.return_value = Reminder(subject="Invoice reminder", body="A balance remains outstanding.")
        result = await draft_reminder(session)
        self.assertEqual(result.draftId, draft_id)
        self.assertEqual(session.call_tool.await_args_list, [
            call("get_receivables_context", {}),
            call("save_reminder_draft", generate.return_value.model_dump()),
        ])

    @patch("payflow_ai.collections.generate_reminder")
    async def test_disputed_invoice_never_reaches_model(self, generate):
        session = AsyncMock()
        session.call_tool.return_value = tool_result(invoiceNumber="INV-1", customerName="Synthetic Customer",
            dueDate="2026-12-20", balancePaise="5001", eligibility="disputed")
        with self.assertRaises(IneligibleInvoice):
            await draft_reminder(session)
        generate.assert_not_awaited()
        session.call_tool.assert_awaited_once_with("get_receivables_context", {})


class DraftRouteTest(unittest.TestCase):
    @patch("payflow_ai.main.run_drafting")
    def test_requires_capability_and_rejects_browser_origins(self, run):
        with TestClient(app) as client:
            self.assertEqual(client.get("/health").json(), {"status": "ok"})
            self.assertEqual(client.post("/internal/collections/draft").status_code, 401)
            self.assertEqual(client.post("/internal/collections/draft", headers={"Origin": "http://localhost"}).status_code, 403)
        run.assert_not_awaited()

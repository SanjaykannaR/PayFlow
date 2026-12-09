import os
from typing import Literal
from uuid import UUID

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from pydantic import BaseModel, ConfigDict, Field

from .provider import DraftingUnavailable, groq_llm


Tone = Literal["friendly", "polite", "firm", "formal"]


class InvoiceContext(BaseModel):
    eligibility: Literal["eligible", "unissued", "paid", "disputed", "missing_recipient", "collections_paused"]
    language: Literal["en", "ta"]
    tone: Tone | None
    dueIn: int = 0
    duplicate: bool


class ReminderPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tone: Tone
    variant: Literal["standard", "documents"]
    followUpDays: int = Field(ge=1, le=14, strict=True)


class Usage(BaseModel):
    promptTokens: int = Field(ge=0)
    completionTokens: int = Field(ge=0)


class DraftResult(BaseModel):
    draftId: UUID | None = None
    revision: int | None = Field(default=None, ge=1)
    recommendedOn: str | None = None
    reviewRequested: bool = False
    usage: Usage | None = None


class IneligibleInvoice(Exception):
    pass


async def generate_plan(context: InvoiceContext, signals: dict) -> tuple[ReminderPlan, Usage | None]:
    llm = groq_llm()
    from crewai import Agent, Crew, Task

    collector = Agent(
        role="Accounts receivable collection strategist",
        goal="Choose an appropriate payment reminder plan and a proportionate follow-up interval",
        backstory="You prepare internal recommendations for finance staff who review every communication.",
        llm=llm, tools=[], allow_delegation=False, max_iter=2, verbose=False,
    )
    task = Task(
        description=(
            "Choose a structured draft plan for this invoice. Use the supplied policy tone exactly. "
            "Choose 'documents' when the customer may benefit from a billing clarification; otherwise use 'standard'. "
            "Choose a follow-up interval between three and fourteen days. Allow more time after recent communication "
            "or a payment promise. Use the history and risk information to prioritize a helpful next step. "
            "The backend inserts actual invoice facts into the selected bilingual template. "
            f"Policy tone: {context.tone}; language: {context.language}; days until due: {context.dueIn}. "
            f"Available evidence: {signals}"
        ),
        expected_output="JSON with tone, variant, and followUpDays only.",
        output_pydantic=ReminderPlan, agent=collector,
    )
    result = await Crew(agents=[collector], tasks=[task], verbose=False, tracing=False).akickoff()
    if not isinstance(result.pydantic, ReminderPlan) or result.pydantic.tone != context.tone:
        raise DraftingUnavailable
    metrics = result.token_usage
    usage = Usage(promptTokens=metrics.prompt_tokens, completionTokens=metrics.completion_tokens) if metrics is not None else None
    return result.pydantic, usage


async def tool(session: ClientSession, name: str, args: dict | None = None) -> dict:
    result = await session.call_tool(name, args or {})
    if result.isError or not isinstance(result.structuredContent, dict):
        raise DraftingUnavailable
    return result.structuredContent


async def draft_reminder(session: ClientSession) -> DraftResult:
    context = InvoiceContext.model_validate(await tool(session, "get_invoice_details"))
    if context.eligibility == "disputed":
        review = await tool(session, "create_approval_request")
        if review.get("state") != "dispute_review":
            raise DraftingUnavailable
        return DraftResult(reviewRequested=True)
    if context.eligibility != "eligible" or context.duplicate or context.tone is None:
        raise IneligibleInvoice
    overdue = await tool(session, "get_overdue_invoices")
    history = await tool(session, "get_customer_payment_history")
    risk = await tool(session, "get_customer_risk_assessment")
    communications = await tool(session, "get_communication_history")
    promises = await tool(session, "get_payment_promises")
    signals = {
        "overdue_invoice_in_scope": bool(overdue["items"]),
        "settled_count": history["settled"],
        "late_count": history["late"],
        "risk_category": risk["category"],
        "delivery_outcomes": [row["status"] for row in communications["items"]],
        "active_promise_count": promises["open"],
        "missed_promise_count": promises["missed"],
    }
    plan, usage = await generate_plan(context, signals)
    saved = DraftResult.model_validate(await tool(session, "create_reminder_draft", plan.model_dump()))
    requested = await tool(session, "create_approval_request")
    if saved.draftId is None or saved.revision is None or requested.get("draftId") != str(saved.draftId):
        raise DraftingUnavailable
    state = requested.get("state")
    if state not in ("pending", "workflow_managed"):
        raise DraftingUnavailable
    return saved.model_copy(update={"usage": usage, "reviewRequested": state == "pending"})


async def run_drafting(capability: str) -> DraftResult:
    endpoint = os.environ.get("COLLECTIONS_MCP_URL", "http://127.0.0.1:3001/api/v1/internal/collections/mcp")
    async with httpx.AsyncClient(headers={"Authorization": f"Bearer {capability}"},
                                 timeout=30, trust_env=False) as client:
        async with streamable_http_client(endpoint, http_client=client) as (read, write, _):
            async with ClientSession(read, write) as session:
                await session.initialize()
                return await draft_reminder(session)

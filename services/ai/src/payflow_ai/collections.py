import os
import re
from decimal import Decimal
from typing import Literal
from uuid import UUID

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from pydantic import BaseModel, Field, field_validator


class ReceivablesContext(BaseModel):
    invoiceNumber: str
    customerName: str
    dueDate: str = Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    balancePaise: str = Field(pattern=r"^[0-9]{1,15}$")
    eligibility: Literal["eligible", "unissued", "paid", "disputed", "missing_recipient"]


class Reminder(BaseModel):
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=4000)

    @field_validator("subject")
    @classmethod
    def single_line(cls, value: str) -> str:
        if any(character in value for character in "\r\n\0\u2028\u2029"):
            raise ValueError("Reminder subject must be a single line")
        return value


class DraftResult(BaseModel):
    draftId: UUID
    revision: int = Field(ge=1)


class IneligibleInvoice(Exception):
    pass


class DraftingUnavailable(Exception):
    pass


async def generate_reminder(context: ReceivablesContext) -> Reminder:
    key = os.environ.get("GROQ_API_KEY")
    if not key:
        raise DraftingUnavailable

    # CrewAI is lazy-loaded so the service's health route has no provider dependency.
    from crewai import Agent, Crew, LLM, Task

    model = os.environ.get("GROQ_MODEL", "openai/gpt-oss-20b")
    llm = LLM(model=f"openai/{model}", custom_openai=True,
              base_url="https://api.groq.com/openai/v1", api_key=key,
              timeout=25, max_retries=0)
    writer = Agent(role="Receivables reminder writer", goal="Write a courteous payment reminder",
                   backstory="You write concise business email drafts for human review.",
                   llm=llm, allow_delegation=False, max_iter=2, verbose=False)
    amount = Decimal(context.balancePaise) / 100
    task = Task(
        description=("Draft a plain-text email for human review. Use the literal placeholders "
                     "CUSTOMER_NAME and INVOICE_NUMBER for the customer and invoice. "
                     f"The due date is {context.dueDate} and INR {amount:.2f} remains outstanding. "
                     "Use the supplied facts. Do not add links, bank details, fees, or threats."),
        expected_output="A JSON object with a single-line subject and a plain-text body.",
        output_pydantic=Reminder, agent=writer,
    )
    output = await Crew(agents=[writer], tasks=[task], verbose=False, tracing=False).akickoff()
    if not isinstance(output.pydantic, Reminder):
        raise DraftingUnavailable
    values = {"CUSTOMER_NAME": context.customerName, "INVOICE_NUMBER": context.invoiceNumber}
    return Reminder.model_validate({field: re.sub(r"CUSTOMER_NAME|INVOICE_NUMBER",
        lambda match: values[match[0]], value) for field, value in output.pydantic.model_dump().items()})


async def draft_reminder(session: ClientSession) -> DraftResult:
    result = await session.call_tool("get_receivables_context", {})
    if result.isError:
        raise DraftingUnavailable
    context = ReceivablesContext.model_validate(result.structuredContent)
    if context.eligibility != "eligible":
        raise IneligibleInvoice
    reminder = await generate_reminder(context)
    saved = await session.call_tool("save_reminder_draft", reminder.model_dump())
    if saved.isError:
        raise DraftingUnavailable
    return DraftResult.model_validate(saved.structuredContent)


async def run_drafting(capability: str) -> DraftResult:
    endpoint = os.environ.get("COLLECTIONS_MCP_URL",
                              "http://127.0.0.1:3001/api/v1/internal/collections/mcp")
    async with httpx.AsyncClient(headers={"Authorization": f"Bearer {capability}"},
                                 timeout=30, trust_env=False) as client:
        async with streamable_http_client(endpoint, http_client=client) as (read, write, _):
            async with ClientSession(read, write) as session:
                await session.initialize()
                return await draft_reminder(session)

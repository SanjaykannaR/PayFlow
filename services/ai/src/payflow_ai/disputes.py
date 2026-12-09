from typing import Annotated, Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from .analytics_auth import require_analytics_service
from .provider import DraftingUnavailable, groq_llm

EvidenceKind = Literal["invoice", "purchase_order", "contract", "delivery", "email", "payment", "other"]
Step = Literal["verify_invoice", "review_evidence", "confirm_customer_position", "obtain_internal_approval", "verify_statutory_eligibility"]
Strategy = Literal["request_evidence", "clarify_position", "discuss_settlement"]


class Evidence(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slot: int = Field(ge=0, le=49)
    kind: EvidenceKind


class Signals(BaseModel):
    model_config = ConfigDict(extra="forbid")
    category: Literal["invoice_amount", "quality", "delivery", "contract", "already_paid", "documentation", "refusal", "other"]
    status: Literal["open", "in_review", "awaiting_customer", "negotiation", "escalated", "resolved", "closed", "rejected"]
    evidence: list[Evidence] = Field(max_length=50)
    missing: list[EvidenceKind] = Field(max_length=7)
    options: list[Step] = Field(min_length=1, max_length=5)


class Selections(BaseModel):
    model_config = ConfigDict(extra="forbid")
    evidence: list[int] = Field(max_length=8)
    missing: list[EvidenceKind] = Field(max_length=7)
    checklist: list[Step] = Field(min_length=1, max_length=5)
    strategy: Strategy


def grounded(result: Selections, inputs: Signals) -> Selections:
    for values, allowed in [
        (result.evidence, {item.slot for item in inputs.evidence}),
        (result.missing, set(inputs.missing)),
        (result.checklist, set(inputs.options)),
    ]:
        if len(set(values)) != len(values) or not set(values).issubset(allowed):
            raise DraftingUnavailable
    return result


async def select_case_review(inputs: Signals) -> Selections:
    from crewai import Agent, Crew, Task

    reviewer = Agent(role="Receivables case reviewer", goal="Organize available evidence and propose a professional review approach",
                     backstory="You help prepare internal case reviews. You do not decide eligibility or contact anyone.",
                     llm=groq_llm(), tools=[], allow_delegation=False, max_iter=2, verbose=False)
    task = Task(
        description=(
            "Select useful evidence slots, the most relevant missing evidence, and a checklist from the supplied lists. "
            "Choose request_evidence, clarify_position, or discuss_settlement as the correspondence strategy. "
            "Only select supplied values. Treat file classifications as signals when prioritizing and never infer file contents. "
            "Return identifiers only. Do not adjudicate, claim statutory eligibility, or instruct anyone to take legal action. "
            f"Evidence: {inputs.model_dump_json()}"
        ),
        expected_output="JSON with evidence, missing, checklist, and strategy.", output_pydantic=Selections, agent=reviewer,
    )
    result = await Crew(agents=[reviewer], tasks=[task], verbose=False, tracing=False).akickoff()
    if not isinstance(result.pydantic, Selections):
        raise DraftingUnavailable
    return grounded(result.pydantic, inputs)


router = APIRouter()


@router.post("/internal/disputes/assist", include_in_schema=False)
async def assist_dispute(payload: Signals, authorization: Annotated[str | None, Header()] = None,
                         origin: Annotated[str | None, Header()] = None) -> Selections:
    require_analytics_service(authorization, origin)
    try:
        return grounded(await select_case_review(payload), payload)
    except Exception:
        raise HTTPException(502, "Dispute assistant failed") from None

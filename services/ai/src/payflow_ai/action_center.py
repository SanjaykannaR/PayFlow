import hmac
import os
from typing import Annotated, Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .provider import DraftingUnavailable, groq_llm


Category = Literal[
    "overdue_invoice", "high_risk", "upcoming_deadline", "pending_approval", "unmatched_bank",
    "broken_promise", "unresolved_dispute", "cash_shortage", "failed_automation",
]
Reason = Annotated[str, StringConstraints(min_length=1, max_length=100)]
Option = Annotated[str, StringConstraints(min_length=1, max_length=160)]


class ActionSignals(BaseModel):
    model_config = ConfigDict(extra="forbid")
    category: Category
    priority: Literal["routine", "medium", "high", "critical"]
    reasons: list[Reason] = Field(min_length=1, max_length=5)
    options: tuple[Option, Option]


class ActionRecommendation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    choice: Literal["option_1", "option_2"]


async def recommend_action(signals: ActionSignals) -> ActionRecommendation:
    from crewai import Agent, Crew, Task

    reviewer = Agent(
        role="Finance operations reviewer",
        goal="Choose the safest and most relevant internal review step for this task.",
        backstory="You help prioritize review steps using categorical evidence. Your recommendation is advisory.",
        llm=groq_llm(), tools=[], allow_delegation=False, max_iter=2, verbose=False,
    )
    task = Task(
        description=(
            "Choose option_1 or option_2, in the order provided in options. Review the category, "
            "urgency and reasons. Prefer verifying ambiguous records before retrying. "
            "Return only the choice ID. Do not propose a new action or change the recorded priority. "
            f"Authorized categorical evidence: {signals.model_dump_json()}"
        ),
        expected_output="A JSON object with a choice field.", output_pydantic=ActionRecommendation, agent=reviewer,
    )
    report = await Crew(agents=[reviewer], tasks=[task], verbose=False, tracing=False).akickoff()
    if not isinstance(report.pydantic, ActionRecommendation):
        raise DraftingUnavailable
    return report.pydantic


router = APIRouter()


@router.post("/internal/action-center/recommendation", include_in_schema=False)
async def action_recommendation(
    payload: ActionSignals,
    authorization: Annotated[str | None, Header()] = None,
    origin: Annotated[str | None, Header()] = None,
) -> ActionRecommendation:
    if origin is not None:
        raise HTTPException(403, "Browser origins are forbidden")
    secret = os.environ.get("RISK_INSIGHTS_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(503, "AI recommendations are unavailable")
    if not hmac.compare_digest((authorization or "").encode(), f"Bearer {secret}".encode()):
        raise HTTPException(401, "Service credentials required")
    try:
        return await recommend_action(payload)
    except Exception:
        raise HTTPException(502, "AI recommendation failed") from None

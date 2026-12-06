import hmac
import os
from typing import Annotated, Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .provider import DraftingUnavailable, groq_llm


Factor = Literal["late", "overdue", "unpaid", "promises", "disputes"]
Action = Literal[
    "verify_history", "review_terms", "review_aging", "confirm_documents", "reconcile_balance",
    "agree_plan", "confirm_promise", "route_dispute", "monitor",
]


class Signal(BaseModel):
    model_config = ConfigDict(extra="forbid")
    factor: Factor
    level: Literal["unavailable", "present", "elevated", "clear"]
    actions: list[Action] = Field(min_length=1, max_length=2)


class RiskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    signals: list[Signal] = Field(min_length=1, max_length=5)

    @model_validator(mode="after")
    def unique_factors(self):
        if len({signal.factor for signal in self.signals}) != len(self.signals):
            raise ValueError("Factor signals must be distinct")
        return self


class Choice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    factor: Factor
    action: Action


class RiskExplanation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    selections: list[Choice] = Field(min_length=1, max_length=3)


def require_grounded_choices(result: RiskExplanation, payload: RiskRequest) -> RiskExplanation:
    allowed = {signal.factor: signal.actions for signal in payload.signals}
    for choice in result.selections:
        if choice.action not in allowed.pop(choice.factor, []):
            raise DraftingUnavailable
    return result


async def explain_risk(payload: RiskRequest) -> RiskExplanation:
    llm = groq_llm()
    from crewai import Agent, Crew, Task

    analyst = Agent(
        role="Receivables risk analyst",
        goal="Prioritize the available evidence and select safe collection review strategies",
        backstory="You help finance teams interpret heuristic risk assessments that are already calculated.",
        llm=llm, tools=[], allow_delegation=False, max_iter=2, verbose=False,
    )
    task = Task(
        description=(
            "Select up to three distinct factor and action pairs from the supplied signals, in order of priority. "
            "An unavailable history signal calls for checking history and terms. An unresolved dispute usually "
            "calls for case review before outreach. Elevated overdue balances, unpaid value, and missed "
            "commitments indicate other review priorities. Choose only an action listed for its factor. "
            "The application renders the approved explanation and action wording. Output only the selected IDs. "
            f"Allowed signals: {payload.model_dump_json()}"
        ),
        expected_output="JSON with a selections array containing factor and action IDs.",
        output_pydantic=RiskExplanation, agent=analyst,
    )
    result = await Crew(agents=[analyst], tasks=[task], verbose=False, tracing=False).akickoff()
    if not isinstance(result.pydantic, RiskExplanation):
        raise DraftingUnavailable
    return require_grounded_choices(result.pydantic, payload)


router = APIRouter()


@router.post("/internal/risk/explanation", include_in_schema=False)
async def risk_explanation(
    payload: RiskRequest,
    authorization: Annotated[str | None, Header()] = None,
    origin: Annotated[str | None, Header()] = None,
) -> RiskExplanation:
    if origin is not None:
        raise HTTPException(403, "Browser origins are forbidden")
    secret = os.environ.get("RISK_INSIGHTS_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(503, "Risk explanations are unavailable")
    if not hmac.compare_digest((authorization or "").encode(), f"Bearer {secret}".encode()):
        raise HTTPException(401, "Service credentials required")
    try:
        return require_grounded_choices(await explain_risk(payload), payload)
    except Exception:
        raise HTTPException(502, "Risk explanation failed") from None

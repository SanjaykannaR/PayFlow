from typing import Annotated, Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .analytics_auth import require_analytics_service
from .provider import DraftingUnavailable, groq_llm


Topic = Literal[
    "timing_gap", "expense_pressure", "collection_assumptions", "disputes_excluded",
    "missing_balance", "projected_buffer",
]
Money = Annotated[str, StringConstraints(pattern=r"^-?[0-9]{1,30}$")]


class Candidate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    slot: int = Field(ge=0, le=7)
    daysOverdue: int = Field(ge=1)
    balancePaise: Money
    hasExpectedDate: bool


class CashSignals(BaseModel):
    model_config = ConfigDict(extra="forbid")
    days: Literal[7, 30, 60, 90]
    topics: list[Topic] = Field(min_length=1, max_length=6)
    openingPaise: Money | None
    incomingPaise: Money
    outgoingPaise: Money
    minimumPaise: Money | None
    candidates: list[Candidate] = Field(max_length=8)


class CashChoices(BaseModel):
    model_config = ConfigDict(extra="forbid")
    topics: list[Topic] = Field(min_length=1, max_length=3)
    priorities: list[int] = Field(max_length=3)


def grounded_choices(result: CashChoices, payload: CashSignals) -> CashChoices:
    if (len(set(result.topics)) != len(result.topics) or not set(result.topics).issubset(payload.topics)
            or len(set(result.priorities)) != len(result.priorities)
            or not set(result.priorities).issubset(candidate.slot for candidate in payload.candidates)
            or (payload.candidates and not result.priorities)):
        raise DraftingUnavailable
    return result


async def explain_cash_flow(payload: CashSignals) -> CashChoices:
    from crewai import Agent, Crew, Task

    analyst = Agent(role="Cash flow analyst", goal="Rank grounded forecast observations and overdue collection candidates",
                    backstory="You support internal finance review using precomputed deterministic forecasts.",
                    llm=groq_llm(), tools=[], allow_delegation=False, max_iter=2, verbose=False)
    task = Task(
        description=(
            "Choose one to three distinct topics from the supplied topics. Rank up to three distinct candidate slots "
            "for internal collection review, considering outstanding balance, overdue days, existing expected dates, "
            "and forecast pressure. Return an empty priorities list only when no candidates are supplied. "
            "Use only topic and slot identifiers from the supplied evidence. Do not calculate new balances, "
            "promise collections, suggest external outreach, or modify any record. "
            f"Evidence: {payload.model_dump_json()}"
        ),
        expected_output="A JSON object with topics and priorities arrays.", output_pydantic=CashChoices, agent=analyst,
    )
    result = await Crew(agents=[analyst], tasks=[task], verbose=False, tracing=False).akickoff()
    if not isinstance(result.pydantic, CashChoices):
        raise DraftingUnavailable
    return grounded_choices(result.pydantic, payload)


router = APIRouter()


@router.post("/internal/analytics/cash-flow", include_in_schema=False)
async def cash_flow_explanation(payload: CashSignals, authorization: Annotated[str | None, Header()] = None,
                                origin: Annotated[str | None, Header()] = None) -> CashChoices:
    require_analytics_service(authorization, origin)
    try:
        return grounded_choices(await explain_cash_flow(payload), payload)
    except Exception:
        raise HTTPException(502, "Cash Flow explanation failed") from None

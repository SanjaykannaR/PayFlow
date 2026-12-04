import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .provider import DraftingUnavailable, groq_llm


Topic = Literal["overdue", "disputed", "due-soon", "high-risk", "efficiency"]


class Signal(BaseModel):
    model_config = ConfigDict(extra="forbid")
    topic: Topic
    value: str = Field(pattern=r"^[0-9]{1,30}$")
    unit: Literal["paise", "customers", "basis points"]


class InsightRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    signals: list[Signal] = Field(min_length=1, max_length=5)


class Suggestion(BaseModel):
    model_config = ConfigDict(extra="forbid")
    topic: Topic
    summary: str = Field(min_length=12, max_length=240)

    @field_validator("summary")
    @classmethod
    def use_qualitative_text(cls, value: str) -> str:
        if re.search(r"[\d\r\n\x00₹$€£]", value):
            raise ValueError("Use qualitative text without numerical claims")
        return value


class Insights(BaseModel):
    suggestions: list[Suggestion] = Field(min_length=1, max_length=3)


async def generate_insights(payload: InsightRequest) -> Insights:
    llm = groq_llm()
    from crewai import Agent, Crew, Task

    analyst = Agent(role="Receivables analyst", goal="Prioritize collection review using supplied signals",
                    backstory="You write concise internal suggestions for a finance operator.",
                    llm=llm, allow_delegation=False, max_iter=2, verbose=False)
    task = Task(
        description=("Select the most actionable distinct topics from the supplied signals. Values are aggregate "
                     "and units differ across topics. Use only supplied topics. Write a short qualitative observation "
                     "or review suggestion for each. Do not repeat amounts, dates, percentages, customer details, "
                     "or claims about trends or causes. Do not propose changes to records or contact anyone. "
                     f"Signals: {payload.model_dump_json()}"),
        expected_output="A JSON object with a suggestions array containing topic and summary strings.",
        output_pydantic=Insights, agent=analyst,
    )
    output = await Crew(agents=[analyst], tasks=[task], verbose=False, tracing=False).akickoff()
    if not isinstance(output.pydantic, Insights):
        raise DraftingUnavailable
    topics = [item.topic for item in output.pydantic.suggestions]
    if len(set(topics)) != len(topics) or not set(topics).issubset(signal.topic for signal in payload.signals):
        raise DraftingUnavailable
    return output.pydantic

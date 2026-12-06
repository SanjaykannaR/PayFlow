import hmac
import os
import re
from typing import Annotated, Literal

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

from .collections import DraftResult, IneligibleInvoice, run_drafting
from .overview import InsightRequest, Insights, generate_insights
from .invoice_extraction import router as invoice_router
from .risk import router as risk_router
from .action_center import router as action_router


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"


app = FastAPI(title="PayFlow AI Service", version="0.1.0")
app.include_router(invoice_router)
app.include_router(risk_router)
app.include_router(action_router)


@app.get("/health")
def health() -> HealthResponse:
    return HealthResponse()


@app.post("/internal/collections/draft", include_in_schema=False)
async def draft(authorization: Annotated[str | None, Header()] = None,
                origin: Annotated[str | None, Header()] = None) -> DraftResult:
    if origin is not None:
        raise HTTPException(403, "Browser origins are forbidden")
    token = re.fullmatch(r"Bearer ([A-Za-z0-9_-]{43})", authorization or "", re.IGNORECASE)
    if token is None:
        raise HTTPException(401, "Run capability required")
    try:
        return await run_drafting(token[1])
    except IneligibleInvoice:
        raise HTTPException(409, "Invoice is ineligible for drafting") from None
    except Exception:
        # Provider and transport errors may contain sensitive request details.
        raise HTTPException(502, "Reminder drafting failed") from None


@app.post("/internal/analytics/insights", include_in_schema=False)
async def overview_insights(payload: InsightRequest, authorization: Annotated[str | None, Header()] = None,
                            origin: Annotated[str | None, Header()] = None) -> Insights:
    if origin is not None:
        raise HTTPException(403, "Browser origins are forbidden")
    secret = os.environ.get("OVERVIEW_INSIGHTS_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(503, "Financial insights are unavailable")
    if not hmac.compare_digest((authorization or "").encode(), f"Bearer {secret}".encode()):
        raise HTTPException(401, "Service credentials required")
    try:
        return await generate_insights(payload)
    except Exception:
        raise HTTPException(502, "Financial insight generation failed") from None

import re
from typing import Annotated, Literal

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

from .collections import DraftResult, IneligibleInvoice, run_drafting


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"


app = FastAPI(title="PayFlow AI Service", version="0.1.0")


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

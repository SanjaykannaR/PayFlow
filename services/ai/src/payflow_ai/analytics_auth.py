import hmac
import os

from fastapi import HTTPException


def require_analytics_service(authorization: str | None, origin: str | None) -> None:
    if origin is not None:
        raise HTTPException(403, "Browser origins are forbidden")
    secret = os.environ.get("OVERVIEW_INSIGHTS_SECRET", "")
    if len(secret) < 32:
        raise HTTPException(503, "Financial insights are unavailable")
    if not hmac.compare_digest((authorization or "").encode(), f"Bearer {secret}".encode()):
        raise HTTPException(401, "Service credentials required")

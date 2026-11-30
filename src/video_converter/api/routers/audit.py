from __future__ import annotations

import asyncio
import logging
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    Query,
)

from video_converter.api.audit import read_recent_audit_lines
from video_converter.api.auth import get_current_user
from video_converter.api.common import (
    VIDEO_EXTENSIONS as VIDEO_EXTENSIONS,
)
from video_converter.api.runtime import (  # noqa: E402
    settings,
)
from video_converter.core.models import (
    AuditEventDto,
    StructuredErrorResponse,
)

logger = logging.getLogger("api")
router = APIRouter(
    responses={
        400: {"model": StructuredErrorResponse, "description": "Bad request"},
        401: {"model": StructuredErrorResponse, "description": "Authentication failed"},
        404: {"model": StructuredErrorResponse, "description": "Resource not found"},
        422: {"model": StructuredErrorResponse, "description": "Validation failed"},
        500: {"model": StructuredErrorResponse, "description": "Internal error"},
        503: {"model": StructuredErrorResponse, "description": "Service unavailable"},
    }
)


@router.get(
    "/api/v1/audit",
    response_model=list[AuditEventDto],
    dependencies=[Depends(get_current_user)],
)
async def list_audit_events(
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> list[AuditEventDto]:
    audit_path = settings.logs_dir / "audit.jsonl"
    if not audit_path.exists():
        return []
    lines = await asyncio.to_thread(read_recent_audit_lines, settings.logs_dir, limit)
    events: list[AuditEventDto] = []
    for line in reversed(lines):
        try:
            events.append(AuditEventDto.model_validate_json(line))
        except ValueError:
            continue
        if len(events) >= limit:
            break
    return events

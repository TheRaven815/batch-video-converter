from __future__ import annotations

import logging

from fastapi import (
    APIRouter,
    HTTPException,
)
from fastapi.responses import FileResponse

from video_converter.api.common import (
    VIDEO_EXTENSIONS as VIDEO_EXTENSIONS,
)
from video_converter.api.routes import (  # noqa: E402
    frontend_dir,
)
from video_converter.core.models import (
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


@router.get("/")
async def root() -> FileResponse:
    index = frontend_dir / "index.html"
    if not index.exists():
        raise HTTPException(status_code=404, detail="Built UI not found")
    return FileResponse(index)

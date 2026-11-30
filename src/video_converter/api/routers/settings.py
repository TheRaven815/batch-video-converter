from __future__ import annotations

import logging

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
)
from fastapi.responses import JSONResponse

from video_converter.api.auth import get_current_user
from video_converter.api.common import (
    VIDEO_EXTENSIONS as VIDEO_EXTENSIONS,
)
from video_converter.api.routes import (  # noqa: E402
    _default_system_settings,
    _load_system_settings,
    _maybe_await,
    _system_settings_response,
)
from video_converter.api.runtime import (  # noqa: E402
    settings,
    storage_client,
)
from video_converter.core.models import (
    StructuredErrorResponse,
    SystemSettings,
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
    "/api/v1/settings",
    response_model=SystemSettings,
    dependencies=[Depends(get_current_user)],
)
async def get_system_settings() -> JSONResponse:
    value = await _maybe_await(_load_system_settings())
    return _system_settings_response(value)


@router.post(
    "/api/v1/settings",
    response_model=SystemSettings,
    dependencies=[Depends(get_current_user)],
)
async def update_system_settings(payload: SystemSettings) -> JSONResponse:
    limit = max(1, min(8, settings.worker_concurrency))
    if payload.worker_concurrency > limit:
        raise HTTPException(
            status_code=422, detail=f"worker_concurrency cannot exceed WORKER_CONCURRENCY={limit}"
        )
    merged = SystemSettings.model_validate(
        _default_system_settings().model_dump() | payload.model_dump(exclude_unset=True)
    )
    merged.worker_concurrency_limit = limit
    await _maybe_await(storage_client.set("system:settings", merged.model_dump_json()))
    return _system_settings_response(merged)

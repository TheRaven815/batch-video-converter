from __future__ import annotations

from dataclasses import dataclass

from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from video_converter.core.models import ErrorEnvelope, StructuredErrorResponse
from video_converter.core.path_validation import (
    InvalidSourceRootKeyError,
    SourceFileNotFoundError,
    SourcePathTraversalError,
    UnsupportedSourceExtensionError,
)


@dataclass(frozen=True)
class ApiError:
    code: str
    message: str
    recoverable: bool = False


class ApiHTTPException(HTTPException):
    def __init__(self, status_code: int, error: ApiError, *, headers: dict[str, str] | None = None):
        super().__init__(status_code=status_code, detail=error.message, headers=headers)
        self.error = error


_STATUS_ERRORS = {
    400: "bad_request",
    401: "authentication_failed",
    404: "not_found",
    409: "conflict",
    413: "payload_too_large",
    416: "range_not_satisfiable",
    422: "validation_error",
    429: "rate_limited",
    499: "client_closed_request",
    500: "internal_error",
    503: "service_unavailable",
    504: "gateway_timeout",
    507: "insufficient_storage",
}

_RECOVERABLE_STATUSES = {409, 422, 429, 503, 504}


def path_validation_error(exc: Exception, *, status_code: int = 422) -> ApiHTTPException:
    mapping = {
        InvalidSourceRootKeyError: "invalid_source_root",
        SourcePathTraversalError: "path_traversal_blocked",
        SourceFileNotFoundError: "not_found",
        UnsupportedSourceExtensionError: "unsupported_extension",
    }
    code = next(
        (value for kind, value in mapping.items() if isinstance(exc, kind)), "validation_error"
    )
    return ApiHTTPException(
        status_code,
        ApiError(code, str(exc), recoverable=status_code in _RECOVERABLE_STATUSES),
    )


def error_code(exc: HTTPException) -> str:
    if isinstance(exc, ApiHTTPException):
        return exc.error.code
    return _STATUS_ERRORS.get(exc.status_code, "api_error")


async def structured_http_exception_handler(request: Request, exc: HTTPException) -> JSONResponse:
    message = str(exc.detail) if exc.detail else "Request failed"
    configured = exc.error if isinstance(exc, ApiHTTPException) else None
    envelope = StructuredErrorResponse(
        error=ErrorEnvelope(
            code=configured.code if configured else error_code(exc),
            message=configured.message if configured else message,
            recoverable=(
                configured.recoverable if configured else exc.status_code in _RECOVERABLE_STATUSES
            ),
            details={"path": request.url.path},
        )
    )
    return JSONResponse(
        status_code=exc.status_code,
        content=envelope.model_dump(),
        headers=exc.headers,
    )


async def structured_validation_exception_handler(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    messages = [
        f"{'.'.join(str(part) for part in error['loc'])}: {error['msg']}" for error in exc.errors()
    ]
    envelope = StructuredErrorResponse(
        error=ErrorEnvelope(
            code="validation_error",
            message="; ".join(messages),
            recoverable=True,
            details={"path": request.url.path},
        )
    )
    return JSONResponse(status_code=422, content=envelope.model_dump())

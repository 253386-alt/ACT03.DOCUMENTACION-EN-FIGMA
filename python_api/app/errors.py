from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


class ApiError(Exception):
    def __init__(self, status_code: int, code: str, message: str, details: Any = None):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


def error_body(error: ApiError, request_id: str | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {
        "error": {
            "code": error.code,
            "message": error.message,
        }
    }
    if error.details is not None:
        body["error"]["details"] = error.details
    if request_id:
        body["request_id"] = request_id
    return body


def register_error_handling(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def handle_api_error(request: Request, exc: ApiError):
        return JSONResponse(status_code=exc.status_code, content=error_body(exc, getattr(request.state, "request_id", None)))

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(request: Request, exc: RequestValidationError):
        issues = []
        for issue in exc.errors():
            loc = issue.get("loc", [])
            path = ".".join(str(x) for x in loc if x not in {"body", "query", "path"})
            issues.append({"path": path, "code": issue.get("type", "validation_error"), "message": issue.get("msg", "Invalid value")})
        err = ApiError(400, "VALIDATION_ERROR", "La petición no cumple el contrato de entrada.", {"issues": issues})
        return JSONResponse(status_code=400, content=error_body(err, getattr(request.state, "request_id", None)))

    @app.exception_handler(404)
    async def handle_404(request: Request, exc):
        err = ApiError(404, "ROUTE_NOT_FOUND", f"No existe la ruta {request.method} {request.url.path}.")
        return JSONResponse(status_code=404, content=error_body(err, getattr(request.state, "request_id", None)))

    @app.exception_handler(Exception)
    async def handle_unhandled(request: Request, exc: Exception):
        err = ApiError(500, "INTERNAL_ERROR", "Error interno inesperado.")
        return JSONResponse(status_code=500, content=error_body(err, getattr(request.state, "request_id", None)))

import hmac
from dataclasses import dataclass

from fastapi import Request

from app.config import Config
from app.domain.enums import API_KEY_SCOPES
from app.errors import ApiError
from app.services.sites import find_api_key


@dataclass
class Principal:
    kind: str  # master | open | key
    key_id: str | None
    site_id: str | None
    scopes: list[str]


def _safe_equal(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def presented_token(request: Request) -> str | None:
    api_key = request.headers.get("x-api-key")
    if api_key:
        return api_key
    auth = request.headers.get("authorization")
    if auth and auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return None


async def authenticate(request: Request, config: Config, conn):
    token = presented_token(request)
    if not token:
        if config.api_key:
            raise ApiError(401, "UNAUTHORIZED", "Falta una API key válida (x-api-key o Authorization: Bearer).")
        request.state.principal = Principal("open", None, None, list(API_KEY_SCOPES))
        return
    if config.api_key and _safe_equal(token, config.api_key):
        request.state.principal = Principal("master", None, None, list(API_KEY_SCOPES))
        return
    key = find_api_key(conn, token)
    if not key:
        raise ApiError(401, "UNAUTHORIZED", "La API key no es válida o fue revocada.")
    request.state.principal = Principal("key", key["key_id"], key["site_id"], key["scopes"])


def require_principal(request: Request) -> Principal:
    principal = getattr(request.state, "principal", None)
    if not principal:
        raise ApiError(401, "UNAUTHORIZED", "La petición no está autenticada.")
    return principal


def require_scope(request: Request, scope: str) -> Principal:
    principal = require_principal(request)
    if scope not in principal.scopes:
        raise ApiError(403, "SCOPE_FORBIDDEN", f'La API key no tiene el scope "{scope}".', {"scope": scope})
    return principal


def require_admin(request: Request) -> Principal:
    principal = require_principal(request)
    if principal.site_id is not None:
        raise ApiError(403, "ADMIN_ONLY", "Esta operación requiere una clave de la agencia.")
    return principal


def assert_site_access(request: Request, site_id: str) -> Principal:
    principal = require_principal(request)
    if principal.site_id is not None and principal.site_id != site_id:
        raise ApiError(403, "SITE_FORBIDDEN", "La API key no pertenece a este sitio.")
    return principal


def resolve_site_filter(request: Request, requested: str | None) -> str | None:
    principal = require_principal(request)
    if principal.site_id is not None:
        if requested is not None and requested != principal.site_id:
            raise ApiError(403, "SITE_FORBIDDEN", "La API key no pertenece a este sitio.")
        return principal.site_id
    return requested

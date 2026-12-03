import base64
import json

from app.errors import ApiError


def encode_cursor(payload: dict) -> str:
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_cursor(cursor: str) -> dict:
    try:
        padding = "=" * (-len(cursor) % 4)
        raw = base64.urlsafe_b64decode(cursor + padding).decode("utf-8")
        parsed = json.loads(raw)
        if not isinstance(parsed, dict) or not isinstance(parsed.get("created_at"), str) or not isinstance(parsed.get("id"), str):
            raise ValueError("cursor incompleto")
        return {"created_at": parsed["created_at"], "id": parsed["id"]}
    except Exception:
        raise ApiError(400, "INVALID_CURSOR", "El cursor de paginación no es válido.")

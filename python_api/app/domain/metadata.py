from datetime import datetime
from urllib.parse import urlparse


def _received_type(value):
    if value is None:
        return "null"
    if isinstance(value, list):
        return "array"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "number"
    if isinstance(value, float):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, dict):
        return "object"
    return type(value).__name__


def matches_expected_type(value, expected: str) -> bool:
    if expected == "STRING":
        return isinstance(value, str)
    if expected == "INT":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "FLOAT":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "BOOLEAN":
        return isinstance(value, bool)
    if expected == "DATE":
        if not isinstance(value, str):
            return False
        import re
        if not re.match(r"^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$", value):
            return False
        try:
            # basic parseability
            if "T" in value:
                datetime.fromisoformat(value.replace("Z", "+00:00"))
            else:
                datetime.fromisoformat(value)
            return True
        except Exception:
            return False
    if expected == "URL":
        if not isinstance(value, str):
            return False
        try:
            u = urlparse(value)
            return u.scheme in ("http", "https") and bool(u.netloc)
        except Exception:
            return False
    if expected == "JSON":
        return isinstance(value, (dict, list))
    return False


def validate_metadata(contract: list[dict], values: dict, require_all: bool):
    missing = []
    invalid = []
    for rule in contract:
        field_key = rule["field_key"]
        has_value = field_key in values
        if not has_value:
            if require_all and rule.get("is_required"):
                missing.append(field_key)
            continue
        value = values[field_key]
        if value is None:
            # None counts as missing for required? TS checks undefined; in JSON undefined absent. null is present.
            # TS: if value === undefined missing if required else continue; null would be type mismatch for most types.
            pass
        if not matches_expected_type(value, rule["expected_type"]):
            # if required and missing-like? TS treats undefined specially; null/absent handled.
            # For required field present but wrong type -> invalid
            invalid.append({
                "field_key": field_key,
                "expected_type": rule["expected_type"],
                "received": _received_type(value),
                "reason": "TYPE_MISMATCH",
            })
    return {"ok": len(missing) == 0 and len(invalid) == 0, "missing": missing, "invalid": invalid}

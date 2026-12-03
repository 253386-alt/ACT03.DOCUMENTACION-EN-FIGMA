import json


def _normalize(value):
    if isinstance(value, list):
        return [_normalize(v) for v in value]
    if isinstance(value, dict):
        return {k: _normalize(value[k]) for k in sorted(value.keys())}
    return value


def stable_stringify(value) -> str:
    return json.dumps(_normalize(value), separators=(",", ":"), ensure_ascii=False)

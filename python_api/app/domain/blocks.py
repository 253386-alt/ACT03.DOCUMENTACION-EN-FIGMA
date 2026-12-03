from app.errors import ApiError
from app.ids import uuidv7

TEXT_KEYS = ["text", "content", "code", "markdown", "title", "caption", "alt", "label", "quote"]


def normalize_blocks(blocks: list[dict]) -> list[dict]:
    if not blocks:
        raise ApiError(422, "CANVAS_BLOCKS_REQUIRED", "El documento debe tener al menos un bloque de lienzo.")

    seen_orders = set()
    seen_ids = set()
    for b in blocks:
        oi = b.get("order_index")
        if oi in seen_orders:
            raise ApiError(422, "BLOCK_ORDER_INVALID", f"order_index duplicado: {oi}.", {"order_index": oi})
        seen_orders.add(oi)
        bid = b.get("block_id")
        if bid:
            if bid in seen_ids:
                raise ApiError(422, "BLOCK_ID_DUPLICATED", f"block_id duplicado: {bid}.", {"block_id": bid})
            seen_ids.add(bid)

    normalized = []
    for i, b in enumerate(sorted(blocks, key=lambda x: x["order_index"])):
        out = {
            "block_id": b.get("block_id") or uuidv7(),
            "block_type": b["block_type"],
            "order_index": i + 1,
            "content_payload": b.get("content_payload") or {},
        }
        if b.get("style_config") is not None:
            out["style_config"] = b["style_config"]
        normalized.append(out)
    return normalized


def block_has_text(block: dict) -> bool:
    payload = block.get("content_payload") or {}
    for key in TEXT_KEYS:
        value = payload.get(key)
        if isinstance(value, str) and value.strip():
            return True
    items = payload.get("items")
    if isinstance(items, list):
        return any(isinstance(it, str) and it.strip() for it in items)
    return False


def document_has_text(blocks: list[dict]) -> bool:
    return any(block_has_text(b) for b in blocks)

import json

from app.db import tx
from app.errors import ApiError
from app.ids import uuidv7
from app.lib.cursor import decode_cursor, encode_cursor
from app.time_utils import now_iso


def _row_to_template(row) -> dict:
    return {
        "template_id": row["template_id"],
        "name": row["name"],
        "target_type": row["target_type"],
        "is_default": bool(row["is_default"]),
        "allow_published_edit": bool(row["allow_published_edit"]),
        "metadata_contract": json.loads(row["metadata_contract"]),
        "layout_structure": json.loads(row["layout_structure"]),
        "created_at": row["created_at"],
    }


def template_list_shape(t: dict) -> dict:
    return {
        "template_id": t["template_id"],
        "name": t["name"],
        "target_type": t["target_type"],
        "is_default": t["is_default"],
        "allow_published_edit": t["allow_published_edit"],
        "metadata_contract": t["metadata_contract"],
        "layout_structure": t["layout_structure"],
    }


def template_update_shape(t: dict) -> dict:
    return {
        "template_id": t["template_id"],
        "name": t["name"],
        "is_default": t["is_default"],
        "metadata_contract": t["metadata_contract"],
        "layout_structure": t["layout_structure"],
    }


def template_create_shape(t: dict) -> dict:
    return {
        "template_id": t["template_id"],
        "name": t["name"],
        "target_type": t["target_type"],
        "is_default": t["is_default"],
        "allow_published_edit": t["allow_published_edit"],
        "created_at": t["created_at"],
    }


def get_template_row(conn, template_id: str):
    return conn.execute("SELECT * FROM templates WHERE template_id = ?", (template_id,)).fetchone()


def get_template(conn, template_id: str) -> dict:
    row = get_template_row(conn, template_id)
    if not row:
        raise ApiError(404, "TEMPLATE_NOT_FOUND", f"No existe la plantilla {template_id}.")
    return _row_to_template(row)


def create_template(conn, input: dict) -> dict:
    if len(input.get("metadata_contract", [])) == 0:
        raise ApiError(422, "METADATA_CONTRACT_EMPTY", "metadata_contract debe contener al menos una regla.")
    with tx(conn):
        dup = conn.execute("SELECT template_id FROM templates WHERE name = ? COLLATE NOCASE", (input["name"],)).fetchone()
        if dup:
            raise ApiError(409, "TEMPLATE_NAME_ALREADY_EXISTS", f'Ya existe una plantilla llamada "{input["name"]}".')
        total = conn.execute("SELECT COUNT(*) AS n FROM templates").fetchone()["n"]
        default_count = conn.execute("SELECT COUNT(*) AS n FROM templates WHERE is_default = 1").fetchone()["n"]
        should_be_default = bool(input.get("is_default")) or total == 0 or default_count == 0
        if should_be_default:
            conn.execute("UPDATE templates SET is_default = 0 WHERE is_default = 1")
        t = {
            "template_id": uuidv7(),
            "name": input["name"],
            "target_type": input["target_type"],
            "is_default": should_be_default,
            "allow_published_edit": bool(input["allow_published_edit"]),
            "metadata_contract": input["metadata_contract"],
            "layout_structure": input["layout_structure"],
            "created_at": now_iso(),
        }
        conn.execute(
            """INSERT INTO templates (template_id, name, target_type, is_default, allow_published_edit, metadata_contract, layout_structure, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                t["template_id"], t["name"], t["target_type"], 1 if t["is_default"] else 0,
                1 if t["allow_published_edit"] else 0,
                json.dumps(t["metadata_contract"], ensure_ascii=False),
                json.dumps(t["layout_structure"], ensure_ascii=False),
                t["created_at"],
            ),
        )
        return t


def list_templates(conn, query: dict) -> dict:
    where = []
    params = []
    if query.get("target_type"):
        where.append("target_type = ?")
        params.append(query["target_type"])
    if query.get("cursor"):
        cursor = decode_cursor(query["cursor"])
        where.append("(created_at > ? OR (created_at = ? AND template_id > ?))")
        params.extend([cursor["created_at"], cursor["created_at"], cursor["id"]])
    limit = query["limit"]
    sql = f"SELECT * FROM templates {'WHERE ' + ' AND '.join(where) if where else ''} ORDER BY created_at ASC, template_id ASC LIMIT ?"
    rows = conn.execute(sql, (*params, limit + 1)).fetchall()
    has_more = len(rows) > limit
    page_rows = rows[:limit] if has_more else rows
    items = [template_list_shape(_row_to_template(r)) for r in page_rows]
    if not has_more or not page_rows:
        return {"items": items}
    last = page_rows[-1]
    return {"items": items, "next_cursor": encode_cursor({"created_at": last["created_at"], "id": last["template_id"]})}


def update_template(conn, template_id: str, input: dict) -> dict:
    with tx(conn):
        row = get_template_row(conn, template_id)
        if not row:
            raise ApiError(404, "TEMPLATE_NOT_FOUND", f"No existe la plantilla {template_id}.")
        if "target_type" in input and input["target_type"] != row["target_type"]:
            raise ApiError(409, "IMMUTABLE_FIELD", "target_type es inmutable después de crear la plantilla.", {"field": "target_type"})
        if "allow_published_edit" in input and bool(input["allow_published_edit"]) != bool(row["allow_published_edit"]):
            raise ApiError(409, "IMMUTABLE_FIELD", "allow_published_edit es inmutable después de crear la plantilla.", {"field": "allow_published_edit"})
        if "name" in input and input["name"] != row["name"]:
            dup = conn.execute("SELECT template_id FROM templates WHERE name = ? COLLATE NOCASE AND template_id <> ?", (input["name"], template_id)).fetchone()
            if dup:
                raise ApiError(409, "TEMPLATE_NAME_ALREADY_EXISTS", f'Ya existe una plantilla llamada "{input["name"]}".')
        if "metadata_contract" in input and len(input["metadata_contract"]) == 0:
            raise ApiError(422, "METADATA_CONTRACT_EMPTY", "metadata_contract debe contener al menos una regla.")
        if input.get("is_default") is False and bool(row["is_default"]):
            raise ApiError(422, "LAST_DEFAULT_TEMPLATE", "No puedes quitar is_default a la única plantilla por defecto.")
        if input.get("is_default") is True and not bool(row["is_default"]):
            conn.execute("UPDATE templates SET is_default = 0 WHERE is_default = 1")
        updates = []
        params = []
        if "name" in input:
            updates.append("name = ?"); params.append(input["name"])
        if "is_default" in input:
            updates.append("is_default = ?"); params.append(1 if input["is_default"] else 0)
        if "metadata_contract" in input:
            updates.append("metadata_contract = ?"); params.append(json.dumps(input["metadata_contract"], ensure_ascii=False))
        if "layout_structure" in input:
            updates.append("layout_structure = ?"); params.append(json.dumps(input["layout_structure"], ensure_ascii=False))
        if updates:
            conn.execute(f"UPDATE templates SET {', '.join(updates)} WHERE template_id = ?", (*params, template_id))
        return _row_to_template(get_template_row(conn, template_id))


def delete_template(conn, template_id: str, fallback_template_id: str | None) -> dict:
    with tx(conn):
        row = get_template_row(conn, template_id)
        if not row:
            raise ApiError(404, "TEMPLATE_NOT_FOUND", f"No existe la plantilla {template_id}.")
        total = conn.execute("SELECT COUNT(*) AS n FROM templates").fetchone()["n"]
        if total <= 1:
            raise ApiError(409, "LAST_TEMPLATE", "No puedes eliminar la única plantilla del sistema.")
        if fallback_template_id is not None:
            if fallback_template_id == template_id or not get_template_row(conn, fallback_template_id):
                raise ApiError(422, "FALLBACK_TEMPLATE_NOT_FOUND", f"La plantilla de reemplazo {fallback_template_id} no existe.")
        if (not bool(row["is_default"])) and fallback_template_id:
            chosen_id = fallback_template_id
        else:
            newest = conn.execute(
                "SELECT template_id FROM templates WHERE template_id <> ? ORDER BY created_at DESC, template_id DESC LIMIT 1",
                (template_id,),
            ).fetchone()
            if not newest:
                raise ApiError(409, "LAST_TEMPLATE", "No hay plantilla de reemplazo disponible.")
            chosen_id = newest["template_id"]
        updated_at = now_iso()
        reassignment = conn.execute(
            "UPDATE documents SET template_id = ?, updated_at = ? WHERE status IN ('BORRADOR', 'EN_REVISION')",
            (chosen_id, updated_at),
        )
        conn.execute("DELETE FROM templates WHERE template_id = ?", (template_id,))
        if bool(row["is_default"]):
            conn.execute("UPDATE templates SET is_default = 0 WHERE is_default = 1")
            conn.execute("UPDATE templates SET is_default = 1 WHERE template_id = ?", (chosen_id,))
        default_count = conn.execute("SELECT COUNT(*) AS n FROM templates WHERE is_default = 1").fetchone()["n"]
        if default_count == 0:
            conn.execute("UPDATE templates SET is_default = 1 WHERE template_id = ?", (chosen_id,))
        return {
            "deleted_template_id": template_id,
            "reassigned_drafts_count": reassignment.rowcount,
            "active_fallback_template_id": chosen_id,
        }

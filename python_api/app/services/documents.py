import json
import logging
import urllib.error
import urllib.request

from app.db import tx, parse_json
from app.domain.blocks import document_has_text, normalize_blocks
from app.domain.enums import is_content_type_compatible
from app.domain.metadata import validate_metadata
from app.errors import ApiError
from app.ids import uuidv7
from app.lib.cursor import decode_cursor, encode_cursor
from app.time_utils import now_iso
from app.services.templates import get_template


def _row_to_document(row) -> dict:
    doc = {
        "document_id": row["document_id"],
        "site_id": row["site_id"],
        "slug": row["slug"],
        "title": row["title"],
        "content_type": row["content_type"],
        "status": row["status"],
        "template_id": row["template_id"],
        "metadata_values": parse_json(row["metadata_values"], {}),
        "canvas_blocks": parse_json(row["canvas_blocks"], []),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    frozen = parse_json(row["frozen_template"], None)
    if frozen is not None:
        doc["frozen_template"] = frozen
    review = parse_json(row["latest_review"], None)
    if review is not None:
        doc["latest_review"] = review
    if row["published_at"] is not None:
        doc["published_at"] = row["published_at"]
    return doc


def document_summary_shape(doc: dict) -> dict:
    out = {
        "document_id": doc["document_id"],
        "site_id": doc["site_id"],
        "slug": doc["slug"],
        "title": doc["title"],
        "content_type": doc["content_type"],
        "status": doc["status"],
        "template_id": doc["template_id"],
        "created_at": doc["created_at"],
        "updated_at": doc["updated_at"],
    }
    if "published_at" in doc:
        out["published_at"] = doc["published_at"]
    return out


def document_detail_shape(doc: dict) -> dict:
    return doc


def get_document_row(conn, document_id: str):
    return conn.execute("SELECT * FROM documents WHERE document_id = ?", (document_id,)).fetchone()


def get_document(conn, document_id: str) -> dict:
    row = get_document_row(conn, document_id)
    if not row:
        raise ApiError(404, "DOCUMENT_NOT_FOUND", f"No existe el documento {document_id}.")
    return _row_to_document(row)


def _assert_slug_available(conn, site_id: str, slug: str, exclude_id: str | None = None):
    if exclude_id is None:
        row = conn.execute("SELECT document_id FROM documents WHERE site_id = ? AND slug = ?", (site_id, slug)).fetchone()
    else:
        row = conn.execute("SELECT document_id FROM documents WHERE site_id = ? AND slug = ? AND document_id <> ?", (site_id, slug, exclude_id)).fetchone()
    if row:
        raise ApiError(409, "SLUG_ALREADY_EXISTS", f'Ya existe un documento con el slug "{slug}" en este sitio.')


def _assert_metadata(contract, values, require_all: bool):
    v = validate_metadata(contract, values, require_all)
    if v["ok"]:
        return
    raise ApiError(
        422,
        "METADATA_INCOMPLETE" if require_all else "METADATA_INVALID",
        "Faltan metadatos obligatorios o tienen un tipo incorrecto para publicar." if require_all else "metadata_values no cumple el contrato de la plantilla.",
        {"missing": v["missing"], "invalid": v["invalid"]},
    )


def _assert_compatible(target_type: str, content_type: str):
    if not is_content_type_compatible(target_type, content_type):
        raise ApiError(422, "CONTENT_TYPE_MISMATCH", f'La plantilla no admite content_type "{content_type}".', {"content_type": content_type})


def create_document(conn, input: dict) -> dict:
    with tx(conn):
        site = conn.execute("SELECT site_id, is_active FROM sites WHERE site_id = ?", (input["site_id"],)).fetchone()
        if not site:
            raise ApiError(404, "SITE_NOT_FOUND", f"No existe el sitio {input['site_id']}.")
        if not bool(site["is_active"]):
            raise ApiError(409, "SITE_INACTIVE", "No puedes crear documentos en un sitio inactivo.")
        template = get_template(conn, input["template_id"])
        _assert_compatible(template["target_type"], input["content_type"])
        _assert_slug_available(conn, input["site_id"], input["slug"])
        metadata = input.get("metadata_values") or {}
        _assert_metadata(template["metadata_contract"], metadata, False)
        blocks = normalize_blocks(input["canvas_blocks"])
        now = now_iso()
        doc = {
            "document_id": uuidv7(),
            "site_id": input["site_id"],
            "slug": input["slug"],
            "title": input["title"],
            "content_type": input["content_type"],
            "status": "BORRADOR",
            "template_id": template["template_id"],
            "metadata_values": metadata,
            "canvas_blocks": blocks,
            "created_at": now,
            "updated_at": now,
        }
        conn.execute(
            """INSERT INTO documents
               (document_id, site_id, slug, title, content_type, status, template_id, frozen_template,
                metadata_values, canvas_blocks, latest_review, created_at, updated_at, published_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?, NULL)""",
            (
                doc["document_id"], doc["site_id"], doc["slug"], doc["title"], doc["content_type"], doc["status"], doc["template_id"],
                json.dumps(doc["metadata_values"], ensure_ascii=False), json.dumps(doc["canvas_blocks"], ensure_ascii=False),
                doc["created_at"], doc["updated_at"],
            ),
        )
        return doc


def list_documents(conn, query: dict) -> dict:
    where = []
    params = []
    for key in ["site_id", "status", "content_type", "template_id"]:
        if query.get(key):
            where.append(f"{key} = ?")
            params.append(query[key])
    if query.get("cursor"):
        cursor = decode_cursor(query["cursor"])
        where.append("(created_at > ? OR (created_at = ? AND document_id > ?))")
        params.extend([cursor["created_at"], cursor["created_at"], cursor["id"]])
    limit = query["limit"]
    sql = f"SELECT * FROM documents {'WHERE ' + ' AND '.join(where) if where else ''} ORDER BY created_at ASC, document_id ASC LIMIT ?"
    rows = conn.execute(sql, (*params, limit + 1)).fetchall()
    has_more = len(rows) > limit
    page_rows = rows[:limit] if has_more else rows
    items = [document_summary_shape(_row_to_document(r)) for r in page_rows]
    if not has_more or not page_rows:
        return {"items": items}
    last = page_rows[-1]
    return {"items": items, "next_cursor": encode_cursor({"created_at": last["created_at"], "id": last["document_id"]})}


def update_document(conn, document_id: str, input: dict) -> dict:
    with tx(conn):
        doc = get_document(conn, document_id)
        current_template = get_template(conn, doc["template_id"])
        if doc["status"] == "PUBLICADO" and not current_template["allow_published_edit"]:
            raise ApiError(409, "PUBLISHED_DOCUMENT_READONLY", "El documento está publicado y su plantilla no permite editar publicados.")
        if input.get("template_id") is not None and input["template_id"] != doc["template_id"]:
            if doc["status"] == "PUBLICADO":
                raise ApiError(409, "TEMPLATE_IMMUTABLE_WHEN_PUBLISHED", "No puedes cambiar la plantilla de un documento publicado.")
        next_template = get_template(conn, input["template_id"]) if input.get("template_id") and input["template_id"] != doc["template_id"] else current_template
        _assert_compatible(next_template["target_type"], doc["content_type"])
        _assert_slug_available(conn, doc["site_id"], input["slug"], document_id)
        metadata = input.get("metadata_values") if input.get("metadata_values") is not None else (doc.get("metadata_values") or {})
        contract = doc["frozen_template"]["metadata_contract"] if doc.get("frozen_template") else next_template["metadata_contract"]
        _assert_metadata(contract, metadata, False)
        blocks = normalize_blocks(input["canvas_blocks"])
        updated_at = now_iso()
        conn.execute(
            "UPDATE documents SET title=?, slug=?, template_id=?, metadata_values=?, canvas_blocks=?, updated_at=? WHERE document_id=?",
            (
                input["title"], input["slug"], next_template["template_id"],
                json.dumps(metadata, ensure_ascii=False), json.dumps(blocks, ensure_ascii=False),
                updated_at, document_id,
            ),
        )
        return get_document(conn, document_id)


def delete_document(conn, document_id: str) -> dict:
    with tx(conn):
        doc = get_document(conn, document_id)
        if doc["status"] == "PUBLICADO":
            raise ApiError(409, "PUBLISHED_DOCUMENT_DELETE_FORBIDDEN", "Archiva o cambia el estado antes de eliminar un documento publicado.")
        conn.execute("DELETE FROM documents WHERE document_id = ?", (document_id,))
        return {"deleted_document_id": document_id}


logger = logging.getLogger("cms.webhook")


def _send_deploy_hook(hook_url: str, payload: dict) -> dict:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        hook_url,
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": "cms-core-api-python/0.1.0"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return {"sent": True, "url": hook_url, "status_code": resp.status}
    except urllib.error.HTTPError as e:
        logger.warning("deploy_hook HTTP error %s for %s", e.code, hook_url)
        return {"sent": False, "url": hook_url, "status_code": e.code, "error": str(e)}
    except Exception as e:
        logger.warning("deploy_hook failed for %s: %s", hook_url, e)
        return {"sent": False, "url": hook_url, "error": str(e)}


def publish_document(conn, document_id: str, options: dict) -> dict:
    hook_info = None
    with tx(conn):
        doc = get_document(conn, document_id)
        template = get_template(conn, doc["template_id"])
        contract = doc["frozen_template"]["metadata_contract"] if doc.get("frozen_template") else template["metadata_contract"]
        if not document_has_text(doc.get("canvas_blocks", [])):
            raise ApiError(422, "DOCUMENT_WITHOUT_TEXT", "El documento no tiene contenido textual suficiente para publicarse.")
        _assert_metadata(contract, doc.get("metadata_values") or {}, True)
        review = doc.get("latest_review")
        if review:
            findings = review.get("findings", [])
            errors = [f for f in findings if f.get("severity") == "error"]
            if errors:
                raise ApiError(422, "REVIEW_HAS_ERRORS", "La revisión encontró errores bloqueantes.", {"findings": errors})
            warnings = [f for f in findings if f.get("severity") == "warning"]
            if warnings and not options.get("override_review_warnings", False):
                raise ApiError(422, "REVIEW_HAS_WARNINGS", "La revisión tiene advertencias; envía override_review_warnings=true para publicar igualmente.", {"findings": warnings})
        frozen = {
            "layout_structure": template["layout_structure"],
            "metadata_contract": template["metadata_contract"],
            "allow_published_edit": template["allow_published_edit"],
        }
        published_at = now_iso()
        conn.execute(
            "UPDATE documents SET status='PUBLICADO', frozen_template=?, published_at=?, updated_at=? WHERE document_id=?",
            (json.dumps(frozen, ensure_ascii=False), published_at, published_at, document_id),
        )

        site = conn.execute("SELECT site_id, site_key, name, domain, deploy_hook_url, is_active FROM sites WHERE site_id = ?", (doc["site_id"],)).fetchone()
        result = {"document_id": document_id, "status": "PUBLICADO", "published_at": published_at, "frozen_template": frozen}
        if site and site["deploy_hook_url"]:
            hook_info = {
                "url": site["deploy_hook_url"],
                "payload": {
                    "event": "document.published",
                    "site": {
                        "site_id": site["site_id"],
                        "site_key": site["site_key"],
                        "name": site["name"],
                        **({"domain": site["domain"]} if site["domain"] else {}),
                    },
                    "document": {
                        "document_id": document_id,
                        "slug": doc["slug"],
                        "title": doc["title"],
                        "content_type": doc["content_type"],
                        "status": "PUBLICADO",
                        "published_at": published_at,
                        "updated_at": published_at,
                    },
                    "landing": _to_public_landing({**doc, "status": "PUBLICADO", "published_at": published_at, "updated_at": published_at, "frozen_template": frozen}),
                },
            }

    if hook_info:
        result["deploy_hook"] = _send_deploy_hook(hook_info["url"], hook_info["payload"])
    return result


def _assert_active_site(conn, site_key: str):
    row = conn.execute("SELECT site_id FROM sites WHERE site_key = ? COLLATE NOCASE AND is_active = 1", (site_key,)).fetchone()
    if not row:
        raise ApiError(404, "SITE_NOT_FOUND", f'No hay un sitio activo con la clave "{site_key}".')


def _to_public_landing(doc: dict) -> dict:
    layout = doc.get("frozen_template")
    if not layout or not doc.get("published_at"):
        raise ApiError(404, "LANDING_NOT_FOUND", "No hay una landing publicada con ese slug.")
    blocks = sorted(doc.get("canvas_blocks", []), key=lambda b: b.get("order_index", 0))
    return {
        "slug": doc["slug"],
        "title": doc["title"],
        "content_type": doc["content_type"],
        "layout": layout,
        "metadata": doc.get("metadata_values") or {},
        "blocks": blocks,
        "published_at": doc["published_at"],
        "updated_at": doc["updated_at"],
    }


def get_published_landing(conn, site_key: str, slug: str) -> dict:
    _assert_active_site(conn, site_key)
    row = conn.execute(
        """SELECT d.* FROM documents d
           JOIN sites s ON s.site_id = d.site_id
           WHERE s.site_key = ? COLLATE NOCASE AND s.is_active = 1
             AND d.slug = ? AND d.status = 'PUBLICADO'""",
        (site_key, slug),
    ).fetchone()
    if not row:
        raise ApiError(404, "LANDING_NOT_FOUND", f'No hay una landing publicada con el slug "{slug}".')
    return _to_public_landing(_row_to_document(row))


def list_published_landings(conn, site_key: str, query: dict) -> dict:
    _assert_active_site(conn, site_key)
    params = [site_key]
    cursor_clause = ""
    if query.get("cursor"):
        cursor = decode_cursor(query["cursor"])
        cursor_clause = "AND (d.published_at > ? OR (d.published_at = ? AND d.document_id > ?))"
        params.extend([cursor["created_at"], cursor["created_at"], cursor["id"]])
    limit = query["limit"]
    rows = conn.execute(
        f"""SELECT d.* FROM documents d
            JOIN sites s ON s.site_id = d.site_id
            WHERE s.site_key = ? COLLATE NOCASE AND s.is_active = 1
              AND d.status = 'PUBLICADO' {cursor_clause}
            ORDER BY d.published_at ASC, d.document_id ASC
            LIMIT ?""",
        (*params, limit + 1),
    ).fetchall()
    has_more = len(rows) > limit
    page_rows = rows[:limit] if has_more else rows
    items = []
    for r in page_rows:
        landing = _to_public_landing(_row_to_document(r))
        items.append({
            "slug": landing["slug"],
            "title": landing["title"],
            "content_type": landing["content_type"],
            "published_at": landing["published_at"],
            "updated_at": landing["updated_at"],
        })
    if not has_more or not page_rows:
        return {"items": items}
    last = page_rows[-1]
    return {"items": items, "next_cursor": encode_cursor({"created_at": last["published_at"], "id": last["document_id"]})}

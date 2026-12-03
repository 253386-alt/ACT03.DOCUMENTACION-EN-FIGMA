import hashlib
import json
import secrets

from app.db import tx, parse_json
from app.domain.enums import API_KEY_SCOPES
from app.errors import ApiError
from app.ids import uuidv7
from app.lib.cursor import decode_cursor, encode_cursor
from app.time_utils import now_iso


def _row_to_site(row) -> dict:
    site = {
        "site_id": row["site_id"],
        "site_key": row["site_key"],
        "name": row["name"],
        "theme": parse_json(row["theme"], {}),
        "is_active": bool(row["is_active"]),
        "created_at": row["created_at"],
    }
    if row["domain"] is not None:
        site["domain"] = row["domain"]
    if row["deploy_hook_url"] is not None:
        site["deploy_hook_url"] = row["deploy_hook_url"]
    return site


def _api_key_to_info(row) -> dict:
    info = {
        "key_id": row["key_id"],
        "site_id": row["site_id"],
        "name": row["name"],
        "prefix": row["prefix"],
        "scopes": json.loads(row["scopes"]),
        "created_at": row["created_at"],
    }
    if row["last_used_at"] is not None:
        info["last_used_at"] = row["last_used_at"]
    if row["revoked_at"] is not None:
        info["revoked_at"] = row["revoked_at"]
    return info


def _hash_key(api_key: str) -> str:
    return hashlib.sha256(api_key.encode("utf-8")).hexdigest()


def get_site_row(conn, site_id: str):
    return conn.execute("SELECT * FROM sites WHERE site_id = ?", (site_id,)).fetchone()


def get_site(conn, site_id: str) -> dict:
    row = get_site_row(conn, site_id)
    if not row:
        raise ApiError(404, "SITE_NOT_FOUND", f"No existe el sitio {site_id}.")
    return _row_to_site(row)


def get_site_by_key(conn, site_key: str) -> dict:
    row = conn.execute("SELECT * FROM sites WHERE site_key = ? COLLATE NOCASE", (site_key,)).fetchone()
    if not row:
        raise ApiError(404, "SITE_NOT_FOUND", f'No existe el sitio "{site_key}".')
    return _row_to_site(row)


def create_site(conn, input: dict) -> dict:
    with tx(conn):
        if conn.execute("SELECT site_id FROM sites WHERE site_key = ? COLLATE NOCASE", (input["site_key"],)).fetchone():
            raise ApiError(409, "SITE_KEY_ALREADY_EXISTS", f'Ya existe el sitio "{input["site_key"]}".')
        domain = input.get("domain")
        if domain is not None and conn.execute("SELECT site_id FROM sites WHERE domain = ? COLLATE NOCASE", (domain,)).fetchone():
            raise ApiError(409, "SITE_DOMAIN_ALREADY_EXISTS", f"El dominio {domain} ya está en uso.")
        site = {
            "site_id": uuidv7(),
            "site_key": input["site_key"],
            "name": input["name"],
            "theme": input.get("theme") or {},
            "is_active": True,
            "created_at": now_iso(),
        }
        if domain is not None:
            site["domain"] = domain
        if input.get("deploy_hook_url") is not None:
            site["deploy_hook_url"] = input["deploy_hook_url"]
        conn.execute(
            "INSERT INTO sites (site_id, site_key, name, domain, theme, deploy_hook_url, is_active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
            (
                site["site_id"],
                site["site_key"],
                site["name"],
                site.get("domain"),
                json.dumps(site["theme"], ensure_ascii=False),
                site.get("deploy_hook_url"),
                site["created_at"],
            ),
        )
        return site


def list_sites(conn, query: dict) -> dict:
    params = []
    cursor_clause = ""
    if query.get("cursor"):
        cursor = decode_cursor(query["cursor"])
        cursor_clause = "WHERE created_at > ? OR (created_at = ? AND site_id > ?)"
        params.extend([cursor["created_at"], cursor["created_at"], cursor["id"]])
    limit = query["limit"]
    rows = conn.execute(
        f"SELECT * FROM sites {cursor_clause} ORDER BY created_at ASC, site_id ASC LIMIT ?",
        (*params, limit + 1),
    ).fetchall()
    has_more = len(rows) > limit
    page_rows = rows[:limit] if has_more else rows
    items = [_row_to_site(r) for r in page_rows]
    if not has_more or not page_rows:
        return {"items": items}
    last = page_rows[-1]
    return {"items": items, "next_cursor": encode_cursor({"created_at": last["created_at"], "id": last["site_id"]})}


def update_site(conn, site_id: str, input: dict) -> dict:
    with tx(conn):
        row = get_site_row(conn, site_id)
        if not row:
            raise ApiError(404, "SITE_NOT_FOUND", f"No existe el sitio {site_id}.")
        if "domain" in input and input["domain"] is not None:
            domain = input["domain"]
            if row["domain"] is None or domain.lower() != row["domain"].lower():
                dup = conn.execute(
                    "SELECT site_id FROM sites WHERE domain = ? COLLATE NOCASE AND site_id <> ?",
                    (domain, site_id),
                ).fetchone()
                if dup:
                    raise ApiError(409, "SITE_DOMAIN_ALREADY_EXISTS", f"El dominio {domain} ya está en uso.")
        updates = []
        params = []
        for field in ["name", "domain", "deploy_hook_url"]:
            if field in input:
                updates.append(f"{field} = ?")
                params.append(input[field])
        if "theme" in input:
            updates.append("theme = ?")
            params.append(json.dumps(input["theme"], ensure_ascii=False))
        if "is_active" in input:
            updates.append("is_active = ?")
            params.append(1 if input["is_active"] else 0)
        if updates:
            conn.execute(f"UPDATE sites SET {', '.join(updates)} WHERE site_id = ?", (*params, site_id))
        return get_site(conn, site_id)


def create_api_key(conn, input: dict) -> dict:
    if input.get("site_id") is not None:
        get_site(conn, input["site_id"])
    # base64url-like token
    api_key = "cms_" + secrets.token_urlsafe(24)
    now = now_iso()
    row = {
        "key_id": uuidv7(),
        "site_id": input.get("site_id"),
        "name": input["name"],
        "prefix": api_key[:12],
        "key_hash": _hash_key(api_key),
        "scopes": json.dumps(input["scopes"]),
        "created_at": now,
        "last_used_at": None,
        "revoked_at": None,
    }
    conn.execute(
        "INSERT INTO api_keys (key_id, site_id, name, prefix, key_hash, scopes, created_at, last_used_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)",
        (row["key_id"], row["site_id"], row["name"], row["prefix"], row["key_hash"], row["scopes"], row["created_at"]),
    )
    conn.commit()
    info = _api_key_to_info(type("R", (), row)()) if False else None
    # simpler: build info dict
    info = {
        "key_id": row["key_id"],
        "site_id": row["site_id"],
        "name": row["name"],
        "prefix": row["prefix"],
        "scopes": input["scopes"],
        "created_at": row["created_at"],
        "api_key": api_key,
    }
    return info


def list_api_keys(conn, site_id: str) -> list[dict]:
    get_site(conn, site_id)
    rows = conn.execute("SELECT * FROM api_keys WHERE site_id = ? ORDER BY created_at ASC, key_id ASC", (site_id,)).fetchall()
    return [_api_key_to_info(r) for r in rows]


def revoke_api_key(conn, site_id: str, key_id: str) -> dict:
    get_site(conn, site_id)
    row = conn.execute("SELECT * FROM api_keys WHERE site_id = ? AND key_id = ?", (site_id, key_id)).fetchone()
    if not row:
        raise ApiError(404, "API_KEY_NOT_FOUND", f"No existe la clave {key_id} para este sitio.")
    if row["revoked_at"] is None:
        revoked_at = now_iso()
        conn.execute("UPDATE api_keys SET revoked_at = ? WHERE key_id = ?", (revoked_at, key_id))
        conn.commit()
        row = conn.execute("SELECT * FROM api_keys WHERE key_id = ?", (key_id,)).fetchone()
    return _api_key_to_info(row)


def find_api_key(conn, api_key: str):
    row = conn.execute("SELECT * FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL", (_hash_key(api_key),)).fetchone()
    if not row:
        return None
    conn.execute("UPDATE api_keys SET last_used_at = ? WHERE key_id = ?", (now_iso(), row["key_id"]))
    conn.commit()
    return {"key_id": row["key_id"], "site_id": row["site_id"], "scopes": json.loads(row["scopes"])}

import hashlib
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware

from app.auth import assert_site_access, authenticate, require_admin, require_scope, resolve_site_filter
from app.config import load_config
from app.db import DEFAULT_SITE_KEY, connect, init_db
from app.errors import ApiError, register_error_handling
from app.lib.stable_json import stable_stringify
from app.schemas import (
    CreateApiKey, CreateDocument, CreateSite, CreateTemplate, DeleteTemplate,
    PublishDocument, UpdateDocument, UpdateSite, UpdateTemplate,
)
from app.services.documents import (
    create_document, delete_document, document_detail_shape, get_document,
    get_published_landing, list_documents, list_published_landings, publish_document, update_document,
)
from app.services.sites import (
    create_api_key, create_site, get_site, list_api_keys, list_sites, revoke_api_key, update_site,
)
from app.services.templates import (
    create_template, delete_template, get_template, list_templates,
    template_create_shape, template_list_shape, template_update_shape, update_template,
)
from app.time_utils import now_iso

API_PREFIX = "/api/v1"


@asynccontextmanager
async def lifespan(app: FastAPI):
    config = load_config()
    conn = connect(config.database_path)
    init_db(conn)
    app.state.config = config
    app.state.db = conn
    app.state.default_site_id = conn.execute("SELECT site_id FROM sites WHERE site_key = ?", (DEFAULT_SITE_KEY,)).fetchone()["site_id"]
    yield
    conn.close()


app = FastAPI(title="cms-core-api-python", version="0.1.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
register_error_handling(app)


@app.middleware("http")
async def add_request_id(request: Request, call_next):
    request.state.request_id = request.headers.get("x-request-id") or hashlib.sha1(f"{now_iso()}-{id(request)}".encode()).hexdigest()[:16]
    response = await call_next(request)
    response.headers["x-request-id"] = request.state.request_id
    return response


async def auth_dep(request: Request):
    await authenticate(request, request.app.state.config, request.app.state.db)


def etag_response(request: Request, payload):
    etag = '"' + hashlib.sha256(stable_stringify(payload).encode("utf-8")).digest().hex()[:32] + '"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"etag": etag, "cache-control": "public, max-age=60, stale-while-revalidate=300"})
    return Response(
        content=stable_stringify(payload),
        media_type="application/json",
        headers={"etag": etag, "cache-control": "public, max-age=60, stale-while-revalidate=300"},
    )


@app.get("/health")
@app.get(f"{API_PREFIX}/health")
async def health(request: Request):
    row = request.app.state.db.execute("SELECT 1 AS ok").fetchone()
    return {
        "status": "ok" if row["ok"] == 1 else "degraded",
        "service": "cms-core-api",
        "version": "0.1.0",
        "time": now_iso(),
        "database": request.app.state.config.database_path,
    }


@app.get("/")
async def root(request: Request):
    config = request.app.state.config
    return {
        "service": "cms-core-api",
        "version": "0.1.0",
        "docs": {
            "health": ["/health", f"{API_PREFIX}/health"],
            "sites": {
                "list": f"GET {API_PREFIX}/sites",
                "create": f"POST {API_PREFIX}/sites",
                "detail": f"GET {API_PREFIX}/sites/:site_id",
                "update": f"PATCH {API_PREFIX}/sites/:site_id",
                "keys": f"GET|POST {API_PREFIX}/sites/:site_id/keys",
                "revokeKey": f"DELETE {API_PREFIX}/sites/:site_id/keys/:key_id",
            },
            "templates": {
                "list": f"GET {API_PREFIX}/templates",
                "create": f"POST {API_PREFIX}/templates",
                "detail": f"GET {API_PREFIX}/templates/:template_id",
                "update": f"PATCH {API_PREFIX}/templates/:template_id",
                "remove": f"DELETE {API_PREFIX}/templates/:template_id",
            },
            "documents": {
                "list": f"GET {API_PREFIX}/documents",
                "create": f"POST {API_PREFIX}/documents",
                "detail": f"GET {API_PREFIX}/documents/:document_id",
                "update": f"PATCH {API_PREFIX}/documents/:document_id",
                "remove": f"DELETE {API_PREFIX}/documents/:document_id",
                "publish": f"POST {API_PREFIX}/documents/:document_id/publish",
            },
            "public": {
                "list": f"GET {API_PREFIX}/public/sites/:site_key/landings",
                "detail": f"GET {API_PREFIX}/public/sites/:site_key/landings/:slug",
                "legacyDefaultSite": f"GET {API_PREFIX}/public/landings/:slug",
            },
        },
        "auth": "x-api-key o Authorization: Bearer" if config.api_key else "abierta (CMS_API_KEY vacío)",
    }


# ----------------------------- Sites -----------------------------
@app.get(f"{API_PREFIX}/sites", dependencies=[Depends(auth_dep)])
async def sites_list(request: Request, cursor: str | None = None, limit: int = Query(20, ge=1, le=100)):
    require_admin(request)
    return list_sites(request.app.state.db, {"cursor": cursor, "limit": limit})


@app.post(f"{API_PREFIX}/sites", status_code=201, dependencies=[Depends(auth_dep)])
async def sites_create(request: Request, body: CreateSite):
    require_admin(request)
    return create_site(request.app.state.db, body.model_dump(exclude_unset=True))


@app.get(f"{API_PREFIX}/sites/{{site_id}}", dependencies=[Depends(auth_dep)])
async def sites_get(request: Request, site_id: str):
    require_admin(request)
    return get_site(request.app.state.db, site_id)


@app.patch(f"{API_PREFIX}/sites/{{site_id}}", dependencies=[Depends(auth_dep)])
async def sites_update(request: Request, site_id: str, body: UpdateSite):
    require_admin(request)
    # include explicit nulls set by user
    data = {k: getattr(body, k) for k in body.model_fields_set}
    return update_site(request.app.state.db, site_id, data)


@app.get(f"{API_PREFIX}/sites/{{site_id}}/keys", dependencies=[Depends(auth_dep)])
async def sites_keys_list(request: Request, site_id: str):
    require_admin(request)
    return {"items": list_api_keys(request.app.state.db, site_id)}


@app.post(f"{API_PREFIX}/sites/{{site_id}}/keys", status_code=201, dependencies=[Depends(auth_dep)])
async def sites_keys_create(request: Request, site_id: str, body: CreateApiKey):
    require_admin(request)
    return create_api_key(request.app.state.db, {"site_id": site_id, **body.model_dump()})


@app.delete(f"{API_PREFIX}/sites/{{site_id}}/keys/{{key_id}}", dependencies=[Depends(auth_dep)])
async def sites_keys_revoke(request: Request, site_id: str, key_id: str):
    require_admin(request)
    return revoke_api_key(request.app.state.db, site_id, key_id)


# --------------------------- Templates ---------------------------
@app.get(f"{API_PREFIX}/templates", dependencies=[Depends(auth_dep)])
async def templates_list(request: Request, target_type: str | None = None, cursor: str | None = None, limit: int = Query(20, ge=1, le=100)):
    require_admin(request)
    return list_templates(request.app.state.db, {"target_type": target_type, "cursor": cursor, "limit": limit})


@app.post(f"{API_PREFIX}/templates", status_code=201, dependencies=[Depends(auth_dep)])
async def templates_create(request: Request, body: CreateTemplate):
    require_admin(request)
    created = create_template(request.app.state.db, body.model_dump())
    return template_create_shape(created)


@app.get(f"{API_PREFIX}/templates/{{template_id}}", dependencies=[Depends(auth_dep)])
async def templates_get(request: Request, template_id: str):
    require_admin(request)
    return template_list_shape(get_template(request.app.state.db, template_id))


@app.patch(f"{API_PREFIX}/templates/{{template_id}}", dependencies=[Depends(auth_dep)])
async def templates_update(request: Request, template_id: str, body: UpdateTemplate):
    require_admin(request)
    data = body.model_dump(exclude_unset=True)
    return template_update_shape(update_template(request.app.state.db, template_id, data))


@app.delete(f"{API_PREFIX}/templates/{{template_id}}", dependencies=[Depends(auth_dep)])
async def templates_delete(request: Request, template_id: str, body: DeleteTemplate | None = None):
    require_admin(request)
    payload = body.model_dump() if body else {}
    return delete_template(request.app.state.db, template_id, payload.get("fallback_template_id"))


# --------------------------- Documents ---------------------------
@app.get(f"{API_PREFIX}/documents", dependencies=[Depends(auth_dep)])
async def documents_list(
    request: Request,
    site_id: str | None = None,
    status: str | None = None,
    content_type: str | None = None,
    template_id: str | None = None,
    cursor: str | None = None,
    limit: int = Query(20, ge=1, le=100),
):
    require_scope(request, "read")
    resolved_site = resolve_site_filter(request, site_id)
    return list_documents(request.app.state.db, {
        "site_id": resolved_site, "status": status, "content_type": content_type,
        "template_id": template_id, "cursor": cursor, "limit": limit,
    })


@app.post(f"{API_PREFIX}/documents", status_code=201, dependencies=[Depends(auth_dep)])
async def documents_create(request: Request, body: CreateDocument):
    require_scope(request, "write")
    data = body.model_dump()
    site_id = resolve_site_filter(request, data.get("site_id")) or request.app.state.default_site_id
    data["site_id"] = site_id
    created = create_document(request.app.state.db, data)
    return document_detail_shape(created)


@app.get(f"{API_PREFIX}/documents/{{document_id}}", dependencies=[Depends(auth_dep)])
async def documents_get(request: Request, document_id: str):
    require_scope(request, "read")
    doc = get_document(request.app.state.db, document_id)
    assert_site_access(request, doc["site_id"])
    return document_detail_shape(doc)


@app.patch(f"{API_PREFIX}/documents/{{document_id}}", dependencies=[Depends(auth_dep)])
async def documents_update(request: Request, document_id: str, body: UpdateDocument):
    require_scope(request, "write")
    doc = get_document(request.app.state.db, document_id)
    assert_site_access(request, doc["site_id"])
    return document_detail_shape(update_document(request.app.state.db, document_id, body.model_dump()))


@app.delete(f"{API_PREFIX}/documents/{{document_id}}", dependencies=[Depends(auth_dep)])
async def documents_delete(request: Request, document_id: str):
    require_scope(request, "write")
    doc = get_document(request.app.state.db, document_id)
    assert_site_access(request, doc["site_id"])
    return delete_document(request.app.state.db, document_id)


@app.post(f"{API_PREFIX}/documents/{{document_id}}/publish", dependencies=[Depends(auth_dep)])
async def documents_publish(request: Request, document_id: str, body: PublishDocument | None = None):
    require_scope(request, "publish")
    doc = get_document(request.app.state.db, document_id)
    assert_site_access(request, doc["site_id"])
    payload = body.model_dump() if body else {"override_review_warnings": False}
    return publish_document(request.app.state.db, document_id, payload)


# ----------------------------- Public -----------------------------
@app.get(f"{API_PREFIX}/public/sites/{{site_key}}/landings")
async def public_list(request: Request, site_key: str, cursor: str | None = None, limit: int = Query(50, ge=1, le=100)):
    return etag_response(request, list_published_landings(request.app.state.db, site_key, {"cursor": cursor, "limit": limit}))


@app.get(f"{API_PREFIX}/public/sites/{{site_key}}/landings/{{slug}}")
async def public_get(request: Request, site_key: str, slug: str):
    return etag_response(request, get_published_landing(request.app.state.db, site_key, slug))


@app.get(f"{API_PREFIX}/public/landings")
async def public_list_legacy(request: Request, cursor: str | None = None, limit: int = Query(50, ge=1, le=100)):
    return etag_response(request, list_published_landings(request.app.state.db, DEFAULT_SITE_KEY, {"cursor": cursor, "limit": limit}))


@app.get(f"{API_PREFIX}/public/landings/{{slug}}")
async def public_get_legacy(request: Request, slug: str):
    return etag_response(request, get_published_landing(request.app.state.db, DEFAULT_SITE_KEY, slug))


if __name__ == "__main__":
    import uvicorn
    config = load_config()
    uvicorn.run("app.main:app", host=config.host, port=config.port, reload=False)

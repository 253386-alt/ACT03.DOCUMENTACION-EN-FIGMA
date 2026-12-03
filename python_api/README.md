# cms-core-api (Python)

Implementación en **Python/FastAPI** de la API del CMS, conectada a la misma base de datos SQLite del proyecto (`data/cms.db`).

## Requisitos

- Python 3.13+
- [uv](https://docs.astral.sh/uv/) (recomendado) o `pip`

## Instalación

Desde `python_api/`:

```bash
uv venv .venv --python 3.13
uv pip install -r requirements.txt
```

## Ejecución

Desde `python_api/`:

```bash
# usa ../data/cms.db por defecto
.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Variables de entorno:

- `HOST` (default `127.0.0.1`)
- `PORT` (default `8000`)
- `DATABASE_PATH` (default `../data/cms.db` relativo a `python_api/app`)
- `CMS_API_KEY` (si está vacío, la API queda abierta como en modo local)
- `LOG_LEVEL`

## Endpoints implementados

- `GET /health`, `GET /api/v1/health`
- `GET /`
- Sitios: `GET/POST /api/v1/sites`, `GET/PATCH /api/v1/sites/:site_id`
- API keys por sitio: `GET/POST /api/v1/sites/:site_id/keys`, `DELETE /api/v1/sites/:site_id/keys/:key_id`
- Plantillas: `GET/POST /api/v1/templates`, `GET/PATCH/DELETE /api/v1/templates/:template_id`
- Documentos: `GET/POST /api/v1/documents`, `GET/PATCH/DELETE /api/v1/documents/:document_id`
- Publicación: `POST /api/v1/documents/:document_id/publish`
- Público: `GET /api/v1/public/sites/:site_key/landings`, `GET /api/v1/public/sites/:site_key/landings/:slug`, compatibilidad `GET /api/v1/public/landings[/:slug]`

## Notas

- Comparte el mismo esquema/DB SQLite que la API TypeScript existente, por lo que ambas pueden operar sobre los mismos datos.
- La validación y errores siguen el contrato del CMS (`VALIDATION_ERROR`, códigos de negocio, paginación por cursor, ETag en endpoints públicos).

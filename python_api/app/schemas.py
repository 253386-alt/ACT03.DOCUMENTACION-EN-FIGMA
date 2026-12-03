import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.domain.enums import (
    API_KEY_SCOPES, BLOCK_TYPES, CONTENT_TYPES, DOCUMENT_STATUSES, EXPECTED_TYPES, TARGET_TYPES,
)
from app.ids import is_uuid_v7

SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
DOMAIN_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$")


def _check_uuid(v: str) -> str:
    if not is_uuid_v7(v):
        raise ValueError("Debe ser un UUIDv7 de 36 caracteres con versión 7.")
    return v


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MetadataRule(StrictModel):
    field_key: str = Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_]*$")
    expected_type: Literal["STRING", "INT", "FLOAT", "BOOLEAN", "DATE", "URL", "JSON"]
    is_required: bool


class CreateTemplate(StrictModel):
    name: str = Field(min_length=3, max_length=120)
    target_type: Literal["LANDING_CV", "DEV_BLOG", "DEV_PROFILE", "GENERIC"]
    is_default: bool
    allow_published_edit: bool
    metadata_contract: list[MetadataRule] = Field(max_length=50)
    layout_structure: dict[str, Any]

    @field_validator("name")
    @classmethod
    def trim_name(cls, v):
        v = v.strip()
        if len(v) < 3:
            raise ValueError("String should have at least 3 characters")
        return v


class UpdateTemplate(StrictModel):
    name: str | None = Field(default=None, min_length=3, max_length=120)
    target_type: Literal["LANDING_CV", "DEV_BLOG", "DEV_PROFILE", "GENERIC"] | None = None
    is_default: bool | None = None
    allow_published_edit: bool | None = None
    metadata_contract: list[MetadataRule] | None = Field(default=None, max_length=50)
    layout_structure: dict[str, Any] | None = None

    @field_validator("name")
    @classmethod
    def trim_name(cls, v):
        if v is None:
            return v
        v = v.strip()
        if len(v) < 3:
            raise ValueError("String should have at least 3 characters")
        return v

    @model_validator(mode="after")
    def at_least_one(self):
        if not self.model_dump(exclude_none=True):
            raise ValueError("Debes enviar al menos un campo a actualizar.")
        return self


class DeleteTemplate(StrictModel):
    fallback_template_id: str | None = None

    @field_validator("fallback_template_id")
    @classmethod
    def check_uuid(cls, v):
        return _check_uuid(v) if v is not None else v


class BlockInput(StrictModel):
    block_id: str | None = None
    block_type: Literal["HEADING", "PARAGRAPH", "CODE", "IMAGE", "QUOTE", "LIST", "DIVIDER", "VISUAL_SECTION", "EMBED"]
    order_index: int = Field(gt=0)
    content_payload: dict[str, Any]
    style_config: dict[str, Any] | None = None

    @field_validator("block_id")
    @classmethod
    def check_uuid(cls, v):
        return _check_uuid(v) if v is not None else v


class CreateDocument(StrictModel):
    site_id: str | None = None
    title: str = Field(min_length=5, max_length=200)
    slug: str = Field(max_length=200)
    content_type: Literal["LANDING_PAGE", "DEV_BLOG", "PROFILE"]
    template_id: str
    metadata_values: dict[str, Any] | None = None
    canvas_blocks: list[BlockInput] = Field(max_length=500)

    @field_validator("title")
    @classmethod
    def trim_title(cls, v):
        v = v.strip()
        if len(v) < 5:
            raise ValueError("String should have at least 5 characters")
        return v

    @field_validator("slug")
    @classmethod
    def check_slug(cls, v):
        if not SLUG_RE.match(v):
            raise ValueError("slug debe cumplir ^[a-z0-9]+(?:-[a-z0-9]+)*$.")
        return v

    @field_validator("site_id", "template_id")
    @classmethod
    def check_uuid(cls, v):
        return _check_uuid(v) if v is not None else v


class UpdateDocument(StrictModel):
    title: str = Field(min_length=5, max_length=200)
    slug: str = Field(max_length=200)
    template_id: str | None = None
    metadata_values: dict[str, Any] | None = None
    canvas_blocks: list[BlockInput] = Field(max_length=500)

    @field_validator("title")
    @classmethod
    def trim_title(cls, v):
        v = v.strip()
        if len(v) < 5:
            raise ValueError("String should have at least 5 characters")
        return v

    @field_validator("slug")
    @classmethod
    def check_slug(cls, v):
        if not SLUG_RE.match(v):
            raise ValueError("slug debe cumplir ^[a-z0-9]+(?:-[a-z0-9]+)*$.")
        return v

    @field_validator("template_id")
    @classmethod
    def check_uuid(cls, v):
        return _check_uuid(v) if v is not None else v


class PublishDocument(StrictModel):
    override_review_warnings: bool = False


class CreateSite(StrictModel):
    site_key: str = Field(min_length=2, max_length=64)
    name: str = Field(min_length=2, max_length=120)
    domain: str | None = Field(default=None, max_length=253)
    theme: dict[str, Any] | None = None
    deploy_hook_url: str | None = Field(default=None, max_length=500)

    @field_validator("site_key")
    @classmethod
    def check_key(cls, v):
        if not SLUG_RE.match(v):
            raise ValueError("site_key debe cumplir ^[a-z0-9]+(?:-[a-z0-9]+)*$.")
        return v

    @field_validator("name")
    @classmethod
    def trim_name(cls, v):
        v = v.strip()
        if len(v) < 2:
            raise ValueError("String should have at least 2 characters")
        return v

    @field_validator("domain")
    @classmethod
    def check_domain(cls, v):
        if v is None:
            return v
        if not DOMAIN_RE.match(v):
            raise ValueError("domain debe ser un hostname, ej. www.micliente.com.")
        return v

    @field_validator("deploy_hook_url")
    @classmethod
    def check_url(cls, v):
        if v is None:
            return v
        if not (v.startswith("http://") or v.startswith("https://")):
            raise ValueError("deploy_hook_url debe ser una URL válida.")
        return v


class UpdateSite(StrictModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    domain: str | None = Field(default=None, max_length=253)
    theme: dict[str, Any] | None = None
    deploy_hook_url: str | None = Field(default=None, max_length=500)
    is_active: bool | None = None

    @field_validator("name")
    @classmethod
    def trim_name(cls, v):
        if v is None:
            return v
        v = v.strip()
        if len(v) < 2:
            raise ValueError("String should have at least 2 characters")
        return v

    @field_validator("domain")
    @classmethod
    def check_domain(cls, v):
        if v is None:
            return v
        if not DOMAIN_RE.match(v):
            raise ValueError("domain debe ser un hostname, ej. www.micliente.com.")
        return v

    @model_validator(mode="after")
    def at_least_one(self):
        # allow explicit nulls for domain/deploy_hook_url/is_active? model_dump(exclude_none) drops nulls;
        # but user may send domain:null. We should check __pydantic_fields_set__.
        if not self.model_fields_set:
            raise ValueError("Debes enviar al menos un campo a actualizar.")
        return self


class CreateApiKey(StrictModel):
    name: str = Field(min_length=3, max_length=120)
    scopes: list[Literal["read", "write", "publish"]] = Field(min_length=1, max_length=3)

    @field_validator("name")
    @classmethod
    def trim_name(cls, v):
        v = v.strip()
        if len(v) < 3:
            raise ValueError("String should have at least 3 characters")
        return v

    @field_validator("scopes")
    @classmethod
    def unique_scopes(cls, v):
        if len(set(v)) != len(v):
            raise ValueError("Los scopes no pueden repetirse.")
        return v

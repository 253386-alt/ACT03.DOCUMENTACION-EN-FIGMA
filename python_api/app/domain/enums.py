TARGET_TYPES = ["LANDING_CV", "DEV_BLOG", "DEV_PROFILE", "GENERIC"]
CONTENT_TYPES = ["LANDING_PAGE", "DEV_BLOG", "PROFILE"]
DOCUMENT_STATUSES = ["BORRADOR", "EN_REVISION", "PUBLICADO", "ARCHIVADO"]
BLOCK_TYPES = ["HEADING", "PARAGRAPH", "CODE", "IMAGE", "QUOTE", "LIST", "DIVIDER", "VISUAL_SECTION", "EMBED"]
EXPECTED_TYPES = ["STRING", "INT", "FLOAT", "BOOLEAN", "DATE", "URL", "JSON"]
FINDING_SEVERITIES = ["error", "warning", "info"]
API_KEY_SCOPES = ["read", "write", "publish"]

CONTENT_TYPE_COMPATIBILITY = {
    "LANDING_CV": ["LANDING_PAGE"],
    "DEV_BLOG": ["DEV_BLOG"],
    "DEV_PROFILE": ["PROFILE"],
    "GENERIC": ["LANDING_PAGE", "DEV_BLOG", "PROFILE"],
}


def is_content_type_compatible(target_type: str, content_type: str) -> bool:
    return content_type in CONTENT_TYPE_COMPATIBILITY.get(target_type, [])

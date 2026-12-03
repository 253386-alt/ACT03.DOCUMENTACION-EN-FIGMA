import os
from dataclasses import dataclass


@dataclass
class Config:
    host: str
    port: int
    database_path: str
    log_level: str
    api_key: str


def load_config() -> Config:
    return Config(
        host=os.getenv("HOST", "127.0.0.1"),
        port=int(os.getenv("PORT", "8000")),
        database_path=os.getenv("DATABASE_PATH", os.path.join(os.path.dirname(__file__), "..", "..", "data", "cms.db")),
        log_level=os.getenv("LOG_LEVEL", "info"),
        api_key=os.getenv("CMS_API_KEY", ""),
    )

"""ASGI entry point: Decis HTTP layer with the Chinese Decision kernel injected."""

from decis.app import create_app
from decis.config import load_settings
from decis.scheduler import InProcessScheduler

from .engine import ChineseDecisionEngine

settings = load_settings()
settings.check_safe_to_serve()

app = create_app(
    settings,
    scheduler=InProcessScheduler(
        ChineseDecisionEngine(),
        settings=settings,
        request_timeout_ms=settings.request_timeout_ms,
    ),
)

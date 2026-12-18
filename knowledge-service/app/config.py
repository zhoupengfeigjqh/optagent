"""knowledge-service 配置：全部来自 `KB_*` 环境变量，均有默认值，无默认密钥。

约定：
- 本地裸跑（uvicorn）：默认连 127.0.0.1:19530；
- 容器部署：compose 注入 `KB_MILVUS_URI=http://milvus:19530`，其余用缺省值即可；
- 空字符串一律按「未配置」处理（回落默认值）。
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

MILVUS_DEFAULT_TOKEN = "root:Milvus"

#: knowledge-service 目录（app/ 的上一级）：.env / .env.local 与 models/ 都以它为基准
PROJECT_DIR = Path(__file__).resolve().parent.parent

#: 本模块从 .env 注入过的变量（名 -> 值）：只允许 .env.local 覆盖这些值，真实环境变量永远优先
_INJECTED: dict[str, str] = {}


def _load_env_file(path: Path) -> list[str]:
    """把 `KEY=VALUE` 注入 os.environ；空值 / 注释 / 无等号行忽略；不覆盖真实环境变量。"""
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError:
        return []
    loaded: list[str] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if line == "" or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip().strip().strip('"').strip("'")
        value = value.strip().strip('"').strip("'")
        if key == "" or value == "":
            continue
        current = os.environ.get(key)
        if current not in (None, ""):
            # 真实环境变量（compose / 命令行）优先；仅允许后加载文件覆盖本模块先注入的值
            if _INJECTED.get(key) != current:
                continue
        os.environ[key] = value
        _INJECTED[key] = value
        loaded.append(key)
    return loaded


def load_project_env_files(root: Path | None = None) -> list[str]:
    """按 `.env` → `.env.local` 顺序加载项目目录环境文件（后者覆盖前者）。

    本地 `python -m app.main` 靠它读取配置；容器内 compose 已注入真实环境变量，不会被文件覆盖。
    """
    base = root or PROJECT_DIR
    loaded: list[str] = []
    for name in (".env", ".env.local"):
        loaded.extend(_load_env_file(base / name))
    return loaded


# 模块导入时加载一次（Settings.from_env() 之前生效）；与仓库其它 Python 服务（fresh-service）同一约定
load_project_env_files()


def _env_str(name: str, default: str) -> str:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip() or default


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name, "").strip()
    if raw == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name, "").strip().lower()
    if raw == "":
        return default
    return raw in ("1", "true", "yes", "on")


@dataclass(frozen=True)
class Settings:
    host: str = "0.0.0.0"
    port: int = 8000
    milvus_uri: str = "http://127.0.0.1:19530"
    milvus_token: str = MILVUS_DEFAULT_TOKEN
    collection: str = "kb_chunks"
    model_name: str = "BAAI/bge-m3"
    #: 本地权重目录（容器内如 /models/bge-m3）；非空时优先于 model_name，避免联网下载
    model_path: str = ""
    model_device: str = "cpu"
    #: 编码最长 token 数；切片默认 300 token，512 足够且 CPU 更快（BGE-M3 上限 8192）
    model_max_length: int = 512
    model_batch_size: int = 8
    #: torch CPU 线程数；0 = 交给 torch 默认（按核数）
    torch_threads: int = 0
    model_preload: bool = True
    enable_ocr: bool = True
    log_level: str = "info"

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            host=_env_str("KB_HOST", "0.0.0.0"),
            port=_env_int("KB_PORT", 8000),
            milvus_uri=_env_str("KB_MILVUS_URI", "http://127.0.0.1:19530"),
            milvus_token=_env_str("KB_MILVUS_TOKEN", MILVUS_DEFAULT_TOKEN),
            collection=_env_str("KB_COLLECTION", "kb_chunks"),
            model_name=_env_str("KB_MODEL_NAME", "BAAI/bge-m3"),
            model_path=_env_str("KB_MODEL_PATH", ""),
            model_device=_env_str("KB_MODEL_DEVICE", "cpu"),
            model_max_length=_env_int("KB_MODEL_MAX_LENGTH", 512),
            model_batch_size=_env_int("KB_MODEL_BATCH_SIZE", 8),
            torch_threads=_env_int("KB_TORCH_THREADS", 0),
            model_preload=_env_bool("KB_MODEL_PRELOAD", True),
            enable_ocr=_env_bool("KB_ENABLE_OCR", True),
            log_level=_env_str("KB_LOG_LEVEL", "info"),
        )

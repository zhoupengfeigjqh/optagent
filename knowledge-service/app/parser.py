"""外部文档解析：PDF（pypdf 抽文本层）、图片（RapidOCR）、旧版 Office 明确报错。

admin-backend 只在本地解析不了的格式（pdf / 图片 / doc,xls,ppt）才调 `POST /parse`。
"""
from __future__ import annotations

import base64
import binascii
import io
import logging
import threading

logger = logging.getLogger(__name__)

IMAGE_EXTS = frozenset({"png", "jpg", "jpeg", "gif", "bmp", "webp", "tif", "tiff"})
LEGACY_OFFICE_EXTS = frozenset({"doc", "xls", "ppt"})

_ocr_engine = None
_ocr_lock = threading.Lock()


class ParseError(Exception):
    """解析失败（route 层映射为 HTTP 状态码：422 输入不可解析 / 400 请求体非法）。"""

    def __init__(self, message: str, status_code: int = 422) -> None:
        super().__init__(message)
        self.status_code = status_code


def decode_base64(content_base64: str) -> bytes:
    raw = (content_base64 or "").strip()
    if raw.startswith("data:") and "," in raw:  # 兼容 data URL 前缀
        raw = raw.split(",", 1)[1]
    try:
        return base64.b64decode(raw, validate=False)
    except (binascii.Error, ValueError) as exc:
        raise ParseError(f"content_base64 不是合法的 Base64：{exc}", 400) from exc


def _get_ocr():
    global _ocr_engine
    if _ocr_engine is None:
        with _ocr_lock:
            if _ocr_engine is None:
                from rapidocr_onnxruntime import RapidOCR

                _ocr_engine = RapidOCR()
    return _ocr_engine


def _parse_pdf(data: bytes) -> str:
    from pypdf import PdfReader

    try:
        reader = PdfReader(io.BytesIO(data))
    except Exception as exc:  # pypdf 对损坏文件抛多种异常
        raise ParseError(f"PDF 无法打开：{exc}") from exc
    pages: list[str] = []
    for index, page in enumerate(reader.pages, start=1):
        try:
            text = page.extract_text() or ""
        except Exception as exc:
            raise ParseError(f"PDF 第 {index} 页解析失败：{exc}") from exc
        if text.strip():
            pages.append(text.strip())
    joined = "\n\n".join(pages).strip()
    if joined == "":
        raise ParseError("PDF 未提取到文本（可能是扫描件/纯图片 PDF，当前不支持扫描件 OCR）")
    return joined


def _parse_image(data: bytes) -> str:
    import cv2
    import numpy as np

    engine = _get_ocr()
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ParseError("无法解码为图片（格式不支持或文件损坏）")
    result, _elapsed = engine(img)
    if not result:
        raise ParseError("未识别到文字")
    lines = [str(line[1]) for line in result if len(line) > 1 and str(line[1]).strip()]
    text = "\n".join(lines).strip()
    if text == "":
        raise ParseError("未识别到文字")
    return text


def parse_document(file_name: str, ext: str, data: bytes, *, enable_ocr: bool = True) -> dict[str, str]:
    """按扩展名解析文档；返回 `{"text": ..., "parser": ...}`，失败抛 ParseError。"""
    ext_norm = (ext or "").lower().lstrip(".")
    if ext_norm == "":
        lowered = (file_name or "").lower()
        ext_norm = lowered.rsplit(".", 1)[1] if "." in lowered else ""

    if ext_norm == "pdf":
        return {"text": _parse_pdf(data), "parser": "pypdf"}
    if ext_norm in IMAGE_EXTS:
        if not enable_ocr:
            raise ParseError("图片解析（OCR）已被 KB_ENABLE_OCR=false 禁用", 503)
        logger.info("OCR 图片：%s（%s 字节）", file_name or "(未命名)", len(data))
        return {"text": _parse_image(data), "parser": "rapidocr"}
    if ext_norm in LEGACY_OFFICE_EXTS:
        raise ParseError(f"旧版 Office（.{ext_norm}）暂不支持：请另存为 .docx/.xlsx/.pptx 后重新上传")
    raise ParseError(f"外部解析服务不处理 .{ext_norm or '未知'} 格式（该格式由 admin-backend 本地解析）")

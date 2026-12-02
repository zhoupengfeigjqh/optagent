"""Read and deliver files using the team's signed file-space URLs."""
from pathlib import Path, PurePosixPath
import shutil
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from zipfile import BadZipFile, ZipFile

import httpx

MAX_FILE = 32 * 1024 * 1024
MAX_UPLOAD = 5 * 1024 * 1024
MAX_EXPANDED = 256 * 1024 * 1024
MAX_CHILDREN = 256
EXCEL_SUFFIXES = (".xls", ".xlsx")


def checked_url(url):
    p = urlsplit(url)
    if p.scheme not in ("http", "https") or not p.hostname or p.username or p.password or p.fragment:
        raise ValueError("需要 HTTP(S) 文件地址，请检查 file_args 配置")
    return url


def download(url, path):
    checked_url(url)
    try:
        with httpx.Client(timeout=60, follow_redirects=False, trust_env=False) as client:
            with client.stream("GET", url) as resp:
                if resp.status_code != 200:
                    raise ValueError(f"下载文件失败，HTTP {resp.status_code}")
                size = 0
                with path.open("xb") as out:
                    for chunk in resp.iter_bytes(65536):
                        size += len(chunk)
                        if size > MAX_FILE:
                            raise ValueError("单个输入文件超过 32 MiB")
                        out.write(chunk)
    except httpx.HTTPError as exc:
        raise ValueError(f"下载文件失败：{type(exc).__name__}") from None
    return path


def workbook_type(path):
    with path.open("rb") as f:
        magic = f.read(8)
    if magic == bytes.fromhex("d0cf11e0a1b11ae1"):
        return ".xls"
    if magic.startswith(b"PK"):
        with ZipFile(path) as book:
            if "xl/workbook.xml" in book.namelist() and sum(i.file_size for i in book.infolist()) <= MAX_EXPANDED:
                return ".xlsx"
    raise ValueError("文件内容须为 .xls 或 .xlsx 工作簿，解压后至多 256 MiB")


def download_workbook(url, path):
    download(url, path)
    target = path.with_suffix(workbook_type(path))
    path.rename(target)
    return target


def accept_child_name(name, seen):
    if (len(seen) >= MAX_CHILDREN or name.casefold() in seen or Path(name).suffix.lower() not in EXCEL_SUFFIXES or
            name.startswith(("~$", ".")) or any(ch in '<>:"/\\|?*' or ord(ch) < 32 for ch in name) or
            name.rstrip(" .") != name or name.split(".")[0].upper() in WINDOWS_DEVICES):
        raise ValueError("子 BOM 数量、Excel 文件名或重复名称不符合要求")
    seen.add(name.casefold())


def check_child(path):
    if workbook_type(path) != path.suffix.lower():
        raise ValueError(f"{path.name} 的文件后缀与内容不一致")


def unpack_children(archive, dest):
    seen = set()
    dest.mkdir()
    try:
        with ZipFile(archive) as z:
            entries = z.infolist()
            if len(entries) > 2048 or sum(i.file_size for i in entries) > MAX_EXPANDED:
                raise ValueError("子 BOM 压缩包超出容量限制")
            for i in entries:
                entry = PurePosixPath(i.filename.replace("\\", "/"))
                name = entry.name
                if i.is_dir() or "__MACOSX" in entry.parts or name.startswith(("~$", ".")) or entry.suffix.lower() not in EXCEL_SUFFIXES:
                    continue
                if not i.flag_bits & 0x800:
                    # Common Windows ZIP writers use the local code page without a UTF-8 flag.
                    try:
                        name = name.encode("cp437").decode("gbk")
                    except UnicodeError:
                        pass
                accept_child_name(name, seen)
                if i.file_size > MAX_FILE:
                    raise ValueError("单份子 BOM 超过 32 MiB")
                dest_file = dest / name
                with z.open(i) as src, dest_file.open("xb") as out:
                    shutil.copyfileobj(src, out, 65536)
                check_child(dest_file)
    except BadZipFile:
        raise ValueError("子 BOM 包或其中的工作簿不是有效 ZIP") from None
    if not seen:
        raise ValueError("ZIP 内没有子 BOM 工作簿，请保留原物料编号文件名")


WINDOWS_DEVICES = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


def deliver(data, filename, summary, result_url):
    """单次回写：字节 + 文件名 + 摘要（结论前置，≤200 字符）。"""
    if len(data) > MAX_UPLOAD:
        raise ValueError(f"交付内容 {len(data)} 字节，超过上限 {MAX_UPLOAD} 字节")
    if not result_url:
        raise ValueError("缺少平台注入的 resultUrl，无法交付合并结果")
    p = urlsplit(checked_url(result_url))
    query = parse_qsl(p.query, keep_blank_values=True) + [("filename", filename)]
    if summary:
        query.append(("summary", summary))
    url = urlunsplit(p._replace(query=urlencode(query)))
    try:
        with httpx.Client(timeout=60, follow_redirects=False, trust_env=False) as client:
            resp = client.post(url, content=data, headers={"Content-Type": "application/octet-stream"})
    except httpx.HTTPError as exc:
        raise ValueError(f"结果回写失败：{type(exc).__name__}") from None
    if resp.status_code not in (200, 202):
        raise ValueError(f"结果回写失败，HTTP {resp.status_code}")
    body = resp.json()
    target = body.get("path") if isinstance(body, dict) else None
    if not isinstance(target, str) or not target.strip():
        raise ValueError("文件平台没有返回结果 path")
    return {"filePath": target}

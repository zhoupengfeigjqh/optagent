import datetime
import json
import os
from pathlib import Path
import subprocess
from zipfile import ZipFile


def cell_json(value):
    if isinstance(value, (datetime.date, datetime.time)):
        return value.isoformat()
    raise TypeError(f"无法写出单元格类型 {type(value).__name__}")


def write_excel(master, sheet, operations, output, issue_rows=None):
    root = Path(__file__).resolve().parent
    plan = {"input": str(master.resolve()), "output": str(output.resolve()), "sheet": sheet,
            "operations": [{"after_row": op["after_row"], "rows": [list(r) for r in op["rows"]],
                            "risks": [getattr(r, "risk", None) for r in op["rows"]]} for op in operations]}
    if issue_rows is not None:
        plan["issues"] = issue_rows
        plan["issue_sheet"] = "问题清单"
    path = output.parent / "plan.json"
    path.write_text(json.dumps(plan, ensure_ascii=False, default=cell_json), encoding="utf-8")
    if os.name == "nt":
        command = ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                   "-File", str(root / "engine" / "excel_write.ps1"), "-PlanPath", str(path)]
    else:
        command = ["/usr/bin/python3", str(root / "calc_writer.py"), str(path)]
    result = subprocess.run(command, capture_output=True, timeout=240)
    if result.returncode or not output.is_file():
        detail = (result.stderr or result.stdout).decode(errors="replace")[-900:]
        raise RuntimeError(f"工作簿写出失败：{detail}")
    with ZipFile(output) as book:
        if "xl/workbook.xml" not in book.namelist() or book.testzip() is not None:
            raise RuntimeError("写出的 XLSX 文件未通过完整性检查")

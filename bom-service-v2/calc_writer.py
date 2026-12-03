"""Run with Debian's system Python, which provides LibreOffice UNO bindings."""
import json
from pathlib import Path
import subprocess
import sys
import time
from uuid import uuid4

import uno
from com.sun.star.beans import PropertyValue


def prop(name, value):
    item = PropertyValue()
    item.Name, item.Value = name, value
    return item


WIDTHS = (2400, 1200, 3600, 1800, 2000, 1200)


def zoom_to(doc, sheet, percent=100):
    """把指定 sheet 的视图缩放钉住。

    新建的 sheet 没有视图设置，导出 xlsx 时会被写成 zoomScale=10（整页缩放），
    用户打开问题清单要先手动放大才能看。
    """
    controller = doc.getCurrentController()
    if controller is None:
        return
    controller.setActiveSheet(sheet)
    controller.ZoomValue = percent


def _append_sheet(doc, name, rows):
    existing = set(doc.Sheets.ElementNames)
    final, index = name, 2
    while final in existing:
        final, index = f"{name} ({index})", index + 1
    doc.Sheets.insertNewByName(final, doc.Sheets.getCount())
    sheet = doc.Sheets.getByName(final)
    for r, row in enumerate(rows):
        for c, value in enumerate(row):
            if value is None or value == "":
                continue
            cell = sheet.getCellByPosition(c, r)
            if isinstance(value, bool) or isinstance(value, (int, float)):
                cell.setValue(float(value))
            else:
                cell.setString(str(value))
        if r == 0:
            for c in range(len(row)):
                sheet.getCellByPosition(c, 0).CharWeight = 150.0
    for index, width in enumerate(WIDTHS[:len(rows[0])]):
        sheet.Columns.getByIndex(index).Width = width
    zoom_to(doc, sheet)


def main(plan_path):
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    pipe = "bom_" + uuid4().hex
    profile = (plan_path.parent / "office-profile").resolve().as_uri()
    command = ["soffice", "--headless", "--nologo", "--norestore", "--nodefault", "--nofirststartwizard",
               f"-env:UserInstallation={profile}", f"--accept=pipe,name={pipe};urp;StarOffice.ComponentContext"]
    process = subprocess.Popen(command)
    doc, desktop = None, None
    try:
        local = uno.getComponentContext()
        resolver = local.ServiceManager.createInstanceWithContext("com.sun.star.bridge.UnoUrlResolver", local)
        for _ in range(150):
            try:
                ctx = resolver.resolve(f"uno:pipe,name={pipe};urp;StarOffice.ComponentContext")
                break
            except Exception:
                if process.poll() is not None:
                    raise RuntimeError("LibreOffice 提前退出")
                time.sleep(.2)
        else:
            raise RuntimeError("无法连接本次任务的 LibreOffice")
        desktop = ctx.ServiceManager.createInstanceWithContext("com.sun.star.frame.Desktop", ctx)
        never = uno.getConstantByName("com.sun.star.document.MacroExecMode.NEVER_EXECUTE")
        no_update = uno.getConstantByName("com.sun.star.document.UpdateDocMode.NO_UPDATE")
        # 不能加 ReadOnly：只读加载下 setString/setValue 仍生效，但单元格格式（CharColor、
        # 列宽、加粗）会被静默忽略。主表不会被写坏——我们只 storeToURL 到输出副本。
        options = (prop("Hidden", True), prop("MacroExecutionMode", never),
                   prop("UpdateDocMode", no_update))
        doc = desktop.loadComponentFromURL(Path(plan["input"]).as_uri(), "_blank", 0, options)
        if doc is None:
            raise RuntimeError("LibreOffice 无法打开主工作簿")
        sheet = doc.Sheets.getByName(plan["sheet"])
        for op in sorted(plan["operations"], key=lambda item: item["after_row"], reverse=True):
            start = op["after_row"]  # UNO is zero-based; this is the row just below the parent.
            sheet.Rows.insertByIndex(start, len(op["rows"]))
            risks = op.get("risks") or []
            for offset, values in enumerate(op["rows"]):
                for col, value in enumerate(values):
                    if value is None or value == "":
                        continue
                    cell = sheet.getCellByPosition(col, start + offset)
                    if isinstance(value, (bool, int, float)):
                        cell.setValue(float(value))
                    else:
                        cell.setString(str(value))
                if offset < len(risks) and risks[offset] and values:
                    # 有风险但已写入的行：整行红字，提示人工核对
                    sheet.getCellRangeByPosition(0, start + offset, len(values) - 1, start + offset).CharColor = 0xFF0000
        if plan.get("issues") is not None:
            _append_sheet(doc, plan.get("issue_sheet") or "问题清单", plan["issues"])
            # 打开文件时仍停在主表：问题清单是待查清单，不是主视图
            doc.getCurrentController().setActiveSheet(sheet)
        doc.storeToURL(Path(plan["output"]).as_uri(), (prop("FilterName", "Calc MS Excel 2007 XML"),))
    finally:
        try:
            if doc is not None:
                doc.close(True)
            if desktop is not None:
                desktop.terminate()
        finally:
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == "__main__":
    main(Path(sys.argv[1]))

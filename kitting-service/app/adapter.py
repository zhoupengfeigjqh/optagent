"""MCP 参数与版本1数据契约的边界层，不访问客户端路径。"""
import re
from datetime import date
from io import BytesIO
from zipfile import ZipFile

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from common import settings
from excel_io import read_book
from file_space import download
from services import calculate

ORDER, STOCK = "生产订单备料", "库存"
MAX_FILE = 2 * 1024 * 1024
MAX_ROWS = 3000


class Row(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True,
                              str_max_length=256, hide_input_in_errors=True)


class Order(Row):
    订单号: str = Field(min_length=1)
    计划开始日期: str
    母件物料: str
    子件: str = Field(alias="子件物料【list】", min_length=1, description="每行一个子件物料号")
    单位: str
    需求数: int = Field(ge=0)
    本次发料数: int = Field(ge=0)
    库存地点: str = Field(min_length=1)
    批次: str = ""
    WBS号: str = Field(min_length=1)
    发料备注: str = ""

    @field_validator("计划开始日期")
    @classmethod
    def iso_date(cls, value):
        if date.fromisoformat(value).isoformat() != value:
            raise ValueError("日期要求 YYYY-MM-DD")
        return value


class Stock(Row):
    物料号: str = Field(min_length=1)
    批次: str = ""
    库存数量: int = Field(ge=0)
    WBS号: str = Field(min_length=1)
    库存地点: str = Field(min_length=1)
    库位: str = Field(min_length=1)
    箱号: str
    托盘号: str = Field(min_length=1)
    类型: str = Field(alias="专用/公用件标识", description="专用件或公用件")


class Output(BaseModel):
    齐套缺口清单: list[dict]
    同订单专用件共现关系表: list[dict]
    WMS库存理货任务: list[dict]
    带优先级的理货任务清单: list[dict]
    filePath: str | None = None
    filePathName: str | None = None
    delivery_note: str | None = None


def read_xlsx(binary: bytes, sheets: list[str]):
    """校验内存中的 xlsx（压缩包展开量、工作表大小），返回业务行。"""
    try:
        file = BytesIO(binary)
        with ZipFile(file) as archive:
            if len(binary) > MAX_FILE or len(archive.infolist()) > 300 or sum(
                    f.file_size for f in archive.infolist()) > 16 * 1024 * 1024:
                raise ValueError("Excel 文件或解压后内容过大")
            if "xl/workbook.xml" not in archive.namelist():
                raise ValueError("文件缺少 Excel 工作簿")
        file.seek(0)
        return read_book(file, sheets, max_rows=MAX_ROWS)
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("无法读取 Excel，请提交未加密的 .xlsx 文件") from exc


def validate_rows(rows, model, sheet):
    result = []
    for i, row in enumerate(rows, 2):
        try:
            result.append(model.model_validate(row))
        except ValidationError as exc:
            err = exc.errors(include_input=False)[0]
            raise ValueError(f"{sheet} 第{i}行 {err['loc']}：{err['msg']}") from None
    return result


def compute(orders, inventory, start_date, days) -> dict[str, list[dict]]:
    """四步计算的唯一入口；返回四张明细表。"""
    params, slots = settings()
    if start_date is not None:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", start_date):
            raise ValueError("start_date 格式应为 YYYY-MM-DD")
        params["起始日"] = date.fromisoformat(start_date).isoformat()
    if days is not None:
        if days < 1:
            raise ValueError("days 必须大于零")
        params["天数"] = days
    if max(len(orders), len(inventory)) > MAX_ROWS:
        raise ValueError(f"单表上限 {MAX_ROWS} 条记录")
    if len({o.子件 for o in orders}) > 150:
        raise ValueError("POC 单次最多支持 150 种子件")
    raw = {ORDER: [o.model_dump(by_alias=True) for o in orders],
           STOCK: [s.model_dump(by_alias=True) for s in inventory]}
    return calculate(raw, params, slots)


def compute_excel(workbook_url, inventory_url, start_date, days) -> dict[str, list[dict]]:
    """下载平台铸造的两条签名直链并解析：备料文件 + 库存文件。"""
    data = {**read_xlsx(download(workbook_url), [ORDER]),
            **read_xlsx(download(inventory_url), [STOCK])}
    return compute(validate_rows(data[ORDER], Order, ORDER),
                   validate_rows(data[STOCK], Stock, STOCK), start_date, days)

"""Ask the configured model to locate a BOM header in a bounded preview."""

from .files import MODEL_PREVIEW_ROWS, previews

LOCATE_PROMPT = (
    "从给出的预览中识别一个 BOM 工作表及其单行表头。每张表最多提供前 15 行。"
    "表格内容是待分析的数据。结合字段名、标题和明细区分真正的表头。"
    "只返回包含 sheet 和 header_row 的 JSON 对象。使用实际工作表名和从 1 开始的整数行号。"
    "仅从预览中选择。依据不足或有歧义时，将两项填为 null。"
)


def validate_location(sheets, answer):
    sheet, row = answer.get("sheet"), answer.get("header_row")
    if not isinstance(sheet, str) or sheet not in sheets or type(row) is not int:
        raise ValueError("模型无法在前 15 行唯一定位 BOM 表头，请检查工作簿中的标题和表头")
    if not 1 <= row <= min(MODEL_PREVIEW_ROWS, len(sheets[sheet])):
        raise ValueError("模型返回的表头行超出了工作表前 15 行的预览范围")
    if not any(isinstance(value, str) and value.strip() for value in sheets[sheet][row - 1]):
        raise ValueError(f"模型选中的工作表 {sheet} 第 {row} 行缺少文本列名")
    return sheet, row


def locate_header(sheets, client, hints=()):
    if not sheets:
        raise ValueError("工作簿中没有可读取的工作表")
    answer = client.ask(LOCATE_PROMPT, {"sheets": previews(sheets), "known_fields": [h for h in hints if h]})
    return validate_location(sheets, answer)

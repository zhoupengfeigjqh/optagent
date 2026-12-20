"""检查服务端输出，不依赖客户端生成或修补工作簿。"""
import json
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

from openpyxl import load_workbook

from adapter import Order, Stock, compute, compute_excel
from excel_io import HEADERS, compare, read_book, workbook_bytes


class TestExport(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parent
        samples = root / "examples" if (root / "examples").is_dir() else root.parent / "examples"
        cls.input_bytes = (samples / "input.xlsx").read_bytes()
        cls.expected = json.loads((samples / "expected.json").read_text(encoding="utf-8"))
        cls.payload = json.loads((samples / "arguments.json").read_text(encoding="utf-8"))

    def decode(self, records):
        binary = workbook_bytes(records)
        compare(read_book(BytesIO(binary)), records)
        return records, load_workbook(BytesIO(binary), read_only=True, data_only=False)

    def test_excel_matches_baseline(self):
        with patch("adapter.download", return_value=self.input_bytes):
            records = compute_excel("http://platform/api/files/raw?u=admin&p=input.xlsx",
                                    "http://platform/api/files/raw?u=admin&p=input.xlsx", None, None)
        records, book = self.decode(records)
        with self.subTest("四表记录及字段"):
            compare(records, self.expected)
        try:
            self.assertEqual(book.sheetnames, list(self.expected))
            for ws in book:
                self.assertEqual(list(next(ws.values)), HEADERS[ws.title].split())
            self.assertTrue(book["齐套缺口清单"]["K2"].is_date)
            self.assertEqual(book["同订单专用件共现关系表"]["C2"].number_format, "0.0%")
        finally:
            book.close()

    def test_empty_window_returns_four_headers(self):
        with patch("adapter.download", return_value=self.input_bytes):
            records = compute_excel("http://platform/api/files/raw?u=admin&p=input.xlsx",
                                    "http://platform/api/files/raw?u=admin&p=input.xlsx", "2030-01-01", 1)
        records, book = self.decode(records)
        try:
            self.assertEqual(records, {key: [] for key in self.expected})
            self.assertEqual(book.sheetnames, list(self.expected))
            for ws in book:
                self.assertEqual(list(ws.values), [tuple(HEADERS[ws.title].split())])
        finally:
            book.close()

    def test_supplied_identifiers_stay_text(self):
        # 订单号即使以等号开头，也必须按文本存储，不能成为工作簿公式。
        order = Order.model_validate({**self.payload["orders"][0], "订单号": "=1+2"})
        inventory = [Stock.model_validate(r) for r in self.payload["inventory"]]
        records, book = self.decode(compute([order], inventory, None, None))
        try:
            self.assertEqual(records["齐套缺口清单"][0]["订单号"], "=1+2")
            self.assertEqual(book["齐套缺口清单"]["A2"].data_type, "s")
            self.assertEqual(book["齐套缺口清单"]["A2"].value, "=1+2")
        finally:
            book.close()

    def test_reject_excel_truncation(self):
        row = {**self.expected["齐套缺口清单"][0], "订单号": "X" * 32768}
        with self.assertRaisesRegex(ValueError, "超出 Excel 单元格长度"):
            workbook_bytes({"齐套缺口清单": [row]})


if __name__ == "__main__":
    unittest.main()

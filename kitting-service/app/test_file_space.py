"""签名文件空间的下载/回写适配单测（全部经 MockTransport，不发真实请求）。"""
import unittest
from urllib.parse import parse_qs, urlsplit

import httpx

from file_space import check_http_url, deliver, download, put_url, source_name, valid_result_url


def transport(status: int, content=b"", json_body=None):
    def handler(request: httpx.Request) -> httpx.Response:
        if json_body is not None:
            return httpx.Response(status, json=json_body)
        return httpx.Response(status, content=content)
    return httpx.MockTransport(handler)


class TestFileSpace(unittest.TestCase):
    def test_check_http_url_rejects_relative_path(self):
        with self.assertRaisesRegex(ValueError, "file_args"):
            check_http_url("workbook_path", "临时空间/备料.xlsx")

    def test_valid_result_url_degrades(self):
        self.assertEqual(valid_result_url("ftp://host/put"), "")
        self.assertEqual(valid_result_url("http://host/put?u=admin"), "http://host/put?u=admin")

    def test_download_limits_size(self):
        raw = download("http://host/raw?u=admin", transport=transport(200, b"abc"))
        self.assertEqual(raw, b"abc")
        with self.assertRaisesRegex(ValueError, "超过"):
            download("http://host/raw", transport=transport(200, b"x" * (2 * 1024 * 1024 + 1)))

    def test_source_name_from_signed_query(self):
        url = "http://host/api/files/raw?u=admin&p=%E4%B8%B4%E6%97%B6%E7%A9%BA%E9%97%B4%2F%E5%A4%87%E6%96%99.xlsx&exp=1&sig=x"
        self.assertEqual(source_name(url), "备料")

    def test_put_url_keeps_signed_query(self):
        url = put_url("http://host/api/files/put?u=admin&d=demo&exp=1&sig=abc&sid=th_1", "a.xlsx", "齐套完成")
        query = parse_qs(urlsplit(url).query)
        self.assertEqual(query["u"], ["admin"])
        self.assertEqual(query["sig"], ["abc"])
        self.assertEqual(query["filename"], ["a.xlsx"])
        self.assertEqual(query["summary"], ["齐套完成"])

    def test_deliver_returns_path_from_response(self):
        seen = {}

        def handler(request: httpx.Request) -> httpx.Response:
            seen["url"] = str(request.url)
            seen["body"] = request.content
            seen["ctype"] = request.headers.get("content-type")
            return httpx.Response(202, json={"path": "临时空间/后台产出/th_1_a.xlsx", "size": 3})

        path, err = deliver("http://host/api/files/put?u=admin&sig=abc", "a.xlsx", b"abc", "齐套完成",
                            transport=httpx.MockTransport(handler))
        self.assertEqual(path, "临时空间/后台产出/th_1_a.xlsx")
        self.assertEqual(err, "")
        self.assertIn("filename=a.xlsx", seen["url"])
        self.assertEqual(seen["body"], b"abc")
        self.assertIn("application/octet-stream", seen["ctype"])

    def test_deliver_reports_rejection(self):
        path, err = deliver("http://host/api/files/put", "a.xlsx", b"abc", "齐套完成",
                            transport=transport(403, b""))
        self.assertEqual(path, "")
        self.assertIn("403", err)


if __name__ == "__main__":
    unittest.main()

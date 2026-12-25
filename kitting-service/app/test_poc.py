"""仅在内存中修改测试输入，不改动任何现场文件。"""
import unittest
from importlib import import_module
from common import settings, STAGES
from services import allocate, pairs, plan, schedule, replay

sample = import_module(STAGES[0] + ".sample").sample


class TestKitting(unittest.TestCase):
    def setUp(self):
        self.raw = sample()
        self.p = dict(起始日="2027-01-01", 天数=7, 最少共现=3, 每格秒=1,
                      每站拣选秒=6, 整托装卸秒=12, 最多移托=6)
        _, self.slots = settings()

    def planning_data(self):
        return {**self.raw, **allocate(self.raw, self.p), **pairs(self.raw, self.p), "模拟库位": self.slots}

    def test_more_stock_closes_only_quantity_gap(self):
        self.raw["库存"][0]["库存数量"] += 2
        result = allocate(self.raw, self.p)
        self.assertEqual([r["订单号"] for r in result["订单汇总"] if r["缺口数"]], ["O019", "O020"])

    def test_undocumented_sku(self):
        self.raw["库存"] = [s for s in self.raw["库存"] if s["物料号"] != "B"]
        self.assertEqual(pairs(self.raw, self.p)["标识缺失"][0]["物料"], "B")
        self.assertTrue(any(r["原因"] == "无物料库存" for r in allocate(self.raw, self.p)["齐套缺口清单"]))

    def test_empty_window(self):
        self.p["起始日"] = "2030-01-01"
        result = plan(self.planning_data(), self.p)
        self.assertEqual(result["成本对比"][0]["总秒"], 0)
        self.assertEqual(schedule(result)["执行清单"], [])

    def test_high_threshold_blocks_moves(self):
        self.p["最少共现"] = 7
        self.assertEqual(plan(self.planning_data(), self.p)["理货任务"], [])

    def test_original_simulated_layout(self):
        data = self.planning_data()
        result = plan(data, self.p)
        self.assertEqual([r["总秒"] for r in result["成本对比"]], [1074, 966])
        ordered = schedule(result)["执行清单"]
        self.assertEqual([r["任务号"] for r in ordered], ["T004", "T001", "T002", "T003"])
        self.assertEqual(ordered[1]["优先级"], ordered[2]["优先级"])
        # 生成任务后目标库位变为禁用，回放必须拒绝。
        for s in self.slots:
            if s["库位"] == ordered[0]["目标库位"]:
                s["状态"] = "禁用"
        with self.assertRaisesRegex(ValueError, "校验失败"):
            replay({**data, **result}, ordered)

    def test_cycle(self):
        tasks = [dict(任务号=x, 前置任务=y, 最早开工日="2027-01-01") for x, y in [("X","Y"), ("Y","X")]]
        with self.assertRaisesRegex(ValueError, "循环依赖"):
            schedule({"理货任务": tasks})


if __name__ == "__main__":
    unittest.main()

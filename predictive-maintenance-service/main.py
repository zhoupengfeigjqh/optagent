# -*- coding: utf-8 -*-
"""命令行直跑入口：读取输入工作簿 → 计算 → 写 data/output（xlsx + json）。"""
from __future__ import annotations

import argparse
from pathlib import Path

from output import build_output_sheets, write_excel, write_json
from pipeline import run_full

DEFAULT_INPUT = Path(__file__).resolve().parent / "data/input/预测性维护_输入_最小走查.xlsx"
DEFAULT_OUTPUT_DIR = Path(__file__).resolve().parent / "data/output"


def main() -> None:
    parser = argparse.ArgumentParser(description="预测性维护分析（规则模型，同步计算）")
    parser.add_argument("--input", default=str(DEFAULT_INPUT))
    parser.add_argument("--output-dir", default=str(DEFAULT_OUTPUT_DIR))
    args = parser.parse_args()

    result = run_full(args.input)
    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    sheets = build_output_sheets(result)
    write_excel(str(out_dir / "预测性维护_输出_最小走查.xlsx"), sheets)
    summary = {
        "devices": [
            {
                "device_id": d["device"]["device_id"],
                "hi": d["evaluation"]["latest"]["hi"],
                "level": d["recommendation"]["level"],
                "rul": {
                    "low_days": d["rul"]["rul_low_days"],
                    "high_days": d["rul"]["rul_high_days"],
                    "point_days": d["rul"]["rul_days"],
                    "confidence": d["rul"]["confidence"],
                },
                "primary_fault": d["diagnosis"]["primary"]["type"],
                "advice": d["recommendation"]["advice"],
            }
            for d in result["devices"]
        ],
        "metrics": result["metrics"],
    }
    write_json(str(out_dir / "predictive_maintenance_result.json"), summary)
    print(result["metrics"])
    for item in summary["devices"]:
        print(item)


if __name__ == "__main__":
    main()

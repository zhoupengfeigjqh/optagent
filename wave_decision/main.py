# -*- coding: utf-8 -*-
"""直接运行入口：读取输入 → 决策 → 输出 Excel/JSON。"""

from __future__ import annotations

import argparse
from pathlib import Path

from make_input import build as make_input
from output import build_output_sheets, write_excel, write_json
from pipeline import run_full


DEFAULT_INPUT = "data/input/智能波次决策_输入_最小走查.xlsx"
DEFAULT_OUTPUT_DIR = "data/output"


def _self_check(result):
    pre_split, ranking, congestion, package = result["pre_split"], result["ranking"], result["congestion"], result["package"]
    records = ranking["records"]
    expected_scores = {
        "T-20250101-0001": 73.83, "T-20250101-0002": 56.33, "T-20250101-0003": 53.83,
        "T-20250101-0004": 58.75, "T-20250101-0005": 51.25,
    }
    for tid, score in expected_scores.items():
        assert round(records[tid]["score"], 2) == score
    assert ranking["base_order"] == [
        "T-20250101-0001", "T-20250101-0004", "T-20250101-0002", "T-20250101-0003", "T-20250101-0005",
    ]
    assert [w["wave_id"] for w in pre_split["waves"]] == ["W01", "W02"]
    assert [c["type"] for c in congestion["commands"]] == [
        "HOLD", "RERANK", "SPLIT", "REROUTE_WORKSTATION", "MERGE", "RELEASE", "RERANK",
    ]
    assert [w["wave_id"] for w in congestion["waves"]] == ["W01-M1", "W02"]
    assert congestion["active_holds"] == 0
    assert [t["task_id"] for t in package["task_sequence"]] == [
        "T-20250101-0001", "T-20250101-0004", "T-20250101-0002", "T-20250101-0003", "T-20250101-0005",
    ]
    assert package["metrics"]["material_details"] == 46
    assert package["metrics"]["command_count"] == 7


def _run(input_path: str, output_dir: str) -> dict:
    in_path = Path(input_path)
    if not in_path.exists():
        print("输入文件不存在，自动生成最小走查输入：", in_path)
        make_input(str(in_path))

    result = run_full(str(in_path))
    _self_check(result)

    package, strategy = result["package"], result["strategy"]
    pre_split, congestion, ranking = result["pre_split"], result["congestion"], result["ranking"]

    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    json_path = out_dir / "execution_package.json"
    xlsx_path = out_dir / "智能波次决策_输出_最小走查.xlsx"
    write_json(str(json_path), package)
    write_excel(str(xlsx_path), build_output_sheets(result))

    m = package["metrics"]
    print("\n=== 运行完成 ===")
    print("生效策略：", strategy["name"], strategy["version"])
    print("初始波次：", [w["wave_id"] for w in pre_split["waves"]])
    print("最终波次：", [w["wave_id"] for w in congestion["waves"]])
    print("基础排序：", ranking["base_order"])
    print("最终顺序：", congestion["current_full_order"])
    print("调控指令：", [c["cmd_id"] + ":" + c["type"] for c in congestion["commands"]])
    print("JSON：", json_path)
    print("Excel：", xlsx_path)
    print("耗时(ms)：", {"wave_strategy_gen_ms": m["wave_strategy_gen_ms"], "wave_calc_ms": m["wave_calc_ms"], "control_response_ms": m["control_response_ms"]},
          "（最小走查数据集规模，非性能验收口径）")
    return package


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="智能波次决策 POC")
    parser.add_argument("--input", default=DEFAULT_INPUT)
    parser.add_argument("--output-dir", default=DEFAULT_OUTPUT_DIR)
    args = parser.parse_args()
    _run(args.input, args.output_dir)

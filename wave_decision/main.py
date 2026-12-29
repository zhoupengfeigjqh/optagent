# -*- coding: utf-8 -*-
"""本地直跑入口：读工作簿 → 04版决策 → 一份 Excel（全部结果表分表存放）。"""

from __future__ import annotations

import argparse
from pathlib import Path

from data import read_input, validate
from engine import run_full
from make_input import DEFAULT_PATH as DEFAULT_INPUT_PATH, build as make_input
from output import RESULT_FILE_NAME, write_result

DEFAULT_OUTPUT_DIR = str(Path(__file__).parent / "data/output")


def _self_check(result: dict) -> None:
    states, metrics = result["states"], result["metrics"]
    assert metrics["cross_library_mixed_waves"] == 0
    sequence = set(result["congestion"]["execution_sequence"])
    for task_id in sequence:
        state = states[task_id]
        assert state["gate_result"] == "GATE_PASS"
        assert state["schedule_status"] == "RELEASABLE"
    assert len(sequence) == sum(1 for state in states.values() if state["schedule_status"] == "RELEASABLE")


def _run(input_path: str, output_dir: str) -> dict:
    source = Path(input_path)
    if not source.exists():
        if source.resolve() == DEFAULT_INPUT_PATH.resolve():
            make_input(str(source))
        else:
            raise FileNotFoundError(f"输入文件不存在：{source}")

    norm = read_input(str(source))
    report = validate(norm)
    result = run_full(norm, report)
    _self_check(result)
    path = write_result(result, output_dir)

    metrics = result["metrics"]
    print("\n=== 运行完成 ===")
    print(f"生效策略：{result['strategy']['name']} {result['strategy']['version']}")
    print(f"门禁：GATE_PASS={metrics['gate_pass_tasks']}，WAIT_GATE={metrics['gate_wait_tasks']}，BLOCKED={metrics['gate_blocked_tasks']}")
    print(f"波次：初始 {metrics['initial_wave_count']} → 最终 {metrics['final_wave_count']}；指令 {metrics['command_count']} 条")
    print(f"调度：可释放 {len(result['congestion']['execution_sequence'])}，HELD={metrics['active_holds']}，WINDOW_MISSED={metrics['window_missed_count']}")
    print(f"输出：{path}")
    assert Path(path).name == RESULT_FILE_NAME
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="智能波次决策 POC（04版）")
    parser.add_argument("--input", default=str(DEFAULT_INPUT_PATH))
    parser.add_argument("--output-dir", default=DEFAULT_OUTPUT_DIR)
    args = parser.parse_args()
    _run(args.input, args.output_dir)

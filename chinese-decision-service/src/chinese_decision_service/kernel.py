"""Single-pass reader matching the chinese-decision-0.8b reference implementation."""

from __future__ import annotations

import json
import os
from typing import Any

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

MODEL_DIR = os.environ.get("CHINESE_DECISION_MODEL_DIR", "/models/chinese-decision-0.8b")
LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def text(value: Any) -> str:
    return value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, separators=(",", ":"))


class ChineseDecisionKernel:
    def __init__(self, device: Any = None) -> None:
        self.tokenizer = AutoTokenizer.from_pretrained(MODEL_DIR)
        self.model = AutoModelForCausalLM.from_pretrained(
            MODEL_DIR, dtype=torch.bfloat16, attn_implementation="sdpa"
        )
        self.device = torch.device(device) if device else torch.device(
            "cuda" if torch.cuda.is_available() else "cpu"
        )
        self.model.to(self.device).eval()
        with open(os.path.join(MODEL_DIR, "decision_config.json"), encoding="utf-8") as handle:
            config = json.load(handle)
        self.temperature = float(config["temperature"])
        self.max_length = int(config["max_length"])
        self.max_options = int(config.get("max_options", 26))
        self.letter_ids = [self.tokenizer.encode(letter, add_special_tokens=False)[0] for letter in LETTERS]

    def options(self, question: dict[str, Any]) -> list[tuple[str, str]]:
        qtype = question["type"]
        criteria = question.get("criteria")
        if qtype == "choice":
            return [(str(key), text(value)) for key, value in criteria.items()]
        if qtype == "score":
            return [(str(index), text(value)) for index, value in enumerate(criteria)]
        criteria = criteria or {}
        return [
            ("false", text(criteria.get("false", "否"))),
            ("true", text(criteria.get("true", "是"))),
        ]

    def compile(self, state: str, question: dict[str, Any]):
        options = self.options(question)
        if not 2 <= len(options) <= self.max_options:
            raise ValueError(f"Expected 2..{self.max_options} options, got {len(options)}")
        content = (
            "待判断的上下文：\n"
            + text(state)
            + "\n\n问题：\n"
            + text(question["instructions"])
            + "\n\n候选项：\n"
            + "\n".join(f"{LETTERS[index]}: {key} — {value}" for index, (key, value) in enumerate(options))
            + "\n只返回候选项对应的字母。"
        )
        rendered = self.tokenizer.apply_chat_template(
            [{"role": "user", "content": content}],
            tokenize=False,
            add_generation_prompt=True,
            enable_thinking=False,
        )
        ids = self.tokenizer.encode(rendered, add_special_tokens=False)
        return torch.tensor([ids]), options

    def predict(self, state: str, question: dict[str, Any]) -> dict[str, Any]:
        ids, options = self.compile(state, question)
        if ids.shape[-1] > self.max_length:
            raise ValueError(f"input is {ids.shape[-1]} tokens; the limit is {self.max_length}")
        with torch.inference_mode():
            logits = self.model(
                input_ids=ids.to(self.device), logits_to_keep=1, use_cache=False
            ).logits
        scores = logits[0, -1, self.letter_ids[: len(options)]].float() / self.temperature
        probabilities = torch.softmax(scores, dim=-1).tolist()
        largest = max(probabilities)
        confidence = (len(options) * largest - 1.0) / (len(options) - 1.0)
        return {
            "probabilities": {key: value for (key, _), value in zip(options, probabilities)},
            "confidence": confidence,
            "input_tokens": int(ids.shape[-1]),
        }

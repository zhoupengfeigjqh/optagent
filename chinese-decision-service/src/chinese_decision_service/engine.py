"""Chinese Decision 0.8B behind Decis's unchanged wire contract."""

from __future__ import annotations

import logging
from typing import Any

import numpy as np

from decis.domain import MeasuredTokens, PreparedQuestion, ProbDist
from decis.engines.base import DecisionEngine, EngineInfo, Prediction, WorkItem, validate_distribution
from decis.engines.devices import requested_device, warn_if_accelerator_is_idle
from decis.errors import EngineUnavailableError
from decis.render import noul_options

ENGINE_ID = "laya-multilingual"
ENGINE_VERSION = "0.3.29"
RELEASE_DATE = "2026-09-20"

_logger = logging.getLogger("chinese_decision.engine")


class ChineseDecisionEngine(DecisionEngine):
    def __init__(self) -> None:
        super().__init__()
        self._kernel: Any = None

    def info(self) -> EngineInfo:
        if self._kernel is None:
            device, dtype = "unloaded", "unloaded"
        else:
            device = str(self._kernel.device.type)
            dtype = str(self._kernel.model.dtype).removeprefix("torch.")
        return EngineInfo(
            id=ENGINE_ID,
            version=ENGINE_VERSION,
            primitives=frozenset({"noul", "choice", "score"}),
            max_options=26,
            max_sequence_tokens=16384,
            max_question_tokens=16384,
            languages="zh",
            device=device,
            dtype=dtype,
            description="Chinese Decision 0.8B (Qwen3.5) single-pass probabilistic decision model.",
            release_date=RELEASE_DATE,
            aliases=(),
        )

    def load(self, settings: Any = None) -> None:
        if self._loaded:
            return
        try:
            from .kernel import ChineseDecisionKernel
        except ImportError as exc:
            raise EngineUnavailableError(f"Chinese Decision engine dependencies missing ({exc})") from exc
        if settings is not None and getattr(settings, "torch_threads", 0):
            import torch

            torch.set_num_threads(settings.torch_threads)
        device = requested_device(settings.device) if settings is not None else None
        self._kernel = ChineseDecisionKernel(device=device)
        warn_if_accelerator_is_idle(self._kernel.device.type, pinned=device is not None, logger=_logger)
        self._warmup()
        self._loaded = True

    def close(self) -> None:
        self._kernel = None
        self._loaded = False

    def measure(self, request: Any) -> MeasuredTokens:
        if self._kernel is None:
            return super().measure(request)
        state_tokens = len(self._kernel.tokenizer(request.state_text, add_special_tokens=False)["input_ids"])
        lengths = {}
        for question in request.questions:
            ids, _ = self._kernel.compile(request.state_text, self._wire(question))
            lengths[question.qid] = int(ids.shape[-1])
        return MeasuredTokens(
            state_tokens=state_tokens,
            head_tokens={qid: max(0, length - state_tokens) for qid, length in lengths.items()},
            sequence_tokens=max(lengths.values(), default=0),
        )

    def count_tokens(self, texts: list[str]) -> int:
        if self._kernel is None:
            return super().count_tokens(texts)
        return sum(len(self._kernel.tokenizer(text, add_special_tokens=False)["input_ids"]) for text in texts)

    def predict(self, items: list[WorkItem]) -> Prediction:
        if self._kernel is None:
            raise EngineUnavailableError("Chinese Decision engine is not loaded.")
        results: list[tuple[ProbDist, float]] = []
        input_tokens = 0
        for item in items:
            result = self._kernel.predict(item.state_text, self._wire(item.question))
            input_tokens += int(result["input_tokens"])
            keys = list(result["probabilities"])
            distribution = np.array([result["probabilities"][key] for key in keys], dtype=np.float64)
            results.append(
                (
                    validate_distribution(
                        [float(value) for value in distribution],
                        len(keys),
                        context=f"chinese-decision question {item.question.qid!r}",
                    ),
                    float(result["confidence"]),
                )
            )
        return Prediction(
            probabilities=[entry[0] for entry in results],
            input_tokens=input_tokens,
            native_confidences=[entry[1] for entry in results],
        )

    def _warmup(self) -> None:
        question = PreparedQuestion(
            qid="warmup",
            type="noul",
            instructions="这段文本是否包含中文？",
            options=noul_options("否", "是"),
        )
        self.predict([WorkItem(request_id="warmup", state_text="预热", question=question)])

    def _wire(self, question: PreparedQuestion) -> dict[str, Any]:
        raw = question.raw
        if isinstance(raw, dict) and raw.get("type") == question.type:
            return dict(raw)
        result: dict[str, Any] = {"type": question.type, "instructions": question.instructions}
        if question.type == "score":
            result["criteria"] = [option.description for option in question.options]
        else:
            result["criteria"] = {option.name: (option.description or None) for option in question.options}
        return result


__all__ = ["ChineseDecisionEngine"]

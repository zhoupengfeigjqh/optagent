"""BGE-M3 稠密向量编码器（进程内单例，CPU 推理）。

- 与 `knowledge-service` 同一个进程：单机只占一份权重内存（float32 约 2.3GB），/search 内部直接调用；
- FlagEmbedding / torch 懒加载：import 本模块不加载模型，单测可注入 FakeEmbedder；
- CPU 上不要用 FP16（无原生半精度运算会变慢），固定 use_fp16=False。
"""
from __future__ import annotations

import logging
import math
import threading
from typing import Protocol, Sequence

from .config import Settings

logger = logging.getLogger(__name__)

#: BAAI/bge-m3 稠密向量维度（固定 1024）
BGE_M3_DIM = 1024


class Embedder(Protocol):
    model_name: str
    dim: int

    @property
    def loaded(self) -> bool: ...

    def load(self) -> None: ...

    def encode_dense(self, texts: Sequence[str]) -> list[list[float]]: ...


def l2_normalize(vec: Sequence[float]) -> list[float]:
    norm = math.sqrt(sum(float(x) * float(x) for x in vec))
    if norm <= 0:
        return [0.0 for _ in vec]
    return [float(x) / norm for x in vec]


class BgeM3Embedder:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self.model_name = settings.model_name
        self.dim = BGE_M3_DIM
        self._model = None
        # RLock：load() 内部预热会重入 _encode，同线程可重入
        self._lock = threading.RLock()

    @property
    def loaded(self) -> bool:
        return self._model is not None

    def _target(self) -> str:
        return self._settings.model_path or self._settings.model_name

    def load(self) -> None:
        if self._model is not None:
            return
        with self._lock:
            if self._model is not None:
                return
            import torch
            from FlagEmbedding import BGEM3FlagModel

            if self._settings.torch_threads > 0:
                torch.set_num_threads(self._settings.torch_threads)
            target = self._target()
            logger.info(
                "加载 BGE-M3 模型：%s（device=%s，max_length=%s，batch=%s）",
                target,
                self._settings.model_device,
                self._settings.model_max_length,
                self._settings.model_batch_size,
            )
            self._model = BGEM3FlagModel(target, use_fp16=False)
            # 预热一次：把权重加载/首跑开销挡在启动阶段
            self._encode(["预热"])
            logger.info("BGE-M3 模型加载完成（dim=%s）", self.dim)

    def _encode(self, texts: list[str]) -> list[list[float]]:
        out = self._model.encode(
            texts,
            batch_size=self._settings.model_batch_size,
            max_length=self._settings.model_max_length,
            return_dense=True,
            return_sparse=False,
            return_colbert_vecs=False,
        )
        dense = out["dense_vecs"]
        return [l2_normalize([float(x) for x in vec]) for vec in dense]

    def encode_dense(self, texts: Sequence[str]) -> list[list[float]]:
        if not texts:
            return []
        if self._model is None:
            self.load()
        with self._lock:  # CPU 推理串行化：并发同时跑只会互相抢核、拖慢整体
            return self._encode([str(t) for t in texts])

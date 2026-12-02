from functools import lru_cache
from pathlib import Path

import torch
import torch.nn.functional as F
from transformers import AutoModel, AutoTokenizer

DEFAULT_MODEL_DIR = Path(__file__).resolve().parent.parent / "models" / "harrier-oss-v1-0.6b"
BOM_INSTRUCTION = "Given a bill-of-materials field, retrieve the field with the same business meaning."


class LocalEmbedder:
    def __init__(self, model_dir=DEFAULT_MODEL_DIR):
        model_dir = Path(model_dir)
        if not (model_dir / "model.safetensors").is_file():
            raise FileNotFoundError(f"找不到完整的 Harrier 模型权重：{model_dir}")
        self.tokenizer = AutoTokenizer.from_pretrained(
            model_dir, padding_side="left", local_files_only=True, trust_remote_code=False,
            fix_mistral_regex=False,  # Harrier 使用 Qwen3 架构，保留发布时的分词规则。
        )
        self.model = AutoModel.from_pretrained(
            model_dir, dtype=torch.float32, local_files_only=True, trust_remote_code=False,
            use_safetensors=True,
        ).eval()

    @torch.inference_mode()
    def encode(self, texts, *, instruction=None, max_length=512):
        """返回 L2 归一化的 CPU 张量，形状为 (文本数, 1024)。"""
        if isinstance(texts, str):
            texts = [texts]
        texts = list(texts)
        if not texts or any(not isinstance(text, str) or not text.strip() for text in texts):
            raise ValueError("请输入至少一条非空文本。")
        if max_length < 1:
            raise ValueError("max_length 至少为 1。")
        if instruction:
            # 检索的查询侧带任务指令，候选侧直接编码原文。
            texts = [f"Instruct: {instruction}\nQuery: {text}" for text in texts]
        inputs = self.tokenizer(texts, padding=True, truncation=True,
                                max_length=max_length, return_tensors="pt")
        # 左填充使最后一个位置始终是该句最后一个实际 token。
        states = self.model(**inputs, use_cache=False).last_hidden_state
        return F.normalize(states[:, -1, :], p=2, dim=1)


@lru_cache(maxsize=1)
def get_embedder(model_dir):
    return LocalEmbedder(model_dir)


class ColumnVectors:
    """一次合并内的列文本向量缓存：同一段文本只编码一次。

    主表列的文本在每个子 BOM 里都一样，逐文件重编码是纯浪费；缓存颗粒度按「文本」
    而不是「文件」，不同子 BOM 的相同列文本（如空表头的数据样例）也能复用。
    缓存随 plan_merge 调用结束而丢弃，不做跨调用持久化。
    """

    def __init__(self, model_dir=DEFAULT_MODEL_DIR, batch_size=16):
        self.model_dir, self.batch_size, self._vectors = str(model_dir), batch_size, {}

    def ensure(self, texts):
        missing = [text for text in dict.fromkeys(texts) if text and text not in self._vectors]
        if not missing:
            return
        torch.set_num_threads(4)
        embedder = get_embedder(self.model_dir)
        # 按长度排序再切片：同批长度接近，padding 的算力不白花。
        ordered = sorted(missing, key=len)
        for start in range(0, len(ordered), self.batch_size):
            batch = ordered[start:start + self.batch_size]
            self._vectors.update(zip(batch, embedder.encode(batch), strict=True))
        print(f"Harrier 本地编码 {len(missing)} 条列文本，缓存累计 {len(self._vectors)} 条。", flush=True)

    def __getitem__(self, text):
        return self._vectors[text]

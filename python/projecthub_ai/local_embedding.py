"""本地 ONNX 向量模型客户端与 API Key 兜底解析。

优先使用本机 `bge-m3` ONNX 模型（无需联网和 API Key）；若本地目录或运行时不可用，
则在允许远程调用时自动兜底到 OpenAI 兼容 `/v1/embeddings` 接口。
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .llm_client import (
    EmbeddingClient,
    EmbeddingConfig,
    ModelInvocationError,
    OpenAIEmbeddingClient,
    RawEmbeddings,
)


DEFAULT_LOCAL_MODEL_NAME = "bge-m3-local"
DEFAULT_MAX_LENGTH = 512


@dataclass(frozen=True)
class LocalEmbeddingConfig:
    """本地 ONNX 向量模型目录与推理参数。"""

    model_dir: Path
    onnx_path: Path
    tokenizer_path: Path
    model_name: str = DEFAULT_LOCAL_MODEL_NAME
    max_length: int = DEFAULT_MAX_LENGTH

    @classmethod
    def from_path(
        cls,
        model_dir: str | Path,
        *,
        model_name: str | None = None,
    ) -> LocalEmbeddingConfig | None:
        """校验指定目录是否包含可用的 ONNX 模型与分词器文件。"""
        base = Path(model_dir).expanduser()
        if not base.is_dir():
            return None

        onnx_candidates = [base / "onnx" / "model.onnx", base / "model.onnx"]
        onnx_path = next((p for p in onnx_candidates if p.is_file()), None)
        if onnx_path is None:
            return None

        tok_candidates = [base / "onnx" / "tokenizer.json", base / "tokenizer.json"]
        tokenizer_path = next((p for p in tok_candidates if p.is_file()), None)
        if tokenizer_path is None:
            return None

        resolved_name = (
            (model_name or "").strip()
            or os.environ.get("PROJECTHUB_LOCAL_EMBEDDING_NAME", "").strip()
            or f"{base.name}-local"
        )
        return cls(
            model_dir=base,
            onnx_path=onnx_path,
            tokenizer_path=tokenizer_path,
            model_name=resolved_name,
        )

    @classmethod
    def from_env_optional(cls) -> LocalEmbeddingConfig | None:
        """从环境变量 `PROJECTHUB_LOCAL_EMBEDDING_DIR` 解析本地模型配置。"""
        raw_dir = os.environ.get("PROJECTHUB_LOCAL_EMBEDDING_DIR", "").strip()
        if not raw_dir:
            return None
        return cls.from_path(raw_dir)


class LocalBgeM3EmbeddingClient:
    """基于 `onnxruntime` + `tokenizers` 的本地 BGE-M3 向量客户端（CLS 池化 + L2 归一化）。"""

    def __init__(self, config: LocalEmbeddingConfig) -> None:
        self._config = config
        try:
            import numpy as np
            import onnxruntime as ort
            from tokenizers import Tokenizer
        except ImportError as exc:
            raise ModelInvocationError(
                "缺少本地向量推理依赖（onnxruntime / tokenizers / numpy），"
                "请在 python/ 目录安装 local-embedding 可选依赖"
            ) from exc

        self._np = np
        self._tokenizer = Tokenizer.from_file(str(config.tokenizer_path))
        self._tokenizer.enable_truncation(max_length=config.max_length)
        self._tokenizer.enable_padding(pad_id=1, pad_token="<pad>")

        sess_opts = ort.SessionOptions()
        sess_opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self._session = ort.InferenceSession(
            str(config.onnx_path),
            sess_options=sess_opts,
            providers=["CPUExecutionProvider"],
        )
        self._input_names = {inp.name for inp in self._session.get_inputs()}

    @property
    def model_name(self) -> str:
        return self._config.model_name

    @property
    def is_local(self) -> bool:
        return True

    def embed(self, texts: list[str]) -> RawEmbeddings:
        """批量计算本地文本向量，返回 L2 归一化后的稠密向量列表。"""
        if not texts:
            return RawEmbeddings(vectors=[], model=self._config.model_name, input_tokens=0)

        np = self._np
        encodings = self._tokenizer.encode_batch(texts)
        input_ids = np.array([enc.ids for enc in encodings], dtype=np.int64)
        attention_mask = np.array([enc.attention_mask for enc in encodings], dtype=np.int64)
        token_count = int(attention_mask.sum())

        feeds: dict[str, Any] = {}
        if "input_ids" in self._input_names:
            feeds["input_ids"] = input_ids
        if "attention_mask" in self._input_names:
            feeds["attention_mask"] = attention_mask
        if "token_type_ids" in self._input_names:
            feeds["token_type_ids"] = np.zeros_like(input_ids, dtype=np.int64)

        try:
            outputs = self._session.run(None, feeds)
        except Exception as exc:
            raise ModelInvocationError(f"本地 ONNX 向量推理失败：{exc}") from exc

        if not outputs:
            raise ModelInvocationError("本地 ONNX 模型未返回输出张量")

        # 兼容 [batch, seq_len, hidden]（取 CLS 位置 0）与 [batch, hidden] 两种导出格式。
        emb = np.asarray(outputs[0], dtype=np.float32)
        if emb.ndim == 3:
            emb = emb[:, 0, :]
        elif emb.ndim != 2:
            raise ModelInvocationError(f"不支持的本地向量输出维度: {emb.ndim}")

        norms = np.linalg.norm(emb, axis=1, keepdims=True)
        norms = np.where(norms == 0.0, 1.0, norms)
        emb = emb / norms

        return RawEmbeddings(
            vectors=[[float(x) for x in row] for row in emb.tolist()],
            model=self._config.model_name,
            input_tokens=token_count,
        )


class FallbackEmbeddingClient:
    """带兜底能力的向量客户端：优先本地 ONNX 模型，失败时自动切换 API Key 远程模型。"""

    def __init__(
        self,
        primary: EmbeddingClient,
        fallback: EmbeddingClient | None = None,
    ) -> None:
        self._primary = primary
        self._fallback = fallback
        self._active_model = primary.model_name

    @property
    def model_name(self) -> str:
        return self._active_model

    @property
    def is_local(self) -> bool:
        return getattr(self._primary, "is_local", False)

    def embed(self, texts: list[str]) -> RawEmbeddings:
        try:
            res = self._primary.embed(texts)
            self._active_model = res.model or self._primary.model_name
            return res
        except ModelInvocationError:
            if self._fallback is None:
                raise
            res = self._fallback.embed(texts)
            self._active_model = res.model or self._fallback.model_name
            return res


class LocalEmbeddingCache:
    """仅供串行工作进程复用一个本地模型；不保留请求、远程客户端或外发权限。"""

    def __init__(self) -> None:
        """初始化空缓存，首次检索才加载 ONNX 模型和分词器。"""
        self._config: LocalEmbeddingConfig | None = None
        self._client: LocalBgeM3EmbeddingClient | None = None

    def get(self, config: LocalEmbeddingConfig) -> LocalBgeM3EmbeddingClient:
        """按配置返回已加载模型；配置变更时替换缓存，加载失败直接向调用方抛出。"""
        if self._client is None or self._config != config:
            self._client = None
            self._config = None
            client = LocalBgeM3EmbeddingClient(config)
            self._config, self._client = config, client
        return self._client


def resolve_embedding_client(
    *,
    allow_remote: bool,
    embedding_model_override: str | None = None,
    local_dir: str | Path | None = None,
    local_cache: LocalEmbeddingCache | None = None,
) -> EmbeddingClient | None:
    """按本次外发权限构造客户端；可复用本地缓存，失败时远程兜底或返回 None 降级 BM25。"""
    remote_client: EmbeddingClient | None = None
    if allow_remote:
        remote_cfg = EmbeddingConfig.from_env_optional(model_override=embedding_model_override)
        if remote_cfg is not None:
            remote_client = OpenAIEmbeddingClient(remote_cfg)

    local_cfg = (
        LocalEmbeddingConfig.from_path(local_dir)
        if local_dir is not None
        else LocalEmbeddingConfig.from_env_optional()
    )
    if local_cfg is not None:
        try:
            local_client = (
                local_cache.get(local_cfg)
                if local_cache is not None
                else LocalBgeM3EmbeddingClient(local_cfg)
            )
            # 包装器必须逐请求重建，防止上次允许的远程兜底泄漏给本次本地检索。
            return FallbackEmbeddingClient(primary=local_client, fallback=remote_client)
        except ModelInvocationError:
            return remote_client

    return remote_client

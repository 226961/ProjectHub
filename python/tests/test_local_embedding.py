"""本地向量模型与 API Key 兜底逻辑单元测试（不依赖磁盘大模型文件与外网）。"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from projecthub_ai.llm_client import ModelInvocationError, OpenAIEmbeddingClient, RawEmbeddings
from projecthub_ai.local_embedding import (
    FallbackEmbeddingClient,
    LocalEmbeddingConfig,
    resolve_embedding_client,
)


@dataclass
class _StubEmbedding:
    name: str
    fail: bool = False

    @property
    def model_name(self) -> str:
        return self.name

    def embed(self, texts: list[str]) -> RawEmbeddings:
        if self.fail:
            raise ModelInvocationError("模拟本地推理失败")
        return RawEmbeddings(vectors=[[1.0, 0.0] for _ in texts], model=self.name, input_tokens=5)


def test_fallback_client_switches_to_remote_when_primary_fails() -> None:
    """主客户端失败时自动切到兜底客户端并返回兜底模型名。"""
    primary = _StubEmbedding("bge-m3-local", fail=True)
    fallback = _StubEmbedding("text-embedding-3-small", fail=False)
    client = FallbackEmbeddingClient(primary=primary, fallback=fallback)

    res = client.embed(["hello"])
    assert res.model == "text-embedding-3-small"
    assert client.model_name == "text-embedding-3-small"
    assert len(res.vectors) == 1


def test_local_config_returns_none_for_missing_directory(tmp_path: Path) -> None:
    """目录不存在或缺少模型文件时返回 None，不抛出异常。"""
    assert LocalEmbeddingConfig.from_path(tmp_path / "missing") is None
    empty_dir = tmp_path / "empty-model"
    empty_dir.mkdir()
    assert LocalEmbeddingConfig.from_path(empty_dir) is None


def test_resolve_embedding_client_falls_back_to_api_key(monkeypatch, tmp_path: Path) -> None:
    """本地模型未就绪且允许远程时，兜底返回 API Key 客户端。"""
    monkeypatch.setenv("PROJECTHUB_LOCAL_EMBEDDING_DIR", str(tmp_path / "not-found"))
    monkeypatch.setenv("PROJECTHUB_EMBEDDING_MODEL", "text-embedding-3-small")
    monkeypatch.setenv("PROJECTHUB_EMBEDDING_API_KEY", "sk-test-placeholder")

    client = resolve_embedding_client(allow_remote=True)
    assert isinstance(client, OpenAIEmbeddingClient)
    assert client.model_name == "text-embedding-3-small"

    assert resolve_embedding_client(allow_remote=False) is None

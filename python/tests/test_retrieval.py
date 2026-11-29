"""混合检索排序、预算裁剪与本地降级测试，不依赖真实向量服务。"""

from __future__ import annotations

from dataclasses import dataclass

import pytest

from projecthub_ai.llm_client import ModelInvocationError, RawEmbeddings
from projecthub_ai.retrieval import cosine_similarity, retrieve_context, trim_to_token_budget
from projecthub_ai.schemas import RetrieveContextRequest


@dataclass
class FakeEmbeddingClient:
    """按请求中的查询/正文返回预设向量的测试替身。"""

    fail: bool = False
    @property
    def model_name(self) -> str:
        return "fake-embedding-v1"

    def embed(self, texts: list[str]) -> RawEmbeddings:
        if self.fail:
            raise ModelInvocationError("模拟向量接口不可用")
        vectors = []
        for text in texts:
            if text.startswith("项目应该统一使用 Rust"):
                vectors.append([1.0, 0.0])
            elif text.startswith("查询"):
                vectors.append([1.0, 0.0])
            elif text.startswith("无关历史"):
                vectors.append([0.0, 1.0])
            else:
                vectors.append([0.9, 0.1])
        return RawEmbeddings(vectors=vectors, model=self.model_name, input_tokens=17)


def _request(**overrides) -> RetrieveContextRequest:
    data = {
        "query": "查询如何接入检索",
        "allow_remote_embedding": False,
        "token_budget": 160,
        "top_k": 4,
        "documents": [
            {"doc_id": 1, "source_type": "memory", "source_id": "project-1", "title": "项目记忆", "content": "项目应该统一使用 Rust 作为检索实现。", "content_hash": "a" * 64, "bm25_rank": 2},
            {"doc_id": 2, "source_type": "decision", "source_id": "decision-2", "title": "旧的无关选择", "content": "无关历史。", "content_hash": "b" * 64, "bm25_rank": 1},
            {"doc_id": 3, "source_type": "issue", "source_id": "issue-3", "title": "相关问题", "content": "项目应该统一使用 Rust，避免增加依赖。", "content_hash": "c" * 64, "bm25_rank": 3},
        ],
    }
    data.update(overrides)
    return RetrieveContextRequest.model_validate(data)


def test_local_bm25_only_keeps_recall_order_and_respects_token_budget() -> None:
    """未授权外发时不调用 Embedding，BM25 候选以预算内结果返回。"""
    result = retrieve_context(_request(), FakeEmbeddingClient())
    assert result.usage.mode == "BM25_ONLY"
    assert result.usage.fallback_reason is not None
    assert result.items[0].source_id == "decision-2"
    assert result.new_embeddings == []
    assert result.used_tokens <= result.token_budget


def test_hybrid_rrf_prefers_semantically_related_document() -> None:
    """授权远程向量后，RRF 可让语义更相关的历史上调且返回待缓存向量。"""
    result = retrieve_context(_request(allow_remote_embedding=True), FakeEmbeddingClient())
    assert result.usage.mode == "HYBRID"
    assert result.usage.embedding_model == "fake-embedding-v1"
    assert result.items[0].source_id in {"project-1", "issue-3"}
    assert result.usage.embedded_count == 3
    assert len(result.new_embeddings) == 3
    assert all(item.embedding_model == "fake-embedding-v1" for item in result.new_embeddings)
    assert result.used_tokens <= result.token_budget


def test_embedding_failure_falls_back_to_local_bm25() -> None:
    """向量接口失败时自动切回 BM25，不丢失本地召回候选。"""
    result = retrieve_context(_request(allow_remote_embedding=True), FakeEmbeddingClient(fail=True))
    assert result.usage.mode == "BM25_ONLY"
    assert "降级" in (result.usage.fallback_reason or "")
    assert result.items[0].source_id == "decision-2"
    assert result.new_embeddings == []


def test_embedding_cache_requires_matching_model_and_dimensions() -> None:
    """有缓存向量时只计算查询向量；维度不一致不会产生伪相似度。"""
    request = _request(
        allow_remote_embedding=True,
        documents=[
            {"doc_id": 1, "source_type": "memory", "source_id": "p", "title": "已缓存", "content": "项目全局原则。", "content_hash": "d" * 64, "bm25_rank": 1, "embedding": [1.0, 0.0]},
        ],
    )
    result = retrieve_context(request, FakeEmbeddingClient())
    assert result.usage.mode == "HYBRID"
    assert result.usage.embedded_count == 0
    assert result.new_embeddings == []
    assert cosine_similarity([1.0], [1.0, 0.0]) == 0.0


def test_trim_and_cosine_edge_cases() -> None:
    """预算裁剪确实生效，并对零向量安全返回零相似度。"""
    text, truncated = trim_to_token_budget("这是一个很长的中文上下文" * 100, 64)
    assert truncated
    assert "已按上下文预算截断" in text
    assert cosine_similarity([0.0, 0.0], [1.0, 0.0]) == 0.0


def test_local_embedding_runs_hybrid_without_remote_permission() -> None:
    """本地 ONNX 向量模型（is_local=True）无需开启远程外发即可直接启用混合检索。"""
    local_client = FakeEmbeddingClient()
    local_client.is_local = True  # type: ignore[attr-defined]
    result = retrieve_context(_request(allow_remote_embedding=False), local_client)
    assert result.usage.mode == "HYBRID"
    assert len(result.new_embeddings) == 3


def test_empty_candidate_list_returns_safe_empty_result() -> None:
    """无候选时返回空结果，不要求远端服务配置。"""
    result = retrieve_context(_request(documents=[]), None)
    assert result.items == []
    assert result.used_tokens == 0
    assert result.usage.mode == "BM25_ONLY"

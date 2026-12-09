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


def test_synonym_reranking_recovers_h02_decision_without_embeddings() -> None:
    """同义召回候选进入重排后，未提交草稿决策应超过词面相似的干扰记录。"""
    documents = [
        {"doc_id": 1, "source_type": "decision", "source_id": "D-draft", "title": "进程重启的临时编辑策略", "content": "进程终止后，下次启动必须还原未提交的草稿。", "content_hash": "a" * 64, "bm25_rank": 1},
        {"doc_id": 2, "source_type": "decision", "source_id": "D-tray", "title": "关掉软件前的托盘提示", "content": "退出前显示托盘图标变化提示。", "content_hash": "b" * 64, "bm25_rank": 2},
        {"doc_id": 3, "source_type": "task", "source_id": "T-window", "title": "再打开时恢复窗口尺寸", "content": "恢复主窗口上次的宽度和高度。", "content_hash": "c" * 64, "bm25_rank": 3},
        {"doc_id": 4, "source_type": "task", "source_id": "T-filter", "title": "刚写的筛选词历史", "content": "保留最近用过的搜索词，供下次筛选。", "content_hash": "d" * 64, "bm25_rank": 4},
        {"doc_id": 5, "source_type": "issue", "source_id": "I-preview", "title": "预览内容还在吗", "content": "预览窗支持显示之前已经发布的报告。", "content_hash": "e" * 64, "bm25_rank": 5},
        {"doc_id": 6, "source_type": "snapshot", "source_id": "S-logs", "title": "关掉软件后的日志轮转", "content": "程序退出时归档本轮诊断日志。", "content_hash": "f" * 64, "bm25_rank": 6},
    ]
    result = retrieve_context(_request(
        query="关掉软件再打开，刚写的内容还在吗",
        token_budget=600,
        top_k=4,
        documents=documents,
    ), None)
    assert result.usage.mode == "BM25_ONLY"
    assert result.items[0].source_id == "D-draft"
    assert "D-draft" in {item.source_id for item in result.items}
    assert len(result.items) <= 4


def test_synonym_reranking_does_not_change_unrelated_query_order() -> None:
    """没有命中同义组时，原有 BM25 排序和候选集合保持不变。"""
    result = retrieve_context(_request(), None)
    assert [item.source_id for item in result.items] == ["decision-2", "project-1", "issue-3"]


def test_process_lifecycle_queries_do_not_add_draft_synonyms() -> None:
    """部署、重连和端口查询未提及未保存内容时，不得注入草稿恢复语义。"""
    for query in (
        "关闭软件后启动服务的时间要求",
        "进程退出后启动数据库重连",
        "退出程序后重新启动迁移任务",
    ):
        result = retrieve_context(_request(
            query=query,
            token_budget=600,
            top_k=2,
            documents=[
                {"doc_id": 1, "source_type": "decision", "source_id": "port", "title": "端口绑定策略", "content": "桌面程序释放监听端口后，后台服务必须重新绑定 8080 端口。", "content_hash": "a" * 64, "bm25_rank": 1},
                {"doc_id": 2, "source_type": "decision", "source_id": "draft", "title": "进程重启的临时编辑策略", "content": "进程终止后，下次启动必须还原未提交的草稿。", "content_hash": "b" * 64, "bm25_rank": 2},
            ],
        ), None)
        assert result.items[0].source_id == "port", query
        assert [item.source_id for item in result.items] == ["port", "draft"]


def test_empty_candidate_list_returns_safe_empty_result() -> None:
    """无候选时返回空结果，不要求远端服务配置。"""
    result = retrieve_context(_request(documents=[]), None)
    assert result.items == []
    assert result.used_tokens == 0
    assert result.usage.mode == "BM25_ONLY"

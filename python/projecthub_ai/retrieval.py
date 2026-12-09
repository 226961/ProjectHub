"""2B 混合检索核心：向量余弦相似度、RRF 融合排序、自动降级与 Token 预算裁剪。"""

from __future__ import annotations

import math
import time

from .llm_client import EmbeddingClient, ModelInvocationError
from .schemas import (
    ComputedEmbeddingItem,
    RetrievalDocumentInput,
    RetrievalUsageStats,
    RetrieveContextRequest,
    RetrieveContextResult,
    RetrievedResultItem,
)
from .text_query import matching_synonym_groups

RRF_K = 60
EMBEDDING_TEXT_MAX_CHARS = 3000
EMBEDDING_BATCH_SIZE = 32


def estimate_tokens(text: str) -> int:
    """轻量估算中英文混合文本 Token 数（CJK 按 0.7 token/字，ASCII 按 0.28 token/字符估算）。"""
    if not text:
        return 0
    cjk = 0
    other = 0
    for ch in text:
        code = ord(ch)
        if 0x4E00 <= code <= 0x9FFF or 0x3000 <= code <= 0x303F or 0xFF00 <= code <= 0xFFEF:
            cjk += 1
        else:
            other += 1
    return max(1, math.ceil(cjk * 0.7 + other * 0.28))


def trim_to_token_budget(text: str, max_tokens: int) -> tuple[str, bool]:
    """按估算 Token 上限安全截断文本，返回 (截断后文本, 是否截断)。"""
    cleaned = text.strip()
    if estimate_tokens(cleaned) <= max_tokens:
        return cleaned, False

    suffix = " …[已按上下文预算截断]"
    usable_budget = max(8, max_tokens - estimate_tokens(suffix))
    low, high = 0, len(cleaned)
    best = 0
    while low <= high:
        mid = (low + high) // 2
        if estimate_tokens(cleaned[:mid]) <= usable_budget:
            best = mid
            low = mid + 1
        else:
            high = mid - 1

    if best <= 0:
        return cleaned[:16] + suffix, True
    return cleaned[:best].rstrip() + suffix, True


def cosine_similarity(vec_a: list[float], vec_b: list[float]) -> float:
    """计算两个同维向量的余弦相似度；零向量或维度不一致返回 0.0。"""
    if not vec_a or len(vec_a) != len(vec_b):
        return 0.0
    dot = sum(a * b for a, b in zip(vec_a, vec_b))
    norm_a = math.sqrt(sum(a * a for a in vec_a))
    norm_b = math.sqrt(sum(b * b for b in vec_b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def _format_embedding_input(doc: RetrievalDocumentInput) -> str:
    combined = f"{doc.title}\n{doc.content}".strip()
    return combined[:EMBEDDING_TEXT_MAX_CHARS]


def _compute_lexical_overlap(query: str, doc: RetrievalDocumentInput) -> float:
    """计算单个查询变体与文档的字符 2-gram 重合度，供同义重排取最大值。"""
    q = "".join(query.lower().split())
    text = "".join(f"{doc.title} {doc.content}".lower().split())
    if not q or not text:
        return 0.0
    if len(q) == 1:
        return 1.0 if q in text else 0.0
    grams = {q[i : i + 2] for i in range(len(q) - 1)}
    if not grams:
        return 0.0
    hits = sum(1 for g in grams if g in text)
    return hits / len(grams)


def retrieve_context(
    request: RetrieveContextRequest,
    embedding_client: EmbeddingClient | None = None,
) -> RetrieveContextResult:
    """执行混合检索（BM25 + Vector RRF）；无向量配置或远程失败时自动平滑降级为 BM25。"""
    start_ms = time.perf_counter()
    docs = request.documents
    if not docs:
        return RetrieveContextResult(
            items=[],
            used_tokens=0,
            token_budget=request.token_budget,
            new_embeddings=[],
            usage=RetrievalUsageStats(
                mode="BM25_ONLY",
                fallback_reason="项目暂无可检索历史记录",
            ),
        )

    mode: str = "BM25_ONLY"
    embedding_model: str | None = None
    embedded_count = 0
    input_tokens = 0
    fallback_reason: str | None = None
    new_embeddings: list[ComputedEmbeddingItem] = []
    vector_ranks: dict[int, int] = {}

    if embedding_client is None:
        fallback_reason = (
            "未开启远程向量外发，使用本地全文检索"
            if not request.allow_remote_embedding
            else "未配置 PROJECTHUB_EMBEDDING_MODEL 或密钥，自动降级为本地全文检索"
        )
    elif not request.allow_remote_embedding and not getattr(embedding_client, "is_local", False):
        fallback_reason = "未开启远程向量外发，使用本地全文检索"
    else:
        try:
            missing_docs = [doc for doc in docs if not doc.embedding]
            texts_to_embed = [request.query[:EMBEDDING_TEXT_MAX_CHARS]] + [
                _format_embedding_input(doc) for doc in missing_docs
            ]
            all_vectors: list[list[float]] = []
            model_used = embedding_client.model_name
            for start in range(0, len(texts_to_embed), EMBEDDING_BATCH_SIZE):
                batch = texts_to_embed[start : start + EMBEDDING_BATCH_SIZE]
                resp = embedding_client.embed(batch)
                all_vectors.extend(resp.vectors)
                input_tokens += resp.input_tokens
                model_used = resp.model or model_used

            query_vec = all_vectors[0]
            doc_vectors: dict[int, list[float]] = {}
            for doc in docs:
                if doc.embedding:
                    doc_vectors[doc.doc_id] = doc.embedding
            for doc, vec in zip(missing_docs, all_vectors[1:]):
                doc_vectors[doc.doc_id] = vec
                new_embeddings.append(
                    ComputedEmbeddingItem(
                        doc_id=doc.doc_id,
                        content_hash=doc.content_hash,
                        embedding_model=model_used,
                        embedding=vec,
                    )
                )

            embedded_count = len(missing_docs)
            scored_vecs: list[tuple[float, int]] = []
            for doc in docs:
                sim = cosine_similarity(query_vec, doc_vectors.get(doc.doc_id, []))
                if sim > 0.05:
                    scored_vecs.append((sim, doc.doc_id))
            scored_vecs.sort(key=lambda item: (-item[0], item[1]))
            for rank_idx, (_, doc_id) in enumerate(scored_vecs, start=1):
                vector_ranks[doc_id] = rank_idx

            mode = "HYBRID"
            embedding_model = model_used
        except ModelInvocationError as exc:
            fallback_reason = f"{exc}；已自动降级为本地全文检索"
            new_embeddings = []
            vector_ranks = {}

    allowed_sources = set(request.source_types)
    filtered_docs = [doc for doc in docs if not allowed_sources or doc.source_type in allowed_sources]

    # Only candidates already recalled by FTS or the bounded local fallback remain eligible.
    active_groups = matching_synonym_groups(request.query)
    # Expand only groups activated by the query; single-group queries stay literal.
    group_variants = active_groups if len(active_groups) >= 2 else []

    # RRF 融合：1/(k + bm25_rank) + 1/(k + vector_rank)，辅以本地词面重合度防止纯未命中候选混入。
    scored_candidates: list[tuple[float, RetrievalDocumentInput]] = []
    for doc in filtered_docs:
        rrf_score = 0.0
        if doc.bm25_rank is not None:
            rrf_score += 1.0 / (RRF_K + doc.bm25_rank)
        v_rank = vector_ranks.get(doc.doc_id)
        if v_rank is not None:
            rrf_score += 1.0 / (RRF_K + v_rank)

        overlap = _compute_lexical_overlap(request.query, doc)
        if group_variants:
            matched_group_count = sum(
                any(phrase in f"{doc.title} {doc.content}" for phrase in group)
                for group in group_variants
            )
            # Coverage of multiple activated groups separates a true draft-lifecycle
            # decision from records matching only one part of the query.
            overlap = max(overlap, 0.5 * matched_group_count / len(group_variants))
        if mode == "BM25_ONLY" and doc.bm25_rank is None and overlap > 0.0:
            rrf_score += 0.008 * overlap
        elif rrf_score > 0.0:
            rrf_score += 0.001 * overlap

        # 项目核心记忆在混合检索中给予温和保底权重，确保项目全局约束不因措辞差异完全丢失。
        if doc.source_type == "memory" and rrf_score == 0.0 and doc.content.strip():
            rrf_score = 0.002

        if rrf_score > 0.0:
            scored_candidates.append((rrf_score, doc))

    scored_candidates.sort(key=lambda pair: (-pair[0], pair[1].doc_id))

    selected: list[RetrievedResultItem] = []
    used_tokens = 0
    for score, doc in scored_candidates:
        if len(selected) >= request.top_k:
            break
        remaining = request.token_budget - used_tokens
        header_tokens = estimate_tokens(f"[{doc.source_type}] {doc.title}") + 4
        if remaining <= header_tokens + 16:
            break
        content_budget = min(remaining - header_tokens, max(80, request.token_budget // 2))
        trimmed_content, was_truncated = trim_to_token_budget(doc.content, content_budget)
        item_tokens = header_tokens + estimate_tokens(trimmed_content)
        used_tokens += item_tokens
        selected.append(
            RetrievedResultItem(
                doc_id=doc.doc_id,
                content_hash=doc.content_hash,
                source_type=doc.source_type,
                source_id=doc.source_id,
                title=doc.title,
                content=trimmed_content,
                score=round(score, 6),
                bm25_rank=doc.bm25_rank,
                vector_rank=vector_ranks.get(doc.doc_id),
                truncated=was_truncated,
            )
        )

    latency_ms = max(0, int((time.perf_counter() - start_ms) * 1000))
    return RetrieveContextResult(
        items=selected,
        used_tokens=used_tokens,
        token_budget=request.token_budget,
        new_embeddings=new_embeddings,
        usage=RetrievalUsageStats(
            mode=mode,  # type: ignore[arg-type]
            embedding_model=embedding_model,
            embedded_count=embedded_count,
            input_tokens=input_tokens,
            latency_ms=latency_ms,
            fallback_reason=fallback_reason,
        ),
    )

"""真实环境下的混合检索实测脚本（未配置真实向量模型与密钥时自动跳过）。

用法示例:
  export PROJECTHUB_EMBEDDING_MODEL=text-embedding-3-small
  export PROJECTHUB_EMBEDDING_API_KEY=...   # 或 PROJECTHUB_LLM_API_KEY / OPENAI_API_KEY
  export PROJECTHUB_EMBEDDING_BASE_URL=...  # 可选，不设则回退到 LLM/OPENAI_BASE_URL
  cd python && uv run pytest tests/verify_real_retrieval.py -s
"""

from __future__ import annotations

import pytest

from projecthub_ai.llm_client import EmbeddingConfig, OpenAIEmbeddingClient
from projecthub_ai.retrieval import retrieve_context
from projecthub_ai.schemas import RetrieveContextRequest


def test_real_embedding_retrieval_flow() -> None:
    """使用真实 OpenAI 兼容 /v1/embeddings 验证混合检索、RRF 排序与向量回传。"""
    config = EmbeddingConfig.from_env_optional()
    if config is None:
        pytest.skip(
            "未检测到完整向量配置（需 PROJECTHUB_EMBEDDING_MODEL 与 "
            "PROJECTHUB_EMBEDDING_API_KEY/PROJECTHUB_LLM_API_KEY/OPENAI_API_KEY），跳过真实向量实测"
        )

    client = OpenAIEmbeddingClient(config)
    request = RetrieveContextRequest.model_validate(
        {
            "query": "数据库连接互斥与并发锁怎么处理",
            "allow_remote_embedding": True,
            "token_budget": 240,
            "top_k": 3,
            "documents": [
                {
                    "doc_id": 1,
                    "source_type": "decision",
                    "source_id": "dec-lock",
                    "title": "跨进程互斥方案",
                    "content": "桌面端与 MCP Server 共用 SQLite 跨进程文件锁，确保写操作串行化与 WAL 一致性。",
                    "content_hash": "a" * 64,
                    "bm25_rank": 2,
                },
                {
                    "doc_id": 2,
                    "source_type": "memory",
                    "source_id": "mem-ui",
                    "title": "前端界面主题",
                    "content": "使用 React 19 与灰绿色调面板展示检验舱和阶段任务列表。",
                    "content_hash": "b" * 64,
                    "bm25_rank": 1,
                },
                {
                    "doc_id": 3,
                    "source_type": "issue",
                    "source_id": "iss-eval",
                    "title": "离线评测样本规范",
                    "content": "离线 Eval 样本全部使用合成脱敏数据，不导入个人项目记录。",
                    "content_hash": "c" * 64,
                    "bm25_rank": None,
                },
            ],
        }
    )

    result = retrieve_context(request, client)

    assert result.usage.mode == "HYBRID"
    assert result.usage.fallback_reason is None
    assert result.usage.embedded_count == 3
    assert len(result.new_embeddings) == 3
    assert result.used_tokens <= result.token_budget
    assert result.items
    assert result.items[0].source_id == "dec-lock"
    assert result.items[0].vector_rank == 1

    print(
        f"\n[实测通过] mode={result.usage.mode} model={result.usage.embedding_model} "
        f"input_tokens={result.usage.input_tokens} latency_ms={result.usage.latency_ms} "
        f"top1={result.items[0].source_id} score={result.items[0].score}"
    )

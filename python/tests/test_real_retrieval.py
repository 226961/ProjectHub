"""真实环境下的混合检索实测脚本（优先使用本地 bge-m3，其次兜底远程 API Key；均无则跳过）。

用法示例:
  # 方式 1：本地 ONNX 向量模型
  # 优先读取环境变量；未设置时回退到项目内 data/models/bge-m3（data/ 已被 Git 忽略）。
  export PROJECTHUB_LOCAL_EMBEDDING_DIR="/path/to/bge-m3"
  cd python && uv run pytest tests/test_real_retrieval.py -s

  # 方式 2：远程 OpenAI 兼容 /v1/embeddings 兜底
  export PROJECTHUB_EMBEDDING_MODEL=text-embedding-3-small
  export PROJECTHUB_EMBEDDING_API_KEY=...
  cd python && uv run pytest tests/test_real_retrieval.py -s

  # CI 必测模式：只允许本地模型，模型或依赖缺失时直接失败，不再跳过
  export PROJECTHUB_REQUIRE_LOCAL_EMBEDDING=1
"""

from __future__ import annotations

import os
from pathlib import Path
from unittest.mock import Mock

import pytest

from projecthub_ai.local_embedding import resolve_embedding_client
from projecthub_ai.retrieval import retrieve_context
from projecthub_ai.schemas import RetrieveContextRequest


# 项目内默认模型缓存目录：按本文件位置定位项目根，不依赖执行 pytest 时的工作目录。
# 与 .github/workflows/ci.yml 中的 BGE_M3_MODEL_DIR 默认值保持一致。
PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DEV_BGE_M3_DIR = PROJECT_ROOT / "data" / "models" / "bge-m3"
# 设为 1 时进入必测模式：CI 用它保证“通过”代表本地模型真实推理过，而不是被跳过或走了远程兜底。
REQUIRE_LOCAL_ENV = "PROJECTHUB_REQUIRE_LOCAL_EMBEDDING"


def test_real_embedding_retrieval_flow() -> None:
    """使用本地 bge-m3 或远程 API Key 兜底验证混合检索、RRF 排序与向量回传。

    必测模式下禁止远程兜底；本地模型目录、ONNX 文件或推理依赖缺失时测试失败而不是跳过。
    """
    require_local = os.environ.get(REQUIRE_LOCAL_ENV, "").strip() == "1"
    # 目录优先级：环境变量 → 项目内默认缓存（存在时）→ 不传本地目录，交给远程配置兜底。
    local_dir = os.environ.get("PROJECTHUB_LOCAL_EMBEDDING_DIR", "").strip()
    if not local_dir and DEFAULT_DEV_BGE_M3_DIR.is_dir():
        local_dir = str(DEFAULT_DEV_BGE_M3_DIR)

    client = resolve_embedding_client(
        allow_remote=not require_local,
        local_dir=local_dir or None,
    )
    if require_local and not getattr(client, "is_local", False):
        pytest.fail(
            f"{REQUIRE_LOCAL_ENV}=1 但本地向量模型不可用：目录={local_dir or '未配置'}。"
            "请确认 onnx/model.onnx、onnx/tokenizer.json 存在，并已用 --extra local-embedding 安装推理依赖。"
        )
    if client is None:
        pytest.skip(
            "未检测到本地向量模型（PROJECTHUB_LOCAL_EMBEDDING_DIR）或远程向量配置，"
            "跳过真实向量实测"
        )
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


@pytest.mark.parametrize(
    ("env_value", "cache_exists", "expected_dir"),
    [
        (None, True, "cache"),
        ("", True, "cache"),
        ("   ", True, "cache"),
        (None, False, None),
        ("", False, None),
        ("custom-model", True, "custom-model"),
        ("  custom-model  ", True, "custom-model"),
        ("custom-model", False, "custom-model"),
    ],
)
def test_real_embedding_directory_resolution(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    env_value: str | None,
    cache_exists: bool,
    expected_dir: str | None,
) -> None:
    """不加载模型，验证环境变量优先、空值回退及缓存缺失时的兜底参数。"""
    monkeypatch.delenv(REQUIRE_LOCAL_ENV, raising=False)
    cache_dir = tmp_path / "bge-m3"
    if cache_exists:
        cache_dir.mkdir()
    if env_value is None:
        monkeypatch.delenv("PROJECTHUB_LOCAL_EMBEDDING_DIR", raising=False)
    else:
        monkeypatch.setenv("PROJECTHUB_LOCAL_EMBEDDING_DIR", env_value)
    monkeypatch.setattr(f"{__name__}.DEFAULT_DEV_BGE_M3_DIR", cache_dir)
    resolver = Mock(return_value=None)
    monkeypatch.setattr(f"{__name__}.resolve_embedding_client", resolver)

    with pytest.raises(pytest.skip.Exception, match="跳过真实向量实测"):
        test_real_embedding_retrieval_flow()

    resolver.assert_called_once_with(
        allow_remote=True,
        local_dir=str(cache_dir) if expected_dir == "cache" else expected_dir,
    )


def test_real_embedding_default_directory_is_project_local(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    """默认缓存应位于项目内，且不受执行测试时的工作目录影响。"""
    monkeypatch.chdir(tmp_path)
    project_root = Path(__file__).resolve().parents[2]
    assert DEFAULT_DEV_BGE_M3_DIR.is_relative_to(project_root)
    assert DEFAULT_DEV_BGE_M3_DIR.name == "bge-m3"


@pytest.mark.parametrize("client_kind", ["missing", "remote"])
def test_required_mode_fails_instead_of_skipping(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    client_kind: str,
) -> None:
    """必测模式下拿不到本地模型（或只拿到远程客户端）必须失败，且不允许请求远程兜底。"""
    monkeypatch.setenv(REQUIRE_LOCAL_ENV, "1")
    monkeypatch.delenv("PROJECTHUB_LOCAL_EMBEDDING_DIR", raising=False)
    monkeypatch.setattr(f"{__name__}.DEFAULT_DEV_BGE_M3_DIR", tmp_path / "missing")
    client = None if client_kind == "missing" else Mock(is_local=False)
    resolver = Mock(return_value=client)
    monkeypatch.setattr(f"{__name__}.resolve_embedding_client", resolver)

    with pytest.raises(pytest.fail.Exception, match="本地向量模型不可用"):
        test_real_embedding_retrieval_flow()

    resolver.assert_called_once_with(allow_remote=False, local_dir=None)

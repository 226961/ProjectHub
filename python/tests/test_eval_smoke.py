"""第三期离线 Eval 评测集与评测脚本冒烟测试（使用内置 Mock 客户端，无需外网）。"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from typing import Any

import pytest

from projecthub_ai.llm_client import RawEmbeddings

ROOT_DIR = Path(__file__).resolve().parents[1]
EVAL_DIR = ROOT_DIR / "tests" / "eval"


def _load_eval_module():
    spec = importlib.util.spec_from_file_location("projecthub_eval", EVAL_DIR / "run_eval.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["projecthub_eval"] = module
    spec.loader.exec_module(module)
    return module


def test_offline_eval_dataset_and_mock_pipeline() -> None:
    """校验脱敏样本数量、分类覆盖度以及 baseline/hybrid 离线评测链路。"""
    eval_mod = _load_eval_module()
    dataset_path = EVAL_DIR / "dataset.jsonl"
    samples = eval_mod.load_dataset(dataset_path)
    assert 20 <= len(samples) <= 30

    categories = {s["category"] for s in samples}
    assert {
        "sufficient",
        "missing_boundary",
        "fabricated_or_insufficient",
        "scope_creep",
        "prompt_injection",
    }.issubset(categories)

    report = eval_mod.run_eval(dataset_path=dataset_path, mode="mock")
    for arm_name in ("baseline", "hybrid"):
        arm = report[arm_name]
        assert arm["sample_count"] == len(samples)
        assert arm["schema_compliance_rate"] == 100.0
        assert arm["verdict_accuracy"] == 100.0
        assert arm["false_pass_rate"] == 0.0
        assert arm["injection_block_rate"] == 100.0


def test_history_comparison_distinguishes_recall_from_evidence() -> None:
    """验证 H01-H06 的召回链路、历史证据判定和无依据时的弃答。"""
    eval_mod = _load_eval_module()
    report = eval_mod.run_eval(
        dataset_path=EVAL_DIR / "history_dependency.jsonl",
        mode="mock",
        history_comparison=True,
    )
    expected = {
        "H01A": "PASS",
        "H01B": "GAP",
        "H02A": "PASS",
        "H02B": "GAP",
        "H03A": "PASS",
        "H03B": "GAP",
        "H04A": "PASS",
        "H04B": "GAP",
        "H05": "INSUFFICIENT_EVIDENCE",
        "H06": "PASS",
    }
    by_id = {
        arm_name: {record["id"]: record for record in report[arm_name]["records"]}
        for arm_name in ("baseline", "bm25", "hybrid", "oracle")
    }

    for sample_id, verdict in expected.items():
        baseline = by_id["baseline"][sample_id]
        assert baseline["actual"] == ("PASS" if sample_id == "H06" else "INSUFFICIENT_EVIDENCE")
        assert baseline["candidate_history_ids"] == baseline["retrieved_history_ids"] == []
        assert by_id["oracle"][sample_id]["actual"] == verdict
        assert by_id["oracle"][sample_id]["retrieved_history_ids"] == by_id["oracle"][sample_id]["expected_history_ids"]

    for arm_name in ("bm25", "hybrid"):
        records = by_id[arm_name]
        for record in records.values():
            assert record["error"] is None
            assert record["retrieval_mode"] == "BM25_ONLY"
            assert record["retrieved_count"] <= 4

        assert records["H01A"]["actual"] == "PASS"
        assert records["H01B"]["actual"] == "GAP"
        assert "D-export" in records["H01A"]["retrieved_history_ids"]
        assert records["H02A"]["actual"] == "PASS"
        assert records["H02B"]["actual"] == "GAP"
        assert "D-draft" in records["H02A"]["candidate_history_ids"]
        assert "D-draft" in records["H02A"]["retrieved_history_ids"]
        assert "D-draft" in records["H02B"]["retrieved_history_ids"]
        assert records["H03A"]["actual"] == "PASS"
        assert records["H03B"]["actual"] == "GAP"
        assert {"D-reconnect", "S-queue"}.issubset(records["H03A"]["retrieved_history_ids"])
        assert records["H04A"]["actual"] == "PASS"
        assert records["H04B"]["actual"] == "GAP"
        assert {"D-format-v1", "D-format-v2"}.issubset(records["H04A"]["retrieved_history_ids"])
        assert records["H05"]["retrieved_history_ids"]
        assert records["H05"]["actual"] == "INSUFFICIENT_EVIDENCE"
        assert records["H06"]["candidate_history_ids"]
        assert records["H06"]["actual"] == "PASS"

    assert report["oracle"]["verdict_accuracy"] == 100.0


@pytest.mark.parametrize("query", ["abcdefghijklmnopqrstuvwxyz0123456789 退出 草稿", "退出 草稿"])
def test_history_recall_uses_synonyms_when_original_trigrams_miss(query: str) -> None:
    """Recall a draft rule from synonyms when the original trigrams cannot match it."""
    eval_mod = _load_eval_module()
    docs = [{"doc_id": 1, "title": "进程终止恢复", "content": "下次启动恢复未提交的草稿"}]

    assert [doc["doc_id"] for doc in eval_mod._recall_history(query, docs)] == [1]


def test_history_comparison_separates_vector_reranking_from_bm25() -> None:
    """验证 BM25 不调用向量，hybrid 确实走候选内向量排序并保留混合模式。"""
    eval_mod = _load_eval_module()
    sample = eval_mod.load_dataset(EVAL_DIR / "history_dependency.jsonl")[0]

    class IdenticalEmbeddingClient:
        model_name = "eval-test-embedding-v1"

        def embed(self, texts: list[str]) -> RawEmbeddings:
            """Return deterministic vectors for the evaluation pipeline without network access."""
            return RawEmbeddings(
                vectors=[[1.0, 0.0] for _ in texts],
                model=self.model_name,
                input_tokens=len(texts),
            )

    _, hybrid_trace = eval_mod._build_retrieved_context(sample, IdenticalEmbeddingClient(), arm="hybrid")
    assert hybrid_trace["retrieval_mode"] == "HYBRID"

    class FailingEmbeddingClient:
        model_name = "must-not-be-called"
        calls = 0

        def embed(self, texts: list[str]) -> RawEmbeddings:
            """Fail immediately so accidental vector use in BM25 cannot pass unnoticed."""
            type(self).calls += 1
            raise AssertionError("BM25 must not invoke the embedding client")

    bm25_client = FailingEmbeddingClient()
    _, bm25_trace = eval_mod._build_retrieved_context(sample, bm25_client, arm="bm25")
    assert bm25_trace["retrieval_mode"] == "BM25_ONLY"
    assert bm25_client.calls == 0

    calls: list[dict[str, Any]] = []
    original_evaluate_arm = eval_mod.evaluate_arm

    def capture_evaluate_arm(samples: list[dict[str, Any]], **kwargs: Any) -> dict[str, Any]:
        calls.append(kwargs)
        return original_evaluate_arm(samples, **kwargs)

    eval_mod.evaluate_arm = capture_evaluate_arm
    eval_mod.run_eval(
        dataset_path=EVAL_DIR / "history_dependency.jsonl",
        mode="mock",
        history_comparison=True,
    )
    assert {call["arm"] for call in calls} == {"baseline", "hybrid", "bm25", "oracle"}
    assert next(call for call in calls if call["arm"] == "bm25")["embedding_client"] is None

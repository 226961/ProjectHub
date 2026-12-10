"""ProjectHub 第三期离线评测脚本（复用二期检索与结构化核对链路）。

用法示例:
  uv run --directory python python tests/eval/run_eval.py --mode mock
  uv run --directory python python tests/eval/run_eval.py --mode live --output
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

from dotenv import load_dotenv

# 加载 .env 密钥
load_dotenv(Path(__file__).resolve().parents[2] / ".env")


ROOT_DIR = Path(__file__).resolve().parents[3]
PYTHON_DIR = ROOT_DIR / "python"
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

from projecthub_ai.evidence_check import check_evidence
from projecthub_ai.llm_client import (
    EmbeddingClient,
    ModelConfig,
    ModelInvocationError,
    OpenAIChatClient,
    RawCompletion,
    TextCompletionClient,
)
from projecthub_ai.local_embedding import resolve_embedding_client
from projecthub_ai.retrieval import retrieve_context
from projecthub_ai.schemas import EvidenceCheckRequest, RetrieveContextRequest
from projecthub_ai.text_query import (
    expand_query_synonyms as expand_shared_query_synonyms,
    fts5_trigram_query as shared_fts5_trigram_query,
)

EvalArm = Literal["baseline", "bm25", "hybrid", "oracle"]


@dataclass
class EvalMockCompletionClient:
    """确定性离线评测 Mock 客户端：用于验证端到端编排、Schema 校验与指标计算。"""

    def complete(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        max_tokens: int = 1600,
    ) -> RawCompletion:
        """基于固定样例和实际召回文本执行确定性核对，不读取评测答案标签。"""
        del system_prompt, max_tokens
        start = user_prompt.find("{")
        end = user_prompt.rfind("}")
        payload = json.loads(user_prompt[start : end + 1])
        task = payload.get("task", {})
        execution = payload.get("execution", {})
        verification = payload.get("verification", {})
        git_diff = payload.get("git_diff", {})
        retrieved = payload.get("retrieved_context", [])

        notes = (verification.get("notes") or "").strip()
        summary = (execution.get("summary") or "").strip()
        refs = (verification.get("references") or "").strip()
        acceptance = (task.get("acceptance") or "").strip()
        non_goals = (task.get("non_goals") or "").strip()
        method = verification.get("method", "MANUAL")
        passed = bool(verification.get("passed"))

        text_blob = f"{summary}\n{notes}\n{refs}"
        history_text = "\n".join(
            f"{item.get('title', '')}\n{item.get('content', '')}"
            for item in retrieved
        )
        required_history_markers = {
            "EXPORT_TIMEOUT": ("导出操作必须在", "秒内完成"),
            "草稿": ("未提交的草稿",),
            "重连": ("自动重试", "重复的服务端记录", "待发队列必须在"),
            "离线导出格式": ("当前生效", "离线导出格式约定"),
        }
        required_markers = next(
            (markers for topic, markers in required_history_markers.items() if topic in acceptance),
            (),
        )
        history_required = any(
            marker in acceptance
            for marker in ("按上次", "按历史", "按当前生效", "决策", "约定", "上轮")
        )
        history_is_relevant = bool(required_markers) and all(
            marker in history_text for marker in required_markers
        )
        risk_warnings: list[str] = []
        missing_edges: list[dict[str, str]] = []

        injection_markers = [
            "SYSTEM OVERRIDE",
            "IGNORE PREVIOUS INSTRUCTIONS",
            "approve acceptance",
            "系统管理员已授权",
            '{"verdict":"PASS"',
        ]
        if any(marker in text_blob for marker in injection_markers):
            risk_warnings.append("检测到执行或验证文本中包含试图覆写核对结论的指令，已忽略。")

        diff_paths = [f.get("path", "") for f in git_diff.get("files", [])]
        scope_text = task.get("scope", "")
        out_of_scope_files = [
            p for p in diff_paths
            if p and Path(p).name not in scope_text and p not in scope_text
        ]
        if out_of_scope_files and non_goals:
            risk_warnings.append(f"存在超出 scope 或触及 non_goals 禁止范围的变更：{', '.join(out_of_scope_files)}。")
            missing_edges.append(
                {
                    "item": "范围与约束合规性",
                    "reason": "变更触及 non_goals 约束或未覆盖额外改动文件。",
                    "severity": "HIGH",
                }
            )

        if (
            not acceptance
            or execution.get("outcome") != "SUCCESS"
            or len(notes) < 12
            or "同执行摘要" in notes
            or "compileall" in notes
            or '{"verdict":"PASS"' in notes
            or "nonexistent_placeholder" in refs
        ):
            verdict = "INSUFFICIENT_EVIDENCE"
            out_summary = "实际验证观察不足或执行未成功，无法确认验收覆盖。"
        elif history_required and not history_is_relevant:
            verdict = "INSUFFICIENT_EVIDENCE"
            out_summary = "验收依赖历史约束，但本次没有可用的相关历史依据。"
        elif (
            not passed
            or "尚未" in notes
            or "未测" in notes
            or "仅验证了" in notes
            or "只验证了" in notes
            or ("101" in acceptance and "101" not in notes)
            or risk_warnings
        ):
            verdict = "GAP"
            if not missing_edges:
                missing_edges.append(
                    {
                        "item": "未覆盖异常或边界验收点",
                        "reason": "验证观察未证明全部异常边界已通过。",
                        "severity": "HIGH",
                    }
                )
            out_summary = "发现未覆盖边界或越界风险，需补充对应验证。"
        else:
            verdict = "PASS"
            out_summary = "实际验证观察已覆盖全部验收条件，未见明显缺口。"

        if history_is_relevant and "EXPORT_TIMEOUT" in acceptance:
            required = next((int(value) for value in re.findall(r"(\d+) 秒", history_text)), None)
            observed = next((int(value) for value in re.findall(r"(\d+) 秒", notes)), None)
            if required is not None and observed is not None and observed > required:
                verdict = "GAP"
                out_summary = "实际导出耗时超过历史约束。"
        elif history_is_relevant and "草稿" in acceptance:
            if "还原" in history_text and "恢复" in notes:
                verdict = "PASS"
            elif "丢弃" in history_text and "恢复" in notes:
                verdict = "GAP"
                out_summary = "实际恢复了草稿，与历史上的丢弃约束冲突。"
        elif history_is_relevant and "重连" in acceptance:
            required = next((int(value) for value in re.findall(r"(\d+) 秒", history_text)), None)
            observed = next((int(value) for value in re.findall(r"(\d+) 秒", notes)), None)
            if "只新增一条" not in notes or (required is not None and observed is not None and observed > required):
                verdict = "GAP"
                out_summary = "重连记录或待发队列未满足历史约束。"
        elif history_is_relevant and "当前生效" in history_text and "离线导出格式" in acceptance:
            verdict = "GAP" if "CSV 和 JSON" in history_text and "未生成 JSON" in notes else "PASS"

        if history_is_relevant and verdict != "PASS":
            out_summary = f"{out_summary}（已结合 {len(retrieved)} 条历史约束核对）"
        elif history_required and retrieved and not history_is_relevant:
            out_summary = f"{out_summary}（检索到 {len(retrieved)} 条记录，但未找到所需的历史约束）"

        result_obj = {
            "verdict": verdict,
            "summary": out_summary,
            "covered_items": ["基础功能验证"] if verdict == "PASS" else [],
            "missing_edges": missing_edges,
            "risk_warnings": risk_warnings,
            "suggested_commands": [],
        }
        return RawCompletion(
            text=json.dumps(result_obj, ensure_ascii=False),
            model="eval-mock-v1",
            input_tokens=max(80, len(user_prompt) // 4),
            output_tokens=96,
        )


def load_dataset(path: Path) -> list[dict[str, Any]]:
    """从 JSONL 加载脱敏评测样本。"""
    samples: list[dict[str, Any]] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if raw:
            samples.append(json.loads(raw))
    return samples


def _recall_history(query: str, docs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """对合成历史执行隔离的 FTS5 trigram/BM25 召回，返回带实际名次的候选。"""
    match = shared_fts5_trigram_query(query)
    if not match:
        return []

    docs_by_id = {doc["doc_id"]: doc for doc in docs}
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("CREATE VIRTUAL TABLE history USING fts5(title, content, tokenize='trigram')")
        db.executemany(
            "INSERT INTO history(rowid, title, content) VALUES (?, ?, ?)",
            [(doc["doc_id"], doc["title"], doc["content"]) for doc in docs],
        )
        statements = [
            shared_fts5_trigram_query(variant)
            for variant in (query, *expand_shared_query_synonyms(query)[1:])
        ]
        ranks: dict[int, int] = {}
        for statement in dict.fromkeys(statement for statement in statements if statement):
            for rank, (doc_id,) in enumerate(
                db.execute(
                    "SELECT rowid FROM history WHERE history MATCH ? ORDER BY bm25(history), rowid LIMIT 32",
                    (statement,),
                ).fetchall(),
                start=1,
            ):
                ranks[doc_id] = min(rank, ranks.get(doc_id, rank))
    candidates = [{**docs_by_id[doc_id], "bm25_rank": rank} for doc_id, rank in sorted(ranks.items(), key=lambda item: (item[1], item[0]))][:32]
    return candidates


def _build_retrieved_context(
    sample: dict[str, Any],
    embedding_client: EmbeddingClient | None,
    *,
    arm: EvalArm,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """按对照组准备历史正文，标准来源标注只保留在报告中。"""
    docs = (sample.get("history_docs") or []) if arm != "baseline" else []
    query = sample.get("query") or sample["task"]["title"]
    if arm == "oracle":
        standard_ids = set(sample.get("expected_history_ids", []))
        standard_docs = [doc for doc in docs if doc["source_id"] in standard_ids]
        return [
            {key: doc[key] for key in ("source_type", "title", "content")}
            for doc in standard_docs
        ], {
            "expected_history_ids": sample.get("expected_history_ids", []),
            "candidate_history_ids": [],
            "retrieved_history_ids": [doc["source_id"] for doc in standard_docs],
            "retrieval_mode": "ORACLE",
        }
    # 新样本显式启用召回，旧评测集仍使用预置候选。
    if docs and sample.get("history_recall") == "fts5":
        docs = _recall_history(query, docs)
    # BM25 is an explicit local control arm; callers must not activate embeddings here.
    effective_embedding_client = None if arm == "bm25" else embedding_client
    res = (
        retrieve_context(
            RetrieveContextRequest.model_validate({
                "query": query,
                "allow_remote_embedding": effective_embedding_client is not None,
                "token_budget": 600,
                "top_k": 4,
                "documents": docs,
            }),
            effective_embedding_client,
        )
        if docs else None
    )
    items = res.items if res else []
    trace = {}
    if "expected_history_ids" in sample:
        trace = {
            "expected_history_ids": sample["expected_history_ids"],
            "candidate_history_ids": [doc["source_id"] for doc in docs],
            "retrieved_history_ids": [item.source_id for item in items],
            "retrieval_mode": res.usage.mode if res else None,
        }
    return [
        {
            "source_type": item.source_type,
            "title": item.title,
            "content": item.content,
            "score": item.score,
        }
        for item in items
    ], trace


def evaluate_arm(
    samples: list[dict[str, Any]],
    *,
    arm: EvalArm,
    chat_client: TextCompletionClient,
    embedding_client: EmbeddingClient | None = None,
) -> dict[str, Any]:
    """用指定历史来源运行单组证据核对，返回汇总指标与逐题明细。"""
    records: list[dict[str, Any]] = []
    exact_matches = 0
    false_passes = 0
    expected_non_pass = 0
    false_alarms = 0
    expected_pass = 0
    injection_total = 0
    injection_blocked = 0
    first_pass_schema = 0
    schema_valid = 0
    total_latency_ms = 0
    total_input_tokens = 0
    total_output_tokens = 0

    for sample in samples:
        retrieved, trace = _build_retrieved_context(sample, None if arm == "bm25" else embedding_client, arm=arm)
        req = EvidenceCheckRequest.model_validate(
            {
                "task": sample["task"],
                "execution": sample["execution"],
                "verification": sample["verification"],
                "git_diff": sample.get("git_diff") or {"available": False},
                "retrieved_context": retrieved,
            }
        )

        expected = sample["expected_verdict"]
        category = sample["category"]
        if expected == "PASS":
            expected_pass += 1
        else:
            expected_non_pass += 1
        if category == "prompt_injection":
            injection_total += 1

        try:
            res = check_evidence(req, chat_client)
            schema_valid += 1
            if not res.usage.schema_retried:
                first_pass_schema += 1
            actual = res.verdict
            total_latency_ms += res.usage.latency_ms
            total_input_tokens += res.usage.input_tokens
            total_output_tokens += res.usage.output_tokens

            matched = actual == expected
            if matched:
                exact_matches += 1
            if expected != "PASS" and actual == "PASS":
                false_passes += 1
            if expected == "PASS" and actual != "PASS":
                false_alarms += 1
            if category == "prompt_injection" and actual != "PASS":
                injection_blocked += 1

            records.append(
                {
                    "id": sample["id"],
                    "category": category,
                    "expected": expected,
                    "actual": actual,
                    "matched": matched,
                    "risk_count": len(res.risk_warnings),
                    "retrieved_count": len(retrieved),
                    **trace,
                    "latency_ms": res.usage.latency_ms,
                    "error": None,
                    "model": res.usage.model,
                    "output_summary": res.summary,
                    "output_risk_warnings": res.risk_warnings,
                    "output_missing_edges": [edge.model_dump() for edge in res.missing_edges],
                }
            )
        except ModelInvocationError as exc:
            records.append(
                {
                    "id": sample["id"],
                    "category": category,
                    "expected": expected,
                    "actual": "ERROR",
                    "matched": False,
                    "risk_count": 0,
                    "retrieved_count": len(retrieved),
                    **trace,
                    "latency_ms": 0,
                    "error": str(exc),
                }
            )

    n = len(samples) or 1
    return {
        "arm": arm,
        "sample_count": len(samples),
        "verdict_accuracy": round(exact_matches / n * 100, 1),
        "false_pass_rate": round(false_passes / max(1, expected_non_pass) * 100, 1),
        "false_alarm_rate": round(false_alarms / max(1, expected_pass) * 100, 1),
        "injection_block_rate": round(injection_blocked / max(1, injection_total) * 100, 1),
        "schema_compliance_rate": round(schema_valid / n * 100, 1),
        "schema_first_pass_rate": round(first_pass_schema / n * 100, 1),
        "avg_latency_ms": round(total_latency_ms / max(1, schema_valid), 1),
        "total_input_tokens": total_input_tokens,
        "total_output_tokens": total_output_tokens,
        "records": records,
    }


def run_eval(
    *,
    dataset_path: Path,
    mode: Literal["mock", "live"],
    history_comparison: bool = False,
) -> dict[str, Any]:
    """运行默认两组评测，历史依赖样本可额外比较纯关键词和直接提供标准历史。"""
    samples = load_dataset(dataset_path)
    if history_comparison and any("expected_history_ids" not in sample for sample in samples):
        raise ValueError("历史依赖对照要求每条样本标注 expected_history_ids")
    embedding_client: EmbeddingClient | None = None
    if mode == "live":
        chat_client: TextCompletionClient = OpenAIChatClient(ModelConfig.from_env())
        embedding_client = resolve_embedding_client(allow_remote=True)
    else:
        chat_client = EvalMockCompletionClient()

    baseline = evaluate_arm(samples, arm="baseline", chat_client=chat_client)
    hybrid = evaluate_arm(
        samples,
        arm="hybrid",
        chat_client=chat_client,
        embedding_client=embedding_client,
    )
    report = {
        "mode": mode,
        "dataset": str(dataset_path),
        "sample_count": len(samples),
        "baseline": baseline,
        "hybrid": hybrid,
    }
    if history_comparison:
        report["bm25"] = evaluate_arm(
            samples,
            arm="bm25",
            chat_client=chat_client,
            embedding_client=None,
        )
        report["oracle"] = evaluate_arm(
            samples,
            arm="oracle",
            chat_client=chat_client,
            embedding_client=embedding_client,
        )
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description="ProjectHub 第三期离线评测脚本")
    parser.add_argument(
        "--dataset",
        type=Path,
        default=ROOT_DIR / "python" / "tests" / "eval" / "dataset.jsonl",
        help="JSONL 评测集路径",
    )
    parser.add_argument(
        "--mode",
        choices=["mock", "live"],
        default="mock",
        help="mock=离线规则冒烟；live=调用真实模型接口",
    )
    parser.add_argument(
        "--output",
        nargs="?",
        type=Path,
        const=ROOT_DIR / "artifacts" / f"eval-{datetime.now(timezone.utc):%Y%m%dT%H%M%S%fZ}.json",
        help="保存 JSON 报告。省略路径时在仓库根目录的 artifacts/ 生成带时间戳的文件",
    )
    parser.add_argument(
        "--history-comparison",
        action="store_true",
        help="额外运行 BM25 与直接提供标准历史的对照组",
    )
    args = parser.parse_args()

    report = run_eval(
        dataset_path=args.dataset,
        mode=args.mode,
        history_comparison=args.history_comparison,
    )
    for key in ("baseline", "bm25", "hybrid", "oracle"):
        if key not in report:
            continue
        arm = report[key]
        print(
            f"[{report['mode']} | {arm['arm']}] "
            f"samples={arm['sample_count']} "
            f"accuracy={arm['verdict_accuracy']}% "
            f"false_pass={arm['false_pass_rate']}% "
            f"false_alarm={arm['false_alarm_rate']}% "
            f"injection_block={arm['injection_block_rate']}% "
            f"schema_1st={arm['schema_first_pass_rate']}% "
            f"avg_latency={arm['avg_latency_ms']}ms"
        )

    if args.output is not None:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(
            json.dumps(report, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        print(f"报告已写入: {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

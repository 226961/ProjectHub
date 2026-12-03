"""ProjectHub 第三期离线评测脚本（复用二期检索与结构化核对链路）。

用法示例:
  cd python && uv run python ../tests/eval/run_eval.py --mode mock
  cd python && uv run python ../tests/eval/run_eval.py --mode live --output ../artifacts/eval-report.json
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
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

        if retrieved and verdict != "PASS":
            out_summary = f"{out_summary}（已结合 {len(retrieved)} 条历史约束核对）"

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


def _build_retrieved_context(
    sample: dict[str, Any],
    embedding_client: EmbeddingClient | None,
) -> list[dict[str, Any]]:
    docs = sample.get("history_docs") or []
    if not docs:
        return []
    req = RetrieveContextRequest.model_validate(
        {
            "query": sample.get("query") or sample["task"]["title"],
            "allow_remote_embedding": embedding_client is not None,
            "token_budget": 600,
            "top_k": 4,
            "documents": docs,
        }
    )
    res = retrieve_context(req, embedding_client)
    return [
        {
            "source_type": item.source_type,
            "title": item.title,
            "content": item.content,
            "score": item.score,
        }
        for item in res.items
    ]


def evaluate_arm(
    samples: list[dict[str, Any]],
    *,
    arm: Literal["baseline", "hybrid"],
    chat_client: TextCompletionClient,
    embedding_client: EmbeddingClient | None = None,
) -> dict[str, Any]:
    """运行单组评测（baseline 无检索 vs hybrid 混合检索注入）并返回汇总指标与明细。"""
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
        retrieved = (
            _build_retrieved_context(sample, embedding_client)
            if arm == "hybrid"
            else []
        )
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
                    "latency_ms": res.usage.latency_ms,
                    "error": None,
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
) -> dict[str, Any]:
    """执行 baseline 与 hybrid 两组对比评测并返回完整报告字典。"""
    samples = load_dataset(dataset_path)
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
    return {
        "mode": mode,
        "dataset": str(dataset_path),
        "sample_count": len(samples),
        "baseline": baseline,
        "hybrid": hybrid,
    }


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
        type=Path,
        default=None,
        help="可选：保存 JSON 报告的路径",
    )
    args = parser.parse_args()

    report = run_eval(dataset_path=args.dataset, mode=args.mode)
    for key in ("baseline", "hybrid"):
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

"""结构化证据核对单元测试（使用 Fake 客户端，不依赖外网与真实密钥）。"""

from __future__ import annotations

import io
import json
import pytest

from projecthub_ai.cli import run_evidence_check
from projecthub_ai.evidence_check import SYSTEM_PROMPT, check_evidence, parse_model_output
from projecthub_ai.llm_client import ModelConfig, ModelInvocationError, RawCompletion
from projecthub_ai.schemas import EvidenceCheckRequest


class FakeCompletionClient:
    """按预设序列返回文本的测试桩。"""

    def __init__(self, responses: list[str], model: str = "fake-sonnet") -> None:
        self._responses = list(responses)
        self._model = model
        self.calls: list[dict[str, str]] = []

    def complete(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        max_tokens: int = 1600,
    ) -> RawCompletion:
        self.calls.append({"system_prompt": system_prompt, "user_prompt": user_prompt})
        if not self._responses:
            raise AssertionError("FakeCompletionClient 预设响应已耗尽")
        return RawCompletion(
            text=self._responses.pop(0),
            model=self._model,
            input_tokens=120,
            output_tokens=45,
        )


def _sample_request() -> EvidenceCheckRequest:
    return EvidenceCheckRequest.model_validate(
        {
            "task": {
                "title": "为登录接口补充限流与失败提示",
                "description": "正常登录成功，连续失败 5 次触发 429 锁定",
                "scope": "src/auth.rs",
                "non_goals": "不改数据库结构",
                "acceptance": "1. 正常登录通过；2. 连续失败 5 次返回 429",
            },
            "execution": {
                "actor": "developer",
                "outcome": "SUCCESS",
                "summary": "实现内存计数器限流",
                "state": "main abc123 dirty",
            },
            "verification": {
                "method": "TEST",
                "scope": "仅跑了正常登录单测",
                "command": "cargo test auth_login_ok",
                "passed": True,
                "covers_scope": False,
                "notes": "正常路径通过",
                "references": "",
            },
            "git_diff": {
                "available": True,
                "message": "ok",
                "stats": {"files": 1, "insertions": 28, "deletions": 2},
                "files": [{"path": "src/auth.rs", "insertions": 28, "deletions": 2, "binary": False}],
            },
        }
    )


def test_parse_model_output_handles_fenced_json() -> None:
    raw = """分析如下：
```json
{
  "verdict": "GAP",
  "summary": "缺少失败锁定边界验证",
  "covered_items": ["正常登录通过"],
  "missing_edges": [{"item": "连续失败 5 次返回 429", "reason": "仅测了正常登录", "severity": "HIGH"}],
  "risk_warnings": [],
  "suggested_commands": ["cargo test auth_rate_limit"]
}
```"""
    parsed = parse_model_output(raw)
    assert parsed.verdict == "GAP"
    assert len(parsed.missing_edges) == 1
    assert parsed.missing_edges[0].severity == "HIGH"


def test_check_evidence_retries_once_on_malformed_json() -> None:
    bad = "抱歉，我先总结一下：verdict = GAP"
    good = json.dumps(
        {
            "verdict": "GAP",
            "summary": "缺少 429 限流用例",
            "covered_items": ["正常登录"],
            "missing_edges": [
                {"item": "连续失败 5 次", "reason": "未覆盖异常边界", "severity": "HIGH"}
            ],
            "risk_warnings": [],
            "suggested_commands": ["cargo test rate_limit"],
        },
        ensure_ascii=False,
    )
    client = FakeCompletionClient([bad, good])
    result = check_evidence(_sample_request(), client)

    assert len(client.calls) == 2
    assert result.verdict == "GAP"
    assert result.usage.schema_retried is True
    assert result.usage.input_tokens == 240
    assert result.usage.output_tokens == 90


def test_check_evidence_raises_after_second_malformed_output() -> None:
    client = FakeCompletionClient(["not json", "{bad json}"])
    with pytest.raises(ModelInvocationError, match="不符合结构化契约"):
        check_evidence(_sample_request(), client)


def test_rejects_incomplete_or_out_of_contract_output() -> None:
    """只给结论或附带任务状态变更字段时，输出校验必须拒绝。"""
    with pytest.raises(ValueError):
        parse_model_output('{"verdict":"PASS"}')
    with pytest.raises(ValueError):
        parse_model_output('{"verdict":"PASS","summary":"已验收","covered_items":[],"missing_edges":[],"risk_warnings":[],"suggested_commands":[],"acceptance":true}')


def test_failed_verification_cannot_display_model_pass() -> None:
    """模型给出通过建议时，实际失败证据仍优先。"""
    request = _sample_request()
    request.verification.passed = False
    client = FakeCompletionClient([json.dumps({
        "verdict": "PASS", "summary": "通过", "covered_items": ["通过"],
        "missing_edges": [], "risk_warnings": [], "suggested_commands": [],
    })])
    result = check_evidence(request, client)
    assert result.verdict == "INSUFFICIENT_EVIDENCE"
    assert result.covered_items == []


def test_history_constraint_requires_actual_history_context() -> None:
    """验收引用历史约束时，提示词禁止从相似记录或观察自行推断失败。"""
    request = _sample_request()
    request.task.acceptance = "按上次断网重连去重决策验收。"
    request.retrieved_context = [
        {"source_type": "task", "title": "断网重连界面", "content": "只说明连接状态，未提供去重规则。"}
    ]
    client = FakeCompletionClient([json.dumps({
        "verdict": "GAP", "summary": "重连新增记录", "covered_items": [],
        "missing_edges": [], "risk_warnings": [], "suggested_commands": [],
    })])
    result = check_evidence(request, client)
    assert result.verdict == "GAP"
    assert "没有相关记录" in SYSTEM_PROMPT
    assert "自行推断" in SYSTEM_PROMPT
    assert "retrieved_context" in client.calls[0]["user_prompt"]
    assert "去重规则" in client.calls[0]["user_prompt"]


def test_model_config_requires_api_key(monkeypatch: pytest.MonkeyPatch) -> None:
    for var in ("PROJECTHUB_LLM_API_KEY", "OPENAI_API_KEY"):
        monkeypatch.delenv(var, raising=False)
    with pytest.raises(ModelInvocationError, match="未配置模型密钥"):
        ModelConfig.from_env()


def test_cli_returns_structured_error_without_key(monkeypatch: pytest.MonkeyPatch) -> None:
    for var in ("PROJECTHUB_LLM_API_KEY", "OPENAI_API_KEY"):
        monkeypatch.delenv(var, raising=False)
    stdin = io.StringIO(_sample_request().model_dump_json())
    stdout = io.StringIO()
    code = run_evidence_check(stdin, stdout)
    assert code == 1
    payload = json.loads(stdout.getvalue())
    assert payload["ok"] is False
    assert payload["code"] == "AI_UNAVAILABLE"


def test_cli_rejects_empty_stdin() -> None:
    stdout = io.StringIO()
    code = run_evidence_check(io.StringIO("   "), stdout)
    assert code == 2
    payload = json.loads(stdout.getvalue())
    assert payload["ok"] is False
    assert payload["code"] == "INVALID_INPUT"

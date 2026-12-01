"""常驻 JSONL 工作进程与本地模型复用回归；不调用外部模型服务。"""

from __future__ import annotations

import io
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from projecthub_ai import cli, local_embedding
from projecthub_ai.llm_client import ModelInvocationError, RawEmbeddings


@pytest.fixture(autouse=True)
def isolated_model_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """逐例移除模型配置，防止本机密钥或其他测试的 dotenv 污染用例。"""
    for key in list(os.environ):
        if key.startswith(("PROJECTHUB_LLM_", "PROJECTHUB_EMBEDDING_", "PROJECTHUB_LOCAL_EMBEDDING_", "OPENAI_")):
            monkeypatch.delenv(key, raising=False)


def _request() -> dict:
    """返回无需模型与数据库即可完成的本地检索请求。"""
    return {
        "query": "数据库锁", "allow_remote_embedding": False,
        "token_budget": 240, "top_k": 3, "documents": [],
    }


def _frame(request_id: int, command: str = "retrieve-context", request: dict | None = None) -> bytes:
    """将请求编码为单行 UTF-8，模拟 Rust 管道输入。"""
    return (json.dumps({"id": request_id, "command": command, "request": _request() if request is None else request}) + "\n").encode()


def test_worker_processes_multiple_requests_and_preserves_ids() -> None:
    """同一进程连续处理不同请求，遇到 EOF 正常退出。"""
    output = io.StringIO()
    assert cli.run_worker(io.BytesIO(_frame(1) + _frame(2)), output) == 0
    replies = [json.loads(line) for line in output.getvalue().splitlines()]
    assert [reply["id"] for reply in replies] == [1, 2]
    assert all(reply["ok"] for reply in replies)
    assert all(reply["result"]["usage"]["mode"] == "BM25_ONLY" for reply in replies)


@pytest.mark.parametrize("bad", [
    b"not-json\n", b"[]\n", b'{"id":true,"command":"retrieve-context","request":{}}\n',
    b'{"id":1,"command":"data:restore","request":{}}\n',
    b'{"id":1,"command":"retrieve-context","request":{},"extra":true}\n',
    b"\xff\n",
])
def test_worker_rejects_invalid_frames_without_poisoning_next_request(bad: bytes) -> None:
    """协议与命令白名单错误不执行任意动作，也不污染下一次响应。"""
    output = io.StringIO()
    assert cli.run_worker(io.BytesIO(bad + _frame(2)), output) == 0
    replies = [json.loads(line) for line in output.getvalue().splitlines()]
    assert replies[0]["ok"] is False
    assert replies[0]["code"] == "INVALID_INPUT"
    assert replies[1]["id"] == 2 and replies[1]["ok"] is True


def test_worker_model_error_does_not_end_session() -> None:
    """一次无效核对请求返回结构化错误后仍能进行本地检索。"""
    output = io.StringIO()
    assert cli.run_worker(io.BytesIO(_frame(1, "check-evidence", {}) + _frame(2)), output) == 0
    replies = [json.loads(line) for line in output.getvalue().splitlines()]
    assert replies[0]["id"] == 1 and replies[0]["ok"] is False
    assert replies[1]["id"] == 2 and replies[1]["ok"] is True


def test_worker_rejects_oversized_frame_and_stops() -> None:
    """超长输入不无限分配内存，也不把剩余片段误作下一条请求。"""
    output = io.StringIO()
    assert cli.run_worker(io.BytesIO(b"x" * (cli.MAX_WORKER_FRAME + 1)), output) == 2
    assert json.loads(output.getvalue())["code"] == "INVALID_INPUT"


def test_worker_caps_output(monkeypatch: pytest.MonkeyPatch) -> None:
    """超长结果替换为有限错误对象，保留请求编号且不输出正文。"""
    def large_result(stdin, stdout, **kwargs):
        stdout.write(json.dumps({"ok": True, "result": "x" * cli.MAX_WORKER_RESPONSE}))
        return 0

    monkeypatch.setattr(cli, "run_retrieve_context", large_result)
    output = io.StringIO()
    cli.run_worker(io.BytesIO(_frame(1)), output)
    reply = json.loads(output.getvalue())
    assert reply == {"id": 1, "ok": False, "code": "AI_INVALID_RESPONSE"}


def test_real_worker_cli_uses_jsonl_and_exits_on_parent_eof() -> None:
    """通过真实子进程验证多请求入口、即时输出和关闭输入后的正常退出。"""
    result = subprocess.run(
        [sys.executable, "-E", "-s", "-X", "utf8", "-B", "-m", "projecthub_ai.cli", "worker"],
        input=_frame(7) + _frame(8), capture_output=True,
        cwd=Path(__file__).resolve().parents[1], timeout=10, check=True,
    )
    replies = [json.loads(line) for line in result.stdout.splitlines()]
    assert [reply["id"] for reply in replies] == [7, 8]
    assert all(reply["ok"] for reply in replies)


def test_real_worker_alternates_evidence_check_and_retrieval(monkeypatch) -> None:
    """本机 HTTP 桩走真实 SDK 与工作进程，核对/检索交替时编号与结果不串包。"""
    import threading
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    calls = []
    verdict = {"verdict": "GAP", "summary": "缺少失败路径验证", "covered_items": [],
               "missing_edges": [{"item": "失败路径", "reason": "未测", "severity": "HIGH"}],
               "risk_warnings": [], "suggested_commands": []}

    class Handler(BaseHTTPRequestHandler):
        """仅接收本轮合成请求并返回兼容响应，不访问任何外部服务。"""
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = self.rfile.read(int(self.headers["Content-Length"]))
            calls.append(json.loads(body))
            response = json.dumps({
                "id": "local-test", "object": "chat.completion", "created": 0, "model": "local-test",
                "choices": [{"index": 0, "finish_reason": "stop", "message": {
                    "role": "assistant", "content": json.dumps(verdict)}}],
                "usage": {"prompt_tokens": 10, "completion_tokens": 10, "total_tokens": 20},
            }).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)

    request = {
        "task": {"title": "合成测试", "description": "测试", "scope": "测试",
                 "non_goals": "不改变状态", "acceptance": "成功和失败路径"},
        "execution": {"actor": "test", "outcome": "SUCCESS", "summary": "成功路径", "state": "test"},
        "verification": {"method": "TEST", "scope": "成功路径", "command": "test",
                         "passed": True, "covers_scope": False, "notes": "合成证据", "references": ""},
        "git_diff": {"available": False, "message": "不可用", "files": [],
                     "stats": {"files": 0, "insertions": 0, "deletions": 0}},
    }
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        monkeypatch.setenv("PROJECTHUB_LLM_BASE_URL", f"http://127.0.0.1:{server.server_port}/v1")
        monkeypatch.setenv("PROJECTHUB_LLM_API_KEY", "local-test-placeholder")
        monkeypatch.setenv("PROJECTHUB_LLM_MODEL", "local-test")
        try:
            result = subprocess.run(
                [sys.executable, "-E", "-s", "-X", "utf8", "-B", "-m", "projecthub_ai.cli", "worker"],
                input=_frame(1, "check-evidence", request) + _frame(2) + _frame(3, "check-evidence", request),
                capture_output=True, cwd=Path(__file__).resolve().parents[1], timeout=15, check=True,
            )
        finally:
            server.shutdown()
            thread.join(timeout=5)
    replies = [json.loads(line) for line in result.stdout.splitlines()]
    assert [reply["id"] for reply in replies] == [1, 2, 3]
    assert all(reply["ok"] for reply in replies), replies
    assert replies[0]["result"]["verdict"] == replies[2]["result"]["verdict"] == "GAP"
    assert replies[1]["result"]["usage"]["mode"] == "BM25_ONLY"
    assert len(calls) == 2


def test_legacy_retrieval_cli_still_accepts_single_json() -> None:
    """保留旧的一次性 JSON 协议，供已有脚本和命令行调用继续使用。"""
    result = subprocess.run(
        [sys.executable, "-E", "-s", "-X", "utf8", "-B", "-m", "projecthub_ai.cli", "retrieve-context"],
        input=json.dumps(_request()).encode(), capture_output=True,
        cwd=Path(__file__).resolve().parents[1], timeout=10, check=True,
    )
    assert json.loads(result.stdout)["ok"] is True


def test_local_cache_reuses_model_and_bounds_configurations(monkeypatch, tmp_path: Path) -> None:
    """相同配置只加载一次；切换配置替换旧模型，缓存最多保留一个实例。"""
    loaded = []

    class LocalStub:
        """记录模型构造，避免读取真实 ONNX 文件。"""
        def __init__(self, config):
            loaded.append(config)

    monkeypatch.setattr(local_embedding, "LocalBgeM3EmbeddingClient", LocalStub)
    cache = local_embedding.LocalEmbeddingCache()
    first = local_embedding.LocalEmbeddingConfig(tmp_path, tmp_path / "a.onnx", tmp_path / "tok.json")
    second = local_embedding.LocalEmbeddingConfig(tmp_path, tmp_path / "b.onnx", tmp_path / "tok.json")
    model = cache.get(first)
    assert cache.get(first) is model
    cache.get(second)
    cache.get(first)
    assert loaded == [first, second, first]


def test_local_cache_does_not_reuse_remote_permission(monkeypatch, tmp_path: Path) -> None:
    """先允许远程再禁止时，只复用本地模型，不复用带远程兜底的包装器。"""
    (tmp_path / "model.onnx").touch()
    (tmp_path / "tokenizer.json").touch()
    monkeypatch.setenv("PROJECTHUB_LOCAL_EMBEDDING_DIR", str(tmp_path))
    monkeypatch.setenv("PROJECTHUB_EMBEDDING_MODEL", "fake-embedding")
    monkeypatch.setenv("PROJECTHUB_EMBEDDING_API_KEY", "test-only-placeholder")
    loaded, remote_calls = [], []

    class LocalStub:
        """模拟本地失败，让用例能够观测是否错误外发。"""
        model_name = "local-stub"
        is_local = True

        def __init__(self, config):
            loaded.append(config)

        def embed(self, texts):
            raise ModelInvocationError("模拟本地推理失败")

    class RemoteStub:
        """仅在内存记录调用，不访问网络。"""
        model_name = "remote-stub"

        def __init__(self, config):
            pass

        def embed(self, texts):
            remote_calls.append(texts)
            return RawEmbeddings(vectors=[[1.0, 0.0]], model=self.model_name, input_tokens=1)

    monkeypatch.setattr(local_embedding, "LocalBgeM3EmbeddingClient", LocalStub)
    monkeypatch.setattr(local_embedding, "OpenAIEmbeddingClient", RemoteStub)
    cache = local_embedding.LocalEmbeddingCache()
    permitted = local_embedding.resolve_embedding_client(allow_remote=True, local_cache=cache)
    assert permitted.embed(["合成文本"]).model == "remote-stub"
    denied = local_embedding.resolve_embedding_client(allow_remote=False, local_cache=cache)
    with pytest.raises(ModelInvocationError):
        denied.embed(["不能外发的合成文本"])
    assert len(loaded) == 1
    assert remote_calls == [["合成文本"]]


def test_worker_shares_only_local_model_cache_across_requests(monkeypatch) -> None:
    """两次检索传入同一个本地缓存，同时保留各自的远程权限。"""
    calls = []

    def resolver(**kwargs):
        calls.append(kwargs)
        return None

    monkeypatch.setattr(cli, "resolve_embedding_client", resolver)
    first, second = _request(), _request()
    first["allow_remote_embedding"] = True
    cli.run_worker(io.BytesIO(_frame(1, request=first) + _frame(2, request=second)), io.StringIO())
    assert len(calls) == 2
    assert calls[0]["local_cache"] is calls[1]["local_cache"]
    assert [call["allow_remote"] for call in calls] == [True, False]

"""在不访问真实服务的情况下，检查 OpenAI SDK 序列化的请求与响应。"""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest

from projecthub_ai.llm_client import ModelConfig, OpenAIChatClient


@pytest.mark.parametrize("model, disables_thinking", [
    ("deepseek-v4.1-flash", True),
    ("provider/DeepSeek-Flash", True),
    ("gpt-4o-mini", False),
])
def test_chat_completion_disables_deepseek_thinking_only(monkeypatch, model, disables_thinking):
    """只给 DeepSeek 发送禁用思考字段；只处理响应中的最终正文。"""
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    requests = []

    class Handler(BaseHTTPRequestHandler):
        """只接收回环地址上的合成 Chat Completions 请求。"""

        def do_POST(self):
            """记录原始请求字段，并返回正文与思考分离的固定响应。"""
            requests.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            payload = json.dumps({
                "id": "test-id", "object": "chat.completion", "created": 1, "model": model,
                "choices": [{"index": 0, "finish_reason": "stop", "message": {
                    "role": "assistant", "content": '{"verdict":"PASS"}',
                    "reasoning_content": "仅用于测试：这段不是最终正文",
                }}],
                "usage": {"prompt_tokens": 8, "completion_tokens": 4, "total_tokens": 12},
            }).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        worker.start()
        try:
            base_url = f"http://127.0.0.1:{server.server_port}/v1"
            client = OpenAIChatClient(ModelConfig("fake-test-key", base_url, model, timeout_seconds=5))
            result = client.complete(system_prompt="测试规则", user_prompt="合成证据")
        finally:
            server.shutdown()
            worker.join()

    assert len(requests) == 1
    path, payload = requests[0]
    assert path == "/v1/chat/completions"
    assert payload["model"] == model
    if disables_thinking:
        assert payload["thinking"] == {"type": "disabled"}
    else:
        assert "thinking" not in payload
    assert result.text == '{"verdict":"PASS"}'
    assert (result.input_tokens, result.output_tokens) == (8, 4)

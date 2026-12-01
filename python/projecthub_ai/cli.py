"""ProjectHub AI 子进程统一 CLI 入口（stdin/stdout JSON 协议）。"""

from __future__ import annotations

import argparse
import io
import json
import sys
from typing import BinaryIO, TextIO

from pydantic import ValidationError

from .evidence_check import check_evidence
from .llm_client import (
    InvalidModelResponse,
    ModelConfig,
    ModelInvocationError,
    OpenAIChatClient,
)
from .local_embedding import LocalEmbeddingCache, resolve_embedding_client
from .retrieval import retrieve_context
from .schemas import EvidenceCheckRequest, RetrieveContextRequest


# 与 Rust 的 512 KiB 请求、128 KiB 响应限制对齐；额外预留少量请求信封空间。
MAX_WORKER_FRAME = 512 * 1024 + 1024
MAX_WORKER_RESPONSE = 128 * 1024


def _write_json(stream: TextIO, payload: dict[str, object]) -> None:
    stream.write(json.dumps(payload, ensure_ascii=False))
    stream.write("\n")
    stream.flush()


def run_evidence_check(
    stdin: TextIO,
    stdout: TextIO,
    *,
    model_override: str | None = None,
) -> int:
    """读取 stdin 中的核对请求，调用模型并向 stdout 输出结构化结果或错误对象。"""
    raw_input = stdin.read().strip()
    if not raw_input:
        _write_json(stdout, {"ok": False, "code": "INVALID_INPUT", "message": "stdin 请求体为空"})
        return 2

    try:
        request = EvidenceCheckRequest.model_validate_json(raw_input)
    except ValidationError:
        _write_json(stdout, {"ok": False, "code": "INVALID_INPUT", "message": "核对输入格式无效"})
        return 2

    try:
        config = ModelConfig.from_env(model_override=model_override)
        client = OpenAIChatClient(config)
        result = check_evidence(request, client)
    except InvalidModelResponse as exc:
        _write_json(stdout, {"ok": False, "code": "AI_INVALID_RESPONSE", "message": str(exc)})
        return 1
    except ModelInvocationError as exc:
        _write_json(stdout, {"ok": False, "code": "AI_UNAVAILABLE", "message": str(exc)})
        return 1
    except Exception:
        _write_json(stdout, {"ok": False, "code": "AI_ERROR", "message": "核对执行异常，请检查本地模型配置"})
        return 1

    _write_json(stdout, {"ok": True, "result": result.model_dump(mode="json")})
    return 0


def run_retrieve_context(
    stdin: TextIO,
    stdout: TextIO,
    *,
    embedding_model_override: str | None = None,
    local_cache: LocalEmbeddingCache | None = None,
) -> int:
    """读取检索请求，按本次权限复用可选本地缓存，输出融合结果或结构化错误。"""
    raw_input = stdin.read().strip()
    if not raw_input:
        _write_json(stdout, {"ok": False, "code": "INVALID_INPUT", "message": "stdin 请求体为空"})
        return 2

    try:
        request = RetrieveContextRequest.model_validate_json(raw_input)
    except ValidationError:
        _write_json(stdout, {"ok": False, "code": "INVALID_INPUT", "message": "检索输入格式无效"})
        return 2

    try:
        embedding_client = resolve_embedding_client(
            allow_remote=request.allow_remote_embedding,
            embedding_model_override=embedding_model_override,
            local_cache=local_cache,
        )
        result = retrieve_context(request, embedding_client)
    except Exception:
        _write_json(stdout, {"ok": False, "code": "AI_ERROR", "message": "检索与排序执行异常"})
        return 1

    _write_json(stdout, {"ok": True, "result": result.model_dump(mode="json")})
    return 0


def run_worker(stdin: BinaryIO, stdout: TextIO) -> int:
    """串行处理有编号的 UTF-8 JSONL 请求，复用单个本地模型；EOF 时退出，由 Rust 回收空闲进程。"""
    cache = LocalEmbeddingCache()
    while True:
        raw = stdin.readline(MAX_WORKER_FRAME + 1)
        if not raw:
            return 0
        if len(raw) > MAX_WORKER_FRAME or not raw.endswith(b"\n"):
            _write_json(stdout, {"id": None, "ok": False, "code": "INVALID_INPUT"})
            return 2
        request_id = None
        try:
            frame = json.loads(raw.decode("utf-8"))
            if not isinstance(frame, dict) or set(frame) != {"id", "command", "request"}:
                raise ValueError("请求信封无效")
            if type(frame["id"]) is not int or not 1 <= frame["id"] < 2**64:
                raise ValueError("请求编号无效")
            request_id = frame["id"]
            if frame["command"] not in ("check-evidence", "retrieve-context") or not isinstance(frame["request"], dict):
                raise ValueError("请求命令无效")
        except (ValueError, RecursionError):
            _write_json(stdout, {"id": request_id, "ok": False, "code": "INVALID_INPUT"})
            continue
        source = io.StringIO(json.dumps(frame["request"], ensure_ascii=False))
        output = io.StringIO()
        if frame["command"] == "check-evidence":
            run_evidence_check(source, output)
        else:
            run_retrieve_context(source, output, local_cache=cache)
        reply = {"id": request_id, **json.loads(output.getvalue())}
        # 常驻协议不转发远程错误正文，只输出固定错误码；每帧独立且有长度上限。
        reply.pop("message", None)
        encoded = json.dumps(reply, ensure_ascii=False)
        if len(encoded.encode("utf-8")) + 1 > MAX_WORKER_RESPONSE:
            reply = {"id": request_id, "ok": False, "code": "AI_INVALID_RESPONSE"}
        _write_json(stdout, reply)


def main(argv: list[str] | None = None) -> int:
    """选择兼容的一次性命令或常驻工作模式，返回可供 CLI 使用的退出码。"""
    parser = argparse.ArgumentParser(prog="projecthub-ai", description="ProjectHub AI 子进程入口")
    subparsers = parser.add_subparsers(dest="command", required=True)

    check_parser = subparsers.add_parser("check-evidence", help="执行结构化证据核对")
    check_parser.add_argument("--model", default=None, help="覆盖环境变量中的模型名称")

    retrieve_parser = subparsers.add_parser("retrieve-context", help="执行混合检索融合排序与裁剪")
    retrieve_parser.add_argument("--embedding-model", default=None, help="覆盖环境变量中的向量模型名称")

    subparsers.add_parser("worker", help="串行处理 JSONL 请求并复用本地模型")

    args = parser.parse_args(argv)
    if args.command == "worker":
        # JSONL 固定使用 LF，避免 Windows 文本转换让响应越过字节上限。
        sys.stdout.reconfigure(newline="\n")
        return run_worker(sys.stdin.buffer, sys.stdout)
    if args.command == "check-evidence":
        return run_evidence_check(sys.stdin, sys.stdout, model_override=args.model)
    if args.command == "retrieve-context":
        return run_retrieve_context(
            sys.stdin,
            sys.stdout,
            embedding_model_override=args.embedding_model,
        )
    return 2


if __name__ == "__main__":
    raise SystemExit(main())

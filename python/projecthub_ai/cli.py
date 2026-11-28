"""ProjectHub AI 子进程统一 CLI 入口（stdin/stdout JSON 协议）。"""

from __future__ import annotations

import argparse
import json
import sys
from typing import TextIO

from pydantic import ValidationError

from .evidence_check import check_evidence
from .llm_client import (
    EmbeddingConfig,
    InvalidModelResponse,
    ModelConfig,
    ModelInvocationError,
    OpenAIChatClient,
    OpenAIEmbeddingClient,
)
from .retrieval import retrieve_context
from .schemas import EvidenceCheckRequest, RetrieveContextRequest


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
) -> int:
    """读取 stdin 中的混合检索请求，执行 RRF 融合排序与预算裁剪后输出 JSON。"""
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
        embedding_client = None
        if request.allow_remote_embedding:
            embed_cfg = EmbeddingConfig.from_env_optional(model_override=embedding_model_override)
            if embed_cfg is not None:
                embedding_client = OpenAIEmbeddingClient(embed_cfg)
        result = retrieve_context(request, embedding_client)
    except Exception:
        _write_json(stdout, {"ok": False, "code": "AI_ERROR", "message": "检索与排序执行异常"})
        return 1

    _write_json(stdout, {"ok": True, "result": result.model_dump(mode="json")})
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="projecthub-ai", description="ProjectHub AI 子进程入口")
    subparsers = parser.add_subparsers(dest="command", required=True)

    check_parser = subparsers.add_parser("check-evidence", help="执行结构化证据核对")
    check_parser.add_argument("--model", default=None, help="覆盖环境变量中的模型名称")

    retrieve_parser = subparsers.add_parser("retrieve-context", help="执行混合检索融合排序与裁剪")
    retrieve_parser.add_argument("--embedding-model", default=None, help="覆盖环境变量中的向量模型名称")

    args = parser.parse_args(argv)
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

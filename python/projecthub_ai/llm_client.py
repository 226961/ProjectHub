"""OpenAI 兼容 Chat Completions 模型客户端配置与调用封装。"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any, Protocol


DEFAULT_OPENAI_MODEL = "gpt-4o-mini"
DEFAULT_TIMEOUT_SECONDS = 45.0


class ModelInvocationError(RuntimeError):
    """模型配置缺失或远程调用失败时抛出的显式业务错误。"""


class InvalidModelResponse(ModelInvocationError):
    """模型响应不包含可用文本，或不满足结构化契约。"""


@dataclass(frozen=True)
class ModelConfig:
    """从环境变量解析出的模型连接配置（不持久化密钥）。"""

    api_key: str
    base_url: str | None
    model: str
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS

    @classmethod
    def from_env(cls, model_override: str | None = None) -> ModelConfig:
        """按约定优先级读取环境变量配置；未配置密钥时立即报错。"""
        api_key = (
            os.environ.get("PROJECTHUB_LLM_API_KEY")
            or os.environ.get("OPENAI_API_KEY")
            or ""
        ).strip()
        if not api_key:
            raise ModelInvocationError(
                "未配置模型密钥（请设置 PROJECTHUB_LLM_API_KEY 或 OPENAI_API_KEY）"
            )

        base_url = (
            os.environ.get("PROJECTHUB_LLM_BASE_URL")
            or os.environ.get("OPENAI_BASE_URL")
            or ""
        ).strip() or None

        model = (
            (model_override or "").strip()
            or os.environ.get("PROJECTHUB_LLM_MODEL", "").strip()
            or os.environ.get("OPENAI_MODEL", "").strip()
            or DEFAULT_OPENAI_MODEL
        )

        raw_timeout = os.environ.get("PROJECTHUB_LLM_TIMEOUT", "").strip()
        timeout_seconds = DEFAULT_TIMEOUT_SECONDS
        if raw_timeout:
            try:
                parsed = float(raw_timeout)
                if parsed > 0:
                    timeout_seconds = parsed
            except ValueError:
                pass

        return cls(
            api_key=api_key,
            base_url=base_url,
            model=model,
            timeout_seconds=timeout_seconds,
        )


@dataclass(frozen=True)
class RawCompletion:
    """底层模型返回的文本内容与 Token 用量。"""

    text: str
    model: str
    input_tokens: int
    output_tokens: int


class TextCompletionClient(Protocol):
    """便于单元测试注入 Fake 客户端的最小协议。"""

    def complete(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        max_tokens: int = 1600,
    ) -> RawCompletion:
        """发送一次系统+用户提示词并返回原始文本与用量。"""


class OpenAIChatClient:
    """基于官方 openai SDK 的 OpenAI-compatible Chat Completions 封装。"""

    def __init__(self, config: ModelConfig) -> None:
        self._config = config
        try:
            from openai import OpenAI
        except ImportError as exc:
            raise ModelInvocationError(
                "缺少 openai Python 依赖，请在 python/ 目录执行 uv sync"
            ) from exc

        kwargs: dict[str, Any] = {
            "api_key": config.api_key,
            "timeout": config.timeout_seconds,
            "max_retries": 0,
        }
        if config.base_url:
            kwargs["base_url"] = config.base_url
        self._client = OpenAI(**kwargs)

    def complete(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        max_tokens: int = 1600,
    ) -> RawCompletion:
        """调用 Chat Completions，返回最终正文与 Token 统计，不读取思考正文。"""
        options: dict[str, Any] = {}
        model_id = self._config.model.rsplit("/", 1)[-1].casefold()
        if model_id.startswith("deepseek"):
            # 通过 SDK 发送 DeepSeek 的扩展字段；其他兼容服务维持原请求。
            options["extra_body"] = {"thinking": {"type": "disabled"}}
        try:
            response = self._client.chat.completions.create(
                model=self._config.model,
                max_tokens=max_tokens,
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                **options,
            )
        except Exception as exc:
            status = getattr(exc, "status_code", None)
            suffix = f"（HTTP {status}）" if isinstance(status, int) else ""
            raise ModelInvocationError(f"模型请求失败{suffix}，请检查配置和网络") from exc

        choices = getattr(response, "choices", None) or []
        if not choices:
            raise InvalidModelResponse("模型未返回候选响应")

        message = getattr(choices[0], "message", None)
        raw_content = getattr(message, "content", None)
        if isinstance(raw_content, list):
            parts = [
                str(item.get("text", "") if isinstance(item, dict) else getattr(item, "text", ""))
                for item in raw_content
            ]
            text = "\n".join(p for p in parts if p).strip()
        else:
            text = str(raw_content or "").strip()

        if not text:
            raise InvalidModelResponse("模型返回为空文本，无法解析核对结果")

        usage = getattr(response, "usage", None)
        return RawCompletion(
            text=text,
            model=getattr(response, "model", None) or self._config.model,
            input_tokens=int(getattr(usage, "prompt_tokens", 0) or 0),
            output_tokens=int(getattr(usage, "completion_tokens", 0) or 0),
        )


@dataclass(frozen=True)
class EmbeddingConfig:
    """从环境变量解析出的 Embedding 连接配置；未配置时返回 None 以触发本地降级。"""

    api_key: str
    base_url: str | None
    model: str
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS

    @classmethod
    def from_env_optional(cls, model_override: str | None = None) -> EmbeddingConfig | None:
        """仅当显式配置了向量模型且存在可用密钥时启用远程 Embedding。"""
        model = (
            (model_override or "").strip()
            or os.environ.get("PROJECTHUB_EMBEDDING_MODEL", "").strip()
            or os.environ.get("OPENAI_EMBEDDING_MODEL", "").strip()
        )
        if not model:
            return None

        api_key = (
            os.environ.get("PROJECTHUB_EMBEDDING_API_KEY")
            or os.environ.get("PROJECTHUB_LLM_API_KEY")
            or os.environ.get("OPENAI_API_KEY")
            or ""
        ).strip()
        if not api_key:
            return None

        base_url = (
            os.environ.get("PROJECTHUB_EMBEDDING_BASE_URL")
            or os.environ.get("PROJECTHUB_LLM_BASE_URL")
            or os.environ.get("OPENAI_BASE_URL")
            or ""
        ).strip() or None

        raw_timeout = os.environ.get("PROJECTHUB_LLM_TIMEOUT", "").strip()
        timeout_seconds = DEFAULT_TIMEOUT_SECONDS
        if raw_timeout:
            try:
                parsed = float(raw_timeout)
                if parsed > 0:
                    timeout_seconds = parsed
            except ValueError:
                pass

        return cls(
            api_key=api_key,
            base_url=base_url,
            model=model,
            timeout_seconds=timeout_seconds,
        )


@dataclass(frozen=True)
class RawEmbeddings:
    """底层 Embedding 接口返回的向量列表与 Token 用量。"""

    vectors: list[list[float]]
    model: str
    input_tokens: int


class EmbeddingClient(Protocol):
    """便于单元测试注入 Fake 向量客户端的协议。"""

    @property
    def model_name(self) -> str:
        """当前配置的向量模型名称。"""

    def embed(self, texts: list[str]) -> RawEmbeddings:
        """批量计算文本向量。"""


class OpenAIEmbeddingClient:
    """基于官方 openai SDK 的 `/v1/embeddings` 封装。"""

    def __init__(self, config: EmbeddingConfig) -> None:
        self._config = config
        try:
            from openai import OpenAI
        except ImportError as exc:
            raise ModelInvocationError(
                "缺少 openai Python 依赖，请在 python/ 目录执行 uv sync"
            ) from exc

        kwargs: dict[str, Any] = {
            "api_key": config.api_key,
            "timeout": config.timeout_seconds,
            "max_retries": 0,
        }
        if config.base_url:
            kwargs["base_url"] = config.base_url
        self._client = OpenAI(**kwargs)

    @property
    def model_name(self) -> str:
        return self._config.model

    def embed(self, texts: list[str]) -> RawEmbeddings:
        """调用 `/v1/embeddings` 并按输入顺序还原向量列表。"""
        if not texts:
            return RawEmbeddings(vectors=[], model=self._config.model, input_tokens=0)
        try:
            response = self._client.embeddings.create(
                model=self._config.model,
                input=texts,
            )
        except Exception as exc:
            status = getattr(exc, "status_code", None)
            suffix = f"（HTTP {status}）" if isinstance(status, int) else ""
            raise ModelInvocationError(f"向量接口请求失败{suffix}") from exc

        data = getattr(response, "data", None) or []
        if len(data) != len(texts):
            raise InvalidModelResponse("向量接口返回条目数与输入不一致")

        ordered = sorted(
            enumerate(data),
            key=lambda pair: getattr(pair[1], "index", pair[0]),
        )
        vectors: list[list[float]] = []
        for _, item in ordered:
            vec = getattr(item, "embedding", None)
            if not isinstance(vec, list) or not vec:
                raise InvalidModelResponse("向量接口返回了空向量")
            vectors.append([float(v) for v in vec])

        usage = getattr(response, "usage", None)
        return RawEmbeddings(
            vectors=vectors,
            model=getattr(response, "model", None) or self._config.model,
            input_tokens=int(getattr(usage, "prompt_tokens", 0) or getattr(usage, "total_tokens", 0) or 0),
        )

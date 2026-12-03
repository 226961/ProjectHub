"""ProjectHub AI 子模块的 Pydantic 输入/输出契约定义。"""

from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, ConfigDict, Field


class TaskInfo(BaseModel):
    """任务基础信息与验收边界。"""

    model_config = ConfigDict(extra="ignore")

    title: str = Field(..., min_length=1, description="任务标题")
    description: str = Field(default="", description="任务说明")
    scope: str = Field(default="", description="允许修改范围")
    non_goals: str = Field(default="", description="禁止修改范围或非目标")
    acceptance: str = Field(default="", description="验收条件")


class ExecutionInfo(BaseModel):
    """本次执行记录摘要。"""

    model_config = ConfigDict(extra="ignore")

    actor: str = Field(..., min_length=1, description="执行者或工具")
    outcome: Literal["SUCCESS", "FAILED", "INTERRUPTED"] = Field(
        ..., description="执行结果状态"
    )
    summary: str = Field(default="", description="结果摘要")
    state: str = Field(default="", description="代码或文档状态")


class VerificationInfo(BaseModel):
    """待核对的验证记录。"""

    model_config = ConfigDict(extra="ignore")

    method: Literal["TEST", "BUILD", "MANUAL"] = Field(..., description="验证方式")
    scope: str = Field(default="", description="验证范围")
    command: str = Field(default="", description="实际执行命令")
    passed: bool = Field(..., description="是否通过")
    covers_scope: bool = Field(default=False, description="是否声明覆盖全部验收范围")
    notes: str = Field(default="", description="实际观察与验证说明")
    references: str = Field(default="", description="证据引用")


class GitDiffFileStat(BaseModel):
    """单个改动文件的统计信息。"""

    model_config = ConfigDict(extra="ignore")

    path: str
    insertions: int = 0
    deletions: int = 0
    binary: bool = False


class GitDiffStats(BaseModel):
    """Git diff 汇总统计。"""

    model_config = ConfigDict(extra="ignore")

    files: int = 0
    insertions: int = 0
    deletions: int = 0


class GitDiffInfo(BaseModel):
    """只读组装的 Git 变更摘要。"""

    model_config = ConfigDict(extra="ignore")

    available: bool = Field(default=False, description="Git 变更信息是否可用")
    message: str = Field(default="", description="不可用原因或状态说明")
    before_commit: str | None = Field(default=None, description="基线提交")
    after_commit: str | None = Field(default=None, description="当前提交")
    truncated: bool = Field(default=False, description="文件列表是否被截断")
    stats: GitDiffStats = Field(default_factory=GitDiffStats)
    files: list[GitDiffFileStat] = Field(default_factory=list)


class RetrievedContextItem(BaseModel):
    """2B 阶段预留的检索上下文条目（2A 可为空列表）。"""

    model_config = ConfigDict(extra="ignore")

    source_type: str = Field(default="", description="来源类型：memory/decision/issue/task")
    title: str = Field(default="", description="条目摘要标题")
    content: str = Field(default="", description="裁剪后的正文片段")
    score: float | None = Field(default=None, description="融合检索得分")


class EvidenceCheckRequest(BaseModel):
    """Rust 侧通过 stdin 传入的证据核对请求。"""

    model_config = ConfigDict(extra="ignore")

    task: TaskInfo
    execution: ExecutionInfo
    verification: VerificationInfo
    git_diff: GitDiffInfo = Field(default_factory=GitDiffInfo)
    retrieved_context: list[RetrievedContextItem] = Field(default_factory=list)


class MissingEdge(BaseModel):
    """未覆盖边界或缺失证据项。"""

    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    item: str = Field(min_length=1, description="缺失的验收点或边界条件")
    reason: str = Field(min_length=1, description="判定缺失的具体原因")
    severity: Literal["HIGH", "MEDIUM", "LOW"] = Field(description="风险严重程度")


class UsageStats(BaseModel):
    """单次模型调用的可观测性统计。"""

    model: str = Field(..., description="实际使用的模型标识")
    input_tokens: int = Field(default=0, ge=0, description="输入 Token 数")
    output_tokens: int = Field(default=0, ge=0, description="输出 Token 数")
    latency_ms: int = Field(default=0, ge=0, description="模型调用总耗时（毫秒）")
    schema_retried: bool = Field(default=False, description="是否触发过格式修复重试")


class EvidenceCheckModelOutput(BaseModel):
    """要求大模型严格输出的核对结构（不含服务端补充的 usage）。"""

    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    verdict: Literal["PASS", "GAP", "INSUFFICIENT_EVIDENCE"] = Field(
        description="核对结论：PASS=覆盖充分，GAP=存在明显缺口，INSUFFICIENT_EVIDENCE=证据不足"
    )
    summary: str = Field(min_length=1, description="一句话总体核对结论")
    covered_items: list[str] = Field(description="已覆盖的验收点")
    missing_edges: list[MissingEdge] = Field(description="未覆盖边界与缺失项")
    risk_warnings: list[str] = Field(description="范围越界、指令注入或前后矛盾提示")
    suggested_commands: list[str] = Field(description="建议补充执行的验证命令")


class EvidenceCheckResult(EvidenceCheckModelOutput):
    """返回给 Rust/前端的完整核对结果。"""

    usage: UsageStats


class RetrievalDocumentInput(BaseModel):
    """Rust 侧读取并传给 Python 做混合融合排序的候选文档。"""

    model_config = ConfigDict(extra="ignore")

    doc_id: int = Field(..., ge=1, description="search_documents 主键")
    source_type: Literal["memory", "issue", "decision", "task", "snapshot"] = Field(
        ..., description="来源类型"
    )
    source_id: str = Field(..., min_length=1, description="业务对象标识")
    title: str = Field(default="", description="标题摘要")
    content: str = Field(default="", description="文档正文")
    content_hash: str = Field(..., min_length=1, description="正文 SHA-256 哈希")
    bm25_rank: int | None = Field(default=None, ge=1, description="FTS5 BM25 召回名次（1 为最前）")
    embedding: list[float] | None = Field(default=None, description="已缓存且匹配当前向量模型的向量")


class RetrieveContextRequest(BaseModel):
    """Rust 侧通过 stdin 传入的混合检索与预算裁剪请求。"""

    model_config = ConfigDict(extra="ignore")

    query: str = Field(..., min_length=1, description="检索查询文本")
    allow_remote_embedding: bool = Field(
        default=False, description="用户是否授权外发调用远程 /v1/embeddings"
    )
    token_budget: int = Field(default=1200, ge=64, le=16000, description="输出片段总 Token 预算")
    top_k: int = Field(default=6, ge=1, le=20, description="最多返回条目数")
    source_types: list[Literal["memory", "issue", "decision", "task", "snapshot"]] = Field(default_factory=list, description="可选的来源类型过滤")
    documents: list[RetrievalDocumentInput] = Field(default_factory=list)


class ComputedEmbeddingItem(BaseModel):
    """Python 新计算出的文档向量，由 Rust 短持锁写回缓存。"""

    doc_id: int = Field(..., ge=1)
    content_hash: str = Field(..., min_length=1)
    embedding_model: str = Field(..., min_length=1)
    embedding: list[float]


class RetrievedResultItem(BaseModel):
    """融合排序并按预算裁剪后的单条检索命中结果。"""

    doc_id: int = Field(..., ge=1, description="检索文档标识")
    content_hash: str = Field(..., min_length=1, description="检索时正文哈希")
    source_type: Literal["memory", "issue", "decision", "task", "snapshot"]
    source_id: str
    title: str
    content: str
    score: float
    bm25_rank: int | None = None
    vector_rank: int | None = None
    truncated: bool = False


class RetrievalUsageStats(BaseModel):
    """单次混合检索的可观测统计。"""

    mode: Literal["HYBRID", "BM25_ONLY"] = Field(..., description="实际生效的检索模式")
    embedding_model: str | None = Field(default=None, description="使用的向量模型标识")
    embedded_count: int = Field(default=0, ge=0, description="本次新计算向量的文档数")
    input_tokens: int = Field(default=0, ge=0, description="Embedding 接口消耗的 Token 数")
    latency_ms: int = Field(default=0, ge=0, description="子进程检索与排序耗时（毫秒）")
    fallback_reason: str | None = Field(default=None, description="降级为 BM25_ONLY 的原因说明")


class RetrieveContextResult(BaseModel):
    """返回给 Rust/前端的混合检索结果与待缓存向量。"""

    items: list[RetrievedResultItem] = Field(default_factory=list)
    used_tokens: int = Field(default=0, ge=0)
    token_budget: int = Field(..., ge=1)
    new_embeddings: list[ComputedEmbeddingItem] = Field(default_factory=list)
    usage: RetrievalUsageStats

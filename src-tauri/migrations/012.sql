-- 第三期 AI 调用可观测性记录表：仅保存用量、耗时、校验结果与有限错误码，不存储密钥或提示词原文。
CREATE TABLE ai_call_logs (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    task_id TEXT,
    call_type TEXT NOT NULL CHECK(call_type IN ('CHECK_EVIDENCE', 'RETRIEVE_CONTEXT')),
    mode_or_verdict TEXT,
    model TEXT,
    input_tokens INTEGER NOT NULL DEFAULT 0 CHECK(input_tokens >= 0),
    output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens >= 0),
    latency_ms INTEGER NOT NULL DEFAULT 0 CHECK(latency_ms >= 0),
    schema_retried INTEGER NOT NULL DEFAULT 0 CHECK(schema_retried IN (0, 1)),
    retrieved_count INTEGER NOT NULL DEFAULT 0 CHECK(retrieved_count >= 0),
    success INTEGER NOT NULL CHECK(success IN (0, 1)),
    error_code TEXT,
    created_at TEXT NOT NULL
) STRICT;

CREATE INDEX ai_call_logs_created ON ai_call_logs(created_at DESC);
CREATE INDEX ai_call_logs_project ON ai_call_logs(project_id, created_at DESC);

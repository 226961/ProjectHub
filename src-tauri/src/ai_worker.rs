use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::{Read, Write},
    path::Path,
    process::{Command, Stdio},
    sync::mpsc::{self, RecvTimeoutError},
    thread,
    time::{Duration, Instant},
};

const MAX_REQUEST: usize = 512 * 1024;
const MAX_RESPONSE: usize = 128 * 1024;
const WORKER_TIMEOUT: Duration = Duration::from_secs(60);

/// 子进程返回的有限错误类别；不向桌面转发不可信诊断或远程响应正文。
#[derive(Deserialize)]
struct Envelope {
    ok: bool,
    result: Option<Value>,
    code: Option<String>,
}

/// 将核对结果限制为能够展示的明确字段；模型无执行或验收入口。
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CheckResult {
    verdict: Verdict,
    summary: String,
    covered_items: Vec<String>,
    missing_edges: Vec<MissingEdge>,
    risk_warnings: Vec<String>,
    suggested_commands: Vec<String>,
    usage: Usage,
}

/// 检索结果 Python 子进程返回的已裁剪上下文与新向量。
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct RetrievalResult {
    items: Vec<serde_json::Value>,
    used_tokens: usize,
    token_budget: usize,
    new_embeddings: Vec<serde_json::Value>,
    usage: serde_json::Value,
}

/// 校验 Python 子进程的检索返回契约。
pub fn validate_retrieval(result: Value) -> AppResult<Value> {
    let validated: RetrievalResult = serde_json::from_value(result)
        .map_err(|_| AppError::new("AI_ERROR", "检索子进程结果结构无效"))?;
    if validated.used_tokens > validated.token_budget
        || validated.items.len() > 12
        || validated.new_embeddings.len() > 32
    {
        return Err(AppError::new(
            "AI_ERROR",
            "检索子进程结果超出数量或 Token 上限",
        ));
    }
    Ok(serde_json::to_value(validated)?)
}

/// 三种只读建议结论，均不代表任务状态。
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum Verdict {
    Pass,
    Gap,
    InsufficientEvidence,
}

/// 单个缺口及风险级别，由前端按普通文本展示。
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct MissingEdge {
    item: String,
    reason: String,
    severity: Severity,
}

/// 缺口严重度的有限枚举。
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
enum Severity {
    High,
    Medium,
    Low,
}

/// Python 根据服务响应记录的模型标识、用量和耗时。
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Usage {
    model: String,
    input_tokens: u64,
    output_tokens: u64,
    latency_ms: u64,
    schema_retried: bool,
}

/// 启动项目内 Python 模块：不使用 PATH、shell 或被管理项目的目录。
pub fn run_module(root: &Path, subcommand: &str, request: Value) -> AppResult<Value> {
    if !["check-evidence", "retrieve-context"].contains(&subcommand) {
        return Err(AppError::invalid("Python AI 子命令不受支持"));
    }
    let module = root.join("python");
    let python = module.join(if cfg!(windows) {
        ".venv/Scripts/python.exe"
    } else {
        ".venv/bin/python"
    });
    if !python.is_file() || !module.join("projecthub_ai/cli.py").is_file() {
        return Err(AppError::new("AI_UNAVAILABLE", "AI 核对的 Python 环境未就绪。请在项目 python 目录运行 uv sync --locked；仍可正常保存。"));
    }
    if subcommand == "check-evidence" {
        let configured = ["PROJECTHUB_LLM_API_KEY", "OPENAI_API_KEY"]
            .iter()
            .any(|key| std::env::var(key).is_ok_and(|value| !value.trim().is_empty()));
        if !configured {
            return Err(AppError::new("AI_UNAVAILABLE", "未配置模型密钥。请设置 PROJECTHUB_LLM_API_KEY 或 OPENAI_API_KEY 后重启桌面端；仍可正常保存。"));
        }
    }
    let input = serde_json::to_vec(&request)?;
    if input.len() > MAX_REQUEST {
        return Err(AppError::invalid("核对证据过长，请缩短表单中的文本或引用"));
    }
    let mut command = Command::new(python);
    command.current_dir(module).args([
        "-E",
        "-s",
        "-X",
        "utf8",
        "-B",
        "-m",
        "projecthub_ai.cli",
        subcommand,
    ]);
    let (success, bytes) = run(command, input, WORKER_TIMEOUT)?;
    decode(success, &bytes)
}

/// 调用 Python 的结构化证据核对命令，并返回经过强类型校验的结果。
pub fn check(root: &Path, request: Value) -> AppResult<Value> {
    run_module(root, "check-evidence", request)
}

/// 校验 Python 协议与进程退出状态；错误只映射为本地固定文案。
fn decode(success: bool, bytes: &[u8]) -> AppResult<Value> {
    let error = || {
        AppError::new(
            "AI_ERROR",
            "Python 核对未返回有效结果。请检查依赖和模型配置后重试；仍可正常保存。",
        )
    };
    let envelope: Envelope = serde_json::from_slice(bytes).map_err(|_| error())?;
    match (
        success,
        envelope.ok,
        envelope.result,
        envelope.code.as_deref(),
    ) {
        (true, true, Some(result), None) => {
            if result.get("verdict").is_some() {
                let validated: CheckResult = serde_json::from_value(result).map_err(|_| error())?;
                Ok(serde_json::to_value(validated)?)
            } else {
                validate_retrieval(result)
            }
        }
        (false, false, None, Some("AI_UNAVAILABLE")) => Err(AppError::new(
            "AI_UNAVAILABLE",
            "模型调用失败。请检查密钥、服务地址、模型名和网络；仍可正常保存。",
        )),
        (false, false, None, Some("AI_INVALID_RESPONSE")) => Err(AppError::new(
            "AI_INVALID_RESPONSE",
            "模型未返回符合要求的核对结果，请重试；仍可正常保存。",
        )),
        _ => Err(error()),
    }
}

/// 并行读写管道，避免大请求阻塞截止时间；超时或协议错误只结束本次创建的子进程。
fn run(mut command: Command, input: Vec<u8>, timeout: Duration) -> AppResult<(bool, Vec<u8>)> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let io_error = || AppError::new("AI_ERROR", "Python 核对子进程通信失败；仍可正常保存。");
    let timeout_error = || AppError::new("AI_TIMEOUT", "AI 核对超时。请稍后重试；仍可正常保存。");
    let mut child = command
        .spawn()
        .map_err(|_| AppError::new("AI_UNAVAILABLE", "无法启动项目的 Python，请检查虚拟环境。"))?;
    let deadline = Instant::now() + timeout;
    let result = (|| {
        let mut stdin = child.stdin.take().ok_or_else(io_error)?;
        let stdout = child.stdout.take().ok_or_else(io_error)?;
        let writer = thread::spawn(move || stdin.write_all(&input));
        let (send, recv) = mpsc::channel();
        thread::spawn(move || {
            let mut bytes = Vec::new();
            let result = stdout
                .take((MAX_RESPONSE + 1) as u64)
                .read_to_end(&mut bytes);
            let _ = send.send(result.map(|_| bytes));
        });
        let output = recv
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|error| match error {
                RecvTimeoutError::Timeout => timeout_error(),
                RecvTimeoutError::Disconnected => io_error(),
            })?
            .map_err(|_| io_error())?;
        if output.len() > MAX_RESPONSE {
            return Err(AppError::new(
                "AI_INVALID_RESPONSE",
                "核对结果超过长度限制；仍可正常保存。",
            ));
        }
        loop {
            if let Some(exit) = child.try_wait().map_err(|_| io_error())? {
                // 进程退出后写管道不再阻塞；诊断进程失败时允许提前关闭 stdin。
                let written = writer.join().map_err(|_| io_error())?;
                if exit.success() {
                    written.map_err(|_| io_error())?;
                }
                return Ok((exit.success(), output));
            }
            if Instant::now() >= deadline {
                return Err(timeout_error());
            }
            thread::sleep(Duration::from_millis(10));
        }
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_worker_protocol_without_showing_raw_diagnostics() {
        assert_eq!(
            decode(true, br#"{"ok":true,"result":{"verdict":"ACCEPTED"}}"#)
                .unwrap_err()
                .code,
            "AI_ERROR"
        );
        let bytes = br#"{"ok":false,"code":"AI_UNAVAILABLE","message":"secret-value"}"#;
        let error = decode(false, bytes).unwrap_err();
        assert_eq!(error.code, "AI_UNAVAILABLE");
        assert!(!error.message.contains("secret-value"));
        assert_eq!(decode(true, bytes).unwrap_err().code, "AI_ERROR");
    }
}

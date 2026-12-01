//! AI 子进程生命周期与有界 JSONL 通信；独立于业务数据库锁，无请求重放。

use super::{decode, MAX_RESPONSE};
use crate::error::{AppError, AppResult};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};

const IDLE_TIMEOUT: Duration = Duration::from_secs(300);
static WORKER: OnceLock<WorkerPool> = OnceLock::new();

/// 在同一项目的专用进程中执行一条只读 AI 请求，返回原契约结果；并发直接报告忙碌。
pub(super) fn exchange(
    root: &Path,
    command: Command,
    operation: &str,
    request: Value,
    timeout: Duration,
) -> AppResult<Value> {
    WORKER
        .get_or_init(|| WorkerPool::new(IDLE_TIMEOUT))
        .call(root, command, operation, request, timeout)
}

/// 正常退出时立即回收本模块持有的子进程；未初始化时无需启动清理线程。
pub(super) fn shutdown() {
    if let Some(worker) = WORKER.get() {
        worker.shutdown();
    }
}

/// 仅持有一个串行会话；回收线程使用弱引用，不延长池或应用的生命周期。
struct WorkerPool {
    state: Arc<Mutex<Option<Session>>>,
}

impl WorkerPool {
    /// 建立空池及空闲回收器；首次请求才创建进程，回收不与活跃请求竞争。
    fn new(idle_timeout: Duration) -> Self {
        let state = Arc::new(Mutex::new(None::<Session>));
        let weak = Arc::downgrade(&state);
        let interval = idle_timeout
            .min(Duration::from_secs(1))
            .max(Duration::from_millis(1));
        thread::spawn(move || loop {
            thread::sleep(interval);
            let Some(state) = weak.upgrade() else {
                break;
            };
            let Ok(mut guard) = state.try_lock() else {
                continue;
            };
            if guard
                .as_ref()
                .is_some_and(|session| session.last_used.elapsed() >= idle_timeout)
            {
                guard.take();
            }
        });
        Self { state }
    }

    /// 同一项目复用进程；超时、退出或协议损坏后丢弃会话，下次请求重建且不重放本次请求。
    fn call(
        &self,
        root: &Path,
        command: Command,
        operation: &str,
        request: Value,
        timeout: Duration,
    ) -> AppResult<Value> {
        let mut state = self.state.try_lock().map_err(|_| {
            AppError::new(
                "AI_BUSY",
                "已有 AI 调用正在进行，请稍后再试；仍可正常保存。",
            )
        })?;
        if let Some(session) = state.as_mut() {
            if session.root != root || !matches!(session.child.try_wait(), Ok(None)) {
                state.take();
            }
        }
        if state.is_none() {
            *state = Some(Session::start(root, command)?);
        }
        let session = state.as_mut().expect("工作进程已初始化");
        let result = session.request(operation, request, timeout);
        session.last_used = Instant::now();
        // 正常模型错误保持会话；通信、编号、结构校验错误不能继续复用。
        if result.as_ref().err().is_some_and(|error| {
            !matches!(
                error.code.as_str(),
                "AI_UNAVAILABLE" | "AI_INVALID_RESPONSE"
            )
        }) || session.broken
        {
            state.take();
        }
        result
    }

    /// 只结束池内持有的进程并等待回收；可重复调用，不扫描或终止外部进程。
    fn shutdown(&self) {
        if let Ok(mut state) = self.state.lock() {
            state.take();
        }
    }
}

/// 通过一条 I/O 线程串行读写管道；调用线程在同一截止时间内等待，避免大请求写阻塞。
struct Session {
    root: PathBuf,
    child: Child,
    input: mpsc::Sender<Vec<u8>>,
    output: mpsc::Receiver<AppResult<Vec<u8>>>,
    next_id: u64,
    last_used: Instant,
    broken: bool,
}

/// 回包编号用于防止串包；业务成功与进程退出码在常驻模式中分离。
#[derive(Deserialize)]
struct ReplyHeader {
    id: u64,
    ok: bool,
}

/// 生成固定通信错误，不把 stderr、远程正文或请求内容暴露到界面。
fn protocol_error() -> AppError {
    AppError::new(
        "AI_ERROR",
        "Python AI 子进程通信异常，请重试；仍可正常保存。",
    )
}

impl Session {
    /// 启动指定命令并独占其管道；失败时返回有限错误，Windows 下不弹额外控制台。
    fn start(root: &Path, mut command: Command) -> AppResult<Self> {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = command.spawn().map_err(|_| {
            AppError::new("AI_UNAVAILABLE", "无法启动项目的 Python，请检查虚拟环境。")
        })?;
        let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            let _ = child.wait();
            return Err(protocol_error());
        };
        let (input, requests) = mpsc::channel::<Vec<u8>>();
        let (responses, output) = mpsc::channel();
        thread::spawn(move || {
            let mut stdout = BufReader::new(stdout);
            for input in requests {
                let result = (|| {
                    stdin.write_all(&input).map_err(|_| protocol_error())?;
                    stdin.flush().map_err(|_| protocol_error())?;
                    let mut bytes = Vec::new();
                    (&mut stdout)
                        .take((MAX_RESPONSE + 1) as u64)
                        .read_until(b'\n', &mut bytes)
                        .map_err(|_| protocol_error())?;
                    if bytes.len() > MAX_RESPONSE || !bytes.ends_with(b"\n") {
                        return Err(protocol_error());
                    }
                    Ok(bytes)
                })();
                let broken = result.is_err();
                if responses.send(result).is_err() || broken {
                    break;
                }
            }
        });
        Ok(Self {
            root: root.to_owned(),
            child,
            input,
            output,
            next_id: 0,
            last_used: Instant::now(),
            broken: false,
        })
    }

    /// 编号、发送并等待一帧响应；出错时标记会话不可复用，不自动重试外部调用。
    fn request(&mut self, operation: &str, request: Value, timeout: Duration) -> AppResult<Value> {
        self.broken = true;
        self.next_id = self.next_id.checked_add(1).ok_or_else(protocol_error)?;
        let mut input = serde_json::to_vec(&json!({
            "id": self.next_id, "command": operation, "request": request,
        }))?;
        input.push(b'\n');
        let deadline = Instant::now() + timeout;
        self.input.send(input).map_err(|_| protocol_error())?;
        let bytes = self
            .output
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|error| match error {
                mpsc::RecvTimeoutError::Timeout => {
                    AppError::new("AI_TIMEOUT", "AI 调用超时，请稍后重试；仍可正常保存。")
                }
                mpsc::RecvTimeoutError::Disconnected => protocol_error(),
            })??;
        let header: ReplyHeader = serde_json::from_slice(&bytes).map_err(|_| protocol_error())?;
        if header.id != self.next_id {
            return Err(protocol_error());
        }
        let result = decode(header.ok, &bytes);
        if let Ok(value) = &result {
            if value.get("verdict").is_some() != (operation == "check-evidence") {
                return Err(protocol_error());
            }
        }
        self.broken = false;
        result
    }
}

impl Drop for Session {
    /// 空闲回收、错误或应用退出时终止并回收自有进程，断开管道后 I/O 线程自行退出。
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 使用项目虚拟环境启动无依赖测试进程；不读取密钥、不执行真实模型或访问数据库。
    fn command() -> Command {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let python = root.join(if cfg!(windows) {
            "python/.venv/Scripts/python.exe"
        } else {
            "python/.venv/bin/python"
        });
        let mut command = Command::new(python);
        command.args(["-I", "-u", "-c", r#"
import json, os, sys, time
if os.environ.get('PROJECTHUB_TEST_NEVER_READ_INPUT'):
    time.sleep(30)
n = 0
for line in sys.stdin:
    frame = json.loads(line)
    request = frame['request']
    mode = request.get('mode', '')
    marker = request.get('marker')
    if marker:
        with open(marker, 'a', encoding='utf-8', newline='\n') as f:
            f.write('called\n')
    if mode == 'exit':
        sys.exit(1)
    if mode == 'hang':
        time.sleep(30)
    if mode == 'slow':
        time.sleep(0.3)
    if mode == 'oversize':
        print('x' * (128 * 1024 + 1), flush=True)
        continue
    if mode == 'partial':
        print('{', end='', flush=True)
        sys.exit(1)
    n += 1
    reply = {'id': frame['id'], 'ok': True, 'result': {
        'items': [], 'used_tokens': 0, 'token_budget': 240, 'new_embeddings': [],
        'usage': {'pid': os.getpid(), 'n': n, 'query': request.get('query')}}}
    if mode == 'wrong-id':
        reply['id'] += 1
    if mode == 'model-error':
        reply = {'id': frame['id'], 'ok': False, 'code': 'AI_UNAVAILABLE', 'message': 'secret-diagnostic'}
    print(json.dumps(reply), flush=True)
"#]);
        command
    }

    /// 向测试池提交合成检索请求，并采用足以覆盖解释器启动的截止时间。
    fn call(pool: &WorkerPool, root: &Path, request: Value) -> AppResult<Value> {
        pool.call(
            root,
            command(),
            "retrieve-context",
            request,
            Duration::from_secs(5),
        )
    }

    #[test]
    fn reuses_process_without_mixing_requests() {
        let pool = WorkerPool::new(Duration::from_secs(60));
        let first = call(&pool, Path::new("one"), json!({"query":"first"})).unwrap();
        let second = call(&pool, Path::new("one"), json!({"query":"second"})).unwrap();
        assert_eq!(first["usage"]["pid"], second["usage"]["pid"]);
        assert_eq!(second["usage"]["n"], 2);
        assert_eq!(second["usage"]["query"], "second");
        pool.shutdown();
        assert!(pool.state.lock().unwrap().is_none());
    }

    #[test]
    fn project_switch_and_exited_process_start_fresh_session() {
        let pool = WorkerPool::new(Duration::from_secs(60));
        call(&pool, Path::new("one"), json!({})).unwrap();
        let second = call(&pool, Path::new("two"), json!({})).unwrap();
        assert_eq!(second["usage"]["n"], 1);
        {
            let mut state = pool.state.lock().unwrap();
            let child = &mut state.as_mut().unwrap().child;
            child.kill().unwrap();
            child.wait().unwrap();
        }
        let third = call(&pool, Path::new("two"), json!({})).unwrap();
        assert_eq!(third["usage"]["n"], 1);
    }

    #[test]
    fn rejects_concurrent_request_without_waiting_for_service_lock() {
        let pool = WorkerPool::new(Duration::from_secs(60));
        let _guard = pool.state.lock().unwrap();
        assert_eq!(
            call(&pool, Path::new("one"), json!({})).unwrap_err().code,
            "AI_BUSY"
        );
    }

    #[test]
    fn idle_session_is_reaped_and_next_request_restarts() {
        let pool = WorkerPool::new(Duration::from_millis(100));
        call(&pool, Path::new("one"), json!({})).unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        while pool.state.lock().unwrap().is_some() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        assert!(pool.state.lock().unwrap().is_none());
        assert_eq!(
            call(&pool, Path::new("one"), json!({})).unwrap()["usage"]["n"],
            1
        );
    }

    #[test]
    fn timeout_cleans_up_and_does_not_replay_request() {
        let pool = WorkerPool::new(Duration::from_secs(60));
        let temp = tempfile::tempdir().unwrap();
        let marker = temp.path().join("calls.txt");
        // 先用宽松截止时间完成解释器冷启动，避免并行测试负载下 1 秒超时在请求送达前触发。
        let warm = call(&pool, Path::new("one"), json!({})).unwrap();
        assert_eq!(warm["usage"]["n"], 1);
        let error = pool
            .call(
                Path::new("one"),
                command(),
                "retrieve-context",
                json!({"mode":"hang", "marker":marker}),
                Duration::from_secs(1),
            )
            .unwrap_err();
        assert_eq!(error.code, "AI_TIMEOUT");
        assert!(pool.state.lock().unwrap().is_none());
        assert_eq!(std::fs::read_to_string(marker).unwrap(), "called\n");
        assert_eq!(
            call(&pool, Path::new("one"), json!({})).unwrap()["usage"]["n"],
            1
        );
    }

    #[test]
    fn idle_reaper_does_not_interrupt_active_request() {
        let pool = WorkerPool::new(Duration::from_millis(50));
        let result = call(&pool, Path::new("one"), json!({"mode":"slow"})).unwrap();
        assert_eq!(result["usage"]["n"], 1);
        assert!(pool.state.lock().unwrap().is_some());
    }

    #[test]
    fn blocked_stdin_write_is_also_bounded_by_deadline() {
        let pool = WorkerPool::new(Duration::from_secs(60));
        let mut command = command();
        command.env("PROJECTHUB_TEST_NEVER_READ_INPUT", "1");
        let started = Instant::now();
        let error = pool
            .call(
                Path::new("one"),
                command,
                "retrieve-context",
                json!({"payload":"x".repeat(super::super::MAX_REQUEST - 100)}),
                Duration::from_secs(1),
            )
            .unwrap_err();
        assert_eq!(error.code, "AI_TIMEOUT");
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(pool.state.lock().unwrap().is_none());
    }

    #[test]
    fn rejects_broken_frames_and_recovers_on_next_call() {
        let pool = WorkerPool::new(Duration::from_secs(60));
        for mode in ["exit", "oversize", "partial", "wrong-id"] {
            assert_eq!(
                call(&pool, Path::new("one"), json!({"mode":mode}))
                    .unwrap_err()
                    .code,
                "AI_ERROR"
            );
            assert!(pool.state.lock().unwrap().is_none());
            assert_eq!(
                call(&pool, Path::new("one"), json!({})).unwrap()["usage"]["n"],
                1
            );
        }
    }

    #[test]
    fn model_failure_preserves_process_and_hides_diagnostics() {
        let pool = WorkerPool::new(Duration::from_secs(60));
        let error = call(&pool, Path::new("one"), json!({"mode":"model-error"})).unwrap_err();
        assert_eq!(error.code, "AI_UNAVAILABLE");
        assert!(!error.message.contains("secret"));
        assert_eq!(
            call(&pool, Path::new("one"), json!({})).unwrap()["usage"]["n"],
            2
        );
    }

    /// 构造真实项目工作进程；清除外部模型配置，仅在显式提供目录时启用本地 ONNX。
    fn project_command(local_model: Option<&std::ffi::OsStr>) -> (PathBuf, Command) {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .to_owned();
        let module = root.join("python");
        let python = module.join(if cfg!(windows) {
            ".venv/Scripts/python.exe"
        } else {
            ".venv/bin/python"
        });
        let mut command = Command::new(python);
        command.current_dir(module).args([
            "-E",
            "-s",
            "-X",
            "utf8",
            "-B",
            "-m",
            "projecthub_ai.cli",
            "worker",
        ]);
        for (name, _) in std::env::vars_os() {
            let name_text = name.to_string_lossy();
            if [
                "PROJECTHUB_LLM_",
                "PROJECTHUB_EMBEDDING_",
                "PROJECTHUB_LOCAL_EMBEDDING_",
                "OPENAI_",
            ]
            .iter()
            .any(|prefix| name_text.starts_with(prefix))
            {
                command.env_remove(name);
            }
        }
        if let Some(directory) = local_model {
            command.env("PROJECTHUB_LOCAL_EMBEDDING_DIR", directory);
        }
        (root, command)
    }

    #[test]
    fn real_python_worker_matches_rust_jsonl_protocol() {
        let pool = WorkerPool::new(Duration::from_secs(60));
        let request = json!({"query":"合成检索", "allow_remote_embedding":false,
            "token_budget":240, "top_k":3, "documents":[]});
        for _ in 0..2 {
            let (root, command) = project_command(None);
            let result = pool
                .call(
                    &root,
                    command,
                    "retrieve-context",
                    request.clone(),
                    Duration::from_secs(10),
                )
                .unwrap();
            assert_eq!(result["usage"]["mode"], "BM25_ONLY");
        }
        assert_eq!(pool.state.lock().unwrap().as_ref().unwrap().next_id, 2);
    }

    #[test]
    #[ignore = "显式设置 PROJECTHUB_LOCAL_EMBEDDING_DIR 后运行；使用本地大模型，不访问网络"]
    fn real_local_model_is_reused_and_reports_cold_warm_timings() {
        let directory =
            std::env::var_os("PROJECTHUB_LOCAL_EMBEDDING_DIR").expect("请显式指定本地模型目录");
        let pool = WorkerPool::new(Duration::from_secs(300));
        let request = json!({"query":"数据库连接互斥与并发锁怎么处理", "allow_remote_embedding":false,
        "token_budget":240, "top_k":3, "documents":[
            {"doc_id":1,"source_type":"decision","source_id":"dec-lock","title":"跨进程互斥方案",
             "content":"桌面端与 MCP Server 共用 SQLite 跨进程文件锁，确保写操作串行化与 WAL 一致性。",
             "content_hash":"a".repeat(64),"bm25_rank":2},
            {"doc_id":2,"source_type":"memory","source_id":"mem-ui","title":"前端界面主题",
             "content":"使用 React 与灰绿色调面板展示检验舱和阶段任务列表。",
             "content_hash":"b".repeat(64),"bm25_rank":1},
            {"doc_id":3,"source_type":"issue","source_id":"iss-eval","title":"离线评测样本规范",
             "content":"离线 Eval 样本全部使用合成脱敏数据，不导入个人项目记录。",
             "content_hash":"c".repeat(64),"bm25_rank":null}
        ]});
        let mut timings = Vec::new();
        let mut process_ids = Vec::new();
        for _ in 0..2 {
            let (root, command) = project_command(Some(&directory));
            let started = Instant::now();
            let result = pool
                .call(
                    &root,
                    command,
                    "retrieve-context",
                    request.clone(),
                    Duration::from_secs(60),
                )
                .unwrap();
            timings.push(started.elapsed().as_millis());
            process_ids.push(pool.state.lock().unwrap().as_ref().unwrap().child.id());
            assert_eq!(result["usage"]["mode"], "HYBRID");
            assert_eq!(result["items"][0]["source_id"], "dec-lock");
            assert_eq!(result["new_embeddings"].as_array().unwrap().len(), 3);
            assert!(result["used_tokens"].as_u64().unwrap() <= 240);
        }
        assert_eq!(process_ids[0], process_ids[1]);
        println!(
            "local_model_same_pid=true cold_ms={} warm_ms={}",
            timings[0], timings[1]
        );
        pool.shutdown();
        assert!(pool.state.lock().unwrap().is_none());
    }

    #[test]
    fn rejects_response_for_wrong_operation() {
        let pool = WorkerPool::new(Duration::from_secs(60));
        assert_eq!(
            pool.call(
                Path::new("one"),
                command(),
                "check-evidence",
                json!({}),
                Duration::from_secs(5),
            )
            .unwrap_err()
            .code,
            "AI_ERROR"
        );
        assert!(pool.state.lock().unwrap().is_none());
    }
}

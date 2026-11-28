use crate::{
    common as c,
    error::{AppError, AppResult},
    lifecycle::{compare_saved_git, saved_git_diff_source, SavedGitDiff},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// 检验舱的专用只读请求。没有保存请求号或人工验收字段。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CheckInput {
    pub project_id: String,
    pub task_id: String,
    #[serde(default)]
    pub(crate) retrieved_context: Vec<RetrievedSelection>,
    #[serde(deserialize_with = "c::integer")]
    expected_revision: i64,
    execution_id: Option<String>,
    execution: Option<Execution>,
    verification: Verification,
}

/// 表单中的本次执行草稿，仅保留核对所需字段。
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Execution {
    actor: String,
    outcome: String,
    summary: String,
    state: String,
}

/// 用户填写的实际验证证据；不会读取引用指向的外部文件。
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Verification {
    method: String,
    scope: String,
    command: String,
    passed: bool,
    covers_scope: bool,
    notes: String,
    references: String,
}

/// 用户从同项目检索结果中选择的历史引用；正文始终由 Rust 重新查询。
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RetrievedSelection {
    pub(crate) source_type: String,
    pub(crate) source_id: String,
    pub(crate) content_hash: String,
}

/// 保留原始证据类型，避免将当前工作区误用于已保存的执行。
enum GitSource {
    Saved(Option<SavedGitDiff>),
    Index(Option<String>),
}

/// 脱离数据库连接的核对快照；Git 和模型调用均在服务锁外进行。
pub struct CheckContext {
    request: Value,
    git: GitSource,
}

impl CheckInput {
    /// 返回本次核对引用的历史条目数量（用于观测统计）。
    pub fn retrieved_count(&self) -> usize {
        self.retrieved_context.len()
    }

    /// 解析并校验表单字段；超长、无效参数在读取数据库前退回。
    pub fn parse(raw: Value) -> AppResult<Self> {
        let mut input: Self = c::object(raw)?;
        c::id(&input.project_id)?;
        c::id(&input.task_id)?;
        c::positive(input.expected_revision)?;
        if input.retrieved_context.len() > 12 {
            return Err(AppError::invalid("核对最多引用 12 条关联历史"));
        }
        for item in &input.retrieved_context {
            if !["memory", "issue", "decision", "task", "snapshot"].contains(&item.source_type.as_str()) {
                return Err(AppError::invalid("关联历史来源类型无效"));
            }
            c::id(&item.source_id)?;
            if item.content_hash.len() != 64 || !item.content_hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return Err(AppError::invalid("关联历史内容标识无效"));
            }
        }
        match (&input.execution_id, &mut input.execution) {
            (Some(id), None) => c::id(id)?,
            (None, Some(e)) => {
                c::text(&mut e.actor, 1, 200)?;
                c::text(&mut e.summary, 1, 20000)?;
                c::text(&mut e.state, 1, 5000)?;
                if !["SUCCESS", "FAILED", "INTERRUPTED"].contains(&e.outcome.as_str()) {
                    return Err(AppError::invalid("请选择实际执行结果"));
                }
            }
            _ => {
                return Err(AppError::invalid(
                    "请选择已有执行或填写本次执行，两者只能选一项",
                ))
            }
        }
        let v = &mut input.verification;
        if !["TEST", "BUILD", "MANUAL"].contains(&v.method.as_str()) {
            return Err(AppError::invalid("验证方式无效"));
        }
        c::text(&mut v.scope, 1, 5000)?;
        c::text(&mut v.command, 0, 5000)?;
        c::text(&mut v.notes, 1, 10000)?;
        c::text(&mut v.references, 0, 10000)?;
        Ok(input)
    }

    /// 核对任务仍为请求指定的修订；返回同项目任务，过期时返回冲突。
    pub fn current_task(&self, conn: &Connection) -> AppResult<Value> {
        let task = c::task(conn, &self.project_id, &self.task_id)?;
        c::revision(
            task["revision"].as_i64().unwrap_or_default(),
            Some(self.expected_revision),
        )?;
        Ok(task)
    }

    /// 在同一个只读快照内提取任务、当前执行及 Git 比较所需字段，不写业务记录。
    pub fn capture(&self, conn: &Connection) -> AppResult<CheckContext> {
        let tx = conn.unchecked_transaction()?;
        let task = self.current_task(&tx)?;
        let project = c::project(&tx, &self.project_id)?;
        let retrieved = crate::retrieval::load_selections(
            &tx,
            &self.project_id,
            &self.retrieved_context,
        )?;
        let directory = project["directory"].as_str();
        let (execution, git) = if let Some(id) = &self.execution_id {
            let execution = c::one(&tx,
                "SELECT actor,outcome,summary,state FROM executions WHERE id=?1 AND project_id=?2 AND task_id=?3 AND work_epoch=?4 AND outcome='SUCCESS'",
                rusqlite::params![id, self.project_id, self.task_id, task["work_epoch"].as_i64()])?;
            let execution = execution
                .filter(|_| task["current_execution_id"] == id.as_str())
                .ok_or_else(|| AppError::invalid("所选执行不再属于当前有效轮次，请刷新后核对"))?;
            (
                execution,
                GitSource::Saved(saved_git_diff_source(&tx, directory, id)?),
            )
        } else {
            (
                serde_json::to_value(&self.execution)?,
                GitSource::Index(directory.map(str::to_owned)),
            )
        };
        let request = json!({
            "task":{"title":task["title"],"description":task["description"],"scope":task["scope"],
                "non_goals":task["non_goals"],"acceptance":task["acceptance"]},
            "execution":execution,"verification":self.verification,"retrieved_context":retrieved,
        });
        tx.commit()?;
        Ok(CheckContext { request, git })
    }
}

impl CheckContext {
    /// 在服务锁外运行只读 Git 检查，返回仅包含相对文件名和统计的模型输入。
    pub fn into_request(self) -> Value {
        let mut request = self.request;
        let comparison = match self.git {
            GitSource::Saved(source) => compare_saved_git(source),
            GitSource::Index(dir) => crate::git::compare_index(dir.as_deref()).unwrap_or_else(|_| {
                json!({"diff":null,"message":"未绑定可用 Git 仓库、缺少 HEAD 或读取失败；没有暂存区改动统计。"})
            }),
        };
        let diff = &comparison["diff"];
        let mut files = diff["files"].as_array().into_iter().flatten().take(100).map(|file| {
            json!({"path":file["path"],"insertions":file["insertions"],"deletions":file["deletions"],"binary":file["binary"]})
        }).collect::<Vec<_>>();
        // 超长路径也算证据裁剪，不把裁剪后文件数当成仓库完整变化。
        let selected = files.len();
        files.retain(|file| file["path"].as_str().is_some_and(|p| p.len() <= 1024));
        let truncated = diff["truncated"] == true
            || selected != files.len()
            || diff["files"]
                .as_array()
                .is_some_and(|all| all.len() > selected);
        let message = comparison["message"].as_str().unwrap_or_default();
        request["git_diff"] = json!({"available": !diff.is_null(),"message": message,
            "before_commit":diff["before_commit"],"after_commit":diff["after_commit"],"truncated":truncated,
            "files": files,"stats":diff.get("stats").cloned().unwrap_or_else(|| json!({}))});
        request
    }
}

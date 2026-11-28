use crate::{
    database::Database,
    error::{AppError, AppResult},
};
use chrono::{SecondsFormat, Utc};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{json, Value};

pub struct Service {
    pub database: Database,
    pub data: crate::data::DataManager,
    pub plan_preview: Option<crate::plan_exchange::Preview>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteInput {
    note: String,
}
impl Service {
    pub fn new(database: Database) -> Self {
        Self {
            database,
            data: crate::data::DataManager::new(env!("CARGO_PKG_VERSION")),
            plan_preview: None,
        }
    }
    pub fn dispatch(&mut self, channel: &str, input: Value) -> AppResult<Value> {
        if !CHANNELS.contains(&channel) {
            return Err(AppError::invalid("不允许的命令"));
        }
        match channel {
            "memory:detail" | "memory:save" | "memory:issue-save" | "memory:sessions" | "memory:session-save" => crate::memory::dispatch(self.database.connection_mut()?, channel, input),
            "context:retrieve" => Err(AppError::invalid("混合检索必须通过桌面放锁入口调用")),
            "context:draft" | "context:save" | "context:list" | "context:detail" => crate::context::dispatch(self.database.connection_mut()?, channel, input),
            "history:tasks" | "history:executions" | "history:pending-acceptance" => crate::history::dispatch(self.database.connection()?, channel, input),
            "supervision:detail" | "supervision:path-save" | "supervision:path-check" => crate::supervision::dispatch(self.database.connection_mut()?, channel, input),
            "closeout:draft" | "closeout:preview" | "closeout:save" | "closeout:list" => crate::closeout::dispatch(self.database.connection_mut()?, channel, input),
            "transfer:export" => crate::exchange::export(self.database.connection_mut()?, input),
            "transfer:import-confirm" => {
                let result=crate::plan_exchange::confirm(self.database.connection_mut()?, self.plan_preview.as_ref(), input)?;
                self.plan_preview=None;
                Ok(result)
            }
            "transfer:import-receipt" => crate::plan_exchange::receipt(self.database.connection()?, input),
            "mutation:receipt" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct ReceiptInput { operation: String, request_id: String, project_id: String, task_id: Option<String> }
                let key: ReceiptInput = serde_json::from_value(input).map_err(|_| AppError::invalid("回执查询参数不正确"))?;
                crate::common::mutation_receipt(self.database.connection()?, &key.operation, &key.request_id, &key.project_id, key.task_id.as_deref())
            }
            "projects:list"
            | "projects:detail"
            | "projects:save"
            | "projects:save-phase"
            | "projects:save-task"
            | "projects:status"
            | "projects:mainline"
            | "projects:task-transition"
            | "requirements:save"
            | "requirements:transition"
            | "requirements:convert"
            | "data:relink"
            | "data:recent" => {
                crate::projects::dispatch(self.database.connection_mut()?, channel, input)
            }
            "decisions:list" | "decisions:detail" | "decisions:save" => {
                crate::decisions::dispatch(self.database.connection_mut()?, channel, input)
            }
            "system:ai-stats" => crate::ai_observability::summary(self.database.connection()?, input),
            "flow:detail" | "flow:draft" | "flow:snapshot-save" | "flow:record" | "flow:record-receipt"
            | "flow:git-baseline" | "flow:git-compare" | "flow:commit-link" | "flow:verification-relation" => {
                crate::lifecycle::dispatch(self.database.connection_mut()?, channel, input)
            }
            "flow:git-observe" | "flow:git-review" | "flow:fingerprint-check" => {
                crate::evidence::dispatch(self.database.connection_mut()?, channel, input)
            }
            "settings:get-startup-note" => {
                if !input.is_null() {
                    return Err(AppError::invalid("此命令不接受参数"));
                }
                let note: Option<String> = self
                    .database
                    .connection()?
                    .query_row(
                        "SELECT value FROM app_settings WHERE key='initialization.startupNote'",
                        [],
                        |r| r.get(0),
                    )
                    .optional()?;
                Ok(json!(note.unwrap_or_default()))
            }
            "settings:set-startup-note" => {
                let input: NoteInput = crate::common::object(input)?;
                if input.note.encode_utf16().count() > 1000 {
                    return Err(AppError::invalid("检查文字不能超过 1000 个 UTF-16 单位"));
                }
                self.database.connection()?.execute("INSERT INTO app_settings(key,value,updated_at) VALUES('initialization.startupNote',?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",rusqlite::params![input.note,Utc::now().to_rfc3339_opts(SecondsFormat::Millis,true)])?;
                Ok(Value::Null)
            }
            _ => Err(AppError::new(
                "BUSINESS_RULE",
                format!("该功能尚未迁移：{channel}。当前是基础链路原型，请继续使用阶段 A 正式版。"),
            )),
        }
    }
}

pub const CHANNELS: &[&str] = &[
    "mutation:receipt",
    "transfer:export", "transfer:import-pick", "transfer:import-confirm", "transfer:import-receipt",
    "supervision:detail", "supervision:path-save", "supervision:path-check",
    "closeout:draft", "closeout:preview", "closeout:save", "closeout:list",
    "flow:git-baseline", "flow:git-compare", "flow:commit-link", "flow:verification-relation",
    "flow:git-observe", "flow:git-review", "flow:fingerprint-pick", "flow:fingerprint-check",
    "memory:detail", "memory:save", "memory:issue-save", "memory:sessions", "memory:session-save", "memory:session-copy",
    "context:draft", "context:save", "context:list", "context:detail", "context:retrieve", "context:copy", "context:export", "history:tasks",
    "flow:references-copy",
    "history:executions",
    "history:pending-acceptance",
    "decisions:list",
    "decisions:detail",
    "decisions:save",
    "system:status",
    "system:ai-stats",
    "settings:get-startup-note",
    "settings:set-startup-note",
    "projects:list",
    "projects:detail",
    "projects:save",
    "projects:save-phase",
    "projects:save-task",
    "projects:status",
    "projects:mainline",
    "projects:task-transition",
    "projects:choose-directory",
    "requirements:save",
    "requirements:transition",
    "requirements:convert",
    "flow:detail",
    "flow:draft",
    "flow:snapshot-save",
    "flow:snapshot-copy",
    "flow:snapshot-export",
    "flow:record",
    "flow:record-receipt",
    "data:backup",
    "data:restore-preview",
    "data:restore",
    "data:git",
    "data:git-history",
    "data:relink",
    "data:recent",
];

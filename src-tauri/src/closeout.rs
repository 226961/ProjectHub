use crate::{common as c, error::{AppError, AppResult}, lifecycle};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectKey { project_id: String }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScopeKey { project_id: String, phase_id: Option<String> }

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirm {
    project_id: String,
    phase_id: Option<String>,
    request_id: Option<String>,
    source_revision: i64,
    excluded_task_ids: Vec<String>,
    scope_notes: String,
    delivery_version: String,
    delivery_commit: String,
    delivery_form: String,
    references: String,
    unverified: String,
    follow_up: String,
    close_as_complete: bool,
    confirmed: bool,
}

/// 读取指定项目或阶段当时的任务和证据，待处理遗留只包含 NEW 需求。
fn source(conn: &Connection, project_id: &str, phase_id: Option<&str>) -> AppResult<Value> {
    c::id(project_id)?;
    let project = c::project(conn,project_id)?;
    let phase = phase_id.map(|id| {c::id(id)?; c::phase(conn,project_id,id)}).transpose()?;
    let tasks = c::all(conn,"SELECT id,project_id,title,status,scope,acceptance,revision,work_epoch,current_execution_id,phase_id,block_reason FROM tasks WHERE project_id=?1 AND (?2 IS NULL OR phase_id=?2) ORDER BY priority,rowid",params![project_id,phase_id])?;
    let mut records = Vec::with_capacity(tasks.len());
    for mut task in tasks {
        let coverage = lifecycle::coverage(conn,&task)?;
        let acceptance = c::one(conn,"SELECT id,passed,notes,verification_ids,created_at FROM acceptances WHERE execution_id=?1 ORDER BY rowid DESC LIMIT 1",[coverage["execution_id"].as_str()])?;
        task["accepted"] = json!(task["status"] == "ACCEPTED" && coverage["ready"] == true && acceptance.as_ref().is_some_and(|item| item["passed"] == 1));
        task["coverage"] = coverage;
        task["acceptance_record"] = json!(acceptance);
        task["latest_execution"] = c::one(conn,"SELECT id,work_epoch,summary,state,outcome,created_at FROM executions WHERE project_id=?1 AND task_id=?2 AND work_epoch=?3 ORDER BY rowid DESC LIMIT 1",params![project_id,task["id"].as_str(),task["work_epoch"].as_i64()])?.unwrap_or(Value::Null);
        records.push(task);
    }
    let issues = c::all(conn,"SELECT id,title,details,revision FROM memory_issues WHERE project_id=?1 AND resolved=0 ORDER BY rowid",[project_id])?;
    let pending = c::all(conn,"SELECT id,title,description,revision FROM requirements WHERE project_id=?1 AND status='NEW' ORDER BY priority,rowid",[project_id])?;
    let previous = c::one(conn,"SELECT id FROM closeout_records WHERE project_id=?1 AND phase_id IS ?2 ORDER BY rowid DESC LIMIT 1",params![project_id,phase_id])?;
    Ok(json!({"project_id":project_id,"phase_id":phase_id,"project_name":project["name"],"project_goal":project["goal"],"project_status":project["status"],"source_revision":project["revision"],"phase":phase,"tasks":records,"issues":issues,"pending_requirements":pending,"previous_id":previous.map(|v|v["id"].clone())}))
}

/// 规范化人工范围和交付说明；没有明确决策就不能保存。
fn validated(raw: Value, saving: bool) -> AppResult<Confirm> {
    let mut input: Confirm = c::object(raw)?;
    c::id(&input.project_id)?;
    if let Some(phase) = &input.phase_id { c::id(phase)?; }
    if saving {
        c::id(input.request_id.as_deref().ok_or_else(|| AppError::invalid("缺少保存请求标识。"))?)?;
        if !input.confirmed { return Err(AppError::invalid("请先确认交付范围与遗留项。")); }
    }
    c::positive(input.source_revision)?;
    for field in [&mut input.delivery_version,&mut input.delivery_commit,&mut input.delivery_form] { c::text(field,0,300)?; }
    for field in [&mut input.scope_notes,&mut input.references,&mut input.unverified,&mut input.follow_up] { c::text(field,0,10000)?; }
    for id in &input.excluded_task_ids { c::id(id)?; }
    input.excluded_task_ids.sort_unstable();
    input.excluded_task_ids.dedup();
    if !input.excluded_task_ids.is_empty() && (input.scope_notes.is_empty() || input.follow_up.is_empty()) {
        return Err(AppError::invalid("明确排除或延期任务时，须填写范围说明和后续安排。"));
    }
    Ok(input)
}

/// 按同一份时点依据生成预览及持久化正文；范围内未验收时强制标记未完成。
fn render(source: &Value, input: &Confirm) -> AppResult<(String, String)> {
    if source["source_revision"].as_i64() != Some(input.source_revision) {
        return Err(AppError::new("CONFLICT", "来源记录已变化，请重新生成并核对；原输入不应覆盖新依据。"));
    }
    let field = |row: &Value, key: &str| row[key].as_str().unwrap_or_default().to_owned();
    let ids: BTreeSet<&str> = input.excluded_task_ids.iter().map(String::as_str).collect();
    let tasks = source["tasks"].as_array().ok_or_else(|| AppError::storage("结项任务来源格式不正确"))?;
    if ids.iter().any(|id| !tasks.iter().any(|t| t["id"] == *id)) {
        return Err(AppError::invalid("排除的任务必须属于本次项目或阶段。"));
    }
    let in_scope = |t: &&Value| !ids.contains(t["id"].as_str().unwrap_or_default());
    let remaining: Vec<_> = tasks.iter().filter(in_scope).collect();
    let complete = input.close_as_complete && !remaining.is_empty() && remaining.iter().all(|t| t["accepted"] == true);
    let kind = if input.phase_id.is_some() { "阶段完成记录" } else { "项目结项摘要" };
    let outcome = if complete { "COMPLETE" } else { "INCOMPLETE" };
    let mut body = format!("# {kind}：{}\n\n- 结论：{}\n- 来源修订：{}\n- 当时项目状态：{}\n- 项目目标：{}\n",field(source,"project_name"),if complete {"本次明确范围已结项"} else {"未完成"},input.source_revision,field(source,"project_status"),field(source,"project_goal"));
    if !source["phase"].is_null() { body.push_str(&format!("- 阶段：{}\n- 当时阶段目标：{}\n", field(&source["phase"],"name"), field(&source["phase"],"goal"))); }
    if let Some(id) = source["previous_id"].as_str() { body.push_str(&format!("- 接续记录：closeout:{id}\n")); }
    let note = |text: &str| if text.is_empty() { "未登记".to_owned() } else { text.to_owned() };
    body.push_str(&format!("\n## 范围内任务\n\n{}\n",note(&input.scope_notes)));
    if remaining.is_empty() { body.push_str("\n没有纳入本次范围的任务，不据此判定完成。\n"); }
    for task in remaining {
        let title = field(task,"title");
        let id = field(task,"id");
        let status = field(task,"status");
        let accepted = if task["accepted"] == true { "已验收" } else { "未验收" };
        body.push_str(&format!("\n- {title}：{accepted}（{status}），task:{id}，第 {} 轮",task["work_epoch"]));
        if let Some(execution) = task["coverage"]["execution_id"].as_str() { body.push_str(&format!("；execution:{execution}")); }
        if let Some(verification_ids) = task["coverage"]["full_pass_ids"].as_array() {
            for id in verification_ids.iter().filter_map(Value::as_str) { body.push_str(&format!("；verification:{id}")); }
        }
        if let Some(id) = task["acceptance_record"]["id"].as_str() { body.push_str(&format!("；acceptance:{id}")); }
        body.push('\n');
    }
    body.push_str("\n## 明确移出范围或延期的任务\n");
    if ids.is_empty() { body.push_str("\n无。\n"); }
    for task in tasks.iter().filter(|t| ids.contains(t["id"].as_str().unwrap_or_default())) {
        body.push_str(&format!("\n- {}：{}；task:{}\n",field(task,"title"),field(task,"status"),field(task,"id")));
    }
    for (key,label,prefix) in [("issues","未解决问题（项目级）","issue"),("pending_requirements","待处理需求（项目级）","requirement")] {
        body.push_str(&format!("\n## {label}\n"));
        let items = source[key].as_array().ok_or_else(|| AppError::storage("结项遗留来源格式不正确"))?;
        if items.is_empty() { body.push_str("\n暂无登记。\n"); }
        for row in items { body.push_str(&format!("\n- {}；{prefix}:{}\n",field(row,"title"),field(row,"id"))); }
    }
    body.push_str(&format!("\n## 实际交付与边界\n\n- 版本：{}\n- 提交：{}\n- 交付形态 / 渠道：{}\n\n### 交付物引用\n\n{}\n\n### 未验收或未验证事项\n\n{}\n\n### 遗留与后续安排\n\n{}\n\n摘要仅记录时点结论，不代表已上传、发布或归档。\n",note(&input.delivery_version),note(&input.delivery_commit),note(&input.delivery_form),note(&input.references),note(&input.unverified),note(&input.follow_up)));
    Ok((outcome.into(),body))
}

/// 在修订校验后的事务内追加摘要、操作历史和幂等回执，不改变阶段或项目状态。
fn save(conn: &mut Connection, input: Confirm) -> AppResult<Value> {
    let payload = serde_json::to_value(&input)?;
    c::command(conn,"closeout.save",&payload,|tx| {
        let source = source(tx,&input.project_id,input.phase_id.as_deref())?;
        let (outcome,body) = render(&source,&input)?;
        let id = c::new_id();
        let request_id = input.request_id.as_deref().unwrap_or_default();
        tx.execute("INSERT INTO closeout_records(id,project_id,phase_id,previous_id,source_revision,outcome,source_json,decision_json,body,request_id,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",params![id,input.project_id,input.phase_id,source["previous_id"].as_str(),input.source_revision,outcome,source.to_string(),payload.to_string(),body,request_id,c::now()])?;
        c::touch(tx,&input.project_id)?;
        let (kind, entity) = input.phase_id.as_deref().map(|phase| ("phase",phase)).unwrap_or(("project",&input.project_id));
        c::history(tx,request_id,&input.project_id,kind,entity,"closeout.saved",&Value::Null,&json!({"closeout_id":id,"outcome":outcome,"source_revision":input.source_revision}),"")?;
        Ok(json!({"id":id,"outcome":outcome}))
    })
}

/// 分派结项只读草稿、预览、历史和显式保存；按项目隔离。
pub fn dispatch(conn: &mut Connection, channel: &str, raw: Value) -> AppResult<Value> {
    match channel {
        "closeout:draft" => {
            let key: ScopeKey = c::object(raw)?;
            let tx = conn.transaction()?;
            source(&tx,&key.project_id,key.phase_id.as_deref())
        }
        "closeout:preview" => {
            let input = validated(raw,false)?;
            let tx = conn.transaction()?;
            let source = source(&tx,&input.project_id,input.phase_id.as_deref())?;
            let (outcome,body) = render(&source,&input)?;
            Ok(json!({"outcome":outcome,"body":body}))
        }
        "closeout:save" => save(conn,validated(raw,true)?),
        "closeout:list" => {
            let key: ProjectKey = c::object(raw)?;
            c::id(&key.project_id)?;
            c::project(conn,&key.project_id)?;
            Ok(json!(c::all(conn,"SELECT id,phase_id,previous_id,source_revision,outcome,body,created_at FROM closeout_records WHERE project_id=?1 ORDER BY rowid DESC",[&key.project_id])?))
        }
        _ => Err(AppError::invalid("不支持的结项命令")),
    }
}

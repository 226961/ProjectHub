use crate::{
    common as c,
    error::{AppError, AppResult},
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TaskKey {
    project_id: String,
    task_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SnapshotKey {
    project_id: String,
    task_id: String,
    snapshot_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReferenceKey {
    project_id: String,
    task_id: String,
    execution_id: String,
    verification_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecordReceiptKey {
    project_id: String,
    task_id: String,
    request_id: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct GitBaselineInput {
    project_id:String, task_id:String, request_id:String,
    #[serde(deserialize_with="c::integer")] expected_revision:i64,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CommitLinkInput {
    project_id:String, task_id:String, request_id:String, execution_id:String, commit_hash:String,
    #[serde(default)] note:String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct VerificationRelationInput {
    project_id:String, task_id:String, request_id:String, execution_id:String,
    verification_id:String, related_verification_id:String, relation_kind:String, note:String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SnapshotInput {
    project_id: String,
    task_id: String,
    request_id: String,
    #[serde(deserialize_with = "c::integer")]
    expected_revision: i64,
    body: String,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct NewExecution {
    actor: String,
    outcome: String,
    summary: String,
    state: String,
    #[serde(default)]
    snapshot_id: Option<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Verification {
    method: String,
    scope: String,
    #[serde(default)]
    command: String,
    state: String,
    passed: bool,
    #[serde(default)]
    covers_scope: bool,
    notes: String,
    #[serde(default)]
    references: String,
    #[serde(default)]
    resolves: Vec<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Acceptance {
    passed: bool,
    notes: String,
    #[serde(default)]
    verification_ids: Vec<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    project_id: String,
    task_id: String,
    request_id: String,
    #[serde(deserialize_with = "c::integer")]
    expected_revision: i64,
    #[serde(default)]
    execution_id: Option<String>,
    #[serde(default)]
    execution: Option<NewExecution>,
    #[serde(default)]
    verification: Option<Verification>,
    #[serde(default)]
    acceptance: Option<Acceptance>,
}
fn rule(message: &str) -> AppError {
    AppError::new("BUSINESS_RULE", message)
}

/// 统一新旧结果登记回执：旧 id 即执行标识，未保存的验证、验收和修订号返回 null。
fn normalize_record_receipt(mut result: Value) -> Value {
    if result.get("execution_id").is_none() {
        result["execution_id"] = result.get("id").cloned().unwrap_or(Value::Null);
    }
    for key in ["verification_id", "acceptance_id", "task_revision"] {
        if result.get(key).is_none() {
            result[key] = Value::Null;
        }
    }
    result
}

/// 仅按原请求标识读取结果登记回执，并验证回执仍属于指定项目和任务。
pub fn record_receipt(conn: &Connection, input: Value) -> AppResult<Value> {
    let key: RecordReceiptKey = c::object(input)?;
    task_ids(&key.project_id, &key.task_id)?;
    c::id(&key.request_id)?;
    let receipt = c::one(
        conn,
        "SELECT r.operation,r.result FROM mutation_requests r WHERE r.request_id=?1",
        [&key.request_id],
    )?.ok_or_else(|| AppError::new("NOT_FOUND", "未找到该请求的保存回执。"))?;
    if receipt["operation"] != "execution.record" {
        return Err(AppError::new("NOT_FOUND", "未找到该请求的结果登记回执。"));
    }
    let result: Value = serde_json::from_str(receipt["result"].as_str().unwrap_or(""))
        .map_err(|_| AppError::storage("请求回执结果损坏"))?;
    let execution_id = result["execution_id"].as_str().or_else(|| result["id"].as_str())
        .ok_or_else(|| AppError::storage("结果登记回执缺少执行标识"))?;
    let execution = c::one(conn,
        "SELECT project_id,task_id FROM executions WHERE id=?1", [execution_id])?
        .ok_or_else(|| AppError::storage("结果登记回执对应的执行记录不存在"))?;
    if execution["project_id"] != key.project_id || execution["task_id"] != key.task_id {
        return Err(AppError::new("NOT_FOUND", "未找到该项目和任务的结果登记回执。"));
    }
    Ok(normalize_record_receipt(result))
}
fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}
fn number(value: &Value, key: &str) -> i64 {
    value[key].as_i64().unwrap_or(0)
}
fn or<'a>(value: &'a Value, key: &str, fallback: &'a str) -> &'a str {
    let text = string(value, key);
    if text.is_empty() {
        fallback
    } else {
        text
    }
}
fn task_ids(project: &str, task: &str) -> AppResult<()> {
    c::id(project)?;
    c::id(task)
}
fn id_list(values: &[String]) -> AppResult<()> {
    if values.len() > 100 {
        return Err(AppError::invalid("引用列表最多100项"));
    }
    for value in values {
        c::id(value)?;
    }
    Ok(())
}
fn validate_record(input: &mut Record) -> AppResult<()> {
    task_ids(&input.project_id, &input.task_id)?;
    c::id(&input.request_id)?;
    c::positive(input.expected_revision)?;
    if let Some(id) = &input.execution_id {
        c::id(id)?;
    }
    if let Some(e) = &mut input.execution {
        c::text(&mut e.actor, 1, 200)?;
        c::text(&mut e.summary, 1, 20000)?;
        c::text(&mut e.state, 1, 5000)?;
        if !["SUCCESS", "FAILED", "INTERRUPTED"].contains(&e.outcome.as_str()) {
            return Err(AppError::invalid("执行结果无效"));
        }
        if let Some(id) = &e.snapshot_id {
            c::id(id)?;
        }
    }
    if let Some(v) = &mut input.verification {
        if !["TEST", "BUILD", "MANUAL"].contains(&v.method.as_str()) {
            return Err(AppError::invalid("验证方式无效"));
        }
        c::text(&mut v.scope, 1, 5000)?;
        c::text(&mut v.command, 0, 5000)?;
        c::text(&mut v.state, 1, 5000)?;
        c::text(&mut v.notes, 1, 10000)?;
        c::text(&mut v.references, 0, 10000)?;
        id_list(&v.resolves)?;
    }
    if let Some(a) = &mut input.acceptance {
        c::text(&mut a.notes, 1, 10000)?;
        id_list(&a.verification_ids)?;
    }
    Ok(())
}
/// 将 Git 查询结果验证为稳定快照字段；未知状态可保存，但不得伪装为干净。
fn git_snapshot_fields(snapshot:&Value)->AppResult<(String,Option<String>,Option<String>,Option<i64>,String,String,String)> {
    let kind=string(snapshot,"kind");
    if !["OK","UNBOUND","PATH_MISSING","UNAVAILABLE","NOT_REPOSITORY","NO_COMMITS","DETACHED","ERROR"].contains(&kind) {
        return Err(AppError::invalid("Git 状态类型不受支持"));
    }
    let dirty=snapshot["dirty"].as_bool().map(i64::from);
    let checked=string(snapshot,"checked_at");
    if checked.is_empty(){return Err(AppError::invalid("Git 状态缺少采集时间"))}
    let files=snapshot.get("files").filter(|value|value.is_array()).cloned().unwrap_or_else(||json!([]));
    let summary=snapshot.get("summary").filter(|value|value.is_object()).cloned().unwrap_or_else(||json!({"files":0,"staged":0,"unstaged":0,"untracked":0,"truncated":false}));
    Ok((kind.to_owned(),snapshot["branch"].as_str().map(str::to_owned),snapshot["commit"].as_str().map(str::to_owned),dirty,checked.to_owned(),files.to_string(),summary.to_string()))
}

/// 保存不可变 Git 观察；验证沿用原执行的前置基线，后采的记录不能回填旧执行。
fn insert_git_snapshot(tx: &Connection, task: &Value, directory: Option<&str>, capture_kind: &str, execution_id: Option<&str>, verification_id: Option<&str>, snapshot: &Value) -> AppResult<String> {
    let (kind,branch,commit,dirty,checked,files,summary)=git_snapshot_fields(snapshot)?;
    let (project_id,task_id,epoch)=(string(task,"project_id"),string(task,"id"),number(task,"work_epoch"));
    let baseline = match capture_kind {
        "EXECUTION" => c::one(tx,"SELECT id AS baseline FROM git_evidence_snapshots WHERE project_id=?1 AND task_id=?2 AND work_epoch=?3 AND capture_kind='BEFORE_EXECUTION' ORDER BY rowid DESC LIMIT 1",params![project_id,task_id,epoch])?,
        "VERIFICATION" => c::one(tx,"SELECT baseline_snapshot_id AS baseline FROM git_evidence_snapshots WHERE execution_id=?1 AND capture_kind='EXECUTION'",[execution_id])?,
        _ => None,
    };
    let baseline = baseline.as_ref().and_then(|row| row["baseline"].as_str());
    let id=c::new_id();
    tx.execute("INSERT INTO git_evidence_snapshots(id,project_id,task_id,work_epoch,capture_kind,execution_id,verification_id,baseline_snapshot_id,directory,repository_kind,branch,commit_hash,dirty,checked_at,files_json,summary_json,message,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18)",params![id,project_id,task_id,epoch,capture_kind,execution_id,verification_id,baseline,directory,kind,branch,commit,dirty,checked,files,summary,string(snapshot,"message"),c::now()])?;
    Ok(id)
}

/// 显式记录当前轮次的执行前 Git 状态；与任务修订冲突时不保存。
fn git_baseline(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let input: GitBaselineInput=c::object(raw)?;
    task_ids(&input.project_id,&input.task_id)?;
    c::positive(input.expected_revision)?;
    let normalized=serde_json::to_value(&input)?;
    if let Some(value)=c::cached_mutation(conn,"git-evidence.baseline",&normalized)? { return Ok(value); }
    let task=c::task(conn,&input.project_id,&input.task_id)?;
    c::revision(number(&task,"revision"),Some(input.expected_revision))?;
    let project=c::project(conn,&input.project_id)?;
    let directory=project["directory"].as_str();
    let sample=crate::git::evidence(directory);
    c::command(conn,"git-evidence.baseline",&normalized,|tx| {
        let task=c::task(tx,&input.project_id,&input.task_id)?;
        c::revision(number(&task,"revision"),Some(input.expected_revision))?;
        if c::project(tx,&input.project_id)?["directory"] != project["directory"] { return Err(AppError::new("CONFLICT","关联目录已变化，请重新采集。")); }
        if ["CANCELLED","ACCEPTED","DEFERRED"].contains(&string(&task,"status")) || project["status"]=="ARCHIVED" { return Err(rule("该任务当前不可记录执行前状态。")); }
        let id=insert_git_snapshot(tx,&task,directory,"BEFORE_EXECUTION",None,None,&sample)?;
        c::history(tx,&input.request_id,&input.project_id,"task",&input.task_id,"git-evidence.baseline",&Value::Null,&json!({"id":id,"work_epoch":task["work_epoch"],"kind":sample["kind"]}),"")?;
        Ok(json!({"id":id}))
    })
}

/// 校验指定执行归属；证据补充不会改写执行或推进任务状态。
fn owned_execution(conn: &Connection, project: &str, task: &str, execution: &str) -> AppResult<()> {
    task_ids(project,task)?;
    c::id(execution)?;
    if c::one(conn,"SELECT id FROM executions WHERE project_id=?1 AND task_id=?2 AND id=?3",params![project,task,execution])?.is_none() {
        return Err(AppError::new("NOT_FOUND","执行不属于此项目和任务。"));
    }
    Ok(())
}

/// 将项目关联仓库中真实存在的提交附到指定历史执行；同一提交不重复关联。
fn link_commit(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input:CommitLinkInput=c::object(raw)?;
    c::text(&mut input.note,0,2000)?;
    input.commit_hash.make_ascii_lowercase();
    if !(4..=64).contains(&input.commit_hash.len()) || !input.commit_hash.bytes().all(|byte|byte.is_ascii_hexdigit()) { return Err(AppError::invalid("提交标识必须是十六进制文本")); }
    let normalized=serde_json::to_value(&input)?;
    if let Some(value)=c::cached_mutation(conn,"git-evidence.commit-link",&normalized)? {return Ok(value);}
    owned_execution(conn,&input.project_id,&input.task_id,&input.execution_id)?;
    let project=c::project(conn,&input.project_id)?;
    let hash=crate::git::resolve_commit(project["directory"].as_str(),&input.commit_hash).map_err(|_|rule("关联仓库无法确认该提交，请刷新列表并选择实际提交。"))?;
    c::command(conn,"git-evidence.commit-link",&normalized,|tx| {
        owned_execution(tx,&input.project_id,&input.task_id,&input.execution_id)?;
        if c::project(tx,&input.project_id)?["directory"]!=project["directory"] {return Err(AppError::new("CONFLICT","关联目录已变化，请重新选择提交。"));}
        if c::one(tx,"SELECT id FROM execution_commits WHERE execution_id=?1 AND commit_hash=?2",params![input.execution_id,hash])?.is_some() {return Err(rule("此执行已关联该提交。"));}
        let id=c::new_id();
        tx.execute("INSERT INTO execution_commits VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![id,input.project_id,input.task_id,input.execution_id,hash,input.note,c::now(),input.request_id])?;
        c::history(tx,&input.request_id,&input.project_id,"task",&input.task_id,"git-evidence.commit-linked",&Value::Null,&json!({"id":id,"execution_id":input.execution_id,"commit_hash":hash}),&input.note)?;
        Ok(json!({"id":id}))
    })
}

/// 追加同执行的重复或补充关系，不修改原验证，也不参与有效验证和验收判定。
fn annotate_verification(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input:VerificationRelationInput=c::object(raw)?;
    c::text(&mut input.note,1,2000)?;
    if input.verification_id==input.related_verification_id || !matches!(input.relation_kind.as_str(),"DUPLICATE"|"SUPPLEMENT") {return Err(AppError::invalid("关联需要两个不同验证和有效关系类型"));}
    c::command(conn,"git-evidence.verification-relation",&serde_json::to_value(&input)?,|tx| {
        for verification in [&input.verification_id,&input.related_verification_id] {
            let owner=crate::evidence::verification_owner(tx,&input.project_id,&input.task_id,verification)?;
            if owner["id"]!=input.execution_id {return Err(rule("两个验证必须属于同一次执行。"));}
        }
        let id=c::new_id();
        tx.execute("INSERT INTO verification_relations VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![id,input.project_id,input.task_id,input.execution_id,input.verification_id,input.related_verification_id,input.relation_kind,input.note,c::now(),input.request_id])?;
        c::history(tx,&input.request_id,&input.project_id,"task",&input.task_id,"git-evidence.verification-related",&Value::Null,&json!({"id":id,"verification_id":input.verification_id,"related_verification_id":input.related_verification_id,"kind":input.relation_kind}),&input.note)?;
        Ok(json!({"id":id}))
    })
}

/// 取得与执行状态一致的全范围通过依据和仍未解决的失败，供登记与只读摘要共同使用。
fn proof_facts(conn: &Connection, execution: &Value) -> AppResult<(Vec<Value>, Vec<Value>, Vec<Value>)> {
    let proofs = c::all(conn, "SELECT v.*, p.id AS resolved_by FROM verifications v LEFT JOIN verification_resolutions r ON r.failed_id=v.id LEFT JOIN verifications p ON p.id=r.passed_id AND p.execution_id=v.execution_id AND p.passed=1 AND p.state=?2 AND (p.covers_scope=1 OR p.scope=v.scope) WHERE v.execution_id=?1 ORDER BY v.rowid", params![string(execution,"id"),string(execution,"state")])?;
    let passed = proofs.iter().filter(|v| v["passed"] == 1 && v["covers_scope"] == 1 && v["state"] == execution["state"]).cloned().collect();
    let failed = proofs.iter().filter(|v| v["passed"] == 0 && v["resolved_by"].is_null()).cloned().collect();
    Ok((proofs, passed, failed))
}

/// 汇总当前轮次的证据与验收前置条件，旧执行与关系注记不参与计算。
pub(crate) fn coverage(conn: &Connection, task: &Value) -> AppResult<Value> {
    let execution = c::one(conn, "SELECT * FROM executions WHERE id=?1 AND project_id=?2 AND task_id=?3 AND work_epoch=?4 AND outcome='SUCCESS'", params![task["current_execution_id"].as_str(),string(task,"project_id"),string(task,"id"),number(task,"work_epoch")])?;
    let (proofs, full, failures) = execution.as_ref().map(|e| proof_facts(conn, e)).transpose()?.unwrap_or_default();
    let eligible = ["IN_PROGRESS", "IMPLEMENTED", "VERIFIED", "ACCEPTED"].contains(&string(task,"status"));
    let mut missing = Vec::new();
    if !eligible { missing.push("任务状态不允许登记验收"); }
    if execution.is_none() { missing.push("本轮没有当前成功执行"); }
    if full.is_empty() { missing.push("缺少单条覆盖任务全范围的有效通过记录"); }
    if !failures.is_empty() { missing.push("仍有未解决的验证失败"); }
    let ids = |rows: &[Value]| rows.iter().map(|v| string(v,"id").to_owned()).collect::<Vec<_>>();
    Ok(json!({"work_epoch":task["work_epoch"],"execution_id":execution.as_ref().map(|e| string(e,"id")),"task_scope":task["scope"],"declared_scopes":proofs.iter().map(|v| json!({"id":v["id"],"scope":v["scope"],"passed":v["passed"],"covers_scope":v["covers_scope"]})).collect::<Vec<_>>(),"full_pass_ids":ids(&full),"unresolved_failure_ids":ids(&failures),"ready":missing.is_empty(),"missing":missing}))
}

/// 返回项目内执行、验证、验收与只读 Git 证据关系；不从自由文本推断关联。
fn detail(conn: &Connection, key: &TaskKey) -> AppResult<Value> {
    task_ids(&key.project_id, &key.task_id)?;
    let task = c::task(conn,&key.project_id,&key.task_id)?;
    Ok(json!({"coverage":coverage(conn,&task)?,"task":task,
        "snapshots":c::all(conn,"SELECT * FROM handoff_snapshots WHERE task_id=?1 ORDER BY created_at DESC,rowid DESC",[&key.task_id])?,
        "executions":c::all(conn,"SELECT * FROM executions WHERE task_id=?1 ORDER BY created_at DESC,rowid DESC",[&key.task_id])?,
        "verifications":c::all(conn,"SELECT v.*,r.passed_id AS resolved_by FROM verifications v JOIN executions e ON e.id=v.execution_id LEFT JOIN verification_resolutions r ON r.failed_id=v.id WHERE e.task_id=?1 ORDER BY v.created_at DESC,v.rowid DESC",[&key.task_id])?,
        "acceptances":c::all(conn,"SELECT a.* FROM acceptances a JOIN executions e ON e.id=a.execution_id WHERE e.task_id=?1 ORDER BY a.created_at DESC,a.rowid DESC",[&key.task_id])?,
        "git_evidence":c::all(conn,"SELECT * FROM git_evidence_snapshots WHERE project_id=?1 AND task_id=?2 ORDER BY created_at DESC,rowid DESC",params![key.project_id,key.task_id])?,
        "execution_commits":c::all(conn,"SELECT * FROM execution_commits WHERE project_id=?1 AND task_id=?2 ORDER BY linked_at DESC,rowid DESC",params![key.project_id,key.task_id])?,
        "verification_relations":c::all(conn,"SELECT * FROM verification_relations WHERE project_id=?1 AND task_id=?2 ORDER BY created_at DESC,rowid DESC",params![key.project_id,key.task_id])?,
        "file_fingerprints":c::all(conn,"SELECT * FROM verification_file_fingerprints WHERE project_id=?1 AND task_id=?2 ORDER BY checked_at DESC,rowid DESC",params![key.project_id,key.task_id])?}))
}
pub fn snapshot(conn: &Connection, input: Value) -> AppResult<Value> {
    let k: SnapshotKey = c::object(input)?;
    task_ids(&k.project_id, &k.task_id)?;
    c::id(&k.snapshot_id)?;
    c::task(conn, &k.project_id, &k.task_id)?;
    c::one(
        conn,
        "SELECT * FROM handoff_snapshots WHERE id=?1 AND project_id=?2 AND task_id=?3",
        params![k.snapshot_id, k.project_id, k.task_id],
    )?
    .ok_or_else(|| AppError::new("NOT_FOUND", "快照不存在或不属于本任务。"))
}
pub fn saved_references(conn: &Connection, input: Value) -> AppResult<String> {
    let k: ReferenceKey = c::object(input)?;
    task_ids(&k.project_id, &k.task_id)?;
    c::id(&k.execution_id)?;
    c::id(&k.verification_id)?;
    c::task(conn, &k.project_id, &k.task_id)?;
    let row = c::one(
        conn,
        "SELECT v.\"references\" FROM verifications v JOIN executions e ON e.id=v.execution_id WHERE v.id=?1 AND e.id=?2 AND e.project_id=?3 AND e.task_id=?4",
        params![k.verification_id, k.execution_id, k.project_id, k.task_id],
    )?.ok_or_else(|| AppError::new("NOT_FOUND", "验证记录不存在或不属于本执行。"))?;
    let references = row["references"].as_str().ok_or_else(|| AppError::storage("证据引用格式异常"))?;
    if references.trim().is_empty() {
        return Err(rule("此验证没有外部引用可复制。"));
    }
    Ok(references.to_owned())
}
fn draft(conn: &Connection, key: &TaskKey) -> AppResult<String> {
    let data = detail(conn, key)?;
    let project = c::project(conn, &key.project_id)?;
    let task = &data["task"];
    let phase = if let Some(id) = project["current_phase_id"].as_str() {
        Some(c::phase(conn, &key.project_id, id)?)
    } else {
        None
    };
    let focus = if let Some(id) = project["focus_task_id"].as_str() {
        Some(c::task(conn, &key.project_id, id)?)
    } else {
        None
    };
    let executions = data["executions"]
        .as_array()
        .ok_or_else(|| AppError::storage("执行列表格式异常"))?;
    let verifications = data["verifications"]
        .as_array()
        .ok_or_else(|| AppError::storage("验证列表格式异常"))?;
    let acceptances = data["acceptances"]
        .as_array()
        .ok_or_else(|| AppError::storage("验收列表格式异常"))?;
    let current = executions
        .iter()
        .find(|e| e["id"] == task["current_execution_id"]);
    let unresolved = current.is_some_and(|e| {
        verifications
            .iter()
            .any(|v| v["execution_id"] == e["id"] && v["passed"] == 0 && v["resolved_by"].is_null())
    });
    let proofs: Vec<_> = if unresolved {
        vec![]
    } else {
        verifications
            .iter()
            .filter(|v| current.is_some_and(|e| v["execution_id"] == e["id"]) && v["passed"] == 1)
            .collect()
    };
    let completed: Vec<_> = acceptances
        .iter()
        .filter(|a| a["passed"] == 1)
        .take(3)
        .filter_map(|a| executions.iter().find(|e| e["id"] == a["execution_id"]))
        .collect();
    let completed = if completed.is_empty() {
        "暂无已验收执行，不推定完成".into()
    } else {
        completed
            .iter()
            .map(|e| format!("- {}", string(e, "summary")))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let proof_text = if proofs.is_empty() {
        "本轮尚无有效通过记录".into()
    } else {
        proofs
            .iter()
            .map(|v| {
                format!(
                    "- {}；状态：{}；结果：{}；引用：{}",
                    string(v, "scope"),
                    string(v, "state"),
                    string(v, "notes"),
                    or(v, "references", "无外部引用")
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let phase_text = phase
        .as_ref()
        .map(|p| format!("{}：{}", string(p, "name"), or(p, "goal", "未记录阶段目标")))
        .unwrap_or_else(|| "未设置".into());
    Ok(format!("# 项目交接卡：{}\n\n- 生成时间：{}\n- 模板：A-v1\n- 项目目录：{}\n\n## 项目目标\n{}\n\n## 技术栈和关键约束\n{}\n不修改未授权范围，不自动提交/推送，不操作真实数据。\n\n## 当前阶段\n{}\n\n## 当前主线任务\n{}\n\n## 本次任务目标\n{}\n{}\n\n## 允许范围\n{}\n\n## 禁止修改范围\n{}\n\n## 最近完成内容\n{}\n\n## 本次已验证内容及引用\n{}\n\n## 阻塞和遗留\n{}\n\n## 验收条件\n{}\n\n## 下一步建议\n围绕本次任务执行；登记独立结果，补充实际验证后由用户确认验收。\n",
        string(&project,"name"),c::now(),or(&project,"directory","未关联"),or(&project,"goal","未记录"),or(&project,"tech_stack","未记录技术栈"),phase_text,focus.as_ref().map(|f|string(f,"title")).unwrap_or("未设置"),string(task,"title"),or(task,"description","未补充说明"),or(task,"scope","未记录，请先确认"),or(task,"non_goals","未记录，请先确认"),completed,proof_text,or(task,"block_reason","无已登记阻塞；不代表不存在未发现问题"),or(task,"acceptance","未记录，请先确认")))
}
fn save_snapshot(conn: &mut Connection, input: Value) -> AppResult<Value> {
    let input: SnapshotInput = c::object(input)?;
    task_ids(&input.project_id, &input.task_id)?;
    c::id(&input.request_id)?;
    c::positive(input.expected_revision)?;
    if input.body.encode_utf16().count() > 150000 || c::js_trim(&input.body).is_empty() {
        return Err(AppError::invalid(
            "交接正文不能为空或超过150000个UTF-16单位",
        ));
    }
    let normalized = serde_json::to_value(&input)?;
    c::command(conn, "snapshot.save", &normalized, |tx| {
        c::revision(
            number(&c::task(tx, &input.project_id, &input.task_id)?, "revision"),
            Some(input.expected_revision),
        )?;
        let id = c::new_id();
        tx.execute(
            "INSERT INTO handoff_snapshots VALUES (?1,?2,?3,'A-v1',?4,?5)",
            params![id, input.project_id, input.task_id, input.body, c::now()],
        )?;
        c::touch(tx, &input.project_id)?;
        c::history(
            tx,
            &input.request_id,
            &input.project_id,
            "task",
            &input.task_id,
            "snapshot.saved",
            &Value::Null,
            &json!({"snapshot_id":id}),
            "",
        )?;
        Ok(json!({"id":id}))
    })
}
/// 原子登记执行、验证及验收；校验失败则回滚，原 request_id 重放返回兼容后的保存回执。
fn record(conn: &mut Connection, input: Value) -> AppResult<Value> {
    for key in ["execution", "verification", "acceptance"] {
        if input
            .get(key)
            .is_some_and(|v| !v.is_null() && !v.is_object())
        {
            return Err(AppError::invalid("执行、验证和验收必须为对象"));
        }
    }
    let mut input: Record = c::object(input)?;
    validate_record(&mut input)?;
    let normalized = serde_json::to_value(&input)?;
    let result = c::command(conn, "execution.record", &normalized, |tx| {
        let task = c::task(tx, &input.project_id, &input.task_id)?;
        let project = c::project(tx, &input.project_id)?;
        c::revision(number(&task, "revision"), Some(input.expected_revision))?;
        if input.execution_id.is_some()
            && input.verification.is_none()
            && input.acceptance.is_none()
        {
            return Err(rule("请选择需要登记的验证或验收。"));
        }
        if input.execution_id.is_some() == input.execution.is_some() {
            return Err(rule("请选择已有执行，或登记新执行，不能同时提交。"));
        }
        let execution = if let Some(e) = &input.execution {
            if let Some(id) = &e.snapshot_id {
                snapshot(
                    tx,
                    json!({"project_id":input.project_id,"task_id":input.task_id,"snapshot_id":id}),
                )?;
            }
            if e.outcome == "SUCCESS"
                && !["IN_PROGRESS", "IMPLEMENTED"].contains(&string(&task, "status"))
            {
                return Err(rule(
                    "成功结果需任务处于进行中或已实现；重新开发先回到进行中。",
                ));
            }
            let id = c::new_id();
            let at = c::now();
            let epoch = number(&task, "work_epoch");
            tx.execute("INSERT INTO executions(id,project_id,task_id,work_epoch,actor,outcome,summary,state,snapshot_id,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![id,input.project_id,input.task_id,epoch,e.actor,e.outcome,e.summary,e.state,e.snapshot_id,at])?;
            json!({"id":id,"project_id":input.project_id,"task_id":input.task_id,"work_epoch":epoch,"actor":e.actor,"outcome":e.outcome,"summary":e.summary,"state":e.state,"snapshot_id":e.snapshot_id,"created_at":at})
        } else {
            c::one(
                tx,
                "SELECT * FROM executions WHERE id=?1 AND project_id=?2 AND task_id=?3",
                params![input.execution_id, input.project_id, input.task_id],
            )?
            .ok_or_else(|| rule("执行必须属于同一任务。"))?
        };
        let id = string(&execution, "id");
        let can_advance = execution["outcome"] == "SUCCESS"
            && execution["work_epoch"] == task["work_epoch"]
            && (input.execution.is_some() || task["current_execution_id"] == execution["id"]);
        if (input.verification.is_some() || input.acceptance.is_some()) && !can_advance {
            return Err(rule("不能使用旧轮次、非当前或失败执行推进验证/验收。"));
        }
        if (input.verification.is_some() || input.acceptance.is_some())
            && !["IN_PROGRESS", "IMPLEMENTED", "VERIFIED", "ACCEPTED"]
                .contains(&string(&task, "status"))
        {
            return Err(rule("请先解除阻塞/延期，再登记验证与验收。"));
        }
        if task["status"] == "ACCEPTED" && (input.verification.as_ref().is_some_and(|v| !v.passed) || input.acceptance.as_ref().is_some_and(|a| !a.passed)) {
            return Err(rule("此登记会改变已验收状态。请先明确重开任务并填写原因。"));
        }
        let mut verification_id = None;
        let mut acceptance_id_result = None;
        if let Some(v) = &input.verification {
            if v.state != string(&execution, "state") {
                return Err(rule(
                    "验证所针对的代码/文档状态必须与该执行一致；新结果请登记新执行。",
                ));
            }
            if !v.resolves.is_empty() && !v.passed {
                return Err(rule("只有通过验证可解决先前失败。"));
            }
            let vid = c::new_id();
            tx.execute("INSERT INTO verifications(id,execution_id,method,scope,command,state,passed,covers_scope,notes,\"references\",created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",params![vid,id,v.method,v.scope,v.command,v.state,i64::from(v.passed),i64::from(v.covers_scope),v.notes,v.references,c::now()])?;
            for failed_id in &v.resolves {
                let failed = c::one(
                    tx,
                    "SELECT * FROM verifications WHERE id=?1 AND execution_id=?2 AND passed=0",
                    params![failed_id, id],
                )?
                .ok_or_else(|| rule("解决的失败记录必须属于本次执行。"))?;
                if !v.covers_scope && failed["scope"] != v.scope {
                    return Err(rule(
                        "复核范围必须覆盖要解决的失败，或明确覆盖本任务全部范围。",
                    ));
                }
                tx.execute(
                    "INSERT INTO verification_resolutions VALUES(?1,?2)",
                    params![failed_id, vid],
                )?;
            }
            verification_id = Some(vid);
        }
        let (_, valid, failures) = proof_facts(tx, &execution)?;
        let unresolved = !failures.is_empty();
        let mut next = if can_advance {
            if !valid.is_empty() && !unresolved {
                "VERIFIED"
            } else {
                "IMPLEMENTED"
            }
        } else {
            string(&task, "status")
        };
        if can_advance && task["status"] == "ACCEPTED" && next == "VERIFIED" {
            next = "ACCEPTED";
        }
        if let Some(a) = &input.acceptance {
            let mut ids: Vec<String> = Vec::new();
            if a.verification_ids.is_empty() {
                ids = valid.iter().map(|v| string(v, "id").to_owned()).collect();
            } else {
                for id in &a.verification_ids {
                    if !ids.contains(id) {
                        ids.push(id.clone());
                    }
                }
            }
            if ids.is_empty()
                || ids
                    .iter()
                    .any(|id| !valid.iter().any(|v| string(v, "id") == id))
                || unresolved
            {
                return Err(rule(
                    "验收需要当前执行覆盖任务范围的有效通过记录，且无未解决失败。",
                ));
            }
            let acceptance_id = c::new_id();
            tx.execute(
                "INSERT INTO acceptances VALUES(?1,?2,?3,?4,?5,?6)",
                params![
                    acceptance_id,
                    id,
                    i64::from(a.passed),
                    a.notes,
                    serde_json::to_string(&ids)?,
                    c::now()
                ],
            )?;
            acceptance_id_result = Some(acceptance_id);
            next = if a.passed { "ACCEPTED" } else { "IN_PROGRESS" };
        }
        if can_advance {
            if next == "ACCEPTED" && project["focus_task_id"] == task["id"] {
                c::update(
                    tx,
                    "projects",
                    &input.project_id,
                    &json!({"focus_task_id":null}),
                )?;
                c::history(
                    tx,
                    &input.request_id,
                    &input.project_id,
                    "project",
                    &input.project_id,
                    "mainline.cleared",
                    &json!({"phase_id":project["current_phase_id"],"task_id":project["focus_task_id"]}),
                    &json!({"phase_id":project["current_phase_id"],"task_id":null}),
                    "该执行已获人工验收",
                )?;
            }
            let mut changed = json!({"status":next,"current_execution_id":if next=="IN_PROGRESS"{Value::Null}else{json!(id)}});
            if next == "IN_PROGRESS" {
                changed["work_epoch"] = json!(number(&task, "work_epoch") + 1);
            }
            c::update(tx, "tasks", &input.task_id, &changed)?;
        } else {
            c::update(
                tx,
                "tasks",
                &input.task_id,
                &json!({"status":task["status"]}),
            )?;
        }
        c::touch(tx, &input.project_id)?;
        c::history(
            tx,
            &input.request_id,
            &input.project_id,
            "task",
            &input.task_id,
            "execution.recorded",
            &json!({"status":task["status"]}),
            &json!({"execution_id":id,"verification_id":verification_id,"status":next,"acceptance":input.acceptance.as_ref().map(|a|a.passed)}),
            "",
        )?;
        if input.execution.is_some() || verification_id.is_some() {
            let directory=project["directory"].as_str();
            let sample=crate::git::evidence(directory);
            if input.execution.is_some() {
                insert_git_snapshot(tx,&task,directory,"EXECUTION",Some(id),None,&sample)?;
            }
            if let Some(verification) = &verification_id {
                insert_git_snapshot(tx,&task,directory,"VERIFICATION",Some(id),Some(verification),&sample)?;
            }
        }
        let saved_task = c::task(tx, &input.project_id, &input.task_id)?;
        Ok(json!({
            "id":id,
            "execution_id":id,
            "verification_id":verification_id,
            "acceptance_id":acceptance_id_result,
            "task_revision":saved_task["revision"],
        }))
    })?;
    Ok(normalize_record_receipt(result))
}
/// 将执行前后两份 Git 快照转为独立于数据库连接的比较参数。
pub(crate) struct SavedGitDiff {
    directory: String,
    before: String,
    after: String,
}

/// 按已保存执行读取比较参数；绑定目录改变或缺少基线时返回 None。
pub(crate) fn saved_git_diff_source(conn: &Connection, directory: Option<&str>, execution_id: &str) -> AppResult<Option<SavedGitDiff>> {
    let Some(directory) = directory else { return Ok(None); };
    let row = c::one(conn,"SELECT b.commit_hash AS before_hash,e.commit_hash AS after_hash,b.directory AS before_directory,e.directory AS after_directory FROM git_evidence_snapshots e JOIN git_evidence_snapshots b ON b.id=e.baseline_snapshot_id AND b.project_id=e.project_id AND b.task_id=e.task_id AND b.work_epoch=e.work_epoch WHERE e.execution_id=?1 AND e.capture_kind='EXECUTION'",[execution_id])?;
    Ok(row.and_then(|row| {
        if row["before_directory"] != directory || row["after_directory"] != directory {
            return None;
        }
        Some(SavedGitDiff {
            directory: directory.to_owned(),
            before: row["before_hash"].as_str()?.to_owned(),
            after: row["after_hash"].as_str()?.to_owned(),
        })
    }))
}

/// 只读比较执行前后的已提交内容；不将当前工作区充作历史证据。
pub(crate) fn compare_saved_git(source: Option<SavedGitDiff>) -> Value {
    if let Some(source) = source {
        if let Ok(diff) = crate::git::compare_commits(Some(&source.directory), &source.before, &source.after) {
            return json!({"diff":diff,"message":"仅比较当时的已提交内容；无法重建历史未提交内容。"});
        }
    }
    json!({"diff":null,"message":"执行前基线或提交不可用，无法比较；历史未提交内容无法重建。"})
}

/// 查询归属并使用已关联仓库比较执行前后的已提交变化。
fn git_diff(conn: &Connection, raw: Value) -> AppResult<Value> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct DiffKey { project_id:String, task_id:String, execution_id:String }
    let key:DiffKey=c::object(raw)?;
    owned_execution(conn,&key.project_id,&key.task_id,&key.execution_id)?;
    let project=c::project(conn,&key.project_id)?;
    Ok(compare_saved_git(saved_git_diff_source(conn, project["directory"].as_str(), &key.execution_id)?))
}

/// 分派受控生命周期命令。
pub fn dispatch(conn: &mut Connection, channel: &str, input: Value) -> AppResult<Value> {
    match channel {
        "flow:git-baseline" => git_baseline(conn,input),
        "flow:git-compare" => git_diff(conn,input),
        "flow:commit-link" => link_commit(conn,input),
        "flow:verification-relation" => annotate_verification(conn,input),
        "flow:detail" | "flow:draft" => {
            let key = c::object(input)?;
            // Read the task, evidence and draft sources from the same committed state.
            let tx = conn.transaction()?;
            let value = if channel == "flow:detail" {
                detail(&tx, &key)?
            } else {
                json!(draft(&tx, &key)?)
            };
            tx.commit()?;
            Ok(value)
        }
        "flow:record-receipt" => record_receipt(conn, input),
        "flow:snapshot-save" => save_snapshot(conn, input),
        "flow:record" => record(conn, input),
        _ => Err(AppError::invalid("不是受支持的生命周期命令")),
    }
}

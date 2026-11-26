use crate::{
    common as c,
    error::{AppError, AppResult},
    git,
};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Component, Path},
    time::SystemTime,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct VerificationKey {
    project_id: String,
    task_id: String,
    verification_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReviewInput {
    project_id: String,
    task_id: String,
    verification_id: String,
    request_id: String,
    observation_token: String,
    decision: String,
    note: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FingerprintInput {
    project_id: String,
    task_id: String,
    verification_id: String,
    request_id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FingerprintKey {
    project_id: String,
    task_id: String,
    fingerprint_id: String,
}

/// 校验验证记录经过执行归属于指定任务，返回关联执行及其工作轮次。
pub(crate) fn verification_owner(
    conn: &Connection,
    project: &str,
    task: &str,
    verification: &str,
) -> AppResult<Value> {
    c::id(project)?;
    c::id(task)?;
    c::id(verification)?;
    c::one(conn, "SELECT e.id,e.work_epoch FROM verifications v JOIN executions e ON e.id=v.execution_id WHERE v.id=?1 AND e.project_id=?2 AND e.task_id=?3", params![verification,project,task])?
        .ok_or_else(|| AppError::new("NOT_FOUND", "验证记录不属于此项目和任务。"))
}

/// 以固定优先级比较已保存和当前 Git 观察，不把脏工作区的同名路径当作内容相同。
fn comparison(
    saved: Option<&Value>,
    current: &Value,
    same_directory: bool,
) -> (&'static str, &'static str) {
    let Some(saved) = saved else {
        return ("UNKNOWN", "旧验证未记录 Git 基线，无法判断。");
    };
    if !same_directory {
        return ("UNKNOWN", "项目关联目录已变化，无法比较原工作区。");
    }
    let available = |value: &Value| {
        matches!(
            value["kind"].as_str(),
            Some("OK" | "DETACHED" | "NO_COMMITS")
        )
    };
    if !available(saved) || !available(current) {
        return ("UNKNOWN", "至少一次 Git 状态不可用，无法判断。");
    }
    if ["commit", "branch"]
        .iter()
        .any(|key| saved[key] != current[key])
        || saved["dirty"]
            .as_bool()
            .zip(current["dirty"].as_bool())
            .is_some_and(|(before, after)| before != after)
    {
        return (
            "CHANGED",
            "提交、分支或工作区状态有变化，请人工判断是否与验证相关。",
        );
    }
    if [saved, current]
        .iter()
        .any(|s| s["summary"]["truncated"] != false)
    {
        return ("UNKNOWN", "文件清单不完整，无法判断工作区是否变化。");
    }
    if saved["files"] != current["files"] {
        return (
            "CHANGED",
            "工作区文件状态有变化，请人工判断是否与验证相关。",
        );
    }
    if current["dirty"] != false {
        return (
            "UNKNOWN",
            "工作区非干净；相同文件状态不能证明未提交内容未变化。",
        );
    }
    ("UNCHANGED", "可比较的 Git 状态未见变化；不能代替重新验证。")
}

/// 读取原验证快照和当前 Git 状态；只在确认有变化时生成与观察内容绑定的复核标识。
fn observe(conn: &Connection, key: &VerificationKey) -> AppResult<Value> {
    verification_owner(conn, &key.project_id, &key.task_id, &key.verification_id)?;
    let project = c::project(conn, &key.project_id)?;
    let current = git::evidence(project["directory"].as_str());
    let row = c::one(conn, "SELECT * FROM git_evidence_snapshots WHERE project_id=?1 AND task_id=?2 AND verification_id=?3", params![key.project_id,key.task_id,key.verification_id])?;
    let saved = row.as_ref().map(|row| -> AppResult<Value> {
        Ok(json!({"id":row["id"],"kind":row["repository_kind"],"branch":row["branch"],"commit":row["commit_hash"],
            "dirty":row["dirty"].as_i64().map(|n|n==1),"checked_at":row["checked_at"],
            "files":serde_json::from_str::<Value>(row["files_json"].as_str().unwrap_or(""))?,
            "summary":serde_json::from_str::<Value>(row["summary_json"].as_str().unwrap_or(""))?}))
    }).transpose()?;
    let (kind, message) = comparison(
        saved.as_ref(),
        &current,
        row.as_ref()
            .is_some_and(|row| row["directory"] == project["directory"]),
    );
    let token = (kind == "CHANGED").then(|| {
        let stable = json!([
            saved.as_ref().map(|v| &v["id"]),
            project["directory"],
            current["kind"],
            current["branch"],
            current["commit"],
            current["dirty"],
            current["summary"],
            current["files"]
        ]);
        format!("{:x}", Sha256::digest(stable.to_string()))
    });
    let reviewed = if let Some(token) = &token {
        c::one(conn, "SELECT id,decision,note,created_at FROM git_evidence_reviews WHERE project_id=?1 AND task_id=?2 AND verification_id=?3 AND observation_token=?4 ORDER BY rowid DESC LIMIT 1", params![key.project_id,key.task_id,key.verification_id,token])?
    } else {
        None
    };
    Ok(
        json!({"kind":kind,"message":message,"saved":saved,"current":current,"token":token,"reviewed":reviewed}),
    )
}

/// 再次观察相同变化后追加人工判断；冲突、读取失败和重复请求都不会改变验证有效性。
fn review(conn: &mut Connection, raw: Value) -> AppResult<Value> {
    let mut input: ReviewInput = c::object(raw)?;
    c::text(&mut input.note, 1, 2000)?;
    if !matches!(input.decision.as_str(), "UNRELATED" | "NEEDS_REVERIFY")
        || input.observation_token.len() != 64
        || !input
            .observation_token
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
    {
        return Err(AppError::invalid("无效的变化复核结论或观察标识"));
    }
    let normalized = json!({"project_id":input.project_id,"task_id":input.task_id,"verification_id":input.verification_id,"request_id":input.request_id,"observation_token":input.observation_token,"decision":input.decision,"note":input.note});
    if let Some(value) = c::cached_mutation(conn, "git-evidence.review", &normalized)? {
        return Ok(value);
    }
    let key = VerificationKey {
        project_id: input.project_id.clone(),
        task_id: input.task_id.clone(),
        verification_id: input.verification_id.clone(),
    };
    let observation = observe(conn, &key)?;
    if observation["token"] != input.observation_token {
        return Err(AppError::new(
            "CONFLICT",
            "Git 状态已变化或不可比较，请重新检查后核对。",
        ));
    }
    c::command(conn, "git-evidence.review", &normalized, |tx| {
        verification_owner(
            tx,
            &input.project_id,
            &input.task_id,
            &input.verification_id,
        )?;
        let id = c::new_id();
        let created_at = c::now();
        // 避免重复嵌入先前的复核说明；只保存这次实际观察及人工判断。
        let snapshot = json!({"kind":observation["kind"],"message":observation["message"],"saved":observation["saved"],"current":observation["current"]});
        tx.execute(
            "INSERT INTO git_evidence_reviews VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                id,
                input.project_id,
                input.task_id,
                input.verification_id,
                input.observation_token,
                snapshot.to_string(),
                input.decision,
                input.note,
                created_at,
                input.request_id
            ],
        )?;
        c::history(
            tx,
            &input.request_id,
            &input.project_id,
            "task",
            &input.task_id,
            "git-evidence.reviewed",
            &Value::Null,
            &json!({"id":id,"verification_id":input.verification_id,"decision":input.decision}),
            &input.note,
        )?;
        Ok(json!({"id":id,"decision":input.decision,"note":input.note,"created_at":created_at}))
    })
}

const MAX_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// 返回项目内普通文件的受限 SHA-256；不跟随项目外链接，不扫描目录或输出内容。
fn measure(root: &Path, relative: &Path) -> Value {
    let at = c::now();
    let failure = |status: &str| json!({"status":status,"sha256":null,"size_bytes":null,"modified_at":null,"checked_at":at});
    if !relative
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
        || relative.as_os_str().is_empty()
        || relative.to_string_lossy().contains(':')
    {
        return failure("UNREADABLE");
    }
    let Ok(root) = fs::canonicalize(root) else {
        return failure("UNREADABLE");
    };
    let target = match fs::canonicalize(root.join(relative)) {
        Ok(path) if path.starts_with(&root) => path,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return failure("MISSING"),
        _ => return failure("UNREADABLE"),
    };
    let Ok(before) = fs::metadata(&target) else {
        return failure("UNREADABLE");
    };
    if !before.is_file() {
        return failure("UNREADABLE");
    }
    if before.len() > MAX_FILE_BYTES {
        return failure("TOO_LARGE");
    }
    let Ok(modified) = before.modified() else {
        return failure("UNREADABLE");
    };
    let Ok(mut file) = fs::File::open(&target) else {
        return failure("UNREADABLE");
    };
    if !file.metadata().is_ok_and(|m| {
        m.is_file() && m.len() == before.len() && m.modified().ok() == Some(modified)
    }) {
        return failure("CHANGED_DURING_READ");
    }
    let mut hasher = Sha256::new();
    let mut total = 0;
    let mut buffer = [0; 32 * 1024];
    let started = std::time::Instant::now();
    loop {
        if started.elapsed() >= std::time::Duration::from_secs(4) {
            return failure("UNREADABLE");
        }
        let count = match file.read(&mut buffer) {
            Ok(n) => n,
            Err(_) => return failure("UNREADABLE"),
        };
        if count == 0 {
            break;
        }
        total += count as u64;
        if total > MAX_FILE_BYTES {
            return failure("TOO_LARGE");
        }
        hasher.update(&buffer[..count]);
    }
    if total != before.len()
        || !file
            .metadata()
            .is_ok_and(|m| m.len() == total && m.modified().ok() == Some(modified))
        || fs::canonicalize(root.join(relative)).ok().as_ref() != Some(&target)
        || !fs::metadata(&target)
            .is_ok_and(|m| m.is_file() && m.len() == total && m.modified().ok() == Some(modified))
    {
        return failure("CHANGED_DURING_READ");
    }
    json!({"status":"OK","sha256":format!("{:x}",hasher.finalize()),"size_bytes":total,"modified_at":timestamp(modified),"checked_at":at})
}

/// 将文件修改时间标准化为 UTC 时间。
fn timestamp(time: SystemTime) -> String {
    DateTime::<Utc>::from(time).to_rfc3339()
}

/// 在打开原生选择器前校验关联并给出默认目录，不接受 renderer 提供的文件路径。
pub fn fingerprint_directory(conn: &Connection, raw: Value) -> AppResult<String> {
    let input: FingerprintInput = c::object(raw)?;
    c::id(&input.request_id)?;
    verification_owner(
        conn,
        &input.project_id,
        &input.task_id,
        &input.verification_id,
    )?;
    let project = c::project(conn, &input.project_id)?;
    project["directory"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| AppError::new("BUSINESS_RULE", "请先关联项目目录；目录不需要是 Git 仓库。"))
}

/// 保存原生选中的项目内文件的初始观察，或返回原请求回执；不复制外部文件。
pub fn save_fingerprint(conn: &mut Connection, raw: Value, selected: &Path) -> AppResult<Value> {
    let root = fingerprint_directory(conn, raw.clone())?;
    let input: FingerprintInput = c::object(raw)?;
    let canonical_root = fs::canonicalize(&root)?;
    let canonical_file = fs::canonicalize(selected)?;
    let relative = canonical_file
        .strip_prefix(&canonical_root)
        .map_err(|_| AppError::invalid("请选择项目目录内的文件"))?;
    let path = relative
        .to_str()
        .ok_or_else(|| AppError::invalid("文件路径无法保存"))?;
    let path = if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path.to_owned()
    };
    // 不裁剪实际路径（含空格）；只校验格式与长度。
    if path.contains(':') || path.trim().is_empty() || path.encode_utf16().count() > 1000 {
        return Err(AppError::invalid("无效的相对路径"));
    }
    let root_directory = canonical_root
        .to_str()
        .ok_or_else(|| AppError::invalid("项目目录路径无法保存"))?;
    let normalized = json!({"project_id":input.project_id,"task_id":input.task_id,"verification_id":input.verification_id,"request_id":input.request_id,"root_directory":root_directory,"relative_path":path});
    if let Some(value) = c::cached_mutation(conn, "git-evidence.fingerprint", &normalized)? {
        return Ok(value);
    }
    let sample = measure(&canonical_root, Path::new(&path));
    c::command(conn, "git-evidence.fingerprint", &normalized, |tx| {
        let execution = verification_owner(
            tx,
            &input.project_id,
            &input.task_id,
            &input.verification_id,
        )?;
        let id = c::new_id();
        if c::project(tx, &input.project_id)?["directory"] != root {
            return Err(AppError::new(
                "CONFLICT",
                "项目目录已变化，请重新选择文件。",
            ));
        }
        tx.execute("INSERT INTO verification_file_fingerprints VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",params![id,input.project_id,input.task_id,execution["id"].as_str(),input.verification_id,root_directory,path,sample["status"].as_str(),sample["sha256"].as_str(),sample["size_bytes"].as_i64(),sample["modified_at"].as_str(),sample["checked_at"].as_str(),input.request_id])?;
        c::history(
            tx,
            &input.request_id,
            &input.project_id,
            "task",
            &input.task_id,
            "git-evidence.fingerprint",
            &Value::Null,
            &json!({"id":id,"verification_id":input.verification_id,"relative_path":path,"status":sample["status"]}),
            "",
        )?;
        Ok(json!({"id":id}))
    })
}

/// 仅复核已保存的同任务指纹，不接受任意路径，也不覆盖原证据。
fn recheck(conn: &Connection, raw: Value) -> AppResult<Value> {
    let input: FingerprintKey = c::object(raw)?;
    c::id(&input.project_id)?;
    c::id(&input.task_id)?;
    c::id(&input.fingerprint_id)?;
    let row = c::one(
        conn,
        "SELECT * FROM verification_file_fingerprints WHERE id=?1 AND project_id=?2 AND task_id=?3",
        params![input.fingerprint_id, input.project_id, input.task_id],
    )?
    .ok_or_else(|| AppError::new("NOT_FOUND", "指纹不属于此项目和任务。"))?;
    let project = c::project(conn, &input.project_id)?;
    let root = project["directory"]
        .as_str()
        .and_then(|root| fs::canonicalize(root).ok());
    let current = match root {
        Some(root) if root.to_str() == row["root_directory"].as_str() => measure(
            &root,
            Path::new(row["relative_path"].as_str().unwrap_or("")),
        ),
        // 重新关联到其他目录不能把原生选择授权转给同名文件。
        Some(_) => {
            json!({"status":"DIRECTORY_CHANGED","sha256":null,"size_bytes":null,"modified_at":null,"checked_at":c::now()})
        }
        None => {
            json!({"status":"UNREADABLE","sha256":null,"size_bytes":null,"modified_at":null,"checked_at":c::now()})
        }
    };
    let kind = if current["status"] != "OK" {
        "UNAVAILABLE"
    } else if row["status"] != "OK" {
        "NO_BASELINE"
    } else if row["sha256"] != current["sha256"]
        || row["size_bytes"] != current["size_bytes"]
        || row["modified_at"] != current["modified_at"]
    {
        "CHANGED"
    } else {
        "UNCHANGED"
    };
    Ok(json!({"kind":kind,"current":current}))
}

/// 匹配受控复核通道；文件选择走原生窗口，不接受文件路径参数。
pub fn dispatch(conn: &mut Connection, channel: &str, input: Value) -> AppResult<Value> {
    match channel {
        "flow:git-observe" => observe(conn, &c::object(input)?),
        "flow:git-review" => review(conn, input),
        "flow:fingerprint-check" => recheck(conn, input),
        _ => Err(AppError::invalid("不支持的证据复核命令")),
    }
}

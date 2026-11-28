use chrono::{SecondsFormat, Utc};
use serde_json::{json, Value};
use std::{
    io::Read,
    path::Path,
    process::{Command, Stdio},

    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant},
};

const GIT_TIMEOUT: Duration = Duration::from_secs(4);
const MAX_OUTPUT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug)]
pub enum GitFailure {
    Unavailable,
    Timeout,
    OutputLimit,
    Io,
    Exit { code: Option<i32>, stderr: String },
}

type RepositoryState = (Option<String>, Option<String>, bool);

const RECORD_SEPARATOR: &str = "\0";
const FIELD_SEPARATOR: &str = "\0";
const MAX_HISTORY_COMMITS: usize = 100;
const MAX_WORKTREE_FILES: usize = 1000;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryQuery {
    pub directory: Option<String>,
    #[serde(default)]
    pub before: Option<String>,
    #[serde(default = "default_page_size")]
    pub page_size: usize,
    #[serde(default)]
    pub commit: Option<String>,
}
fn default_page_size() -> usize { 50 }

/// 校验历史查询的分页和提交标识；返回中文错误文本，由调用层包装为 AppError。
/// git.rs 会被 include! 进不含 error 模块的测试 crate，故此处不引用 crate:: 路径。
pub fn validate_query(query: &HistoryQuery) -> Result<(), String> {
    if !(1..=MAX_HISTORY_COMMITS).contains(&query.page_size) {
        return Err("每页提交数须为 1～100。".to_owned());
    }
    for id in [&query.before, &query.commit].into_iter().flatten() {
        if !(4..=64).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("提交标识须为 4～64 位十六进制文本。".to_owned());
        }
    }
    Ok(())
}

/// 读取提交分页、提交文件统计和可选工作区分类；失败返回可区分状态，不伪造空历史。
pub fn history(query: HistoryQuery) -> Value {
    // 一次查询内的多条 Git 子命令共享一个总 deadline，避免历史读取累计超过约定上限。
    let deadline = Instant::now() + GIT_TIMEOUT;
    history_with(query.directory.as_deref(), &query, |path, args| {
        run_command(git_command(path, args), deadline)
    })
}

/// 使用同一个 Git 执行器读取关联仓库；测试可注入失败，生产路径始终只读。
pub fn history_with<F>(directory: Option<&str>, query: &HistoryQuery, mut execute: F) -> Value
where F: FnMut(&Path, &[&str]) -> Result<String, GitFailure> {
    let mut result = json!({"kind":"ERROR","branch":null,"commit":null,"message":"","checked_at":Utc::now().to_rfc3339_opts(SecondsFormat::Millis,true),
        "commits":null,"next_cursor":null,"selected_commit":null,"worktree":null});
    let Some(directory) = directory.filter(|path| !path.is_empty()) else {
        result["kind"] = json!("UNBOUND"); result["message"] = json!("未关联目录；无法读取提交历史。"); return result;
    };
    let directory = Path::new(directory);
    if !directory.is_dir() {
        result["kind"] = json!("PATH_MISSING"); result["message"] = json!("目录不可访问；无法读取提交历史。"); return result;
    }
    let read = (|| -> Result<(), GitFailure> {
        let inside = execute(directory, &["rev-parse", "--is-inside-work-tree"])?;
        if inside.trim() != "true" {
            result["kind"] = json!("NOT_REPOSITORY"); result["message"] = json!("此目录不是工作区仓库。"); return Ok(());
        }
        let branch = match execute(directory, &["symbolic-ref", "--quiet", "--short", "HEAD"]) {
            Ok(value) => Some(value.trim().to_owned()).filter(|v| !v.is_empty()),
            Err(GitFailure::Exit { code: Some(1), .. }) => None,
            Err(error) => return Err(error),
        };
        let head = match execute(directory, &["rev-parse", "--verify", "HEAD"]) {
            Ok(value) => Some(value.trim().to_owned()),
            Err(GitFailure::Exit { code: Some(128), .. }) => None,
            Err(error) => return Err(error),
        };
        result["branch"] = json!(branch); result["commit"] = json!(head.as_deref().map(short_id));
        result["kind"] = json!(if head.is_none() { "NO_COMMITS" } else if branch.is_none() { "DETACHED" } else { "OK" });
        result["message"] = json!(if head.is_none() { "暂无首次提交。" } else { "Git 提交与工作区只读详情已刷新。" });
        if query.commit.is_none() && query.before.is_none() {
            result["worktree"] = worktree(directory, &mut execute)?;
        }
        if let Some(id) = &query.commit {
            result["selected_commit"] = read_commit(directory, &mut execute, id)?;
        } else if head.is_some() {
            let (commits, next_cursor) = read_commits(directory, &mut execute, query)?;
            result["commits"] = json!(commits); result["next_cursor"] = json!(next_cursor);
        } else {
            result["commits"] = json!([]);
        }
        Ok(())
    })();
    if let Err(error) = read { apply_failure(&mut result, error); }
    result
}

fn short_id(id: &str) -> String { id.chars().take(12).collect() }
fn valid_commit_id(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}
fn apply_failure(result: &mut Value, error: GitFailure) {
    let (kind, message) = match error {
        GitFailure::Unavailable => ("UNAVAILABLE", "Git 不可用，无法读取提交历史。"),
        GitFailure::Timeout => ("ERROR", "Git 历史读取超时，请重试。"),
        GitFailure::OutputLimit => ("ERROR", "Git 输出超过 2 MiB，无法取得完整历史；请缩小分页范围后重试。"),
        GitFailure::Exit { ref stderr, .. } if stderr.contains("not a git repository") => ("NOT_REPOSITORY", "此目录不是 Git 仓库。"),
        GitFailure::Exit { code: Some(128), ref stderr } if stderr.contains("bad revision") || stderr.contains("unknown revision") => ("ERROR", "指定提交不存在或当前仓库无法读取，请刷新后重试。"),
        _ => ("ERROR", "Git 历史读取失败；可能无权限或仓库不可信，请检查后重试。"),
    };
    result["kind"] = json!(kind); result["message"] = json!(message);
    for key in ["commits", "next_cursor", "selected_commit", "worktree"] { result[key] = Value::Null; }
}

fn read_commits<F>(directory: &Path, execute: &mut F, query: &HistoryQuery) -> Result<(Vec<Value>, Option<String>), GitFailure>
where F: FnMut(&Path, &[&str]) -> Result<String, GitFailure> {
    // 使用固定拓扑序从 HEAD 扫描全图并用 before 作为全图游标截断起点，避免 <id>^ 在合并分支上丢失另一父提交。
    let meta_format = ["%H", "%h", "%s", "%an", "%aI", "%cI", "%P", "%b"].join("%x00");
    let full_meta = execute(directory, &["log", "-z", "HEAD", "--no-show-signature", &format!("--format={meta_format}")])?;
    if !full_meta.ends_with('\0') { return Err(GitFailure::Io); }
    let all_fields: Vec<_> = full_meta.split_terminator('\0').collect();
    if all_fields.len() % 8 != 0 { return Err(GitFailure::Io); }
    let mut records: Vec<&[&str]> = all_fields.chunks_exact(8).collect();
    if let Some(before) = query.before.as_deref() {
        let Some(pos) = records.iter().position(|fields| fields[0] == before || fields[0].starts_with(before)) else {
            return Err(GitFailure::Exit { code: Some(128), stderr: format!("bad revision '{before}'") });
        };
        records.drain(..=pos);
    }
    let has_next = records.len() > query.page_size;
    let page_records: Vec<&[&str]> = records.into_iter().take(query.page_size).collect();
    let mut commits = Vec::new();
    for fields in page_records {
        let id = fields[0];
        if !valid_commit_id(id) { return Err(GitFailure::Io); }
        let stat_raw = execute(directory, &["show", "--no-renames", "--numstat", "--format=%x00%H", id])?;
        let stats_by_id = commit_stats_by_id(&stat_raw);
        let (files, stats) = stats_by_id.get(id).cloned().unwrap_or_else(|| (vec![], json!({"files":0,"insertions":0,"deletions":0,"binary_files":0})));
        commits.push(json!({"id":id,"short_id":short_id(id),"summary":fields[2],"body":fields[7].trim_end_matches('\n'),
            "author":fields[3],"authored_at":fields[4],"committed_at":fields[5],"parents":fields[6].split_whitespace().collect::<Vec<_>>(),
            "files":files,"stats":stats}));
    }
    let next = has_next.then(|| commits.last().and_then(|commit| commit["id"].as_str()).unwrap_or_default().to_owned());
    Ok((commits, next))
}

/// 将单次 `git log --numstat` 输出按完整提交 id 对齐为文件变化与统计。
fn commit_stats_by_id(raw: &str) -> std::collections::HashMap<String, (Vec<Value>, Value)> {
    let mut map = std::collections::HashMap::new();
    for section in raw.split(RECORD_SEPARATOR) {
        let mut lines = section.lines();
        let id = match lines.next() { Some(line) => line.trim().to_owned(), None => continue };
        if !valid_commit_id(&id) { continue; }
        let (files, stats) = parse_numstat_entries(lines);
        map.insert(id, (files, stats));
    }
    map
}

fn read_commit<F>(directory: &Path, execute: &mut F, id: &str) -> Result<Value, GitFailure>
where F: FnMut(&Path, &[&str]) -> Result<String, GitFailure> {
    let format = ["%H", "%h", "%s", "%an", "%aI", "%cI", "%P", "%b"].join("%x00");
    let output = execute(directory, &["show", "--no-patch", "--no-show-signature", &format!("--format={format}"), id])?;
    // 只去掉 Git 添加的末尾换行，不能剥掉空正文前的 NUL 或用户正文的空白。
    commit_value(directory, execute, output.strip_suffix('\n').unwrap_or(&output))
}

fn commit_value<F>(directory: &Path, execute: &mut F, record: &str) -> Result<Value, GitFailure>
where F: FnMut(&Path, &[&str]) -> Result<String, GitFailure> {
    // 与分页查询一致，将可包含控制字符和换行的正文放在最后。
    let fields: Vec<_> = record.splitn(8, FIELD_SEPARATOR).collect();
    if fields.len() != 8 { return Err(GitFailure::Io); }
    let id = fields[0];
    if !valid_commit_id(id) { return Err(GitFailure::Io); }
    // 无父提交（首次提交）需显式 --root 才能取到文件增删，否则 diff 为空。
    let root = fields[6].is_empty();
    let range = if root { id.to_owned() } else { format!("{id}^!") };
    let mut args = vec!["show", "--format=", "--no-renames", "--numstat"];
    if root { args.push("--root"); }
    args.push(&range);
    let files = execute(directory, &args)?;
    let (files, stats) = parse_numstat(&files);
    Ok(json!({"id":id,"short_id":short_id(id),"summary":fields[2],"body":fields[7].trim_end_matches('\n'),
        "author":fields[3],"authored_at":fields[4],"committed_at":fields[5],"parents":fields[6].split_whitespace().collect::<Vec<_>>(),
        "files":files,"stats":stats}))
}

fn parse_numstat(output: &str) -> (Vec<Value>, Value) {
    parse_numstat_entries(output.lines())
}

/// 解析逐文件增删计数；支持以 NUL 分隔的路径，保留文件名中的换行和制表符。
fn parse_numstat_entries<'a>(entries: impl Iterator<Item = &'a str>) -> (Vec<Value>, Value) {
    let mut files = Vec::new(); let (mut insertions, mut deletions, mut binary_files) = (0_i64, 0_i64, 0_i64);
    for line in entries {
        let fields: Vec<_> = line.splitn(3, '\t').collect(); if fields.len() != 3 { continue; }
        let binary = fields[0] == "-" && fields[1] == "-";
        let inserted = if binary { 0 } else { fields[0].parse().unwrap_or(0) };
        let deleted = if binary { 0 } else { fields[1].parse().unwrap_or(0) };
        insertions += inserted; deletions += deleted; if binary { binary_files += 1; }
        files.push(json!({"path":fields[2],"old_path":null,"status":"MODIFIED","insertions":inserted,"deletions":deleted,"binary":binary}));
    }
    let stats = json!({"files":files.len(),"insertions":insertions,"deletions":deletions,"binary_files":binary_files});
    (files, stats)
}

/// 在数据库已绑定的仓库中解析并规范化用户选定的提交标识，只接受 commit 对象。
pub fn resolve_commit(directory: Option<&str>, id: &str) -> Result<String, GitFailure> {
    if !(4..=64).contains(&id.len()) || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(GitFailure::Io);
    }
    let path = Path::new(directory.filter(|value| !value.is_empty()).ok_or(GitFailure::Io)?);
    if !path.is_dir() { return Err(GitFailure::Io); }
    // 防止把十六进制同名分支或 tag 误作提交对象：只接受唯一完整提交的哈希前缀。
    let id = id.to_ascii_lowercase();
    let deadline = Instant::now() + GIT_TIMEOUT;
    let objects = run_command(git_command(path, &["rev-parse", &format!("--disambiguate={id}")]), deadline)?;
    let mut objects = objects.lines();
    let full = objects.next().ok_or(GitFailure::Io)?;
    if objects.next().is_some() || !valid_commit_id(full) || !full.starts_with(&id)
        || run_command(git_command(path, &["cat-file", "-t", full]), deadline)?.trim() != "commit"
    { return Err(GitFailure::Io); }
    Ok(full.to_owned())
}

/// 只读比较同一关联仓库中的两个已存在提交，返回受限的逐文件统计。
pub fn compare_commits(directory: Option<&str>, before: &str, after: &str) -> Result<Value, GitFailure> {
    if [before, after].iter().any(|id| !valid_commit_id(id)) {
        return Err(GitFailure::Io);
    }
    let path = Path::new(directory.filter(|value| !value.is_empty()).ok_or(GitFailure::Io)?);
    let deadline = Instant::now() + GIT_TIMEOUT;
    let output = run_command(git_command(path, &["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--numstat", "-z", before, after, "--"]), deadline)?;
    let (mut files, stats) = parse_numstat_entries(output.split('\0'));
    let truncated = files.len() > MAX_WORKTREE_FILES;
    files.truncate(MAX_WORKTREE_FILES);
    Ok(json!({"before_commit":before,"after_commit":after,"files":files,"stats":stats,"truncated":truncated}))
}

/// 为尚未保存的执行读取暂存区相对 HEAD 的统计。不比较工作区文件，避免触发仓库配置的 clean 过滤器。
pub(crate) fn compare_index(directory: Option<&str>) -> Result<Value, GitFailure> {
    let path = Path::new(directory.filter(|value| !value.is_empty()).ok_or(GitFailure::Io)?);
    let deadline = Instant::now() + GIT_TIMEOUT;
    let head = run_command(git_command(path, &["rev-parse", "--verify", "HEAD"]), deadline)?;
    let head = head.trim();
    if !valid_commit_id(head) { return Err(GitFailure::Io); }
    let output = run_command(git_command(path, &["diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-renames", "--numstat", "-z", head, "--"]), deadline)?;
    let (mut files, stats) = parse_numstat_entries(output.split('\0'));
    if files.is_empty() {
        return Ok(json!({"diff":null,"message":"暂存区没有相对 HEAD 的变更；未读取未暂存文件，不能据此判断没有改动。"}));
    }
    let truncated = files.len() > MAX_WORKTREE_FILES;
    files.truncate(MAX_WORKTREE_FILES);
    Ok(json!({"diff":{"before_commit":head,"files":files,"stats":stats,"truncated":truncated},
        "message":"仅统计核对时的暂存区改动；不含未暂存文件或历史提交。"}))
}

fn worktree<F>(directory: &Path, execute: &mut F) -> Result<Value, GitFailure>
where F: FnMut(&Path, &[&str]) -> Result<String, GitFailure> {
    let output = execute(directory, &["status", "--porcelain=v1", "-z", "--untracked-files=normal"])?;
    Ok(parse_porcelain(&output))
}


/// A failed Git probe is data, not an application error. Never report unknown as clean.
pub fn status(directory: Option<&str>) -> Value {
    // One deadline for the complete probe, not four seconds per Git command.
    let deadline = Instant::now() + GIT_TIMEOUT;
    status_with(directory, |path, args| {
        run_command(git_command(path, args), deadline)
    })
}

/// 采集可持久化的当前仓库状态；目录或 Git 不可用时显式返回未知，不阻断结果登记。
pub fn evidence(directory: Option<&str>) -> Value {
    let checked_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let empty = || json!({"kind":"ERROR","branch":null,"commit":null,"dirty":null,"checked_at":checked_at,
        "files":[],"summary":{"files":0,"staged":0,"unstaged":0,"untracked":0,"truncated":false},"message":"Git 状态未知。"});
    let mut result = empty();
    let Some(raw) = directory.filter(|path| !path.is_empty()) else {
        result["kind"] = json!("UNBOUND"); result["message"] = json!("未关联目录，未采集 Git 状态。"); return result;
    };
    let path = Path::new(raw);
    if !path.is_dir() {
        result["kind"] = json!("PATH_MISSING"); result["message"] = json!("项目目录不可访问，未采集 Git 状态。"); return result;
    }
    let deadline = Instant::now() + GIT_TIMEOUT;
    let read = (|| -> Result<(Option<String>, Option<String>, Value), GitFailure> {
        let execute = |args: &[&str]| run_command(git_command(path, args), deadline);
        if execute(&["rev-parse", "--is-inside-work-tree"])?.trim() != "true" {
            return Err(GitFailure::Exit {code:Some(128),stderr:"not a git repository".into()});
        }
        let branch = match execute(&["symbolic-ref", "--quiet", "--short", "HEAD"]) {
            Ok(value) => Some(value.trim().to_owned()).filter(|value| !value.is_empty()),
            Err(GitFailure::Exit {code:Some(1),..}) => None,
            Err(error) => return Err(error),
        };
        let commit = match execute(&["rev-parse", "--verify", "--quiet", "HEAD"]) {
            Ok(value) => {
                let id = value.trim();
                if !valid_commit_id(id)
                    || execute(&["cat-file", "-t", id])?.trim() != "commit" {
                    return Err(GitFailure::Io);
                }
                Some(id.to_owned())
            }
            Err(GitFailure::Exit {code:Some(1),..}) if branch.is_some() => None,
            Err(error) => return Err(error),
        };
        let status = execute(&["status", "--porcelain=v1", "-z", "--untracked-files=normal"])?;
        Ok((branch,commit,parse_porcelain(&status)))
    })();
    match read {
        Ok((branch,commit,worktree)) => {
            let kind = if commit.is_none(){"NO_COMMITS"}else if branch.is_none(){"DETACHED"}else{"OK"};
            result["kind"] = json!(kind); result["branch"] = json!(branch); result["commit"] = json!(commit);
            let has_files = worktree["summary"]["files"].as_u64().unwrap_or(0) > 0;
            result["dirty"] = if has_files || worktree["summary"]["truncated"] == false { json!(has_files) } else { Value::Null };
            result["files"] = worktree["files"].clone(); result["summary"] = worktree["summary"].clone();
            result["message"] = json!("已采集当前 Git 状态；此快照不证明验证结果正确。");
        }
        Err(error) => {
            let (kind, message) = match error {
                GitFailure::Unavailable => ("UNAVAILABLE", "Git 不可用；结果登记不受影响。"),
                GitFailure::Timeout => ("ERROR", "Git 状态采集超时，不能确认工作区状态。"),
                GitFailure::OutputLimit => ("ERROR", "Git 状态输出超过 2 MiB，不能确认工作区状态。"),
                GitFailure::Exit { ref stderr, .. } if stderr.contains("not a git repository") => ("NOT_REPOSITORY", "此目录不是 Git 仓库。"),
                _ => ("ERROR", "Git 状态读取失败；可能无权限或仓库不可用。"),
            };
            result["kind"] = json!(kind);
            result["message"] = json!(message);
        }
    }
    result["checked_at"] = json!(checked_at);
    result
}

/// 解析 Git 的 NUL 分隔状态；重命名／复制后跟旧路径，不把它当作另一项变化。
fn parse_porcelain(output: &str) -> Value {
    let mut entries = output.split_terminator('\0');
    let mut files = Vec::new();
    let (mut total, mut staged, mut unstaged, mut untracked) = (0, 0, 0, 0);
    let mut incomplete = !output.is_empty() && !output.ends_with('\0');
    while let Some(entry) = entries.next() {
        let Some(code) = entry.get(..2).filter(|code| code.is_ascii() && entry.as_bytes().get(2) == Some(&b' ')) else {
            incomplete = true;
            continue;
        };
        let is_staged = !matches!(code.as_bytes()[0], b' ' | b'?');
        let is_unstaged = !matches!(code.as_bytes()[1], b' ' | b'?');
        let is_untracked = code == "??";
        let old_path = if code.contains(['R', 'C']) {
            let path = entries.next().filter(|path| !path.is_empty());
            incomplete |= path.is_none();
            path
        } else { None };
        total += 1;
        staged += usize::from(is_staged);
        unstaged += usize::from(is_unstaged);
        untracked += usize::from(is_untracked);
        if files.len() < MAX_WORKTREE_FILES {
            let status = if is_untracked { "UNTRACKED" } else if code.contains('R') { "RENAMED" }
                else if code.contains('C') { "COPIED" } else if is_staged && is_unstaged { "MIXED" }
                else if is_staged { "STAGED" } else { "UNSTAGED" };
            files.push(json!({"path":entry[3..],"old_path":old_path,"status":status,"code":code,"staged":is_staged,"unstaged":is_unstaged,"untracked":is_untracked}));
        }
    }
    json!({"files":files,"summary":{"files":total,"staged":staged,"unstaged":unstaged,"untracked":untracked,"truncated":incomplete || total > MAX_WORKTREE_FILES}})
}

fn status_with<F>(directory: Option<&str>, mut execute: F) -> Value
where
    F: FnMut(&Path, &[&str]) -> Result<String, GitFailure>,
{
    let mut value = json!({
        "kind": "ERROR", "branch": null, "commit": null, "dirty": null,
        "message": "", "checked_at": Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
    });
    let Some(directory) = directory.filter(|path| !path.is_empty()) else {
        value["kind"] = json!("UNBOUND");
        value["message"] = json!("未关联目录；项目管理仍可使用。");
        return value;
    };
    let directory = Path::new(directory);
    if !directory.is_dir() {
        value["kind"] = json!("PATH_MISSING");
        value["message"] = json!("目录不可访问；记录保留，可重新关联同一项目。");
        return value;
    }
    let result = (|| -> Result<Option<RepositoryState>, GitFailure> {
        let inside = execute(directory, &["rev-parse", "--is-inside-work-tree"])?;
        if inside.trim() != "true" {
            return Ok(None);
        }
        let branch = match execute(directory, &["symbolic-ref", "--quiet", "--short", "HEAD"]) {
            Ok(branch) => Some(branch.trim().to_owned()).filter(|branch| !branch.is_empty()),
            Err(GitFailure::Exit { code: Some(1), .. }) => None,
            Err(error) => return Err(error),
        };
        let commit = match execute(directory, &["rev-parse", "--verify", "--short", "HEAD"]) {
            Ok(commit) => Some(commit.trim().to_owned()).filter(|commit| !commit.is_empty()),
            Err(GitFailure::Exit {
                code: Some(128), ..
            }) => None,
            Err(error) => return Err(error),
        };
        let porcelain = execute(
            directory,
            &["status", "--porcelain=v1", "-z", "--untracked-files=normal"],
        )?;
        if branch.is_none() && commit.is_none() {
            return Err(GitFailure::Io);
        }
        Ok(Some((branch, commit, !porcelain.is_empty())))
    })();
    match result {
        Ok(Some((branch, commit, dirty))) => {
            let (kind, message) = if commit.is_none() {
                ("NO_COMMITS", "暂无首次提交")
            } else if branch.is_none() {
                ("DETACHED", "Detached HEAD，显示提交短标识")
            } else {
                ("OK", "Git 只读状态已刷新")
            };
            value["kind"] = json!(kind);
            value["message"] = json!(message);
            value["branch"] = json!(branch);
            value["commit"] = json!(commit);
            value["dirty"] = json!(dirty);
        }
        Ok(None) => {
            value["kind"] = json!("NOT_REPOSITORY");
            value["message"] = json!("此目录不是工作区仓库。");
        }
        Err(error) => {
            let (kind, message) = match error {
                GitFailure::Unavailable => ("UNAVAILABLE", "Git 不可用，核心管理功能不受影响。"),
                GitFailure::Timeout => ("ERROR", "Git 读取超时，请重试。"),
                GitFailure::OutputLimit => ("ERROR", "Git 输出超过 2 MiB，无法确认工作区状态。"),
                GitFailure::Exit { ref stderr, .. } if stderr.contains("not a git repository") => {
                    ("NOT_REPOSITORY", "此目录不是 Git 仓库。")
                }
                _ => (
                    "ERROR",
                    "Git 读取失败；可能无权限或仓库不可信，请检查后重试。",
                ),
            };
            value["kind"] = json!(kind);
            value["message"] = json!(message);
        }
    }
    value
}

fn git_command(directory: &Path, args: &[&str]) -> Command {
    let mut command = Command::new("git");
    command
        .current_dir(directory)
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
        ])
        .args(args)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("LC_ALL", "C");
    // Do not let the app's inherited Git context redirect a probe to a different repo.
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
    ] {
        command.env_remove(key);
    }
    command
}

// Drain stdout and stderr concurrently: waiting before draining can deadlock on full
// pipes. Readers share a hard cap; they never accumulate an unbounded stderr buffer.
fn run_command(mut command: Command, deadline: Instant) -> Result<String, GitFailure> {
    if Instant::now() >= deadline {
        return Err(GitFailure::Timeout);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            GitFailure::Unavailable
        } else {
            GitFailure::Io
        }
    })?;
    let (sender, receiver) = mpsc::channel();
    let total = Arc::new(AtomicUsize::new(0));
    let streams: [Box<dyn Read + Send>; 2] = [
        Box::new(child.stdout.take().ok_or(GitFailure::Io)?),
        Box::new(child.stderr.take().ok_or(GitFailure::Io)?),
    ];
    for (index, mut stream) in streams.into_iter().enumerate() {
        let sender = sender.clone();
        let total = Arc::clone(&total);
        thread::spawn(move || {
            let output = (|| -> Result<Vec<u8>, GitFailure> {
                let mut bytes = Vec::new();
                let mut chunk = [0u8; 16 * 1024];
                loop {
                    let count = match stream.read(&mut chunk) {
                        Ok(count) => count,
                        Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => return Err(GitFailure::Io),
                    };
                    if count == 0 {
                        break;
                    }
                    if total.fetch_add(count, Ordering::Relaxed) + count > MAX_OUTPUT_BYTES {
                        return Err(GitFailure::OutputLimit);
                    }
                    bytes.extend_from_slice(&chunk[..count]);
                }
                Ok(bytes)
            })();
            let _ = sender.send((index, output));
        });
    }
    drop(sender);
    let result = (|| -> Result<String, GitFailure> {
        let mut output: [Option<Vec<u8>>; 2] = [None, None];
        let mut exit = None;
        loop {
            while let Ok((index, bytes)) = receiver.try_recv() {
                output[index] = Some(bytes?);
            }
            if exit.is_none() {
                exit = child.try_wait().map_err(|_| GitFailure::Io)?;
            }
            if let (Some(exit), [Some(stdout), Some(stderr)]) = (exit, &output) {
                return if exit.success() {
                    Ok(String::from_utf8_lossy(stdout).into_owned())
                } else {
                    Err(GitFailure::Exit {
                        code: exit.code(),
                        stderr: String::from_utf8_lossy(stderr).into_owned(),
                    })
                };
            }
            if Instant::now() >= deadline {
                return Err(GitFailure::Timeout);
            }
            thread::sleep(Duration::from_millis(5));
        }
    })();
    if result.is_err() {
        let _ = child.kill();
    }
    // Reap the direct process on every path. We never wait on reader thread joins:
    // inherited pipes in a descendant cannot defeat the overall deadline.
    let _ = child.wait();
    result
}

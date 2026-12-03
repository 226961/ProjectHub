use project_hub_core::git::{history, history_with, validate_query, GitFailure, HistoryQuery};

fn fixture() -> tempfile::TempDir {
    let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("artifacts/tmp/tauri/git-history");
    std::fs::create_dir_all(&root).unwrap();
    tempfile::Builder::new().prefix("仓库-历史-").tempdir_in(root).unwrap()
}
fn git_fixture(root: &std::path::Path, args: &[&str]) -> String {
    let output = std::process::Command::new("git")
        .current_dir(root)
        .args(["-c", "user.name=ProjectHub Test", "-c", "user.email=fixture@invalid.test", "-c", "commit.gpgsign=false"])
        .args(args).env("GIT_TERMINAL_PROMPT", "0").output().unwrap();
    assert!(output.status.success(), "fixture git {args:?}: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

#[test]
fn history_paginates_commits_and_separates_worktree_changes() {
    let root = fixture();
    git_fixture(root.path(), &["init", "--initial-branch=main"]);
    // 显式启用 Git 默认的非 ASCII 路径转义，避免继承开发机的全局配置掩盖问题。
    git_fixture(root.path(), &["config", "core.quotePath", "true"]);
    let path = root.path().to_str().unwrap();
    let query = |before, page_size| HistoryQuery { directory: Some(path.into()), before, page_size, commit: None };
    let empty = history(query(None, 50));
    assert_eq!(empty["kind"], "NO_COMMITS");
    assert_eq!(empty["commits"], serde_json::json!([]));
    assert!(empty["next_cursor"].is_null());
    std::fs::write(root.path().join("文件 空格.txt"), "first\n").unwrap();
    let changes = history(query(None, 50));
    assert_eq!(changes["worktree"]["files"][0]["path"], "文件 空格.txt");
    assert_eq!(changes["worktree"]["files"][0]["status"], "UNTRACKED");
    assert_eq!(changes["worktree"]["summary"]["untracked"], 1);
    git_fixture(root.path(), &["add", "."]);
    git_fixture(root.path(), &["commit", "-m", "首次提交\n\n正文第一行\n正文第二行"]);
    let first = history(query(None, 1));
    assert_eq!(first["kind"], "OK", "{}", first["message"]);
    assert_eq!(first["commits"].as_array().unwrap().len(), 1);
    assert_eq!(first["commits"][0]["summary"], "首次提交");
    assert_eq!(first["commits"][0]["body"], "正文第一行\n正文第二行");
    assert_eq!(first["commits"][0]["files"][0]["path"], "文件 空格.txt");
    assert_eq!(first["commits"][0]["stats"]["insertions"], 1);
    assert!(first["next_cursor"].is_null());
    std::fs::write(root.path().join("文件 空格.txt"), "second\n").unwrap();
    git_fixture(root.path(), &["add", "."]);
    git_fixture(root.path(), &["commit", "-m", "第二次提交"]);
    std::fs::write(root.path().join("文件 空格.txt"), "staged\n").unwrap();
    git_fixture(root.path(), &["add", "."]);
    std::fs::write(root.path().join("文件 空格.txt"), "unstaged\n").unwrap();
    std::fs::write(root.path().join("新文件.txt"), "untracked\n").unwrap();
    let page = history(query(None, 1));
    assert_eq!(page["commits"][0]["summary"], "第二次提交");
    assert_eq!(page["next_cursor"], page["commits"][0]["id"]);
    assert_eq!(page["worktree"]["summary"]["staged"], 1);
    assert_eq!(page["worktree"]["summary"]["unstaged"], 1);
    assert_eq!(page["worktree"]["summary"]["untracked"], 1);
    let older = history(query(page["next_cursor"].as_str().map(str::to_owned), 1));
    assert_eq!(older["commits"][0]["summary"], "首次提交");
    assert!(older["next_cursor"].is_null());
    assert!(older["worktree"].is_null(), "cursor pages should not repeat worktree reads");
    let selected = history(HistoryQuery { directory: Some(path.into()), before: None, page_size: 50, commit: Some(older["commits"][0]["id"].as_str().unwrap().into()) });
    assert_eq!(selected["selected_commit"]["summary"], "首次提交");
    assert_eq!(selected["selected_commit"]["parents"].as_array().unwrap().len(), 0);
    assert_eq!(selected["selected_commit"]["stats"]["insertions"], 1, "first commit must include its root diff");
    assert_eq!(selected["selected_commit"]["files"].as_array().unwrap().len(), 1);
    assert_eq!(selected["selected_commit"]["files"][0]["path"], "文件 空格.txt");
    assert!(selected["commits"].is_null());
}

/// 历史列表和详情均应保留 Git 允许的特殊路径字符，不受 quotePath 配置影响。
#[cfg(unix)]
#[test]
fn history_preserves_tab_and_newline_in_filenames() {
    let root = fixture();
    git_fixture(root.path(), &["init", "--initial-branch=main"]);
    git_fixture(root.path(), &["config", "core.quotePath", "true"]);
    let name = "中文\t文件\n名.txt";
    std::fs::write(root.path().join(name), "first\n").unwrap();
    git_fixture(root.path(), &["add", "."]);
    git_fixture(root.path(), &["commit", "-m", "特殊路径"]);
    let directory = Some(root.path().to_str().unwrap().to_owned());
    let list = history(HistoryQuery { directory: directory.clone(), before: None, page_size: 50, commit: None });
    assert_eq!(list["kind"], "OK", "{}", list["message"]);
    assert_eq!(list["commits"][0]["files"][0]["path"], name);
    let id = list["commits"][0]["id"].as_str().unwrap().to_owned();
    let detail = history(HistoryQuery { directory, before: None, page_size: 50, commit: Some(id) });
    assert_eq!(detail["selected_commit"]["files"][0]["path"], name);
}

#[test]
fn history_rejects_invalid_pagination_and_degrades_without_false_data() {
    let root = fixture();
    let path = root.path().to_str().unwrap();
    for size in [0, 101] {
        let error = validate_query(&HistoryQuery { directory: Some(path.into()), before: None, page_size: size, commit: None }).unwrap_err();
        assert!(error.to_string().contains("每页"));
    }
    let missing = history(HistoryQuery { directory: Some(root.path().join("absent").to_str().unwrap().into()), before: None, page_size: 50, commit: None });
    assert_eq!(missing["kind"], "PATH_MISSING");
    assert!(missing["commits"].is_null());
    assert!(missing["worktree"].is_null());
    assert!(missing["selected_commit"].is_null());
    let failed = history_with(Some(path), &HistoryQuery { directory: None, before: None, page_size: 50, commit: None }, |_, _| Err(GitFailure::Timeout));
    assert_eq!(failed["kind"], "ERROR");
    assert!(failed["commits"].is_null());
    assert!(failed["worktree"].is_null());
}

#[test]
fn history_preserves_control_characters_in_commit_metadata() {
    let root = fixture();
    git_fixture(root.path(), &["init", "--initial-branch=main"]);
    std::fs::write(root.path().join("tracked"), "first\n").unwrap();
    git_fixture(root.path(), &["add", "."]);
    let message = root.path().join("提交正文.txt");
    std::fs::write(&message, "摘要含分隔符\u{1e}\u{1f}\n\n正文含\u{1e}与\u{1f}，保留换行\n").unwrap();
    git_fixture(root.path(), &["commit", "-F", message.to_str().unwrap()]);
    let path = root.path().to_str().unwrap();
    let list = history(HistoryQuery { directory: Some(path.into()), before: None, page_size: 50, commit: None });
    assert_eq!(list["kind"], "OK", "{}", list["message"]);
    assert_eq!(list["commits"].as_array().unwrap().len(), 1);
    assert_eq!(list["commits"][0]["summary"], "摘要含分隔符\u{1e}\u{1f}");
    assert_eq!(list["commits"][0]["body"], "正文含\u{1e}与\u{1f}，保留换行");
    assert_eq!(list["commits"][0]["stats"]["insertions"], 1);

    std::fs::write(root.path().join("tracked"), "second\n").unwrap();
    git_fixture(root.path(), &["add", "."]);
    git_fixture(root.path(), &["commit", "-m", "第二次提交"]);
    let page = history(HistoryQuery { directory: Some(path.into()), before: None, page_size: 1, commit: None });
    assert_eq!(page["kind"], "OK", "{}", page["message"]);
    assert_eq!(page["commits"].as_array().unwrap().len(), 1);
    assert!(page["next_cursor"].is_string());
    let older = history(HistoryQuery { directory: Some(path.into()), before: page["next_cursor"].as_str().map(str::to_owned), page_size: 1, commit: None });
    assert_eq!(older["commits"][0]["summary"], "摘要含分隔符\u{1e}\u{1f}");
    assert!(older["next_cursor"].is_null());

    let selected = history(HistoryQuery { directory: Some(path.into()), before: None, page_size: 50, commit: Some(older["commits"][0]["id"].as_str().unwrap().into()) });
    assert_eq!(selected["selected_commit"]["summary"], "摘要含分隔符\u{1e}\u{1f}");
    assert_eq!(selected["selected_commit"]["body"], "正文含\u{1e}与\u{1f}，保留换行");
    assert_eq!(selected["selected_commit"]["stats"]["insertions"], 1);
}

#[test]
fn history_detached_head_remains_readable() {
    let root = fixture();
    git_fixture(root.path(), &["init", "--initial-branch=main"]);
    std::fs::write(root.path().join("tracked"), "data").unwrap();
    git_fixture(root.path(), &["add", "."]);
    git_fixture(root.path(), &["commit", "-m", "detached fixture"]);
    git_fixture(root.path(), &["checkout", "--detach"]);
    let result = history(HistoryQuery { directory: Some(root.path().to_str().unwrap().into()), before: None, page_size: 50, commit: None });
    assert_eq!(result["kind"], "DETACHED");
    assert_eq!(result["commits"].as_array().unwrap().len(), 1);
    assert_eq!(result["commits"][0]["body"], "");
    assert!(result["branch"].is_null());
    let selected = history(HistoryQuery { directory: Some(root.path().to_str().unwrap().into()), before: None, page_size: 50, commit: Some(result["commits"][0]["id"].as_str().unwrap().into()) });
    assert_eq!(selected["kind"], "DETACHED", "{}", selected["message"]);
    assert_eq!(selected["selected_commit"]["body"], "");
    assert_eq!(selected["selected_commit"]["parents"].as_array().unwrap().len(), 0);
}

#[test]
fn history_pagination_keeps_all_merged_branch_commits() {
    let root = fixture();
    git_fixture(root.path(), &["init", "--initial-branch=main"]);
    std::fs::write(root.path().join("base.txt"), "root\n").unwrap();
    git_fixture(root.path(), &["add", "."]);
    git_fixture(root.path(), &["commit", "-m", "R"]);

    git_fixture(root.path(), &["checkout", "-b", "side"]);
    std::fs::write(root.path().join("side.txt"), "b\n").unwrap();
    git_fixture(root.path(), &["add", "."]);
    git_fixture(root.path(), &["commit", "-m", "B"]);

    git_fixture(root.path(), &["checkout", "main"]);
    std::fs::write(root.path().join("main.txt"), "a\n").unwrap();
    git_fixture(root.path(), &["add", "."]);
    git_fixture(root.path(), &["commit", "-m", "A"]);

    git_fixture(root.path(), &["merge", "--no-ff", "side", "-m", "M"]);

    let path = root.path().to_str().unwrap();
    let mut seen = Vec::new();
    let mut cursor = None;
    loop {
        let page = history(HistoryQuery { directory: Some(path.into()), before: cursor, page_size: 1, commit: None });
        assert_eq!(page["kind"], "OK", "{}", page["message"]);
        let commits = page["commits"].as_array().unwrap();
        assert_eq!(commits.len(), 1);
        seen.push(commits[0]["summary"].as_str().unwrap().to_owned());
        cursor = page["next_cursor"].as_str().map(str::to_owned);
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(seen.len(), 4);
    for expected in ["M", "A", "B", "R"] {
        assert!(seen.iter().any(|item| item == expected), "missing {expected} in {seen:?}");
    }
}

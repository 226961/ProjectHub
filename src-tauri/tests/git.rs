// git.rs 同时被多个测试 crate include；历史状态测试不调用其中的提交历史函数，
// 仅在此模块内关闭对应的 unused 告警，不改动产品代码。
#[allow(dead_code)]
mod git {
    include!("../src/git.rs");

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::{fs, path::PathBuf};
        use tempfile::TempDir;

        fn fixture() -> TempDir {
            let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .unwrap()
                .join("artifacts/tmp/tauri/git");
            fs::create_dir_all(&root).unwrap();
            tempfile::Builder::new()
                .prefix("仓库-空 格-🙂-")
                .tempdir_in(root)
                .unwrap()
        }
        fn git_fixture(root: &Path, args: &[&str]) -> String {
            // Only self-created fixtures; identity is command-local, never --global.
            let output = Command::new("git")
                .current_dir(root)
                .args([
                    "-c",
                    "user.name=ProjectHub Test",
                    "-c",
                    "user.email=fixture@invalid.test",
                    "-c",
                    "commit.gpgsign=false",
                ])
                .args(args)
                .env("GIT_TERMINAL_PROMPT", "0")
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "fixture git {args:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8_lossy(&output.stdout).trim().to_owned()
        }
        fn repo() -> TempDir {
            let root = fixture();
            git_fixture(root.path(), &["init", "--initial-branch=main"]);
            root
        }
        fn snapshot_files(path: &Path) -> Vec<(PathBuf, Vec<u8>, std::time::SystemTime)> {
            fn walk(
                base: &Path,
                path: &Path,
                files: &mut Vec<(PathBuf, Vec<u8>, std::time::SystemTime)>,
            ) {
                for entry in fs::read_dir(path).unwrap() {
                    let entry = entry.unwrap();
                    let path = entry.path();
                    if entry.file_type().unwrap().is_dir() {
                        walk(base, &path, files);
                    } else {
                        files.push((
                            path.strip_prefix(base).unwrap().to_owned(),
                            fs::read(&path).unwrap(),
                            entry.metadata().unwrap().modified().unwrap(),
                        ));
                    }
                }
            }
            let mut files = Vec::new();
            walk(path, path, &mut files);
            files.sort_by(|a, b| a.0.cmp(&b.0));
            files
        }

        #[test]
        fn unbound_missing_file_and_non_repository_degrade_without_false_clean() {
            let root = fixture();
            assert_eq!(status(None)["kind"], "UNBOUND");
            assert_eq!(status(Some(""))["kind"], "UNBOUND");
            assert_eq!(
                status(Some(root.path().join("absent").to_str().unwrap()))["kind"],
                "PATH_MISSING"
            );
            fs::write(root.path().join("file.txt"), b"not a directory").unwrap();
            assert_eq!(
                status(Some(root.path().join("file.txt").to_str().unwrap()))["kind"],
                "PATH_MISSING"
            );
            git_fixture(root.path(), &["init", "--bare"]);
            let outside = status(Some(root.path().to_str().unwrap()));
            assert_eq!(outside["kind"], "NOT_REPOSITORY");
            assert!(outside["dirty"].is_null());
            assert!(outside["checked_at"].is_string());
        }

        #[test]
        fn real_unborn_clean_dirty_committed_and_detached_repository() {
            let root = repo();
            let path = root.path().to_str().unwrap();
            let initial = status(Some(path));
            assert_eq!(initial["kind"], "NO_COMMITS");
            assert_eq!(initial["branch"], "main");
            assert!(initial["commit"].is_null());
            assert_eq!(initial["dirty"], false);
            fs::write(root.path().join("文件 空 格.txt"), b"new").unwrap();
            let unborn_dirty = status(Some(path));
            assert_eq!(unborn_dirty["kind"], "NO_COMMITS");
            assert_eq!(unborn_dirty["dirty"], true);
            git_fixture(root.path(), &["add", "."]);
            git_fixture(root.path(), &["commit", "-m", "fixture"]);
            let before = snapshot_files(root.path());
            let clean = status(Some(path));
            assert_eq!(clean["kind"], "OK");
            assert_eq!(clean["branch"], "main");
            assert_eq!(clean["dirty"], false);
            assert!(clean["commit"].as_str().unwrap().len() >= 7);
            assert_eq!(
                snapshot_files(root.path()),
                before,
                "status must not refresh the index or write repo files"
            );
            fs::write(root.path().join("文件 空 格.txt"), b"modified").unwrap();
            let modified_before = snapshot_files(root.path());
            assert_eq!(status(Some(path))["dirty"], true);
            assert_eq!(snapshot_files(root.path()), modified_before);
            git_fixture(root.path(), &["checkout", "--detach"]);
            let detached = status(Some(path));
            assert_eq!(detached["kind"], "DETACHED");
            assert!(detached["branch"].is_null());
            assert_eq!(detached["dirty"], true);
            assert_eq!(detached["commit"], clean["commit"]);
        }

        #[test]
        fn configured_fsmonitor_is_not_executed() {
            let root = repo();
            fs::write(root.path().join("tracked"), b"data").unwrap();
            git_fixture(root.path(), &["add", "."]);
            git_fixture(root.path(), &["commit", "-m", "fixture"]);
            let hook = root.path().join("monitor-hook");
            fs::write(&hook, b"#!/bin/sh\necho unsafe > fsmonitor-ran\nexit 0\n").unwrap();
            git_fixture(
                root.path(),
                &["config", "core.fsmonitor", hook.to_str().unwrap()],
            );
            assert_eq!(status(Some(root.path().to_str().unwrap()))["kind"], "OK");
            assert!(!root.path().join("fsmonitor-ran").exists());
        }

        #[test]
        fn unavailable_timeout_limit_and_exit_failures_are_unknown_not_clean() {
            let root = fixture();
            for (failure, expected) in [
                (GitFailure::Unavailable, "UNAVAILABLE"),
                (GitFailure::Timeout, "ERROR"),
                (GitFailure::OutputLimit, "ERROR"),
                (
                    GitFailure::Exit {
                        code: Some(128),
                        stderr: "fatal: not a git repository".into(),
                    },
                    "NOT_REPOSITORY",
                ),
                (
                    GitFailure::Exit {
                        code: Some(128),
                        stderr: "fatal: unsafe repository".into(),
                    },
                    "ERROR",
                ),
            ] {
                let value = status_with(Some(root.path().to_str().unwrap()), |_, _| {
                    Err(failure.clone())
                });
                assert_eq!(value["kind"], expected);
                assert!(value["branch"].is_null());
                assert!(value["commit"].is_null());
                assert!(value["dirty"].is_null());
            }
        }

        #[test]
        fn spawn_missing_git_returns_unavailable() {
            let root = fixture();
            let result = run_command(
                Command::new(root.path().join("missing-git.exe")),
                Instant::now() + GIT_TIMEOUT,
            );
            assert!(matches!(result, Err(GitFailure::Unavailable)));
        }

        #[test]
        fn command_is_read_only_and_uses_separate_arguments() {
            let root = fixture();
            let command = git_command(root.path(), &["status", "--porcelain=v1", "-z"]);
            let args: Vec<_> = command.get_args().map(|s| s.to_str().unwrap()).collect();
            assert_eq!(command.get_program(), "git");
            assert_eq!(args[0], "--no-optional-locks");
            assert!(args.contains(&"core.fsmonitor=false"));
            assert_eq!(command.get_current_dir(), Some(root.path()));
            let environment: std::collections::HashMap<_, _> = command.get_envs().collect();
            for (key, value) in [("GIT_OPTIONAL_LOCKS", "0"), ("GIT_TERMINAL_PROMPT", "0")] {
                assert_eq!(
                    environment
                        .get(std::ffi::OsStr::new(key))
                        .copied()
                        .flatten(),
                    Some(std::ffi::OsStr::new(value))
                );
            }
        }

        fn process(mode: &str) -> Command {
            let mut command = Command::new(std::env::current_exe().unwrap());
            command
                .args(["--exact", "process_fixture", "--nocapture"])
                .env("PROJECT_HUB_GIT_PROCESS_FIXTURE", mode);
            command
        }

        #[test]
        fn real_child_timeout_is_four_seconds_and_is_reaped() {
            assert_eq!(GIT_TIMEOUT, Duration::from_secs(4));
            let begin = Instant::now();
            let error = run_command(process("sleep"), begin + GIT_TIMEOUT).unwrap_err();
            assert!(matches!(error, GitFailure::Timeout));
            assert!(begin.elapsed() >= Duration::from_secs(4));
            assert!(begin.elapsed() < Duration::from_secs(6));
        }

        #[test]
        fn stdout_and_stderr_share_a_two_mib_limit() {
            assert_eq!(MAX_OUTPUT_BYTES, 2 * 1024 * 1024);
            for mode in ["stdout", "stderr", "combined"] {
                let error = run_command(process(mode), Instant::now() + GIT_TIMEOUT).unwrap_err();
                assert!(
                    matches!(error, GitFailure::OutputLimit),
                    "{mode}: {error:?}"
                );
            }
        }
    }
}

// Spawned only by run_command tests; never edits environment globally or touches a real repo.
#[test]
fn process_fixture() {
    use std::io::Write;
    let Ok(mode) = std::env::var("PROJECT_HUB_GIT_PROCESS_FIXTURE") else {
        return;
    };
    match mode.as_str() {
        "sleep" => std::thread::sleep(std::time::Duration::from_secs(30)),
        "stdout" => {
            let _ = std::io::stdout().write_all(&vec![b'x'; 3 * 1024 * 1024]);
        }
        "stderr" => {
            let _ = std::io::stderr().write_all(&vec![b'x'; 3 * 1024 * 1024]);
        }
        "combined" => {
            let _ = std::io::stdout().write_all(&vec![b'x'; 1024 * 1024 + 1024]);
            let _ = std::io::stderr().write_all(&vec![b'x'; 1024 * 1024 + 1024]);
        }
        _ => panic!("unknown fixture mode"),
    }
}

use project_hub_core::{
    common::{new_id, now},
    database::{Database, APPLICATION_ID, MIGRATIONS},
    evidence,
    service::Service,
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

struct Case {
    tmp: tempfile::TempDir,
    root: PathBuf,
    file: PathBuf,
    service: Service,
    p: String,
    t: String,
}
impl Case {
    /// 创建与正式数据完全隔离的仓库目录和管理数据库。
    fn new(git: bool, old: bool) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("中文 项目");
        fs::create_dir(&root).unwrap();
        let file = tmp.path().join("fixture.sqlite");
        let (p, t) = (new_id(), new_id());
        let seed = |conn: &Connection| {
            conn.execute("INSERT INTO projects(id,name,directory,created_at,updated_at) VALUES(?1,'证据项目',?2,?3,?3)",params![p,root.to_str().unwrap(),now()]).unwrap();
            conn.execute("INSERT INTO tasks(id,project_id,title,status,created_at,updated_at) VALUES(?1,?2,'证据任务','IN_PROGRESS',?3,?3)",params![t,p,now()]).unwrap();
        };
        if old {
            let conn = Connection::open(&file).unwrap();
            for sql in &MIGRATIONS[..6] {
                conn.execute_batch(sql).unwrap();
            }
            conn.pragma_update(None, "application_id", APPLICATION_ID)
                .unwrap();
            conn.pragma_update(None, "user_version", 6).unwrap();
            seed(&conn);
            let execution = new_id();
            conn.execute("INSERT INTO executions(id,project_id,task_id,work_epoch,actor,outcome,summary,state,created_at) VALUES(?1,?2,?3,1,'旧执行','SUCCESS','旧正文','旧版本',?4)",params![execution,p,t,now()]).unwrap();
            conn.execute("INSERT INTO verifications(id,execution_id,method,scope,command,state,passed,covers_scope,notes,\"references\",created_at) VALUES(?1,?2,'MANUAL','旧范围','','旧版本',1,1,'旧说明','  原样引用  ',?3)",params![new_id(),execution,now()]).unwrap();
        }
        let service = Service::new(Database::open(&file).unwrap());
        if !old {
            seed(service.database.connection().unwrap());
        }
        let result = Self {
            tmp,
            root,
            file,
            service,
            p,
            t,
        };
        if git {
            result.git(&["init", "--initial-branch=main"]);
            result.commit("初始\n");
        }
        result
    }
    /// 只在隔离仓库执行 Git 夹具命令，返回标准输出。
    fn git(&self, args: &[&str]) -> String {
        let mut cmd = Command::new("git");
        cmd.current_dir(&self.root)
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=fixture@invalid.test",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=.git/no-test-hooks",
            ])
            .args(args);
        for key in [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_COMMON_DIR",
            "GIT_OBJECT_DIRECTORY",
        ] {
            cmd.env_remove(key);
        }
        let out = cmd.output().unwrap();
        assert!(
            out.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    }
    /// 将已知中文文件写入隔离仓库并返回完整提交标识。
    fn commit(&self, body: &str) -> String {
        fs::write(self.root.join("证据 文件.txt"), body).unwrap();
        self.git(&["add", "--", "证据 文件.txt"]);
        self.git(&["commit", "-m", body.trim()]);
        self.git(&["rev-parse", "HEAD"])
    }
    fn input(&self, extra: Value) -> Value {
        let mut input = json!({"project_id":self.p,"task_id":self.t});
        input
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().to_owned());
        input
    }
    fn call(&mut self, channel: &str, extra: Value) -> Value {
        let input = self.input(extra);
        self.service.dispatch(channel, input).unwrap()
    }
    fn detail(&mut self) -> Value {
        self.call("flow:detail", json!({}))
    }
    fn record_input(&mut self, extra: Value) -> Value {
        let revision = self.detail()["task"]["revision"].clone();
        let mut input = self.input(json!({"request_id":new_id(),"expected_revision":revision}));
        input
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().to_owned());
        input
    }
    fn record(&mut self, extra: Value) -> Value {
        let input = self.record_input(extra);
        self.service.dispatch("flow:record", input).unwrap()
    }
    fn baseline(&mut self) -> Value {
        let revision = self.detail()["task"]["revision"].clone();
        self.call(
            "flow:git-baseline",
            json!({"request_id":new_id(),"expected_revision":revision}),
        )
    }
}
fn execution() -> Value {
    json!({"actor":"人工","outcome":"SUCCESS","summary":"实际实现","state":"v1"})
}
fn proof(scope: &str, pass: bool) -> Value {
    json!({"method":"TEST","scope":scope,"state":"v1","passed":pass,"covers_scope":pass,"notes":"实际验证"})
}

#[test]
fn records_immutable_baselines_and_compares_commits_without_recapturing() {
    let mut c = Case::new(true, false);
    let before_hash = c.git(&["rev-parse", "HEAD"]);
    let baseline = c.baseline();
    let after_hash = c.commit("下一次\n");
    let input = c.record_input(json!({"execution":execution()}));
    let run = c.service.dispatch("flow:record", input.clone()).unwrap();
    let later = c.baseline();
    assert_ne!(baseline, later);
    let verify = c.record(json!({"execution_id":run["id"],"verification":proof("整个任务",true)}));
    let changed = c.commit("另外一次\n");
    assert_ne!(changed, after_hash);
    assert_eq!(c.service.dispatch("flow:record", input).unwrap(), run);
    let flow = c.detail();
    let snapshots = flow["git_evidence"].as_array().unwrap();
    assert_eq!(snapshots.len(), 4);
    assert_eq!(
        snapshots
            .iter()
            .find(|row| row["id"] == baseline["id"])
            .unwrap()["commit_hash"],
        before_hash
    );
    for kind in ["EXECUTION", "VERIFICATION"] {
        let row = snapshots
            .iter()
            .find(|row| row["capture_kind"] == kind)
            .unwrap();
        assert_eq!(row["baseline_snapshot_id"], baseline["id"]);
        assert_eq!(row["commit_hash"], after_hash);
        assert_eq!(row["execution_id"], run["id"]);
        if kind == "VERIFICATION" {
            assert_eq!(row["verification_id"], verify["verification_id"]);
        }
    }
    let diff = c.call("flow:git-compare", json!({"execution_id":run["id"]}));
    assert_eq!(diff["diff"]["files"][0]["path"], "证据 文件.txt");
    assert_eq!(diff["diff"]["after_commit"], after_hash);
    assert!(diff["message"].as_str().unwrap().contains("历史未提交"));
    let conflict = c.input(json!({"request_id":new_id(),"expected_revision":1}));
    assert_eq!(
        c.service
            .dispatch("flow:git-baseline", conflict)
            .unwrap_err()
            .code,
        "CONFLICT"
    );
    assert_eq!(flow, c.detail());
}

#[test]
fn relations_and_reviews_do_not_change_validity_or_reopen_accepted_tasks() {
    let mut c = Case::new(true, false);
    let baseline = c.baseline();
    let hash = c.git(&["rev-parse", "HEAD"]);
    let saved=c.record(json!({"execution":execution(),"verification":proof("全范围",true),"acceptance":{"passed":true,"notes":"实际验收"}}));
    let second =
        c.record(json!({"execution_id":saved["id"],"verification":proof("补充证据",true)}));
    let before = c.detail();
    let invalid =
        c.record_input(json!({"execution_id":saved["id"],"verification":proof("失败验证",false)}));
    assert_eq!(
        c.service.dispatch("flow:record", invalid).unwrap_err().code,
        "BUSINESS_RULE"
    );
    let reject = c.record_input(
        json!({"execution_id":saved["id"],"acceptance":{"passed":false,"notes":"不能绕过重开"}}),
    );
    assert_eq!(
        c.service.dispatch("flow:record", reject).unwrap_err().code,
        "BUSINESS_RULE"
    );
    assert_eq!(c.detail(), before);
    let link=c.input(json!({"request_id":new_id(),"execution_id":saved["id"],"commit_hash":&hash[..12],"note":"关联提交"}));
    let linked = c
        .service
        .dispatch("flow:commit-link", link.clone())
        .unwrap();
    assert_eq!(
        c.service
            .dispatch("flow:commit-link", link.clone())
            .unwrap(),
        linked
    );
    let mut unrelated = link;
    unrelated["task_id"] = json!(new_id());
    unrelated["request_id"] = json!(new_id());
    assert_eq!(
        c.service
            .dispatch("flow:commit-link", unrelated)
            .unwrap_err()
            .code,
        "NOT_FOUND"
    );
    let relation=c.input(json!({"request_id":new_id(),"execution_id":saved["id"],"verification_id":saved["verification_id"],"related_verification_id":second["verification_id"],"relation_kind":"SUPPLEMENT","note":"保留两次真实验证"}));
    let added = c
        .service
        .dispatch("flow:verification-relation", relation.clone())
        .unwrap();
    assert_eq!(
        c.service
            .dispatch("flow:verification-relation", relation)
            .unwrap(),
        added
    );
    let key = json!({"verification_id":saved["verification_id"]});
    assert_eq!(c.call("flow:git-observe", key.clone())["kind"], "UNCHANGED");
    c.commit("已提交变化\n");
    let observed = c.call("flow:git-observe", key.clone());
    assert_eq!(observed["kind"], "CHANGED");
    let reviewed=c.input(json!({"request_id":new_id(),"verification_id":saved["verification_id"],"observation_token":observed["token"],"decision":"UNRELATED","note":"不涉及功能"}));
    let result = c
        .service
        .dispatch("flow:git-review", reviewed.clone())
        .unwrap();
    assert_eq!(
        c.service
            .dispatch("flow:git-review", reviewed.clone())
            .unwrap(),
        result
    );
    assert_eq!(
        c.call("flow:git-observe", key.clone())["reviewed"]["decision"],
        "UNRELATED"
    );
    c.commit("又一次变化\n");
    let mut stale = reviewed;
    stale["request_id"] = json!(new_id());
    assert_eq!(
        c.service
            .dispatch("flow:git-review", stale)
            .unwrap_err()
            .code,
        "CONFLICT"
    );
    assert!(c.call("flow:git-observe", key)["reviewed"].is_null());
    let after = c.detail();
    for key in [
        "task",
        "executions",
        "verifications",
        "acceptances",
        "git_evidence",
    ] {
        assert_eq!(before[key], after[key], "{key}");
    }
    assert_eq!(after["task"]["status"], "ACCEPTED");
    assert_eq!(
        after["git_evidence"][0]["baseline_snapshot_id"],
        baseline["id"]
    );
    assert_eq!(after["execution_commits"][0]["commit_hash"], hash);
}

#[test]
fn migrated_non_git_project_keeps_old_evidence_missing_and_fingerprints_restorable() {
    let mut c = Case::new(false, true);
    let saved = c.record(json!({"execution":execution(),"verification":proof("附件原文",true)}));
    let no_git = c.call(
        "flow:git-observe",
        json!({"verification_id":saved["verification_id"]}),
    );
    assert_eq!(no_git["kind"], "UNKNOWN");
    assert_eq!(no_git["current"]["kind"], "NOT_REPOSITORY");
    assert!(no_git["current"]["dirty"].is_null());
    // 真实 v6 夹具的验证正文原样保留，升级时不猜测或补采快照。
    let detail = c.detail();
    let old = detail["verifications"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["scope"] == "旧范围")
        .unwrap();
    assert_eq!(old["references"], "  原样引用  ");
    assert_eq!(old["state"], "旧版本");
    assert!(c.call("flow:git-observe", json!({"verification_id":old["id"]}))["saved"].is_null());
    let selected = c.root.join("附件 文件.txt");
    fs::write(&selected, "实际证据").unwrap();
    let outside = c.tmp.path().join("不在项目.txt");
    fs::write(&outside, "不允许的文件").unwrap();
    let input = c.input(json!({"verification_id":saved["verification_id"],"request_id":new_id()}));
    assert_eq!(
        evidence::save_fingerprint(
            c.service.database.connection_mut().unwrap(),
            input.clone(),
            &outside
        )
        .unwrap_err()
        .code,
        "INVALID_INPUT"
    );
    let fingerprint = evidence::save_fingerprint(
        c.service.database.connection_mut().unwrap(),
        input.clone(),
        &selected,
    )
    .unwrap();
    assert_eq!(
        evidence::save_fingerprint(
            c.service.database.connection_mut().unwrap(),
            input,
            &selected
        )
        .unwrap(),
        fingerprint
    );
    let key = json!({"fingerprint_id":fingerprint["id"]});
    assert_eq!(
        c.call("flow:fingerprint-check", key.clone())["kind"],
        "UNCHANGED"
    );
    fs::write(&selected, "已替换的实际证据").unwrap();
    assert_eq!(
        c.call("flow:fingerprint-check", key.clone())["kind"],
        "CHANGED"
    );
    fs::rename(&selected, c.root.join("改名了.txt")).unwrap();
    assert_eq!(
        c.call("flow:fingerprint-check", key.clone())["current"]["status"],
        "MISSING"
    );
    let snapshot = c.detail();
    assert_eq!(snapshot["file_fingerprints"][0]["status"], "OK");
    let backups = c.tmp.path().join("backups");
    fs::create_dir(&backups).unwrap();
    let backup = c
        .service
        .data
        .backup(&mut c.service.database, &backups)
        .unwrap();
    assert_eq!(backup["manifest"]["schema_version"], project_hub_core::database::SCHEMA_VERSION);
    assert!(backup["manifest"]["references"]
        .as_array()
        .unwrap()
        .contains(&json!("附件 文件.txt")));
    let preview = c
        .service
        .data
        .prepare_restore(
            &mut c.service.database,
            Path::new(backup["directory"].as_str().unwrap()),
        )
        .unwrap();
    c.service
        .data
        .restore(&mut c.service.database, preview["token"].as_str().unwrap())
        .unwrap();
    c.service.database.close().unwrap();
    c.service = Service::new(Database::open(&c.file).unwrap());
    let mut restored = c.detail();
    assert!(restored["task"]["revision"].as_i64().unwrap() > snapshot["task"]["revision"].as_i64().unwrap());
    restored["task"]["revision"] = snapshot["task"]["revision"].clone();
    assert_eq!(restored, snapshot);
    let relocated = c.tmp.path().join("另一个目录");
    fs::create_dir(&relocated).unwrap();
    fs::write(relocated.join("附件 文件.txt"), "同名但未选中的文件").unwrap();
    c.service
        .database
        .connection()
        .unwrap()
        .execute(
            "UPDATE projects SET directory=?1 WHERE id=?2",
            params![relocated.to_str().unwrap(), c.p],
        )
        .unwrap();
    assert_eq!(
        c.call("flow:fingerprint-check", key)["current"]["status"],
        "DIRECTORY_CHANGED"
    );
}

#[test]
fn unchanged_porcelain_on_dirty_worktree_is_not_an_unchanged_result() {
    let mut c = Case::new(true, false);
    fs::write(c.root.join("证据 文件.txt"), "尚未提交的内容一").unwrap();
    let result = c.record(json!({"execution":execution(),"verification":proof("检查",true)}));
    fs::write(c.root.join("证据 文件.txt"), "尚未提交的内容二").unwrap();
    let observed = c.call(
        "flow:git-observe",
        json!({"verification_id":result["verification_id"]}),
    );
    assert_eq!(observed["kind"], "UNKNOWN");
    assert!(observed["token"].is_null());
    let detail = c.detail();
    assert!(detail["git_evidence"]
        .as_array()
        .unwrap()
        .iter()
        .all(|capture| capture["baseline_snapshot_id"].is_null()));
}

use project_hub_core::{common as c,database::{Database,inspect,SCHEMA_VERSION},service::Service};
use serde_json::{json,Value};
use std::{fs,path::{Path,PathBuf}};
fn call(s:&mut Service,ch:&str,input:Value)->Value{s.dispatch(ch,input).unwrap()}

#[test]
fn new_memory_sessions_and_immutable_context_survive_backup_restore_and_restart(){
    let root=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../artifacts/tmp/tauri/v03-data");
    fs::create_dir_all(&root).unwrap();let dir=tempfile::tempdir_in(root).unwrap();let file=dir.path().join("app.sqlite");
    let mut s=Service::new(Database::open(&file).unwrap());
    let p=call(&mut s,"projects:save",json!({"request_id":c::new_id(),"data":{"name":"真实资料恢复","goal":"继续项目"}}))["id"].clone();
    call(&mut s,"memory:save",json!({"project_id":p,"request_id":c::new_id(),"data":{"next_step":"先核对问题再继续"}}));
    call(&mut s,"decisions:save",json!({"project_id":p,"request_id":c::new_id(),"data":{"title":"保留决策","conclusion":"使用 SQLite","rationale":"支持本地运行"}}));
    call(&mut s,"memory:issue-save",json!({"project_id":p,"request_id":c::new_id(),"data":{"title":"尚未解决","details":"中文多行\n第二行"}}));
    let reference="会话引用🙂\n手动粘贴原文";
    call(&mut s,"memory:session-save",json!({"project_id":p,"request_id":c::new_id(),"data":{"title":"恢复讨论","reference":reference}}));
    let draft=call(&mut s,"context:draft",json!({"project_id":p}));
    let saved=call(&mut s,"context:save",json!({"project_id":p,"request_id":c::new_id(),"expected_revision":draft["source_revision"],"draft":draft}));
    let memory=call(&mut s,"memory:detail",json!({"project_id":p}));
    let sessions=call(&mut s,"memory:sessions",json!({"project_id":p}));
    let key=json!({"project_id":p,"snapshot_id":saved["id"]});
    let snapshot=call(&mut s,"context:detail",key.clone());
    let destination=dir.path().join("backups");fs::create_dir(&destination).unwrap();
    let backup=s.data.backup(&mut s.database,&destination).unwrap();
    assert_eq!(backup["manifest"]["schema_version"],SCHEMA_VERSION);
    let refs=backup["manifest"]["references"].as_array().unwrap();assert!(refs.contains(&json!(reference)));
    for source in snapshot["source_refs"].as_array().unwrap(){assert!(refs.contains(source));}
    call(&mut s,"memory:save",json!({"project_id":p,"request_id":c::new_id(),"expected_revision":memory["memory"]["revision"],"data":{"next_step":"备份之后的修改"}}));
    let preview=s.data.prepare_restore(&mut s.database,Path::new(backup["directory"].as_str().unwrap())).unwrap();
    s.data.restore(&mut s.database,preview["token"].as_str().unwrap()).unwrap();
    s.database.close().unwrap();s=Service::new(Database::open(&file).unwrap());
    let mut restored_memory=call(&mut s,"memory:detail",json!({"project_id":p}));
    assert!(restored_memory["memory"]["revision"].as_i64().unwrap() > memory["memory"]["revision"].as_i64().unwrap());
    restored_memory["memory"]["revision"] = memory["memory"]["revision"].clone();
    for (actual, original) in restored_memory["issues"].as_array_mut().unwrap().iter_mut().zip(memory["issues"].as_array().unwrap()) {
        assert!(actual["revision"].as_i64().unwrap() > original["revision"].as_i64().unwrap());
        actual["revision"] = original["revision"].clone();
    }
    assert_eq!(restored_memory,memory);
    let mut restored_sessions=call(&mut s,"memory:sessions",json!({"project_id":p}));
    for (actual, original) in restored_sessions.as_array_mut().unwrap().iter_mut().zip(sessions.as_array().unwrap()) {
        assert!(actual["revision"].as_i64().unwrap() > original["revision"].as_i64().unwrap());
        actual["revision"] = original["revision"].clone();
    }
    assert_eq!(restored_sessions,sessions);
    assert_eq!(call(&mut s,"context:detail",key),snapshot);
    let draft=call(&mut s,"context:draft",json!({"project_id":p}));
    let sources=draft["source_refs"].as_array().unwrap();
    for prefix in ["memory-revision:", "decision-revision:"] {
        let original=snapshot["source_refs"].as_array().unwrap().iter()
            .find(|value| value.as_str().unwrap().starts_with(prefix)).unwrap();
        assert!(sources.contains(original));
    }
    let saved=call(&mut s,"context:save",json!({"project_id":p,"request_id":c::new_id(),"expected_revision":draft["source_revision"],"draft":draft}));
    assert_ne!(saved["id"],snapshot["id"]);
}

#[test]
fn database_claiming_v6_without_context_structure_is_rejected(){
    let root=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../artifacts/tmp/tauri/v03-data");
    fs::create_dir_all(&root).unwrap();let dir=tempfile::tempdir_in(root).unwrap();
    let db=Database::open(&dir.path().join("app.sqlite")).unwrap();
    db.connection().unwrap().execute_batch("DROP TABLE context_snapshots").unwrap();
    assert!(inspect(db.connection().unwrap(),false).is_err());
}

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
    assert_eq!(call(&mut s,"memory:detail",json!({"project_id":p})),memory);
    assert_eq!(call(&mut s,"memory:sessions",json!({"project_id":p})),sessions);
    assert_eq!(call(&mut s,"context:detail",key),snapshot);
}

#[test]
fn database_claiming_v6_without_context_structure_is_rejected(){
    let root=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../artifacts/tmp/tauri/v03-data");
    fs::create_dir_all(&root).unwrap();let dir=tempfile::tempdir_in(root).unwrap();
    let db=Database::open(&dir.path().join("app.sqlite")).unwrap();
    db.connection().unwrap().execute_batch("DROP TABLE context_snapshots").unwrap();
    assert!(inspect(db.connection().unwrap(),false).is_err());
}

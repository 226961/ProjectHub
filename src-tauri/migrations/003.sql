CREATE UNIQUE INDEX tasks_project_identity ON tasks(project_id,id);
  CREATE TABLE requirements (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 150),
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 1 CHECK(priority BETWEEN 0 AND 2),
    status TEXT NOT NULL DEFAULT 'NEW' CHECK(status IN ('NEW','DEFERRED','REJECTED','CONVERTED')),
    converted_task_id TEXT UNIQUE,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK((status='CONVERTED' AND converted_task_id IS NOT NULL) OR (status!='CONVERTED' AND converted_task_id IS NULL)),
    FOREIGN KEY(project_id,converted_task_id) REFERENCES tasks(project_id,id)
  ) STRICT;
  CREATE INDEX requirements_project ON requirements(project_id,status,created_at);

  -- Extend the history discriminator without rewriting v2; preserve original rowids/order.
  CREATE TABLE activity_logs_v3 (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    entity_type TEXT NOT NULL CHECK(entity_type IN ('project','phase','task','requirement')),
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    reason TEXT NOT NULL DEFAULT '',
    request_id TEXT NOT NULL REFERENCES mutation_requests(request_id) DEFERRABLE INITIALLY DEFERRED,
    created_at TEXT NOT NULL
  ) STRICT;
  INSERT INTO activity_logs_v3(rowid,id,project_id,entity_type,entity_id,action,before_json,after_json,reason,request_id,created_at)
    SELECT rowid,id,project_id,entity_type,entity_id,action,before_json,after_json,reason,request_id,created_at FROM activity_logs;
  DROP TABLE activity_logs;
  ALTER TABLE activity_logs_v3 RENAME TO activity_logs;
  CREATE INDEX history_project ON activity_logs(project_id,created_at);

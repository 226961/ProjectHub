CREATE TABLE decisions (
    id TEXT PRIMARY KEY NOT NULL,project_id TEXT NOT NULL REFERENCES projects(id),task_id TEXT,
    title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 150),
    conclusion TEXT NOT NULL CHECK(length(trim(conclusion)) BETWEEN 1 AND 10000),
    rationale TEXT NOT NULL CHECK(length(trim(rationale)) BETWEEN 1 AND 10000),
    alternatives TEXT NOT NULL DEFAULT '',impact TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL CHECK(revision>0),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
    UNIQUE(project_id,id),FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id)
  ) STRICT;
  CREATE INDEX decisions_project ON decisions(project_id,updated_at);
  CREATE TABLE decision_revisions (
    decision_id TEXT NOT NULL,project_id TEXT NOT NULL,task_id TEXT,
    title TEXT NOT NULL,conclusion TEXT NOT NULL,rationale TEXT NOT NULL,
    alternatives TEXT NOT NULL,impact TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),created_at TEXT NOT NULL,
    PRIMARY KEY(decision_id,revision),FOREIGN KEY(project_id,decision_id) REFERENCES decisions(project_id,id),
    FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id)
  ) STRICT;
  CREATE TABLE activity_logs_v5 (
    id TEXT PRIMARY KEY NOT NULL,project_id TEXT NOT NULL REFERENCES projects(id),
    entity_type TEXT NOT NULL CHECK(entity_type IN ('project','phase','task','requirement','decision')),
    entity_id TEXT NOT NULL,action TEXT NOT NULL,before_json TEXT,after_json TEXT,reason TEXT NOT NULL DEFAULT '',
    request_id TEXT NOT NULL REFERENCES mutation_requests(request_id) DEFERRABLE INITIALLY DEFERRED,created_at TEXT NOT NULL
  ) STRICT;
  INSERT INTO activity_logs_v5(rowid,id,project_id,entity_type,entity_id,action,before_json,after_json,reason,request_id,created_at)
    SELECT rowid,id,project_id,entity_type,entity_id,action,before_json,after_json,reason,request_id,created_at FROM activity_logs;
  DROP TABLE activity_logs;
  ALTER TABLE activity_logs_v5 RENAME TO activity_logs;
  CREATE INDEX history_project ON activity_logs(project_id,created_at);

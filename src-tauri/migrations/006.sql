-- Only supplemental memory; projects/tasks remain the authority for goals and state.
CREATE TABLE project_memories (
    project_id TEXT PRIMARY KEY NOT NULL REFERENCES projects(id),
    constraints TEXT NOT NULL DEFAULT '', key_directories TEXT NOT NULL DEFAULT '',
    run_entry TEXT NOT NULL DEFAULT '', data_location TEXT NOT NULL DEFAULT '', next_step TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL CHECK(revision>0), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE project_memory_revisions (
    project_id TEXT NOT NULL REFERENCES project_memories(project_id),
    constraints TEXT NOT NULL, key_directories TEXT NOT NULL,
    run_entry TEXT NOT NULL, data_location TEXT NOT NULL, next_step TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision>0), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY(project_id,revision)
) STRICT;
CREATE TABLE memory_issues (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
    title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 150), details TEXT NOT NULL DEFAULT '',
    resolved INTEGER NOT NULL DEFAULT 0 CHECK(resolved IN (0,1)),
    revision INTEGER NOT NULL CHECK(revision>0), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX memory_issues_project ON memory_issues(project_id,resolved,updated_at);

-- The two optional session keys may stand alone; together they must refer to one task.
CREATE UNIQUE INDEX snapshots_project_identity ON handoff_snapshots(project_id,id);
CREATE UNIQUE INDEX snapshots_task_identity ON handoff_snapshots(project_id,task_id,id);
CREATE TABLE session_indexes (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
    title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 150), agent TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '', reference TEXT NOT NULL DEFAULT '', task_id TEXT, snapshot_id TEXT,
    revision INTEGER NOT NULL CHECK(revision>0), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id),
    FOREIGN KEY(project_id,snapshot_id) REFERENCES handoff_snapshots(project_id,id),
    FOREIGN KEY(project_id,task_id,snapshot_id) REFERENCES handoff_snapshots(project_id,task_id,id)
) STRICT;
CREATE INDEX sessions_project ON session_indexes(project_id,updated_at);
CREATE TABLE context_snapshots (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
    body TEXT NOT NULL CHECK(length(body)>0), generated_at TEXT NOT NULL,
    source_refs TEXT NOT NULL CHECK(json_valid(source_refs)), source_revision INTEGER NOT NULL CHECK(source_revision>0),
    created_at TEXT NOT NULL
) STRICT;
CREATE INDEX contexts_project ON context_snapshots(project_id,created_at);

-- Preserve history IDs, rowids and all existing records while extending the discriminator.
CREATE TABLE activity_logs_v6 (
    id TEXT PRIMARY KEY NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
    entity_type TEXT NOT NULL CHECK(entity_type IN ('project','phase','task','requirement','decision','memory','issue','session','context')),
    entity_id TEXT NOT NULL, action TEXT NOT NULL, before_json TEXT, after_json TEXT, reason TEXT NOT NULL DEFAULT '',
    request_id TEXT NOT NULL REFERENCES mutation_requests(request_id) DEFERRABLE INITIALLY DEFERRED, created_at TEXT NOT NULL
) STRICT;
INSERT INTO activity_logs_v6(rowid,id,project_id,entity_type,entity_id,action,before_json,after_json,reason,request_id,created_at)
    SELECT rowid,id,project_id,entity_type,entity_id,action,before_json,after_json,reason,request_id,created_at FROM activity_logs;
DROP TABLE activity_logs;
ALTER TABLE activity_logs_v6 RENAME TO activity_logs;
CREATE INDEX history_project ON activity_logs(project_id,created_at);

CREATE TABLE handoff_snapshots (
 id TEXT PRIMARY KEY NOT NULL,project_id TEXT NOT NULL REFERENCES projects(id),task_id TEXT NOT NULL,
 template_version TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL,
 FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id)
 ) STRICT;
 CREATE TABLE executions (
 id TEXT PRIMARY KEY NOT NULL,project_id TEXT NOT NULL REFERENCES projects(id),task_id TEXT NOT NULL,work_epoch INTEGER NOT NULL,
 actor TEXT NOT NULL,outcome TEXT NOT NULL CHECK(outcome IN ('SUCCESS','FAILED','INTERRUPTED')),summary TEXT NOT NULL,state TEXT NOT NULL,
 snapshot_id TEXT REFERENCES handoff_snapshots(id),created_at TEXT NOT NULL,
 FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id)
 ) STRICT;
 ALTER TABLE tasks ADD COLUMN work_epoch INTEGER NOT NULL DEFAULT 1;
 ALTER TABLE tasks ADD COLUMN current_execution_id TEXT REFERENCES executions(id);
 CREATE TABLE verifications (
 id TEXT PRIMARY KEY NOT NULL,execution_id TEXT NOT NULL REFERENCES executions(id),method TEXT NOT NULL CHECK(method IN ('TEST','BUILD','MANUAL')),
 scope TEXT NOT NULL,command TEXT NOT NULL,state TEXT NOT NULL,passed INTEGER NOT NULL CHECK(passed IN (0,1)),covers_scope INTEGER NOT NULL CHECK(covers_scope IN (0,1)),
 notes TEXT NOT NULL,
 "references" TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL
 ) STRICT;
 CREATE TABLE verification_resolutions (
 failed_id TEXT PRIMARY KEY NOT NULL REFERENCES verifications(id),passed_id TEXT NOT NULL REFERENCES verifications(id)
 ) STRICT;
 CREATE TABLE acceptances (
 id TEXT PRIMARY KEY NOT NULL,execution_id TEXT NOT NULL REFERENCES executions(id),passed INTEGER NOT NULL CHECK(passed IN (0,1)),notes TEXT NOT NULL,verification_ids TEXT NOT NULL CHECK(json_valid(verification_ids)),created_at TEXT NOT NULL
 ) STRICT;
 CREATE INDEX snapshots_task ON handoff_snapshots(task_id,created_at);
 CREATE INDEX executions_task ON executions(task_id,created_at);
 CREATE INDEX verifications_execution ON verifications(execution_id,created_at);
 CREATE INDEX acceptances_execution ON acceptances(execution_id,created_at);

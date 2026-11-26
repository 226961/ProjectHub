-- 保留需求身份、行顺序、关联和历史，只扩展状态约束。
CREATE TABLE requirements_v8 (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 150),
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 1 CHECK(priority BETWEEN 0 AND 2),
    status TEXT NOT NULL DEFAULT 'NEW' CHECK(status IN ('NEW','DEFERRED','REJECTED','CONVERTED','HANDLED')),
    converted_task_id TEXT UNIQUE,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK((status='CONVERTED')=(converted_task_id IS NOT NULL)),
    FOREIGN KEY(project_id,converted_task_id) REFERENCES tasks(project_id,id)
) STRICT;
INSERT INTO requirements_v8(rowid,id,project_id,title,description,category,priority,status,converted_task_id,revision,created_at,updated_at)
SELECT rowid,id,project_id,title,description,category,priority,status,converted_task_id,revision,created_at,updated_at FROM requirements;
DROP TABLE requirements;
ALTER TABLE requirements_v8 RENAME TO requirements;
CREATE INDEX requirements_project ON requirements(project_id,status,created_at);

CREATE TABLE key_paths (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    label TEXT NOT NULL CHECK(length(trim(label)) BETWEEN 1 AND 100),
    path TEXT NOT NULL CHECK(length(trim(path)) BETWEEN 1 AND 1000),
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX key_paths_project ON key_paths(project_id,created_at);

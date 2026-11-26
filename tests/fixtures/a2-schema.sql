-- Frozen A2 schema from commit 91470ba (v1 + v2). Do not update to future migrations.
CREATE TABLE app_settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
    directory TEXT,
    goal TEXT NOT NULL DEFAULT '',
    tech_stack TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags)),
    priority INTEGER NOT NULL DEFAULT 1 CHECK(priority BETWEEN 0 AND 2),
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','PAUSED','ARCHIVED')),
    current_phase_id TEXT,
    focus_task_id TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK(focus_task_id IS NULL OR current_phase_id IS NOT NULL),
    FOREIGN KEY(id,current_phase_id) REFERENCES project_phases(project_id,id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(id,current_phase_id,focus_task_id) REFERENCES tasks(project_id,phase_id,id) DEFERRABLE INITIALLY DEFERRED
  ) STRICT;
  CREATE UNIQUE INDEX projects_directory ON projects(directory COLLATE NOCASE) WHERE directory IS NOT NULL;
  CREATE TABLE project_phases (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
    goal TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0 CHECK(position >= 0),
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(project_id,id)
  ) STRICT;
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    phase_id TEXT,
    title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 150),
    description TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT '',
    non_goals TEXT NOT NULL DEFAULT '',
    acceptance TEXT NOT NULL DEFAULT '',
    priority INTEGER NOT NULL DEFAULT 1 CHECK(priority BETWEEN 0 AND 2),
    status TEXT NOT NULL DEFAULT 'PLANNED' CHECK(status IN ('PLANNED','IN_PROGRESS','BLOCKED','DEFERRED','CANCELLED','IMPLEMENTED','VERIFIED','ACCEPTED')),
    block_reason TEXT NOT NULL DEFAULT '',
    resume_status TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK(status != 'BLOCKED' OR (length(trim(block_reason)) > 0 AND resume_status IS NOT NULL)),
    FOREIGN KEY(project_id,phase_id) REFERENCES project_phases(project_id,id),
    UNIQUE(project_id,phase_id,id)
  ) STRICT;
  CREATE INDEX phases_project ON project_phases(project_id,position,created_at);
  CREATE INDEX tasks_project ON tasks(project_id,phase_id,status);
  CREATE TABLE mutation_requests (
    request_id TEXT PRIMARY KEY NOT NULL,
    operation TEXT NOT NULL,
    payload TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE activity_logs (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    entity_type TEXT NOT NULL CHECK(entity_type IN ('project','phase','task')),
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    reason TEXT NOT NULL DEFAULT '',
    request_id TEXT NOT NULL REFERENCES mutation_requests(request_id) DEFERRABLE INITIALLY DEFERRED,
    created_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX history_project ON activity_logs(project_id,created_at);

PRAGMA application_id = 1346917698;
PRAGMA user_version = 2;

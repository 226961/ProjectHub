CREATE TABLE git_evidence_snapshots (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT NOT NULL,
    work_epoch INTEGER NOT NULL CHECK(work_epoch>0),
    capture_kind TEXT NOT NULL CHECK(capture_kind IN ('BEFORE_EXECUTION','EXECUTION','VERIFICATION')),
    execution_id TEXT REFERENCES executions(id),
    verification_id TEXT REFERENCES verifications(id),
    baseline_snapshot_id TEXT REFERENCES git_evidence_snapshots(id),
    directory TEXT,
    repository_kind TEXT NOT NULL CHECK(repository_kind IN ('OK','UNBOUND','PATH_MISSING','UNAVAILABLE','NOT_REPOSITORY','NO_COMMITS','DETACHED','ERROR')),
    branch TEXT,
    commit_hash TEXT,
    dirty INTEGER CHECK(dirty IN (0,1)),
    checked_at TEXT NOT NULL,
    files_json TEXT NOT NULL CHECK(json_valid(files_json)),
    summary_json TEXT NOT NULL CHECK(json_valid(summary_json)),
    message TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id),
    CHECK((capture_kind='BEFORE_EXECUTION' AND execution_id IS NULL AND verification_id IS NULL AND baseline_snapshot_id IS NULL)
       OR (capture_kind='EXECUTION' AND execution_id IS NOT NULL AND verification_id IS NULL)
       OR (capture_kind='VERIFICATION' AND execution_id IS NOT NULL AND verification_id IS NOT NULL))
) STRICT;
CREATE INDEX git_evidence_task ON git_evidence_snapshots(project_id,task_id,work_epoch,created_at);
CREATE UNIQUE INDEX git_evidence_execution ON git_evidence_snapshots(execution_id) WHERE capture_kind='EXECUTION';
CREATE UNIQUE INDEX git_evidence_verification ON git_evidence_snapshots(verification_id) WHERE capture_kind='VERIFICATION';

CREATE TABLE execution_commits (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT NOT NULL,
    execution_id TEXT NOT NULL REFERENCES executions(id),
    commit_hash TEXT NOT NULL CHECK(length(commit_hash) BETWEEN 4 AND 64),
    note TEXT NOT NULL DEFAULT '',
    linked_at TEXT NOT NULL,
    request_id TEXT NOT NULL REFERENCES mutation_requests(request_id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id),
    UNIQUE(execution_id,commit_hash)
) STRICT;
CREATE INDEX execution_commits_task ON execution_commits(project_id,task_id,execution_id,linked_at);

CREATE TABLE verification_relations (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT NOT NULL,
    execution_id TEXT NOT NULL REFERENCES executions(id),
    verification_id TEXT NOT NULL REFERENCES verifications(id),
    related_verification_id TEXT NOT NULL REFERENCES verifications(id),
    relation_kind TEXT NOT NULL CHECK(relation_kind IN ('DUPLICATE','SUPPLEMENT')),
    note TEXT NOT NULL CHECK(length(trim(note)) BETWEEN 1 AND 2000),
    created_at TEXT NOT NULL,
    request_id TEXT NOT NULL REFERENCES mutation_requests(request_id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id),
    CHECK(verification_id<>related_verification_id)
) STRICT;
CREATE INDEX verification_relations_task ON verification_relations(project_id,task_id,execution_id,created_at);

CREATE TABLE verification_file_fingerprints (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT NOT NULL,
    execution_id TEXT NOT NULL REFERENCES executions(id),
    verification_id TEXT NOT NULL REFERENCES verifications(id),
    root_directory TEXT NOT NULL,
    relative_path TEXT NOT NULL CHECK(length(trim(relative_path)) BETWEEN 1 AND 1000),
    status TEXT NOT NULL CHECK(status IN ('OK','MISSING','UNREADABLE','TOO_LARGE','CHANGED_DURING_READ')),
    sha256 TEXT,
    size_bytes INTEGER,
    modified_at TEXT,
    checked_at TEXT NOT NULL,
    request_id TEXT NOT NULL REFERENCES mutation_requests(request_id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id),
    CHECK((status='OK' AND length(sha256)=64 AND size_bytes>=0 AND modified_at IS NOT NULL)
       OR (status<>'OK' AND sha256 IS NULL))
) STRICT;
CREATE INDEX verification_fingerprints_task ON verification_file_fingerprints(project_id,task_id,verification_id,checked_at);

CREATE TABLE git_evidence_reviews (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    task_id TEXT NOT NULL,
    verification_id TEXT NOT NULL REFERENCES verifications(id),
    observation_token TEXT NOT NULL CHECK(length(observation_token)=64),
    observation_json TEXT NOT NULL CHECK(json_valid(observation_json)),
    decision TEXT NOT NULL CHECK(decision IN ('UNRELATED','NEEDS_REVERIFY')),
    note TEXT NOT NULL CHECK(length(trim(note)) BETWEEN 1 AND 2000),
    created_at TEXT NOT NULL,
    request_id TEXT NOT NULL REFERENCES mutation_requests(request_id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id)
) STRICT;
CREATE INDEX git_evidence_reviews_task ON git_evidence_reviews(project_id,task_id,verification_id,created_at);

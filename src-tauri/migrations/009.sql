-- 阶段和项目摘要使用同一不可变记录；项目摘要的 phase_id 为 NULL。
CREATE TABLE closeout_records (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    phase_id TEXT,
    previous_id TEXT REFERENCES closeout_records(id),
    source_revision INTEGER NOT NULL CHECK(source_revision>0),
    outcome TEXT NOT NULL CHECK(outcome IN ('INCOMPLETE','COMPLETE')),
    source_json TEXT NOT NULL CHECK(json_valid(source_json)),
    decision_json TEXT NOT NULL CHECK(json_valid(decision_json)),
    body TEXT NOT NULL,
    request_id TEXT NOT NULL UNIQUE REFERENCES mutation_requests(request_id) DEFERRABLE INITIALLY DEFERRED,
    created_at TEXT NOT NULL,
    FOREIGN KEY(project_id,phase_id) REFERENCES project_phases(project_id,id)
) STRICT;
CREATE INDEX closeout_project ON closeout_records(project_id,phase_id,created_at);
CREATE TRIGGER closeout_no_update BEFORE UPDATE ON closeout_records BEGIN
    SELECT RAISE(ABORT,'closeout record is immutable');
END;
CREATE TRIGGER closeout_no_delete BEFORE DELETE ON closeout_records BEGIN
    SELECT RAISE(ABORT,'closeout record is immutable');
END;

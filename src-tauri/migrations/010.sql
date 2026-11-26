-- 项目内规范化计划唯一，原始业务对象只新增，不覆盖旧记录。
CREATE TABLE plan_imports (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id),
    content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
    plan_json TEXT NOT NULL CHECK(json_valid(plan_json)),
    result_json TEXT NOT NULL CHECK(json_valid(result_json)),
    request_id TEXT NOT NULL UNIQUE REFERENCES mutation_requests(request_id) DEFERRABLE INITIALLY DEFERRED,
    created_at TEXT NOT NULL,
    UNIQUE(project_id,content_hash)
) STRICT;
CREATE INDEX plan_imports_project ON plan_imports(project_id,created_at);

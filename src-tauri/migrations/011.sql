-- 2B 混合检索统一文档索引与向量缓存表；FTS5 使用 trigram 分词器兼容中英文子串与 BM25 排序。
CREATE TABLE search_documents (
    doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id),
    source_type TEXT NOT NULL CHECK(source_type IN ('memory','issue','decision','task','snapshot')),
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL CHECK(length(content_hash)=64),
    embedding_model TEXT,
    embedding_json TEXT CHECK(embedding_json IS NULL OR json_valid(embedding_json)),
    updated_at TEXT NOT NULL,
    UNIQUE(project_id, source_type, source_id)
) STRICT;

CREATE INDEX search_documents_project ON search_documents(project_id, source_type, updated_at);

CREATE VIRTUAL TABLE search_documents_fts USING fts5(
    title,
    content,
    content='search_documents',
    content_rowid='doc_id',
    tokenize='trigram'
);

CREATE TRIGGER search_documents_ai AFTER INSERT ON search_documents BEGIN
    INSERT INTO search_documents_fts(rowid, title, content)
    VALUES (new.doc_id, new.title, new.content);
END;

CREATE TRIGGER search_documents_ad AFTER DELETE ON search_documents BEGIN
    INSERT INTO search_documents_fts(search_documents_fts, rowid, title, content)
    VALUES ('delete', old.doc_id, old.title, old.content);
END;

CREATE TRIGGER search_documents_au AFTER UPDATE OF title, content ON search_documents BEGIN
    INSERT INTO search_documents_fts(search_documents_fts, rowid, title, content)
    VALUES ('delete', old.doc_id, old.title, old.content);
    INSERT INTO search_documents_fts(rowid, title, content)
    VALUES (new.doc_id, new.title, new.content);
END;

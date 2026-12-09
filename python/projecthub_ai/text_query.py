"""Deterministic query expansion and FTS5 trigram helpers shared with the Rust retrieval contract."""

from __future__ import annotations

import re

MAX_QUERY_CHARS = 500
MAX_FTS_TERMS = 24
SYNONYM_GROUPS = (
    ("关闭", "关掉", "退出", "终止", "关闭软件", "关掉软件", "退出程序", "退出软件", "进程终止"),
    ("打开", "启动", "重启", "重新打开", "重新启动", "下次启动"),
    ("草稿", "未提交", "未保存", "临时编辑", "刚写的内容", "输入"),
)
SYNONYM_EXPANSIONS = (
    "关闭软件", "退出程序", "进程终止", "重新启动", "下次启动", "未提交的草稿", "临时编辑", "刚写的内容",
)
CONTENT_MARKERS = ("草稿", "未提交", "未保存", "临时编辑", "刚写的内容", "输入")


def matching_synonym_groups(query: str) -> list[tuple[str, ...]]:
    """Return groups only when the query also describes unsaved editable content."""
    if not any(marker in query for marker in CONTENT_MARKERS):
        return []
    return [group for group in SYNONYM_GROUPS if any(phrase in query for phrase in group)]


def expand_query_synonyms(query: str) -> list[str]:
    """Return bounded lexical variants only when at least two semantic groups match."""
    if len(matching_synonym_groups(query)) < 2:
        return [query]
    return [query] + [
        expanded
        for phrase in SYNONYM_EXPANSIONS
        if len(expanded := f"{query} {phrase}") <= MAX_QUERY_CHARS
    ]


def fts5_trigram_query(query: str) -> str | None:
    """Build a quote-safe OR expression from at most 24 unique alphanumeric trigrams."""
    terms: dict[str, None] = {}
    for token in query.split():
        word = "".join(char for char in token if char.isalnum())[:80]
        for index in range(len(word) - 2):
            terms.setdefault(word[index : index + 3], None)
    selected = list(terms)[:MAX_FTS_TERMS]
    if not selected:
        return None
    # Alphanumeric filtering already removes quotes; escaping keeps the helper safe by construction.
    return " OR ".join('"' + re.sub(r'["\x00-\x1f]', "", term) + '"' for term in selected)

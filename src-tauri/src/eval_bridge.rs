use crate::error::{AppError, AppResult};
use serde_json::{Value};
use std::path::Path;

pub fn get_eval_report(root: &Path) -> AppResult<Value> {
    let report_path = root.join("artifacts").join("eval-live-report.json");
    if !report_path.exists() {
        return Err(AppError::new("NOT_FOUND", "评测报告不存在"));
    }
    let content = std::fs::read_to_string(report_path)
        .map_err(|e| AppError::storage(e.to_string()))?;
    serde_json::from_str(&content).map_err(|e| AppError::storage(e.to_string()))
}

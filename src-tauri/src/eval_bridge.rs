use serde_json::{json, Value};
use std::path::Path;

pub fn get_eval_report(root: &Path) -> Result<Value, String> {
    let report_path = root.join("artifacts").join("eval-live-report.json");
    if !report_path.exists() {
        return Err("评测报告不存在".to_string());
    }
    let content = std::fs::read_to_string(report_path)
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&content).map_err(|e| e.to_string())
}

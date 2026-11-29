use serde_json::Value;
use std::path::Path;

/// 读取离线或实测生成的模型评测报告 JSON。
pub fn get_eval_report(root: &Path) -> Result<Value, String> {
    let report_path = root.join("artifacts").join("eval-live-report.json");
    if !report_path.exists() {
        return Err("评测报告不存在".to_string());
    }
    let content = std::fs::read_to_string(report_path)
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&content).map_err(|e| e.to_string())
}

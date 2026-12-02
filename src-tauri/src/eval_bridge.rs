use serde_json::Value;
use std::path::Path;

/// 从项目根目录读取既有评测报告；缺失、读取失败或 JSON 损坏时返回可操作的错误提示。
/// `root` 是 ProjectHub 根目录；成功返回报告 JSON，不运行评测或修改报告。
pub fn get_eval_report(root: &Path) -> Result<Value, String> {
    let report_path = root.join("artifacts").join("eval-live-report.json");
    let content = std::fs::read_to_string(&report_path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "评测报告不存在；请先在源码工作区生成报告。便携包默认不包含报告。".to_string()
        } else {
            format!("无法读取评测报告，请检查文件权限：{error}")
        }
    })?;
    serde_json::from_str(&content)
        .map_err(|error| format!("评测报告 JSON 损坏，请检查或重新生成：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_corrupt_and_valid_reports_are_distinguished() {
        let root = tempfile::tempdir().unwrap();
        assert!(get_eval_report(root.path()).unwrap_err().contains("报告不存在"));
        let artifacts = root.path().join("artifacts");
        std::fs::create_dir(&artifacts).unwrap();
        let report = artifacts.join("eval-live-report.json");
        std::fs::write(&report, "{").unwrap();
        assert!(get_eval_report(root.path()).unwrap_err().contains("JSON 损坏"));
        std::fs::write(&report, r#"{"mode":"mock"}"#).unwrap();
        assert_eq!(get_eval_report(root.path()).unwrap()["mode"], "mock");
    }
}

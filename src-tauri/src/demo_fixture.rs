//! Builds the agent states the website's browser demo starts from (`src/demo/fixture.*.json`).
//! The configs are written by the real adapters from the ops below, in a temp home, so the
//! fixture has every field the UI expects. Regenerate after changing an adapter's output:
//!
//! ```text
//! cargo test demo_fixture -- --ignored
//! ```

use crate::adapters;
use crate::process::Install;
use crate::store;
use crate::util::TestHome;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// (agent, version, desktop app) in the order the sidebar shows them.
const AGENTS: [(&str, &str, bool); 5] = [
    ("codex", "26.1128.2140", true),
    ("claude", "2.3.4", false),
    ("opencode", "1.4.2", false),
    ("gemini", "0.31.0", false),
    ("qwen", "0.9.1", false),
];

const CODEX_CONFIG: &str = r#"model = "gpt-6-sol"
model_reasoning_effort = "medium"
model_catalog_json = "~/.codex/models.json"
"#;

fn codex_catalog() -> Value {
    let m = |slug: &str, name: &str, ctx: u64, prio: u64| json!({ "slug": slug, "display_name": name, "context_window": ctx, "input_modalities": ["text", "image"], "visibility": "list", "priority": prio });
    json!({ "models": [
        m("gpt-6-astra", "GPT-6 Astra", 1_050_000, 1),
        m("gpt-6-sol", "GPT-6 Sol", 400_000, 2),
        m("gpt-6-luna", "GPT-6 Luna", 400_000, 3),
        m("gpt-5.6-sol", "GPT-5.6 Sol", 400_000, 4),
        { "slug": "codex-auto-review", "display_name": "Codex Auto Review", "context_window": 272_000, "visibility": "hide", "priority": 9 },
    ] })
}

fn provider(name: &str, base_url: &str, api: &str, key: &str, models: &[&str]) -> Value {
    json!({ "op": "upsert_provider", "provider": { "id": null, "name": name, "baseUrl": base_url, "api": api, "apiKey": key, "models": models } })
}

/// Hand-written demo data: what each agent gets before its state is read. Keys are made up.
fn ops(agent: &str) -> Vec<Value> {
    match agent {
        "codex" => vec![
            provider("Relay", "https://relay.example.com/v1", "responses", "sk-demo-relay-7f3a91c2", &[]),
            provider("OpenRouter", "https://openrouter.ai/api/v1", "responses", "sk-or-demo-52be08d4", &[]),
        ],
        "claude" => vec![
            provider("DeepSeek", "https://api.deepseek.com/anthropic", "anthropic", "sk-demo-ds-4f92a7c1", &["deepseek-v4-pro", "deepseek-v4-flash"]),
            provider("Kimi", "https://api.moonshot.cn/anthropic", "anthropic", "sk-demo-kimi-a81c55e0", &["kimi-k3", "kimi-k3-turbo"]),
            provider("GLM", "https://open.bigmodel.cn/api/anthropic", "anthropic", "sk-demo-glm-0d6b3e17", &["glm-5.3", "glm-5-air"]),
            json!({ "op": "set_current_provider", "provider": "deepseek" }),
        ],
        "opencode" => vec![
            provider("DeepSeek", "https://api.deepseek.com/v1", "chat", "sk-demo-ds-4f92a7c1", &["deepseek-v4-pro", "deepseek-v4-flash"]),
            provider("Kimi", "https://api.moonshot.cn/v1", "chat", "sk-demo-kimi-a81c55e0", &["kimi-k3", "kimi-k3-turbo"]),
            provider("OpenRouter", "https://openrouter.ai/api/v1", "chat", "sk-or-demo-52be08d4", &["anthropic/claude-sonnet-5.5", "google/gemini-3-pro", "qwen/qwen3.8-max"]),
        ],
        "qwen" => vec![
            provider("DashScope", "https://dashscope.aliyuncs.com/compatible-mode/v1", "chat", "sk-demo-dash-9c04e2b8", &["qwen3.8-max", "qwen3.8-coder-plus"]),
            provider("DeepSeek", "https://api.deepseek.com/v1", "chat", "sk-demo-ds-4f92a7c1", &["deepseek-v4-pro"]),
        ],
        _ => vec![],
    }
}

fn install(version: &str, desktop: bool) -> Install {
    Install {
        installed: true,
        version: Some(version.into()),
        exe: desktop.then(|| PathBuf::from(r"C:\Program Files\WindowsApps\OpenAI.Codex\app\Codex.exe")),
        ..Default::default()
    }
}

/// Temp-home paths shown as `~/…`, the way the app shows the user's home.
fn tidy(v: &mut Value, home: &str) {
    match v {
        Value::String(s) if s.starts_with(home) => *s = format!("~{}", s[home.len()..].replace('\\', "/")),
        Value::Array(a) => a.iter_mut().for_each(|x| tidy(x, home)),
        Value::Object(o) => o.values_mut().for_each(|x| tidy(x, home)),
        _ => {}
    }
}

fn snapshot(home: &Path) -> Value {
    let list: Vec<Value> = AGENTS
        .iter()
        .map(|(id, version, desktop)| serde_json::to_value(adapters::state_with(id, Some(install(version, *desktop))).unwrap()).unwrap())
        .collect();
    let mut v = Value::Array(list);
    tidy(&mut v, &home.to_string_lossy());
    v
}

#[test]
#[ignore = "writes src/demo/fixture.*.json"]
fn demo_fixture() {
    let h = TestHome::new("demo-fixture");
    let codex = h.0.join(".codex");
    std::fs::create_dir_all(&codex).unwrap();
    std::fs::write(codex.join("config.toml"), CODEX_CONFIG).unwrap();
    std::fs::write(codex.join("models.json"), serde_json::to_string_pretty(&codex_catalog()).unwrap()).unwrap();
    // Configs other tools would have left: Gemini signed in with Google, Qwen with an API key.
    std::fs::create_dir_all(h.0.join(".gemini")).unwrap();
    std::fs::write(h.0.join(".gemini").join("settings.json"), r#"{ "security": { "auth": { "selectedType": "oauth-personal" } } }"#).unwrap();
    for (id, ..) in AGENTS {
        let ops: Vec<crate::model::Op> = ops(id).into_iter().map(|o| serde_json::from_value(o).unwrap()).collect();
        if !ops.is_empty() {
            store::transaction(|| adapters::plan_resolved(id, &ops, false)).unwrap();
        }
    }
    let out = Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/demo");
    std::fs::create_dir_all(&out).unwrap();
    for lang in ["en", "zh"] {
        crate::i18n::set_test_lang(Some(lang == "en"));
        let text = serde_json::to_string_pretty(&snapshot(&h.0)).unwrap();
        // Nothing from the machine that ran this may end up in the fixture.
        assert!(!text.contains(&*crate::env::home().to_string_lossy().replace('\\', "\\\\")), "a real home path leaked");
        std::fs::write(out.join(format!("fixture.{lang}.json")), text + "\n").unwrap();
    }
    crate::i18n::set_test_lang(None);
}

// src/components/UpdateRequired.tsx
import type en from "../en/updateRequired";

const zh: typeof en = {
  title: "需要更新",
  message: "AgentPlus {current} 已停止支持，请安装 {version} 后继续使用。",
  notes: "更新说明",
  update: "立即更新",
  retry: "重试",
  quit: "退出",
  download: "从 GitHub 下载",
  downloading: "正在下载… {pct}",
  installing: "正在安装…完成后 AgentPlus 会自动重启。",
  hint: "安装会重启 AgentPlus，本地网关将短暂停止。",
};

export default zh;

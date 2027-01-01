// src/components/ImportLink.tsx
import type en from "../en/importLink";

const zh: typeof en = {
  fromCcswitch: "从 {host} 导入（CC Switch 链接）",
  fromAgentplus: "从 {host} 导入",
  check: "确认下面的信息后点「添加」；添加前不会保存任何内容。",
  homepage: "网站",
  title: "导入供应商",
  next: "继续",
  linkLabel: "导入链接",
  chooseFile: "选择文件",
  fileHint: "选择「导出供应商」保存的文件，或粘贴它复制的内容。",
  linkHint: "也支持 agentplus:// 链接，或中转站「导入到 CC Switch」按钮的 ccswitch:// 链接（Sub2API、New API 等）：右键按钮，复制链接地址。MCP 服务器的链接（resource=mcp）会打开 MCP 页的添加窗口。",
};

export default zh;

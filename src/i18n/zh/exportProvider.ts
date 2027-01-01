// src/components/ExportProvider.tsx
import type en from "../en/exportProvider";

const zh: typeof en = {
  title: "导出供应商",
  save: "保存为文件",
  copied: "已复制供应商，在另一个 AgentPlus 里右键选「导入供应商」后粘贴",
  api: "接口类型",
  withKey: "包含 API Key",
  withKeyOn: "密钥以明文导出，拿到复制内容或文件的人都能使用。",
  withKeyOff: "导入时需要重新填写密钥。",
  keyUnreadable: "读不到密钥（可能存在环境变量、系统钥匙串或请求头里），不会导出，导入时需要重新填写。",
  noKey: "这个供应商没有 API Key。",
  noModels: "没有列表，导入时从供应商获取",
  how: "在另一个 AgentPlus 里，右键 Agent 页面或「供应商」页的空白处，选「导入供应商」，再粘贴或选择文件。",
};

export default zh;

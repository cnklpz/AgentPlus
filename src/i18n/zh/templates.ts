// src/templates.ts
import type en from "../en/templates";

const zh: typeof en = {
  groupCn: "国内",
  groupIntl: "海外 · 聚合",

  vendorMimo: "小米 MiMo",
  vendorArk: "火山方舟",
  vendorZhipu: "智谱",
  vendorBailian: "阿里云百炼",
  vendorTencent: "腾讯云",
  vendorQianfan: "百度千帆",
  vendorSiliconflow: "硅基流动",

  planKimiCode: "Kimi Code 会员",
  planPayg: "按量付费",
  planOpenPlatform: "开放平台",
  planAggregator: "聚合",
  planOfficialApi: "官方 API",

  nameArkPlan: "火山方舟 Coding Plan",
  nameGlmPlan: "智谱 GLM Coding Plan",
  nameBailianPlan: "百炼 Coding Plan",
  nameTencentPlan: "腾讯云 Coding Plan",
  nameQianfanPlan: "千帆 Coding Plan",
  nameKimiOpen: "Kimi 开放平台",

  noteMimoPlan: "套餐 Key（tp- / ttp- 开头），和按量的 sk- Key 不通用",
  noteArkPlan: "走 /api/coding 专用地址才扣套餐额度；ark-code-latest 跟随控制台里选的模型",
  noteGlmPlan: "走 /api/coding 专用地址才扣套餐额度",
  noteKimiCode: "kimi-for-coding 自动跟随最新模型；Key 只显示一次",
  noteBailianPlan: "套餐 Key（sk-sp- 开头）在百炼控制台的 Coding Plan 页，和普通 sk- Key 不通用",
  noteMinimaxPlan: "和按量同一个地址，用套餐页面的 Key",
  noteTencentPlan: "套餐 Key（sk-sp- 开头），和普通 Key 不通用",
  noteQianfanPlan: "套餐 Key 只能用于 coding 专用地址",
  noteMimo: "开放平台 sk- Key，按量扣积分",
  noteArk: "模型 ID 带版本日期；也可以填控制台里的推理接入点 ID",
  noteBailian: "北京地域；Key 只在创建它的地域可用",
  noteSiliconflow: "Pro/ 开头的是付费版模型",
  noteOpencodeGo: "每个模型只走一种协议，模型列表跟着协议换：Chat 是 GLM、Kimi、DeepSeek、MiMo，Anthropic 是 MiniMax、Qwen，Responses 是 GPT、Grok",
  noteKunavo: "该预设在 Chat 下列出 Claude 和 GPT，在 Anthropic Messages 下只列出 Claude，在 Responses 下只列出 GPT",
  noteOpencodeZen: "余额按量扣费；每个模型只走一种协议，模型列表跟着协议换：Anthropic 是 Claude，Responses 是 GPT、Grok，其余走 Chat",
};

export default zh;

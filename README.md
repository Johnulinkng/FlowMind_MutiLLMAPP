# FlowMind Multi-LLM Console

一个面向 LiteLLM 网关的前后端一体控制台：

- 前台支持文本、多模态图片上传、联网搜索
- 用户支持邮箱或中国大陆手机号登录
- 数据强制落 MongoDB，不做本地 fallback
- 管理后台按用户、模型、Provider、成本和最近请求可视化

## 目录

- `api/index.js`: Vercel Node Function 入口
- `server.js`: 本地 Node 服务入口
- `lib/`: 鉴权、Mongo、网关路由、统计聚合
- `config/models.json`: 模型能力与网关请求配置
- `public/`: 控制台前端

## 环境变量

必填：

- `MONGODB_URI`
- `MONGODB_DB_NAME`
- `SESSION_SECRET`
- `LITELLM_PROXY_BASE_URL`
- `LITELLM_MASTER_KEY`

可选：

- `FLOWMIND_ALLOW_REGISTRATION=true`
- `FLOWMIND_BOOTSTRAP_ADMIN_EMAIL`
- `FLOWMIND_BOOTSTRAP_ADMIN_PASSWORD`
- `FLOWMIND_BOOTSTRAP_ADMIN_PHONE`
- `FLOWMIND_BOOTSTRAP_ADMIN_NAME`
- `FLOWMIND_APP_TITLE`
- `PORT`

## 本地运行

```bash
npm install
npm start
```

默认需要一个可访问的 LiteLLM Proxy。当前项目不会自己在应用进程里起 LiteLLM，也不会在 Mongo 不可用时降级到本地 JSON。

## Vercel 部署

这个仓库可以直接部署到 Vercel，但有一个前提：

- `LITELLM_PROXY_BASE_URL` 必须是公网可访问的 LiteLLM 网关地址

如果你的 LiteLLM 只跑在本机 `http://127.0.0.1:4000`，Vercel 线上函数无法访问它。要部署成可测试的线上版本，你需要二选一：

1. 把 LiteLLM 部署到一台公网可访问的机器
2. 给本机 LiteLLM 代理开一个公网隧道，再把该公网地址填进 `LITELLM_PROXY_BASE_URL`

## 当前架构原则

- 模型能力走 `config/models.json`，不在前端写死
- MongoDB 是唯一持久化后端
- 管理员引导账号只接受显式环境变量，不存在默认内置账号
- Provider 差异收敛在 `lib/gateway.js` 的配置驱动分发中，不在 UI 里做模型特判

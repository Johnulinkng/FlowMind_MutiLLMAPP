Architecture & Communication
网关接入： 使用 Caddy 作为网关。前端不直连 agent-orchestrator，所有流量由 api-gateway (3000端口) 统一接入。内部通过 NestJS TCP (4501端口) 实现底层桥接，完成高性能对话传输。
任何时候给agent写的prompt都应该更拟人化一点，能用一两句话说清楚就不要长篇大论；如果prompt要求说了一两句之后发现任务没有成功就得立刻思考是否是哪里的agent逻辑链路错误了。补充依据注意写prompt的时候要把当前功能所有的prompt上下文都看一遍，确保没有不合理的部分，有的话及时优化。
如果有哪里有问题请及时到代码里面理解整个逻辑的full image才去做修改
正式环境服务器信息：阿里云服务-新加坡（确认部署到生产环境的时候才从从main分支上拉代码走部署流程）
- 实例名称: launch-advisor-20260327
- 实例ID: i-t4nemuc0h5qy67jp5nox
SSH 连接参数
- 主机地址: 47.237.194.136 (或使用私网IP 172.28.233.146 如果在同VPC内)
- SSH 端口: 22
测试环境服务器信息：阿里云服务-新加坡（部署到生产环境之前的所有流程都走测试环境，这个情况所有默认推代码的分支使用dev，并且测试服务里走部署流程测试。注意！：除非明确要求部署到生产环境发版才部署到main同步生产环境否则一律在dev的测试环境测试和开发。若推送正式环境之后需切换回dev分支方便后续走测试环境，按照标准开发流程来）注，在明确说明发版生产环境的情况下：都从功能实现上对比上个版本的main看看都做了哪部分的功能的更新，然后编辑在ReleaseNotesModal.tsx的顶部常量里，顺手改一下CURRENT_VERSION和RELEASE_NOTES的数组的功能同步好更新内容和对应版本号
- 主机地址:	47.237.195.61
私网 IP 地址	172.28.233.147
SSH 端口	22 (默认)
密钥对地址	"C:\Users\Administrator.SC-202505251914\Downloads\flowmind.pem"（跟生产环境的一样）
用户名	root 
Agent & Intent Intelligence
去硬编码化： 严禁使用任何正则表达式或硬规则抢答。确保意图识别层以及最终回答必须 100% 由 LLM 直接判断。

DeepAgent 编排： 遵循“数据调查 -> 信息整合 -> LLM 最终生成”的路径。意图下发节点需具备高鲁棒性，LLM 自主规划决定调用哪个 Tool 访问专属库。
所有 ToolCall 规则必须置于“意图识别后”与“最终回答前”。不允许硬逻辑先行，确保系统能处理自然语言的无限种表达方式。（换句话说不要用任何正则和硬规则路由用户自然语言，全权下放llm的agent去处理）
Engineering & Coding Standards
模块化与微服务： 保持单体先行，按需提取服务。代码必须 DRY，严禁 Mock Data 或临时补丁，所有修复必须基于第一性原理。
数据存储： * MongoDB 存储核心业务数据。
DashVector (新加坡 Endpoint) 存储向量数据：https://dashscope-intl.aliyuncs.com/compatible-mode/v1。或者使用openai的embeding 模型（但注意这里的维度区别）
 所有生成的 Prompt 必须统一存放在 backend\services\agent-orchestrator\src\legal\prompts.ts。给 AI 足够的发挥空间，仅做框架性指导。

开发与文档规范
同步更新： 每次后端生成交互组件，必须同步更新根目录 frontend.md。前端开发必须严格参照此文档定义的接口与数据结构。
规范化日志流，所有服务错误需在固定日志路径可查，确保逻辑闭环。
Chinese-Laws 数据集直接存入对应库位，不再通过 RAGFlow 前端，仅保留其后端核心解析逻辑。
docker rm -f flowmind-agent-orchestrator flowmind-web && cd /root/FlowMind/deploy && docker compose up -d agent-orchestrator web 2>&1起服务改了前端的话必须加 --build 才能重新编译 Next.js
Caddy 的配置写的路由规则是转发给名叫 web 的内部容器节点（reverse_proxy web:3000）。而使用 docker-compose 启动时，它会自动把 web 注册为容器的网络别名。所以重启的时候要注意（并且修复完容器要同时挂载好对应的功能服务）
流程：本地改代码 → git push → SSH 到服务器 → git pull → docker compose （先down）up --build -d [服务名] 可以使用deploy-aliyun.yml（记得加上build）
使用docker去更新代码并且确保重启/rebuild好远程的服务更新状态，端测好，再说完成任务了
前面服务经常容易卡死你在重新启动rebuild的时候确保这个服务重启完成了。重启过程中过30秒看看是否都running了再停止监控
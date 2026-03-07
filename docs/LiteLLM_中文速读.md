# LiteLLM 中文速读

基于仓库里的这些文件整理：

- `litellm/README.md`
- `litellm/ARCHITECTURE.md`
- `litellm/litellm/proxy/README.md`
- `litellm/proxy_server_config.yaml`
- `litellm/.env.example`

目标不是逐句翻译 README，而是把 LiteLLM 最关键的底层逻辑压成一份方便开发 agent 的说明。

## 1. 一句话理解 LiteLLM

LiteLLM = `统一 LLM 调用格式的 SDK` + `可对外提供 OpenAI 兼容接口的 LLM Gateway（Proxy）`

它做的核心事有三件：

1. 把不同厂商的调用方式统一成接近 OpenAI 的接口。
2. 在内部把 OpenAI 风格请求转换成各家 provider 真正需要的参数格式。
3. 在 Proxy 模式下补上认证、路由、限流、预算、日志、虚拟 key 等治理能力。

## 2. 先建立正确心智模型

### 2.1 SDK 模式

你的 Python 代码
-> `litellm.completion()` / `litellm.acompletion()`
-> `litellm/litellm/llms/{provider}/.../transformation.py`
-> 对应模型提供商 API

### 2.2 Proxy 模式

OpenAI SDK / curl / Agent 框架
-> `litellm/litellm/proxy/proxy_server.py`
-> 认证 / 限流 / Router
-> `litellm.acompletion()`
-> `litellm/litellm/llms/{provider}/.../transformation.py`
-> 对应模型提供商 API

结论：

- `SDK` 是底座，负责统一调用和 provider 转换。
- `Proxy` 是网关层，负责把 SDK 服务化并加治理能力。
- 你如果要做 agent，最值得利用的不是“它支持很多模型”这句话，而是“它把模型选择和调用格式从 agent 代码里抽离出来”。

## 3. 仓库里最关键的文件在哪里

| 路径 | 作用 |
| --- | --- |
| `litellm/README.md` | 项目总览，说明 SDK、Proxy、A2A、MCP、支持的 endpoint |
| `litellm/ARCHITECTURE.md` | 最清楚的内部链路说明，尤其是 Proxy -> Router -> SDK -> Provider |
| `litellm/proxy_server_config.yaml` | 最重要的配置样例，基本能看懂模型映射和 key 放法 |
| `litellm/litellm/proxy/proxy_cli.py` | `litellm --config ...` / `litellm --model ...` 命令入口 |
| `litellm/litellm/proxy/proxy_server.py` | 网关主服务，OpenAI 兼容接口和管理接口都在这里挂 |
| `litellm/litellm/router.py` | 路由、负载均衡、fallback、RPM/TPM 等核心逻辑 |
| `litellm/litellm/llms/{provider}/.../transformation.py` | 各个 provider 的请求/响应转换层 |
| `litellm/.env.example` | 常见 provider 环境变量命名示例 |

## 4. API key 到底填在哪里

这是 LiteLLM 最容易混淆的地方。实际上有两类 key。

### 4.1 上游 provider 的 API key

这是你拿去访问 OpenAI / Anthropic / Gemini / Groq / Azure 等厂商的真实 key。

最常见放法：

1. 放在系统环境变量或 `.env`
2. 在 LiteLLM 配置里用 `os.environ/...` 引用

参考仓库里的 `.env.example`，常见变量名有：

```env
OPENAI_API_KEY=""
ANTHROPIC_API_KEY=""
AZURE_API_KEY=""
AZURE_API_BASE=""
AZURE_API_VERSION=""
COHERE_API_KEY=""
OR_API_KEY=""
REPLICATE_API_KEY=""
```

在 Proxy 配置里通常这样写：

```yaml
model_list:
  - model_name: fast-chat
    litellm_params:
      model: openai/gpt-4.1-mini
      api_key: os.environ/OPENAI_API_KEY

  - model_name: planner
    litellm_params:
      model: anthropic/claude-sonnet-4-20250514
      api_key: os.environ/ANTHROPIC_API_KEY
```

这里的 `api_key` 指的是“LiteLLM 代表你去调上游模型时使用的 key”。

### 4.2 你自己的网关访问 key

这是客户端访问 LiteLLM Proxy 时带的 key，不是 provider key。

最基本的做法：

```yaml
general_settings:
  master_key: os.environ/LITELLM_MASTER_KEY
```

或者直接：

```yaml
general_settings:
  master_key: sk-1234
```

这个 key 的作用是：

- 控制谁能调用你的 LiteLLM 网关
- 作为管理后台和管理 API 的主凭证
- 可进一步生成虚拟 key

### 4.3 虚拟 key

如果你不想把 `master_key` 发给所有应用或 agent，可以通过管理接口生成子 key。

仓库里的管理端点在：

- `litellm/litellm/proxy/management_endpoints/key_management_endpoints.py`

核心接口是：

- `POST /key/generate`

它可以给不同用户、团队、project、budget、模型白名单生成不同 key。  
这对多 agent、多租户、按团队隔离预算非常有用。

一句话区分：

- `litellm_params.api_key` = 上游厂商 key
- `general_settings.master_key` / `/key/generate` 产生的 key = 你网关自己的 key

## 5. 怎么启动 LiteLLM 网关

### 5.1 最快的单模型启动

适合先跑通。

```powershell
pip install "litellm[proxy]"
$env:OPENAI_API_KEY="你的_openai_key"
litellm --model gpt-4o --port 4000
```

这个模式下，你等于让 LiteLLM 直接代理一个模型。

### 5.2 用配置文件启动多模型网关

更适合正式开发。

```powershell
pip install "litellm[proxy]"
$env:OPENAI_API_KEY="你的_openai_key"
$env:ANTHROPIC_API_KEY="你的_anthropic_key"
$env:LITELLM_MASTER_KEY="sk-local-dev"
litellm --config proxy_server_config.yaml --port 4000
```

`--config` 这个参数来自：

- `litellm/litellm/proxy/proxy_cli.py`

仓库自带的 `proxy_server_config.yaml` 是最值得照着改的样例。

## 6. 客户端怎么接这个网关

### 6.1 用 OpenAI Python SDK 接

这是 LiteLLM 最重要的设计点之一：  
很多上层框架只认 OpenAI 接口，但 LiteLLM 可以把请求转到任何 provider。

```python
import openai

client = openai.OpenAI(
    api_key="sk-local-dev",
    base_url="http://127.0.0.1:4000"
)

response = client.chat.completions.create(
    model="planner",
    messages=[{"role": "user", "content": "给我一个三步计划"}]
)
```

如果你没开 `master_key`，很多本地测试示例里会把 `api_key` 写成 `"anything"`。  
如果你开了鉴权，就应该传 `master_key` 或虚拟 key。

### 6.2 用 HTTP 直接调

```bash
curl -X POST "http://127.0.0.1:4000/v1/chat/completions" \
  -H "Authorization: Bearer sk-local-dev" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "planner",
    "messages": [{"role": "user", "content": "总结一下 LiteLLM 的作用"}]
  }'
```

LiteLLM 在 README 里明确支持这些 OpenAI 风格 endpoint：

- `/chat/completions`
- `/responses`
- `/embeddings`
- `/images`
- `/audio`
- `/batches`
- `/rerank`
- `/a2a`
- `/messages`

这意味着很多 agent 框架只要支持 OpenAI 兼容 `base_url`，就能直接挂到 LiteLLM 前面。

## 7. 不同 LLM 是怎么对应起来的

这部分是对 agent 开发最重要的。

### 7.1 最重要的两个字段

在 `proxy_server_config.yaml` 里，一个模型映射的核心是：

- `model_name`
- `litellm_params.model`

它们的语义完全不同：

- `model_name` = 你暴露给客户端、agent、业务代码看到的名字
- `litellm_params.model` = 真正调用哪个 provider / 哪个底层模型

例如：

```yaml
model_list:
  - model_name: planner
    litellm_params:
      model: anthropic/claude-sonnet-4-20250514
      api_key: os.environ/ANTHROPIC_API_KEY

  - model_name: coder
    litellm_params:
      model: openai/gpt-4.1-mini
      api_key: os.environ/OPENAI_API_KEY

  - model_name: embedding
    litellm_params:
      model: openai/text-embedding-3-small
      api_key: os.environ/OPENAI_API_KEY
    model_info:
      mode: embedding
```

对 agent 来说，最好的做法是：

- 永远请求 `planner` / `coder` / `embedding`
- 不要在 agent 代码里写死 `anthropic/...` 或 `openai/...`

这样以后你替换底层模型时，不需要改 agent 代码，只改网关配置。

### 7.2 同一个 `model_name` 可以挂多个部署

`proxy_server_config.yaml` 里能看到同名 `model_name` 出现多次。  
这意味着一个“逻辑模型组”下面可以挂多个真实 deployment。

LiteLLM 的 `Router` 会根据策略做：

- 负载均衡
- fallback
- 重试
- cooldown
- RPM / TPM 控制

相关核心代码在：

- `litellm/litellm/router.py`

所以对 agent 开发来说，一个很实用的思路是：

- `planner` 背后挂 2 个 Claude 部署
- `coder` 背后挂 1 个 OpenAI + 1 个 Azure OpenAI
- 让 Router 负责可用性，而不是把 fallback 写在 agent 业务逻辑里

### 7.3 还可以做二级别名

`proxy_server_config.yaml` 里还有：

```yaml
router_settings:
  model_group_alias:
    my-special-fake-model-alias-name: fake-openai-endpoint-3
```

这表示你可以再做一层 alias，把一个外部别名映射到某个 model group。

### 7.4 支持通配路由

配置样例里还出现了：

```yaml
- model_name: "anthropic/*"
  litellm_params:
    model: "anthropic/*"
    api_key: os.environ/ANTHROPIC_API_KEY

- model_name: "*"
  litellm_params:
    model: openai/*
    api_key: os.environ/OPENAI_API_KEY
```

这类配置适合：

- 你不想一个个列模型
- 你希望客户端直接传 `anthropic/xxx`、`openai/xxx`
- 你要做“默认兜底”

但如果你是做稳定的 agent 平台，通常更建议显式定义业务别名，比如 `planner`、`reasoner`、`vision`、`embedding`。

## 8. 常见模型名写法

仓库 README 和样例配置里能直接看出 LiteLLM 常用的命名风格：

| 类型 | 常见写法 |
| --- | --- |
| OpenAI 聊天模型 | `openai/gpt-4o` |
| Anthropic 聊天模型 | `anthropic/claude-sonnet-4-20250514` |
| Gemini | `gemini/gemini-1.5-flash` |
| Groq | `groq/<model_name>` |
| Bedrock | `bedrock/<model_name>` |
| Embedding | `openai/text-embedding-3-small` |
| 文本补全 | `text-completion-openai/gpt-3.5-turbo-instruct` |
| 图像生成 | `openai/dall-e-3` |

一个简单判断法：

- `provider/model` 这种格式，大概率就是 LiteLLM 的标准模型写法
- 真正怎么转成各家 API 参数，由 `litellm/litellm/llms/{provider}/.../transformation.py` 负责

## 9. Azure / OpenAI 兼容服务这类特殊情况怎么配

有些 provider 不止要 `api_key`，还要 `api_base`、`api_version`。

比如 Azure，实际配置通常会长这样：

```yaml
model_list:
  - model_name: azure-coder
    litellm_params:
      model: azure/your-deployment-name
      api_key: os.environ/AZURE_API_KEY
      api_base: os.environ/AZURE_API_BASE
      api_version: os.environ/AZURE_API_VERSION
```

对于各种 OpenAI-compatible 服务也是同理，通常会配：

- `model`
- `api_key`
- `api_base`

仓库样例里 `fake-openai-endpoint` 一类配置，本质上就是在演示这种“自定义 OpenAI 兼容上游”的接法。

## 10. 面向 agent 开发，推荐怎样分层

推荐把职责拆成三层：

### 第 1 层：agent 代码

只关心“角色模型”：

- `planner`
- `coder`
- `critic`
- `embedding`

不要关心具体 provider。

### 第 2 层：LiteLLM Proxy

负责：

- `model_name -> 真正模型` 的映射
- fallback / retry / routing
- 统一认证
- 日志、预算、限流
- 给不同 agent 发不同虚拟 key

### 第 3 层：provider 转换层

由 LiteLLM 内部完成：

- OpenAI 格式请求 -> Anthropic / Gemini / Bedrock / Groq 等真实请求
- 不同厂商响应 -> 尽量统一成 OpenAI 风格输出

这就是 LiteLLM 对 agent 平台最有价值的地方：  
你把“模型治理”和“业务 agent 逻辑”拆开了。

## 11. 如果你要继续看源码，建议顺序

1. `litellm/ARCHITECTURE.md`
2. `litellm/proxy_server_config.yaml`
3. `litellm/litellm/proxy/proxy_server.py`
4. `litellm/litellm/router.py`
5. 你关心的 provider 对应 `litellm/litellm/llms/{provider}/.../transformation.py`

如果你接下来要做的是：

- “给现有 agent 框架接多模型网关”：先看 `proxy_server_config.yaml`
- “做统一 fallback / 负载均衡”：重点看 `router.py`
- “研究某家模型参数怎么被转换”：直接看对应 `transformation.py`
- “做团队 key / 预算 / 模型权限”：看 `litellm/litellm/proxy/management_endpoints/` 下的 key / team / user 相关代码

## 12. 最小可用配置模板

如果你只是想快速搭一个适合 agent 开发的 LiteLLM 网关，可以从这个配置开始：

```yaml
model_list:
  - model_name: planner
    litellm_params:
      model: anthropic/claude-sonnet-4-20250514
      api_key: os.environ/ANTHROPIC_API_KEY

  - model_name: coder
    litellm_params:
      model: openai/gpt-4.1-mini
      api_key: os.environ/OPENAI_API_KEY

  - model_name: embedding
    litellm_params:
      model: openai/text-embedding-3-small
      api_key: os.environ/OPENAI_API_KEY
    model_info:
      mode: embedding

router_settings:
  routing_strategy: usage-based-routing-v2

general_settings:
  master_key: os.environ/LITELLM_MASTER_KEY
```

对应调用：

```python
import openai

client = openai.OpenAI(
    api_key="sk-local-dev",
    base_url="http://127.0.0.1:4000"
)

planner_resp = client.chat.completions.create(
    model="planner",
    messages=[{"role": "user", "content": "规划一个多 agent 工作流"}]
)

coder_resp = client.chat.completions.create(
    model="coder",
    messages=[{"role": "user", "content": "写一个 Python 函数"}]
)
```

## 13. 最后压缩成三句话

1. LiteLLM SDK 负责“统一调用 + provider 转换”，Proxy 负责“网关化 + 治理”。
2. `model_name` 是你给 agent 用的逻辑名，`litellm_params.model` 才是真正的底层模型。
3. 真正适合长期开发 agent 的方式，是让 agent 只面向逻辑模型名编程，把 provider、fallback、鉴权、预算都收进 LiteLLM 网关配置里。


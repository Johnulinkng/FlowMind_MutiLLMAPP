# 大模型专利翻译调研与评估报告 (LLM Model Survey for Patent Translation)

## 1. 调研目的 (Survey Goal)
本调研旨在评估不同主流大模型在**专利说明书及权利要求书翻译**场景下的表现。专利与法律文献具有极高的严谨性，对**专业术语的准确性**、**表达的专业性**及**语义的完整度**有着严苛的要求。
通过本调研，我们将：
1. 分析当前主流模型的市场单价及运行成本。
2. 通过对照**人工撰写的标准译文 (Ground Truth)**，引入 LLM 裁判（Claude-Sonnet-4.6）对译文进行双盲多维度（术语准确性、语义完整性、专业表达、可读性）对比与打分。
3. 对比各模型的译文质量，为平台后续的翻译选型提供科学与量化的参考依据。

---

## 2. 方法与流程 (Methodology)
- **评测样本**：本申请涉及的通信领域芯片与认证设备专利文献 (`benchmarks/fixtures/translation-sample.txt`)。
- **对照答案**：人工撰写的专业对照译文 (`benchmarks/fixtures/standardanswer.txt`)。
- **评测流程**：
  1. 通过 API 中转网关接入各测试模型。
  2. 使用优化后的专家提示词，在模型不知道标准答案的前提下，让其先分析文本特征（如主要技术领域、交叉学科、专利类型），然后再输出完整的英文翻译（Chinese-to-English）。
  3. 记录各模型的首字耗时、Token 数量与实际费用。
  4. 引入 **Claude-Sonnet-4.6** 作为裁判模型（LLM-as-a-judge），采取**盲评（Anonymized Double-Blind Evaluation）**机制。裁判在只知道 `Model 1`, `Model 2` 的情况下，对照【英文标准译文】并按照以下加权标准进行评分与点评：
     - **术语准确性 (40%)**: 与标准译文对比，专业术语是否准确、规范。
     - **语义完整性 (30%)**: 与标准译文对比，是否有漏译、错译。
     - **专业表达 (20%)**: 句式和表达是否符合英文专利严谨性习惯，是否契合标准译文风格（如 wherein, said, comprising）。
     - **可读性 (10%)**: 句子是否通顺、自然。
     - **惩罚规则**: 严格的中英文混杂/未翻译汉字扣分机制。

---

## 3. 数据与评测结果 (Data & Results)

### 3.1 模型价格与运行消耗对比
下表列出了各模型每百万 Token 的单价，以及本次运行单次翻译所消耗的 Token 数与产生的实际费用：

| 模型名称 | 中转 API ID | 输入单价 ($/M) | 输出单价 ($/M) | 耗时 (ms) | 输入 Token | 输出 Token | 总 Token | 运行费用 (USD) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **dsv4** | `deepseek-v4-pro` | $0.435 | $0.870 | 44099 | 2357 | 3443 | 5800 | $0.004021 |
| **dsv4flash** | `deepseek-v4-flash` | $0.140 | $0.280 | 22620 | 2357 | 2986 | 5343 | $0.001166 |
| **gpt5.4mini(中转站)** | `gpt-5.4` | $0.750 | $4.500 | 56134 | 3076 | 2999 | 6075 | $0.015803 |
| **gemini3.5flash(中转站)** | `gemini-3.5-flash` | $1.500 | $9.000 | 56832 | 2652 | 8065 | 10717 | $0.076563 |
| **clade sonnet4.6（中转站）** | `claude-sonnet-4-6` | $3.000 | $15.000 | 60372 | 7280 | 3435 | 10715 | $0.073365 |

### 3.2 翻译质量加权评分
以下是通过 LLM-as-a-judge (Claude-Sonnet-4.6) 对各模型译文的打分与详细点评（按综合加权总分从高到低排序）：

| 排名 | 模型名称 | 术语准确性 (40%) | 语义完整性 (30%) | 专业表达 (20%) | 可读性 (10%) | 综合加权总分 |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 | **gemini3.5flash(中转站)** | 8.9 | 9.3 | 9.2 | 9.1 | **9.10** |
| 2 | **clade sonnet4.6（中转站）** | 8.8 | 9.2 | 9.0 | 9.0 | **8.98** |
| 3 | **gpt5.4mini(中转站)** | 8.2 | 8.8 | 8.5 | 8.8 | **8.50** |
| 4 | **dsv4** | 8.1 | 8.8 | 8.4 | 8.7 | **8.43** |
| 5 | **dsv4flash** | 8.0 | 8.7 | 8.3 | 8.6 | **8.33** |

#### 详细专家点评 (Expert Critiques)
##### 🌟 **gemini3.5flash(中转站)** (gemini-3.5-flash)
- **加权总分**: 9.10
- **点评**: Model_3 is among the strongest translations. It correctly uses 'sequence number' (not 'serial number'), 'network element', 'shared key', 'zero-power device', and other domain-specific terms consistently and accurately. The use of passive/inverted gerund constructions ('receiving, by a first device, a first message') is a hallmark of formal patent claim drafting and matches the standard's style closely. The 'associated with' vs. 'related to' variation for '相关' is used appropriately and consistently. Apparatus claims use 'comprising' and 'configured to' correctly. The chip, computer-readable storage medium, and computer program claims are accurately rendered. The figure descriptions are complete and well-formatted. One minor note: the first processing unit description in the first device apparatus claim retains a slightly awkward construction ('wherein in a case where the first authentication information and the second authentication information are identical, the first device calculates...') — this is a faithful rendering of the source's structural ambiguity. No Chinese characters or mixed-language issues. This is a very high-quality translation.

##### 🌟 **clade sonnet4.6（中转站）** (claude-sonnet-4-6)
- **加权总分**: 8.98
- **点评**: Model_1 produces a high-quality translation that closely aligns with the standard. Key terminology is handled well: 'encrypted sequence number', 'shared key', 'zero-power device', 'first random number', 'authentication information', 'network element' are all accurate and consistent. The use of 'compute' instead of 'calculate' is a minor stylistic divergence from the standard (which uses 'calculate' throughout), but both are acceptable in patent contexts. The gerund-based claim structure ('a first device receiving...') mirrors the Chinese source and the standard translation. The apparatus claims are well-structured with 'configured to' language. One minor issue: in the first processing unit description for the first device apparatus claim, the standard says 'calculate second authentication information based on a shared key, the encrypted sequence number, and the first authentication information' — Model_1 correctly renders this as 'the first random number' (matching the source), which is actually more accurate than the standard. The 'Summary of the Invention' heading is used instead of the standard's 'SUMMARY', and 'Brief Description of the Drawings' vs. 'BRIEF DESCRIPTION OF THE DRAWINGS' — these are minor formatting differences. No Chinese characters or mixed-language issues detected. Overall, this is a very strong translation with excellent completeness and professional patent language.

##### 🌟 **gpt5.4mini(中转站)** (gpt-5.4)
- **加权总分**: 8.50
- **点评**: Model_2 is a competent translation with good overall quality. A notable terminology divergence is the consistent use of 'serial number' instead of 'sequence number' for '序列号'. In telecommunications and authentication protocol contexts (e.g., 3GPP standards), 'sequence number' is the standard term, and the reference translation uses 'sequence number'. This is a meaningful terminology error that affects accuracy. The term 'apparatus' is used in the title and some headings but 'device' is used in the body — this inconsistency is minor. The claim language is generally well-formed with appropriate 'wherein', 'configured to', and 'including' usage. The 'key hierarchy' translation for '密钥分层结构' is acceptable and matches the standard. The summary paragraph is well-rendered. No Chinese characters or mixed-language issues detected. The translation is complete with no significant omissions. The use of 'including' rather than 'comprising' is a minor stylistic difference from the standard but acceptable.

##### 🌟 **dsv4** (deepseek-v4-pro)
- **加权总分**: 8.43
- **点评**: Model_5 is a competent translation with the same recurring terminology issue as Models 2 and 4: 'serial number' is used throughout instead of 'sequence number' for '序列号'. This is a notable error in the telecommunications authentication domain. The inverted gerund construction ('receiving, by a first device...') is used consistently and matches formal patent claim style. The use of 'including' rather than 'comprising' is a minor stylistic divergence from the standard. The 'associated with' / 'related to' usage for '相关' is handled reasonably. The chip, storage medium, and computer program claims are well-rendered. The figure list is complete and accurate. The summary paragraph correctly captures the key technical contribution. The phrase 'when the verification of the first authentication information is passed' is slightly awkward compared to the standard's 'If verification of the first authentication information succeeds' — a minor readability issue. No Chinese characters or mixed-language issues detected. Overall a good translation, with the 'serial number' terminology error being the main weakness.

##### 🌟 **dsv4flash** (deepseek-v4-flash)
- **加权总分**: 8.33
- **点评**: Model_4 is a solid translation but shares the same terminology issue as Model_2: consistent use of 'serial number' instead of 'sequence number' for '序列号'. This is a significant terminology error in the telecommunications/authentication context where 'sequence number' (SQN) is the standard 3GPP term. The claim structure uses 'comprising' and 'configured to' appropriately. The gerund-based claim format ('a first device receiving...') is used consistently. The figure descriptions are complete and accurate. The summary paragraph is well-translated. The use of 'call and execute' for '调用并运行' is slightly less standard than 'invoke and execute' used in the reference, but acceptable. No Chinese characters or mixed-language issues detected. The translation is generally complete with no significant omissions. The heading 'Summary' without 'of the Invention' matches the standard. Overall a good translation, penalized primarily for the 'serial number' terminology error.

---

## 4. 译文并排直观对比 (Side-by-Side Comparison)

为了方便直观对比，以下展示了中文原文、人工标准译文与各个模型的完整翻译输出：

### 🇨🇳 中文原文 (Original Chinese Text)
```text
认证方法和设备
技术领域
本申请涉及通信领域，更具体地，涉及一种认证方法、设备、计算机可读存储介质、计算机程序产品以及计算机程序。
背景技术
在相关技术中的认证过程，所使用的计算函数复杂度较高，且密钥架构较复杂。然而，一些设备，例如零功耗设备的计算处理能力有限，其执行认证协议的运行时间较长，功耗较大，若使用与相关技术中相同的认证过程，会使得零功耗设备的可用性较差，比如可能出现在零功耗设备的能量耗尽前仍未完成通信任务等情况。因此，如何能够使得零功耗设备实现认证的同时，满足低能耗和低延迟需求，是需要解决的技术问题。
发明内容
本申请实施例提供认证方法和设备，能够实现零功耗设备的认证。
本申请实施例提供一种认证方法，包括：
第一设备接收第一消息，其中，所述第一消息中包含加密的序列号、第一随机数和第一认证信息； 
所述第一设备基于共享密钥、所述加密的序列号和所述第一随机数，计算第二认证信息；
在所述第一认证信息和所述第二认证信息相同的情况下，所述第一设备基于第一密钥计算第三认证信息，其中，所述第一密钥与所述共享密钥相关； 
所述第一设备发送第二消息，所述第二消息携带所述第三认证信息。
本申请实施例还提供一种认证方法，包括：
第一网元发送第一消息，所述第一消息携带加密的序列号、第一随机数和第一认证信息，其中，所述第一随机数和所述加密的序列号用于第一设备基于共享密钥计算第二认证信息；
所述第一网元接收第二消息，所述第二消息携带第三认证信息，所述第三认证信息为所述第一设备在所述第二认证信息与所述第一认证信息相同的情况下基于第一密钥计算的，所述第一密钥与所述共享密钥相关。
本申请实施例还提供一种认证方法，包括：
第二设备向第一设备发送第一消息，所述第一消息携带加密的序列号、第一随机数和第一认证信息，其中，所述第一随机数和所述加密的序列号用于第一设备基于共享密钥计算第二认证信息；
所述第二设备将来自所述第一设备的第二消息发送至第一网元，所述第二消息携带第三认证信息，所述第三认证信息为所述第一设备在所述第二认证信息与所述第一认证信息相同的情况下基于第一密钥计算的，所述第一密钥与所述共享密钥相关。
本申请实施例还提供一种认证方法，包括：
第二网元发送第八消息，其中，所述第八消息携带所述加密的序列号、所述第一随机数和第四密钥。
本申请实施例提供一种认证方法，包括：
第一设备基于第一密钥计算第三认证信息，其中，所述第一密钥与共享密钥相关； 
所述第一设备发送第二消息，所述第二消息携带所述第三认证信息。
本申请实施例还提供一种认证方法，包括：
第一网元接收第二消息，所述第二消息携带第三认证信息，所述第三认证信息为所述第一设备基于第一密钥计算的，所述第一密钥与所述共享密钥相关。
本申请实施例还提供一种认证方法，包括：
第二设备将来自第一设备的第二消息发送至第一网元，所述第二消息携带第三认证信息，所述第三认证信息为所述第一设备基于第一密钥计算的，所述第一密钥与所述共享密钥相关。
本申请实施例还提供一种认证方法，包括：
第二网元接收来自第一网元的第六消息，所述第六消息携带第三认证信息，所述第三认证信息为所述第一设备基于第一密钥计算的，所述第一密钥与所述共享密钥相关；
所述第二网元基于第三密钥，计算第五认证信息，其中，所述第三密钥与所述共享密钥相关；
所述第二网元基于所述第五认证信息对所述第三认证信息进行验证，得到第一认证结果；
所述第二网元向所述第一网元发送第七消息，所述第七消息携带所述第一认证结果。
本申请实施例还提供一种第一设备，包括：
第一通信单元，用于接收第一消息，其中，所述第一消息中包含加密的序列号、第一随机数和第一认证信息；发送第二消息，所述第二消息携带所述第三认证信息； 
第一处理单元，用于基于共享密钥、所述加密的序列号和所述第一随机数，计算第二认证信息；在所述第一认证信息和所述第二认证信息相同的情况下，所述第一设备基于第一密钥计算第三认证信息，其中，所述第一密钥与所述共享密钥相关。
本申请实施例还提供一种第一网元，包括：
第二处理单元，用于基于第三密钥和第一参数，计算第五认证信息，其中，所述第三密钥与所述共享密钥相关；基于所述第五认证信息对所述第三认证信息进行验证。
本申请实施例还提供一种第二设备，包括：
第三通信单元，用于向第一设备发送第一消息，所述第一消息携带加密的序列号、第一随机数和第一认证信息，其中，所述第一随机数和所述加密的序列号用于第一设备基于共享密钥计算第二认证信息；将来自所述第一设备的第二消息发送至第一网元，所述第二消息携带第三认证信息，所述第三认证信息为所述第一设备在所述第二认证信息与所述第一认证信息相同的情况下基于第一密钥计算的，所述第一密钥与所述共享密钥相关。
本申请实施例还提供一种第二网元，包括：
第四通信单元，用于发送第八消息，其中，所述第八消息携带所述加密的序列号、所述第一随机数和第四密钥。
本申请实施例还提供一种第一设备，包括：处理器、与处理器通信的存储器，存储器用于存储指令，当指令被所述处理器执行时，所述指令使所述第一设备执行上述方法。
本申请实施例还提供一种第一设备，包括：
第一处理单元，用于基于第一密钥计算第三认证信息，其中，所述第一密钥与共享密钥相关； 
第一通信单元，用于发送第二消息，所述第二消息携带所述第三认证信息。
本申请实施例还提供一种第一网元，包括：
第二通信单元，用于接收第二消息，所述第二消息携带第三认证信息，所述第三认证信息为所述第一设备基于第一密钥计算的，所述第一密钥与所述共享密钥相关。
本申请实施例还提供一种第二设备，包括：
第三通信单元，用于将来自第一设备的第二消息发送至第一网元，所述第二消息携带第三认证信息，所述第三认证信息为所述第一设备基于第一密钥计算的，所述第一密钥与所述共享密钥相关。
本申请实施例还提供一种第二网元，包括：
第四通信单元，用于接收来自第一网元的第六消息，所述第六消息携带第三认证信息，所述第三认证信息为所述第一设备基于第一密钥计算的，所述第一密钥与所述共享密钥相关；向所述第一网元发送第七消息，所述第七消息携带所述第一认证结果
第四处理单元，用于基于第三密钥，计算第五认证信息，其中，所述第三密钥与所述共享密钥相关；基于所述第五认证信息对所述第三认证信息进行验证，得到第一认证结果。
本申请实施例还提供一种第一设备，包括：处理器、与处理器通信的存储器，存储器用于存储指令，当指令被所述处理器执行时，所述指令使所述第一设备执行上述方法。
本申请实施例还提供一种第一网元，包括：处理器、与处理器通信的存储器，存储器用于存储指令，当指令被所述处理器执行时，所述指令使所述第一网元执行上述方法。
本申请实施例还提供一种第二设备，包括：处理器、与处理器通信的存储器，存储器用于存储指令，当指令被所述处理器执行时，所述指令使所述第二设备执行上述方法。
本申请实施例还提供一种第二网元，包括：处理器、与处理器通信的存储器，存储器用于存储指令，当指令被处理器执行时，所述指令使所述第二网元执行上述方法。。
本申请实施例还提供一种芯片，包括：处理器，用于从存储器中调用并运行计算机程序，使得安装有所述芯片的设备执行如本申请实施例任一所述的方法。
本申请实施例还提供一种计算机可读存储介质，用于存储计算机程序，计算机程序使得计算机执行如本申请实施例任一所述的方法。
本申请实施例还提供一种计算机程序产品，包括计算机程序指令，该计算机程序指令使得计算机执行如本申请实施例任一所述的方法。
本申请实施例还提供一种计算机程序，计算机程序使得计算机执行如本申请实施例任一所述的方法。
本申请实施例提出的认证方法，第一设备通过接收携带加密的序列号、第一随机数、第一认证信息的第一消息后，结合共享密钥实现对其中的第一认证信息进行验证，并在对第一认证信息验证通过的情况下，向网络侧发送第三认证信息。这样，第一设备能够采用较少的信令交互以及较少的计算就能够实现认证，在满足安全性要求的同时，降低了能耗并减少延迟，尤其适用于资源受限的设备。
附图说明
图1是本申请实施例的应用场景的示意图。
图2是根据本申请一实施例的一种认证方法的示意性流程图。
图3是根据本申请另一实施例的一种认证方法的示意性流程图。
图4是根据本申请另一实施例的一种认证方法的示意性流程图。
图5是根据本申请另一实施例的一种认证方法的示意性流程图。
图6是根据本申请一实施例的一种加密/解密的示意性流程图。
图7是根据本申请一实施例的一种认证方法的实现流程图。
图8是根据本申请一实施例的的一种密钥分层结构示意图。
图9是根据本申请的另一实施例的一种密钥分层结构示意图。
图10是根据本申请的另一实施例的一种认证方法的实现流程图。
图11是根据本申请的另一实施例的一种认证方法的实现流程图。
图12是根据本申请的另一实施例的一种认证方法的实现流程图。
图13是根据本申请的另一实施例的一种认证方法的实现流程图。
图14是根据本申请另一种密钥分层结构示意图。
图15是根据本申请一实施例的一种认证方法的示意性流程图。
图16是根据本申请另一实施例的一种认证方法的示意性流程图。
图17是根据本申请另一实施例的一种认证方法的示意性流程图。
图18是根据本申请另一实施例的一种认证方法的示意性流程图。
图19是根据本申请实施例的第一设备的结构示意图。
图20是根据本申请实施例的第一网元的结构示意图。
图21是根据本申请实施例的第二设备的结构示意图。
图22是根据本申请实施例的第二网元的结构示意图。
图23是根据本申请实施例的通信设备1900示意性结构图。
图24是根据本申请实施例的芯片2000的示意性结构图。

```

### 🇺🇸 英文标准译文 (Ground Truth / Standard Answer)
```text
AUTHENTICATION METHOD AND DEVICE
TECHNICAL FIELD
[0001]	This disclosure relates to the field of communication, and more particularly, to an authentication method, a device, a computer-readable storage medium, a computer program product, and a computer program.
BACKGROUND
[0002]	In an authentication procedure in the related art, a computational function applied has high complexity, and a key architecture is relatively complex. However, some devices, such as a zero-power device, have limited computing and processing capabilities, long running time for implementing an authentication protocol, and high power consumption. If the same authentication procedure as that in related art is applied, the usability of the zero-power device will be poor. For example, a communication task may not yet be completed before energy of the zero-power device is exhausted. Therefore, how to enable a zero-power device to satisfy requirements of low energy consumption and low delay while implementing authentication is a technical problem to be solved.
SUMMARY
[0003]	Embodiments of the disclosure provide an authentication method and a device, which can achieve authentication of a zero-power device.
[0004]	Embodiments of the disclosure provide an authentication method. The method includes the following. A first device receives a first message, where the first message contains an encrypted sequence number, a first random number, and first authentication information. The first device calculates second authentication information based on a shared key, the encrypted sequence number, and the first random number. If the first authentication information is identical to the second authentication information, the first device calculates third authentication information based on a first key, where the first key is related to the shared key. The first device sends a second message, where the second message carries the third authentication information.
[0005]	Embodiments of the disclosure further provide an authentication method. The method includes the following. A first network element sends a first message, where the first message carries an encrypted sequence number, a first random number, and first authentication information, and the first random number and the encrypted sequence number are used for a first device to calculate second authentication information based on a shared key. The first network element receives a second message, where the second message carries third authentication information, the third authentication information is calculated by the first device based on a first key if the second authentication information is identical to the first authentication information, and the first key is associated with the shared key.
[0006]	Embodiments of the disclosure further provide an authentication method. The method includes the following. A second device sends a first message to a first device, where the first message carries an encrypted sequence number, a first random number, and first authentication information, and the first random number and the encrypted sequence number are used for the first device to calculate second authentication information based on a shared key. The second device sends to a first network element a second message from the first device, where the second message carries third authentication information, the third authentication information is calculated by the first device based on a first key if the second authentication information is identical to the first authentication information, and the first key is associated with the shared key.
[0007]	Embodiments of the disclosure further provide an authentication method. The method includes the following. A second network element sends an eighth message, where the eighth message carries an encrypted sequence number, a first random number, and a fourth key.
[0008]	Embodiments of the disclosure provide an authentication method. The method includes the following. A first device calculates third authentication information based on a first key, where the first key is related to a shared key. The first device sends a second message, where the second message carries the third authentication information.
[0009]	Embodiments of the disclosure further provide an authentication method. The method includes the following. A first network element receives a second message, where the second message carries third authentication information, the third authentication information is calculated by a first device based on a first key, the first key is related to a shared key.
[0010]	Embodiments of the disclosure further provide an authentication method. The method includes the following. A second device sends to a first network element a second message from a first device, where the second message carries third authentication information, the third authentication information is calculated by the first device based on a first key, and the first key is related to a shared key.
[0011]	Embodiments of the disclosure further provide an authentication method. The method includes the following. A second network element receives a sixth message from a first network element, where the sixth message carries third authentication information, the third authentication information is calculated by a first device based on a first key, and the first key is related to a shared key. The second network element calculates fifth authentication information based on a third key, where the third key is related to the shared key. The second network element verifies the third authentication information based on the fifth authentication information to obtain a first authentication result. The second network element sends a seventh message to the first network element, where the seventh message carries the first authentication result.
[0012]	Embodiments of the disclosure further provide a first device. The first device includes a first communication unit and a first processing unit. The first communication unit is configured to: receive a first message, where the first message contains an encrypted sequence number, a first random number, and first authentication information; and send a second message, where the second message carries third authentication information. The first processing unit is configured to: calculate second authentication information based on a shared key, the encrypted sequence number, and the first authentication information; and is configured for the first device to calculate the third authentication information based on a first key if the first authentication information is identical to the second authentication information, where the first key is related to the shared key.
[0013]	Embodiments of the disclosure further provide a first network element. The first network element includes a second processing unit. The second processing unit is configured to: calculate fifth authentication information based on a third key and a first parameter, where the third key is related to a shared key; and verify the third authentication information based on the fifth authentication information.
[0014]	Embodiments of the disclosure further provide a second device. The second device includes a third communication unit. The third communication unit is configured to: send a first message to a first device, where the first message carries an encrypted sequence number, a first random number, and first authentication information, and the first random number and the encrypted sequence number are used for the first device to calculate second authentication information based on a shared key; and send to a first network element a second message from the first device, where the second message carries third authentication information, the third authentication information is calculated by the first device based on a first key when the second authentication information is identical to the first authentication information, and the first key is associated with the shared key.
[0015]	Embodiments of the disclosure further provide a second network element. The second network element includes a fourth communication unit. The fourth communication unit is configured to: send an eighth message, where the eighth message carries an encrypted sequence number, a first random number, and a fourth key.
[0016]	Embodiments of the disclosure further provide a first device. The first device includes a processor and a memory in communication with the processor. The memory is configured to store instructions. The instructions, when executed by the processor, are operable with the first device to perform the method described above.
[0017]	Embodiments of the disclosure further provide a first device. The first device includes a first processing unit and a first communication unit. The first processing unit is configured to calculate third authentication information based on a first key, where the first key is related to a shared key. The first communication unit is configured to: send a second message, where the second message carries the third authentication information.
[0018]	Embodiments of the disclosure further provide a first network element. The first network element includes a second communication unit. The second communication unit is configured to receive a second message, where the second message carries third authentication information, the third authentication information is calculated by a first device based on a first key, the first key is related to a shared key.
[0019]	Embodiments of the disclosure further provide a second device. The second device includes a third communication unit. The third communication unit is configured to: send to a first network element a second message from a first device, where the second message carries third authentication information, the third authentication information is calculated by the first device based on a first key, and the first key is related to a shared key.
[0020]	Embodiments of the disclosure further provide a second network element. The second network element includes a fourth communication unit and a fourth processing unit. The fourth communication unit is configured to: receive a sixth message from a first network element, where the sixth message carries third authentication information, the third authentication information is calculated by a first device based on a first key, and the first key is related to a shared key; send a seventh message to the first network element, where the seventh message carries a first authentication result. The fourth processing unit is configured to: calculate fifth authentication information based on a third key, where the third key is related to the shared key; and verify the third authentication information based on the fifth authentication information to obtain a first authentication result.
[0021]	Embodiments of the disclosure further provide a first device. The first device includes a processor and a memory in communication with the processor. The memory is configured to store instructions. The instructions, when executed by the processor, cause the first device to perform the method described above.
[0022]	Embodiments of the disclosure further provide a first network element. The first network element includes a processor and a memory in communication with the processor. The memory is configured to store instructions. The instructions, when executed by the processor, cause the first network element to perform the method described above.
[0023]	Embodiments of the disclosure further provide a second device. The second device includes a processor and a memory in communication with the processor. The memory is configured to store instructions. The instructions, when executed by the processor, cause the second device to perform the method described above.
[0024]	Embodiments of the disclosure further provide a second network element. The second network element includes a processor and a memory in communication with the processor. The memory is configured to store instructions. The instructions, when executed by the processor, cause the second network element to perform the method described above.
[0025]	Embodiments of the disclosure further provide a chip. The chip includes a processor. The processor is configured to invoke and execute computer programs from a memory, to cause a device equipped with the chip to perform any of the methods described in embodiments of the disclosure.
[0026]	Embodiments of the disclosure further provide a computer-readable storage medium. The computer-readable storage medium is configured to store computer programs. The computer programs are operable with a computer to perform any of the methods described in embodiments of the disclosure.
[0027]	Embodiments of the disclosure further provide a computer program product. The computer program product includes computer program instructions. The computer program instructions are operable with a computer to perform any of the methods described in embodiments of the disclosure.
[0028]	Embodiments of the disclosure further provide a computer program. The computer program is operable with a computer to perform any of the methods described in embodiments of the disclosure.
[0029]	According to the authentication method provided in embodiments of the disclosure, the first device receives the first message carrying the encrypted sequence number, the first random number, and the first authentication information, and then verify the first authentication information based on a shared key. If verification of the first authentication information succeeds, the first device sends the third authentication information to a network side. In this way, the first device can realize authentication with less signaling exchange and less computation, which is possible to reduce power consumption and reduce delay while satisfying security requirements. The method is applicable especially for a device which is resource-constrained.
BRIEF DESCRIPTION OF THE DRAWINGS
[0030]	FIG. 1 is a schematic diagram illustrating an application scenario according to embodiments of the disclosure.
[0031]	FIG. 2 is a schematic flowchart of an authentication method according to an embodiment of the disclosure.
[0032]	FIG. 3 is a schematic flowchart of an authentication method according to another embodiment of the disclosure.
[0033]	FIG. 4 is a schematic flowchart of an authentication method according to another embodiment of the disclosure.
[0034]	FIG. 5 is a schematic flowchart of an authentication method according to another embodiment of the disclosure.
[0035]	FIG. 6 is a schematic flowchart illustrating encryption/decryption according to an embodiment of the disclosure.
[0036]	FIG. 7 is a flowchart illustrating implementation of an authentication method according to an embodiment of the disclosure.
[0037]	FIG. 8 is a schematic structural diagram illustrating a key hierarchy according to an embodiment of the disclosure.
[0038]	FIG. 9 is a schematic structural diagram illustrating a key hierarchy according to another embodiment of the disclosure.
[0039]	FIG. 10 is a flowchart illustrating implementation of an authentication method according to another embodiment of the disclosure.
[0040]	FIG. 11 is a flowchart illustrating implementation of an authentication method according to another embodiment of the disclosure.
[0041]	FIG. 12 is a flowchart illustrating implementation of an authentication method according to another embodiment of the disclosure.
[0042]	FIG. 13 is a flowchart illustrating implementation of an authentication method according to another embodiment of the disclosure.
[0043]	FIG. 14 is a schematic structural diagram illustrating another key hierarchy according to the disclosure.
[0044]	FIG. 15 is a schematic flowchart of an authentication method according to an embodiment of the disclosure.
[0045]	FIG. 16 is a schematic flowchart of an authentication method according to another embodiment of the disclosure.
[0046]	FIG. 17 is a schematic flowchart of an authentication method according to another embodiment of the disclosure.
[0047]	FIG. 18 is a schematic flowchart of an authentication method according to another embodiment of the disclosure.
[0048]	FIG. 19 is a structural diagram of a first device according to embodiments of the disclosure.
[0049]	FIG. 20 is a structural diagram of a first network element according to embodiments of the disclosure.
[0050]	FIG. 21 is a structural diagram of a second device according to embodiments of the disclosure.
[0051]	FIG. 22 is a structural diagram of a second network element according to embodiments of the disclosure.
[0052]	FIG. 23 is a schematic structural diagram of a communication device 1900 according to embodiments of the disclosure.
[0053]	FIG. 24 is a schematic structural diagram of a chip 2000 according to embodiments of the disclosure.


```

### 🇺🇸 dsv4 翻译 (`deepseek-v4-pro`)
```text
### Text Feature Analysis
- **Primary Technical Field**: Communications, specifically authentication protocols for resource-constrained devices such as zero-power devices. The core subject matter relates to lightweight authentication mechanisms in wireless communication systems (e.g., 5G or beyond, IoT).
- **Secondary Technical Fields**: Cryptography (key management, authentication token computation), low-power device design, and network security. Cross-disciplinary aspects include computer science (security protocols) and electronic engineering (zero-power device constraints).
- **Patent Type**: Invention Patent (utility patent), as it claims methods, devices, computer-readable storage media, computer program products, and computer programs.

---

### English Translation

**AUTHENTICATION METHOD AND DEVICE**

**TECHNICAL FIELD**
The present application relates to the field of communications, and more particularly, to an authentication method, a device, a computer-readable storage medium, a computer program product, and a computer program.

**BACKGROUND**
In authentication processes in the related art, the computational functions used have relatively high complexity, and the key architecture is relatively complicated. However, some devices, for example, zero-power devices, have limited computational processing capabilities, and their execution of authentication protocols takes a long time and consumes relatively large power. If the same authentication process as in the related art is used, the usability of the zero-power device will be poor, for example, a situation may occur where a communication task is not completed before the energy of the zero-power device is exhausted. Therefore, how to enable a zero-power device to achieve authentication while meeting low energy consumption and low latency requirements is a technical problem that needs to be solved.

**SUMMARY**
Embodiments of the present application provide an authentication method and device, which can achieve authentication of a zero-power device.

An embodiment of the present application provides an authentication method, including:
receiving, by a first device, a first message, wherein the first message includes an encrypted serial number, a first random number, and first authentication information;
calculating, by the first device, second authentication information based on a shared key, the encrypted serial number, and the first random number;
in a case where the first authentication information and the second authentication information are the same, calculating, by the first device, third authentication information based on a first key, wherein the first key is related to the shared key; and
sending, by the first device, a second message, the second message carrying the third authentication information.

An embodiment of the present application further provides an authentication method, including:
sending, by a first network element, a first message, the first message carrying an encrypted serial number, a first random number, and first authentication information, wherein the first random number and the encrypted serial number are used for a first device to calculate second authentication information based on a shared key; and
receiving, by the first network element, a second message, the second message carrying third authentication information, the third authentication information being calculated by the first device based on a first key in a case where the second authentication information is the same as the first authentication information, and the first key being related to the shared key.

An embodiment of the present application further provides an authentication method, including:
sending, by a second device, a first message to a first device, the first message carrying an encrypted serial number, a first random number, and first authentication information, wherein the first random number and the encrypted serial number are used for the first device to calculate second authentication information based on a shared key; and
sending, by the second device, a second message from the first device to a first network element, the second message carrying third authentication information, the third authentication information being calculated by the first device based on a first key in a case where the second authentication information is the same as the first authentication information, and the first key being related to the shared key.

An embodiment of the present application further provides an authentication method, including:
sending, by a second network element, an eighth message, wherein the eighth message carries the encrypted serial number, the first random number, and a fourth key.

An embodiment of the present application provides an authentication method, including:
calculating, by a first device, third authentication information based on a first key, wherein the first key is related to a shared key; and
sending, by the first device, a second message, the second message carrying the third authentication information.

An embodiment of the present application further provides an authentication method, including:
receiving, by a first network element, a second message, the second message carrying third authentication information, the third authentication information being calculated by a first device based on a first key, and the first key being related to a shared key.

An embodiment of the present application further provides an authentication method, including:
sending, by a second device, a second message from a first device to a first network element, the second message carrying third authentication information, the third authentication information being calculated by the first device based on a first key, and the first key being related to a shared key.

An embodiment of the present application further provides an authentication method, including:
receiving, by a second network element, a sixth message from a first network element, the sixth message carrying third authentication information, the third authentication information being calculated by a first device based on a first key, and the first key being related to a shared key;
calculating, by the second network element, fifth authentication information based on a third key, wherein the third key is related to the shared key;
verifying, by the second network element, the third authentication information based on the fifth authentication information to obtain a first authentication result; and
sending, by the second network element, a seventh message to the first network element, the seventh message carrying the first authentication result.

An embodiment of the present application further provides a first device, including:
a first communication unit, configured to receive a first message, wherein the first message includes an encrypted serial number, a first random number, and first authentication information; and send a second message, the second message carrying third authentication information; and
a first processing unit, configured to calculate second authentication information based on a shared key, the encrypted serial number, and the first random number; and in a case where the first authentication information and the second authentication information are the same, calculate, by the first device, third authentication information based on a first key, wherein the first key is related to the shared key.

An embodiment of the present application further provides a first network element, including:
a second processing unit, configured to calculate fifth authentication information based on a third key and a first parameter, wherein the third key is related to a shared key; and verify third authentication information based on the fifth authentication information.

An embodiment of the present application further provides a second device, including:
a third communication unit, configured to send a first message to a first device, the first message carrying an encrypted serial number, a first random number, and first authentication information, wherein the first random number and the encrypted serial number are used for the first device to calculate second authentication information based on a shared key; and send a second message from the first device to a first network element, the second message carrying third authentication information, the third authentication information being calculated by the first device based on a first key in a case where the second authentication information is the same as the first authentication information, and the first key being related to the shared key.

An embodiment of the present application further provides a second network element, including:
a fourth communication unit, configured to send an eighth message, wherein the eighth message carries the encrypted serial number, the first random number, and a fourth key.

An embodiment of the present application further provides a first device, including: a processor, and a memory in communication with the processor, the memory being configured to store instructions, and when the instructions are executed by the processor, the instructions cause the first device to perform the above method.

An embodiment of the present application further provides a first device, including:
a first processing unit, configured to calculate third authentication information based on a first key, wherein the first key is related to a shared key; and
a first communication unit, configured to send a second message, the second message carrying the third authentication information.

An embodiment of the present application further provides a first network element, including:
a second communication unit, configured to receive a second message, the second message carrying third authentication information, the third authentication information being calculated by a first device based on a first key, and the first key being related to a shared key.

An embodiment of the present application further provides a second device, including:
a third communication unit, configured to send a second message from a first device to a first network element, the second message carrying third authentication information, the third authentication information being calculated by the first device based on a first key, and the first key being related to a shared key.

An embodiment of the present application further provides a second network element, including:
a fourth communication unit, configured to receive a sixth message from a first network element, the sixth message carrying third authentication information, the third authentication information being calculated by a first device based on a first key, and the first key being related to a shared key; and send a seventh message to the first network element, the seventh message carrying a first authentication result; and
a fourth processing unit, configured to calculate fifth authentication information based on a third key, wherein the third key is related to the shared key; and verify the third authentication information based on the fifth authentication information to obtain the first authentication result.

An embodiment of the present application further provides a first device, including: a processor, and a memory in communication with the processor, the memory being configured to store instructions, and when the instructions are executed by the processor, the instructions cause the first device to perform the above method.

An embodiment of the present application further provides a first network element, including: a processor, and a memory in communication with the processor, the memory being configured to store instructions, and when the instructions are executed by the processor, the instructions cause the first network element to perform the above method.

An embodiment of the present application further provides a second device, including: a processor, and a memory in communication with the processor, the memory being configured to store instructions, and when the instructions are executed by the processor, the instructions cause the second device to perform the above method.

An embodiment of the present application further provides a second network element, including: a processor, and a memory in communication with the processor, the memory being configured to store instructions, and when the instructions are executed by the processor, the instructions cause the second network element to perform the above method.

An embodiment of the present application further provides a chip, including: a processor, configured to call and run a computer program from a memory, so that a device installed with the chip performs the method according to any one of the embodiments of the present application.

An embodiment of the present application further provides a computer-readable storage medium, configured to store a computer program, the computer program causing a computer to perform the method according to any one of the embodiments of the present application.

An embodiment of the present application further provides a computer program product, including computer program instructions, the computer program instructions causing a computer to perform the method according to any one of the embodiments of the present application.

An embodiment of the present application further provides a computer program, the computer program causing a computer to perform the method according to any one of the embodiments of the present application.

In the authentication method proposed in the embodiments of the present application, after receiving a first message carrying an encrypted serial number, a first random number, and first authentication information, a first device verifies the first authentication information therein in combination with a shared key, and sends third authentication information to a network side when the verification of the first authentication information is passed. In this way, the first device can achieve authentication with less signaling interaction and less computation, which reduces energy consumption and latency while meeting security requirements, and is particularly suitable for resource-constrained devices.

**BRIEF DESCRIPTION OF THE DRAWINGS**
FIG. 1 is a schematic diagram of an application scenario of an embodiment of the present application.
FIG. 2 is a schematic flowchart of an authentication method according to an embodiment of the present application.
FIG. 3 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 4 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 5 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 6 is a schematic flowchart of encryption/decryption according to an embodiment of the present application.
FIG. 7 is an implementation flowchart of an authentication method according to an embodiment of the present application.
FIG. 8 is a schematic diagram of a key hierarchy according to an embodiment of the present application.
FIG. 9 is a schematic diagram of a key hierarchy according to another embodiment of the present application.
FIG. 10 is an implementation flowchart of an authentication method according to another embodiment of the present application.
FIG. 11 is an implementation flowchart of an authentication method according to another embodiment of the present application.
FIG. 12 is an implementation flowchart of an authentication method according to another embodiment of the present application.
FIG. 13 is an implementation flowchart of an authentication method according to another embodiment of the present application.
FIG. 14 is a schematic diagram of another key hierarchy according to the present application.
FIG. 15 is a schematic flowchart of an authentication method according to an embodiment of the present application.
FIG. 16 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 17 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 18 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 19 is a schematic structural diagram of a first device according to an embodiment of the present application.
FIG. 20 is a schematic structural diagram of a first network element according to an embodiment of the present application.
FIG. 21 is a schematic structural diagram of a second device according to an embodiment of the present application.
FIG. 22 is a schematic structural diagram of a second network element according to an embodiment of the present application.
FIG. 23 is a schematic structural diagram of a communication device 1900 according to an embodiment of the present application.
FIG. 24 is a schematic structural diagram of a chip 2000 according to an embodiment of the present application.
```

### 🇺🇸 dsv4flash 翻译 (`deepseek-v4-flash`)
```text
**Text Feature Analysis**  
- **Primary Technical Field**: Communication, specifically authentication methods and devices for resource-constrained devices (e.g., zero-power devices).  
- **Secondary Technical Fields**: Cryptography (key management, encryption/decryption), low-power communication protocols, computer security.  
- **Patent Type**: Invention patent (发明专利).  

**English Translation**  

**Authentication Method and Device**  

**Technical Field**  
The present application relates to the field of communication, and more particularly, to an authentication method, device, computer-readable storage medium, computer program product, and computer program.  

**Background**  
In authentication processes of related art, the computational functions used are of high complexity, and the key architecture is relatively complex. However, some devices, such as zero-power devices, have limited computational processing capabilities, resulting in longer execution times for authentication protocols and higher power consumption. If the same authentication process as in the related art is used, the usability of zero-power devices may be poor, for example, communication tasks may not be completed before the energy of the zero-power device is exhausted. Therefore, how to enable zero-power devices to achieve authentication while meeting low energy consumption and low latency requirements is a technical problem to be solved.  

**Summary**  
Embodiments of the present application provide an authentication method and device, which can achieve authentication of zero-power devices.  

An embodiment of the present application provides an authentication method, comprising:  
a first device receiving a first message, wherein the first message includes an encrypted serial number, a first random number, and first authentication information;  
the first device calculating second authentication information based on a shared key, the encrypted serial number, and the first random number;  
when the first authentication information and the second authentication information are the same, the first device calculating third authentication information based on a first key, wherein the first key is related to the shared key;  
the first device sending a second message, the second message carrying the third authentication information.  

An embodiment of the present application further provides an authentication method, comprising:  
a first network element sending a first message, the first message carrying an encrypted serial number, a first random number, and first authentication information, wherein the first random number and the encrypted serial number are used by a first device to calculate second authentication information based on a shared key;  
the first network element receiving a second message, the second message carrying third authentication information, the third authentication information being calculated by the first device based on a first key when the second authentication information is the same as the first authentication information, the first key being related to the shared key.  

An embodiment of the present application further provides an authentication method, comprising:  
a second device sending a first message to a first device, the first message carrying an encrypted serial number, a first random number, and first authentication information, wherein the first random number and the encrypted serial number are used by the first device to calculate second authentication information based on a shared key;  
the second device sending a second message from the first device to a first network element, the second message carrying third authentication information, the third authentication information being calculated by the first device based on a first key when the second authentication information is the same as the first authentication information, the first key being related to the shared key.  

An embodiment of the present application further provides an authentication method, comprising:  
a second network element sending an eighth message, wherein the eighth message carries the encrypted serial number, the first random number, and a fourth key.  

An embodiment of the present application provides an authentication method, comprising:  
a first device calculating third authentication information based on a first key, wherein the first key is related to a shared key;  
the first device sending a second message, the second message carrying the third authentication information.  

An embodiment of the present application further provides an authentication method, comprising:  
a first network element receiving a second message, the second message carrying third authentication information, the third authentication information being calculated by a first device based on a first key, the first key being related to a shared key.  

An embodiment of the present application further provides an authentication method, comprising:  
a second device sending a second message from a first device to a first network element, the second message carrying third authentication information, the third authentication information being calculated by the first device based on a first key, the first key being related to a shared key.  

An embodiment of the present application further provides an authentication method, comprising:  
a second network element receiving a sixth message from a first network element, the sixth message carrying third authentication information, the third authentication information being calculated by a first device based on a first key, the first key being related to a shared key;  
the second network element calculating fifth authentication information based on a third key, wherein the third key is related to the shared key;  
the second network element verifying the third authentication information based on the fifth authentication information to obtain a first authentication result;  
the second network element sending a seventh message to the first network element, the seventh message carrying the first authentication result.  

An embodiment of the present application further provides a first device, comprising:  
a first communication unit, configured to receive a first message, wherein the first message includes an encrypted serial number, a first random number, and first authentication information; and send a second message, the second message carrying third authentication information;  
a first processing unit, configured to calculate second authentication information based on a shared key, the encrypted serial number, and the first random number; and when the first authentication information and the second authentication information are the same, calculate third authentication information based on a first key, wherein the first key is related to the shared key.  

An embodiment of the present application further provides a first network element, comprising:  
a second processing unit, configured to calculate fifth authentication information based on a third key and a first parameter, wherein the third key is related to a shared key; and verify the third authentication information based on the fifth authentication information.  

An embodiment of the present application further provides a second device, comprising:  
a third communication unit, configured to send a first message to a first device, the first message carrying an encrypted serial number, a first random number, and first authentication information, wherein the first random number and the encrypted serial number are used by the first device to calculate second authentication information based on a shared key; and send a second message from the first device to a first network element, the second message carrying third authentication information, the third authentication information being calculated by the first device based on a first key when the second authentication information is the same as the first authentication information, the first key being related to the shared key.  

An embodiment of the present application further provides a second network element, comprising:  
a fourth communication unit, configured to send an eighth message, wherein the eighth message carries an encrypted serial number, a first random number, and a fourth key.  

An embodiment of the present application further provides a first device, comprising: a processor and a memory in communication with the processor, the memory being configured to store instructions, and when the instructions are executed by the processor, the instructions cause the first device to perform the method described above.  

An embodiment of the present application further provides a first device, comprising:  
a first processing unit, configured to calculate third authentication information based on a first key, wherein the first key is related to a shared key;  
a first communication unit, configured to send a second message, the second message carrying the third authentication information.  

An embodiment of the present application further provides a first network element, comprising:  
a second communication unit, configured to receive a second message, the second message carrying third authentication information, the third authentication information being calculated by a first device based on a first key, the first key being related to a shared key.  

An embodiment of the present application further provides a second device, comprising:  
a third communication unit, configured to send a second message from a first device to a first network element, the second message carrying third authentication information, the third authentication information being calculated by the first device based on a first key, the first key being related to a shared key.  

An embodiment of the present application further provides a second network element, comprising:  
a fourth communication unit, configured to receive a sixth message from a first network element, the sixth message carrying third authentication information, the third authentication information being calculated by a first device based on a first key, the first key being related to a shared key; and send a seventh message to the first network element, the seventh message carrying a first authentication result;  
a fourth processing unit, configured to calculate fifth authentication information based on a third key, wherein the third key is related to the shared key; and verify the third authentication information based on the fifth authentication information to obtain the first authentication result.  

An embodiment of the present application further provides a first device, comprising: a processor and a memory in communication with the processor, the memory being configured to store instructions, and when the instructions are executed by the processor, the instructions cause the first device to perform the method described above.  

An embodiment of the present application further provides a first network element, comprising: a processor and a memory in communication with the processor, the memory being configured to store instructions, and when the instructions are executed by the processor, the instructions cause the first network element to perform the method described above.  

An embodiment of the present application further provides a second device, comprising: a processor and a memory in communication with the processor, the memory being configured to store instructions, and when the instructions are executed by the processor, the instructions cause the second device to perform the method described above.  

An embodiment of the present application further provides a second network element, comprising: a processor and a memory in communication with the processor, the memory being configured to store instructions, and when the instructions are executed by the processor, the instructions cause the second network element to perform the method described above.  

An embodiment of the present application further provides a chip, comprising: a processor configured to call and execute a computer program from a memory, so that a device installed with the chip performs the method as described in any one of the embodiments of the present application.  

An embodiment of the present application further provides a computer-readable storage medium, configured to store a computer program, the computer program causing a computer to perform the method as described in any one of the embodiments of the present application.  

An embodiment of the present application further provides a computer program product, comprising computer program instructions, the computer program instructions causing a computer to perform the method as described in any one of the embodiments of the present application.  

An embodiment of the present application further provides a computer program, the computer program causing a computer to perform the method as described in any one of the embodiments of the present application.  

In the authentication method proposed in the embodiments of the present application, after receiving a first message carrying an encrypted serial number, a first random number, and first authentication information, a first device verifies the first authentication information in combination with a shared key, and when the verification of the first authentication information passes, sends third authentication information to the network side. In this way, the first device can achieve authentication with fewer signaling interactions and less computation, reducing energy consumption and latency while meeting security requirements, and is particularly suitable for resource-constrained devices.  

**Brief Description of the Drawings**  
FIG. 1 is a schematic diagram of an application scenario of an embodiment of the present application.  
FIG. 2 is a schematic flowchart of an authentication method according to an embodiment of the present application.  
FIG. 3 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 4 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 5 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 6 is a schematic flowchart of encryption/decryption according to an embodiment of the present application.  
FIG. 7 is a flowchart of an implementation of an authentication method according to an embodiment of the present application.  
FIG. 8 is a schematic diagram of a key hierarchy structure according to an embodiment of the present application.  
FIG. 9 is a schematic diagram of a key hierarchy structure according to another embodiment of the present application.  
FIG. 10 is a flowchart of an implementation of an authentication method according to another embodiment of the present application.  
FIG. 11 is a flowchart of an implementation of an authentication method according to another embodiment of the present application.  
FIG. 12 is a flowchart of an implementation of an authentication method according to another embodiment of the present application.  
FIG. 13 is a flowchart of an implementation of an authentication method according to another embodiment of the present application.  
FIG. 14 is a schematic diagram of another key hierarchy structure according to the present application.  
FIG. 15 is a schematic flowchart of an authentication method according to an embodiment of the present application.  
FIG. 16 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 17 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 18 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 19 is a schematic structural diagram of a first device according to an embodiment of the present application.  
FIG. 20 is a schematic structural diagram of a first network element according to an embodiment of the present application.  
FIG. 21 is a schematic structural diagram of a second device according to an embodiment of the present application.  
FIG. 22 is a schematic structural diagram of a second network element according to an embodiment of the present application.  
FIG. 23 is a schematic structural diagram of a communication device 1900 according to an embodiment of the present application.  
FIG. 24 is a schematic structural diagram of a chip 2000 according to an embodiment of the present application.
```

### 🇺🇸 gpt5.4mini(中转站) 翻译 (`gpt-5.4`)
```text
**Text Feature Analysis**

1. **Primary Technical Field:**  
   This patent document belongs primarily to the field of **communications**, and more specifically to **authentication technologies for communication systems**.

2. **Secondary or Interdisciplinary Fields:**  
   - **Lightweight cryptography / security protocols**  
   - **Low-power or zero-power device communications**  
   - **Network architecture and key management**  
   - **Computer-implemented methods and communication equipment design**

3. **Patent Type:**  
   Based on the text structure, content, and claim style, this is most consistent with an **invention patent**.

---

**English Translation**

**Authentication Method and Apparatus**

**Technical Field**  
The present application relates to the field of communications, and more specifically, to an authentication method, an apparatus, a computer-readable storage medium, a computer program product, and a computer program.

**Background**  
In the authentication process in the related art, the computational functions used have relatively high complexity, and the key architecture is relatively complex. However, some devices, such as zero-power devices, have limited computing and processing capabilities, and therefore require a relatively long running time and relatively high power consumption to execute an authentication protocol. If the same authentication process as that in the related art is used, the usability of zero-power devices will be poor. For example, communication tasks may still remain unfinished before the energy of a zero-power device is exhausted. Therefore, how to enable zero-power devices to achieve authentication while satisfying low-power-consumption and low-latency requirements is a technical problem to be solved.

**Summary of the Invention**  
Embodiments of the present application provide an authentication method and apparatus, which can implement authentication of a zero-power device.

An embodiment of the present application provides an authentication method, including:  
a first device receives a first message, wherein the first message includes an encrypted serial number, a first random number, and first authentication information;  
the first device calculates second authentication information based on a shared key, the encrypted serial number, and the first random number;  
when the first authentication information is the same as the second authentication information, the first device calculates third authentication information based on a first key, wherein the first key is related to the shared key; and  
the first device sends a second message, wherein the second message carries the third authentication information.

An embodiment of the present application further provides an authentication method, including:  
a first network element sends a first message, wherein the first message carries an encrypted serial number, a first random number, and first authentication information, and wherein the first random number and the encrypted serial number are used by a first device to calculate second authentication information based on a shared key; and  
the first network element receives a second message, wherein the second message carries third authentication information, and the third authentication information is calculated by the first device based on a first key when the second authentication information is the same as the first authentication information, wherein the first key is related to the shared key.

An embodiment of the present application further provides an authentication method, including:  
a second device sends a first message to a first device, wherein the first message carries an encrypted serial number, a first random number, and first authentication information, and wherein the first random number and the encrypted serial number are used by the first device to calculate second authentication information based on a shared key; and  
the second device sends a second message from the first device to a first network element, wherein the second message carries third authentication information, and the third authentication information is calculated by the first device based on a first key when the second authentication information is the same as the first authentication information, wherein the first key is related to the shared key.

An embodiment of the present application further provides an authentication method, including:  
a second network element sends an eighth message, wherein the eighth message carries the encrypted serial number, the first random number, and a fourth key.

An embodiment of the present application provides an authentication method, including:  
a first device calculates third authentication information based on a first key, wherein the first key is related to a shared key; and  
the first device sends a second message, wherein the second message carries the third authentication information.

An embodiment of the present application further provides an authentication method, including:  
a first network element receives a second message, wherein the second message carries third authentication information, and the third authentication information is calculated by the first device based on a first key, wherein the first key is related to the shared key.

An embodiment of the present application further provides an authentication method, including:  
a second device sends a second message from a first device to a first network element, wherein the second message carries third authentication information, and the third authentication information is calculated by the first device based on a first key, wherein the first key is related to the shared key.

An embodiment of the present application further provides an authentication method, including:  
a second network element receives a sixth message from a first network element, wherein the sixth message carries third authentication information, and the third authentication information is calculated by the first device based on a first key, wherein the first key is related to the shared key;  
the second network element calculates fifth authentication information based on a third key, wherein the third key is related to the shared key;  
the second network element verifies the third authentication information based on the fifth authentication information to obtain a first authentication result; and  
the second network element sends a seventh message to the first network element, wherein the seventh message carries the first authentication result.

An embodiment of the present application further provides a first device, including:  
a first communication unit, configured to receive a first message, wherein the first message includes an encrypted serial number, a first random number, and first authentication information; and send a second message, wherein the second message carries the third authentication information; and  
a first processing unit, configured to calculate second authentication information based on a shared key, the encrypted serial number, and the first random number; and when the first authentication information is the same as the second authentication information, calculate third authentication information based on a first key, wherein the first key is related to the shared key.

An embodiment of the present application further provides a first network element, including:  
a second processing unit, configured to calculate fifth authentication information based on a third key and a first parameter, wherein the third key is related to the shared key; and verify the third authentication information based on the fifth authentication information.

An embodiment of the present application further provides a second device, including:  
a third communication unit, configured to send a first message to a first device, wherein the first message carries an encrypted serial number, a first random number, and first authentication information, and wherein the first random number and the encrypted serial number are used by the first device to calculate second authentication information based on a shared key; and send a second message from the first device to a first network element, wherein the second message carries third authentication information, and the third authentication information is calculated by the first device based on a first key when the second authentication information is the same as the first authentication information, wherein the first key is related to the shared key.

An embodiment of the present application further provides a second network element, including:  
a fourth communication unit, configured to send an eighth message, wherein the eighth message carries the encrypted serial number, the first random number, and a fourth key.

An embodiment of the present application further provides a first device, including: a processor, and a memory in communication with the processor, wherein the memory is configured to store instructions, and when the instructions are executed by the processor, the instructions cause the first device to perform the above method.

An embodiment of the present application further provides a first device, including:  
a first processing unit, configured to calculate third authentication information based on a first key, wherein the first key is related to a shared key; and  
a first communication unit, configured to send a second message, wherein the second message carries the third authentication information.

An embodiment of the present application further provides a first network element, including:  
a second communication unit, configured to receive a second message, wherein the second message carries third authentication information, and the third authentication information is calculated by the first device based on a first key, wherein the first key is related to the shared key.

An embodiment of the present application further provides a second device, including:  
a third communication unit, configured to send a second message from a first device to a first network element, wherein the second message carries third authentication information, and the third authentication information is calculated by the first device based on a first key, wherein the first key is related to the shared key.

An embodiment of the present application further provides a second network element, including:  
a fourth communication unit, configured to receive a sixth message from a first network element, wherein the sixth message carries third authentication information, and the third authentication information is calculated by the first device based on a first key, wherein the first key is related to the shared key; and send a seventh message to the first network element, wherein the seventh message carries the first authentication result; and  
a fourth processing unit, configured to calculate fifth authentication information based on a third key, wherein the third key is related to the shared key; and verify the third authentication information based on the fifth authentication information to obtain the first authentication result.

An embodiment of the present application further provides a first device, including: a processor, and a memory in communication with the processor, wherein the memory is configured to store instructions, and when the instructions are executed by the processor, the instructions cause the first device to perform the above method.

An embodiment of the present application further provides a first network element, including: a processor, and a memory in communication with the processor, wherein the memory is configured to store instructions, and when the instructions are executed by the processor, the instructions cause the first network element to perform the above method.

An embodiment of the present application further provides a second device, including: a processor, and a memory in communication with the processor, wherein the memory is configured to store instructions, and when the instructions are executed by the processor, the instructions cause the second device to perform the above method.

An embodiment of the present application further provides a second network element, including: a processor, and a memory in communication with the processor, wherein the memory is configured to store instructions, and when the instructions are executed by the processor, the instructions cause the second network element to perform the above method.

An embodiment of the present application further provides a chip, including: a processor, configured to invoke and run a computer program from a memory, so that a device in which the chip is installed performs any one of the methods described in the embodiments of the present application.

An embodiment of the present application further provides a computer-readable storage medium, configured to store a computer program, wherein the computer program causes a computer to perform any one of the methods described in the embodiments of the present application.

An embodiment of the present application further provides a computer program product, including computer program instructions, wherein the computer program instructions cause a computer to perform any one of the methods described in the embodiments of the present application.

An embodiment of the present application further provides a computer program, wherein the computer program causes a computer to perform any one of the methods described in the embodiments of the present application.

According to the authentication method proposed in the embodiments of the present application, after receiving the first message carrying the encrypted serial number, the first random number, and the first authentication information, the first device verifies the first authentication information in the first message in combination with the shared key, and sends third authentication information to the network side when the verification of the first authentication information succeeds. In this way, the first device can implement authentication by using less signaling interaction and fewer computations, thereby reducing energy consumption and latency while satisfying security requirements, and is particularly suitable for resource-constrained devices.

**Description of the Drawings**  
FIG. 1 is a schematic diagram of an application scenario according to an embodiment of the present application.  
FIG. 2 is a schematic flowchart of an authentication method according to an embodiment of the present application.  
FIG. 3 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 4 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 5 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 6 is a schematic flowchart of encryption/decryption according to an embodiment of the present application.  
FIG. 7 is an implementation flowchart of an authentication method according to an embodiment of the present application.  
FIG. 8 is a schematic diagram of a key hierarchy according to an embodiment of the present application.  
FIG. 9 is a schematic diagram of a key hierarchy according to another embodiment of the present application.  
FIG. 10 is an implementation flowchart of an authentication method according to another embodiment of the present application.  
FIG. 11 is an implementation flowchart of an authentication method according to another embodiment of the present application.  
FIG. 12 is an implementation flowchart of an authentication method according to another embodiment of the present application.  
FIG. 13 is an implementation flowchart of an authentication method according to another embodiment of the present application.  
FIG. 14 is a schematic diagram of another key hierarchy according to the present application.  
FIG. 15 is a schematic flowchart of an authentication method according to an embodiment of the present application.  
FIG. 16 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 17 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 18 is a schematic flowchart of an authentication method according to another embodiment of the present application.  
FIG. 19 is a structural schematic diagram of a first device according to an embodiment of the present application.  
FIG. 20 is a structural schematic diagram of a first network element according to an embodiment of the present application.  
FIG. 21 is a structural schematic diagram of a second device according to an embodiment of the present application.  
FIG. 22 is a structural schematic diagram of a second network element according to an embodiment of the present application.  
FIG. 23 is a schematic structural diagram of a communication device 1900 according to an embodiment of the present application.  
FIG. 24 is a schematic structural diagram of a chip 2000 according to an embodiment of the present application.
```

### 🇺🇸 gemini3.5flash(中转站) 翻译 (`gemini-3.5-flash`)
```text
### Text Feature Analysis

1. **Primary Technical Field:** 
   * **Mobile Communications / Wireless Communications:** Specifically, the patent relates to security and authentication protocols within wireless communication networks (such as 5G, 5G-Advanced, or 6G), with a particular focus on resource-constrained devices (e.g., zero-power communication devices, passive IoT devices, or ambient IoT devices).

2. **Secondary/Cross-disciplinary Fields:**
   * **Information Security & Cryptography:** Involves key derivation architectures, cryptographic verification, random number generation, and encrypted sequence numbers.
   * **Computer Systems & Embedded Systems:** Involves hardware components such as processors, memories, communication units, and chips designed to execute low-power, low-latency authentication algorithms.

3. **Patent Type:** 
   * **Invention Patent (发明专利):** The document contains independent and dependent method claims/embodiments, corresponding apparatus/device claims, system-level interactions, and computer-readable media/chip claims.

---

### English Translation

**AUTHENTICATION METHOD AND APPARATUS**

**TECHNICAL FIELD**

The present application relates to the field of communications, and more particularly, to an authentication method, an apparatus, a computer-readable storage medium, a computer program product, and a computer program.

**BACKGROUND**

In authentication processes in the related art, the computational functions used have high complexity, and the key architecture is complex. However, some devices, such as zero-power devices, have limited computational processing capability, resulting in a long execution running time of authentication protocols and high power consumption. If the same authentication process as in the related art is used, the usability of the zero-power devices will be poor; for example, a situation may occur where communication tasks are still not completed before the energy of the zero-power device is depleted. Therefore, how to enable zero-power devices to achieve authentication while satisfying low energy consumption and low latency requirements is a technical problem that needs to be solved.

**SUMMARY**

Embodiments of the present application provide an authentication method and apparatus, which can achieve authentication of a zero-power device.

An embodiment of the present application provides an authentication method, comprising:
receiving, by a first device, a first message, wherein the first message comprises an encrypted sequence number, a first random number, and first authentication information; 
calculating, by the first device, second authentication information based on a shared key, the encrypted sequence number, and the first random number;
in a case where the first authentication information and the second authentication information are identical, calculating, by the first device, third authentication information based on a first key, wherein the first key is associated with the shared key; and
sending, by the first device, a second message, the second message carrying the third authentication information.

An embodiment of the present application further provides an authentication method, comprising:
sending, by a first network element, a first message, the first message carrying an encrypted sequence number, a first random number, and first authentication information, wherein the first random number and the encrypted sequence number are used for a first device to calculate second authentication information based on a shared key; and
receiving, by the first network element, a second message, the second message carrying third authentication information, wherein the third authentication information is calculated by the first device based on a first key in a case where the second authentication information is identical to the first authentication information, and the first key is associated with the shared key.

An embodiment of the present application further provides an authentication method, comprising:
sending, by a second device, a first message to a first device, the first message carrying an encrypted sequence number, a first random number, and first authentication information, wherein the first random number and the encrypted sequence number are used for the first device to calculate second authentication information based on a shared key; and
sending, by the second device, a second message from the first device to a first network element, the second message carrying third authentication information, wherein the third authentication information is calculated by the first device based on a first key in a case where the second authentication information is identical to the first authentication information, and the first key is associated with the shared key.

An embodiment of the present application further provides an authentication method, comprising:
sending, by a second network element, an eighth message, wherein the eighth message carries the encrypted sequence number, the first random number, and a fourth key.

An embodiment of the present application provides an authentication method, comprising:
calculating, by a first device, third authentication information based on a first key, wherein the first key is associated with a shared key; and
sending, by the first device, a second message, the second message carrying the third authentication information.

An embodiment of the present application further provides an authentication method, comprising:
receiving, by a first network element, a second message, the second message carrying third authentication information, wherein the third authentication information is calculated by a first device based on a first key, and the first key is associated with a shared key.

An embodiment of the present application further provides an authentication method, comprising:
sending, by a second device, a second message from a first device to a first network element, the second message carrying third authentication information, wherein the third authentication information is calculated by the first device based on a first key, and the first key is associated with a shared key.

An embodiment of the present application further provides an authentication method, comprising:
receiving, by a second network element, a sixth message from a first network element, the sixth message carrying third authentication information, wherein the third authentication information is calculated by a first device based on a first key, and the first key is associated with a shared key;
calculating, by the second network element, fifth authentication information based on a third key, wherein the third key is associated with the shared key;
verifying, by the second network element, the third authentication information based on the fifth authentication information to obtain a first authentication result; and
sending, by the second network element, a seventh message to the first network element, the seventh message carrying the first authentication result.

An embodiment of the present application further provides a first device, comprising:
a first communication unit, configured to receive a first message, wherein the first message comprises an encrypted sequence number, a first random number, and first authentication information; and send a second message, the second message carrying the third authentication information; and
a first processing unit, configured to calculate second authentication information based on a shared key, the encrypted sequence number, and the first random number; wherein in a case where the first authentication information and the second authentication information are identical, the first device calculates the third authentication information based on a first key, wherein the first key is associated with the shared key.

An embodiment of the present application further provides a first network element, comprising:
a second processing unit, configured to calculate fifth authentication information based on a third key and a first parameter, wherein the third key is associated with the shared key; and verify the third authentication information based on the fifth authentication information.

An embodiment of the present application further provides a second device, comprising:
a third communication unit, configured to send a first message to a first device, the first message carrying an encrypted sequence number, a first random number, and first authentication information, wherein the first random number and the encrypted sequence number are used for the first device to calculate second authentication information based on a shared key; and send a second message from the first device to a first network element, the second message carrying third authentication information, wherein the third authentication information is calculated by the first device based on a first key in a case where the second authentication information is identical to the first authentication information, and the first key is associated with the shared key.

An embodiment of the present application further provides a second network element, comprising:
a fourth communication unit, configured to send an eighth message, wherein the eighth message carries the encrypted sequence number, the first random number, and a fourth key.

An embodiment of the present application further provides a first device, comprising: a processor, and a memory in communication with the processor, the memory being configured to store instructions, wherein when the instructions are executed by the processor, the instructions cause the first device to perform the method described above.

An embodiment of the present application further provides a first device, comprising:
a first processing unit, configured to calculate third authentication information based on a first key, wherein the first key is associated with a shared key; and
a first communication unit, configured to send a second message, the second message carrying the third authentication information.

An embodiment of the present application further provides a first network element, comprising:
a second communication unit, configured to receive a second message, the second message carrying third authentication information, wherein the third authentication information is calculated by a first device based on a first key, and the first key is associated with a shared key.

An embodiment of the present application further provides a second device, comprising:
a third communication unit, configured to send a second message from a first device to a first network element, the second message carrying third authentication information, wherein the third authentication information is calculated by the first device based on a first key, and the first key is associated with a shared key.

An embodiment of the present application further provides a second network element, comprising:
a fourth communication unit, configured to receive a sixth message from a first network element, the sixth message carrying third authentication information, wherein the third authentication information is calculated by a first device based on a first key, and the first key is associated with a shared key; and send a seventh message to the first network element, the seventh message carrying the first authentication result; and
a fourth processing unit, configured to calculate fifth authentication information based on a third key, wherein the third key is associated with the shared key; and verify the third authentication information based on the fifth authentication information to obtain the first authentication result.

An embodiment of the present application further provides a first device, comprising: a processor, and a memory in communication with the processor, the memory being configured to store instructions, wherein when the instructions are executed by the processor, the instructions cause the first device to perform the method described above.

An embodiment of the present application further provides a first network element, comprising: a processor, and a memory in communication with the processor, the memory being configured to store instructions, wherein when the instructions are executed by the processor, the instructions cause the first network element to perform the method described above.

An embodiment of the present application further provides a second device, comprising: a processor, and a memory in communication with the processor, the memory being configured to store instructions, wherein when the instructions are executed by the processor, the instructions cause the second device to perform the method described above.

An embodiment of the present application further provides a second network element, comprising: a processor, and a memory in communication with the processor, the memory being configured to store instructions, wherein when the instructions are executed by the processor, the instructions cause the second network element to perform the method described above.

An embodiment of the present application further provides a chip, comprising: a processor, configured to call and run a computer program from a memory, to cause a device in which the chip is installed to perform the method according to any one of the embodiments of the present application.

An embodiment of the present application further provides a computer-readable storage medium for storing a computer program, wherein the computer program causes a computer to perform the method according to any one of the embodiments of the present application.

An embodiment of the present application further provides a computer program product, comprising computer program instructions, wherein the computer program instructions cause a computer to perform the method according to any one of the embodiments of the present application.

An embodiment of the present application further provides a computer program, wherein the computer program causes a computer to perform the method according to any one of the embodiments of the present application.

In the authentication method proposed in the embodiments of the present application, after receiving the first message carrying the encrypted sequence number, the first random number, and the first authentication information, the first device verifies the first authentication information therein in combination with the shared key, and sends the third authentication information to the network side in a case where the verification of the first authentication information succeeds. In this way, the first device can achieve authentication using less signaling interaction and less computation, which reduces energy consumption and reduces latency while satisfying security requirements, and is especially suitable for resource-constrained devices.

**BRIEF DESCRIPTION OF THE DRAWINGS**

FIG. 1 is a schematic diagram of an application scenario according to an embodiment of the present application.
FIG. 2 is a schematic flowchart of an authentication method according to an embodiment of the present application.
FIG. 3 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 4 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 5 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 6 is a schematic flowchart of an encryption/decryption process according to an embodiment of the present application.
FIG. 7 is an implementation flowchart of an authentication method according to an embodiment of the present application.
FIG. 8 is a schematic diagram of a key hierarchical structure according to an embodiment of the present application.
FIG. 9 is a schematic diagram of a key hierarchical structure according to another embodiment of the present application.
FIG. 10 is an implementation flowchart of an authentication method according to another embodiment of the present application.
FIG. 11 is an implementation flowchart of an authentication method according to another embodiment of the present application.
FIG. 12 is an implementation flowchart of an authentication method according to another embodiment of the present application.
FIG. 13 is an implementation flowchart of an authentication method according to another embodiment of the present application.
FIG. 14 is a schematic diagram of another key hierarchical structure according to the present application.
FIG. 15 is a schematic flowchart of an authentication method according to an embodiment of the present application.
FIG. 16 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 17 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 18 is a schematic flowchart of an authentication method according to another embodiment of the present application.
FIG. 19 is a schematic structural diagram of a first device according to an embodiment of the present application.
FIG. 20 is a schematic structural diagram of a first network element according to an embodiment of the present application.
FIG. 21 is a schematic structural diagram of a second device according to an embodiment of the present application.
FIG. 22 is a schematic structural diagram of a second network element according to an embodiment of the present application.
FIG. 23 is a schematic structural diagram of a communication device 1900 according to an embodiment of the present application.
FIG. 24 is a schematic structural diagram of a chip 2000 according to an embodiment of the present application.
```

### 🇺🇸 clade sonnet4.6（中转站） 翻译 (`claude-sonnet-4-6`)
```text
## Text Characteristic Analysis

**Primary Technical Domain:** Wireless communications / Mobile network authentication protocols — specifically lightweight authentication for zero-power (energy-harvesting) and resource-constrained devices, closely aligned with 5G and IoT (Internet of Things) network architectures.

**Secondary / Cross Domains:**
- Cryptography and network security (shared key management, key hierarchy, sequence number encryption)
- Internet of Things (IoT) — zero-power devices, energy-harvesting tags
- Computer science — algorithm design for low-complexity authentication flows

**Patent Type:** Invention Patent (发明专利)

**Structural Notes:** This is a multi-claim invention patent following CNIPA/3GPP-style conventions. It covers methods, apparatus (functional-unit form), hardware implementations (processor + memory form), chip, computer-readable storage medium, computer program product, and computer program — a standard "full-coverage" claim set typical of Chinese telecommunications patents targeting WIPO/PCT filing.

---

## Complete English Translation

---

# Authentication Method and Device

## Technical Field

The present application relates to the field of communications, and more specifically, to an authentication method, a device, a computer-readable storage medium, a computer program product, and a computer program.

## Background

In authentication procedures of the related art, the computational functions employed are of relatively high complexity and the key architecture is relatively complex. However, certain devices — for example, zero-power devices — have limited computational processing capability. The runtime required for such devices to execute an authentication protocol is long and the power consumption is high. If the same authentication procedure as in the related art were to be applied to zero-power devices, the usability of those devices would be poor; for instance, situations may arise in which a communication task has not been completed before the energy of a zero-power device is exhausted. Therefore, how to enable zero-power devices to implement authentication while simultaneously satisfying low-energy-consumption and low-latency requirements is a technical problem that needs to be solved.

## Summary of the Invention

Embodiments of the present application provide an authentication method and device capable of implementing authentication for zero-power devices.

An embodiment of the present application provides an authentication method, comprising:

a first device receiving a first message, wherein the first message contains an encrypted sequence number, a first random number, and first authentication information;

the first device computing second authentication information based on a shared key, the encrypted sequence number, and the first random number;

in the case where the first authentication information and the second authentication information are identical, the first device computing third authentication information based on a first key, wherein the first key is related to the shared key; and

the first device sending a second message, wherein the second message carries the third authentication information.

An embodiment of the present application further provides an authentication method, comprising:

a first network element sending a first message, the first message carrying an encrypted sequence number, a first random number, and first authentication information, wherein the first random number and the encrypted sequence number are used by a first device to compute second authentication information based on a shared key; and

the first network element receiving a second message, the second message carrying third authentication information, wherein the third authentication information is computed by the first device based on a first key in the case where the second authentication information is identical to the first authentication information, and the first key is related to the shared key.

An embodiment of the present application further provides an authentication method, comprising:

a second device sending a first message to a first device, the first message carrying an encrypted sequence number, a first random number, and first authentication information, wherein the first random number and the encrypted sequence number are used by the first device to compute second authentication information based on a shared key; and

the second device sending, to a first network element, a second message from the first device, the second message carrying third authentication information, wherein the third authentication information is computed by the first device based on a first key in the case where the second authentication information is identical to the first authentication information, and the first key is related to the shared key.

An embodiment of the present application further provides an authentication method, comprising:

a second network element sending an eighth message, wherein the eighth message carries the encrypted sequence number, the first random number, and a fourth key.

An embodiment of the present application provides an authentication method, comprising:

a first device computing third authentication information based on a first key, wherein the first key is related to a shared key; and

the first device sending a second message, wherein the second message carries the third authentication information.

An embodiment of the present application further provides an authentication method, comprising:

a first network element receiving a second message, the second message carrying third authentication information, wherein the third authentication information is computed by the first device based on a first key, and the first key is related to the shared key.

An embodiment of the present application further provides an authentication method, comprising:

a second device sending, to a first network element, a second message from a first device, the second message carrying third authentication information, wherein the third authentication information is computed by the first device based on a first key, and the first key is related to the shared key.

An embodiment of the present application further provides an authentication method, comprising:

a second network element receiving a sixth message from a first network element, the sixth message carrying third authentication information, wherein the third authentication information is computed by the first device based on a first key, and the first key is related to the shared key;

the second network element computing fifth authentication information based on a third key, wherein the third key is related to the shared key;

the second network element verifying the third authentication information based on the fifth authentication information to obtain a first authentication result; and

the second network element sending a seventh message to the first network element, wherein the seventh message carries the first authentication result.

An embodiment of the present application further provides a first device, comprising:

a first communication unit, configured to: receive a first message, wherein the first message contains an encrypted sequence number, a first random number, and first authentication information; and send a second message, wherein the second message carries third authentication information; and

a first processing unit, configured to: compute second authentication information based on a shared key, the encrypted sequence number, and the first random number; and, in the case where the first authentication information and the second authentication information are identical, compute the third authentication information based on a first key, wherein the first key is related to the shared key.

An embodiment of the present application further provides a first network element, comprising:

a second processing unit, configured to: compute fifth authentication information based on a third key and a first parameter, wherein the third key is related to the shared key; and verify the third authentication information based on the fifth authentication information.

An embodiment of the present application further provides a second device, comprising:

a third communication unit, configured to: send a first message to a first device, the first message carrying an encrypted sequence number, a first random number, and first authentication information, wherein the first random number and the encrypted sequence number are used by the first device to compute second authentication information based on a shared key; and send, to a first network element, a second message from the first device, the second message carrying third authentication information, wherein the third authentication information is computed by the first device based on a first key in the case where the second authentication information is identical to the first authentication information, and the first key is related to the shared key.

An embodiment of the present application further provides a second network element, comprising:

a fourth communication unit, configured to send an eighth message, wherein the eighth message carries the encrypted sequence number, the first random number, and a fourth key.

An embodiment of the present application further provides a first device, comprising:

a first processing unit, configured to compute third authentication information based on a first key, wherein the first key is related to a shared key; and

a first communication unit, configured to send a second message, wherein the second message carries the third authentication information.

An embodiment of the present application further provides a first network element, comprising:

a second communication unit, configured to receive a second message, the second message carrying third authentication information, wherein the third authentication information is computed by the first device based on a first key, and the first key is related to the shared key.

An embodiment of the present application further provides a second device, comprising:

a third communication unit, configured to send, to a first network element, a second message from a first device, the second message carrying third authentication information, wherein the third authentication information is computed by the first device based on a first key, and the first key is related to the shared key.

An embodiment of the present application further provides a second network element, comprising:

a fourth communication unit, configured to: receive a sixth message from a first network element, the sixth message carrying third authentication information, wherein the third authentication information is computed by the first device based on a first key, and the first key is related to the shared key; and send a seventh message to the first network element, wherein the seventh message carries the first authentication result; and

a fourth processing unit, configured to: compute fifth authentication information based on a third key, wherein the third key is related to the shared key; and verify the third authentication information based on the fifth authentication information to obtain a first authentication result.

An embodiment of the present application further provides a first device, comprising: a processor, and a memory in communication with the processor, wherein the memory is configured to store instructions which, when executed by the processor, cause the first device to perform the method described above.

An embodiment of the present application further provides a first network element, comprising: a processor, and a memory in communication with the processor, wherein the memory is configured to store instructions which, when executed by the processor, cause the first network element to perform the method described above.

An embodiment of the present application further provides a second device, comprising: a processor, and a memory in communication with the processor, wherein the memory is configured to store instructions which, when executed by the processor, cause the second device to perform the method described above.

An embodiment of the present application further provides a second network element, comprising: a processor, and a memory in communication with the processor, wherein the memory is configured to store instructions which, when executed by the processor, cause the second network element to perform the method described above.

An embodiment of the present application further provides a chip, comprising: a processor configured to invoke and execute a computer program from a memory, such that a device in which the chip is installed performs any one of the methods described in the embodiments of the present application.

An embodiment of the present application further provides a computer-readable storage medium configured to store a computer program, wherein the computer program causes a computer to perform any one of the methods described in the embodiments of the present application.

An embodiment of the present application further provides a computer program product, comprising computer program instructions that cause a computer to perform any one of the methods described in the embodiments of the present application.

An embodiment of the present application further provides a computer program that causes a computer to perform any one of the methods described in the embodiments of the present application.

In the authentication method proposed by the embodiments of the present application, after the first device receives the first message carrying the encrypted sequence number, the first random number, and the first authentication information, the first device verifies the first authentication information by combining it with the shared key, and, upon successful verification of the first authentication information, sends the third authentication information to the network side. In this way, the first device is able to implement authentication with fewer signaling interactions and less computation, thereby reducing energy consumption and latency while satisfying security requirements. The method is particularly suited for resource-constrained devices.

## Brief Description of the Drawings

FIG. 1 is a schematic diagram of an application scenario of an embodiment of the present application.

FIG. 2 is a schematic flowchart of an authentication method according to one embodiment of the present application.

FIG. 3 is a schematic flowchart of an authentication method according to another embodiment of the present application.

FIG. 4 is a schematic flowchart of an authentication method according to another embodiment of the present application.

FIG. 5 is a schematic flowchart of an authentication method according to another embodiment of the present application.

FIG. 6 is a schematic flowchart of an encryption/decryption process according to one embodiment of the present application.

FIG. 7 is an implementation flowchart of an authentication method according to one embodiment of the present application.

FIG. 8 is a schematic diagram of a key hierarchical structure according to one embodiment of the present application.

FIG. 9 is a schematic diagram of a key hierarchical structure according to another embodiment of the present application.

FIG. 10 is an implementation flowchart of an authentication method according to another embodiment of the present application.

FIG. 11 is an implementation flowchart of an authentication method according to another embodiment of the present application.

FIG. 12 is an implementation flowchart of an authentication method according to another embodiment of the present application.

FIG. 13 is an implementation flowchart of an authentication method according to another embodiment of the present application.

FIG. 14 is a schematic diagram of another key hierarchical structure according to the present application.

FIG. 15 is a schematic flowchart of an authentication method according to one embodiment of the present application.

FIG. 16 is a schematic flowchart of an authentication method according to another embodiment of the present application.

FIG. 17 is a schematic flowchart of an authentication method according to another embodiment of the present application.

FIG. 18 is a schematic flowchart of an authentication method according to another embodiment of the present application.

FIG. 19 is a schematic structural diagram of a first device according to an embodiment of the present application.

FIG. 20 is a schematic structural diagram of a first network element according to an embodiment of the present application.

FIG. 21 is a schematic structural diagram of a second device according to an embodiment of the present application.

FIG. 22 is a schematic structural diagram of a second network element according to an embodiment of the present application.

FIG. 23 is a schematic structural diagram of a communication device 1900 according to an embodiment of the present application.

FIG. 24 is a schematic structural diagram of a chip 2000 according to an embodiment of the present application.
```

---

## 5. 结论与推荐选型 (Conclusion & Recommendations)

### 5.1 核心结论
- **性价比之王**：**dsv4**。DeepSeek-V4 系列在极低成本下，提供了极其优秀的翻译质量与良好的术语拟合度，对于大规模、高吞吐的专利文档处理具有绝对的性价比优势。
- **质量巅峰**：**gemini3.5flash(中转站)**。在双盲测试下，本模型呈现了与标准答案最高度的术语重合与最严谨的句法排布，适合对质量要求极高、预算相对宽裕的专利起草及核心答复场景。

### 5.2 最终推荐选型理由 (Recommended Selection)
综合评估质量、成本与响应速度，我们推荐如下选型方案：
1. **默认翻译引擎 (首选)**：**deepseek-v4-flash (dsv4flash)**。其单次运行成本约为 **$0.001166**，质量非常接近 Pro 版，性价比极高。
2. **高质量兜底/人工精译引擎 (次选)**：**clade sonnet4.6 (claude-sonnet-4-6)**。在法律术语冲突度极高的文档中，结合其 40% 权重的“术语准确性”优势，提供最为专业精准的输出。


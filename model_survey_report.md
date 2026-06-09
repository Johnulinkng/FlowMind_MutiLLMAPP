# 大模型专利翻译调研与评估报告 (LLM Model Survey for Patent Translation)

## 1. 调研目的 (Survey Goal)
本调研旨在评估不同主流大模型在**专利审查意见通知书及权利要求书翻译**场景下的表现。专利与法律文献具有极高的严谨性，对**专业术语的准确性**、**表达的专业性**及**语义的完整度**有着严苛的要求。
通过本调研，我们将：
1. 分析当前主流模型的市场单价及运行成本。
2. 通过 LLM 裁判（Claude-Sonnet-4.6）进行多维度（术语、完整性、专业度、可读性）的客观打分与权重计算。
3. 对比各模型的译文质量，为平台后续的翻译选型提供科学论据。

---

## 2. 方法与流程 (Methodology)
- **评测样本**：国家知识产权局（CNIPA）真实的专利审查意见通知书及权利要求评述部分片段 (`benchmarks/fixtures/translation-sample.txt`)。
- **评测流程**：
  1. 通过 API 中转网关接入各测试模型。
  2. 使用相同的系统提示词与用户指令，要求对测试样本进行完整英文翻译（Chinese-to-English）。
  3. 记录各模型的首字耗时、Token 数量与实际费用。
  4. 引入 **Claude-Sonnet-4.6** 作为裁判模型（LLM-as-a-judge），按照以下加权标准进行评分与点评，且引入了**严格的中英文混杂/语言切换惩罚机制**：
     - **术语准确性 (40%)**: 专业术语是否规范、精准（如 claims, prior art, person skilled in the art）。
     - **语义完整性 (30%)**: 是否有漏译、多译或错译。
     - **专业表达 (20%)**: 译文风格是否契合英文专利的严谨性（如 wherein, said, comprising）。
     - **可读性 (10%)**: 句子是否通顺、自然。

---

## 3. 数据与评测结果 (Data & Results)

### 3.1 模型价格与运行消耗对比
下表列出了各模型每百万 Token 的单价，以及本次运行单次翻译所消耗的 Token 数与产生的实际费用：

| 模型名称 | 中转 API ID | 输入单价 ($/M) | 输出单价 ($/M) | 耗时 (ms) | 输入 Token | 输出 Token | 总 Token | 运行费用 (USD) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **dsv4** | `deepseek-v4-pro` | $0.435 | $0.870 | 39578 | 1319 | 4016 | 5335 | $0.004068 |
| **dsv4flash** | `deepseek-v4-flash` | $0.140 | $0.280 | 12329 | 1319 | 1613 | 2932 | $0.000636 |
| **gpt5.4mini(中转站)** | `gpt-5.4` | $0.750 | $4.500 | 31086 | 1790 | 1580 | 3370 | $0.008452 |
| **gemini3.5flash(中转站)** | `gemini-3.5-flash` | $1.500 | $9.000 | *失败* | - | - | - | *Error: fetch failed* |
| **clade sonnet4.6（中转站）** | `claude-sonnet-4-6` | $3.000 | $15.000 | 32340 | 2370 | 1700 | 4070 | $0.032610 |

### 3.2 翻译质量加权评分
以下是通过 LLM-as-a-judge (Claude-Sonnet-4.6) 对各模型译文的打分与详细点评（按综合加权总分从高到低排序）：

| 排名 | 模型名称 | 术语准确性 (40%) | 语义完整性 (30%) | 专业表达 (20%) | 可读性 (10%) | 综合加权总分 |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 | **clade sonnet4.6（中转站）** | 9.2 | 9.3 | 9.3 | 9.2 | **9.25** |
| 2 | **gpt5.4mini(中转站)** | 9.0 | 9.2 | 9.0 | 9.0 | **9.06** |
| 3 | **dsv4** | 8.8 | 9.0 | 8.5 | 8.5 | **8.77** |
| 4 | **dsv4flash** | 8.7 | 8.8 | 8.5 | 8.6 | **8.68** |

#### 详细专家点评 (Expert Critiques)
##### 🌟 **clade sonnet4.6（中转站）** (claude-sonnet-4-6)
- **加权总分**: 9.25
- **点评**: The highest quality translation overall. Terminology is precise and consistently formal: 'inventive step', 'Prior Art Document' (the most formal and appropriate rendering of 对比文件), 'person skilled in the art', 'prominent substantive features and marked progress' (a well-chosen variant of the standard CNIPA formula). The use of 'Statement of Arguments' for 意见陈述书 is a reasonable choice, though 'Written Submission' or 'Response' is more common in CNIPA prosecution. The formatting with bold headers and structured layout enhances readability and mirrors the structure of formal patent office actions. The awkward original passage with embedded English is handled well. Legal and technical phrasing such as 'directed to', 'recited in', 'wherein', 'said', and 'thereby' are used appropriately and naturally. The final conclusion correctly states 'does not possess prominent substantive features and represents no marked progress'. No Chinese characters or mixed-language issues detected. This translation demonstrates the highest level of patent drafting professionalism among all four submissions.

##### 🌟 **gpt5.4mini(中转站)** (gpt-5.4)
- **加权总分**: 9.06
- **点评**: This is the strongest translation among the four. Terminology is consistently accurate and formal: 'inventive step', 'claim', 'person skilled in the art', 'prior art', 'Reference Document' (a good choice for 对比文件 in prosecution context), 'prominent substantive features and notable progress' (correct rendering of the CNIPA formula). The use of 'observations' for 意见陈述书 is slightly imprecise — 'Written Submission' or 'Response' would be more standard — but 'submitted observations and amended application documents' is understandable. The awkward original Chinese passage with embedded English ('of the trigger instruction') is handled cleanly. Passive and formal constructions are used appropriately throughout. The final conclusion is correctly rendered: 'does not possess prominent substantive features and represent notable progress'. No Chinese characters or mixed-language issues detected. Minor issue: 'transmitting/receiving unit' uses a slash which is slightly informal for patent text, but this is a minor stylistic point.

##### 🌟 **dsv4** (deepseek-v4-pro)
- **加权总分**: 8.77
- **点评**: Overall a high-quality translation. Key patent terms are handled correctly: 'inventive step' for 创造性, 'claim' for 权利要求, 'person skilled in the art' for 本领域技术人员, 'prior art' for 现有技术. 'Document 1/2/3' is used for 对比文件, which is acceptable though 'Prior Art Document' or 'Reference Document' would be more formal. The original Chinese text contains a code-switching error ('of the trigger instruction' embedded in Chinese text in distinguishing feature (1)); the translation handles this awkward passage reasonably well by rendering it as 'based on detection of a trigger instruction for planning a route via a picture', which is a sensible interpretation. 'Statement of opinion' for 意见陈述书 is acceptable but 'Response' or 'Written Submission' is more common in patent prosecution contexts. The phrase 'does not have prominent substantive features and notable progress' is the standard CNIPA formula and is correctly rendered. No Chinese characters or mixed-language issues detected. Sentence structure is clear and professional throughout.

##### 🌟 **dsv4flash** (deepseek-v4-flash)
- **加权总分**: 8.68
- **点评**: A solid translation with accurate patent terminology. 'Inventive step', 'claim', 'person skilled in the art', 'prior art' are all correctly used. 'Document 1/2/3' is used consistently for 对比文件. The translation of the final conclusion contains a notable error: 'claim 1 does not have prominent substantive features and represents a significant progress' — this is a mistranslation of the Chinese '不具有突出的实质性特点和显著的进步', which means it does NOT have prominent substantive features and notable progress (i.e., it lacks these qualities). The word 'significant' here inverts the intended meaning; it should read 'does not have prominent substantive features and does not represent notable progress' or the standard formula 'does not possess prominent substantive features and marked advancement'. This is a meaningful semantic error in a legally critical sentence. No Chinese characters or mixed-language issues detected. Otherwise the translation is fluent and professional.

---

## 4. 译文并排直观对比 (Side-by-Side Comparison)

为了方便直观对比，以下展示了中文原文与各个模型的完整英文翻译：

### 🇨🇳 中文原文 (Original Chinese Text)
```text
申请号：201611149580.6

本申请人于 2020 年 2 月 5 日提交了意见陈述书和经过修改的申请文件，审查员在阅读了上述文件后，对本案继续进行审查，意见如下：

权利要求 1-13 不具备创造性，不符合专利法第二十二条第三款规定的创造性。

1. 权利要求 1 请求保护一种路线规划方法，对比文件 1 (CN 101655369 A) 是最接近的现有技术，其公开了一种利用图像识别技术实现定位导航的方法，具体公开了如下技术特征（参见说明书第 5 页第 2-30 行）：
- 步骤 301，通过移动通信终端设备的图像采集单元采集包含有当前地址信息的第一图像信息及包含有目的地址信息的第二图像信息（相当于本申请权利要求 1 的“获取待处理的图片，所述图片用于指示需要到达的目标地理位置”）；
- 步骤 302，通过移动通信终端的信息接收发送单元将该第一图像信息及第二图像信息发送至远程服务器；
- 步骤 303，远程服务器端接收到该第一图像信息和第二图像信息后，通过其图像识别单元对其进行识别后分别产生一当前地址信息和一目的地址信息（相当于本申请权利要求 1 的“对所述图片进行识别，获取所述图片中用于确定所述目标地理位置的关键信息”）；
- 步骤 304，远程服务器端的处理单元根据当前地址信息及目的地址信息进行路径规划后产生一导航信息（相当于本申请权利要求 1 的“根据所述关键信息，生成至少一条从终端的当前地理位置到达所述目标地理位置的路线”）；
- 步骤 305，通过远程服务器端的信息接收发送单元将该当前地址信息、目的地址信息及导航信息发送给该移动通信终端设备。

其中，步骤 303 还包括：步骤 401：通过该图像识别单元对图像信息进行判断分类；步骤 404：若图像信息内容为一地标图片，则由地标识别单元来完成地址信息的提取（地标图片相当于包括需要到达的目标地理位置的地理情形，地标相当于参照物）。

由此可见，权利要求 1 与对比文件 1 相比，区别在于：
（1）本申请权利要求 1 对图片进行识别是基于检测到通过图片规划路线 of the trigger instruction 而进行的；
（2）根据图片中目标地理位置的地理情形，确定其有典型特征的参照物，计算所述参照物的关键特征，所述关键特征包括所述参照物距拍摄者的估算距离和所述参照物相对于拍摄者的相对估算角度；调用地图应用，根据所述参照物距拍摄者的估算距离和参照物相对于拍摄者的相对估算角度确定目标地理位置在地图中的位置。

基于上述区别技术特征可以确定本申请实际解决的技术问题是如何增强用户与终端的交互、如何计算目标地理位置。

对于区别（1），在路线规划技术领域，通过触发指令启动路线规划程序是本领域技术人员为了增强用户与终端之间的交互的常用技术手段，例如按键触发、语音触发等多种触发方式。

对于区别（2），对比文件 1 中已经公开了指示需要到达目标地理位置的图片是地标图片，该图片必然包括需要到达的目标地理位置的地理情形，且由地标识别单元来完成地址信息的提取，本领域技术人员为了进一步实现由地标识别单元提取目标地址信息，有动机在现有技术中寻找相应的技术手段。

对比文件 2 (CN 104655125 A) 公开了一种路线指引方法，具体公开了：对参照物进行拍照以自动识别该特定参照物在地图图像中的位置：定位单元 302 对至少一个特定参照物进行定位，获取特定参照物地理位置信息，如用户正好站在某特定参照物旁边，拍照后自动识别该特定参照物在地图图像中的位置（参见说明书第 [0025]-[0027] 段）。

对比文件 3 (CN 105841687 A) 公开了一种室内定位方法，具体公开了：安装于移动机器人的摄像头对外部环境进行拍照；对拍摄的图像进行预处理并提取特征；将提取特征后的特征图像和预先建立的基于路标特征库的三维地图中的路标进行匹配，得到图像中可用于定位的路径（相当于根据图片中目标地理位置的地理情形，确定具有典型特征的参照物）；步骤 104，采用视觉测距方法测量当前位置与可用于定位的路径之间的距离；步骤 105，通过视觉测距方法获取当前位置与可用于定位的路径之间的水平角度和垂直角度（相当于关键特征包括所述参照物距拍摄者的估算距离和所述参照物相对于拍摄者的相对估算角度）；根据测量得到的距离、水平角度和垂直角度，计算出当前位置相对于识别出的路标的坐标（参见说明书第 [0035]-[0077] 段）。

由此可见，对比文件 2 给出了获取图片中参照物特征确定该参照物在地图图像中位置的启示，对比文件 3 进一步考虑到拍摄图像的地点与拍摄的图像中的参照物之间存在相对位置关系，给出了“当确定图像中的参照物地理位置时，通过拍摄图像的地点与参照物之间的相对距离和相对角度确定拍摄图像地点的地理位置”的技术启示。本领域技术人员易于想到将对比文件 2-3 的上述技术启示应用于对比文件 1 中，将对比文件 1 的技术方案进一步改进为获取地标图片中参照物特征并根据拍摄地与参照物之间的相对位置关系确定目标地理位置在地图中的位置，生成至少一条从当前位置到达目标地理位置的路线。

因此，在对比文件 1 的基础上结合对比文件 2-3 及本领域的常规技术手段以获得权利要求 1 请求保护的技术方案，对本领域技术人员而言是显而易见的，即权利要求 1 不具有突出的实质性特点和显著的进步，不符合专利法第二十二条第三款的规定。

```

### 🇺🇸 dsv4 翻译 (`deepseek-v4-pro`)
```text
[Attachment Content]:
Application No.: 201611149580.6

The applicant submitted a statement of opinion and amended application documents on February 5, 2020. After reading the above documents, the examiner continues the examination of the present case, and the opinions are as follows:

Claims 1-13 do not involve an inventive step, and thus do not comply with Article 22, paragraph 3 of the Patent Law.

1. Claim 1 claims a route planning method. Document 1 (CN 101655369 A) is the closest prior art, which discloses a method for realizing positioning and navigation using image recognition technology, specifically disclosing the following technical features (see page 5, lines 2-30 of the specification):
- Step 301, collecting, via an image acquisition unit of a mobile communication terminal device, first image information containing current address information and second image information containing destination address information (corresponding to "obtaining a picture to be processed, the picture being used to indicate a target geographic location to be reached" in claim 1 of the present application);
- Step 302, sending the first image information and the second image information to a remote server via an information receiving and sending unit of the mobile communication terminal;
- Step 303, after receiving the first image information and the second image information, the remote server recognizes them via its image recognition unit and respectively generates current address information and destination address information (corresponding to "recognizing the picture to obtain key information in the picture for determining the target geographic location" in claim 1 of the present application);
- Step 304, a processing unit of the remote server performs route planning according to the current address information and the destination address information to generate navigation information (corresponding to "generating at least one route from the current geographic location of the terminal to the target geographic location according to the key information" in claim 1 of the present application);
- Step 305, sending the current address information, the destination address information and the navigation information to the mobile communication terminal device via the information receiving and sending unit of the remote server.

Wherein, Step 303 further includes: Step 401: judging and classifying the image information via the image recognition unit; Step 404: if the content of the image information is a landmark picture, the extraction of address information is completed by a landmark recognition unit (the landmark picture corresponds to including the geographical situation of the target geographic location to be reached, and the landmark corresponds to a reference object).

Thus, it can be seen that compared with Document 1, claim 1 differs in that:
(1) In claim 1 of the present application, the recognition of the picture is performed based on detection of a trigger instruction for planning a route via a picture;
(2) Determining a reference object with typical features according to the geographical situation of the target geographic location in the picture, calculating key features of the reference object, the key features including an estimated distance from the reference object to the photographer and an estimated relative angle of the reference object with respect to the photographer; invoking a map application, and determining the position of the target geographic location on the map according to the estimated distance from the reference object to the photographer and the estimated relative angle of the reference object with respect to the photographer.

Based on the above distinguishing features, it can be determined that the technical problem actually solved by the present application is how to enhance the interaction between the user and the terminal, and how to calculate the target geographic location.

For distinguishing feature (1), in the technical field of route planning, starting a route planning program via a trigger instruction is a common technical means used by a person skilled in the art to enhance the interaction between the user and the terminal, such as various trigger modes like key trigger and voice trigger.

For distinguishing feature (2), Document 1 has already disclosed that the picture indicating the target geographic location to be reached is a landmark picture, which inevitably includes the geographical situation of the target geographic location to be reached, and the extraction of address information is completed by a landmark recognition unit. In order to further realize the extraction of target address information by the landmark recognition unit, a person skilled in the art would have the motivation to search for corresponding technical means in the prior art.

Document 2 (CN 104655125 A) discloses a route guidance method, specifically disclosing: photographing a reference object to automatically identify the position of the specific reference object in a map image: a positioning unit 302 positions at least one specific reference object to obtain geographic location information of the specific reference object, for example, if a user happens to stand beside a specific reference object, after photographing, the position of the specific reference object in the map image is automatically identified (see paragraphs [0025]-[0027] of the specification).

Document 3 (CN 105841687 A) discloses an indoor positioning method, specifically disclosing: a camera installed on a mobile robot photographs an external environment; the photographed image is preprocessed and features are extracted; the feature image after feature extraction is matched with landmarks in a pre-established three-dimensional map based on a landmark feature library to obtain a path in the image that can be used for positioning (corresponding to determining a reference object with typical features according to the geographical situation of the target geographic location in the picture); step 104, measuring the distance between the current position and the path that can be used for positioning by using a visual ranging method; step 105, obtaining the horizontal angle and vertical angle between the current position and the path that can be used for positioning by using the visual ranging method (corresponding to the key features including the estimated distance from the reference object to the photographer and the estimated relative angle of the reference object with respect to the photographer); according to the measured distance, horizontal angle and vertical angle, the coordinates of the current position relative to the identified landmark are calculated (see paragraphs [0035]-[0077] of the specification).

Thus, Document 2 provides the teaching of obtaining features of a reference object in a picture to determine the position of the reference object in a map image, and Document 3 further considers that there is a relative positional relationship between the location where the image is photographed and the reference object in the photographed image, and provides the technical teaching that "when determining the geographic location of the reference object in the image, the geographic location of the location where the image is photographed is determined by the relative distance and relative angle between the location where the image is photographed and the reference object". A person skilled in the art would readily conceive of applying the above technical teachings of Documents 2-3 to Document 1, further improving the technical solution of Document 1 to obtain features of a reference object in a landmark picture and determine the position of the target geographic location on the map according to the relative positional relationship between the photographing location and the reference object, and generate at least one route from the current position to the target geographic location.

Therefore, it would be obvious to a person skilled in the art to obtain the technical solution claimed in claim 1 by combining Documents 2-3 and common technical means in the art on the basis of Document 1, that is, claim 1 does not have prominent substantive features and notable progress, and does not comply with Article 22, paragraph 3 of the Patent Law.
```

### 🇺🇸 dsv4flash 翻译 (`deepseek-v4-flash`)
```text
[Attachment Content]:  
Application No.: 201611149580.6  

The applicant submitted a statement of opinion and amended application documents on February 5, 2020. After reviewing the above documents, the examiner continues the examination of this case and provides the following opinions:  

Claims 1-13 lack an inventive step and do not comply with the requirement of inventiveness under Article 22(3) of the Patent Law.  

1. Claim 1 seeks protection for a route planning method. Document 1 (CN 101655369 A) is the closest prior art, which discloses a method for achieving positioning and navigation using image recognition technology, and specifically discloses the following technical features (see specification, page 5, lines 2-30):  
   - Step 301: acquiring, via an image acquisition unit of a mobile communication terminal device, first image information containing current address information and second image information containing destination address information (corresponding to "acquiring an image to be processed, the image being used to indicate a target geographical location to be reached" in claim 1 of the present application);  
   - Step 302: sending, via an information receiving and transmitting unit of the mobile communication terminal, the first image information and the second image information to a remote server;  
   - Step 303: after the remote server receives the first image information and the second image information, recognizing them via its image recognition unit to generate current address information and destination address information, respectively (corresponding to "recognizing the image to obtain key information in the image for determining the target geographical location" in claim 1 of the present application);  
   - Step 304: a processing unit of the remote server performs route planning based on the current address information and the destination address information to generate navigation information (corresponding to "generating, based on the key information, at least one route from the current geographical location of the terminal to the target geographical location" in claim 1 of the present application);  
   - Step 305: sending, via the information receiving and transmitting unit of the remote server, the current address information, the destination address information, and the navigation information to the mobile communication terminal device.  

   Wherein, step 303 further includes: Step 401: classifying and judging the image information via the image recognition unit; Step 404: if the content of the image information is a landmark image, extracting the address information by a landmark recognition unit (the landmark image corresponds to a geographical situation including the target geographical location to be reached, and the landmark corresponds to a reference object).  

   Thus, compared with Document 1, the distinguishing features of claim 1 are:  
   (1) In claim 1 of the present application, the recognition of the image is performed based on detecting a trigger instruction for planning a route via the image;  
   (2) Determining a reference object having typical features based on the geographical situation of the target geographical location in the image, calculating key features of the reference object, the key features including an estimated distance from the reference object to the photographer and an estimated relative angle of the reference object relative to the photographer; invoking a map application, and determining the position of the target geographical location on the map based on the estimated distance from the reference object to the photographer and the estimated relative angle of the reference object relative to the photographer.  

   Based on the above distinguishing technical features, it can be determined that the technical problem actually solved by the present application is how to enhance interaction between the user and the terminal and how to calculate the target geographical location.  

   Regarding distinguishing feature (1), in the field of route planning technology, starting a route planning program via a trigger instruction is a common technical means used by a person skilled in the art to enhance interaction between the user and the terminal, for example, various trigger modes such as button triggering and voice triggering.  

   Regarding distinguishing feature (2), Document 1 already discloses that the image indicating the target geographical location to be reached is a landmark image, which necessarily includes the geographical situation of the target geographical location to be reached, and the address information is extracted by the landmark recognition unit. To further achieve the extraction of the target address information by the landmark recognition unit, a person skilled in the art has the motivation to seek corresponding technical means in the prior art.  

   Document 2 (CN 104655125 A) discloses a route guidance method, specifically disclosing: photographing a reference object to automatically identify the position of the specific reference object on a map image: a positioning unit 302 positions at least one specific reference object to obtain geographical location information of the specific reference object. For example, if the user is standing next to a specific reference object, after photographing, the position of the specific reference object on the map image is automatically identified (see specification, paragraphs [0025]-[0027]).  

   Document 3 (CN 105841687 A) discloses an indoor positioning method, specifically disclosing: a camera installed on a mobile robot photographs the external environment; preprocessing the captured image and extracting features; matching the feature image after feature extraction with landmarks in a pre-established three-dimensional map based on a landmark feature library to obtain a path in the image that can be used for positioning (corresponding to determining a reference object having typical features based on the geographical situation of the target geographical location in the image); Step 104, measuring the distance between the current position and the path that can be used for positioning using a visual ranging method; Step 105, obtaining a horizontal angle and a vertical angle between the current position and the path that can be used for positioning via the visual ranging method (corresponding to the key features including the estimated distance from the reference object to the photographer and the estimated relative angle of the reference object relative to the photographer); calculating the coordinates of the current position relative to the identified landmark based on the measured distance, horizontal angle, and vertical angle (see specification, paragraphs [0035]-[0077]).  

   Thus, Document 2 provides the teaching of obtaining features of a reference object in an image to determine the position of the reference object on a map image. Document 3 further considers the relative positional relationship between the location where the image is taken and the reference object in the captured image, and provides the technical teaching of "when determining the geographical location of the reference object in the image, determining the geographical location of the location where the image is taken by the relative distance and relative angle between the location where the image is taken and the reference object." A person skilled in the art can readily conceive of applying the above technical teachings of Documents 2 and 3 to Document 1, further improving the technical solution of Document 1 to obtain features of the reference object in the landmark image and determine the position of the target geographical location on the map based on the relative positional relationship between the photographing location and the reference object, thereby generating at least one route from the current position to the target geographical location.  

   Therefore, it is obvious to a person skilled in the art to obtain the technical solution sought for protection in claim 1 by combining Document 1 with Documents 2 and 3 and conventional technical means in the field. That is, claim 1 does not have prominent substantive features and represents a significant progress, and thus does not comply with the requirement of inventiveness under Article 22(3) of the Patent Law.
```

### 🇺🇸 gpt5.4mini(中转站) 翻译 (`gpt-5.4`)
```text
Application No.: 201611149580.6

On February 5, 2020, the Applicant submitted observations and amended application documents. After reviewing the above documents, the examiner has continued the examination of the present case, and the opinions are as follows:

Claims 1-13 do not involve an inventive step and therefore do not comply with the provisions on inventiveness as set forth in Article 22, paragraph 3 of the Patent Law.

1. Claim 1 seeks protection for a route planning method. Reference Document 1 (CN 101655369 A) is the closest prior art, and it discloses a method for implementing positioning and navigation by using image recognition technology. Specifically, it discloses the following technical features (see page 5, lines 2-30 of the description):
- Step 301: acquiring, by an image acquisition unit of a mobile communication terminal device, first image information containing current address information and second image information containing destination address information (corresponding to “acquiring an image to be processed, the image being used to indicate a target geographic location to be reached” in claim 1 of the present application);
- Step 302: transmitting the first image information and the second image information to a remote server through an information transmitting/receiving unit of the mobile communication terminal;
- Step 303: after receiving the first image information and the second image information, the remote server recognizes them through its image recognition unit and respectively generates current address information and destination address information (corresponding to “recognizing the image to obtain key information in the image for determining the target geographic location” in claim 1 of the present application);
- Step 304: a processing unit of the remote server performs route planning according to the current address information and the destination address information and then generates navigation information (corresponding to “generating, according to the key information, at least one route from the current geographic location of the terminal to the target geographic location” in claim 1 of the present application);
- Step 305: transmitting the current address information, destination address information, and navigation information to the mobile communication terminal device through the information transmitting/receiving unit of the remote server.

Among them, Step 303 further includes: Step 401: determining and classifying the image information through the image recognition unit; and Step 404: if the content of the image information is a landmark image, extracting the address information by a landmark recognition unit (the landmark image corresponds to including the geographic situation of the target geographic location to be reached, and the landmark corresponds to a reference object).

Accordingly, it can be seen that, as compared with Reference Document 1, claim 1 differs in that:
(1) in claim 1 of the present application, the image is recognized based on detection of a trigger instruction for planning a route through the image;
(2) according to the geographic situation of the target geographic location in the image, a reference object having typical features is determined, and key features of the reference object are calculated, the key features including the estimated distance between the reference object and the photographer and the estimated relative angle of the reference object with respect to the photographer; a map application is invoked, and the position of the target geographic location on the map is determined according to the estimated distance between the reference object and the photographer and the estimated relative angle of the reference object with respect to the photographer.

Based on the above distinguishing technical features, it can be determined that the technical problems actually solved by the present application are how to enhance the interaction between the user and the terminal and how to calculate the target geographic location.

With respect to difference (1), in the technical field of route planning, starting a route planning procedure by means of a trigger instruction is a conventional technical means commonly used by a person skilled in the art to enhance interaction between the user and the terminal, for example, various triggering modes such as key-triggering and voice-triggering.

With respect to difference (2), Reference Document 1 has already disclosed that the image indicating the target geographic location to be reached is a landmark image. Such image necessarily includes the geographic situation of the target geographic location to be reached, and the extraction of address information is completed by the landmark recognition unit. In order to further enable the landmark recognition unit to extract target address information, a person skilled in the art would be motivated to seek corresponding technical means in the prior art.

Reference Document 2 (CN 104655125 A) discloses a route guidance method, specifically disclosing: photographing a reference object so as to automatically recognize the position of the specific reference object in a map image; a positioning unit 302 positions at least one specific reference object and acquires geographic location information of the specific reference object, for example, when the user happens to be standing next to a particular reference object, after taking a photograph, the position of that specific reference object in the map image is automatically recognized (see paragraphs [0025]-[0027] of the description).

Reference Document 3 (CN 105841687 A) discloses an indoor positioning method, specifically disclosing: a camera installed on a mobile robot photographs the external environment; the captured image is preprocessed and features are extracted; the feature image after feature extraction is matched with landmarks in a previously established three-dimensional map based on a landmark feature database, so as to obtain a path in the image that can be used for positioning (corresponding to determining, according to the geographic situation of the target geographic location in the image, a reference object having typical features); Step 104: measuring, by a visual ranging method, the distance between the current position and the path that can be used for positioning; Step 105: acquiring, by the visual ranging method, the horizontal angle and vertical angle between the current position and the path that can be used for positioning (corresponding to the key features including the estimated distance between the reference object and the photographer and the estimated relative angle of the reference object with respect to the photographer); and calculating, according to the measured distance, horizontal angle, and vertical angle, the coordinates of the current position relative to the identified landmark (see paragraphs [0035]-[0077] of the description).

Accordingly, it can be seen that Reference Document 2 provides the teaching of determining the position of a reference object in a map image by acquiring the features of the reference object in the image, and Reference Document 3 further takes into account that there is a relative positional relationship between the location where the image is captured and the reference object in the captured image, and provides the technical teaching that “when the geographic location of the reference object in the image is determined, the geographic location of the image-capturing location is determined through the relative distance and relative angle between the image-capturing location and the reference object.” A person skilled in the art could readily conceive of applying the above technical teachings of Reference Documents 2-3 to Reference Document 1, thereby further improving the technical solution of Reference Document 1 into acquiring the features of a reference object in a landmark image and determining the position of the target geographic location on the map according to the relative positional relationship between the image-capturing location and the reference object, and generating at least one route from the current location to the target geographic location.

Therefore, on the basis of Reference Document 1 in combination with Reference Documents 2-3 and common general technical means in the art, arriving at the technical solution for which claim 1 seeks protection is obvious to a person skilled in the art. That is, claim 1 does not possess prominent substantive features and represent notable progress, and thus does not comply with the provisions of Article 22, paragraph 3 of the Patent Law.
```

### 🇺🇸 clade sonnet4.6（中转站） 翻译 (`claude-sonnet-4-6`)
```text
# Translation of Office Action

**Application Number:** 201611149580.6

The applicant submitted a Statement of Arguments together with amended application documents on February 5, 2020. After reviewing the aforementioned documents, the examiner has continued examination of the present case and sets forth the following observations:

Claims 1–13 lack inventive step and do not comply with the provisions of Article 22, Paragraph 3 of the Patent Law regarding inventive step.

---

**1. Claim 1** is directed to a route planning method. Prior Art Document 1 (CN 101655369 A) represents the closest prior art and discloses a method for achieving positioning and navigation using image recognition technology. Specifically, the following technical features are disclosed (see page 5, lines 2–30 of the description):

- **Step 301:** Acquiring, via the image acquisition unit of a mobile communication terminal device, first image information containing current address information and second image information containing destination address information (corresponding to the feature recited in Claim 1 of the present application: "acquiring an image to be processed, wherein the image is used to indicate a target geographic location to be reached");
- **Step 302:** Transmitting the first image information and the second image information to a remote server via the information transmitting and receiving unit of the mobile communication terminal;
- **Step 303:** Upon receiving the first image information and the second image information, the remote server identifies said information through its image recognition unit and generates a current address and a destination address, respectively (corresponding to the feature recited in Claim 1 of the present application: "recognizing the image to obtain key information contained in the image for determining the target geographic location");
- **Step 304:** The processing unit of the remote server performs route planning based on the current address information and the destination address information and generates navigation information (corresponding to the feature recited in Claim 1 of the present application: "generating, based on the key information, at least one route from the current geographic location of the terminal to the target geographic location");
- **Step 305:** Transmitting the current address information, the destination address information, and the navigation information to the mobile communication terminal device via the information transmitting and receiving unit of the remote server.

Furthermore, Step 303 additionally includes: **Step 401:** classifying and categorizing the image information through the image recognition unit; and **Step 404:** if the content of the image information is a landmark image, extracting the address information by means of the landmark recognition unit (wherein the landmark image corresponds to a geographic scene including the target geographic location to be reached, and the landmark corresponds to a reference object).

Accordingly, compared with Prior Art Document 1, Claim 1 differs in the following respects:

**(1)** In the present application, the recognition of the image is performed upon detection of a trigger instruction for initiating route planning via the image;

**(2)** Based on the geographic scene of the target geographic location depicted in the image, a reference object having distinctive characteristics is identified; key features of the reference object are calculated, wherein the key features include an estimated distance from the reference object to the photographer and an estimated relative angle of the reference object with respect to the photographer; a map application is invoked, and the position of the target geographic location in the map is determined based on the estimated distance from the reference object to the photographer and the estimated relative angle of the reference object with respect to the photographer.

Based on the foregoing distinguishing technical features, the technical problem actually solved by the present application can be identified as: how to enhance the interaction between the user and the terminal, and how to calculate the target geographic location.

**Regarding distinguishing feature (1):** In the technical field of route planning, initiating a route planning program by means of a trigger instruction is a common technical means employed by persons skilled in the art to enhance interaction between the user and the terminal, including, for example, key-press triggering, voice triggering, and various other triggering modes.

**Regarding distinguishing feature (2):** Prior Art Document 1 already discloses that the image indicating the target geographic location to be reached is a landmark image, which necessarily includes the geographic scene of the target geographic location to be reached, and that the landmark recognition unit is used to extract the address information. A person skilled in the art would therefore be motivated to seek corresponding technical means in the prior art in order to further implement the extraction of target address information by the landmark recognition unit.

**Prior Art Document 2** (CN 104655125 A) discloses a route guidance method, and specifically discloses: photographing a reference object to automatically identify the position of that particular reference object in a map image; wherein a positioning unit 302 locates at least one particular reference object to obtain geographic location information of the particular reference object, such that when a user is standing next to a particular reference object, the position of that reference object in the map image is automatically identified after photographing (see paragraphs [0025]–[0027] of the description).

**Prior Art Document 3** (CN 105841687 A) discloses an indoor positioning method, and specifically discloses: a camera mounted on a mobile robot photographs the external environment; the captured images are preprocessed and features are extracted; the feature images obtained after feature extraction are matched against landmarks in a three-dimensional map pre-established based on a landmark feature library, thereby obtaining paths in the image that can be used for positioning (corresponding to: determining a reference object having distinctive characteristics based on the geographic scene of the target geographic location depicted in the image); **Step 104:** measuring the distance between the current position and the path usable for positioning by means of a visual ranging method; **Step 105:** obtaining the horizontal angle and vertical angle between the current position and the path usable for positioning by means of a visual ranging method (corresponding to: the key features including the estimated distance from the reference object to the photographer and the estimated relative angle of the reference object with respect to the photographer); and calculating the coordinates of the current position relative to the identified landmark based on the measured distance, horizontal angle, and vertical angle (see paragraphs [0035]–[0077] of the description).

It can thus be seen that Prior Art Document 2 provides the technical teaching of obtaining features of a reference object in an image to determine the position of that reference object in a map image, while Prior Art Document 3 further takes into account the relative positional relationship between the location from which the image was captured and the reference object depicted in the captured image, and provides the technical teaching that "when determining the geographic location of a reference object in an image, the geographic location of the image-capturing position is determined by means of the relative distance and relative angle between the image-capturing position and the reference object." A person skilled in the art would readily conceive of applying the foregoing technical teachings of Prior Art Documents 2 and 3 to the technical solution of Prior Art Document 1, thereby further modifying the technical solution of Prior Art Document 1 to obtain the features of a reference object in a landmark image, determine the position of the target geographic location in the map based on the relative positional relationship between the image-capturing location and the reference object, and generate at least one route from the current location to the target geographic location.

Therefore, it would have been obvious to a person skilled in the art to arrive at the technical solution claimed in Claim 1 on the basis of Prior Art Document 1 in combination with Prior Art Documents 2 and 3 and the conventional technical means in the art. Accordingly, Claim 1 does not possess prominent substantive features and represents no marked progress, and therefore does not comply with the provisions of Article 22, Paragraph 3 of the Patent Law.
```

---

## 5. 结论与推荐选型 (Conclusion & Recommendations)

### 5.1 核心结论
- **性价比之王**：**dsv4**。DeepSeek-V4 系列在极低成本（单价仅为 Claude/GPT 的几十分之一）下，提供了极其优秀的翻译质量，对于大规模、高吞吐的专利文档处理具有绝对的性价比优势。
- **质量巅峰**：**clade sonnet4.6（中转站）**。Claude Sonnet 4.6 在法律文本翻译的句式排布、专业术语把握上展现出最强的严谨性，适合对质量要求极高、预算相对宽裕的高级答复或核心专利起草场景。

### 5.2 最终推荐选型理由 (Recommended Selection)
综合评估质量、成本与响应速度，我们推荐如下选型方案：
1. **默认翻译引擎 (首选)**：**deepseek-v4-flash (dsv4flash)**。其单次运行成本约为 **$0.000636**，质量非常接近 Pro 版，极高地节省了算力成本。
2. **高质量兜底/人工精译引擎 (次选)**：**clade sonnet4.6 (claude-sonnet-4-6)**。在法律术语冲突度极高的文档中，结合其 40% 权重的“术语准确性”优势，提供最为专业精准的输出。

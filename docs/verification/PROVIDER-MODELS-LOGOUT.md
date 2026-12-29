# Windows 提供商模型列表与原生退出登录

Pakka GUI 0.1.1-alpha02 在 Windows x64 上使用隔离的原生窗口、独立数据目录和真实本机 Pakka 进程验收。模型服务使用可记录请求的回环端点。

- 设置中成功读取提供商账户。点击「获取提供商模型列表」后，端点收到模型列表 GET，新发现的自定义模型 ID 可以直接带入新增表单。Runtime 测试确认读取前后模型配置字节一致，无管理权限的访问产生零次提供商请求。OpenAI 兼容、Anthropic、Gemini 和 Mistral 列表及两种分页格式通过隔离测试。
- 默认本机实例接管后同时存在首次启动的 Owner 登录和 GUI 登录。显式退出并重新进入后，两条授权中的 Owner ID 保持一致，旧 GUI 登录在服务端失效。隔离实例中单独撤销 Owner 登录后再走一轮，同一页面前后都只有一条，当前授权 ID 已变化。关闭窗口并重开则复用原授权。
- GUI 工作区类型检查通过，JavaScript 95 项、Rust 30 项通过。Pakka 四个定向测试文件共 22 项通过，固定发行装配、类型检查和包边界检查通过。Windows EXE 和 NSIS ProductVersion 为 `0.1.1-alpha02`，MSI ProductVersion 为 `0.1.2`。

本地证据包 `provider-models-alpha02.zip` 的 SHA-256 为 `b7a6ea7851ed678d8e09ccb54d0a6140106cc9bd5e243b9a245c29ecddb236f6`。

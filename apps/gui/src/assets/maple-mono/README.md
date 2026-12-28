# Maple Mono CN Regular

[Maple Mono v7.9](https://github.com/subframe7536/maple-font/releases/tag/v7.9) · [SIL Open Font License 1.1](LICENSE.txt) · Copyright 2022 The Maple Mono Project Authors.

用于「提供商兼容性」的路径、值和逐字段对照，以及工作目录的地址输入、回填和选定路径。仅在遇到对应字形时由 WebView 加载本地字体，保留系统等宽回退。构建时随字体分发 `assets/app/licenses/MapleMono-CN-OFL.txt`。

来源为官方发行包 `MapleMono-CN.zip`（SHA-256 `cb1e79b2c23dff772ae351784ef2b84454a61b3920e9b20bd5db4bf207e4472d`）中的 Regular。以 fontTools 4.61.0 读取原 TTF，设置 `font.flavor = "woff2"` 后保存，保留字形、度量和 hinting。分发的 `MapleMono-CN-Regular.woff2` SHA-256 为 `259bfeebf3f79707ee91c06f675fc4dfa6f9d0766d2834c52ea18afe0816dff7`。升级时同步检查许可、编码覆盖、实际字形和回退。

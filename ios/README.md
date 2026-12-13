# 慎独 · iPhone 个人版

支持 iOS 16.0 及以上的 iPhone。安装包供个人签名使用。首次启动需要一台手机能通过 HTTPS 访问的慎独服务器。

## 从 1.0 升级

建议先保存草稿，用与上次相同的签名配置安装 1.1.0，再升级服务器。1.0 使用网站原先的手机界面，服务器升级后它会显示电脑版。1.1.0 内置 iPhone 界面，可连接上一个网站版本和当前版本。账号、复盘、收支与备份继续由原服务器管理。

## 安装与连接

1. 从 [iPhone 构建记录](https://github.com/hikling/shendu-v1/actions/workflows/ios-personal.yml) 打开对应提交的成功任务，下载并解压 `Shendu-iPhone-unsigned`。用同目录的 SHA-256 文件核对 IPA，然后用自己的证书签名安装。包内不含个人站点地址、账号、证书或描述文件。
2. 打开「慎独」，填写平时登录的 HTTPS 地址，轻点「连接慎独」。只保存协议、主机和端口。粘贴复盘链接时会舍弃记录路径、查询参数和片段。
3. 使用原有慎独账号登录。App 使用独立的 WebKit 会话，需要联网。换服务器前先保存草稿。如需清除旧站点会话，先在旧站点退出登录。
4. 轻点右上角头像，在「偏好设置」里打开「服务器与显示设置」。也可以长按主屏幕上的慎独图标选择同名选项。可以切换「流畅优先」，当前输入会保留。

## 使用

常用页面的五项底栏和复盘内的章节操作栏在滚动时常驻。轻点章数打开目录。顶部「保存」直接保存草稿，结果显示在日期旁。页面缩放固定为 100%，输入时根据键盘和安全区调整可见范围。

对话框在当前可视区域居中，长表单可在框内滚动。流畅模式减少列表和卡片的实时模糊，弹窗仍保留虚化遮罩。系统开启降低透明度时，客户端使用实色背景。

## 构建与验证

在安装了 Xcode、iOS SDK、iPhone 模拟器、Node.js 24 和 Python 3 的 Mac 上，从仓库根目录依次运行以下命令。

```sh
(cd shendu && npm ci --ignore-scripts --no-audit --no-fund && npm exec --offline -- vite build)
bash ios/build.sh
bash ios/Tests/simulator.sh
```

第一步构建共享控件。第二步将 `ios/Web/entry.js`、专用布局和共享业务模块打包到 `ios/build/Client`，运行客户端测试并生成 `ios/build/Shendu-iPhone-unsigned.ipa` 和校验文件。第三步用临时 HTTPS 服务、示例账号和专用模拟器验证两种显示模式、弹窗、会话保持、章节切换、单次点按和捏合缩放。测试后删除临时模拟器，测试代码和示例记录不会打入 IPA。

直接用 Xcode 打开工程前，需要先完成共享控件构建并执行 `node ios/build-client.mjs`。修改界面资源后重新执行该命令。检查下载的安装包可运行以下命令。

```sh
python3 ios/Tests/verify_ipa.py ios/build/Shendu-iPhone-unsigned.ipa
```

## 与网站的边界

网站入口为 `shendu/public/desktop.js`。App 在用户设置的 HTTPS 站点中用 WKWebView 加载主文档，通过 WebKit 资源规则排除网站的桌面入口、旧手机入口和外部样式表，运行安装包内的界面。账号验证、API、图片、字体、收据识别与导出仍使用原站点及原有权限。变更 API、共享模块或入口路径时需要同时检查两个客户端。

GitHub Actions 在 `main` 和 `codex/ios-personal-ipa` 收到相关改动时运行，也支持手动构建。未签名 IPA 保留 3 天，模拟器截图保留 1 天。Linux 安装镜像沿用原来的发布流程。

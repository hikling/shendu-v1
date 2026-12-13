# 慎独 · iPhone 个人版

这份客户端面向 iOS 16.0 及以上的 iPhone。安装包供自己签名后使用，首次连接需要一台已经部署好慎独、且可从手机通过 HTTPS 访问的服务器。

## 安装与连接

1. 下载 `Shendu-iPhone-unsigned.ipa`，在可信的签名工具里用自己的签名安装。包内没有证书、描述文件或账号。
2. 在 iPhone 上打开「慎独」，填写平时登录的 HTTPS 站点，点「连接慎独」。地址只保留协议、主机和端口。复制某篇复盘的完整链接时，复盘路径和查询参数会被舍弃。
3. 使用原有慎独账号登录。App 使用独立的 WebKit 会话，首次打开可能需要重新登录。账号和复盘仍由自己的服务器管理，网站功能需要联网。
4. 双指长按页面，或长按主屏幕上的慎独图标并选择「服务器与显示设置」。开关「流畅优先」可直接调整当前页面。换服务器前请保存草稿，切换前如需清除旧站点会话，请先在旧站点退出登录。

默认的流畅模式保留配色、半透明边框和浅渐变，减少大面积实时背景模糊，并让复盘章节的进出动画直接完成。关闭后恢复网站本来的动效，继续遵守系统与站点的减少动态效果设置。网页由系统 WKWebView 显示，连接、错误恢复、文件分享和后台遮挡使用原生界面。

## 构建和检查

在装有 Xcode、iOS SDK、Node.js 和 Python 3 的 Mac 上，从完整仓库根目录运行以下命令。

```sh
bash ios/build.sh
(cd shendu && npm ci --ignore-scripts --no-audit --no-fund && npm exec --offline -- vite build)
bash ios/Tests/simulator.sh
```

第一条命令运行站点地址和流畅模式测试，创建 `ios/build/Shendu-iPhone-unsigned.ipa` 与 SHA-256 文件。第二条准备测试所需的网页资源。第三条在临时 iPhone 模拟器中打开当前仓库的手机端，用本机 HTTPS 和模拟账号验证两种显示模式、站点会话和复盘切章。测试页面与记录都不会进入安装包。模拟器会在测试结束时移除。

`ios/Tests/verify_ipa.py` 检查包内的 iPhone 真机架构、最低系统版本、图标、可执行权限、签名缺失和流畅模式资源与源码的一致性。

```sh
python3 ios/Tests/verify_ipa.py ios/build/Shendu-iPhone-unsigned.ipa
```

此分支的构建流程只监听 `codex/ios-personal-ipa` 上客户端和相应工作流的变化。构建包临时保留 3 天，模拟器截图保留 1 天。请勿在代码、提交、工作流或构建产物中加入个人站点地址、证书或备份。

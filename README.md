<div align="center">

# 慎独 · Shendu

**今天写下计划，过几天再看实际发生了什么。**

自托管的个人复盘工具，用电脑整理思路，用 iPhone 随时记录。

[下载与更新说明](https://github.com/hikling/shendu-v1/releases)　·　[部署到服务器](#debian-1213-服务器部署)　·　[安装 iPhone 版](#iphone-个人版)　·　[更新站点](#更新现有-shendu-v1-部署)　·　[备份与恢复](#备份与恢复)　·　[本地运行](#本地运行)

![慎独电脑版与 iPhone 版，展示六种复盘入口和按日期回看的行动记录，内容为演示数据](docs/shendu-preview.jpg)

</div>

## 选择适合你的入口

| 设备 | 如何开始 |
| :--- | :--- |
| 电脑浏览器 | 打开已部署的慎独站点。第一次搭建请看[服务器部署](#debian-1213-服务器部署)。 |
| iPhone · iOS 16+ | [下载 1.1.18 未签名 IPA][ipa] · [校验文件][ipa-check]。需自行签名，连接同一个 HTTPS 站点。 |
| Linux 服务器 | 安装脚本会选择与源码匹配的 amd64 或 arm64 镜像。[查看镜像与中文说明][release] |

**这次更新**　恢复备份后，两端会重新核对复盘正文。登录过期时，重新登录同一账户可继续填写行动验证。收支切换月份或年份失败时，会明确提示重试，避免把上期账目看成本期数据。

## 从一件小事开始

| 写下事实 | 定好行动 | 回来验证 |
| :--- | :--- | :--- |
| 晚上想读书，最后却刷了半小时手机。 | 睡前把手机放在客厅，读完一章。 | 连续试了三晚，读完两章。下周继续把手机留在客厅。 |

- **复盘**　从每日、每周、每月、90 天、年度和重大决策中选择。问题可以自定义，历史记录保留当时的模板。
- **验证**　给行动约一个回看日期。到时对照原计划，写下结果和调整。历史记录可以按关键词、类型和时间查找。
- **收支**　输入 `60 打车`，或导入付款截图，在设备上识别、核对后入账。支持收入、退款和月度、年度统计。[收支与截图存储](docs/finance.md)
- **纪念日**　在同一本日历里查看生日、纪念日、倒计时和每日复盘状态，支持农历与节气。

> 草稿可以修改或删除。复盘提交后会锁定，无法再编辑或删除。行动验证也会保留实际提交时间。

## Debian 12/13 服务器部署

准备一台 **amd64 或 arm64** 服务器。将域名解析到服务器，开放 TCP 80 和 443 端口，在 root 终端执行以下命令。

```sh
curl -fsSL https://raw.githubusercontent.com/hikling/shendu-v1/main/install.sh -o shendu-install.sh && sh shendu-install.sh
```

按提示输入**已解析到这台服务器的真实域名**，只填域名，省略协议和路径。脚本默认安装到 `/opt/shendu-v1`，下载并校验对应架构的[预构建镜像](https://github.com/hikling/shendu-v1/releases/latest)，通过 Docker Compose 和 Caddy 启动 HTTPS 站点。

**请立即注册第一个账户。** 它将成为超级管理员，公开注册随后自动关闭。

<details>
<summary>缺少 curl、安装中断或需要迁移旧站</summary>

如果系统没有 curl，先安装它，再执行上面的命令。

```sh
apt-get update && apt-get install -y curl
```

如果首次安装中断，且默认目录已是本仓库的干净 main 分支，先停止旧安装进程，再执行以下命令。

```sh
cd /opt/shendu-v1 && git -c core.fileMode=false pull --ff-only && sh shendu/scripts/install.sh
```

有本地修改时，请先保留改动。从旧 Shendu 或 ZIP 部署迁移时，请先阅读[迁移与回退指南](UPGRADING.md)。

[完整部署指南](docs/deployment.md) · [常见故障](docs/deployment.md#故障处理)

</details>

## iPhone 个人版

需要 **iOS 16 或以上版本**、可访问的 HTTPS 站点和自己的签名证书。

1. 从[本版发布页][release]下载 `Shendu-iPhone-unsigned.ipa` 和同名的 `.sha256` 文件。
2. 签名前核对文件的 SHA-256，再用自己的证书签名安装。升级已有 App 时，先保存草稿，再沿用原签名配置。
3. 打开 App，填入电脑使用的站点地址，登录同一账户。[安装、升级与自行构建](ios/README.md)

两端共用服务器。**换设备前先保存草稿**，回到前台或恢复网络时会检查更新。正在编辑的内容会保留在当前设备。网页更新后，iPhone 内置界面仍需安装新版 IPA 才会更新。

## 更新现有 shendu-v1 部署

在服务器的 root 终端运行。自定义安装目录时，请替换下方路径。

```sh
sh /opt/shendu-v1/update.sh
```

建议按提示先创建整站快照。看到「更新完成」后刷新网页。旧版本的下载附件可能已清理，需要回退时请提前保留对应镜像、校验文件和数据快照。[更新与排错](docs/deployment.md#更新与检查)

## 备份与恢复

| 想保留什么 | 在哪里操作 | 文件 |
| :--- | :--- | :--- |
| 自己的复盘、设置、收支与纪念日 | 「数据备份」中手动导出，或配置 WebDAV / S3 定时备份 | `.shendu` |
| 全站账户与资料 | 超级管理员在网页中导出整站备份 | `.shendu-site` |
| 整个数据库和配套主密钥 | 在服务器运行[快照脚本](docs/deployment.md#服务器整站快照) | `.shendu-db` |

- **恢复前**　先导出现有数据，再核对备份所属账户、预览和覆盖范围。预览后若另一端保存了新内容，请重新校验。若页面提示已恢复但加载失败，只需重新加载。
- **保管密码**　备份与密码分开存放。改密前生成的文件仍需旧密码。升级时保留 `.env`、`data/`、原主密钥与 Caddy 卷。
- **另存原图**　R2 / S3 中的收支凭证图片需要单独备份。外部备份会读回加密文件进行校验，目标需要读写权限。
- **本机缓存**　iPhone 的「偏好设置」可管理缓存。清理缓存不会删除服务器记录，也不会恢复已从存储桶中移除的原图。

[备份及恢复说明](docs/deployment.md#数据与备份) · [服务器管理员能看到什么](docs/deployment.md#加密与账户归属)

## 本地运行

需要 Git 与 Node.js 22.13 以上版本，推荐 Node.js 24。

```sh
git clone https://github.com/hikling/shendu-v1.git
cd shendu-v1/shendu
npm ci
npm start
```

打开 <http://localhost:3000>。首次运行会构建前端，在 `shendu/data/` 创建 SQLite 数据库和内部主密钥。

<details>
<summary>开发、测试与项目文档</summary>

在 `shendu/` 中执行 `npm run dev` 进行开发，`npm run build` 单独构建前端。提交前运行以下检查。

```sh
npm run check
npm test
```

| 主题 | 文档 |
| :--- | :--- |
| 产品与界面 | [产品方向](PRODUCT.md) · [设计约定](DESIGN.md) · [交互说明](UX-CONTRACT.md) · [组件接入](docs/shadcn-adoption.md) |
| 部署与维护 | [环境配置](docs/deployment.md#环境配置) · [安全检查记录](docs/security-audit.md) · [开发与交接](HANDOVER.md) |
| 资源与许可 | [插画来源](art/record-library/README.md) · [第三方声明](THIRD-PARTY-NOTICES.md) |

</details>

[release]: https://github.com/hikling/shendu-v1/releases/tag/deploy-0bd5ca1c01a78a74f17117d78b004c14e92f1996
[ipa]: https://github.com/hikling/shendu-v1/releases/download/deploy-0bd5ca1c01a78a74f17117d78b004c14e92f1996/Shendu-iPhone-unsigned.ipa
[ipa-check]: https://github.com/hikling/shendu-v1/releases/download/deploy-0bd5ca1c01a78a74f17117d78b004c14e92f1996/Shendu-iPhone-unsigned.ipa.sha256

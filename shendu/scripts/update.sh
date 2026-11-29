#!/bin/sh
set -eu

umask 077

fail() {
  echo "更新失败：$*" >&2
  exit 1
}

if [ "$(id -u)" -ne 0 ]; then
  fail "请先执行 su - 进入 root 账户，再运行本脚本。"
fi

requested_repo="${1:-}"
if [ -n "$requested_repo" ]; then
  repo_dir="$(CDPATH= cd -- "$requested_repo" 2>/dev/null && pwd)" || fail "找不到项目目录：$requested_repo"
else
  script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
  app_dir_from_script="$(CDPATH= cd -- "$script_dir/.." && pwd)"
  repo_dir="$(CDPATH= cd -- "$app_dir_from_script/.." && pwd)"
fi

# Git 更新可能替换正在执行的脚本，因此先用临时副本重新执行。
if [ "${SHENDU_UPDATE_REEXEC:-0}" != "1" ]; then
  update_copy="$(mktemp /tmp/shendu-update.XXXXXX)"
  cp "$0" "$update_copy"
  chmod 700 "$update_copy"
  SHENDU_UPDATE_REEXEC=1 exec sh "$update_copy" "$repo_dir" "$update_copy"
fi

update_copy="${2:-}"
cleanup() {
  if [ -n "$update_copy" ] && [ -f "$update_copy" ]; then
    rm -f -- "$update_copy"
  fi
  if [ "${update_lock_acquired:-0}" = "1" ] && [ -n "${update_lock_dir:-}" ] && [ -d "$update_lock_dir" ]; then
    rmdir -- "$update_lock_dir" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' HUP INT TERM

app_dir="$repo_dir/shendu"
git_in_repo() {
  # 旧版安装文档要求 chmod +x，部分服务器因此只有脚本权限位发生变化。
  # 部署更新只比较文件内容，忽略 chmod 产生的权限差异。
  git -c safe.directory="$repo_dir" -c core.fileMode=false -C "$repo_dir" "$@"
}

command -v git >/dev/null 2>&1 || fail "服务器没有安装 git。请先执行：apt update && apt install -y git"
[ ! -L "$repo_dir" ] && [ -d "$repo_dir/.git" ] && [ ! -L "$repo_dir/.git" ] || fail "$repo_dir 不是 Git 克隆目录。ZIP 解压版不能执行 git pull，请按 README 的“ZIP 旧部署迁移”处理。"
if [ -r /proc/self/status ] && LC_ALL=C awk '/^Uid:/ { exit ($2 != 0) }' /proc/self/status 2>/dev/null; then
  [ "$(stat -c %u "$repo_dir")" -eq 0 ] && [ "$(stat -c %u "$repo_dir/.git")" -eq 0 ] || fail "$repo_dir 或其 .git 目录不属于 root，已拒绝更新。"
fi
[ -f "$app_dir/compose.yaml" ] || fail "缺少 $app_dir/compose.yaml，项目目录可能填写错误。"
[ -f "$app_dir/.env" ] || fail "缺少 $app_dir/.env。为防止覆盖域名与加密密钥，脚本已停止。"
origin="$(git_in_repo config --get remote.origin.url)" || fail '无法确认项目的仓库来源。'
case "$origin" in
  https://github.com/hikling/shendu-v1|https://github.com/hikling/shendu-v1.git|git@github.com:hikling/shendu-v1.git) ;;
  *) fail '当前目录的 origin 不是 hikling/shendu-v1，未执行备份、拉取或容器更新。' ;;
esac
host_runtime_dir="$app_dir/.host-runtime"
[ ! -L "$host_runtime_dir" ] || fail "$host_runtime_dir 不能是符号链接。"
mkdir -p "$host_runtime_dir"
chmod 700 "$host_runtime_dir"
update_lock_dir="$host_runtime_dir/.update.lock"
if ! mkdir "$update_lock_dir" 2>/dev/null; then
  fail "检测到另一个更新任务正在运行。如果确认没有更新进程，请删除 $update_lock_dir 后重试。"
fi
update_lock_acquired=1

branch="$(git_in_repo symbolic-ref --quiet --short HEAD 2>/dev/null || true)"
[ "$branch" = "main" ] || fail "当前分支是 ${branch:-游离状态}，不是 main。请先确认服务器上的代码来源。"

if ! git_in_repo diff --quiet || ! git_in_repo diff --cached --quiet; then
  git_in_repo status --short >&2
  fail "检测到受版本控制文件的内容被修改。上方已列出文件；请按 README 的“服务器存在本地代码修改”处理。"
fi

if [ ! -f "$app_dir/data/backup-master.key" ]; then
  echo "警告：没有找到 data/backup-master.key。请确认这是尚未首次启动的新站；已有数据的站点不要继续丢失该文件。" >&2
fi

command -v docker >/dev/null 2>&1 || fail "没有找到 Docker。请重新运行 scripts/install.sh 安装 Docker。"
docker compose version >/dev/null 2>&1 || fail "没有找到 Docker Compose v2 插件。"

cd "$app_dir"
echo "[1/7] 校验 Compose 与本机配置……"
docker compose config >/dev/null

echo "[2/7] 选择是否创建更新前整站备份……"
backup_choice="${SHENDU_BACKUP_BEFORE_UPDATE:-}"
backup_interactive=0
if [ -z "$backup_choice" ]; then
  if [ -t 0 ]; then
    backup_interactive=1
  else
    backup_choice="no"
    echo "当前为非交互运行，未收到备份确认，已跳过整站备份。"
  fi
fi

while :; do
  if [ "$backup_interactive" = 1 ]; then
    printf "是否先备份全站数据？输入 y 确认备份，输入 n 或直接回车跳过 [y/N]："
    if ! IFS= read -r backup_choice; then
      fail "未能读取备份选择，已停止更新。请重新运行，或设置 SHENDU_BACKUP_BEFORE_UPDATE=y 确认备份。"
    fi
  fi
  # Terminal paste/CRLF may leave invisible whitespace. Normalize this choice
  # only; snapshot password bytes must never pass through this filter.
  backup_choice="$(printf '%s' "$backup_choice" | LC_ALL=C sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
  case "$backup_choice" in
    [Yy]|[Yy][Ee][Ss]|1|是) backup_choice=yes; break ;;
    [Nn]|[Nn][Oo]|0|否|'') backup_choice=no; break ;;
    *)
      if [ "$backup_interactive" = 1 ]; then
        echo "备份选项无效，请只输入 y 或 n，然后按回车。" >&2
      else
        fail "SHENDU_BACKUP_BEFORE_UPDATE 无效。请设置为 y 确认备份，或 n 跳过。"
      fi
      ;;
  esac
done

case "$backup_choice" in
  yes)
    if ! sh "$app_dir/scripts/site-backup.sh" "$app_dir/backups" pre-update; then
      fail "无法创建更新前整站备份；代码和容器均未更新。"
    fi
    ;;
  no)
    echo "已按选择跳过整站备份，继续更新。"
    ;;
esac

old_full_commit="$(git_in_repo rev-parse HEAD)"
old_commit="$(git_in_repo rev-parse --short HEAD)"
echo "[3/7] 拉取 GitHub main 分支……"
git_in_repo fetch --prune origin main || fail '无法拉取 GitHub main 分支。'
remote_commit="$(git_in_repo rev-parse --verify 'FETCH_HEAD^{commit}')" || fail '无法确认 GitHub main 分支的提交。'
git_in_repo merge-base --is-ancestor "$old_full_commit" "$remote_commit" || fail '服务器的 main 包含 GitHub main 上没有的提交，已停止更新。'
git_in_repo merge --ff-only --no-overwrite-ignore "$remote_commit" || fail '无法安全合并新版代码，请检查服务器上的本地文件是否与新版路径冲突。'
new_full_commit="$(git_in_repo rev-parse HEAD)"
new_commit="$(git_in_repo rev-parse --short HEAD)"
caddyfile_changed=0
if [ "$old_full_commit" != "$new_full_commit" ] && ! git_in_repo diff --quiet "$old_full_commit" "$new_full_commit" -- shendu/Caddyfile; then
  caddyfile_changed=1
fi

fail_before_restart() {
  reason="$1"
  if [ "$old_full_commit" = "$new_full_commit" ]; then
    fail "$reason。本次未重建容器。"
  fi
  if [ "$(git_in_repo rev-parse HEAD)" = "$new_full_commit" ] &&
     [ "$(git_in_repo symbolic-ref --quiet --short HEAD)" = main ] &&
     git_in_repo diff --quiet HEAD -- &&
     git_in_repo reset --keep "$old_full_commit" >/dev/null; then
    fail "$reason，已恢复原代码版本。本次未重建容器。"
  fi
  fail "$reason，未能恢复原代码版本，请检查服务器上的 Git 状态。本次未重建容器。"
}

if [ "${SHENDU_UPDATE_GIT_ONLY:-0}" = "1" ]; then
  echo "Git 更新测试通过：$old_commit -> $new_commit"
  exit 0
fi

echo "[4/7] 用新版代码再次校验 Compose……"
if ! docker compose config >/dev/null; then
  fail_before_restart '新版 Compose 配置校验失败'
fi

echo "[5/7] 拉取新版 Caddy 镜像（当前网站继续运行）……"
if ! docker compose pull caddy; then
  fail_before_restart 'Caddy 镜像拉取失败'
fi

echo "[6/7] 准备已通过 CI 的应用镜像（当前网站继续运行）……"
if ! sh "$app_dir/scripts/prepare-image.sh"; then
  fail_before_restart '镜像准备失败'
fi

echo "[7/7] 启动新版应用并等待健康检查……"
docker compose up -d --no-deps shendu
attempt=0
health=""
container_status=""
while [ "$attempt" -lt 60 ]; do
  state_info="$(docker inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}' shendu 2>/dev/null || true)"
  case "$state_info" in
    *'|'*)
      container_status="${state_info%%|*}"
      health="${state_info#*|}"
      [ -n "$health" ] || health="$container_status"
      ;;
    *)
      container_status="$state_info"
      health="$state_info"
      ;;
  esac
  if [ "$health" = "healthy" ] && { [ "$container_status" = "running" ] || [ "$container_status" = "healthy" ]; }; then
    break
  fi
  case "$container_status" in
    exited|dead)
      docker compose logs --tail=160 shendu >&2 || true
      fail "shendu 容器已经退出。上方是错误日志。"
      ;;
  esac
  attempt=$((attempt + 1))
  sleep 2
done

if [ "$health" != "healthy" ]; then
  docker compose logs --tail=160 shendu >&2 || true
  fail "等待 120 秒后应用仍未通过健康检查（当前状态：${container_status:-未知}/${health:-未知}）。"
fi

echo "应用健康检查通过，正在启动完整服务并清理旧容器……"
docker compose up -d --remove-orphans
caddy_mount_matches() {
  caddy_mount_error='找不到当前部署的 Caddy 容器'
  caddy_container="$(docker compose ps -q caddy)" && [ -n "$caddy_container" ] || return 1

  # Use the bind source selected by Compose, including host-specific overrides.
  caddy_mount_error='找不到 Caddy 配置在本机的挂载文件'
  caddy_config_path="$(docker inspect --format '{{range .Mounts}}{{if and (eq .Type "bind") (eq .Destination "/etc/caddy/Caddyfile")}}{{println .Source}}{{end}}{{end}}' "$caddy_container")" || return 1
  [ -f "$caddy_config_path" ] || return 1

  caddy_mount_error='无法读取 Caddy 的本机或容器内配置'
  host_digest="$(sha256sum < "$caddy_config_path")" || return 1
  mounted_digest="$(docker exec "$caddy_container" sha256sum /etc/caddy/Caddyfile)" || return 1

  caddy_mount_error='Caddy 容器内的配置与本机挂载文件内容不一致'
  [ "${host_digest%% *}" = "${mounted_digest%% *}" ]
}
# 更新中断后重跑时，两次 Git 提交可能相同，但旧容器仍在读取替换前的文件。
if [ "$caddyfile_changed" = "1" ] || ! caddy_mount_matches; then
  echo "正在重建 Caddy 并核对挂载配置……"
  docker compose up -d --force-recreate --no-deps caddy || fail 'Caddy 重建失败，请查看容器日志。'
  caddy_mount_matches || fail "$caddy_mount_error，请在 $app_dir 执行 docker compose logs --tail=60 caddy 查看启动日志。"
fi
docker compose exec -T shendu node scripts/smoke-ui.mjs http://127.0.0.1:3000 || fail '应用前端资源检查失败，请查看日志。'
docker compose ps

version="$(sed -n '1p' VERSION 2>/dev/null || true)"
echo "更新完成：$old_commit -> $new_commit${version:+，慎独 v$version}"
echo "如果浏览器仍显示旧界面，请执行强制刷新（Windows：Ctrl+F5；手机：清除本站缓存后重开）。"

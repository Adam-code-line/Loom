# /**
#  * Loom 临时演示部署（docs/06-工程与基础设施/上线前准备方案.md §八）。
#  *
#  * 一条命令把本机跑的 Loom 挂上 Cloudflare 临时隧道，拿到公网链接发给朋友：
#  *
#  *   pnpm demo              # 首次（或代码有改动后）
#  *   pnpm demo --NoBuild    # 没改代码，直接复用上次构建
#  *
#  * 脚本做的事：检查前置 → 持久化密钥 → migrate deploy → 构建 →
#  * 起 cloudflared 快速隧道 → 捕获随机公网 URL → 带 BETTER_AUTH_URL
#  * 启动 next start → 打开浏览器；Ctrl+C 同时关掉隧道与服务。
#  *
#  * 为什么 BETTER_AUTH_URL 必须跟隧道 URL 走：better-auth 会校验请求
#  * Origin 是否受信（baseURL 即受信来源），隧道域名每次随机，不设的
#  * 话登录请求会被当成跨站拦掉。SECRET 持久化在 .env.local——每次
#  * 随机生成会让朋友的会话全部失效。
#  */
param(
  [int]$Port = 3210,
  [switch]$NoBuild,
  [switch]$NoMigrate
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Die([string]$msg) { Write-Host "[demo] $msg" -ForegroundColor Red; exit 1 }

# ── 0. 前置检查 ─────────────────────────────────────────────────────
# cloudflared 查找顺序：PATH → 项目 tools\cloudflared.exe（免安装的手动
# 下载版，winget 在某些代理环境下会报 winhttp 错，手动下载是兜底路）。
$CfExe = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $CfExe -and (Test-Path (Join-Path $root "tools\cloudflared.exe"))) {
  $CfExe = Join-Path $root "tools\cloudflared.exe"
}
if (-not $CfExe) {
  Die "cloudflared 未安装。两条路任选：
       1) winget install --id Cloudflare.cloudflared -e（装完重开终端）；
       2) 手动下载 https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
          存为 tools\cloudflared.exe（本脚本会自动找到它）。"
}

# ── 1. 密钥持久化（.env.local，gitignore 内）─────────────────────────
$envLocal = Join-Path $root ".env.local"
if (-not (Test-Path $envLocal)) { New-Item -Path $envLocal -ItemType File | Out-Null }
$envContent = @(Get-Content $envLocal -ErrorAction SilentlyContinue)

function Ensure-EnvVar([string]$name, [string]$value, [string]$hint) {
  if ($envContent -match "^$name=") {
    Write-Host "[demo] $name 已配置（.env.local）"
    return
  }
  if (-not $value) { Die "$name 未配置。$hint`n       写入 .env.local 后重跑本脚本。" }
  Add-Content -Path $envLocal -Value "$name=$value"
  Write-Host "[demo] $name 已生成并写入 .env.local"
}

# BETTER_AUTH_SECRET：缺则生成并持久化（稳定 secret = 朋友的登录不因重启掉线）
$secret = $null
if (-not ($envContent -match "^BETTER_AUTH_SECRET=")) {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $secret = [Convert]::ToBase64String($bytes)
}
Ensure-EnvVar "BETTER_AUTH_SECRET" $secret "用 openssl rand -base64 32 生成一个。"

# 发信：配了 RESEND 或 SMTP 三件套走正式邮件；都没配走"日志转发"演示模式（MAGIC_LINK_LOG=1）
$envAll = $envContent + @(Get-Content (Join-Path $root ".env") -ErrorAction SilentlyContinue)
$hasResend = ($envAll -match "^RESEND_API_KEY=.+").Count -gt 0
$hasSmtp = (($envAll -match "^SMTP_HOST=.+").Count -gt 0) -and (($envAll -match "^SMTP_USER=.+").Count -gt 0) -and (($envAll -match "^SMTP_PASS=.+").Count -gt 0)
if (-not ($hasResend -or $hasSmtp)) {
  # 显式声明演示模式：魔法链接打到服务端日志，由你复制转发给朋友（微信发链接即可）。
  # 知情降级：拿到日志的人都能登录，仅限临时演示。
  $env:MAGIC_LINK_LOG = "1"
  Write-Host "[demo] 未配置发信通道（RESEND_API_KEY / SMTP）→ 演示模式：登录链接打到本脚本窗口，" -ForegroundColor Yellow
  Write-Host "       朋友输入邮箱后你把日志里的链接复制给他点开即登录。" -ForegroundColor Yellow
  Write-Host "       （正式发信：Resend 验证域名，或配 SMTP_HOST/SMTP_USER/SMTP_PASS，见 .env.local.example）"
} elseif ($hasResend -and -not (($envAll -match "^MAGIC_LINK_FROM=.+").Count)) {
  Write-Host "[demo] 提示：MAGIC_LINK_FROM 未配置，将用默认 onboarding@resend.dev 发信——" -ForegroundColor Yellow
  Write-Host "       该地址只能发给你自己的 Resend 注册邮箱，朋友收不到！请配置已验证域名。" -ForegroundColor Yellow
}

# ── 2. 迁移 + 构建 ──────────────────────────────────────────────────
if (-not $NoMigrate) {
  Write-Host "[demo] 应用数据库迁移..."
  pnpm prisma migrate deploy
  if ($LASTEXITCODE -ne 0) { Die "迁移失败。" }
}

# ── 2. 构建（默认总是重建）──────────────────────────────────────────
# 为什么不复用旧构建：next dev 会往 .next 里混写开发产物，BUILD_ID 残留
# 但产物已损坏，next start 会以 routesManifest 报错崩掉，隧道后面是死端口
# （表现为 Cloudflare 1033）。演示链接是给别人看的，1-2 分钟构建换确定性。
# 确认没动过代码想省时间，才用 --NoBuild 显式复用。
if ($NoBuild) {
  if (-not (Test-Path ".next/BUILD_ID")) {
    Die "没有构建产物（.next/BUILD_ID 不存在）。去掉 --NoBuild 重跑。"
  }
  Write-Host "[demo] --NoBuild：复用现有构建产物"
} else {
  Write-Host "[demo] 构建生产包（约 1-2 分钟）..."
  pnpm build
  if ($LASTEXITCODE -ne 0) { Die "构建失败——上面的输出里有原因，修完再跑。" }
}

# ── 3. 起隧道并捕获公网 URL ─────────────────────────────────────────
Write-Host "[demo] 启动 Cloudflare 隧道..."
$cfErr = Join-Path $env:TEMP "loom-cloudflared-err.log"
$cfOut = Join-Path $env:TEMP "loom-cloudflared-out.log"
Remove-Item $cfErr, $cfOut -ErrorAction SilentlyContinue
$cf = Start-Process $CfExe `
  -ArgumentList "tunnel", "--url", "http://127.0.0.1:$Port", "--no-autoupdate" `
  -PassThru -WindowStyle Hidden `
  -RedirectStandardError $cfErr -RedirectStandardOutput $cfOut

$publicUrl = $null
foreach ($i in 1..40) {
  Start-Sleep -Milliseconds 500
  $hit = Select-String -Path $cfErr, $cfOut -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($hit) { $publicUrl = $hit.Matches[0].Value; break }
}
if (-not $publicUrl) {
  Stop-Process -Id $cf.Id -Force -ErrorAction SilentlyContinue
  Die "隧道 20 秒内没拿到公网 URL。日志：$cfErr"
}
Write-Host "[demo] 公网链接：$publicUrl" -ForegroundColor Green

# ── 4. 带 BETTER_AUTH_URL 启动 next start ───────────────────────────
# 子进程继承当前 shell 的环境变量，所以先设再 Start-Process。
# 日志重定向到临时文件：演示模式下魔法链接打进服务端日志，驻守循环
# 会把它实时捞到本窗口，方便直接复制转发。
$env:BETTER_AUTH_URL = $publicUrl
$nextOut = Join-Path $env:TEMP "loom-demo-next-out.log"
$nextErr = Join-Path $env:TEMP "loom-demo-next-err.log"
Remove-Item $nextOut, $nextErr -ErrorAction SilentlyContinue
$next = Start-Process node `
  -ArgumentList "node_modules/next/dist/bin/next", "start", "-p", "$Port" `
  -PassThru -WindowStyle Hidden `
  -RedirectStandardOutput $nextOut -RedirectStandardError $nextErr

Start-Sleep -Seconds 5
try {
  $code = curl.exe -s -o NUL -w "%{http_code}" "http://127.0.0.1:$Port/"
  if ($code -eq "000") {
    Die "本机服务没起来（127.0.0.1:$Port 连不上）。看日志：`n       $nextErr`n       （最常见原因：.next 构建产物损坏——去掉 --NoBuild 重跑）"
  }
  if ($code -ne "200") { Write-Host "[demo] 本机服务返回 $code（可能还在启动，稍等几秒再刷新）" -ForegroundColor Yellow }
} catch { }

Write-Host ""
Write-Host "=============================================" -ForegroundColor Cyan
Write-Host " 演示链接：$publicUrl" -ForegroundColor Green
Write-Host " 本机链接：http://localhost:$Port"
if ($hasResend) {
  Write-Host " 朋友打开链接 → 输邮箱 → 去 Resend 发的邮件里点链接登录"
} else {
  Write-Host " 演示模式（无发信）：朋友打开链接输邮箱后，本窗口会打印魔法链接，"
  Write-Host " 把链接发给朋友，他点开即登录"
}
Write-Host " 关机或按 Ctrl+C 后链接即失效（下次是新链接）"
Write-Host "=============================================" -ForegroundColor Cyan
try { Start-Process $publicUrl } catch { }

# ── 5. 驻守，Ctrl+C 统一收尾 ────────────────────────────────────────
# 演示模式下轮询服务日志，新的魔法链接实时打到本窗口。
$seenLinks = @{}
try {
  while ($true) {
    Start-Sleep -Seconds 2
    if (-not $hasResend) {
      $hits = Select-String -Path $nextErr, $nextOut -Pattern "魔法链接（日志模式" -ErrorAction SilentlyContinue
      foreach ($h in $hits) {
        if (-not $seenLinks.ContainsKey($h.Line)) {
          $seenLinks[$h.Line] = $true
          Write-Host ""
          Write-Host "[demo] 新的登录链接（复制发给刚输邮箱的朋友，点开即登录）：" -ForegroundColor Green
          Write-Host ("  " + ($h.Line -replace "^.*魔法链接（日志模式[^）]*）：", "")) -ForegroundColor Green
        }
      }
    }
  }
} finally {
  Write-Host "`n[demo] 正在关闭隧道与服务..."
  Stop-Process -Id $next.Id -Force -ErrorAction SilentlyContinue
  Stop-Process -Id $cf.Id -Force -ErrorAction SilentlyContinue
}

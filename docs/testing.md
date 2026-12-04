# SSH 回环集成测试

在仓库根目录运行。测试需要 Node.js 22+、OpenSSH 客户端、`tar` 和 Linux 上的 Python 3。在 Windows 上再指定一个已安装的 WSL 发行版。

测试在 `127.0.0.1` 的随机端口启动 SSH 服务，为本次连接生成主机密钥、客户端密钥和一个仅接受密码的独立账号。它检查指纹确认、密钥和密码认证、错误密码反馈、保存后 Agent 发布版本和读回文件，以及解绑后的凭据清理。所有账号和测试数据都由测试临时创建。

### Windows PowerShell

把 `Ubuntu` 换成本机用于测试的发行版。`ssh2` 仅供烟测使用，安装在独立临时目录中。

```powershell
$testDeps = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('dsh-ssh-test-' + [guid]::NewGuid()))
try {
    npm install --prefix $testDeps.FullName --no-audit --no-fund --ignore-scripts ssh2@1.17.0
    if ($LASTEXITCODE -ne 0) { throw '安装测试依赖失败' }
    node scripts/smoke-loopback.mjs $testDeps.FullName Ubuntu
    if ($LASTEXITCODE -ne 0) { throw '回环测试失败' }
} finally {
    Remove-Item -LiteralPath $testDeps.FullName -Recurse -Force
}
```

### Linux

```sh
set -eu
test_deps=$(mktemp -d)
trap 'rm -rf -- "$test_deps"' EXIT
npm install --prefix "$test_deps" --no-audit --no-fund --ignore-scripts ssh2@1.17.0
node scripts/smoke-loopback.mjs "$test_deps"
```

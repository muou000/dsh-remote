# SSH 回环集成测试

在仓库根目录运行。测试需要 Node.js 22+、OpenSSH 客户端、`tar` 和 Linux 上的 Python 3。在 Windows 上再指定一个已安装的 WSL 发行版。

测试在 `127.0.0.1` 的随机端口启动 SSH 服务，为这次连接生成主机和客户端密钥，并把绑定、OpenSSH 配置、`known_hosts` 和两个发布版本放在临时目录。它通过 Agent 工具的执行入口预览并发布两次，检查 `current`、磁盘状态和纯远程工作区里的文件内容，最后用另一把主机公钥验证严格校验会拒绝连接。测试结束时会关闭监听器并清理这些目录。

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

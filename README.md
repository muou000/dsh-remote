# dsh-ssh

一个 DSH 插件，提供工作区绑定的 SSH 部署、独立的服务器运维会话，以及 Windows 上的 WSL 文件夹选择器。

| 想做什么 | 从哪里开始 |
| --- | --- |
| 在本地或 WSL 开发，把构建产物发布到服务器 | 为项目运行 `bind --mode deploy`，在 DSH 打开该项目 |
| 直接查看一台服务器的文件、负载或服务日志 | 运行 `remote`，在 DSH 中打开命令输出的工作区目录 |
| 打开 WSL 项目并使用发行版里的终端 | 在 Windows 版 DSH 点 **添加工作区 → WSL 文件夹** |

## 安装

在 DSH 的 **插件 → 添加插件** 中选择本项目的本地目录，启用后刷新 DSH 页面并新建会话。Windows 上同时使用同名功能的独立 `dsh-wsl-folder` 时，请只启用一套 WSL 入口。要单独关闭本包的 WSL 功能，可以在插件列表中禁用 **WSL 文件夹** 这一行。

项目按 DSH Desktop `0.2.2-rc.5` 的接口开发。绑定 CLI 需要 Node.js 22 或更高版本。以下 `node ./bin/dsh-ssh.js` 命令从**插件目录**运行，`--workspace` 指向你在 DSH 中打开的项目。插件运行时没有第三方 npm 依赖，也无需编译。

## 1. 准备 SSH 主机

在运行 **DSH Host 的操作系统和账户**中配置 OpenSSH 别名。Windows Desktop 通常读取 `%USERPROFILE%\.ssh\config`，即使项目位于 WSL。Linux 主机读取 `~/.ssh/config`。

```sshconfig
Host staging-web
    HostName staging.example.com
    User deploy
    Port 22
    IdentityFile ~/.ssh/id_ed25519
    IdentitiesOnly yes
```

在同一账户的终端运行 `ssh staging-web true`，按管理员提供的指纹核验主机并完成首次连接，再运行 `ssh -o BatchMode=yes -o StrictHostKeyChecking=yes staging-web true` 验证免交互登录。加密密钥可以交给该账户的 SSH agent。插件使用系统 OpenSSH，绑定记录只保存别名和路径。

服务器需要 Linux、`/proc` 和 Python 3.8+。发布时 DSH 主机还需要 `tar`。日志和重启需要服务器提供 `journalctl`、`systemctl` 及 SSH 用户的 systemd 用户服务。

## 2. 本地开发与发布

假设在 DSH 中打开的项目是 `D:\work\site`，构建命令已生成 `dist` 目录。在插件目录运行一次绑定命令。

```powershell
node ./bin/dsh-ssh.js bind --workspace 'D:\work\site' --mode deploy --host staging-web --remote-root /srv/site-deploy --source dist --service site.service
```

`--source` 是项目内的构建产物子目录，可以在绑定以后再生成。`--remote-root` 应为部署用户可创建的专用路径，或由它拥有且组用户和其他用户不可写的空目录。`--service` 可省略。已有应用目录可另设一个空的发布目录，并让应用读取该目录的 `current`。

从项目打开 DSH 会话后，可以说 **“先预览 dist，告诉我会向哪里发布、传多少文件。”** 确认目标后说 **“发布刚预览的版本，然后检查服务器状态。”** Agent 调用 `ssh_deploy`，预览返回目标、样本文件、大小和摘要。`apply` 校验目标及内容仍与预览相同，再通过 SSH 发包。发布成功返回新旧版本标识。

```text
/srv/site-deploy/
  current -> releases/<新版本>
  releases/<新版本>/
  releases/<上一版本>/
```

文件传输、校验和解包成功后才原子切换 `current`。旧版本保留在 `releases/`，可按自己的保留策略清理。应用以部署用户权限读取文件。对长驻进程，可再要求 Agent 重启绑定的用户服务。

## 3. 纯远程运维

无需本地代码。为该服务器创建工作区入口，示例将运维范围设为已有的 `/srv/site`。

```powershell
node ./bin/dsh-ssh.js remote site-ops --host staging-web --remote-root /srv/site --service site.service
```

命令输出一个绝对路径。在 DSH 选择 **添加工作区 → Windows 文件夹**（其他平台选择本地目录），打开该路径并新建会话。这个本地空目录用于 DSH 的会话归属，远端文件经 SSH 按需读取。再次运行同一条命令会返回同一入口。已有本地目录也可以通过 `bind --mode remote` 成为运维入口。

可对 Agent 说 **“检查这台机器的负载、磁盘和服务状态”**、**“列出远程目录，读一下 config/app.toml”**、**“查看 site.service 最近 30 行日志”** 或 **“重启绑定的服务并复查状态”**。服务器巡检只需要 SSH 账户在绑定目录内的相应读取权限。需要检查整个文件系统时，纯远程模式支持显式绑定 `/`。

### Agent 工具

| 工具 | 作用 |
| --- | --- |
| `ssh_binding` | 报告本会话的初始工作区、模式和绑定目标，在未绑定会话中给出配置提示 |
| `ssh_status` | 主机、运行时间、平均负载、可用内存、磁盘、发布版本及已绑定服务的状态 |
| `ssh_ops` | `list` 浏览目录、`read` 预览文本、`logs` 查看绑定用户服务的日志 |
| `ssh_restart_service` | 重启绑定的 systemd 用户服务，只在配置了 `--service` 时出现 |
| `ssh_deploy` | `preview` 预览、`apply` 发布，只在部署工作区出现 |

SSH 目标取自会话创建时的工作区，切换本地 `cwd` 保持该绑定。DSH 自带的 shell 和文件工具始终使用本地环境。SSH 工具使用固定操作和用户绑定的服务，服务器日志及读取的文本会进入对话。只读 DSH 会话可以预览和巡检，发布与重启需要可写会话。

## 4. WSL 工作区

1. 在 Windows 的 DSH 侧栏或新建会话页点 **添加工作区 → WSL 文件夹**。
2. 选择发行版，从主目录浏览或直接输入 Linux 绝对路径。按 **打开** 注册工作区。
3. 打开该工作区的侧栏终端，使用选定发行版的 shell。Linux 文件夹通过 `\\wsl.localhost\发行版\…` 访问，`/mnt/c` 等 Windows 挂载路径映射为原盘符。插件记录从 WSL 选择的挂载目录，终端仍在对应发行版中打开。

WSL 项目也可以绑定 SSH。将上面的 `--workspace` 改为 DSH 注册的 UNC 路径或映射后的 Windows 项目路径即可。Linux 侧的构建可以在 WSL 侧栏终端执行。Agent 使用 Windows shell 时，可用 `wsl.exe -d <发行版> --cd <Linux 项目路径> --exec <程序> ...` 运行 Linux 工具。

WSL 行配置提供 `terminal`、`write`、`paths` 和 `remote` 四个选项，分别控制侧栏终端、UNC 共享写入、路径修复及远程浏览器访问。默认启用前三项。发行版需要已安装且 Windows 能访问其共享。WSL 文件选择与 SSH 工作区绑定可以独立使用。

## 管理与排查

```powershell
node ./bin/dsh-ssh.js show --workspace 'D:\work\site'
node ./bin/dsh-ssh.js unbind --workspace 'D:\work\site'
node ./bin/dsh-ssh.js --help
```

- **更换服务器**。重新运行绑定命令并显式加 `--replace`。解绑仅删除本机绑定，服务器上的版本可继续使用。
- **未绑定**。检查 DSH 会话最初打开的路径。绑定按本地目录的真实路径存于 `~/.dsh-ssh/bindings`，独立运维入口位于 `~/.dsh-ssh/workspaces`。如设置 `DSH_SSH_DATA_DIR`，请对 CLI 和 DSH Host 使用同一绝对路径。
- **连接失败**。从 DSH Host 同一账户执行前面的免交互 SSH 测试，检查别名、主机指纹、密钥和 Python 版本。服务日志及重启使用 `systemctl --user` 对应的用户管理器。
- **发布预览失败**。单文件上限 32 MiB，内容总计 128 MiB，目录和文件合计最多 8192 项。归档拒绝符号链接、硬链接及特殊文件。它跳过 `.git`、`node_modules`、`.env*` 和常见密钥文件。请将经过检查的发布内容放入独立产物目录。

## 开发与来源

```sh
node --test
npm pack --dry-run
```

Linux 会运行远端 worker 的文件系统集成测试。在 Windows 可设置 `DSH_SSH_TEST_WSL` 为测试用发行版，再运行同一测试。若要连同 DSH 目录选择、侧栏终端和 UNC 读写一起验证，将 `DSH_SSH_WSL_TEST_DISTRO` 也设为该发行版。用临时密钥和本机 OpenSSH 验证连续两次发布的方法见[回环测试说明](docs/testing.md)。

SSH 部分参考 [JeremyLyc/dsh-plugin-ssh](https://github.com/JeremyLyc/dsh-plugin-ssh) 按工作区限定工具目标的思路。WSL 部分基于 [LyuYuxin/dsh-wsl-folder v1.1.1](https://github.com/LyuYuxin/dsh-wsl-folder/tree/v1.1.1)，保留[上游 MIT 许可证](vendor/wsl/LICENSE)。

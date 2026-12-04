# dsh-ssh

在 DeepSeek Harness 侧栏的 **SSH 工作区** 页面管理服务器绑定。可以给已有项目配置部署目标，也可以为服务器创建独立的运维工作区。Windows 主机另外提供 WSL 文件夹选择器。

| 用途 | 在 DSH 中的入口 |
| --- | --- |
| 本地或 WSL 开发，发布构建产物 | **SSH 工作区 → 绑定本地项目** |
| 直接查看服务器文件、状态和服务日志 | **SSH 工作区 → 新建远程工作区** |
| 打开 WSL 项目并使用发行版中的终端 | **添加工作区 → WSL 文件夹** |

## 安装与升级

从 [GitHub Releases](https://github.com/muou000/dsh-remote/releases) 下载插件压缩包并解压。在 DSH 的 **插件 → 添加插件** 中选择解压得到的 `package` 目录，或直接选择本项目源码目录。完成安装或从 0.1.0 升级后，按 DSH 的提示重启 Desktop，再从侧栏打开 **SSH 工作区**。原有绑定会按项目路径显示。

项目基于 DSH Desktop `0.2.2-rc.5`。发布包自带浏览器代码。运行 DSH Host 的账户需要可用的 OpenSSH 客户端。直连时核对首次主机指纹还需要 `ssh-keyscan`，部署时需要 `tar`。目标服务器需要 Linux、`/proc`、Python 3.8+。日志和重启使用 SSH 账户的 systemd 用户服务。

## 绑定本地项目

1. 通过 DSH 的 **添加工作区** 打开项目。如果项目已经在侧栏中，直接进入 **SSH 工作区** 并选择它。
2. 配置服务器连接，填写远端部署目录和本地产物目录。例如将项目中的 `dist` 发布到服务器的 `/srv/site-deploy`。如需查看日志或重启服务，填写用户服务名称，例如 `site.service`。
3. 测试连接并保存。在这个工作区的会话中对 Agent 说 **“预览这次发布，告诉我目标、文件数量和大小。”** 确认后再说 **“发布刚预览的版本，并检查服务器状态。”**

本地产物目录是工作区内的子目录，可以在绑定以后再构建。远端部署目录应为部署用户可创建的新路径，或该账户拥有、且组用户和其他用户不可写的空目录。已有应用可将单独的发布目录作为来源，从其中的 `current` 读取文件。

`ssh_deploy` 的预览返回目标、样本文件、大小和摘要。发布时重新核对连接参数和文件内容，传输与解包成功后才原子切换 `current`。返回结果中包括新旧版本标识。旧版本保留在 `releases/` 中。长驻进程可在发布后单独重启。

```text
/srv/site-deploy/
  current -> releases/<新版本>
  releases/<新版本>/
  releases/<上一版本>/
```

## 创建纯远程工作区

1. 在 **SSH 工作区** 中创建纯远程工作区，输入工作区名称、服务器信息和要浏览的远端目录，例如 `site-ops` 和 `/srv/site`。
2. 根据需要填写用户服务，测试连接并创建。插件会准备本地空目录并将它登记到 DSH。
3. 打开该工作区的会话，对 Agent 说 **“检查机器负载和磁盘情况”**、**“列出远程目录并读取 config/app.toml”** 或 **“查看绑定服务最近 30 行日志”**。

本地空目录用于归属 DSH 会话，文件经 SSH 按需读取。纯远程模式允许显式选择 `/`。可在同一管理页面查看、编辑或解除已有绑定。解除绑定后，本地项目、已创建的工作区及服务器文件都会保留。

### 连接方式

- **直接连接**。填写主机名或 IP、端口、登录用户名。使用 DSH Host 账户可用的 SSH 密钥或 SSH agent，也可指定 Host 上已有的私钥文件路径。首次连接会显示服务器的主机密钥算法和 SHA-256 指纹。将 SHA-256 指纹与服务器管理员提供的值核对后，在页面中确认并测试连接。已保存的主机密钥发生变化时，连接会被拒绝。
- **OpenSSH 别名**。已有 SSH 配置的用户可以直接填写 `Host` 别名，沿用自己的密钥、跳板机和 `known_hosts` 验证设置。在 Windows Desktop 中，这些配置属于 Windows 账户，即使项目存储在 WSL 内。插件使用非交互密钥认证。

### Agent 工具

| 工具 | 作用 |
| --- | --- |
| `ssh_binding` | 查看会话的初始工作区、模式和目标。未绑定时提示管理页面入口 |
| `ssh_status` | 查看主机、运行时间、负载、可用内存、磁盘、发布版本和用户服务状态 |
| `ssh_ops` | `list` 浏览目录、`read` 预览文本、`logs` 查看服务日志 |
| `ssh_restart_service` | 重启已绑定的 systemd 用户服务 |
| `ssh_deploy` | 在部署工作区预览构建产物并发布 |

SSH 工具从会话创建时的工作区获取绑定。切换本地 `cwd` 保持该目标。DSH 自带的 shell 和文件工具使用本地环境。服务器日志和读取的文本会进入对话。只读会话可以巡检和预览，发布和重启需要可写会话。

## WSL 工作区

在 Windows 版 DSH 的 **添加工作区 → WSL 文件夹** 中选择发行版和目录。侧栏终端会在相应 Linux 目录启动。Linux 文件通过 `\\wsl.localhost\发行版\…` 访问，`/mnt/c` 等 Windows 挂载目录映射为原盘符。从 **SSH 工作区** 的项目列表选中该工作区，即可添加远端部署目标。

WSL 行的 `terminal`、`write`、`paths`、`remote` 选项分别控制侧栏终端、UNC 共享写入、路径修复和远程浏览器访问。默认启用前三项。若已安装独立的 `dsh-wsl-folder`，可选择启用其中一套 WSL 入口。

## 管理与排查

- **找不到项目**。先在 DSH 侧栏添加该工作区，再刷新 SSH 工作区列表。绑定按本地目录的实际路径保存，列表也会显示之前通过 CLI 创建的项目绑定。
- **SSH 登录失败**。在表单检查主机、端口、用户名、密钥路径和主机指纹。连接测试还会检查远端 Python 环境。日志、重启需要该账户可访问 systemd 用户管理器。
- **发布预览失败**。单文件上限 32 MiB，内容总计 128 MiB，目录和文件合计最多 8192 项。归档拒绝符号链接、硬链接及特殊文件。它跳过 `.git`、`node_modules`、`.env*` 和常见密钥文件。
- **数据位置**。绑定位于 `~/.dsh-ssh/bindings`，纯远程工作区入口位于 `~/.dsh-ssh/workspaces`。可用 `DSH_SSH_DATA_DIR` 指定其他绝对路径。

### 可选 CLI

自动化脚本仍可使用兼容的 CLI。以下示例从插件目录运行，需要 Node.js 22+。

```powershell
node ./bin/dsh-ssh.js bind --workspace 'D:\work\site' --mode deploy --host staging-web --remote-root /srv/site-deploy --source dist
node ./bin/dsh-ssh.js remote site-ops --host staging-web --remote-root /srv/site --service site.service
node ./bin/dsh-ssh.js show --workspace 'D:\work\site'
node ./bin/dsh-ssh.js --help
```

## 开发与来源

```sh
npm run build:client
npm test
npm pack --dry-run
```

发布包内含已构建的 DSH 客户端模块。在 Windows 可设置 `DSH_SSH_TEST_WSL` 和 `DSH_SSH_WSL_TEST_DISTRO` 为测试用发行版，验证 Linux worker、WSL 目录选择、终端和 UNC 读写。真实 OpenSSH 端到端验证见[回环测试说明](docs/testing.md)。

SSH 部分参考 [JeremyLyc/dsh-plugin-ssh](https://github.com/JeremyLyc/dsh-plugin-ssh) 按工作区限定目标的设计。WSL 部分基于 [LyuYuxin/dsh-wsl-folder v1.1.1](https://github.com/LyuYuxin/dsh-wsl-folder/tree/v1.1.1)，保留[上游 MIT 许可证](vendor/wsl/LICENSE)。

# dsh-ssh

在 DeepSeek Harness 侧栏的 **SSH 工作区** 页面管理服务器绑定，并在 **SSH 终端** 页面直接连接并执行远程命令。可以给已有项目配置部署目标，也可以为服务器创建独立的运维工作区。

| 用途 | 在 DSH 中的入口 |
| --- | --- |
| 本地或 WSL 开发，发布构建产物 | **SSH 工作区 → 绑定本地项目** |
| 直接查看服务器文件、状态和服务日志 | **SSH 工作区 → 新建远程工作区** |
| 直接在 DSH 中登录服务器并执行命令 | **SSH 终端** |
| 打开 WSL 项目并使用发行版中的终端 | **添加工作区 → WSL 文件夹** |

## 安装与升级

npm 包名为 `@muou000/dsh-ssh`。也可以从 [GitHub Releases](https://github.com/muou000/dsh-remote/releases) 下载插件压缩包并解压。在 DSH 的 **插件 → 添加插件** 中选择解压得到的 `package` 目录，或直接选择本项目源码目录。完成安装或从 0.1.0 升级后，按 DSH 的提示重启 Desktop，再从侧栏打开 **SSH 工作区** 或 **SSH 终端**。原有绑定会按项目路径显示。

项目基于 DSH Desktop `0.2.2-rc.5`。发布包自带浏览器代码。运行 DSH Host 的账户需要可用的 OpenSSH 客户端。直连时核对首次主机指纹还需要 `ssh-keyscan`，部署时需要 `tar`。目标服务器需要 Linux、`/proc`、Python 3.8+。日志和重启使用 SSH 账户的 systemd 用户服务。

## 绑定本地项目

1. 通过 DSH 的 **添加工作区** 打开项目。如果项目已经在侧栏中，直接进入 **SSH 工作区** 并选择它。
2. 配置服务器连接，填写远端部署目录和本地产物目录。例如将项目中的 `dist` 发布到服务器的 `/srv/site-deploy`。如需查看日志或重启服务，填写用户服务名称，例如 `site.service`。
3. 测试连接并保存。在这个工作区的会话中对 Agent 说 **“预览这次发布，告诉我目标、文件数量和大小。”** 确认后再说 **“发布刚预览的版本，并检查服务器状态。”**

本地绑定表单也可以在「复用已有工作区」中选择已创建的远程工作区。主机、认证、远程目录和服务设置会自动带入，密码认证会从来源工作区的 DSH 凭据服务复制到新绑定，页面和绑定 JSON 都不会接触密码。选择「远程运维」可让本地项目会话直接使用 SSH 状态、目录、日志和服务工具，选择「本地部署」可复用连接后发布本地构建产物。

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

### SSH 终端

在侧栏打开 **SSH 终端**，选择已经在「SSH 工作区」中保存的绑定后点击「连接」。终端运行在 DSH Host 上的 OpenSSH 客户端中，复用绑定的主机指纹、密钥或已保存密码。输入命令后按 Enter 或点击「执行」，输出会持续显示在终端窗口中。可以使用「中断」发送 Ctrl+C，「清屏」清除当前浏览器中的输出，「断开」关闭远端 shell。

终端会话只存在于当前 DSH Host 进程，Host 重启或插件卸载时会关闭。单个会话保留最多 256 KiB 输出，输入单次最多 12 KiB。密码不会发送到浏览器终端接口，密码认证需要先在「SSH 工作区」中保存凭据并确认主机指纹。页面会清理常见 ANSI 控制序列并显示命令输出，`vim`、`top` 等依赖完整屏幕模拟的程序不保证交互显示。

两种工作区都支持在 **连接方式 → 主机地址** 下选择认证方式。填写服务器地址、端口和登录用户名。首次连接时，将页面显示的主机 SHA-256 指纹与服务器管理员提供的值核对，然后确认。

**密钥登录**

1. 准备一对 SSH 密钥。若已有 `id_ed25519` 和 `id_ed25519.pub`，可以直接使用。需要生成时，在自己的电脑运行 `ssh-keygen -t ed25519`，选择一个未使用的文件名并设置密钥口令。
2. 将 `.pub` 文件中的整行公钥追加到服务器**目标登录用户**的 `~/.ssh/authorized_keys`。也可以在云主机控制台为该用户添加公钥。使用已有文件时请保留其他授权公钥。
3. 在 DSH 表单选择 **密钥 / SSH agent**，在「私钥文件路径」填入运行 DSH 的电脑上的私钥，例如 `~/.ssh/id_ed25519` 或 `C:\Users\你的用户名\.ssh\id_ed25519`。加密私钥可先通过 `ssh-add` 解锁并加载到该账户的 SSH agent。
4. 点击 **测试连接**。看到连接成功后点击 **保存绑定** 或 **创建工作区**。已有 OpenSSH 配置的用户也可选 **OpenSSH 配置别名**，沿用该账户的密钥、跳板机和已信任主机记录。

**密码登录**

选择 **密码**，填写服务器登录用户名及该用户的 SSH 登录密码，核对主机指纹后点击 **测试连接**。测试仅使用本次输入。保存或创建工作区时，插件通过本机 DSH 凭据服务保存密码，使后续 Agent 能执行状态检查和部署。DSH Desktop 默认将凭据保存在当前操作系统用户的私有凭据文件中。请在本机 DSH 或通过 HTTPS 打开的页面中输入密码。

编辑同一工作区且服务器、端口、用户名相同时，可留空沿用已保存的密码，也可填写新密码。更换登录目标时重新填写。在 DSH 表单中解除绑定或改用密钥时，会清理该绑定保存的密码。此选项适用于服务器已为该账号启用标准 SSH `password` 认证的场景。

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
- **Windows 提示无法读取主机公钥**。部分系统自带的 `ssh-keyscan` 遇到混合密钥交换算法时会在登录前退出。0.3.1 会在这种情况下改用系统 `ssh` 获取指纹。请在服务器控制台核对页面显示的算法和 SHA-256 指纹，匹配后点击 **信任并继续**。对于 Ed25519，Linux 控制台可运行 `ssh-keygen -E sha256 -lf /etc/ssh/ssh_host_ed25519_key.pub`。
- **SSH 登录失败**。在表单检查主机、端口、用户名、密钥路径和主机指纹。连接测试还会检查远端 Python 环境。日志、重启需要该账户可访问 systemd 用户管理器。
- **发布预览失败**。单文件上限 32 MiB，内容总计 128 MiB，目录和文件合计最多 8192 项。归档拒绝符号链接、硬链接及特殊文件。它跳过 `.git`、`node_modules`、`.env*` 和常见密钥文件。
- **数据位置**。绑定位于 `~/.dsh-ssh/bindings`，纯远程工作区入口位于 `~/.dsh-ssh/workspaces`。可用 `DSH_SSH_DATA_DIR` 指定其他绝对路径。

### 可选 CLI

自动化脚本仍可使用兼容的 CLI 管理 OpenSSH 别名绑定。密码绑定的编辑与解绑使用 DSH 侧栏，以便同步更新凭据。以下示例从插件目录运行，需要 Node.js 22+。

```powershell
node ./bin/dsh-ssh.js bind --workspace 'D:\work\site' --mode deploy --host staging-web --remote-root /srv/site-deploy --source dist
node ./bin/dsh-ssh.js remote site-ops --host staging-web --remote-root /srv/site --service site.service
node ./bin/dsh-ssh.js show --workspace 'D:\work\site'
node ./bin/dsh-ssh.js --help
```

## 发布到 npm

仓库中的 `.github/workflows/publish.yml` 会在推送与 `package.json` 版本一致的 `v*` 标签，或手动运行工作流时执行构建、测试、打包检查和发布。请在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中创建名为 `NPM_TOKEN` 的 Actions secret，值使用 npm 的发布令牌。工作流通过 `NODE_AUTH_TOKEN` 交给 `setup-node` 生成临时 npm 配置，不把令牌写入仓库。

发布新版本时先更新 `package.json` 的 `version`，提交后创建同名标签，例如 `v0.3.2`，再推送提交和标签。令牌曾出现在聊天或日志中时，应立即在 npm 侧撤销并重新生成。

```sh
npm run build:client
npm test
npm pack --dry-run
```

发布包内含已构建的 DSH 客户端模块。在 Windows 可设置 `DSH_SSH_TEST_WSL` 和 `DSH_SSH_WSL_TEST_DISTRO` 为测试用发行版，验证 Linux worker、WSL 目录选择、终端和 UNC 读写。真实 OpenSSH 端到端验证见[回环测试说明](docs/testing.md)。

SSH 部分参考 [JeremyLyc/dsh-plugin-ssh](https://github.com/JeremyLyc/dsh-plugin-ssh) 按工作区限定目标的设计。WSL 部分基于 [LyuYuxin/dsh-wsl-folder v1.1.1](https://github.com/LyuYuxin/dsh-wsl-folder/tree/v1.1.1)，保留[上游 MIT 许可证](vendor/wsl/LICENSE)。

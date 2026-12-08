# 网页版 + GitHub 同步（个人使用）

网页版不用安装。数据先存在浏览器里，设置 GitHub 同步后，文献、批注、主题库、研究问题网络、推荐和 PDF 会再存一份到**你自己的 GitHub 私有仓库**。
在其他电脑或平板上打开同一个网址，填入同样的仓库和令牌，就能看到同一份文献库。

需要两个仓库：

| 仓库 | 放什么 | 公开 / 私有 |
| --- | --- | --- |
| `research-review`（名字随意） | 这个程序的代码，用 GitHub Pages 发布成网页 | 公开（免费账号的 Pages 只支持公开仓库；里面只有代码，没有你的数据和令牌） |
| `research-data`（名字随意） | 你的文献数据和 PDF | **必须私有** |

---

## 1. 发布网页（只需做一次）

1. 在 GitHub 新建一个**公开**仓库，例如 `research-review`，不要勾选添加 README。
2. 在本项目文件夹里打开 PowerShell，依次运行（把 `你的用户名` 换掉）：

```powershell
git init -b main
```

```powershell
git add .
```

```powershell
git commit -m "ResearchReview web version"
```

```powershell
git remote add origin https://github.com/你的用户名/research-review.git
```

```powershell
git push -u origin main
```

   第一次 push 会弹出浏览器窗口让你登录 GitHub。

3. 打开 **Actions** 标签页，等「Deploy to GitHub Pages」跑完（约 2 分钟，变成绿色 ✓）。它会把打包好的网页放到 `gh-pages` 分支。
4. 打开这个仓库的 **Settings → Pages**，**Source** 选 **Deploy from a branch**，Branch 选 **gh-pages** 和 **/ (root)**，点 **Save**。
   一两分钟后网址就是 `https://你的用户名.github.io/research-review/`（本项目：https://zhengxr566.github.io/research-review/ ）。

以后改了代码，`git add .`、`git commit -m "…"`、`git push` 三步，网页会自动更新。

## 2. 建数据仓库和令牌（只需做一次）

1. 新建一个**私有**仓库，例如 `research-data`（不勾选任何初始化选项也可以）。
2. 右上角头像 → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**：
   - **Repository access**：选 **Only select repositories**，只选 `research-data`
   - **Permissions → Repository permissions → Contents**：选 **Read and write**
   - **Expiration**：按自己习惯选（过期后在这里重新生成，再在每台设备上更新）
3. 点 **Generate token**，复制以 `github_pat_` 开头的令牌。它只显示一次，可以存在密码管理器里。

这个令牌只能读写 `research-data` 这一个仓库，碰不到你的其他仓库。

## 3. 在每台设备上设置同步

1. 打开网页版，点右上角 **设置同步 → 设置 GitHub 同步…**
2. 仓库填 `你的用户名/research-data`，令牌粘贴进去，点 **连接并同步**。
3. 如果这台设备和仓库里都已经有数据，会问你怎么处理：
   - **用仓库的**：清空这台设备，再从仓库下载。新设备选这个。
   - **合并两边的数据**：两边都保留；同一条记录以这台设备为准。

令牌只保存在这台设备的浏览器里，不会上传到任何地方（包括数据仓库）。

## 4. 把桌面版的数据搬过来

1. 桌面版：右上角 **数据 → 导出完整备份（含 PDF）**，得到一个 `.json` 文件。
2. 网页版先设置好同步，然后点右上角 **已同步 → 从备份恢复…**，选这个文件。
3. 文献会马上出现；PDF 会在后台陆续上传，每次最多约 30 MB，菜单里能看到还有几项在等待上传。

## 同步是怎么工作的

- 每次修改后约 2.5 秒自动上传，作为仓库里的一次提交。切回页面、恢复网络，以及每隔 1 分钟，也会检查其他设备的修改。
- 两台设备同时改，不会互相覆盖：后上传的一方会先取回对方的修改再上传；同一条记录以后保存的为准。
- PDF 只在某台设备第一次打开它时下载，之后就留在那台设备上。
- 右上角圆点：绿色是已同步，橙色是同步中，红色是出错（点开能看到原因，会自动重试），灰色是离线。
- 关闭页面时如果还有没上传的修改，浏览器会先提醒你。
- 仓库里的历史就是你的备份：`data/` 是 JSON 文本，`pdfs/` 是原文件。在 GitHub 上能看到每次提交，需要时可以找回旧版本。

## 容量

GitHub 建议单个仓库不超过 1–5 GB，单个文件不能超过 100 MB。按每篇 PDF 2–5 MB 算，一千篇左右没问题。

## 停止同步 / 换设备

在 **同步设置… → 停止同步** 可以停止这台设备的同步，数据仍然留在这台设备上。
在公用电脑上用完后，先停止同步，再清除浏览器里这个网站的数据。

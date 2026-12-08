# web3-daily-free

每天 08:07（北京时间）自动：抓 24 小时内的 Web3 安全新闻 → 用免费 LLM 写成审计简报 → 发到你邮箱 → 把稿子提交回仓库存档。

**跑在 GitHub Actions 上，不需要服务器、不需要电脑开机、不需要花钱。**

```
GitHub Actions（cron 00:07 UTC）
      │
      ├─ Google News RSS × 10 条查询   → 过滤 30 小时 / 去重 / 取 40 条
      ├─ Gemini 免费额度（或 Groq）    → 按 prompts/brief.md 写成 900-1200 字
      ├─ nodemailer + QQ SMTP 465      → 发邮件（HTML + 纯文本）
      └─ git commit drafts/ seen.md    → 存档 + 顺便让仓库保持活跃
```

## 一次性配置（大概 15 分钟，全免费）

### 1. 建仓库

GitHub 上新建一个 **private** 仓库，名字随意，比如 `web3-daily`。然后在本目录里：

```bash
git init
git add .
git commit -m "init"
git branch -M main
git remote add origin https://github.com/<你的用户名>/web3-daily.git
git push -u origin main
```

### 2. 拿一个免费 LLM key（二选一）

- **Gemini**：<https://aistudio.google.com/apikey> 创建 API key。免费额度每天 250 次左右（`gemini-2.5-flash`），我们一天只用 1 次。注册和创建 key 需要能访问 Google，之后运行是在 GitHub 的机器上，不受影响。
- **Groq**：<https://console.groq.com/keys>，免费额度更宽松，模型 `llama-3.3-70b-versatile`。

### 3. 拿邮箱授权码

QQ 邮箱 → 设置 → 账户 → 开启「POP3/SMTP 服务」→ 生成 16 位授权码（不是登录密码）。

### 4. 配 Secrets

仓库 → Settings → Secrets and variables → **Actions** → New repository secret：

| Secret | 值 |
| --- | --- |
| `GEMINI_API_KEY` | 第 2 步的 key（用 Groq 就存 `GROQ_API_KEY`） |
| `SMTP_USER` | 你的 QQ 邮箱地址 |
| `SMTP_PASS` | 16 位授权码 |
| `MAIL_TO` | 收件地址，多个用逗号分隔 |

可选（Settings → Variables）：`LLM_PROVIDER`（`gemini` / `groq`，默认 gemini）、`MAIL_FROM`、`SMTP_HOST`、`SMTP_PORT`。

### 5. 手动跑一次验证

仓库 → Actions → 左边选 `daily-brief` → Run workflow。看日志：
- 抓到多少条新闻
- 产出多少字
- `邮件已发送`

第一次发信大概率先进垃圾箱，把发件人加白名单即可。

## 日常维护

- **改选题倾向**：`config.json` 里的 `queries`，都是 Google News 搜索式，支持 `when:1d` 这种时间限定。
- **改写作风格**：`prompts/brief.md`。改完提交即可，下次运行生效。
- **看看历史**：`drafts/YYYY-MM-DD.md`，每天一个文件。
- **换模型**：改 Variable `LLM_PROVIDER`，或设 `GEMINI_MODEL` / `GROQ_MODEL`。

## 已知限制

1. **定时会晚几分钟到半小时**。GitHub 的 cron 不保证准点，凌晨（UTC）是高锋时段，`00:07` 已经避开了整点。
2. **仓库 60 天没动静会自动停用定时任务**。这个脚本每天把稿子 commit 回去，正好保持活跃。
3. **私有仓库每月 2000 分钟免费额度**，一天一次约 1 分钟，绰绰有余。公开仓库不限时但稿子公开。
4. **免费额度会变**。Google 2025 年底砍过一轮免费额度，真被砍了就切 Groq，脚本两边都支持。
5. 内容质量取决于提示词和新闻源。不放心的话先手动跑几天，看 `drafts/` 里的稿子再决定要不要设成每天自动。

## 本地调试

```bash
node src/index.mjs --dry                        # 真抓网络，生成但不发信
FAKE_LLM=1 node src/index.mjs --dry --fixture test/fixture.xml   # 完全离线，自检管道
```

（本地跑需要能访问 `news.google.com` 和 `generativelanguage.googleapis.com`。）

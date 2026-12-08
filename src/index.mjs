#!/usr/bin/env node
// 每天：抓新闻 → 免费 LLM 写简报 → 发邮件 → 把稿子提交回仓库
// 全部跑在 GitHub Actions 上，不需要服务器、不需要常开的电脑。
//
// 用法：
//   node src/index.mjs            # 正常跑：生成 + 发信 + 写文件
//   node src/index.mjs --dry      # 只生成、写文件、打印，不发信
//   FAKE_LLM=1 node src/index.mjs --dry --fixture test/fixture.xml   # 离线管道自检

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mdToHtml, mdToPlain } from './render.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry');
const FIXTURE = (() => {
  const i = process.argv.indexOf('--fixture');
  return i > -1 ? path.resolve(process.argv[i + 1]) : null;
})();

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const brief = fs.readFileSync(path.join(ROOT, 'prompts', 'brief.md'), 'utf8');

const DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
const MM_DD = DATE.slice(5).replace('-', '/');

function log(...a) { console.log(`[${new Date().toISOString()}]`, ...a); }

// ---------- 抓新闻 ----------
function decodeEntities(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}

function stripTags(s) {
  return decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function parseRss(xml) {
  const out = [];
  const items = xml.split(/<item[\s>]/i).slice(1);
  for (const raw of items) {
    const item = raw.split(/<\/item>/i)[0];
    const pick = (tag) => {
      const m = item.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
      return m ? decodeEntities(m[1]).trim() : '';
    };
    const title = stripTags(pick('title'));
    let link = pick('link');
    if (!link) {
      const g = item.match(/<link[^>]*href="([^"]+)"/i);
      if (g) link = g[1];
    }
    const pub = pick('pubDate') || pick('published') || pick('updated');
    const desc = stripTags(pick('description')).slice(0, 300);
    const source = stripTags(pick('source'));
    if (!title || !link) continue;
    const t = Date.parse(pub);
    out.push({ title, link, desc, source, time: Number.isNaN(t) ? null : t });
  }
  return out;
}

async function fetchFeed(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; web3-daily-free/1.0)' },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return parseRss(await res.text());
}

function dedupeKey(t) {
  return t.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '').slice(0, 60);
}

async function collectNews() {
  if (FIXTURE) {
    log('fixture 模式：', FIXTURE);
    return filterItems(parseRss(fs.readFileSync(FIXTURE, 'utf8')), 30, 40);
  }
  const settled = await Promise.allSettled(
    cfg.queries.map((q) =>
      fetchFeed(
        `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`,
      ),
    ),
  );
  let items = [];
  let failed = 0;
  for (const s of settled) {
    if (s.status === 'fulfilled') items.push(...s.value);
    else failed++;
  }
  log(`抓取完成：${settled.length - failed}/${settled.length} 个查询成功，原始条目 ${items.length}`);
  if (items.length === 0) throw new Error('一条新闻都没抓到，检查网络或 queries');
  return filterItems(items, cfg.windowHours, cfg.maxItems);
}

function filterItems(all, windowHours, max) {
  const cutoff = Date.now() - windowHours * 3600 * 1000;
  const seen = new Set();
  const out = [];
  for (const it of all.sort((a, b) => (b.time ?? 0) - (a.time ?? 0))) {
    if (it.time && it.time < cutoff) continue;
    const k = dedupeKey(it.title);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(it);
    if (out.length >= max) break;
  }
  return out;
}

// ---------- 调模型 ----------
function buildPrompt(items, recent) {
  const list = items
    .map((it, i) => {
      const when = it.time ? new Date(it.time).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '时间未知';
      return `${i + 1}. ${it.title}\n   时间: ${when}${it.source ? ` | 来源: ${it.source}` : ''}\n   链接: ${it.link}\n   摘要: ${it.desc || '（无）'}`;
    })
    .join('\n\n');
  return [
    brief,
    `今天是 ${DATE}（北京时间），标题里的日期用 ${MM_DD}。`,
    recent.length ? `## 最近 14 天写过的选题（不要重复）\n${recent.join('\n')}` : '## 最近 14 天写过的选题\n（无）',
    `## 今天的新闻条目（时间倒序，共 ${items.length} 条）\n${list}`,
    '现在开始写这一期。',
  ].join('\n\n');
}

async function callGemini(prompt) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('缺少 GEMINI_API_KEY');
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 8192, topP: 0.95 },
      }),
      signal: AbortSignal.timeout(120000),
    },
  );
  const body = await res.text();
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${body.slice(0, 400)}`);
  const json = JSON.parse(body);
  const parts = json?.candidates?.[0]?.content?.parts ?? [];
  const text = parts.map((p) => p.text ?? '').join('');
  if (!text.trim()) throw new Error(`Gemini 返回空内容：${body.slice(0, 300)}`);
  return text;
}

async function callGroq(prompt) {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error('缺少 GROQ_API_KEY');
  const model = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.7,
      max_tokens: 8000,
    }),
    signal: AbortSignal.timeout(120000),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Groq ${res.status}: ${body.slice(0, 400)}`);
  const json = JSON.parse(body);
  const text = json?.choices?.[0]?.message?.content ?? '';
  if (!text.trim()) throw new Error('Groq 返回空内容');
  return text;
}

async function generate(prompt) {
  if (process.env.FAKE_LLM === '1') {
    log('FAKE_LLM=1：用假内容验证管道');
    const filler = '这是用于验证管道的占位文本，不含任何真实结论。审计视角要落到可以直接 grep 的检查点上，例如列出所有会改动外部池子储备的函数、确认同一条交易路径里谁还在用旧价格算账、数量参数有没有和池子真实深度对齐。';
    return `Web3 行业认知（${MM_DD}）

一句话主线：测试管道用的假内容，验证抓取、过滤、生成、落盘、推送五步能串起来。

## 一、测试协议：假条目

假事件一句话：某协议在测试链上被假金额攻击。

路径：假步骤一二三。

审计视角（查法）：
- ${filler}

一句话结论：业务逻辑。

## 二、测试协议二

假事件二。${filler}${filler}

## 三、测试协议三

假事件三。${filler}${filler}

## 补充漏洞类型：测试用舍入

定义：整除砍小数。例子：1 wei 换 1 份，抬高 totalAssets 后下一个人算出来是 0。审计清单：查除法方向、查 roundUp 版本、查等于 0 时是否 revert。

## 补充基础知识：测试用 nonce

nonce 是计数器。没有它会重放。审计看 verify 函数里有没有标记已用、有没有按签名人分开记、有没有验完立刻写回。

Web3 行业认知 ${DATE} v1.md`;
  }
  const provider = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();
  const call = provider === 'groq' ? callGroq : callGemini;
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await call(prompt);
    } catch (e) {
      lastErr = e;
      log(`模型调用第 ${attempt} 次失败：${e.message}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 20000));
    }
  }
  throw lastErr;
}

// ---------- 收尾：清洗、校验、落盘 ----------
function clean(md) {
  return md
    .replace(/^```(?:markdown|md)?\s*\n/i, '')
    .replace(/\n```\s*$/, '')
    .trim();
}

function validate(md) {
  const headings = (md.match(/^##\s+/gm) ?? []).length;
  if (headings < 4) throw new Error(`产出结构不完整，只有 ${headings} 个二级标题`);
  if (!/补充漏洞类型/.test(md)) throw new Error('缺少「补充漏洞类型」小节');
  if (!/补充基础知识/.test(md)) throw new Error('缺少「补充基础知识」小节');
  const len = md.replace(/\s/g, '').length;
  if (len < 700) throw new Error(`产出太短（${len} 字），可能被截断`);
  return { headings, len };
}

function recentTopics() {
  const p = path.join(ROOT, 'seen.md');
  if (!fs.existsSync(p)) return [];
  const cutoff = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
  return fs.readFileSync(p, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && l >= cutoff)
    .slice(-60);
}

function appendSeen(md) {
  const topics = [...md.matchAll(/^##\s+[一二三]、\s*(.+)$/gm)].map((m) => m[1].trim().slice(0, 60));
  if (!topics.length) return;
  const p = path.join(ROOT, 'seen.md');
  if (!fs.existsSync(p)) fs.writeFileSync(p, '# 已用选题（14 天内不重复）\n\n格式：`日期 | 协议/事件关键词 | 一句话`\n\n', 'utf8');
  const lines = topics.map((t) => `${DATE} | ${t} |`).join('\n');
  fs.appendFileSync(p, lines + '\n', 'utf8');
  log('seen.md 追加：', topics.join(' / '));
}

// ---------- 邮件 ----------

async function sendMail(md) {
  const to = (process.env.MAIL_TO || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (!to.length) throw new Error('缺少 MAIL_TO');
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!user || !pass) throw new Error('缺少 SMTP_USER / SMTP_PASS（QQ 邮箱用授权码）');
  const { default: nodemailer } = await import('nodemailer');
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST || cfg.smtp.host,
    port: Number(process.env.SMTP_PORT || cfg.smtp.port),
    secure: Number(process.env.SMTP_PORT || cfg.smtp.port) === 465,
    auth: { user, pass },
    connectionTimeout: 30000,
    greetingTimeout: 30000,
  });
  const info = await transport.sendMail({
    from: process.env.MAIL_FROM || user,
    to: to.join(', '),
    subject: `Web3 行业认知 ${DATE}`,
    text: mdToPlain(md),
    html: mdToHtml(md),
  });
  log('邮件已发送：', info.messageId, '->', to.join(', '));
}

// ---------- 主流程 ----------
async function main() {
  log(`开始：${DATE}（北京时间）`);
  const items = await collectNews();
  log(`时间窗内可用条目 ${items.length} 条，最新一条：${items[0]?.title?.slice(0, 60) ?? '无'}`);

  const prompt = buildPrompt(items, recentTopics());
  const raw = await generate(prompt);
  const md = clean(raw);
  const { headings, len } = validate(md);
  log(`产出校验通过：${headings} 个小节，${len} 字`);

  const draftDir = path.join(ROOT, 'drafts');
  fs.mkdirSync(draftDir, { recursive: true });
  const file = path.join(draftDir, `${DATE}.md`);
  fs.writeFileSync(file, md + '\n', 'utf8');
  log('已写入', path.relative(ROOT, file));

  appendSeen(md);

  if (DRY) {
    log('--dry：跳过发送');
    console.log('\n----- 正文预览（前 1200 字）-----\n' + md.slice(0, 1200) + '\n----- 预览结束 -----');
    return;
  }
  await sendMail(md);
}

main().catch((e) => {
  console.error('失败：', e?.stack || e?.message || e);
  process.exit(1);
});

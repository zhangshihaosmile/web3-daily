// Markdown → 邮件 HTML / 纯文本。故意保持极简：不引入 markdown 库，够用就行。

function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function mdToHtml(md) {
  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2">$1</a>');
  const out = [];
  out.push('<div style="font-family:-apple-system,Segoe UI,Microsoft YaHei,sans-serif;font-size:15px;line-height:1.75;color:#222;max-width:760px">');
  for (const line of md.split(/\r?\n/)) {
    if (/^###\s+/.test(line)) { out.push(`<h3>${inline(line.replace(/^###\s+/, ''))}</h3>`); continue; }
    if (/^##\s+/.test(line)) { out.push(`<h2 style="font-size:17px;margin-top:26px">${inline(line.replace(/^##\s+/, ''))}</h2>`); continue; }
    if (/^#\s+/.test(line)) { out.push(`<h1 style="font-size:19px">${inline(line.replace(/^#\s+/, ''))}</h1>`); continue; }
    if (/^\s*[-*]\s+/.test(line)) { out.push(`<div style="padding-left:18px">· ${inline(line.replace(/^\s*[-*]\s+/, ''))}</div>`); continue; }
    if (!line.trim()) { out.push('<br/>'); continue; }
    out.push(`<p style="margin:6px 0">${inline(line)}</p>`);
  }
  out.push('</div>');
  return out.join('\n');
}

export function mdToPlain(md) {
  return md
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 ($2)')
    .trim();
}

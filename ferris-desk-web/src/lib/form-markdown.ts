/**
 * A small, dependency-free Markdown preview.
 *
 * The Leptos Desk renders `Markdown Editor` with `marked`; M3 cannot add an npm
 * dependency, so this renders the subset that covers notes and descriptions:
 * headings, paragraphs, fenced code, lists, blockquotes, rules, links, bold,
 * italic, strikethrough and inline code.
 *
 * Safety rule: the source is escaped *first*, then the known markers are
 * replaced with markup. Raw HTML in the source therefore stays text, and a
 * `javascript:` link is rejected. It is a preview, not a CommonMark engine;
 * what the editor stores is still the user's source, untouched.
 */

import { escapeHtml } from "./form-html";

export function renderMarkdown(source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let paragraph: string[] = [];
  let list: { kind: "ul" | "ol"; items: string[] } | null = null;
  let code: string[] | null = null;
  let quote: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      out.push(`<p>${inline(paragraph.join(" "))}</p>`);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list !== null) {
      const items = list.items.map((item) => `<li>${inline(item)}</li>`).join("");
      out.push(`<${list.kind}>${items}</${list.kind}>`);
      list = null;
    }
  };
  const flushQuote = () => {
    if (quote.length > 0) {
      out.push(`<blockquote><p>${inline(quote.join(" "))}</p></blockquote>`);
      quote = [];
    }
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  for (const line of lines) {
    if (code !== null) {
      if (line.trimStart().startsWith("```")) {
        out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
        code = null;
      } else {
        code.push(line);
      }
      continue;
    }

    if (line.trimStart().startsWith("```")) {
      flushAll();
      code = [];
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading !== null) {
      flushAll();
      const level = heading[1]?.length ?? 1;
      out.push(`<h${level}>${inline(heading[2] ?? "")}</h${level}>`);
      continue;
    }

    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      flushAll();
      out.push("<hr />");
      continue;
    }

    const quoteLine = /^>\s?(.*)$/.exec(line);
    if (quoteLine !== null) {
      flushParagraph();
      flushList();
      quote.push(quoteLine[1] ?? "");
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet !== null) {
      flushParagraph();
      flushQuote();
      if (list === null || list.kind !== "ul") {
        flushList();
        list = { kind: "ul", items: [] };
      }
      list.items.push(bullet[1] ?? "");
      continue;
    }

    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ordered !== null) {
      flushParagraph();
      flushQuote();
      if (list === null || list.kind !== "ol") {
        flushList();
        list = { kind: "ol", items: [] };
      }
      list.items.push(ordered[1] ?? "");
      continue;
    }

    if (line.trim() === "") {
      flushAll();
      continue;
    }

    if (quote.length > 0) {
      flushQuote();
    }
    if (list !== null) {
      flushList();
    }
    paragraph.push(line.trim());
  }

  if (code !== null) {
    out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
  }
  flushAll();
  return out.join("\n");
}

/** Inline markers over already-escaped text. */
function inline(raw: string): string {
  let text = escapeHtml(raw);

  // Code spans first: their contents are literal, so no other marker applies.
  text = text.replace(/`([^`]+)`/g, (_match, code: string) => `<code>${code}</code>`);

  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label: string, href: string) => {
    const url = href.trim();
    if (!isSafeHref(url)) {
      return match;
    }
    return `<a href="${url}" rel="noopener noreferrer" target="_blank">${label}</a>`;
  });

  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  text = text.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
  text = text.replace(/(^|[^_])_([^_\s][^_]*)_/g, "$1<em>$2</em>");
  text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return text;
}

function isSafeHref(raw: string): boolean {
  const value = raw.toLowerCase();
  return (
    value.startsWith("http://") ||
    value.startsWith("https://") ||
    value.startsWith("mailto:") ||
    value.startsWith("/") ||
    value.startsWith("#")
  );
}

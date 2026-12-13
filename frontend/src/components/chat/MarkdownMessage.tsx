import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import { vscDarkPlus } from "react-syntax-highlighter/dist/esm/styles/prism";
import { Check, Copy } from "lucide-react";

interface MarkdownMessageProps {
  content: string;
}

function CodeBlock({
  language,
  code,
}: {
  language: string;
  code: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-slate-700/80 dark:border-cyan-500/25 bg-[#0b1220]">
      <div className="flex items-center justify-between border-b border-slate-700/70 dark:border-cyan-500/20 bg-slate-950/95 px-3.5 py-1.5 text-xs">
        <span className="font-mono uppercase tracking-wider text-cyan-300">
          {language || "code"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-[11px] text-slate-300 transition-colors hover:bg-cyan-500/15 hover:text-cyan-200"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              Copy
            </>
          )}
        </button>
      </div>
      <SyntaxHighlighter
        language={language || "text"}
        style={vscDarkPlus}
        customStyle={{
          margin: 0,
          padding: "0.9rem 1rem",
          background: "transparent",
          fontSize: "0.82rem",
          lineHeight: "1.55",
        }}
        wrapLongLines
      >
        {code}
      </SyntaxHighlighter>
    </div>
  );
}

export const MarkdownMessage: React.FC<MarkdownMessageProps> = React.memo(({ content }) => {
  return (
    <div className="jarvis-prose prose dark:prose-invert max-w-none break-words prose-headings:font-semibold prose-headings:tracking-tight prose-headings:text-slate-900 dark:prose-headings:text-cyan-200 prose-p:leading-7 prose-p:text-slate-800 dark:prose-p:text-slate-100 prose-a:text-sky-600 dark:prose-a:text-cyan-400 prose-strong:text-slate-950 dark:prose-strong:text-cyan-200 prose-li:text-slate-800 dark:prose-li:text-slate-200 prose-li:my-1">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          a({ href, children, ...props }) {
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-sky-400/50 underline-offset-2 hover:text-sky-700 dark:hover:text-cyan-300"
                {...props}
              >
                {children}
              </a>
            );
          },
          table({ children, ...props }) {
            return (
              <div className="my-3.5 overflow-x-auto rounded-xl border border-slate-200 dark:border-cyan-500/25 bg-white/70 dark:bg-slate-950/60">
                <table className="w-full border-collapse text-left text-sm" {...props}>
                  {children}
                </table>
              </div>
            );
          },
          thead({ children, ...props }) {
            return (
              <thead
                className="border-b border-slate-200 dark:border-cyan-500/25 bg-slate-100/90 dark:bg-cyan-950/40"
                {...props}
              >
                {children}
              </thead>
            );
          },
          th({ children, ...props }) {
            return (
              <th
                className="px-3.5 py-2 font-semibold text-slate-900 dark:text-cyan-200"
                {...props}
              >
                {children}
              </th>
            );
          },
          td({ children, ...props }) {
            return (
              <td
                className="border-t border-slate-200/80 dark:border-cyan-500/15 px-3.5 py-2 text-slate-700 dark:text-slate-200"
                {...props}
              >
                {children}
              </td>
            );
          },
          blockquote({ children, ...props }) {
            return (
              <blockquote
                className="my-3 border-l-4 border-sky-500 dark:border-cyan-400 bg-sky-50/70 dark:bg-cyan-950/30 px-3.5 py-2 rounded-r-lg text-slate-700 dark:text-slate-200"
                {...props}
              >
                {children}
              </blockquote>
            );
          },
          code({ className, children, ...props }) {
            const match = /language-(\w+)/.exec(className || "");
            const codeString = String(children).replace(/\n$/, "");
            const isBlock = Boolean(match) || codeString.includes("\n");
            if (isBlock) {
              return (
                <CodeBlock
                  language={match ? match[1] : "text"}
                  code={codeString}
                />
              );
            }
            return (
              <code
                className="rounded bg-slate-100 dark:bg-cyan-950/60 px-1.5 py-0.5 font-mono text-[0.83em] text-sky-700 dark:text-cyan-300 border border-slate-200 dark:border-cyan-500/20"
                {...props}
              >
                {children}
              </code>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});

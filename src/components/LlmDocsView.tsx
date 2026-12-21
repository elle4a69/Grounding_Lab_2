import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Download,
  FileCode2,
  FileText,
  Link2,
} from 'lucide-react';
import {
  buildLlmDocSections,
  buildLlmDocumentationMarkdown,
  buildLlmSystemPromptSnippet,
} from '../lib/llmDocumentation.ts';
import type {
  CustomApiServerStatus,
  SearchPlaybook,
  SearchRunConfig,
} from '../types/search.ts';

interface LlmDocsViewProps {
  activeConfig: SearchRunConfig;
  playbooks: SearchPlaybook[];
}

function renderFormattedDocBlock(markdown: string) {
  // Lightweight safe Markdown block renderer (headings, code fences, bullet lists, tables, paragraphs)
  // Uses pure React elements — zero raw HTML injection.
  const lines = markdown.split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing fence
      elements.push(
        <div
          key={`code_${i}`}
          className="my-2.5 border border-slate-200 dark:border-slate-800 rounded overflow-hidden bg-slate-50 dark:bg-slate-900"
        >
          {lang && (
            <div className="px-3 py-1 border-b border-slate-200 dark:border-slate-800 text-[10px] font-mono uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {lang}
            </div>
          )}
          <pre className="p-3 text-xs font-mono leading-5 text-slate-800 dark:text-slate-200 overflow-x-auto">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>
      );
      continue;
    }

    // Markdown table
    if (line.trim().startsWith('|') && i + 1 < lines.length && lines[i + 1].includes('---')) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim());

      const headers = parseRow(line);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i++;
      }

      elements.push(
        <div
          key={`tbl_${i}`}
          className="my-3 overflow-x-auto border border-slate-200 dark:border-slate-800 rounded"
        >
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400">
                {headers.map((h, hi) => (
                  <th key={hi} className="py-2 px-3 font-semibold">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td
                      key={ci}
                      className="py-2 px-3 text-slate-700 dark:text-slate-300 align-top"
                    >
                      {renderInlineCodeAndBold(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Headings
    if (line.startsWith('## ')) {
      elements.push(
        <h3
          key={`h2_${i}`}
          className="text-sm font-semibold text-slate-950 dark:text-white tracking-tight pt-1"
        >
          {line.slice(3)}
        </h3>
      );
      i++;
      continue;
    }

    if (line.startsWith('### ')) {
      elements.push(
        <h4
          key={`h3_${i}`}
          className="text-xs font-semibold text-slate-900 dark:text-slate-100 pt-2"
        >
          {renderInlineCodeAndBold(line.slice(4))}
        </h4>
      );
      i++;
      continue;
    }

    // Bullet list (including indented sub-bullets)
    if (/^\s*-\s/.test(line)) {
      const items: Array<{ text: string; nested: boolean }> = [];
      while (i < lines.length && /^\s*-\s/.test(lines[i])) {
        const nested = /^\s{2,}-\s/.test(lines[i]);
        items.push({ text: lines[i].replace(/^\s*-\s/, ''), nested });
        i++;
      }
      elements.push(
        <ul key={`ul_${i}`} className="list-disc pl-5 space-y-1.5 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
          {items.map((item, idx) => (
            <li key={idx} className={item.nested ? 'ml-4 list-[circle]' : undefined}>
              {renderInlineCodeAndBold(item.text)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Numbered list
    if (/^\d+\.\s/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s/, ''));
        i++;
      }
      elements.push(
        <ol key={`ol_${i}`} className="list-decimal pl-5 space-y-1.5 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineCodeAndBold(item)}</li>
          ))}
        </ol>
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Paragraph
    elements.push(
      <p key={`p_${i}`} className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
        {renderInlineCodeAndBold(line)}
      </p>
    );
    i++;
  }

  return elements;
}

function renderInlineCodeAndBold(text: string): React.ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="font-mono text-[11px] text-slate-900 dark:text-slate-100 bg-slate-100 dark:bg-slate-800/80 px-1 py-0.5 rounded"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900 dark:text-slate-100">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export function LlmDocsView({ activeConfig, playbooks }: LlmDocsViewProps) {
  const [viewMode, setViewMode] = useState<'rendered' | 'raw'>('rendered');
  const [selectedSectionId, setSelectedSectionId] = useState<string>('overview');
  const [customApiStatus, setCustomApiStatus] = useState<CustomApiServerStatus | null>(null);
  const [copiedFull, setCopiedFull] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const appOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const docsEndpointUrl = `${appOrigin}/api/docs/llm`;

  useEffect(() => {
    let cancelled = false;
    fetch('/api/custom-api/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setCustomApiStatus(data as CustomApiServerStatus);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const docContext = useMemo(
    () => ({
      activeConfig,
      playbooks,
      customApiStatus,
      appOrigin,
    }),
    [activeConfig, playbooks, customApiStatus, appOrigin]
  );

  const sections = useMemo(() => buildLlmDocSections(docContext), [docContext]);
  const fullMarkdown = useMemo(() => buildLlmDocumentationMarkdown(docContext), [docContext]);
  const llmPromptSnippet = useMemo(() => buildLlmSystemPromptSnippet(appOrigin), [appOrigin]);
  const approxTokens = Math.max(1, Math.ceil(fullMarkdown.length / 4));

  const handleCopyFull = async () => {
    try {
      await navigator.clipboard.writeText(fullMarkdown);
      setCopiedFull(true);
      setTimeout(() => setCopiedFull(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(llmPromptSnippet);
      setCopiedPrompt(true);
      setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleCopyEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(docsEndpointUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      // ignore
    }
  };

  const handleDownloadMd = () => {
    const blob = new Blob([fullMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'GROUNDING_LAB_LLM_DOCS.md';
    a.click();
    URL.revokeObjectURL(url);
  };

  const scrollToSection = (id: string) => {
    setSelectedSectionId(id);
    setViewMode('rendered');
    requestAnimationFrame(() => {
      const el = document.getElementById(`llm-doc-section-${id}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-white dark:bg-slate-950">
      {/* Header Bar */}
      <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <h1 className="font-display text-base font-bold text-slate-950 dark:text-white tracking-tight">
              LLM Operational Documentation
            </h1>
          </div>
          <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-1">
            {sections.length} sections · ~{approxTokens.toLocaleString()} tokens · live endpoint GET /api/docs/llm
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded">
            <button
              type="button"
              onClick={() => setViewMode('rendered')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                viewMode === 'rendered'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Structured Guide
            </button>
            <button
              type="button"
              onClick={() => setViewMode('raw')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                viewMode === 'raw'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <FileCode2 className="w-3.5 h-3.5" />
              Raw Markdown
            </button>
          </div>

          <button
            type="button"
            onClick={handleCopyEndpoint}
            title="Copy machine-readable documentation URL for an LLM or script"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 transition-colors whitespace-nowrap"
          >
            {copiedUrl ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Link2 className="w-3.5 h-3.5" />}
            {copiedUrl ? 'URL Copied' : 'Copy Endpoint'}
          </button>

          <button
            type="button"
            onClick={handleDownloadMd}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-900 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Download .md
          </button>

          <button
            type="button"
            onClick={handleCopyPrompt}
            title="Copy ready-to-paste LLM system instructions block"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-800 dark:text-slate-100 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded transition-colors whitespace-nowrap"
          >
            {copiedPrompt ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedPrompt ? 'Prompt Copied' : 'Copy LLM Prompt'}
          </button>

          <button
            type="button"
            onClick={handleCopyFull}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors whitespace-nowrap"
          >
            {copiedFull ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedFull ? 'Copied for LLM' : 'Copy Full Spec for LLM'}
          </button>
        </div>
      </div>

      {/* Two-Column Body: TOC Sidebar + Main Documentation */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Table of Contents */}
        <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/20 overflow-y-auto p-4 space-y-4">
          <div>
            <p className="text-[11px] font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
              Contents
            </p>
            <nav className="space-y-1">
              {sections.map((sec) => {
                const active = selectedSectionId === sec.id && viewMode === 'rendered';
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => scrollToSection(sec.id)}
                    className={`w-full text-left px-2.5 py-2 rounded text-xs transition-colors ${
                      active
                        ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-400 font-medium border border-slate-200 dark:border-slate-700'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100/70 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="truncate">{sec.title}</div>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <p className="font-mono uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Programmatic Access
            </p>
            <p className="leading-relaxed">
              External LLMs, MCP clients, and scripts can fetch specs directly:
            </p>
            <code className="block p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[10px] text-slate-700 dark:text-slate-300 break-all">
              GET /api/docs/llm
            </code>
            <code className="block p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[10px] text-slate-700 dark:text-slate-300 break-all">
              GET /api/docs/llm?format=json
            </code>
            <code className="block p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[10px] text-slate-700 dark:text-slate-300 break-all">
              GET /api/openapi.yaml
            </code>
            <code className="block p-2 rounded bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-[10px] text-slate-700 dark:text-slate-300 break-all">
              POST /mcp
            </code>
          </div>
        </aside>

        {/* Documentation Viewport */}
        <div className="flex-1 min-w-0 overflow-y-auto p-6">
          {viewMode === 'raw' ? (
            <div className="max-w-4xl mx-auto">
              <pre className="p-4 border border-slate-200 dark:border-slate-800 rounded bg-slate-50 dark:bg-slate-900 font-mono text-xs leading-5 text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
                {fullMarkdown}
              </pre>
            </div>
          ) : (
            <div className="max-w-4xl mx-auto space-y-8 pb-10">
              {sections.map((sec) => (
                <section
                  key={sec.id}
                  id={`llm-doc-section-${sec.id}`}
                  className="pb-6 border-b border-slate-200 dark:border-slate-800 last:border-b-0 space-y-2.5"
                >
                  {renderFormattedDocBlock(sec.markdown)}
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

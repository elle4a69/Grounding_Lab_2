import React, { useMemo, useState } from 'react';
import { Check, Copy, Search } from 'lucide-react';

interface JsonViewerProps {
  data: unknown;
  title?: string;
  maxHeightClass?: string;
  searchable?: boolean;
  renderLine?: (line: string) => React.ReactNode;
}

export function JsonViewer({
  data,
  title,
  maxHeightClass = 'max-h-[480px]',
  searchable = true,
  renderLine,
}: JsonViewerProps) {
  const [copied, setCopied] = useState(false);
  const [filter, setFilter] = useState('');

  const formatted = useMemo(() => {
    try {
      return typeof data === 'string' ? data : JSON.stringify(data, null, 2);
    } catch {
      return String(data ?? '');
    }
  }, [data]);

  const lines = useMemo(() => formatted.split('\n'), [formatted]);

  const displayedLines = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return lines.map((line, i) => ({ line, num: i + 1, matched: false }));
    return lines
      .map((line, i) => ({ line, num: i + 1, matched: line.toLowerCase().includes(q) }))
      .filter((entry) => entry.matched);
  }, [lines, filter]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard denial
    }
  };

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden bg-slate-50/60 dark:bg-slate-900/60">
      <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/60">
        <div className="flex items-center gap-2 min-w-0">
          {title && (
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300 truncate">
              {title}
            </span>
          )}
          <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 whitespace-nowrap">
            {lines.length} lines
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {searchable && (
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 pointer-events-none" />
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter lines..."
                className="pl-7 pr-2 py-1 text-xs font-mono bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 dark:focus:border-blue-500 w-36"
              />
            </div>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-900 transition-colors whitespace-nowrap shrink-0"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                Copied
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" />
                Copy
              </>
            )}
          </button>
        </div>
      </div>

      <div className={`overflow-auto ${maxHeightClass} p-3 font-mono text-[12px] leading-5`}>
        {displayedLines.length === 0 ? (
          <div className="text-slate-400 dark:text-slate-500 text-xs py-2">
            No lines match "{filter}".
          </div>
        ) : (
          <pre className="m-0">
            {displayedLines.map((entry) => (
              <div
                key={entry.num}
                className={`flex gap-3 px-1 rounded ${
                  entry.matched ? 'bg-blue-600/10 dark:bg-blue-500/20' : ''
                }`}
              >
                <span className="select-none text-slate-400 dark:text-slate-600 w-8 text-right shrink-0 tabular-nums">
                  {entry.num}
                </span>
                <span className="text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-all">
                  {renderLine ? renderLine(entry.line) : entry.line}
                </span>
              </div>
            ))}
          </pre>
        )}
      </div>
    </div>
  );
}

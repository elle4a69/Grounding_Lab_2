import React, { useMemo } from 'react';
import { ExternalLink } from 'lucide-react';
import {
  resolveAglc4CitationsInText,
  type Aglc4ContextSource,
} from '../lib/aglc4Resolver.ts';

interface Aglc4LinkedTextProps {
  text: string;
  sources: Aglc4ContextSource[];
  preferredSourceIndices?: number[];
  showUnresolvedUnderline?: boolean;
}

export function Aglc4LinkedText({
  text,
  sources,
  preferredSourceIndices,
  showUnresolvedUnderline = true,
}: Aglc4LinkedTextProps) {
  const segments = useMemo(
    () => resolveAglc4CitationsInText(text, sources, preferredSourceIndices),
    [text, sources, preferredSourceIndices]
  );

  if (segments.length === 1 && segments[0].type === 'text') {
    return <>{text}</>;
  }

  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') {
          return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
        }

        const { citation } = seg;
        if (citation.resolved && citation.source) {
          const tooltip = [
            `AGLC4 ${citation.kind.replace('_', ' ')}: ${citation.normalized}`,
            `Official source [${citation.source.index + 1}]: ${citation.source.domain}`,
            citation.source.title && citation.source.title !== citation.source.domain
              ? citation.source.title
              : '',
            citation.matchReason ? `Matched via: ${citation.matchReason}` : '',
          ]
            .filter(Boolean)
            .join('\n');

          return (
            <a
              key={idx}
              href={citation.source.uri}
              target="_blank"
              rel="noopener noreferrer"
              title={tooltip}
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-baseline gap-0.5 text-blue-700 dark:text-blue-400 underline decoration-blue-400/70 dark:decoration-blue-500/60 underline-offset-2 hover:text-blue-900 dark:hover:text-blue-300 hover:decoration-blue-600 font-medium transition-colors"
            >
              <span>{citation.raw}</span>
              <ExternalLink className="w-2.5 h-2.5 self-center shrink-0 opacity-80" />
            </a>
          );
        }

        if (!showUnresolvedUnderline) {
          return <React.Fragment key={idx}>{citation.raw}</React.Fragment>;
        }

        return (
          <span
            key={idx}
            title={`AGLC4 citation detected (${citation.normalized}) — no matching official source URL found in current context`}
            className="underline decoration-dotted decoration-amber-500/80 dark:decoration-amber-400/70 underline-offset-2 cursor-help"
          >
            {citation.raw}
          </span>
        );
      })}
    </>
  );
}

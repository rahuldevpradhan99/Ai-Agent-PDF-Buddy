'use client';

import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Citation } from '@docbuddy/shared';

interface MarkdownWithCitationsProps {
  content: string;
  citations: Citation[];
  onSelectCitation?: (citation: Citation) => void;
  activeCitationKey?: string | null;
}

function renderTextWithCitations(
  text: string,
  citations: Citation[],
  onSelectCitation?: (citation: Citation) => void,
  activeCitationKey?: string | null,
): React.ReactNode {
  const byIndex = new Map<number, Citation>();
  for (const c of citations) {
    byIndex.set(c.index, c);
  }

  const parts = text.split(/(\[\d+\])/g);
  if (parts.length === 1) return text;

  return parts.map((part, idx) => {
    const match = part.match(/^\[(\d+)\]$/);
    if (!match) return <React.Fragment key={idx}>{part}</React.Fragment>;
    const num = Number(match[1]);
    const citation = byIndex.get(num);
    if (!citation) {
      return (
        <span key={idx} className="text-slate-400 text-xs">
          {part}
        </span>
      );
    }

    const key = `${citation.chunkId}:${citation.index}`;
    const isActive = activeCitationKey === key;
    return (
      <button
        key={idx}
        type="button"
        onClick={() => onSelectCitation?.(citation)}
        title={`${citation.documentTitle} (v${citation.versionNumber}, p.${citation.pageStart})`}
        className={`mx-0.5 inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold align-baseline transition-colors ${
          isActive
            ? 'bg-slate-900 text-white ring-2 ring-amber-400'
            : citation.status === 'deleted'
              ? 'bg-rose-50 text-rose-700 border border-rose-200'
              : 'bg-amber-100 text-amber-900 hover:bg-amber-200 border border-amber-300/70'
        }`}
      >
        [{num}]
      </button>
    );
  });
}

function processChildren(
  children: React.ReactNode,
  citations: Citation[],
  onSelectCitation?: (citation: Citation) => void,
  activeCitationKey?: string | null,
): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child === 'string') {
      return renderTextWithCitations(child, citations, onSelectCitation, activeCitationKey);
    }
    return child;
  });
}

export function MarkdownWithCitations({
  content,
  citations,
  onSelectCitation,
  activeCitationKey,
}: MarkdownWithCitationsProps) {
  return (
    <div className="prose-docvault">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          p: ({ children }) => <p>{processChildren(children, citations, onSelectCitation, activeCitationKey)}</p>,
          li: ({ children }) => <li>{processChildren(children, citations, onSelectCitation, activeCitationKey)}</li>,
          td: ({ children }) => <td>{processChildren(children, citations, onSelectCitation, activeCitationKey)}</td>,
          th: ({ children }) => <th>{processChildren(children, citations, onSelectCitation, activeCitationKey)}</th>,
          strong: ({ children }) => (
            <strong className="font-semibold text-slate-900">
              {processChildren(children, citations, onSelectCitation, activeCitationKey)}
            </strong>
          ),
          blockquote: ({ children }) => <blockquote>{children}</blockquote>,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export function HighlightedProse({ text, terms }: { text: string; terms: string[] }) {
  const cleanTerms = terms.filter((t) => t.length >= 2).slice(0, 12);
  if (cleanTerms.length === 0) {
    return <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">{text}</p>;
  }

  const escaped = cleanTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const segments = text.split(regex);

  return (
    <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
      {segments.map((seg, i) => {
        const isHit = i % 2 === 1;
        return isHit ? (
          <mark key={i} className="rounded bg-amber-200/80 px-0.5 text-slate-950 font-medium">
            {seg}
          </mark>
        ) : (
          <React.Fragment key={i}>{seg}</React.Fragment>
        );
      })}
    </p>
  );
}

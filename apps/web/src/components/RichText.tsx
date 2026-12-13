import React from "react";

function renderInline(text: string, invertCode = false): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*|_[^_\n]+_)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className={
            invertCode
              ? "rounded bg-red-800 px-1 py-0.5 font-mono text-[11px] text-white"
              : "rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] text-slate-800"
          }
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (
      ((part.startsWith("*") && part.endsWith("*")) || (part.startsWith("_") && part.endsWith("_"))) &&
      part.length > 2
    ) {
      return (
        <em key={idx} className="italic">
          {part.slice(1, -1)}
        </em>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function RichText({
  text,
  invert = false,
  className = "",
}: {
  text: string;
  invert?: boolean;
  className?: string;
}) {
  const lines = text.split("\n");

  return (
    <div className={`space-y-1.5 leading-relaxed ${className}`}>
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) {
          return <div key={idx} className="h-1" />;
        }

        // Headings: #, ##, ###, ####
        const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
        if (headingMatch) {
          const level = headingMatch[1]!.length;
          const content = headingMatch[2]!;
          const sizeCls =
            level === 1
              ? "text-sm sm:text-base font-bold pt-1"
              : level === 2
                ? "text-xs sm:text-sm font-bold pt-1"
                : "text-xs sm:text-sm font-semibold pt-0.5";
          return (
            <div key={idx} className={sizeCls}>
              {renderInline(content, invert)}
            </div>
          );
        }

        // Bullet list: -, *, •
        const bulletMatch = line.match(/^([-*•])\s+(.+)$/);
        if (bulletMatch) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-current shrink-0 opacity-75" />
              <div className="min-w-0 flex-1">{renderInline(bulletMatch[2]!, invert)}</div>
            </div>
          );
        }

        // Numbered list: 1. / 1)
        const numMatch = line.match(/^(\d+[.)])\s+(.+)$/);
        if (numMatch) {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-1">
              <span className="font-semibold shrink-0">{numMatch[1]}</span>
              <div className="min-w-0 flex-1">{renderInline(numMatch[2]!, invert)}</div>
            </div>
          );
        }

        return <div key={idx}>{renderInline(line, invert)}</div>;
      })}
    </div>
  );
}

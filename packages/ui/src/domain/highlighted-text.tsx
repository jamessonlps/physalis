import type { HighlightedPart } from '#lib/domain';

function HighlightedText({ parts }: { parts: HighlightedPart[] }) {
  return (
    <>
      {parts.map((part, index) =>
        part.match ? (
          <mark key={index} className="rounded-xs bg-highlight px-px text-foreground">
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

export { HighlightedText };

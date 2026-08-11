type MarkdownBlock =
  | { type: "heading"; level: 2 | 3 | 4; text: string }
  | { type: "paragraph"; text: string }
  | { type: "unordered-list"; items: string[] }
  | { type: "ordered-list"; items: string[] }
  | { type: "quote"; text: string }
  | { type: "code"; text: string };

export function parseSafeMarkdown(markdown: string) {
  const blocks: MarkdownBlock[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let lineIndex = 0;

  while (lineIndex < lines.length) {
    const line = lines[lineIndex];

    if (!line.trim()) {
      lineIndex += 1;
      continue;
    }

    if (line.trimStart().startsWith("```")) {
      const codeLines: string[] = [];
      lineIndex += 1;

      while (
        lineIndex < lines.length &&
        !lines[lineIndex].trimStart().startsWith("```")
      ) {
        codeLines.push(lines[lineIndex]);
        lineIndex += 1;
      }

      blocks.push({ type: "code", text: codeLines.join("\n") });
      lineIndex += 1;
      continue;
    }

    const heading = /^(#{1,4})\s+(.+)$/.exec(line);

    if (heading) {
      blocks.push({
        type: "heading",
        level: Math.max(2, heading[1].length) as 2 | 3 | 4,
        text: heading[2],
      });
      lineIndex += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];

      while (
        lineIndex < lines.length &&
        /^\s*[-*]\s+/.test(lines[lineIndex])
      ) {
        items.push(lines[lineIndex].replace(/^\s*[-*]\s+/, ""));
        lineIndex += 1;
      }

      blocks.push({ type: "unordered-list", items });
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];

      while (
        lineIndex < lines.length &&
        /^\s*\d+\.\s+/.test(lines[lineIndex])
      ) {
        items.push(lines[lineIndex].replace(/^\s*\d+\.\s+/, ""));
        lineIndex += 1;
      }

      blocks.push({ type: "ordered-list", items });
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];

      while (
        lineIndex < lines.length &&
        /^\s*>\s?/.test(lines[lineIndex])
      ) {
        quoteLines.push(lines[lineIndex].replace(/^\s*>\s?/, ""));
        lineIndex += 1;
      }

      blocks.push({ type: "quote", text: quoteLines.join(" ") });
      continue;
    }

    const paragraphLines = [line.trim()];
    lineIndex += 1;

    while (
      lineIndex < lines.length &&
      lines[lineIndex].trim() &&
      !/^(#{1,4})\s+/.test(lines[lineIndex]) &&
      !/^\s*(?:[-*]|\d+\.)\s+/.test(lines[lineIndex]) &&
      !/^\s*>\s?/.test(lines[lineIndex]) &&
      !lines[lineIndex].trimStart().startsWith("```")
    ) {
      paragraphLines.push(lines[lineIndex].trim());
      lineIndex += 1;
    }

    blocks.push({
      type: "paragraph",
      text: paragraphLines.join(" "),
    });
  }

  return blocks;
}

export function SafeMarkdown({ markdown }: { markdown: string }) {
  const blocks = parseSafeMarkdown(markdown);

  return (
    <div className="analysis-markdown">
      {blocks.map((block, index) => {
        const key = `${block.type}-${index}`;

        switch (block.type) {
          case "heading": {
            if (block.level === 2) {
              return <h3 key={key}>{block.text}</h3>;
            }

            return <h4 key={key}>{block.text}</h4>;
          }
          case "paragraph":
            return <p key={key}>{block.text}</p>;
          case "unordered-list":
            return (
              <ul key={key}>
                {block.items.map((item, itemIndex) => (
                  <li key={`${key}-${itemIndex}`}>{item}</li>
                ))}
              </ul>
            );
          case "ordered-list":
            return (
              <ol key={key}>
                {block.items.map((item, itemIndex) => (
                  <li key={`${key}-${itemIndex}`}>{item}</li>
                ))}
              </ol>
            );
          case "quote":
            return <blockquote key={key}>{block.text}</blockquote>;
          case "code":
            return (
              <pre key={key}>
                <code>{block.text}</code>
              </pre>
            );
        }
      })}
    </div>
  );
}

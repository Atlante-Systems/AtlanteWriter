import mammoth from "mammoth";
import {
  AlignmentType,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
} from "docx";

export interface DocxImportResult {
  text: string;
  warnings: string[];
}

function escapeMarkdownText(value: string): string {
  // Keep prose intact; only normalise whitespace.
  return value.replace(/\u00a0/g, " ");
}

function renderChildren(node: Node): string {
  let result = "";
  node.childNodes.forEach((child) => {
    result += renderNode(child);
  });
  return result;
}

function renderNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return escapeMarkdownText(node.textContent ?? "");
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";

  const element = node as HTMLElement;
  const tag = element.tagName.toLowerCase();
  const inner = renderChildren(element);

  switch (tag) {
    case "h1":
      return `\n\n# ${inner.trim()}\n\n`;
    case "h2":
      return `\n\n## ${inner.trim()}\n\n`;
    case "h3":
      return `\n\n### ${inner.trim()}\n\n`;
    case "h4":
      return `\n\n#### ${inner.trim()}\n\n`;
    case "h5":
      return `\n\n##### ${inner.trim()}\n\n`;
    case "h6":
      return `\n\n###### ${inner.trim()}\n\n`;
    case "p":
      return `\n\n${inner.trim()}\n\n`;
    case "br":
      return "\n";
    case "strong":
    case "b":
      return inner.trim() ? `**${inner.trim()}**` : "";
    case "em":
    case "i":
      return inner.trim() ? `*${inner.trim()}*` : "";
    case "blockquote":
      return `\n\n> ${inner.trim().replace(/\n/g, "\n> ")}\n\n`;
    case "ul":
    case "ol":
      return `\n${inner}\n`;
    case "li":
      return `\n- ${inner.trim()}`;
    case "table":
      return `\n\n${inner}\n\n`;
    case "tr":
      return `\n|${inner}`;
    case "td":
    case "th":
      return ` ${inner.trim()} |`;
    default:
      return inner;
  }
}

function htmlToMarkdown(html: string): string {
  if (typeof DOMParser === "undefined") {
    return html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|h[1-6]|li|tr)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  const doc = new DOMParser().parseFromString(html, "text/html");
  const markdown = renderChildren(doc.body);
  return (
    markdown
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/^\n+/, "")
      .trimEnd() + "\n"
  );
}

/** Import a `.docx` file (as raw bytes) into Markdown text. */
export async function importDocx(bytes: Uint8Array): Promise<DocxImportResult> {
  const arrayBuffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;

  const result = await mammoth.convertToHtml({ arrayBuffer });
  return {
    text: htmlToMarkdown(result.value),
    warnings: result.messages
      .filter((message) => message.type === "warning")
      .map((message) => message.message),
  };
}

function inlineRuns(text: string): TextRun[] {
  const runs: TextRun[] = [];
  const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) {
      runs.push(new TextRun(text.slice(last, match.index)));
    }
    const token = match[0];
    if (token.startsWith("**")) {
      runs.push(new TextRun({ text: token.slice(2, -2), bold: true }));
    } else if (token.startsWith("`")) {
      runs.push(new TextRun({ text: token.slice(1, -1), font: "Consolas" }));
    } else {
      runs.push(new TextRun({ text: token.slice(1, -1), italics: true }));
    }
    last = pattern.lastIndex;
  }

  if (last < text.length) runs.push(new TextRun(text.slice(last)));
  if (runs.length === 0) runs.push(new TextRun(""));
  return runs;
}

const HEADINGS = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
];

function markdownToParagraphs(markdown: string): Paragraph[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const paragraphs: Paragraph[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trimEnd();

    if (!line.trim()) {
      paragraphs.push(new Paragraph({ children: [] }));
      i += 1;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      paragraphs.push(
        new Paragraph({
          heading: HEADINGS[heading[1].length - 1],
          children: inlineRuns(heading[2].trim()),
        }),
      );
      i += 1;
      continue;
    }

    const trimmed = line.trim();
    if (
      /^(?:\*\s*){3,}$/.test(trimmed) ||
      /^(?:-{3,}|_{3,})$/.test(trimmed)
    ) {
      paragraphs.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [new TextRun("* * *")],
        }),
      );
      i += 1;
      continue;
    }

    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      paragraphs.push(
        new Paragraph({
          bullet: { level: 0 },
          children: inlineRuns(bullet[1]),
        }),
      );
      i += 1;
      continue;
    }

    // Join hard-wrapped Markdown lines into a single paragraph.
    let paragraphText = trimmed;
    while (
      i + 1 < lines.length &&
      lines[i + 1].trim() &&
      !/^#{1,6}\s+/.test(lines[i + 1]) &&
      !/^\s*[-*+]\s+/.test(lines[i + 1]) &&
      !/^(?:\*\s*){3,}$/.test(lines[i + 1].trim())
    ) {
      i += 1;
      paragraphText += " " + lines[i].trim();
    }

    paragraphs.push(new Paragraph({ children: inlineRuns(paragraphText) }));
    i += 1;
  }

  return paragraphs.length > 0 ? paragraphs : [new Paragraph({})];
}

/** Export Markdown text as a Word `.docx` blob. */
export async function exportDocx(markdown: string, title: string): Promise<Blob> {
  const doc = new Document({
    creator: "Revision Bible",
    title,
    description: "Exported from Revision Bible",
    sections: [
      {
        properties: {},
        children: markdownToParagraphs(markdown),
      },
    ],
  });
  return Packer.toBlob(doc);
}

import { KNOWLEDGE_CONSTANTS } from './knowledge.constants';

const DEFAULT_DOC_TITLE = 'Cẩm nang du lịch';

export interface ParsedFrontmatter {
  title: string;
  area_slug?: string;
}

export interface ParsedMarkdownDoc {
  frontmatter: ParsedFrontmatter;
  body: string;
}

export interface SemanticChunk {
  content: string;
  breadcrumbs: string;
}

/** Reads one top-level scalar (`key: "value"`) from a YAML block. Other keys (lists, notes) are ignored. */
function readYamlScalar(yamlBlock: string, key: string): string | undefined {
  const match = yamlBlock.match(
    new RegExp(`^${key}:\\s*["']?(.*?)["']?\\s*$`, 'm'),
  );
  return match?.[1] || undefined;
}

/**
 * Pure function: splits YAML Frontmatter and body from a raw markdown string.
 * Only `title` and `area_slug` are consumed by the RAG pipeline; any other key is authoring notes.
 */
export function parseFrontmatter(raw: string): ParsedMarkdownDoc {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    return { frontmatter: { title: DEFAULT_DOC_TITLE }, body: raw };
  }

  const [, yamlBlock, body] = match;
  return {
    frontmatter: {
      title: readYamlScalar(yamlBlock, 'title') ?? DEFAULT_DOC_TITLE,
      area_slug: readYamlScalar(yamlBlock, 'area_slug'),
    },
    body,
  };
}

/**
 * Splits oversized chunk body at paragraph/line/sentence boundaries while keeping trailing overlap.
 */
function splitOversizedBody(text: string): string[] {
  const maxLen = KNOWLEDGE_CONSTANTS.MAX_CHUNK_CHAR_LENGTH;
  if (text.length <= maxLen) return [text];

  const overlapCap = KNOWLEDGE_CONSTANTS.CHUNK_OVERLAP_CHARS;
  const segments = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  // If a single dense paragraph exceeds maxLen, subdivide by single newlines first.
  const atomicParts: string[] = [];
  for (const seg of segments) {
    if (seg.length <= maxLen) {
      atomicParts.push(seg);
      continue;
    }
    const subLines = seg
      .split(/\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const sub of subLines) {
      if (sub.length <= maxLen) {
        atomicParts.push(sub);
      } else {
        for (let i = 0; i < sub.length; i += maxLen - overlapCap) {
          atomicParts.push(sub.slice(i, i + maxLen));
        }
      }
    }
  }

  const pieces: string[] = [];
  let current = '';

  for (const part of atomicParts) {
    const candidate = current ? `${current}\n\n${part}` : part;
    if (candidate.length <= maxLen) {
      current = candidate;
      continue;
    }

    if (current) {
      pieces.push(current);
      const overlap =
        current.length > overlapCap
          ? current
              .slice(-overlapCap)
              .replace(/^\S*\s+/, '')
              .trim()
          : current;
      current =
        overlap && overlap.length + part.length + 2 <= maxLen
          ? `${overlap}\n\n${part}`
          : part;
    } else {
      pieces.push(part);
      current = '';
    }
  }

  if (current) {
    pieces.push(current);
  }
  return pieces;
}

/**
 * Pure function: splits markdown body by Heading 2 (##) and Heading 3 (###).
 * Merges short H2 intros into their first child H3 chunk, caps oversized chunks,
 * and injects hierarchical Breadcrumbs so every chunk is context-aware.
 */
export function createSemanticChunks(
  docTitle: string,
  body: string,
): SemanticChunk[] {
  const chunks: SemanticChunk[] = [];
  const lines = body.split(/\r?\n/);

  let currentH2 = '';
  let currentH3 = '';
  let currentLines: string[] = [];
  let pendingH2Intro = '';

  const emitWithSizeCap = (rawText: string, breadcrumbs: string) => {
    for (const piece of splitOversizedBody(rawText)) {
      if (piece.length < KNOWLEDGE_CONSTANTS.MIN_CHUNK_CHAR_LENGTH) continue;
      // Injected Breadcrumb at the very top of each chunk (also embedded into the vector)
      chunks.push({
        content: `[Ngữ cảnh: ${breadcrumbs}]\n\n${piece}`,
        breadcrumbs,
      });
    }
  };

  const flushChunk = (enteringChildH3: boolean) => {
    const rawText = currentLines.join('\n').trim();
    currentLines = [];

    if (!rawText) {
      if (!enteringChildH3) pendingH2Intro = '';
      return;
    }

    // Carry short H2 lead-in text forward into its first child H3 instead of creating a tiny orphan chunk.
    if (
      enteringChildH3 &&
      currentH2 &&
      !currentH3 &&
      rawText.length < KNOWLEDGE_CONSTANTS.SHORT_INTRO_MERGE_THRESHOLD
    ) {
      const bodyOnly = rawText.replace(/^##\s+[^\n]*\n?/, '').trim();
      pendingH2Intro = bodyOnly ? rawText : '';
      return;
    }

    const combinedText =
      pendingH2Intro && currentH3 ? `${pendingH2Intro}\n\n${rawText}` : rawText;
    pendingH2Intro = '';

    if (combinedText.length < KNOWLEDGE_CONSTANTS.MIN_CHUNK_CHAR_LENGTH) {
      return;
    }

    const breadcrumbParts = [docTitle];
    if (currentH2) breadcrumbParts.push(currentH2);
    if (currentH3 && currentH3 !== currentH2) breadcrumbParts.push(currentH3);
    const breadcrumbs = breadcrumbParts.join(' > ');

    emitWithSizeCap(combinedText, breadcrumbs);
  };

  for (const line of lines) {
    if (line.startsWith('## ')) {
      flushChunk(false);
      currentH2 = line.replace(/^##\s+/, '').trim();
      currentH3 = '';
    } else if (line.startsWith('### ')) {
      flushChunk(true);
      currentH3 = line.replace(/^###\s+/, '').trim();
    }
    currentLines.push(line);
  }

  flushChunk(false);
  return chunks;
}

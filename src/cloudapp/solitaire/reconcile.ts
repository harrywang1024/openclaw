export type SeqLine = {
  seqHint: number;
  rawLine: string;
  normalizedLine: string;
};

export type ReconcileDiff = {
  unchanged: SeqLine[];
  changed: SeqLine[];
  removed: SeqLine[];
  added: SeqLine[];
};

const SNAPSHOT_SKIP_PREFIXES = ["【", "⏰", "🍎", "📦", "👉"];
const SYSTEM_ANNOTATION_PATTERNS = [
  /^（库存不足，锁定\d+(?:\.\d+)?，[^\n]+截单）$/u,
  /^🛑\s*\S+\s*库存不足/u,
];

export function extractSeqLinesFromSnapshot(text: string): SeqLine[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((line) => !skipSnapshotLine(line))
    .map(parseSeqLine)
    .filter((entry): entry is SeqLine => entry !== null);

  const dedup = new Map<number, SeqLine>();
  for (const line of lines) {
    dedup.set(line.seqHint, line);
  }
  return [...dedup.values()].sort((a, b) => a.seqHint - b.seqHint);
}

export function reconcileSeqLines(previous: SeqLine[], current: SeqLine[]): ReconcileDiff {
  const prevMap = new Map<number, SeqLine>(previous.map((line) => [line.seqHint, line]));
  const currMap = new Map<number, SeqLine>(current.map((line) => [line.seqHint, line]));

  const unchanged: SeqLine[] = [];
  const changed: SeqLine[] = [];
  const removed: SeqLine[] = [];
  const added: SeqLine[] = [];

  for (const [seq, prev] of prevMap.entries()) {
    const next = currMap.get(seq);
    if (!next) {
      removed.push(prev);
      continue;
    }
    if (prev.normalizedLine === next.normalizedLine) {
      unchanged.push(next);
    } else {
      changed.push(next);
    }
  }

  for (const [seq, line] of currMap.entries()) {
    if (!prevMap.has(seq)) {
      added.push(line);
    }
  }

  return {
    unchanged: sortBySeq(unchanged),
    changed: sortBySeq(changed),
    removed: sortBySeq(removed),
    added: sortBySeq(added),
  };
}

export function parseSeqLine(input: string): SeqLine | null {
  const match = input.match(/^(\d+)\s*[.、\s]\s*(.+)$/u);
  if (!match) {
    return null;
  }
  const seqHint = Number(match[1]);
  const body = match[2]?.trim() || "";
  if (!Number.isFinite(seqHint) || seqHint <= 0 || body.length === 0) {
    return null;
  }
  return {
    seqHint,
    rawLine: `${seqHint}. ${body}`,
    normalizedLine: normalizeLine(seqHint, body),
  };
}

export function normalizeLine(seqHint: number, body: string): string {
  const normalizedBody = body
    .trim()
    .replace(/\s+/g, " ")
    .replace(/，/g, ",")
    .toLowerCase();
  return `${seqHint}|${normalizedBody}`;
}

function sortBySeq(lines: SeqLine[]): SeqLine[] {
  return [...lines].sort((a, b) => a.seqHint - b.seqHint);
}

function skipSnapshotLine(line: string): boolean {
  if (SYSTEM_ANNOTATION_PATTERNS.some((pattern) => pattern.test(line))) {
    return true;
  }
  if (line.includes("接龙[")) {
    return true;
  }
  if (line.includes("记得写好数量单位")) {
    return true;
  }
  return SNAPSHOT_SKIP_PREFIXES.some((prefix) => line.startsWith(prefix));
}

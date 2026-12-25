// Under each answer, the files the AI read and the matches it found, as chips that open the lines in the code viewer,
// and the issue draft it prepared, as a link to GitHub's form.

import type { ChatTurn } from '@tensorpass/aiconnect-react';
import type { OpenFile } from './CodeViewer.tsx';

interface Props {
  turn: ChatTurn;
  onOpen: (file: OpenFile) => void;
}

interface Chip {
  key: string;
  label: string;
  file: OpenFile;
}

function parse(result: string | null): Record<string, unknown> | null {
  if (!result) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(result);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function ToolChips({ turn, onOpen }: Props) {
  const chips: Chip[] = [];
  let draft: string | null = null;
  for (const activity of turn.tools) {
    const result = parse(activity.result);
    if (!result) {
      continue;
    }
    if (activity.call.name === 'read_file' && typeof result.path === 'string') {
      const start = Number(result.start_line);
      const end = Number(result.end_line);
      chips.push({ key: `${result.path}:${start}`, label: `${result.path}:${start}-${end}`, file: { path: result.path, start, end } });
    }
    if (activity.call.name === 'search_code' && Array.isArray(result.matches)) {
      for (const match of (result.matches as { path: string; line: number }[]).slice(0, 6)) {
        chips.push({ key: `${match.path}:${match.line}`, label: `${match.path}:${match.line}`, file: { path: match.path, start: match.line } });
      }
    }
    if (activity.call.name === 'draft_issue' && typeof result.url === 'string') {
      draft = result.url;
    }
  }
  const unique = chips.filter((chip, index) => chips.findIndex((other) => other.key === chip.key) === index);
  if (!unique.length && !draft) {
    return null;
  }
  return (
    <div className="chips">
      {unique.length ? <span className="chips-label">Read:</span> : null}
      {unique.map((chip) => (
        <button key={chip.key} type="button" className="chip" onClick={() => onOpen(chip.file)} title="Open in the viewer">
          {chip.label}
        </button>
      ))}
      {draft ? (
        <a className="chip chip-draft" href={draft} target="_blank" rel="noreferrer">Open the issue draft on GitHub ↗</a>
      ) : null}
    </div>
  );
}

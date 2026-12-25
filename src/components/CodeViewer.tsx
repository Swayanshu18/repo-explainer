// The file the visitor or the chat opened, with its lines numbered. The lines an answer cites are marked and scrolled
// into view. The visitor picks lines by their numbers (Shift for a range) and asks the chat to explain them.

import { useEffect, useRef, useState } from 'react';
import { blobUrl } from '../github.ts';
import type { RepoTools } from '../repoTools.ts';

export interface OpenFile {
  path: string;
  start?: number;
  end?: number;
}

interface Props {
  tools: RepoTools;
  file: OpenFile | null;
  onExplain: (question: string) => void;
}

const MAX_SHOWN_LINES = 5000;

type Loaded = { path: string; lines: string[] } | { path: string; error: string };

export function CodeViewer({ tools, file, onExplain }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [picked, setPicked] = useState<{ start: number; end: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const path = file?.path ?? null;

  useEffect(() => {
    if (!path) {
      return undefined;
    }
    const controller = new AbortController();
    tools.fileText(path, controller.signal).then(
      (text) => setLoaded({ path, lines: text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n') }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setLoaded({ path, error: error instanceof Error ? error.message : String(error) });
        }
      },
    );
    return () => controller.abort();
  }, [tools, path]);

  // The lines the chat cited replace the visitor's pick each time a file or a range is opened.
  useEffect(() => {
    setPicked(file?.start ? { start: file.start, end: file.end ?? file.start } : null);
  }, [file]);

  const ready = loaded && loaded.path === path && 'lines' in loaded ? loaded : null;

  useEffect(() => {
    const box = scroller.current;
    if (!ready || !box) {
      return;
    }
    const line = file?.start ? box.querySelector<HTMLElement>(`[data-line="${file.start}"]`) : null;
    if (line) {
      box.scrollTop = Math.max(0, line.offsetTop - box.clientHeight / 3);
    } else {
      box.scrollTop = 0;
    }
  }, [ready, file]);

  if (!file) {
    return (
      <section className="viewer viewer-empty" aria-label="Code viewer">
        <p>Pick a file on the left, or ask the chat. The files and lines it cites open here.</p>
      </section>
    );
  }

  const pick = (line: number, extend: boolean) => {
    setPicked(extend && picked ? { start: Math.min(picked.start, line), end: Math.max(picked.end, line) } : { start: line, end: line });
  };

  const range = picked ? (picked.start === picked.end ? `line ${picked.start}` : `lines ${picked.start}-${picked.end}`) : '';
  const lines = ready ? ready.lines.slice(0, MAX_SHOWN_LINES) : [];
  const width = String(lines.length).length;

  return (
    <section className="viewer" aria-label="Code viewer">
      <header className="viewer-head">
        <span className="viewer-path" title={file.path}>{file.path}</span>
        <span className="viewer-actions">
          <button type="button" className="button-small"
            onClick={() => onExplain(picked ? `Explain ${range} of ${file.path}` : `Explain ${file.path}`)}>
            {picked ? `Explain ${range}` : 'Explain this file'}
          </button>
          <a className="button-small button-quiet" href={blobUrl(tools.info, file.path, picked?.start, picked?.end)}
            target="_blank" rel="noreferrer">GitHub ↗</a>
        </span>
      </header>
      <div className="viewer-scroll" ref={scroller}>
        {loaded && loaded.path === path && 'error' in loaded ? <p className="viewer-note">{loaded.error}</p> : null}
        {!loaded || loaded.path !== path ? <p className="viewer-note">Loading {file.path}…</p> : null}
        {ready ? (
          <pre className="code" aria-label={`Lines of ${file.path}`}>
            {lines.map((text, index) => {
              const number = index + 1;
              const marked = picked && number >= picked.start && number <= picked.end;
              return (
                <div key={number} data-line={number} className={`code-line${marked ? ' is-marked' : ''}`}>
                  <button type="button" className="code-number" style={{ minWidth: `${width + 1}ch` }}
                    aria-label={`Pick line ${number}`} onClick={(event) => pick(number, event.shiftKey)}>{number}</button>
                  <code>{text || ' '}</code>
                </div>
              );
            })}
          </pre>
        ) : null}
        {ready && ready.lines.length > MAX_SHOWN_LINES ? (
          <p className="viewer-note">The file has {ready.lines.length} lines: the first {MAX_SHOWN_LINES} are shown.</p>
        ) : null}
      </div>
    </section>
  );
}

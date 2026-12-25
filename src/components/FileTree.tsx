// The repository's files as a tree of folders the visitor opens one at a time, with a filter that lists the files
// whose path holds the text. A folder's children are drawn only once it is open, so a tree of thousands of files stays
// light.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { TreeEntry } from '../github.ts';

interface Props {
  entries: TreeEntry[];
  selected: string | null;
  onOpen: (path: string) => void;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

// The folders that hold a path, from the outermost.
const foldersAbove = (path: string): string[] => {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
};

export function FileTree({ entries, selected, onOpen }: Props) {
  const [filter, setFilter] = useState('');
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [shownFor, setShownFor] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // A file opened from the chat opens the folders above it, once per file, and the visitor can close them again.
  if (selected && selected !== shownFor) {
    setShownFor(selected);
    const above = foldersAbove(selected).filter((folder) => !opened.has(folder));
    if (above.length) {
      setOpened(new Set([...opened, ...above]));
    }
  }

  // The selected file scrolls into view once its folders are open.
  useEffect(() => {
    scroller.current?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
  }, [selected, opened]);

  const children = useMemo(() => {
    const map = new Map<string, TreeEntry[]>();
    for (const entry of entries) {
      const parent = parentOf(entry.path);
      map.set(parent, [...(map.get(parent) ?? []), entry]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.type === b.type ? nameOf(a.path).localeCompare(nameOf(b.path)) : a.type === 'dir' ? -1 : 1));
    }
    return map;
  }, [entries]);

  const toggle = (path: string) => {
    const next = new Set(opened);
    if (next.has(path)) {
      next.delete(path);
    } else {
      next.add(path);
    }
    setOpened(next);
  };

  const matches = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return needle ? entries.filter((entry) => entry.type === 'file' && entry.path.toLowerCase().includes(needle)) : [];
  }, [entries, filter]);

  const renderFolder = (path: string, depth: number) => (
    <ul className="tree-list" role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? 'Files' : undefined}>
      {(children.get(path) ?? []).map((entry) => {
        const isOpen = opened.has(entry.path);
        const style = { paddingInlineStart: `${0.5 + depth * 0.9}rem` };
        return (
          <li key={entry.path} role="treeitem" aria-expanded={entry.type === 'dir' ? isOpen : undefined}
            aria-selected={entry.path === selected}>
            <button type="button" className={`tree-row${entry.path === selected ? ' is-selected' : ''}`} style={style}
              onClick={() => (entry.type === 'dir' ? toggle(entry.path) : onOpen(entry.path))} title={entry.path}>
              <span className="tree-icon" aria-hidden="true">{entry.type === 'dir' ? (isOpen ? '▾' : '▸') : ''}</span>
              <span className={entry.type === 'dir' ? 'tree-dir' : 'tree-file'}>{nameOf(entry.path)}</span>
            </button>
            {entry.type === 'dir' && isOpen ? renderFolder(entry.path, depth + 1) : null}
          </li>
        );
      })}
    </ul>
  );

  return (
    <nav className="tree" aria-label="Repository files">
      <input className="tree-filter" type="search" placeholder="Filter files" aria-label="Filter files" value={filter}
        onChange={(event) => setFilter(event.target.value)} />
      <div className="tree-scroll" ref={scroller}>
        {filter.trim() ? (
          <ul className="tree-list" aria-label="Matching files">
            {matches.slice(0, 300).map((entry) => (
              <li key={entry.path}>
                <button type="button" className={`tree-row${entry.path === selected ? ' is-selected' : ''}`}
                  onClick={() => onOpen(entry.path)} title={entry.path}>
                  <span className="tree-file">{entry.path}</span>
                </button>
              </li>
            ))}
            {matches.length === 0 ? <li className="tree-empty">No file matches.</li> : null}
          </ul>
        ) : renderFolder('', 0)}
      </div>
    </nav>
  );
}

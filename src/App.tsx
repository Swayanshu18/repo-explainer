// The page: a repository picker, the repository's files, the code viewer and the chat. The chat's answers run on the
// visitor's own AI account through AI Connect, and its tools read the repository from GitHub in the visitor's browser.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, MouseEvent } from 'react';
import { AiChatInline } from '@tensorpass/aiconnect-react';
import type { AiModuleHandle, ApprovalDetails } from '@tensorpass/aiconnect-react';
import type { ApprovalSetting, GuardPolicy } from '@tensorpass/aiconnect';
import { loadRepo, readBlobUrl } from './github.ts';
import type { RepoInfo } from './github.ts';
import { fullName, parseRepo } from './repoUrl.ts';
import { RepoTools } from './repoTools.ts';
import { SUGGESTIONS, TOOL_LABELS, systemPrompt } from './systemPrompt.ts';
import { FileTree } from './components/FileTree.tsx';
import { CodeViewer } from './components/CodeViewer.tsx';
import type { OpenFile } from './components/CodeViewer.tsx';
import { ToolChips } from './components/ToolChips.tsx';

const DEFAULT_REPO = 'tensorpass/aiconnect';
const PICKS = ['tensorpass/aiconnect', 'expressjs/express', 'pallets/flask', 'sveltejs/svelte'];

// Every tool only reads, except the issue draft, which the visitor approves on a card before the form is filled.
const APPROVAL: ApprovalSetting = { mode: 'trust', rules: [{ tool: 'draft_issue', effect: 'ask' }] };
const GUARDS: GuardPolicy = { allowedLinkHosts: ['github.com'] };

const approvalDetails: ApprovalDetails = (call) => {
  if (call.name !== 'draft_issue') {
    return undefined;
  }
  return (
    <div className="approval-draft">
      <p>The AI wants to fill GitHub's new issue form. Nothing is sent until you submit it there.</p>
      <p><strong>{String(call.arguments.title ?? '')}</strong></p>
      <pre>{String(call.arguments.body ?? '').slice(0, 600)}</pre>
    </div>
  );
};

type Pane = 'files' | 'code' | 'chat';

type Loading = { state: 'loading'; name: string } | { state: 'ready'; info: RepoInfo } | { state: 'failed'; name: string; error: string };

const repoFromAddress = (): string => new URLSearchParams(location.search).get('repo') ?? DEFAULT_REPO;

export function App() {
  const [input, setInput] = useState(repoFromAddress);
  // The repository the visitor asked for, with the time of the request, so asking again after a failure reads again.
  const [requested, setRequested] = useState(() => ({ name: repoFromAddress(), at: 0 }));
  const [repo, setRepo] = useState<Loading>({ state: 'loading', name: requested.name });
  const [file, setFile] = useState<OpenFile | null>(null);
  const [pane, setPane] = useState<Pane>('chat');
  const chat = useRef<AiModuleHandle>(null);
  const name = repo.state === 'ready' ? repo.info.fullName : repo.name;

  useEffect(() => {
    const { name } = requested;
    setRepo({ state: 'loading', name });
    const ref = parseRepo(name);
    if (!ref) {
      setRepo({ state: 'failed', name, error: `${name} is not a GitHub repository. Write it as owner/name.` });
      return undefined;
    }
    const controller = new AbortController();
    setFile(null);
    loadRepo(ref, { signal: controller.signal }).then(
      (info) => setRepo({ state: 'ready', info }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setRepo({ state: 'failed', name, error: error instanceof Error ? error.message : String(error) });
        }
      },
    );
    return () => controller.abort();
  }, [requested]);

  useEffect(() => {
    const onBack = () => {
      const next = repoFromAddress();
      setInput(next);
      setRequested({ name: next, at: Date.now() });
    };
    addEventListener('popstate', onBack);
    return () => removeEventListener('popstate', onBack);
  }, []);

  const open = (next: string) => {
    const ref = parseRepo(next);
    const wanted = ref ? fullName(ref) : next.trim();
    setInput(wanted);
    if (wanted.toLowerCase() === name.toLowerCase() && repo.state === 'ready') {
      return;
    }
    history.pushState(null, '', `?repo=${encodeURIComponent(wanted)}`);
    setRequested({ name: wanted, at: Date.now() });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    open(input);
  };

  const info = repo.state === 'ready' ? repo.info : null;
  const tools = useMemo(() => (info ? new RepoTools(info) : null), [info]);

  const openFile = useCallback((next: OpenFile) => {
    setFile(next);
    setPane('code');
  }, []);

  // A link in an answer to a file of this repository opens it in the viewer; a modified click still opens GitHub.
  const onChatClick = (event: MouseEvent<HTMLElement>) => {
    const link = (event.target as HTMLElement).closest('a');
    if (!info || !link || event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) {
      return;
    }
    const cited = readBlobUrl(info, link.href);
    if (cited && info.tree.some((entry) => entry.type === 'file' && entry.path === cited.path)) {
      event.preventDefault();
      openFile(cited);
    }
  };

  const explain = (question: string) => {
    setPane('chat');
    chat.current?.ask(question);
  };

  return (
    <div className="app" data-pane={pane}>
      <header className="top">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">{'</>'}</span>
          <div>
            <h1>Repo Explainer</h1>
            <p className="tagline">Ask any public GitHub repo how its code works.</p>
          </div>
        </div>
        <form className="picker" onSubmit={submit} role="search">
          <input aria-label="GitHub repository" placeholder="owner/name or a github.com link" value={input}
            onChange={(event) => setInput(event.target.value)} spellCheck={false} />
          <button type="submit">Explore</button>
        </form>
        <div className="picks" aria-label="Try a repository">
          {PICKS.map((pick) => (
            <button key={pick} type="button" className="pick" onClick={() => open(pick)}>{pick}</button>
          ))}
        </div>
      </header>

      <div className="byo-note">
        Answers run on <strong>your own AI account</strong> through AI Wallet, or on a few free answers. This site has no
        server: it reads the repo from GitHub in your browser and pays nothing per answer.
      </div>

      {info ? (
        <div className="repo-card">
          <a className="repo-name" href={info.htmlUrl} target="_blank" rel="noreferrer">{info.fullName}</a>
          {info.description ? <span className="repo-description" title={info.description}>{info.description}</span> : null}
          <span className="repo-facts">
            <span title="Stars">★ {info.stars.toLocaleString()}</span>
            {info.language ? <span>{info.language}</span> : null}
            {info.license ? <span>{info.license}</span> : null}
            <span>{info.tree.filter((entry) => entry.type === 'file').length.toLocaleString()} files</span>
            {info.truncated ? <span title="GitHub lists part of the tree">tree cut short</span> : null}
          </span>
        </div>
      ) : null}

      <nav className="pane-tabs" aria-label="Panes">
        {(['files', 'code', 'chat'] as const).map((item) => (
          <button key={item} type="button" aria-pressed={pane === item} onClick={() => setPane(item)}>
            {item === 'files' ? 'Files' : item === 'code' ? 'Code' : 'Chat'}
          </button>
        ))}
      </nav>

      {repo.state === 'loading' ? <p className="status" role="status">Reading {repo.name} from GitHub…</p> : null}
      {repo.state === 'failed' ? <p className="status status-failed" role="alert">{repo.error}</p> : null}

      {info && tools ? (
        <main className="workspace">
          <div className="pane pane-files">
            <FileTree entries={info.tree} selected={file?.path ?? null} onOpen={(path) => openFile({ path })} />
          </div>
          <div className="pane pane-code">
            <CodeViewer tools={tools} file={file} onExplain={explain} />
          </div>
          <div className="pane pane-chat" onClickCapture={onChatClick}>
            <AiChatInline
              key={info.fullName}
              ref={chat}
              system={systemPrompt(info)}
              tools={tools}
              title={`Ask ${info.repo}`}
              intro="Ask anything about this repo"
              placeholder="How does this repo work?"
              suggestions={SUGGESTIONS}
              toolLabels={TOOL_LABELS}
              guards={GUARDS}
              approval={APPROVAL}
              approvalDetails={approvalDetails}
              renderToolResults={(turn) => <ToolChips turn={turn} onOpen={openFile} />}
              footer={<span>Files are read from GitHub in your browser.</span>}
            />
          </div>
        </main>
      ) : null}
    </div>
  );
}

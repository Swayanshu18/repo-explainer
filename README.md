# Repo Explainer

**Ask any public GitHub repository how its code works.** Paste a repo, ask "how does routing work?" or "where do I
start contributing?", and an AI reads the actual files before it answers. Every claim links to the exact lines, and a
click opens them in the built-in code viewer.

![Repo Explainer answering "Where do I start if I want to contribute?" about tensorpass/aiconnect, on a Gemini account](docs/contribute-answer.png)

*A real answer, running on the visitor's own Gemini account: "Where do I start if I want to contribute?" about
[tensorpass/aiconnect](https://github.com/tensorpass/aiconnect). The AI read the overview, `CONTRIBUTING.md`,
`AGENTS.md` and `package.json`, and listed open `good first issue` and `help wanted` issues, citing each line it
used.*

<table>
  <tr>
    <td><img src="docs/contribute-chat-1.png" alt="The tools the AI called: the overview, the contributing guide, AGENTS.md, package.json and the issue lists" width="380"></td>
    <td><img src="docs/contribute-chat-2.png" alt="The answer's first steps: set up locally, run the CI checks, then claim an unassigned issue" width="380"></td>
  </tr>
  <tr>
    <td>Each tool call shows while it runs.</td>
    <td>Steps grounded in the repo's own files, with citations.</td>
  </tr>
</table>

Clicking a citation opens the cited lines in the code viewer:

![The code viewer with lines 350-365 of mcpToolSource.ts marked after a click on a citation](docs/citation-viewer.png)

*This one comes from the end-to-end test setup, where a played model stands in for an AI account.*

## What makes it different

Most "chat with your code" tools need a backend that holds an AI provider key, and somebody pays for every question.
Repo Explainer has **no backend at all**:

- **The answers run on the visitor's own AI account.** The chat is built on
  [AI Connect](https://github.com/tensorpass/aiconnect): the visitor's AI Wallet sends each request to the AI plan
  they already pay for (ChatGPT, Gemini, OpenRouter and more). Visitors without the wallet get a few free answers
  once the site has a TensorPass site key. The site pays nothing per answer and holds no provider key.
- **The tools run in the browser.** AI Connect usually reads a site's tools from an MCP server, but it takes any
  object with `listTools` and `callTool`. Here that object reads GitHub directly from the visitor's browser, so the
  whole app is a static site you can host free on GitHub Pages.
- **The AI cannot make things up about code it has not read.** It finds files, searches code and reads line ranges
  through tools, and cites the lines it read. The citations open in the viewer, so you can check every claim.

## Features

- Paste `owner/name`, a github.com link to any page of the repo, or a clone address.
- File tree with a filter, and a code viewer with line numbers. Pick lines (Shift-click for a range) and press
  **Explain lines** to ask about them.
- Citations in answers and "Read:" chips under each answer open the cited lines in the viewer.
- **Where do I start contributing?** The AI reads the contributing guide and lists open issues labelled
  `good first issue`.
- **Draft an issue.** When you ask the AI to report something, it prepares GitHub's new-issue form. AI Connect's tool
  approval shows a card first, and nothing is sent until you submit the form on GitHub yourself.
- Answers come in the language you ask in, Hinglish included.
- Share a repo with a link: `?repo=owner/name`.
- Works in light and dark mode, and on phones (Files / Code / Chat tabs).

## How it works

```mermaid
sequenceDiagram
    participant Page as Repo Explainer (browser)
    participant Wallet as Visitor's AI Wallet
    participant AI as Visitor's AI account
    participant GitHub as GitHub API and raw files
    Page->>GitHub: repo details and file tree (2 requests)
    Page->>Wallet: question + tool list
    Wallet->>AI: request on the visitor's own plan
    AI-->>Page: tool call: search_code("createRouter")
    Page->>GitHub: read files (raw.githubusercontent.com)
    Page->>Wallet: tool result with line numbers and github.com links
    AI-->>Page: answer citing src/router.ts#L10-L24
```

The tools live in [`src/repoTools.ts`](src/repoTools.ts):

| Tool | What it does |
| --- | --- |
| `repo_overview` | Description, stars, language, licence, top-level files and the start of the README |
| `list_directory` | The files and folders inside one folder |
| `find_files` | Files whose path contains a text or matches a glob such as `src/**/*.test.ts` |
| `read_file` | Up to 400 numbered lines of a file, with the github.com link of those lines |
| `search_code` | Lines containing a text or regex, in up to 80 source files, files named for the query first |
| `list_issues` | Open issues, optionally with a label such as `good first issue` |
| `draft_issue` | A pre-filled GitHub new-issue link, behind an approval card |

AI Connect's answer guard holds back an answer that links to a site or gives an email address no tool returned, so
a prompt hidden in a repo's files cannot make the AI send your conversation somewhere. Each tool result therefore
lists the web and email addresses the text it returns holds, exactly as written. The AI can quote a project's
homepage or its maintainers' email, and the guard still holds back any address the AI made up or changed.

Each repo costs two GitHub API requests (details and tree), cached for the tab. File contents come from
raw.githubusercontent.com, which does not count against the API limit.

## Run it locally

You need [Node.js](https://nodejs.org) 24 or later (the unit tests run TypeScript directly).

```bash
npm install
npm run dev
```

Open http://localhost:5180. To get answers, add [AI Wallet](https://tensorpass.app/wallet) to your browser and
connect an AI account in it. Or add a site key (below) for a few free answers.

### Site key (optional, for free answers)

```bash
npx @tensorpass/aiconnect site-key your-domain.example
```

This opens the TensorPass sign-in and creates the key. The key works on `localhost` too. Copy `.env.example` to
`.env.local` and fill in `VITE_TENSORPASS_SITE_KEY`.

## Deploy to GitHub Pages

The workflow in [`.github/workflows/pages.yml`](.github/workflows/pages.yml) builds and deploys on every push to
`main`:

1. In the repo's **Settings → Pages**, set **Source** to **GitHub Actions**.
2. (Optional) In **Settings → Secrets and variables → Actions → Variables**, add `TENSORPASS_SITE_KEY` with the site
   key for your Pages domain. The key is public by design: it starts with `tpk_` and grants no access by itself.
3. Push to `main`.

## Tests

```bash
npm test          # unit tests for the URL parser and every tool, with GitHub played
npm run typecheck
npm run e2e       # Playwright: a played wallet calls the tools, citations open the viewer, the draft waits for approval
```

The end-to-end tests play both GitHub and the visitor's wallet, so they need neither the network nor an AI account.

## Limits

- Public repositories only. The browser calls GitHub without a token, which allows 60 API requests an hour per
  network. That is enough for about 30 repos an hour, since file reads do not count.
- `search_code` reads up to 80 files per call. In big repos it reads the files whose path matches the query first,
  and the AI can narrow a search to a folder.
- Files over 1 MB are not read, and the viewer shows the first 5,000 lines of a file.

## Licence

[MIT](LICENSE)

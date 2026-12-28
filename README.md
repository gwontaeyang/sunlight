# Sunlight (study_paper)

[한국어](README.ko.md) · [Quick start](#quick-start) · [AI-assisted setup](#ai-assisted-setup) · [Windows sample library](#windows-sample-library) · [AI settings](#ai-settings) · [MIT license](LICENSE)

Sunlight is a paper reader that runs on your computer. When you get stuck on a paragraph, select it and ask Claude. Click a verified quote in the answer to see the line in the PDF, then pick up where you left off.

| Light | Dark |
| --- | --- |
| [![Reader in light mode showing a synthetic paper and its notation cards](docs/screenshots/reader-light.png)](docs/screenshots/reader-light.png) | [![The same synthetic paper and cards in dark mode](docs/screenshots/reader-dark.png)](docs/screenshots/reader-dark.png) |

## Quick start

Use Node.js 22 (22.13 or newer) or 24 with npm 10 or newer. [.nvmrc](.nvmrc) lists the recommended release.

Start Sunlight and open the `http://127.0.0.1:…` address it prints (by default [127.0.0.1:4310](http://127.0.0.1:4310/)). If you started it in a terminal, press **Ctrl+C** there to stop it. If an AI assistant started it in the background, follow the assistant's shutdown instructions.

- [AI-assisted setup](#ai-assisted-setup): paste one request into an AI assistant that can run commands on your computer, and it sets up a sample library.
- [Linux](#linux), [Windows](#windows), or [macOS](#macos-not-yet-tested) (not yet tested): set it up yourself.

### AI-assisted setup

Paste this request into an AI assistant that **can run terminal commands on your computer**. You can try four sample papers without downloading the repository yourself.

```text
Install Sunlight on my computer and start the sample library.
https://github.com/gwontaeyang/sunlight.git

1. Use the Sunlight checkout I already have open, or clone it into a new
   folder. Preserve my files and personal library. Don't edit the source.
2. Check my OS, Node.js and npm versions against the README and .nvmrc.
   Run npm ci and npm run build. Use npm.cmd on Windows.
3. Adapt the README's sample library example to my shell. Keep data,
   config and secrets in separate folders under .sunlight-dev/demo.
   Set SP_LLM=mock and SP_NETWORK=off. Only if the sample database is
   missing, run npm run seed:fixture -- all to add four papers.
4. Run node --import tsx apps/server/src/index.ts on a free port on
   127.0.0.1. Check that a sample PDF opens and leave the server running.
   Give me a clickable library URL and instructions to stop and restart it.
```

**Ready to read your own papers?** Stop the sample server and open a fresh terminal in the Sunlight folder. Run `.\start.cmd` on Windows or `./start.sh` on Linux, macOS or WSL. Choose **PDF 올리기** in the library to open a local PDF. If you want live Claude replies, follow [AI settings](#ai-settings) in the app. Keep API keys out of the assistant's chat.

### Linux

On Linux x64 with glibc, use Node.js 22 (22.13 or newer) or 24 — an even-numbered LTS release — with npm 10 or newer. [.nvmrc](.nvmrc) pins the recommended release, so with nvm you can run `nvm install && nvm use` from the Sunlight folder. Then start the app:

```sh
./start.sh
```

That installs, builds and starts the app.

Install Node from [nodejs.org](https://nodejs.org) or nvm, not your Linux distribution's `npm` package (it is often broken). Or do the steps yourself:

```sh
npm ci
npm run build
npm run start:user -- --user-data
```

### Windows

**Tested on Windows 11 Home x64** with Node.js 22.23.5 and Chrome 159 set to Korean. The production build and the eight targeted browser tests passed. We checked PDF text selection, citation links, and saving and deleting an API key with a test key and a simulated provider. We also restored new and older database backups that contain PNG captures.

Use the [Windows installer](https://nodejs.org/en/download/) (`.msi`) for Node.js 22 (22.13 or newer) or 24. Clone the repository with [Git for Windows](https://git-scm.com/download/win) or download and extract the ZIP. In the Sunlight folder, double-click **`start.cmd`**, or run it in PowerShell or Command Prompt.

```powershell
.\start.cmd
```

That installs, builds and starts the app. It runs `start.ps1` even where PowerShell's default policy blocks scripts, without changing that policy.

Or do the steps yourself. Type `npm.cmd`, not `npm`: the default policy also blocks PowerShell's `npm` script.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run start:user -- --user-data
```

#### Windows sample library

Try the reader with four sample papers **without signing in to Claude or entering an API key**. The AI panel shows example replies. Sunlight keeps requests to arXiv and other external services disabled.

Open a **new PowerShell window** in the Sunlight folder. On a fresh checkout, run `npm.cmd ci` and `npm.cmd run build` as described in [Windows](#windows). Once the app is built, run this block.

```powershell
$demo = Join-Path $PWD '.sunlight-dev\demo'
$env:SP_DATA_DIR = Join-Path $demo 'data'
$env:SP_CONFIG_PATH = Join-Path $demo 'config\config.json'
$env:SP_SECRETS_DIR = Join-Path $demo 'secrets'
$env:SP_LLM = 'mock'
$env:SP_NETWORK = 'off'
$env:SP_PORT = '4467'

if (-not (Test-Path -LiteralPath "$env:SP_DATA_DIR\db\study_paper.sqlite")) {
    npm.cmd run seed:fixture -- all
    if ($LASTEXITCODE -ne 0) { throw 'Sample setup failed' }
}
node --import tsx apps/server/src/index.ts
```

1. When you see `listening on`, [open the library](http://127.0.0.1:4467/) or [go straight to a sample PDF](http://127.0.0.1:4467/paper/00000000-0000-4000-8000-000000000004). If that port is busy, change `SP_PORT` and open the address the server prints.
2. Select a sentence and press **E** for an explanation or **N** to add a note. Hold **Ctrl** and drag over a figure, then choose **영역 하이라이트** to save an area highlight.
3. Press **Ctrl+C** in PowerShell to stop. Running the block again keeps your notes and highlights in `.sunlight-dev\demo`. To return to your usual library, close that window and double-click `start.cmd`.

#### Notes for Windows

- Your papers, notes and settings live in `%APPDATA%\Sunlight` (next to it, `study_paper-config\` and `study_paper-secrets\`).
- If a migration fails, paste the printed recovery command into **PowerShell**. The command uses PowerShell quoting even if you launched the app from Command Prompt.
- For Claude Code subscription mode, Sunlight looks for `claude.exe` on your PATH. You can also set `$env:SP_CLAUDE_BIN` to the full path of the executable before starting Sunlight. Prefer the native executable for multi-line prompts. A `.cmd` or `.bat` launcher passes arguments through the Windows command shell.
- For full snapshots, run the tool directly with Node, because the `npm run data:snapshot` shortcut uses the POSIX shell's `exec` command. To verify a snapshot, run `node --import tsx scripts/data-snapshot.ts verify --snapshot "path to snapshot folder"`. Older full snapshots with backslashes in capture paths still fail validation.
- If the SQLite module fails to load, run `node -p "process.arch"` and check that Node.js reports `x64` or `arm64`. Both architectures have prebuilt binaries. If needed, switch to the version in [.nvmrc](.nvmrc). In the Sunlight folder, run `npm.cmd ci` followed by `npm.cmd run doctor`. The `better-sqlite3` check tests loading the module and backing up a database.
- To use the Linux setup instead, follow the [Linux](#linux) steps inside your **WSL** distribution, then open the printed address in your Windows browser.

### macOS (not yet tested)

Nobody has run Sunlight on a Mac yet. It takes the same code path as Linux, and the database engine (better-sqlite3) ships prebuilt binaries for Apple Silicon and Intel Macs, so it should work, but this is unverified. If you try it, please follow [Checking Sunlight on a Mac](#checking-sunlight-on-a-mac) and report what you find.

Install Node.js 22 (22.13 or newer) or 24 with the macOS installer (`.pkg`) from [nodejs.org](https://nodejs.org/en/download/), or with nvm. Then clone the repository and start the app in Terminal. If Apple's Command Line Tools are missing, the first `git` command offers to install them.

```sh
git clone https://github.com/gwontaeyang/sunlight.git
cd sunlight
./start.sh
```

Press **Control+C** in Terminal to stop. Your library lives where it does on Linux (see [Data and privacy](#data-and-privacy)). Finder hides `~/.local`: press **Shift+Command+G** and paste `~/.local/share/study_paper` to open it. For Claude Code subscription mode, Sunlight looks for `claude` on your PATH; if it is installed elsewhere, set `SP_CLAUDE_BIN` to its full path before starting.

### If the port is busy

If port 4310 is busy, Sunlight picks the next free port and prints its address. To choose a port, run the command for your shell in the same terminal where you'll start Sunlight. If that port is busy, Sunlight reports the error and stops.

- PowerShell — `$env:SP_PORT = '4468'`
- Command Prompt — `set "SP_PORT=4468"`
- Bash or Zsh — `export SP_PORT=4468`

## Read a paper

### Add papers

Open the library and paste in an arXiv ID, or drop one or more local PDFs beside the import box. Each file can be up to 50 MiB. Sunlight imports them in order and shows which files were saved, which were duplicates, and which failed. Once the paper is there, you can read, highlight, and take notes before setting up AI.

For a local PDF, Sunlight takes the title from its metadata or filename (you can edit it in the library). Embedded PDF bookmarks become the table of contents; without them, Sunlight looks for headings in the layout, and an image-only scan may have no outline or selectable text. For an uploaded PDF, quotes are checked against the text extracted from each page (an image-only scan has none to check), but equation deep reading is unavailable, and large documents use sampled text for AI context.

Use **서지 가져오기** in the library to import a UTF-8 `.ris` or `.bib` (BibTeX, such as a Zotero export) bibliography. Each entry shows whether it was saved, already present, or skipped. You can stop the remaining entries and keep those already saved. These records store bibliographic details locally. To read a PDF from arXiv, import its ID separately.

### Bookmark a page

To mark a page for yourself, open **내 페이지 북마크** in the outline, name the current page and save it. Select the name to return to that page the next time you open the paper.

### Ask about a passage

| Light | Dark |
| --- | --- |
| [![Reader with a selected sentence and a grounded explanation; each claim is labelled by its source and a verified quote links back to the PDF](docs/screenshots/ai-grounded.png)](docs/screenshots/ai-grounded.png) | [![Reader with a selected sentence and a grounded explanation; each claim is labelled by its source and a verified quote links back to the PDF (dark)](docs/screenshots/ai-grounded-dark.png)](docs/screenshots/ai-grounded-dark.png) |

Select a line and press **E** to explain it, **T** to translate, or **C** to ask your own question; for a figure, hold **Ctrl** and drag around the part you want to ask about (in dark mode you can switch a figure back to its original colors). Every sentence of the answer is labelled by where it comes from — grounded in the paper, or general knowledge — and a 원문에서 찾음 quote chip jumps to the exact line in the PDF. Beside the PDF you can also open notation cards to look up a symbol, assumption cards for what a step relies on, jump to an indexed equation, save a term to the glossary, or highlight a line and press **N** to leave a note.

### See the paper at a glance

| Light | Dark |
| --- | --- |
| [![The one-screen paper overview: motivation, method, results, limits and contribution, each with a source label](docs/screenshots/overview.png)](docs/screenshots/overview.png) | [![The one-screen paper overview: motivation, method, results, limits and contribution, each with a source label (dark)](docs/screenshots/overview-dark.png)](docs/screenshots/overview-dark.png) |

In the AI panel choose **논문 한눈에 요약 → 요약 만들기** for a one-screen summary: the problem and motivation, the core method, the main results (with the numbers the paper reports), its limits, and its contribution. Each part is labelled by its source, and anything the paper does not state is marked rather than invented. It keeps working if you leave the page, and **다시 만들기** replaces it.

When the paper has a saved abstract, expand **저자 초록** to read the authors’ words alongside the AI summary. In a figure discussion, **저자 그림 캡션과 비교** lets you choose an indexed caption to compare with your crop. Both views use text already in your library.

### Turn a selection into review questions

| Light | Dark |
| --- | --- |
| [![The review-question preview: questions drafted from the selected text, each showing the selection as its evidence](docs/screenshots/review-questions.png)](docs/screenshots/review-questions.png) | [![The review-question preview: questions drafted from the selected text, each showing the selection as its evidence (dark)](docs/screenshots/review-questions-dark.png)](docs/screenshots/review-questions-dark.png) |

Select a passage and press **Q** (or **문제 만들기**) to draft review questions from it. Each question shows the exact 선택 근거 it was built from — the wording has to come from your selection. Pick the ones you want, add them to the review queue, and study them later under **복습** in the library; **원문 보기** jumps back to the highlighted source.

### Implement the method yourself

| Light | Dark |
| --- | --- |
| [![The step-by-step study path from the earlier method to the paper's changes and equations](docs/screenshots/study-path.png)](docs/screenshots/study-path.png) | [![The step-by-step study path from the earlier method to the paper's changes and equations (dark)](docs/screenshots/study-path-dark.png)](docs/screenshots/study-path-dark.png) |
| [![A C++17 and Eigen code example generated by the study path](docs/screenshots/study-implementation.png)](docs/screenshots/study-implementation.png) | [![A C++17 and Eigen code example generated by the study path (dark)](docs/screenshots/study-implementation-dark.png)](docs/screenshots/study-implementation-dark.png) |

Open **공부** (Study path) and choose **공부 자료 만들기**. It works from the earlier method and its limits to the paper's changes, its equations, and small runnable examples. Check off what you have tried; reopening the paper keeps your guide and checks. Settings lets you choose C++17 with Eigen or Python for the next guide.

### Find a reference

| Light | Dark |
| --- | --- |
| [![The references panel searching arXiv and Crossref for an unindexed reference](docs/screenshots/references.png)](docs/screenshots/references.png) | [![The references panel searching arXiv and Crossref for an unindexed reference (dark)](docs/screenshots/references-dark.png)](docs/screenshots/references-dark.png) |

In the 참고문헌 panel, a reference without an ID gets a **찾아보기** button that searches arXiv and Crossref by title. Import an arXiv match straight into your library, open a DOI, or download a freely available PDF — and when only a DOI is available, Sunlight says so instead of guessing.

Under **내 논문 관계 메모**, choose a second library paper and record how the first supports, disputes, or relates to it. Both papers show your interpretation in the direction you entered it. You can save a PDF page for each side and return to the evidence.

## AI settings

Open **설정** (Settings) from the library or reader to choose how Sunlight reaches Claude. If you are already signed in to the `claude` CLI on this computer, choose **Claude Code 구독** to use your subscription. To use your own Anthropic key instead, follow the three steps below.

| Light | Dark |
| --- | --- |
| [![The AI settings screen with three steps marked: choose the API-key backend, save your key, and set a monthly USD cap](docs/screenshots/ai-settings-steps.png)](docs/screenshots/ai-settings-steps.png) | [![The AI settings screen with three steps marked: choose the API-key backend, save your key, and set a monthly USD cap (dark)](docs/screenshots/ai-settings-steps-dark.png)](docs/screenshots/ai-settings-steps-dark.png) |

1. **Choose the backend.** Under **AI 사용 방식**, select **내 Anthropic API key**.
2. **Save your key.** Paste your `sk-ant-api03-…` key into the field and click **키 저장**. It is stored only on this computer, and the screen then shows **등록됨 · ••••••••**. Click **키 확인** to confirm model access — that check generates no answer — or **키 삭제** to remove the key.
3. **Set a monthly cap.** Enter a USD amount under **API 월 상한** and click **상한 저장** ($20 is suggested). You must save a cap before the first API question.

**이번 달 사용량** shows subscription tokens, API spending, and amounts held for unfinished requests; a dropped connection can leave a hold. If a response reports a pricing tier or region other than the standard global pricing Sunlight requests, it rejects the response; a response that simply omits those fields is settled at the standard global rate. The cap and these estimates cover this installation only — check your Anthropic account for actual charges. We tested the SDK with a simulated provider; live authentication and billing are unverified.

## Data and privacy

**Run Sunlight on a computer where you are the only OS user.** The server listens on `127.0.0.1` and gives each browser that opens the local page the token for this session. On a shared computer, another OS account with access to that port can read or change your library and make paid AI calls using your configured account. Use a private computer or a VM whose local port only you can reach.

If a database migration fails, stop Sunlight and run the recovery command printed by the launcher from this repository. For your usual library, it has the form `npm run db:restore -- --user-data "path to backup.sqlite"` (`npm.cmd` on Windows). Keep any custom `SP_DATA_DIR`, `SP_CONFIG_PATH`, and `SP_SECRETS_DIR` set as they were at startup. For a scratch library, use `npm run db:restore -- "path to backup.sqlite"` with its scratch paths set. The command prints where it saved the previous database and papers.

The server listens only on this computer. PDFs, notes, and the SQLite database stay in `${XDG_DATA_HOME:-~/.local/share}/study_paper/` (on Windows, `%APPDATA%\Sunlight`). Next to it are `study_paper-config/` for optional settings and `study_paper-secrets/` for the key. On Linux and macOS the key file is readable only by your OS account (0600), inside a private directory (0700). On Windows those POSIX modes do not apply: the data lives under your per-user `%APPDATA%` profile, and the app restricts data folders on a best-effort basis. Before saving or reading an API key it verifies that the secrets folder and key file grant access only to your account, SYSTEM or local Administrators. If Windows cannot verify this, key storage is unavailable; you can still use the reader. Study-data backups exclude the key.

Importing by ID contacts arXiv. Dropping a PDF into the library stays local. When you ask for AI help, your chosen provider receives what the task needs. That can include your question, the paper or its text, and an image you selected.

## Development

When changing the supported Node.js version, edit [.nvmrc](.nvmrc) and run `npm run sync:node-engine` to update npm's manifest and lockfile.

For a scratch installation, keep data, config, and secrets in three sibling directories.

```sh
export SP_DATA_DIR="$PWD/.sunlight-dev/data"
export SP_CONFIG_PATH="$PWD/.sunlight-dev/config/config.json"
export SP_SECRETS_DIR="$PWD/.sunlight-dev/secrets"
export SP_LLM=mock SP_NETWORK=off
npm run typecheck
npm test
npm run build
npm run check:licenses
npm run test:e2e
```

Browser tests use locally installed Google Chrome. The maintainer runbook calls `npm run live:e2e -- <check-args|init|import|run|evaluate|post-check> …`. Its `RESUME=1 EVALUATE=1` mode rechecks saved results (LLM 0 calls). The reader uses [PDF.js](https://github.com/mozilla/pdf.js), [KaTeX](https://github.com/KaTeX/KaTeX), SQLite, and the official [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript). Sunlight is [MIT licensed](LICENSE). Other components retain their own licenses. [Third-party notices](THIRD_PARTY_NOTICES.md)

## Checking Sunlight on a Mac

Sunlight has not been tested on [macOS](#macos-not-yet-tested) yet. If you have a Mac, run these steps in the Sunlight folder after `./start.sh` has installed and built the app.

1. Note the Mac's chip (Apple menu → **About This Mac**), the macOS version, and the output of `node --version` and `npm --version`.
2. Run the automated checks. They use a scratch library inside the Sunlight folder and a simulated AI, so they don't touch your own library or call Claude. The browser tests need [Google Chrome](https://www.google.com/chrome/). Keep the output of any command that fails.

   ```sh
   export SP_DATA_DIR="$PWD/.sunlight-dev/data"
   export SP_CONFIG_PATH="$PWD/.sunlight-dev/config/config.json"
   export SP_SECRETS_DIR="$PWD/.sunlight-dev/secrets"
   export SP_LLM=mock SP_NETWORK=off
   npm run doctor
   npm run typecheck
   npm test
   npm run test:e2e
   ```

3. Try the app by hand. Open a new Terminal window (so the variables above are not set) and run `./start.sh`.
   - Import a paper by arXiv ID, and drop a local PDF into the library.
   - Drag across a few lines of PDF text. The selection should cover exactly the words under the pointer. On Korean-language Windows it was shifted until we fixed it.
   - Hold **Control** and drag around a figure. Sunlight checks only the Control key here, and on a Mac Control-click opens the context menu, so this is the step most likely to fail. Note what happens.
   - Highlight a line and press **N** to leave a note. Stop with Control+C, start again, and check that the paper, highlight and note are still there.
   - If you use Claude Code, choose **Claude Code 구독** under **설정** and ask about a selected line.
   - If you like, repeat the reading steps in Safari.
4. Open an issue at [github.com/gwontaeyang/sunlight/issues](https://github.com/gwontaeyang/sunlight/issues). Include the details from step 1, which checks passed or failed (with their output), and anything that looked wrong in step 3. A screenshot helps.

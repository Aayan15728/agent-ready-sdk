import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Getting started",
  description: "Install Acme Notes, create your first workspace, and connect the command-line tool in five minutes.",
  alternates: { canonical: "/docs/getting-started" },
};

const installCommands = `# macOS (Homebrew)
brew install --cask acme-notes

# Windows (winget)
winget install Acme.Notes

# Command-line tool, any platform with Node.js 20+
npm install -g @acme/notes-cli`;

const cliExample = `acme-notes login
acme-notes workspace create "Product team"
acme-notes import ./meeting-notes --workspace "Product team"`;

const apiExample = `import { AcmeNotes } from "@acme/notes-sdk";

const notes = new AcmeNotes({ token: process.env.ACME_NOTES_TOKEN });

const note = await notes.create({
  workspace: "product-team",
  title: "Launch checklist",
  body: "- [ ] Write release notes\\n- [ ] Update pricing page",
});

console.log(note.url);`;

export default function GettingStartedPage() {
  return (
    <article className="prose">
      <p className="eyebrow">Documentation</p>
      <h1>Getting started with Acme Notes</h1>
      <p className="lead">
        This guide takes about five minutes. You will install the app, create a workspace, import existing notes
        and, if you want, connect the command-line tool.
      </p>

      <h2 id="install">1. Install the app</h2>
      <p>
        Acme Notes runs on macOS 13+, Windows 10+, Ubuntu 22.04+ and on iOS and Android. Pick the installer for
        your platform, or use a package manager:
      </p>
      <pre>
        <code className="language-bash">{installCommands}</code>
      </pre>

      <h2 id="workspace">2. Create a workspace</h2>
      <p>
        A workspace is a collection of notes that sync together. Open the app, choose <strong>New workspace</strong>,
        and give it a name. You can create as many personal workspaces as you like on every plan.
      </p>

      <h2 id="import">3. Import existing notes</h2>
      <p>
        Drag a folder of markdown files onto the window, or use the command-line tool. Front matter is preserved,
        and links between files become links between notes.
      </p>
      <pre>
        <code className="language-bash">{cliExample}</code>
      </pre>

      <h3>Supported import formats</h3>
      <table>
        <thead>
          <tr>
            <th>Source</th>
            <th>Format</th>
            <th>Attachments</th>
            <th>Links preserved</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Markdown folder</td>
            <td>.md, .markdown</td>
            <td>Yes</td>
            <td>Yes</td>
          </tr>
          <tr>
            <td>Plain text</td>
            <td>.txt</td>
            <td>No</td>
            <td>No</td>
          </tr>
          <tr>
            <td>HTML export</td>
            <td>.html, .zip</td>
            <td>Yes</td>
            <td>Yes</td>
          </tr>
          <tr>
            <td>JSON export</td>
            <td>.json</td>
            <td>Yes</td>
            <td>Partial</td>
          </tr>
        </tbody>
      </table>

      <h2 id="api">4. Use the API (optional)</h2>
      <p>
        Every plan includes API access. Create a token under <strong>Settings → Developer</strong>, then use the
        TypeScript SDK:
      </p>
      <pre>
        <code className="language-ts">{apiExample}</code>
      </pre>

      <h2 id="next-steps">Next steps</h2>
      <ul>
        <li>
          Read <Link href="/blog/offline-first-sync">how offline-first sync works</Link>.
        </li>
        <li>
          Learn the <Link href="/blog/keyboard-shortcuts">twelve most useful keyboard shortcuts</Link>.
        </li>
        <li>
          Compare plans on the <Link href="/pricing">pricing page</Link>.
        </li>
      </ul>
    </article>
  );
}

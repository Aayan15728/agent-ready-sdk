import Link from "next/link";
import type { ReactNode } from "react";

export interface Post {
  slug: string;
  title: string;
  description: string;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  author: string;
  readingMinutes: number;
  tags: string[];
  body: () => ReactNode;
}

export const posts: Post[] = [
  {
    slug: "hello-world",
    title: "Hello, world: why we built Acme Notes",
    description:
      "Our notes were spread across five tools and none of them worked on a train. So we built the notes app we wanted.",
    date: "2026-03-02",
    author: "Maya Lindqvist",
    readingMinutes: 4,
    tags: ["company", "product"],
    body: () => (
      <>
        <p>
          Two years ago our team of nine kept its knowledge in five places: a wiki nobody updated, a chat tool
          where decisions went to die, two document editors, and a folder of plain text files on one person&apos;s
          laptop. Finding the reason behind a decision took longer than making it again.
        </p>
        <p>
          Acme Notes started as a weekend experiment to fix that for ourselves. This post explains what was broken,
          what we are building instead, and where to go next if you want to try it.
        </p>

        <h2>The problem with scattered notes</h2>
        <p>Every tool we tried was good at one thing and frustrating at the rest:</p>
        <ul>
          <li>
            <strong>Wikis</strong> are well organised on day one and out of date by day thirty.
          </li>
          <li>
            <strong>Chat</strong> is where decisions happen, but search across threads is unreliable.
          </li>
          <li>
            <strong>Online editors</strong> stop working the moment the train enters a tunnel.
          </li>
          <li>
            <strong>Plain text files</strong> work everywhere but cannot be shared without extra tooling.
          </li>
        </ul>

        <figure>
          <img
            src="/images/hello-world.svg"
            alt="Sketch of the Acme Notes editor with three linked notes"
            width={960}
            height={480}
          />
          <figcaption>The first sketch of the editor, drawn on a whiteboard in March.</figcaption>
        </figure>

        <h2>What we are building</h2>
        <p>We wrote down four principles before writing any code, and we still use them to settle arguments:</p>
        <ol>
          <li>
            <strong>Local first.</strong> Your notes live on your device. The network is an optimisation, not a
            requirement.
          </li>
          <li>
            <strong>Plain markdown.</strong> Every note is a markdown file you can export at any time.
          </li>
          <li>
            <strong>Links over folders.</strong> Ideas connect in more than one direction, so notes link to each
            other instead of living in a single tree.
          </li>
          <li>
            <strong>Fast on bad hardware.</strong> Opening a workspace with 10,000 notes takes under a second on a
            five-year-old laptop.
          </li>
        </ol>

        <blockquote>
          <p>
            If a note takes more than two seconds to find, people stop writing notes. Speed is the feature.
          </p>
        </blockquote>

        <h2>Where to go next</h2>
        <p>
          The <Link href="/docs/getting-started">getting started guide</Link> walks through installing the
          desktop app and the command-line tool. If you are curious about the hard part, read{" "}
          <a href="offline-first-sync">how offline-first sync works</a>. Teams of up to three people can use Acme
          Notes for free; the <Link href="/pricing">pricing page</Link> has the details.
        </p>
        <p>Thanks for reading. We are glad you are here.</p>
      </>
    ),
  },
  {
    slug: "offline-first-sync",
    title: "How offline-first sync works in Acme Notes",
    description:
      "A tour of the sync engine: operation logs, CRDT text, and what happens when two people edit the same line on a plane.",
    date: "2026-05-19",
    author: "Tomasz Okafor",
    readingMinutes: 7,
    tags: ["engineering", "sync"],
    body: () => (
      <>
        <p>
          Acme Notes works without a network connection. You can write for a week in a cabin, reconnect, and your
          changes merge with everyone else&apos;s without a conflict dialog. This post explains how.
        </p>

        <h2>Every change is an operation</h2>
        <p>
          The editor never saves a whole document. It records small operations such as &quot;insert these
          characters after this position&quot; and appends them to a local log. Sync is the process of exchanging
          the parts of that log the other side has not seen yet.
        </p>
        <pre>
          <code className="language-ts">{`type Operation =
  | { kind: "insert"; after: CharId; text: string; id: OpId }
  | { kind: "delete"; target: CharId; id: OpId }
  | { kind: "setTitle"; title: string; id: OpId };

// Each device keeps a vector clock: the last op it has seen from every peer.
type VectorClock = Record<DeviceId, number>;`}</code>
        </pre>

        <h2>Merging text with a CRDT</h2>
        <p>
          Note bodies are stored as a sequence CRDT. Every character gets a unique, ordered identifier, so two
          inserts at the same position always resolve the same way on every device, no matter which arrives
          first.
        </p>
        <ul>
          <li>Inserts never conflict: concurrent inserts are ordered by identifier.</li>
          <li>Deletes are tombstones, compacted once every device has acknowledged them.</li>
          <li>Titles and tags use last-writer-wins registers with a hybrid logical clock.</li>
        </ul>

        <h2>What about two people editing the same line?</h2>
        <p>
          Both edits survive. If Ana changes &quot;ship on Friday&quot; to &quot;ship on Monday&quot; while Ben
          changes it to &quot;ship on Thursday&quot; on a plane, the merged line contains both insertions. We
          highlight the region so a human can decide, because no algorithm knows which day is right.
        </p>

        <h2>Further reading</h2>
        <p>
          New to Acme Notes? Start with <a href="hello-world">why we built it</a>, then follow the{" "}
          <Link href="/docs/getting-started">getting started guide</Link> to connect your first device.
        </p>
      </>
    ),
  },
  {
    slug: "keyboard-shortcuts",
    title: "Twelve keyboard shortcuts worth learning",
    description: "The shortcuts our power users rely on most, from quick capture to jumping between linked notes.",
    date: "2026-09-08",
    author: "Priya Raman",
    readingMinutes: 3,
    tags: ["tips"],
    body: () => (
      <>
        <p>
          We looked at anonymous usage counts from people who opted in to sharing them and picked the twelve
          shortcuts that save the most time. On Windows and Linux, replace <kbd>Cmd</kbd> with <kbd>Ctrl</kbd>.
        </p>

        <h2>Capture and find</h2>
        <table>
          <thead>
            <tr>
              <th>Shortcut</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Cmd + Shift + N</td>
              <td>Quick capture from anywhere, even when the app is in the background</td>
            </tr>
            <tr>
              <td>Cmd + K</td>
              <td>Open the command palette</td>
            </tr>
            <tr>
              <td>Cmd + P</td>
              <td>Jump to a note by title</td>
            </tr>
            <tr>
              <td>Cmd + Shift + F</td>
              <td>Search across every workspace</td>
            </tr>
          </tbody>
        </table>

        <h2>Linking and navigating</h2>
        <ol>
          <li>
            Type <code>[[</code> to link to another note; the autocomplete searches titles and aliases.
          </li>
          <li>
            <kbd>Cmd + Click</kbd> a link to open it in a split pane.
          </li>
          <li>
            <kbd>Cmd + [</kbd> and <kbd>Cmd + ]</kbd> move back and forward through your history.
          </li>
          <li>
            <kbd>Cmd + Shift + B</kbd> shows every note that links to the current one.
          </li>
        </ol>

        <h2>Editing</h2>
        <ul>
          <li>
            <kbd>Cmd + Enter</kbd> toggles a checkbox on the current line.
          </li>
          <li>
            <kbd>Alt + Up</kbd> and <kbd>Alt + Down</kbd> move the current block.
          </li>
          <li>
            <kbd>Cmd + Shift + V</kbd> pastes without formatting.
          </li>
          <li>
            <kbd>Cmd + /</kbd> shows this list inside the app.
          </li>
        </ul>
        <p>
          The full reference lives in the <Link href="/docs/getting-started">documentation</Link>.
        </p>
      </>
    ),
  },
];

export function getPost(slug: string): Post | undefined {
  return posts.find((post) => post.slug === slug);
}

export function formatDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

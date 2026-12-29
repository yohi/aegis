# Known Limitations

This document records the protection boundaries that Aegis MVP does **not** guarantee.

## Strict Format Parsing

CSV / SQL-table layouts that are structurally ambiguous (invalid quoting, header/data column count mismatch, duplicate or unnamed headers) fail closed regardless of whether the format was declared or heuristically detected. Structurally invalid declared JSON/JSONL also fails closed.

## Code in Mixed Text

Code that resembles JSON can still block an entire Tool Result or HTTP request.
Only a few complete, simple notations are recognized. Function types, object
literals with calls, spreads, shorthand fields or field-like comments, regular
expressions containing brackets and quotes, and JSON examples with `...`
placeholders remain blocked. A candidate with a sensitive name also
blocks, as does a string that combines recognized code with a sensitive field
name elsewhere, such as `session:` in a code sample.
In recognized notations, an opaque value under a name that no rule marks as
sensitive is allowed, as it already is in valid JSON.

That combined check covers one string, including JSON fragments inside it.
Separate strings, such as two messages of one HTTP request or two members of a
JSON document, are checked independently. A text such as `password: value` in
one string can therefore stay visible although another string contains code.
Up to v0.7.0 the code blocked the whole request and hid that text as a side
effect, so protection is weaker for this input. Linking separate strings would
block most requests that contain code. Structured fields and content patterns
are still inspected in every string.

The OpenCode 2.5.1 `read` tool prefixes each line with its number. Recognized
notations tolerate consecutive prefixes, but a multi-line JSON file read this
way is neither valid JSON nor another notation, so it still blocks.

## Session Persistence

Tool Result redaction happens at the `tool.execute.after` hook. OpenCode may persist the Tool Result to the Session DB or display it in the TUI before this hook runs. The MVP includes runtime observation of Session DB canary presence but cannot guarantee complete removal from all persistence paths.

## WebSocket

Aegis does not inspect WebSocket traffic. These are separate facts:

- **Host API:** OpenCode 2.5.1 offers `session` hooks named
  `experimental.ws.handshake`, `experimental.ws.send` and
  `experimental.ws.receive`.
- **Aegis:** none of them is registered. Only `session.http.request` inspects
  outgoing requests, and the host does not call it for WebSocket frames.
- **Transport in use:** the host uses a WebSocket only when the model is
  configured for that transport and the calling session path supports it. Aegis
  does not detect or report which transport a request took.
- **What still applies:** Tool Result inspection and protected file pre-deny run
  before transport is chosen. Prompts, attachments, system text and history sent
  over a WebSocket are not inspected at send time.

Do not rely on Aegis for egress protection on a WebSocket transport.

## Protected File Pre-Deny

The pre-deny check covers the `read` tool and a `grep` whose `path` names a
protected file. A directory `grep` is not rejected: it reads protected files,
and Aegis removes their lines from the result at `tool.execute.after`. The match
limit is applied before that removal, so a truncated result can hold fewer lines
than the limit and can indicate that protected files matched. The following are
not covered:

- Windows: not supported. Backslash paths are not matched.
- Shell commands, such as `cat .env`.
- File attachments and other input that does not pass through a tool.
- `edit`, `write` and tools provided by plugins or MCP servers.
- A copy or rename of a protected file under an unprotected name, and hard links.
- A file that changes, or a link that is replaced, between the check and the
  read.
- Symlinks on another environment (`machine:/path`), which only the name is
  checked against.
- Code Mode's `Bun.file`, available with the `full_codemode` flag. It reads
  without calling the `read` tool or its hooks.
- Another plugin whose `execute.before` hook runs after Aegis's and rewrites the
  call's input.

The last two are taken from the OpenCode 2.5.1 sources and have not been
exercised.

Relative paths are resolved against the plugin's project location, not a
session's working directory. With the `machines` flag, a session can change its
working directory with `cd`; a relative link or a rule containing `/` may then
be judged against the wrong file. Rules on file names alone still apply. This is
also from the sources and not exercised. `machines` and `full_codemode` are off
by default in OpenCode releases and on by default in local and dev builds.

Their results still go through the existing Tool Result and HTTP inspection,
which does not recognize every value in such a file. For example, `DB_PASSWORD`
is not one of the built-in field names.

## Background Shell

Background Shell output files are independent of Tool Results. Masking the Tool Result in the hook does not modify files already written by the shell process.

## Plugin Not Loaded

If Aegis is not loaded, no hooks are registered and no protection is applied. Fail-closed behavior is only guaranteed when the plugin is loaded and the target hook is invoked.

## Unknown Credential Forms

Detection covers common field names and credential patterns. Obfuscated, split, encoded, or previously unknown secret formats may not be detected.

## Path Rules

- A path `ALLOW` written as the documented path does not lift built-in name
  redaction. See [Path patterns](configuration.md#path-patterns).
- `**` is evaluated only as the last segment; elsewhere the rule matches nothing.
- When a value is redacted because of its own field name, rules below it are
  not evaluated. A `pathRules` or `sensitivePaths` REDACT match, through either
  the documented path or the repeated-last-key form, inspects descendants
  first so that child BLOCK rules, nested parse failures, and database
  allowlist checks still apply.

## Block Console

`/aegis` reads the newest 500 messages of the current session and lists text
that has the exact form of an Aegis block diagnostic.

- Entries are not authenticated and not checked against the audit log. A tool
  that returns exactly such a text is listed.
- Blocks of calls made inside Code Mode, blocked title requests, marker-only
  fallback blocks and blocks in other sessions (including subagents) are not
  listed.
- An HTTP location names the failing value (for example
  `messages[12].content`), not the characters inside it. When several values
  would fail, only the first is reported.
- Older plugin versions did not record the Event ID in the HTTP message, so
  their HTTP blocks are not listed.
- A successful copy means the OSC 52 request was sent; the terminal or
  multiplexer may still drop it.
- A client that does not load the TUI plugin sends `/aegis` to the model as
  ordinary text.

## Guard Notices

The TUI plugin reads the session events the host already sends to the TUI. It
has no channel to the server part of Aegis, so a notice knows only what the
host's event contains.

- Redaction of an HTTP request leaves no trace in a session event. It is not
  announced; an enabled audit log records it.
- A Tool Result REDACT is recognized by the `[AEGIS_REDACTED]` mark in the
  result text. The category and the number of findings are unknown, and text
  that merely quotes the mark causes a notice too. Lines removed from a `grep`
  result leave no mark and are not announced.
- Notices are not authenticated, like the entries of `/aegis`. A tool that
  returns the exact text of an Aegis message causes a notice. A notice does not
  confirm that a protection was applied.
- Tool names other than `read` and `grep` are left out, because a plugin or MCP
  server chooses them freely. Blocks of different unnamed tools with the same
  reason therefore share one notice within 60 seconds.
- Only the session on screen is reported. Blocks in other sessions, including
  subagents, are not announced there or later; open that session and run
  `/aegis`.
- Blocks inside Code Mode and blocked title requests are not announced.
- The host shows one toast at a time. A later toast can replace a notice. For
  10 seconds after a BLOCK notice, REDACT notices are left out.
- Refused reads of protected files and blocks without a recorded reason are
  announced but not listed by `/aegis`, because they carry no Event ID.
- Headless clients show no toast. They receive the same fixed message in the
  Tool Result or the request error.

## Restricted Mode

Invalid configuration never weakens protection. Restricted Mode drops weakening values (disabled guards, `ALLOW` failure decisions, audit redirection), forces every guard on, and enforces `BLOCK` on inspection failures while keeping hooks registered.

It applies to every session of the plugin instance. Not every configuration
problem activates it:

| Configuration | Restricted Mode | Direct reads |
|---|---|---|
| Rejected by validation | active | refused if the deny rules may be incomplete |
| File unreadable, not JSON, or holding a JSON string or `null` | not active; default rules | refused |

In both cases the audit setting cannot be verified, so model requests are
blocked with `AUDIT_WRITE_FAILED` until the configuration is fixed. A failed
audit write gives the same code. Neither the notice nor `/aegis` can tell these
causes apart or show whether Restricted Mode is active. The startup warning goes to the server
process's stderr, which OpenCode 2.5.1 does not show in the TUI (`--standalone`
passes it on only with `OPENCODE_PRINT_LOGS=1`).

## Audit

Audit is disabled by default and its rotation (rename past 10 MB) plus
permission timing (chmod after file creation) are tracked in
[Issue #9](https://github.com/yohi/aegis/issues/9). Audit failures never
influence protection decisions.

## Allowlist Misconfiguration

Database allowlists must be explicitly configured per sensitive source. The allowlist is enforced against the fields actually observed in the payload: a missing, empty, or unverifiable allowlist blocks instead of allowing. An incorrect allowlist can block legitimate columns.

## Provider Authentication Headers

Aegis does not unconditionally mask Authorization headers. Provider authentication headers required for legitimate communication are preserved.

## COUNT Mode and Session Approval

COUNT Mode is not available in this release. OpenCode V2.5.1 exposes hooks for
session prompt preparation, tool results, and HTTP requests, but does not
provide the server plugin with a hook that can pause session creation before
the first action for trusted Human approval. A TUI prompt or an RPC event
after session creation cannot substitute for that missing contract.

Aegis therefore remains in ENFORCE mode. A `mode: "count"` configuration is
not an authorization mechanism and is rejected by the strict configuration
validator. No COUNT approval state is persisted or reused.

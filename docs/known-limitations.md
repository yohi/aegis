# Known Limitations

This document records the protection boundaries that Aegis MVP does **not** guarantee.

## Session Persistence

Tool Result redaction happens at the `tool.execute.after` hook. OpenCode may persist the Tool Result to the Session DB or display it in the TUI before this hook runs. The MVP includes runtime observation of Session DB canary presence but cannot guarantee complete removal from all persistence paths.

## WebSocket

WebSocket frames are out of scope for fail-closed protection. `experimental.ws.send` may perform best-effort redaction, but no guarantee is provided.

## Background Shell

Background Shell output files are independent of Tool Results. Masking the Tool Result in the hook does not modify files already written by the shell process.

## Plugin Not Loaded

If Aegis is not loaded, no hooks are registered and no protection is applied. Fail-closed behavior is only guaranteed when the plugin is loaded and the target hook is invoked.

## Unknown Credential Forms

Detection covers common field names and credential patterns. Obfuscated, split, encoded, or previously unknown secret formats may not be detected.

## Allowlist Misconfiguration

Database allowlists must be explicitly configured per sensitive source. An incorrect allowlist can allow sensitive columns through or block legitimate columns.

## Provider Authentication Headers

Aegis does not unconditionally mask Authorization headers. Provider authentication headers required for legitimate communication are preserved.

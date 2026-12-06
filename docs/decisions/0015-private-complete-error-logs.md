---
description: "Unexpected errors are written in full to a private log file. The terminal shows only the message and the log path."
---

# 0015. Private, complete error logs

Status: Accepted

Date: 2026-10-30

## Context

When a command fails, [handle()](../../packages/core/src/commands/command-hoc.ts) writes the error to a log file in the system temp directory and prints a short message with the path of the file (`Error occurred. Log file: <path>`). The terminal output stays short, and the log holds what is needed to debug.

The first version of this log (commit ebe3a1f) had two flaws, which commit f50f80e fixed (its code comments give the reasons):

- It wrote `JSON.stringify` of the error object. `JSON.stringify` drops an `Error`'s own fields (the code comment's wording), and it throws on circular references. A throw inside the handler is caught by the surrounding `try`, and the user then sees only "Failed to write error log" and the original message, with no details.
- It used the default file mode, which comes from the process umask and typically lets other users of the machine read the file. The error details can include query values or hosts, which are not meant for other users.

## Decision

`handle()` builds an object with `message`, `stack`, `timestamp` and `details`. The `details` field is `inspect(error, { depth: 5 })` from `node:util`, a string. `util.inspect` prints own fields and `cause`, handles circular references, and limits the depth, so it cannot throw on the shapes that broke `JSON.stringify`. The object is then written as JSON, which is safe because `details` is already a string.

The file is written to `${tmpdir()}/<uuid v7>.log` with `{ mode: 0o600 }`, so only the user who ran the command can read it. A new random name is used for each failure, so the mode is always applied to a file the command just created.

If writing the log fails, the command still fails with `Failed to write error log. Original error: <message>`, so the original error is not lost.

The message printed on the terminal contains only `error.message` and the path. Details and stack are in the file.

## Consequences

- A user can attach the log to a bug report and it contains the fields and cause of the error as `util.inspect` prints them. They should still check it before sharing, since it can contain query values or hosts.
- Other users of the same machine, for example on a shared CI runner, cannot read the log. `0o600` is a POSIX mode. On Windows file modes have a limited effect, so the protection there depends on the permissions of the temp directory.
- `details` is a string made for reading. Code that wants to parse a log cannot get the error's fields as structured JSON.
- The depth limit of 5 cuts very deep error objects. The message and stack are always complete.
- Log files accumulate in the temp directory. Nothing removes them.
- A new place that writes error details to disk has to use the same private mode. See [overview.md](../architecture/overview.md) for where `handle()` sits in the command flow.

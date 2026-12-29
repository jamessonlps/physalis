# Security policy

## Supported versions

There are no tagged releases. Only the latest commit of the `main` branch is supported.

## Reporting a vulnerability

Do not report vulnerabilities in public issues, discussions or pull requests.

Use GitHub's private reporting: the **Security** tab of the repository, then **Report a vulnerability**.

Please include:

- the issue and its possible impact;
- the affected component or files;
- steps to reproduce, or a minimal proof of concept using synthetic data only;
- a suggested fix, if you have one.

Physalis is maintained by one person. There is no promised time for a response, a fix or a disclosure.

## Areas of interest

- Sign-in, the session cookie and the OAuth 2.1 flow.
- Agent connections: tokens, permissions, places and the MCP endpoints, including upload and download tickets.
- Host and Origin checks on the API, MCP and the docs WebSocket.
- Isolation between workspaces and "Local only" spaces.
- Encryption of stored keys and of backups.
- Handling of docs, tasks and attachments written by others.
- Agent exposure to prompt injection, approved plans and undo.

Do not access data that is not yours or run destructive tests against instances you do not own.

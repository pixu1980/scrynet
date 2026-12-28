# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | yes |

## Reporting a vulnerability

Please report security issues privately through GitHub Security Advisories:
https://github.com/pixu1980/scrynet/security/advisories/new

Do not open a public issue for vulnerabilities. Include reproduction steps, affected version, and impact.

## Scope and known limits

- ScryNet fetches pages over plain HTTP(S) and never executes page scripts on the HTTP path.
- The optional headless fallback launches system Chrome and **does execute page JavaScript** for pages that need it; enable/disable it with `headless.enabled` in config.
- When a site blocks requests, ScryNet can retry through a reader mirror (default: Google Translate proxy rewrite). Disable with `mirror.enabled: false` in config.
- Clipboard copy uses OSC 52; the terminal emulator owns clipboard access.
- Local state/cache live under `~/.config/scrynet` and `~/.local/state/scrynet` with 0700/0600 permissions.
- Image fetching refuses literal loopback/private/link-local hosts; HTML and mirror bodies are capped at 10 MiB.
- URL schemes are restricted to `http:` and `https:`.
- No telemetry is collected or sent.

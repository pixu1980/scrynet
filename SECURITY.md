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
- The reader mirror is off by default. Opt in with `mirror.enabled: true` or per-site overrides; the default mirror uses the Google Translate proxy rewrite and sends the target URL to Google.
- Clipboard copy uses OSC 52; the terminal emulator owns clipboard access.
- Local state/cache live under `~/.config/scrynet` and `~/.local/state/scrynet` with 0700/0600 permissions.
- Page, image, headless and mirror fetches refuse literal loopback/private/link-local hosts and run DNS resolution checks where a resolver is available; headless routes abort private hosts. HTML and mirror bodies are capped at 10 MiB; images are capped at 5 MiB.
- HTTP and image caches enforce TTL and LRU entry/byte limits; private tabs skip history/cache/session persistence.
- URL schemes are restricted to `http:` and `https:`; system browser and extractor commands spawn without a shell.
- Configured extractor modules/commands receive page HTML and must be trusted; dependency audit runs in CI with Dependabot updates enabled.
- No telemetry is collected or sent.

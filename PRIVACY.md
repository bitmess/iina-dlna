# Privacy and Release Audit

## Scope and result

Reviewed on 2026-12-01: repository source, configuration, documentation, test fixtures, universal helper, unpacked plugin, and packaged installer. The release scanner found no recognized credentials, personal home-directory paths, embedded email addresses, or credential-bearing HTTP URLs in the final checked files. This is a bounded local audit, not a guarantee that arbitrary future changes are safe. The original audit preceded Git initialization. Release scans cover working-tree files and artifacts; Git history, commit author identities, and remote GitHub visibility/settings are outside this scan.

No telemetry, analytics, account login, cloud API, or model service is configured. The plugin communicates with discovered or manually selected UPnP devices, media URLs supplied by those devices/controllers, and its own loopback administration endpoint. Device-provided URLs may point outside the LAN; the plugin does not enforce an egress firewall.

## Information visible during use

- **Browsing/casting:** the selected server sees directory requests and playback requests. A selected renderer receives the media URL and title/metadata. That URL can itself contain a server-issued access token.
- **File sharing:** off until explicitly started. Only files selected through the native picker, or supported immediate files inside an explicitly selected folder, are shared. Subdirectories, symlinks, hidden files, and cover images are skipped when sharing folders for casting, and directories are never recursively exposed. Folder selection publishes its immediate supported files, up to the 256-share session limit; failed/empty/over-capacity folder additions are atomic. LAN clients can browse selected basenames, sizes, formats, and temporary media URLs and download the selected bytes. Local filesystem paths are omitted from public responses. Avoid selecting confidential filenames or content.
- **Remote playback:** off until explicitly started. Other reachable UPnP clients can control the dedicated receiver and query its remote media URI, metadata, position, volume, and transport state. Ordinary player windows are excluded. Reusing the receiver window for local media detaches remote control.
- **Discovery:** when enabled, services advertise IP address/port, roles, software identity, a generic device name (`IINA DLNA`), and random session device identifiers. A custom device name is public. Network changes require restarting the service.

UPnP AV uses unauthenticated HTTP/UDP and does not provide encrypted or user-authenticated LAN access. Anyone who can reach an enabled service can browse shared items or control the receiver. Media URLs use random capabilities, but those URLs are available through the public directory. Revoking a share or stopping the service prevents subsequent reads; already delivered bytes cannot be recalled.

## Local storage and lifecycle

IINA preferences store the language, device name, browser keyboard shortcut, and up to 20 saved server addresses outside this repository. Remove server records in the browser before exporting diagnostics or preferences. Shared file paths are submitted only after native selection to authenticated loopback administration, retained through file descriptors, and never stored as plugin preferences. The random administration token stays in helper/global-script memory and private stdout/Bearer headers; it is excluded from WebView responses, process arguments, and preferences. No application logging of that token is added.

Services start only on request and do not auto-start after reopening IINA. Shares and session identifiers are ephemeral. Parent-process supervision and a 90-second administration lease stop abandoned services. Closing the browser window alone does not stop a service: use **Stop service**. Avoid sharing IINA logs, packet captures, or screenshots without checking device addresses, titles, and temporary URLs.

## Audit fixes and verification

Review led to fixes for asynchronous native file selection, encoded URL ownership checks, local-file reuse races, multi-interface share URLs, bounded request handling with reserved loopback capacity, redirected device-description bases, and GENA initial-event admission. Regression tests cover these behaviors offline. Native socket integration fixtures are supplied in `tests/integration.py` and `tests/service_integration.py`; real socket, GUI, and device interoperability checks remain required on an unrestricted Mac.

```sh
npm run audit:privacy # source, including local documentation
npm run package
npm run audit:release # also universal binary and every installer ZIP entry
npm run test:offline
npm test              # requires permission to bind local HTTP/UDP ports
```

The scanner reports locations/categories without printing matched values. It recognizes selected token/private-key formats, credential URLs, home-directory paths, email addresses, sensitive configuration/signing files, and packaged Finder metadata. It cannot detect every secret format, semantic disclosure, or operating-system diagnostic. `tests` contains explicitly synthetic devices, addresses, media, and session tokens.

## Preparing GitHub publication

`.gitignore` excludes compiler caches, generated installers, local implementation notes under `docs/superpowers/`, credentials, and signing exports. Publish selected source files with Git; do not upload the whole workspace folder or caches. Attach only `dist/DLNA.iinaplgz` as the user installer after a successful release audit. `dist/DLNA.iinaplugin` is the unpacked development equivalent.

Before the first public push, inspect the staged file list and choose an explicit open-source license; this repository currently has no license grant. If secrets are ever committed, deleting the latest file is insufficient: rotate the secret and clean affected history before publication. No GitHub repository, push, or release was created by this audit.

# IINA DLNA Browser

Discover MiniDLNA / ReadyMedia, browse media folders, and play original HTTP streams in IINA. The plugin includes a universal Apple Silicon / Intel helper; users do not need Swift, Python, Node, or oMLX.

## Install

Requires macOS 12+ and IINA 1.4+ with plugin support. Open `dist/DLNA.iinaplgz` with IINA, enable **DLNA Browser** in Settings → Plugins, then restart IINA. Choose **Plugin → Browse DLNA Servers…** and allow Local Network access when prompted.

The left sidebar contains the **server list**, **Cast to another device**, **Local services**, **Settings**, and **Help**. All DLNA server entries appear in the list above **Discover Again**; there is no separate DLNA navigation button. The right pane displays the selected content. Selecting the current server returns to its existing folder and filter.

Select a server, open a folder, and click a movie. If discovery fails, add its address manually, for example `192.168.1.8:8200` or `http://192.168.1.8:8200/rootDesc.xml`. Host-only entries use MiniDLNA's `/rootDesc.xml`; other servers may require a different device description URL.

## If macOS blocks dlna-helper: approve the individual helper

The packaged `dlna-helper` handles SSDP discovery, UPnP control, and local sharing. It currently has an **ad-hoc signature**, with **no Developer ID signature or Apple notarization**. Another Mac may therefore report an unidentified developer or an inability to check for malicious software. Approve an exception only after checking the project's/download's trustworthiness and file integrity.

1. In the plugin, try **Discover Again** or start a local service to trigger the helper check. Dismiss the blocking alert while keeping the file. If it was moved to Trash, reinstall a trusted package first.
2. Open **Apple menu → System Settings → Privacy & Security → Security**. Find the block notice for **dlna-helper**, then select **Open Anyway**; some versions first show an Open/details control. Older macOS versions use **System Preferences → Security & Privacy**.
3. Confirm **Open** in the **macOS dialog** and authenticate with your login password or Touch ID if requested. Enter credentials only in the system dialog; this plugin never asks for them.
4. Retry discovery/service startup in IINA; restart IINA if necessary.

If no approval button appears, trigger the blocked launch again and check promptly. Managed Macs may require administrator assistance. A later update/reinstallation can require a new approval. See [Apple's safe-opening guidance](https://support.apple.com/en-us/102445) and [individual security exceptions](https://support.apple.com/en-gb/guide/mac-help/mh40617/mac); labels vary by macOS version.

This execution exception is separate from **Local Network** permission. If macOS requests local-network access, allow the relevant IINA/helper entry; newer systems also expose a Local Network privacy page. Full Disk Access and disabling Gatekeeper/SIP/system-wide security are not required for the individual approval.

For **damaged-file or will-harm-your-computer alerts**, stop and investigate the source/integrity instead of treating them as a missing-notarization warning. Obtain a trusted fresh package or build reviewed source locally. An execution exception does not notarize the software.

The plugin's **Help → If macOS blocks dlna-helper** section includes the same workflow in all three interface languages.

## Help and renderer description URLs

Select **Help**, directly below **Settings**, for an offline guide covering setup, casting, local sharing/receiving, shortcuts, and troubleshooting. The casting page also has **What is this address?** next to manual device setup. Help follows the selected English, Simplified Chinese, or Traditional Chinese language.

### What does the renderer description URL do?

It is the **full HTTP/HTTPS URL of a UPnP device-description XML document supplied by the TV or receiver app**. The plugin reads the device name and service endpoints, locates AVTransport/RenderingControl, and uses them for playback, seeking, and volume commands. This field manually adds a playback target when automatic discovery fails; it does not accept a movie URL or an arbitrary device administration page.

Prefer **Cast to another device → Discover playback devices**, then select a discovered target. Usually no manual URL is needed. For manual setup:

1. Enable DLNA/UPnP receiving on the target and place it on a LAN reachable from the Mac.
2. Obtain its exact XML description URL from device/receiver-app UPnP information, an administration page, or the **LOCATION** field of an SSDP discovery response. Some devices do not show this URL in their settings.
3. Enter the complete URL, choose **Add playback device**, select that device, and cast a file or folder.

```text
http://192.168.1.20:49152/description.xml
```

**This is a format example, not a usable default.** Replace the IP, port, and XML path with your device's values. Paths and ports vary by vendor. Manual addition bypasses SSDP discovery only; it does not bypass disabled receiving, network isolation, authentication, or unsupported protocols.

| Address type | Provider and purpose |
| --- | --- |
| Media-server description, such as MiniDLNA `rootDesc.xml` | NAS/library MediaServer and ContentDirectory; browse folders |
| Renderer description, this field | TV/receiver MediaRenderer with AVTransport; select and control playback |
| Movie URL, such as an HTTP `.mp4` resource | Actual media read by IINA or the renderer; do not enter it as a device description |

A NAS exposing only MediaServer/ContentDirectory is not a rendering target. A device with both roles can use one root description URL. AirPlay-only and Chromecast-only receivers are outside this plugin's UPnP MediaRenderer support. For the protocol meaning of description documents and LOCATION, see the [OCF UPnP FAQ](https://openconnectivity.org/foundation/faq/upnp-faq/) and [UPnP Device Architecture](https://openconnectivity.org/upnp-specs/UPnP-arch-DeviceArchitecture-v1.1.pdf).

### Common workflows

- **NAS → Mac:** discover a server, open a folder, click a filename; local playlist behavior follows IINA settings.
- **NAS → TV:** discover/select the rendering target, return to the server list, and use a file/folder Cast button.
- **Mac → TV:** start MediaServer under Local services, choose a local file/folder on the casting page, then use its queue controls.
- **Phone → IINA:** start MediaRenderer under Local services, select IINA DLNA in a UPnP control app, and send network media.

If discovery is empty, check receiver mode, Local Network permission, VPN/firewall, and guest-network isolation. If a discovered device cannot play, it must be able to fetch and decode the original media URL; the plugin does not transcode or mirror the screen. Sharing/receiving default off, and enabled UPnP functions do not require user authentication: use a trusted LAN and stop services explicitly when finished. Closing the browser alone does not stop services.

## Casting, sharing, and receiving (0.4.0)

The plugin combines directory browsing/local playback (DMP), control of other renderers (DMC), selected local-file sharing (DMS), and remote-controlled playback in IINA (DMR).

- Discover a casting target or add its full device-description XML URL, select it, and use a movie's **Cast** button. Transport, seeking, volume, and mute controls apply to that target. It must reach and decode the original media URL.
- In **Local services**, explicitly start the media server, then use Cast local file or Cast local folder on the casting page. Other clients can browse these files; the shared list on that page supports casting again and revoking access individually.
- Start the receiver role to let UPnP control apps discover `IINA DLNA` and send network media to a dedicated IINA player. Previous/next requires adjacent items in that player's queue.
- Both service roles default off and require explicit startup each IINA session. Restart services after changing roles, device name, or network. Closing the browser does not stop them; use **Stop service**.

Only selected files are shared. Reachable clients can browse enabled shares or control the enabled receiver without user authentication. Read the [privacy audit and release checklist](PRIVACY.md) before publishing.

This is a UPnP AV 1 implementation, not a DLNA certification claim. It supports IPv4, instance 0, Master volume, and HTTP/HTTPS media. Transcoding, DRM, screen mirroring, and recursive library indexing are excluded.

## File and folder casting (0.5.0)

Select a renderer first. Each DLNA file and folder row has a separate **Cast** button; **Cast this folder** casts the open directory. Network folders collect all pages, preserve server order, and include only immediate playable items, up to 10,000 entries.

For local content, start MediaServer under **Local services**, then use **Cast local file…** or **Cast local folder…** on the casting page. Only native-picker selections are accepted. Local folders use natural filename order for audio/video and skip cover images, hidden files, subfolders, symlinks, and unsupported files, and share their immediate media files with reachable LAN clients. The session limit is 256 shares; empty folders and over-capacity folders are rejected atomically. Individual shared-file rows retain their Cast buttons.

Casting a folder creates a per-device queue with previous/next controls. Automatic advance requires reliable duration/progress and an observed near-end PLAYING state followed by STOPPED. Unknown duration, unreliable device state, or status errors require manual navigation. An external stop near the end is indistinguishable from natural completion; stop/pause from this plugin suppresses automatic advance until Play. Closing IINA/stopping the plugin prevents future queue transitions. Unsharing or stopping the local service clears affected local queues.

## Default shortcuts

| Action | Shortcut |
| --- | --- |
| Open the DLNA browser | **⌘⇧B** (Command + Shift + B) |
| Previous playlist item | **⌘←** (IINA default) |
| Next playlist item | **⌘→** (IINA default) |

Change the browser shortcut in **Settings → Keyboard shortcut** using modifier checkboxes and the key selector. **Save shortcut** updates the native menu immediately and persists it; **Restore default** restores ⌘⇧B. A Command or Control modifier is required; letters, digits, and F1–F12 are supported. Avoid combinations already used by macOS/IINA; conflict detection is not automatic. Playback navigation remains configured in IINA's own key bindings.

The browser shortcut is available from the global plugin menu while IINA is the foreground app, including when no video is open. Playback navigation follows IINA's existing key configuration; custom profiles may use different keys. Restart IINA after updating the plugin.

## Swipe back in folders (0.5.9)

A rightward horizontal swipe in a media subfolder returns to its parent, matching the toolbar back button. One continuous gesture and its momentum return at most one level. Root/loading/inactive views do not navigate; text inputs, modified/zoom scrolling, and horizontal scrollers keep their own behavior.

WebViews expose horizontal wheel events, not a reliable finger count. Check macOS **Mouse → More Gestures → Swipe between pages / Swipe between full-screen apps**. Apple defaults Magic Mouse page navigation to one finger and desktop/full-screen switching to two fingers. A system-intercepted gesture cannot reach this plugin; adjust the available gesture settings or use the back button. See [Apple's gesture guide](https://support.apple.com/en-gb/102482).

Synthetic tests cover gesture direction, threshold, momentum, and guarded contexts. Real Magic Mouse/IINA gesture interoperability has not been verified in this environment.

## Loading feedback (0.6.1)

While loading, the list stays empty and a loading circle appears after the current page title. No skeleton placeholders are shown. Completion or failure clears the indicator; available rows retain their roughly 220ms entrance transition without an artificial wait. Rediscovery preserves known servers, and stale responses cannot clear a newer request’s loading state. Reduced-motion preferences leave a static indicator and disable entrance animation.

## Languages

The plugin supports **English, Simplified Chinese, and Traditional Chinese**. The native menu, browser, accessibility labels, messages, and helper errors use the selected language. Select **Settings** in the left navigation to choose **Follow system**, English, Simplified Chinese, or Traditional Chinese. Changes apply immediately and persist without resetting the current folder/filter. Automatic mode follows IINA/macOS preferred languages with English fallback.


Server names, movie titles, URLs, and third-party diagnostic details retain their original text. Only explicitly missing titles receive a translated “Untitled” label. The helper CLI returns readable English errors plus structured message keys/parameters, which the plugin translates. oMLX is not a runtime dependency.

## Playback

Clicking a movie builds IINA's native playlist from all playable media directly in that folder, including other browser pages. Earlier and later movies remain available. Use IINA's usual previous/next controls, shortcuts, and playlist panel. Automatic playback of the next item, looping, and pause behavior follow IINA's own settings.

Folder playlists preserve server order, exclude subfolders and unplayable entries, and support up to 10,000 directory entries. The browser filter applies only to the current page. Reopen a movie to rebuild its queue after the server folder changes.

## Development

Build on macOS with full Xcode and Swift 5.9+. Tests additionally require Node 18+ and Python 3. No dependency installation is needed.

```sh
npm run build        # Universal plugin directory
npm run package      # dist/DLNA.iinaplgz
npm run test:offline # UI, playback, protocol/service tests, and privacy scan
npm run audit:release # Source, universal binary, and installer content scan
npm test             # Also requires local HTTP/UDP socket access
```

Translations live in `plugin/i18n.js`, shared by JavaScriptCore and the WebView. English source messages are the keys. Add every new key to all three catalogs and preserve its `{parameters}`. Native helper errors provide the same key and parameters; keep them separate from server-supplied data.

The helper is ad-hoc signed, not Developer ID signed or notarized. Other Macs may block it; building locally is an alternative. The current restricted development environment cannot complete real IINA GUI playback or HTTP/SSDP integration tests. Test these on your own LAN before wider distribution.

See [the Chinese guide](README.md) for the full project layout and troubleshooting checklist.

Real-device acceptance should include TV casting/controls, phone-to-IINA playback, seeking in shared files, access revocation, service shutdown, and manually opening local media in the receiver window. Local socket integration fixtures cover directory HTTP/SSDP plus service authorization, ranges/revocation, and renderer acknowledgments. These socket and GUI checks have not passed in the restricted development environment.

## Discovery time limits (0.4.3)

SSDP listens for 2 seconds. Device descriptions have a roughly 2-second per-request limit and share a 4-second total probe budget, so discovery normally returns available results in about 6 seconds. Both discovery roles use a 10-second UI timeout and run independently; duplicate requests for the same role reuse in-flight work. Slow devices may be missed within the budget: retry discovery or add their description URL manually. Browsing and casting retain their existing request limits.

Icons are rendered as inline SVG from `plugin/ui/icons.js` to avoid external SVG-mask loading in IINA WebViews. Edit sources under `plugin/ui/icons/` and run `python3 scripts/build-icons.py`; tests verify generated-resource consistency.

Each successful discovery replaces the previous automatic results; devices no longer found are removed. Failed scans retain the previous results. Only manually added addresses persist across restarts. Version 0.6.4 discards the legacy mixed server cache; previously entered manual addresses must be added again once. No IP-subnet filtering is applied.

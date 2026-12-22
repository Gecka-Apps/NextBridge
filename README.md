# NextBridge

[![Version](https://img.shields.io/github/v/release/Gecka-Apps/NextBridge?label=version)](https://github.com/Gecka-Apps/NextBridge/releases)
[![PHP CodeSniffer](https://github.com/Gecka-Apps/NextBridge/actions/workflows/phpcs.yml/badge.svg)](https://github.com/Gecka-Apps/NextBridge/actions/workflows/phpcs.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)
[![PHP](https://img.shields.io/badge/PHP-8.2+-777BB4)](https://www.php.net)
[![Roundcube](https://img.shields.io/badge/Roundcube-1.6+-37BEFF)](https://roundcube.net)

Nextcloud integration for Roundcube.

## About

NextBridge is a Roundcube plugin that enables seamless Nextcloud integration when using Roundcube embedded inside Nextcloud.

## Features

- Attach files from Nextcloud storage to emails
- Insert public share links into email body
- Save email attachments directly to Nextcloud storage
- Save all attachments from an email to Nextcloud with one click
- Add calendar invitations (.ics) directly to Nextcloud Calendar
- Invitation banner: messages with a calendar invitation show its title, time (in your time zone), place and organizer above the message, with **Accept**, **Maybe** and **Decline**. Accepting puts the event into the Nextcloud calendar chosen in the banner (your default calendar is preselected) with your answer; every answer is sent to the organizer as an iTIP reply (RFC 5546). Cancellations get an "Update calendar" button, replies to your own invitations show who answered. Once you answered, the banner shows your answer on top, in its color.

## How It Works

This plugin uses the Nextcloud file bridge provided by a compatible Nextcloud app. When Roundcube is embedded in Nextcloud via an iframe, the plugin communicates with Nextcloud using the postMessage API to:

1. Open the native Nextcloud file picker when attaching files
2. Open the native Nextcloud folder picker when saving attachments
3. Transfer files via WebDAV using the existing Nextcloud session
4. Add calendar events via CalDAV to Nextcloud Calendar

All file and calendar operations are executed by Nextcloud itself - Roundcube only sends requests via postMessage to the parent window.

The one exception is the answer to an invitation: the bridge writes events directly into the calendar, without Nextcloud's scheduling, so Nextcloud would not notify the organizer. NextBridge therefore sends the reply itself, from the invited identity through Roundcube's SMTP, like any mail client does. Declining sends only the reply and adds nothing to the calendar. With `$config['nextbridge_itip_nextcloud_reply'] = true;` (see `config.inc.php.dist`) the answer is instead saved through Nextcloud's CalDAV server and Nextcloud sends its own reply; NextBridge only steps in when Nextcloud sends nothing. A note for the organizer can be added to any answer; it is sent in NextBridge's reply, since Nextcloud's reply has no room for one.

## Requirements

- Roundcube 1.6+
- One of the following Nextcloud apps with bridge support enabled:
  - [mail_roundcube_bridge](https://github.com/Gecka-Apps/nextcloud-roundcube-bridge) - Companion app for nextcloud-roundcube
  - [mail_roundcube](https://github.com/rotdrop/nextcloud-roundcube) - *(pull request pending)*

## License

This plugin is released under the [GNU Affero General Public License Version 3](https://www.gnu.org/licenses/agpl-3.0.html).

## Installation

### Prerequisites

1. Install a compatible Nextcloud app:
   - **Option A:** Install [nextcloud-roundcube](https://github.com/rotdrop/nextcloud-roundcube) + [nextcloud-roundcube-bridge](https://github.com/Gecka-Apps/nextcloud-roundcube-bridge)
   - **Option B:** Install [nextcloud-roundcube](https://github.com/rotdrop/nextcloud-roundcube) with bridge support *([pull request #57](https://github.com/rotdrop/nextcloud-roundcube/pull/57))*

2. Enable the bridge in the Nextcloud admin settings

### Install with Composer (recommended)

Navigate to your Roundcube installation directory and run:

```bash
composer require gecka/nextbridge
```

The [roundcube/plugin-installer](https://github.com/roundcube/plugin-installer) will automatically place the plugin in the correct `plugins/` directory and offer to enable it.

> **Don't have Composer?** See [getcomposer.org](https://getcomposer.org/download/) for installation instructions.

> **Running as root on a VPS?** Roundcube files are typically owned by `www-data`. Run Composer as the web server user to avoid permission issues:
> ```bash
> sudo -u www-data composer require gecka/nextbridge
> ```

### Install manually

1. Place this plugin folder into the plugins directory of Roundcube:
   ```bash
   cd /path/to/roundcube/plugins/
   git clone https://github.com/Gecka-Apps/NextBridge.git nextbridge
   ```

2. Add `nextbridge` to `$config['plugins']` in your Roundcube config:
   ```php
   $config['plugins'] = array('nextbridge', /* other plugins */);
   ```

### Done

The plugin automatically detects when the Nextcloud file bridge is available. No additional configuration is required.

## Authors

- **Laurent Dinclaux** <laurent@gecka.nc> - Gecka

## Related Projects

- [mail_roundcube](https://github.com/rotdrop/nextcloud-roundcube) - Nextcloud app that embeds RoundCube
- [mail_roundcube_bridge](https://github.com/Gecka-Apps/nextcloud-roundcube-bridge) - Nextcloud app providing the bridge API

---

Built with 🥥 and ☕ by [Gecka](https://gecka.nc) — Kanaky-New Caledonia 🇳🇨

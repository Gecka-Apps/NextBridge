/**
 * NextBridge - Nextcloud integration for Roundcube
 *
 * Provides seamless integration with Nextcloud when Roundcube is embedded
 * via the nextcloud-roundcube app. Communicates with Nextcloud through
 * postMessage API to access files, calendars, and other services.
 *
 * @author Laurent Dinclaux <laurent@gecka.nc>
 * @copyright 2026 Gecka
 * @license AGPL-3.0-or-later
 */

// Store current attachment ID and MIME type when menu opens
var nextbridge_current_attachment_id = null;
var nextbridge_current_attachment_mime = null;

window.rcmail && rcmail.addEventListener('init', function () {
    // After the skin's own init handler, which may have switched dragging off
    setTimeout(nextbridge_restore_drag, 0);

    var hasAttachments = rcmail.env.attachments && Object.keys(rcmail.env.attachments).length > 0;

    // Listen for attachment menu opening to capture the attachment ID and enable/disable calendar button
    rcmail.addEventListener('menu-open', function(e) {
        if (e.name == 'attachmentmenu' && e.props && e.props.id) {
            nextbridge_current_attachment_id = e.props.id;

            // Get MIME type from attachment data
            // Format can be either { id: "mimetype" } or { id: { mimetype: "...", name: "..." } }
            var attData = rcmail.env.attachments ? rcmail.env.attachments[e.props.id] : null;
            var mimeType = null;
            var filename = '';

            if (typeof attData === 'string') {
                // Simple format: attData is the MIME type directly
                mimeType = attData;
                // Try to get filename from DOM
                filename = nextbridge_get_filename_from_dom(e.props.id);
            } else if (attData && typeof attData === 'object') {
                // Object format
                mimeType = attData.mimetype;
                filename = attData.name || attData.filename || '';
            }

            nextbridge_current_attachment_mime = mimeType;

            // Show/hide calendar button based on file type
            var calendarBtn = $('#nextbridge-addtocalendar');
            if (calendarBtn.length) {
                var isCalendarFile = nextbridge_is_calendar_file(mimeType, filename);
                calendarBtn.closest('li').toggle(isCalendarFile);
            }
        }
    });

    if (rcmail.task == 'mail') {
        if (rcmail.env.action == 'compose') {
            // Add "Attach from cloud" button
            var elem = $('#compose-attachments > div');
            var attachBtn = $('<button class="btn btn-secondary nextbridge-attach nextbridge-cloud" type="button">')
                .attr('tabindex', $('button', elem).attr('tabindex') || 0)
                .text(rcmail.gettext('nextbridge.fromcloud'))
                .click(function () { nextbridge_selector_dialog(); });
            elem.append('<br />', attachBtn);

            // Add "Insert share link" button
            var shareLinkBtn = $('<button class="btn btn-secondary nextbridge-attach nextbridge-sharelink" type="button">')
                .attr('tabindex', $('button', elem).attr('tabindex') || 0)
                .text(rcmail.gettext('nextbridge.sharelink'))
                .click(function () { nextbridge_insert_share_link(); });
            elem.append('<br />', shareLinkBtn);

            // Register commands to skip warning message on compose page
            $.merge(rcmail.env.compose_commands, ['files-list', 'files-sort', 'files-search', 'files-search-reset']);
        }
        // Mail preview - add "Save all" button
        else if ((rcmail.env.action == 'show' || rcmail.env.action == 'preview') && hasAttachments) {
            // Calendar invitation: banner with title, time, place and answer buttons
            nextbridge_itip_init();

            var header_links = $('#message-header .header-links');
            if (header_links.length) {
                var existingBtn = header_links.find('.nextbridge-saveall');
                if (existingBtn.length) {
                    existingBtn.off('click').on('click', function (e) {
                        e.preventDefault();
                        nextbridge_save_all_attachments();
                        return false;
                    });
                } else {
                    header_links.append(
                        $('<a href="#" class="button nextbridge-saveall">')
                            .text(rcmail.gettext('nextbridge.saveall'))
                            .on('click', function (e) {
                                e.preventDefault();
                                nextbridge_save_all_attachments();
                                return false;
                            })
                    );
                }
            }
        }
    }
});

/**
 * Give the message list its drag & drop back inside Nextcloud.
 *
 * Elastic (and skins based on it) takes a window of 1024 px or less for a touch device and
 * switches dragging off. Inside Nextcloud the window is the frame, narrower than the browser
 * by Nextcloud's navigation, so dragging came and went with the frame's width at page load.
 * With a mouse or trackpad dragging is wanted whatever the width.
 */
function nextbridge_restore_drag() {
    if (!nextbridge_nextcloud_window() || !window.matchMedia
        || !window.matchMedia('(any-pointer: fine)').matches || window.matchMedia('(pointer: coarse)').matches) {
        return;
    }
    var list = rcmail.message_list;
    if (list && rcmail.gui_objects.folderlist && typeof list.draggable === 'boolean' && !list.draggable) {
        list.draggable = true;
        list.dblclick_time = 500; // Roundcube's default; Elastic sets 0 in touch mode
    }
}

/**
 * Get the Nextcloud bridge, searching up the frame hierarchy if needed.
 */
function nextbridge_get_bridge() {
    // Check current window first
    if (window.NextcloudBridge) {
        return window.NextcloudBridge;
    }
    // Check parent windows (Roundcube may use nested iframes)
    var win = window;
    while (win !== win.parent) {
        win = win.parent;
        try {
            if (win.NextcloudBridge) {
                return win.NextcloudBridge;
            }
        } catch (e) {
            // Cross-origin access denied
            break;
        }
    }
    return nextbridge_request_injection();
}

/**
 * Find the Roundcube window that Nextcloud embeds, i.e. the one whose frame element is
 * the frame of the mail_roundcube app (id "mail_roundcube-frame" or name "mail_roundcube").
 * Roundcube's own inner frames (message preview) are passed over.
 *
 * @returns {Window|null} That window, or null when Roundcube is not embedded in Nextcloud.
 */
function nextbridge_nextcloud_window() {
    try {
        var win = window;
        while (win !== win.parent) {
            var frame = win.frameElement;
            if (frame && (frame.id === 'mail_roundcube-frame' || frame.name === 'mail_roundcube')) {
                return win;
            }
            win = win.parent;
        }
    } catch (e) {
        // Cross-origin access denied
    }
    return null;
}

/**
 * Ask Nextcloud to inject the bridge now.
 *
 * mail_roundcube_bridge injects window.NextcloudBridge into the Roundcube frame on the
 * frame's "load" event, which fires only after every image of a page has arrived. A
 * click before that found no bridge. Firing "load" on the frame makes the app inject
 * at once (synchronously); then look again.
 *
 * @returns {Object|null} The bridge, or null.
 */
function nextbridge_request_injection() {
    var win = nextbridge_nextcloud_window();
    if (!win) {
        return null;
    }
    try {
        win.frameElement.dispatchEvent(new Event('load'));
    } catch (e) {
        // ignore, see below
    }
    if (!win.NextcloudBridge) {
        // The bridge app listens for "load" only if the frame was still loading when Nextcloud
        // started; after a navigation in the frame (e.g. to compose) nobody injects the client.
        // Install a client speaking the same postMessage protocol.
        try {
            nextbridge_install_client(win);
        } catch (e) {
            return null;
        }
    }
    return win.NextcloudBridge || null;
}

/**
 * Install a Nextcloud bridge client in the frame Nextcloud embeds, compatible with the one the
 * bridge app injects: requests go to the parent (Nextcloud) by postMessage as
 * {action, requestId, ...}; Nextcloud answers the frame with the same requestId and success,
 * error and the result fields.
 *
 * @param {Window} win - The window whose frame element Nextcloud embeds
 */
function nextbridge_install_client(win) {
    if (win.NextcloudBridge) {
        return;
    }
    var pending = {};

    win.addEventListener('message', function(event) {
        var data = event.data;
        if (event.source !== win.parent || !data || !data.requestId || !data.action) {
            return;
        }
        var request = pending[data.requestId];
        if (!request) {
            return;
        }
        delete pending[data.requestId];
        if (data.success) {
            request.resolve(data);
        } else {
            request.reject(new Error(data.error || 'Unknown error'));
        }
    });

    var send = function(message, timeoutMs) {
        return new Promise(function(resolve, reject) {
            var requestId = 'req_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
            message.requestId = requestId;
            pending[requestId] = { resolve: resolve, reject: reject };
            setTimeout(function() {
                if (pending[requestId]) {
                    delete pending[requestId];
                    reject(new Error('Request timeout'));
                }
            }, timeoutMs || 300000);
            win.parent.postMessage(message, win.location.origin);
        });
    };

    win.NextcloudBridge = {
        nextbridgeClient: true,
        pickFiles: function(options) {
            options = options || {};
            return send({ action: 'pickFile', multiple: options.multiple !== false, mimeTypes: options.mimeTypes })
                .then(function(response) { return response.files || []; });
        },
        saveFile: function(filename, content, mimeType) {
            return send({ action: 'saveFile', filename: filename, content: content, mimeType: mimeType })
                .then(function(response) { return response.path || ''; });
        },
        saveFiles: function(files) {
            return send({ action: 'saveFiles', files: files })
                .then(function(response) { return response.path || ''; });
        },
        createShareLink: function() {
            return send({ action: 'createShareLink' })
                .then(function(response) { return { url: response.url || '', filename: response.filename || '' }; });
        },
        getCalendars: function() {
            return send({ action: 'getCalendars' })
                .then(function(response) { return response.calendars || []; });
        },
        addToCalendar: function(calendarUrl, icsContent) {
            return send({ action: 'addToCalendar', calendarUrl: calendarUrl, icsContent: icsContent });
        },
        blobToBase64: function(blob) {
            return new Promise(function(resolve, reject) {
                var reader = new FileReader();
                reader.onload = function() {
                    var result = reader.result;
                    resolve(result.split(',')[1] || result);
                };
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
        },
        base64ToBlob: function(base64, mimeType) {
            var binary = atob(base64);
            var bytes = new Uint8Array(binary.length);
            for (var i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
        }
    };
}

/**
 * Check if Nextcloud file bridge is available.
 */
function nextbridge_has_bridge() {
    return !!nextbridge_get_bridge();
}

/**
 * File picker dialog - pick files from Nextcloud and attach to email.
 */
function nextbridge_selector_dialog() {
    if (!nextbridge_has_bridge()) {
        rcmail.display_message(rcmail.gettext('nextbridge.bridgeunavailable'), 'error');
        return;
    }

    var id = Date.now();

    // Show loading indicator
    rcmail.add2attachment_list(id, {
        name: '',
        html: '<span>' + rcmail.get_label('nextbridge.attaching') + '</span>',
        classname: 'uploading',
        complete: false,
    });

    // Open Nextcloud file picker via bridge
    nextbridge_get_bridge().pickFiles({ multiple: true })
        .then(function(files) {
            if (!files || !files.length) {
                rcmail.remove_from_attachment_list(id);
                return;
            }

            // Process each file
            var processed = 0;
            files.forEach(function(file, index) {
                var fileId = id + '_' + index;

                // Convert base64 to blob
                var blob = nextbridge_get_bridge().base64ToBlob(file.content, file.mimeType);
                var fileObj = new File([blob], file.name, { type: file.mimeType });

                // Upload to Roundcube
                var formData = new FormData();
                formData.append('_attachments[]', fileObj);
                formData.append('_id', rcmail.env.compose_id);
                formData.append('_uploadid', fileId);
                formData.append('_token', rcmail.env.request_token);

                var uploadUrl = rcmail.env.comm_path
                    + '&_action=upload'
                    + '&_remote=1'
                    + '&_from=compose'
                    + '&_id=' + encodeURIComponent(rcmail.env.compose_id)
                    + '&_uploadid=' + encodeURIComponent(fileId);

                $.ajax({
                    url: uploadUrl,
                    type: 'POST',
                    data: formData,
                    processData: false,
                    contentType: false,
                    headers: {
                        'X-Requested-With': 'XMLHttpRequest',
                        'X-Roundcube-Request': rcmail.env.request_token
                    },
                    xhrFields: { withCredentials: true },
                    success: function(response) {
                        processed++;
                        if (typeof response === 'string') {
                            try { response = JSON.parse(response); } catch (e) {}
                        }
                        if (processed === files.length) {
                            rcmail.remove_from_attachment_list(id);
                        }
                        if (response && response.exec) {
                            var execCode = response.exec.replace(/this\./g, 'rcmail.');
                            eval(execCode);
                        }
                    },
                    error: function(xhr, status, error) {
                        processed++;
                        if (processed === files.length) {
                            rcmail.remove_from_attachment_list(id);
                        }
                        rcmail.display_message(rcmail.gettext('nextbridge.uploadfailed').replace('$name', file.name), 'error');
                    }
                });
            });
        })
        .catch(function() {
            rcmail.remove_from_attachment_list(id);
            // Silent - user cancelled or timeout
        });
}

/**
 * Save a single attachment to Nextcloud.
 * Called from onclick handler on attachment menu button.
 *
 * @param {HTMLElement} btn - The button element (used to get attachment ID from menu context)
 */
function nextbridge_save_attachment(btn) {
    if (!nextbridge_has_bridge()) {
        rcmail.display_message(rcmail.gettext('nextbridge.bridgeunavailable'), 'error');
        return;
    }

    var attachmentId = null;
    var filename = null;

    // Get attachment ID from menu context
    if (rcmail.env.action == 'get') {
        // Attachment preview page
        attachmentId = rcmail.env.part;
        filename = rcmail.env.filename;
    } else {
        // Get ID from stored attachment ID (set when menu opens)
        attachmentId = nextbridge_current_attachment_id;
        // Try to get filename from attachment element
        if (attachmentId) {
            filename = nextbridge_get_filename_from_dom(attachmentId);
        }
    }

    if (!attachmentId || !filename) {
        rcmail.display_message(rcmail.gettext('nextbridge.attachmenterror'), 'error');
        return;
    }

    nextbridge_save_attachment_to_cloud(attachmentId, filename);
}

/**
 * Save all attachments to Nextcloud.
 */
function nextbridge_save_all_attachments() {
    if (!nextbridge_has_bridge()) {
        rcmail.display_message(rcmail.gettext('nextbridge.bridgeunavailable'), 'error');
        return;
    }

    var attachments = [];
    $.each(rcmail.env.attachments || {}, function(attId, attData) {
        // Get filename from various sources
        var filename = attData.name || attData.filename;

        // If no filename found, try to get it from the DOM element
        if (!filename) {
            filename = nextbridge_get_filename_from_dom(attId);
        }

        // Skip if we still can't get a valid filename
        if (!filename || filename === attId) {
            return; // Skip this attachment
        }

        attachments.push({
            id: attId,
            filename: filename
        });
    });

    if (!attachments.length) {
        rcmail.display_message(rcmail.gettext('nextbridge.noattachments'), 'warning');
        return;
    }

    var lock = rcmail.set_busy(true, 'saving');
    var bridge = nextbridge_get_bridge();

    // Download all attachments first, then save them all at once
    var filesToSave = [];
    var downloadPromises = attachments.map(function(attachment) {
        return nextbridge_download_attachment(attachment.id).then(function(data) {
            filesToSave.push({
                filename: attachment.filename,
                content: data.base64,
                mimeType: data.mimeType
            });
        }).catch(function() {
            // Silent - download failed
        });
    });

    Promise.all(downloadPromises).then(function() {
        if (!filesToSave.length) {
            rcmail.set_busy(false, null, lock);
            rcmail.display_message(rcmail.gettext('nextbridge.downloaderror'), 'error');
            return;
        }

        // Save all files at once (single folder picker)
        return bridge.saveFiles(filesToSave);
    }).then(function(savedPath) {
        rcmail.set_busy(false, null, lock);
        if (savedPath) {
            rcmail.display_message(rcmail.gettext('nextbridge.attachmentssaved').replace('$count', filesToSave.length), 'confirmation');
        }
    }).catch(function(error) {
        rcmail.set_busy(false, null, lock);
        var errorMessage = error && error.message ? error.message : String(error);
        if (errorMessage !== 'Cancelled') {
            rcmail.display_message(rcmail.gettext('nextbridge.saveallerror'), 'error');
        }
        // Silent if cancelled
    });
}

/**
 * Download an attachment from Roundcube and return base64 content.
 */
function nextbridge_download_attachment(attachmentId) {
    var downloadUrl = rcmail.url('get', {
        _uid: rcmail.env.uid,
        _mbox: rcmail.env.mailbox,
        _part: attachmentId,
        _download: 1,
        _token: rcmail.env.request_token
    });

    return fetch(downloadUrl, {
        credentials: 'include',
        headers: {
            'X-Roundcube-Request': rcmail.env.request_token
        }
    })
        .then(function(response) {
            if (!response.ok) {
                throw new Error('Failed to fetch attachment');
            }
            return response.blob();
        })
        .then(function(blob) {
            return nextbridge_get_bridge().blobToBase64(blob).then(function(base64) {
                return {
                    base64: base64,
                    mimeType: blob.type || 'application/octet-stream'
                };
            });
        });
}

/**
 * Save a single attachment to Nextcloud.
 */
function nextbridge_save_attachment_to_cloud(attachmentId, filename) {
    var lock = rcmail.set_busy(true, 'saving');

    nextbridge_download_and_save(attachmentId, filename, function(success, error) {
        rcmail.set_busy(false, null, lock);
        if (success) {
            rcmail.display_message(rcmail.gettext('nextbridge.attachmentsaved'), 'confirmation');
        } else if (error !== 'Cancelled') {
            rcmail.display_message(rcmail.gettext('nextbridge.saveerror'), 'error');
        }
        // Silent if cancelled by user
    });
}

/**
 * Download attachment from Roundcube and save to Nextcloud via bridge.
 */
function nextbridge_download_and_save(attachmentId, filename, callback) {
    nextbridge_download_attachment(attachmentId)
        .then(function(data) {
            return nextbridge_get_bridge().saveFile(filename, data.base64, data.mimeType);
        })
        .then(function() {
            callback(true, null);
        })
        .catch(function(error) {
            var errorMessage = error && error.message ? error.message : String(error);
            callback(false, errorMessage);
        });
}

/**
 * Insert a share link into the email body.
 * Opens the Nextcloud file picker, creates a public share link, and inserts it.
 */
function nextbridge_insert_share_link() {
    if (!nextbridge_has_bridge()) {
        rcmail.display_message(rcmail.gettext('nextbridge.bridgeunavailable'), 'error');
        return;
    }

    var lock = rcmail.set_busy(true, 'loading');

    nextbridge_get_bridge().createShareLink()
        .then(function(result) {
            rcmail.set_busy(false, null, lock);
            if (result && result.url) {
                // Insert the link into the email body
                var safeUrl = nextbridge_escape_html(result.url);
                var linkHtml = '<a href="' + safeUrl + '">' + safeUrl + '</a>';
                nextbridge_insert_at_cursor(linkHtml);
                rcmail.display_message(rcmail.gettext('nextbridge.linkinserted'), 'confirmation');
            }
        })
        .catch(function(error) {
            rcmail.set_busy(false, null, lock);
            var errorMessage = error && error.message ? error.message : String(error);
            if (errorMessage !== 'Cancelled') {
                rcmail.display_message(rcmail.gettext('nextbridge.sharelinkerror').replace('$error', errorMessage), 'error');
            }
            // Silent if cancelled
        });
}

/**
 * Insert HTML content at the cursor position in the email editor.
 * Works with both TinyMCE (HTML mode) and plain text editor.
 */
function nextbridge_insert_at_cursor(html) {
    // Check if TinyMCE editor is active
    if (window.tinyMCE && tinyMCE.activeEditor && !tinyMCE.activeEditor.isHidden()) {
        // Insert in TinyMCE (HTML editor)
        tinyMCE.activeEditor.execCommand('mceInsertContent', false, html);
    } else {
        // Plain text mode - insert URL only (strip HTML)
        var plainText = html.replace(/<[^>]*>/g, '');
        var textarea = $('#composebody');
        if (textarea.length) {
            var cursorPos = textarea[0].selectionStart;
            var textBefore = textarea.val().substring(0, cursorPos);
            var textAfter = textarea.val().substring(cursorPos);
            textarea.val(textBefore + plainText + textAfter);
            // Move cursor after inserted text
            var newPos = cursorPos + plainText.length;
            textarea[0].setSelectionRange(newPos, newPos);
            textarea.focus();
        }
    }
}

// Legacy function names for compatibility
function nextbridge_directory_selector_dialog(id) {
    if (id) {
        // Single attachment save
        var filename = nextbridge_get_filename_from_dom(id);
        if (filename) {
            nextbridge_save_attachment_to_cloud(id, filename);
        }
    } else {
        // Save all
        nextbridge_save_all_attachments();
    }
}

/**
 * Check if a file is a calendar file based on MIME type or filename.
 *
 * @param {string} mimeType - The MIME type of the attachment
 * @param {string} filename - The filename of the attachment
 * @returns {boolean}
 */
function nextbridge_is_calendar_file(mimeType, filename) {
    // Check MIME type
    if (mimeType) {
        var calendarMimeTypes = [
            'text/calendar',
            'application/ics',
            'text/x-vcalendar'
        ];
        if (calendarMimeTypes.indexOf(mimeType.toLowerCase()) !== -1) {
            return true;
        }
    }

    // Check file extension
    if (filename) {
        var ext = filename.split('.').pop().toLowerCase();
        if (ext === 'ics' || ext === 'ical' || ext === 'ifb' || ext === 'vcs') {
            return true;
        }
    }

    return false;
}

/**
 * Add a calendar attachment to Nextcloud Calendar.
 * Called from onclick handler on attachment menu button.
 *
 * @param {HTMLElement} btn - The button element
 */
function nextbridge_add_to_calendar(btn) {
    if (!nextbridge_has_bridge()) {
        rcmail.display_message(rcmail.gettext('nextbridge.bridgeunavailable'), 'error');
        return;
    }

    var attachmentId = nextbridge_current_attachment_id;
    if (!attachmentId) {
        rcmail.display_message(rcmail.gettext('nextbridge.attachmenterror'), 'error');
        return;
    }

    // Check if it's a calendar file
    // Format can be either { id: "mimetype" } or { id: { mimetype: "...", name: "..." } }
    var attData = rcmail.env.attachments ? rcmail.env.attachments[attachmentId] : null;
    var mimeType = nextbridge_current_attachment_mime;
    var filename = '';

    if (typeof attData === 'string') {
        mimeType = attData;
    } else if (attData && typeof attData === 'object') {
        mimeType = attData.mimetype || mimeType;
        filename = attData.name || attData.filename || '';
    }

    if (!nextbridge_is_calendar_file(mimeType, filename)) {
        rcmail.display_message(rcmail.gettext('nextbridge.notcalendarfile'), 'error');
        return;
    }

    var lock = rcmail.set_busy(true, 'loading');

    // First download the ICS content
    nextbridge_download_attachment_text(attachmentId)
        .then(function(icsContent) {
            // Then get the list of calendars
            return nextbridge_get_bridge().getCalendars()
                .then(function(calendars) {
                    rcmail.set_busy(false, null, lock);

                    if (!calendars || !calendars.length) {
                        rcmail.display_message(rcmail.gettext('nextbridge.nocalendars'), 'error');
                        return;
                    }

                    // Show calendar picker dialog
                    nextbridge_show_calendar_picker(calendars, icsContent);
                });
        })
        .catch(function(error) {
            rcmail.set_busy(false, null, lock);
            var errorMessage = error && error.message ? error.message : String(error);
            rcmail.display_message(rcmail.gettext('nextbridge.calendarerror').replace('$error', errorMessage), 'error');
        });
}

/**
 * Download an attachment from Roundcube and return text content.
 *
 * @param {string} attachmentId - The attachment ID
 * @returns {Promise<string>}
 */
function nextbridge_download_attachment_text(attachmentId) {
    var downloadUrl = rcmail.url('get', {
        _uid: rcmail.env.uid,
        _mbox: rcmail.env.mailbox,
        _part: attachmentId,
        _download: 1,
        _token: rcmail.env.request_token
    });

    return fetch(downloadUrl, {
        credentials: 'include',
        headers: {
            'X-Roundcube-Request': rcmail.env.request_token
        }
    })
        .then(function(response) {
            if (!response.ok) {
                throw new Error('Failed to fetch attachment');
            }
            return response.text();
        });
}

/**
 * Show a dialog to pick a calendar and add the event.
 *
 * @param {Array} calendars - List of available calendars
 * @param {string} icsContent - The ICS content to add
 * @param {Function} [onSaved] - Called after the event was saved
 */
function nextbridge_show_calendar_picker(calendars, icsContent, onSaved) {
    var lastUrl = nextbridge_last_calendar();

    // Build dialog HTML
    var dialogHtml = '<div id="nextbridge-calendar-dialog">' +
        '<p>' + rcmail.gettext('nextbridge.selectcalendar') + '</p>' +
        '<select id="nextbridge-calendar-select" class="form-control">';

    calendars.forEach(function(cal, index) {
        var safeColor = cal.color && /^#[0-9a-fA-F]{3,8}$/.test(cal.color) ? cal.color : '';
        var colorStyle = safeColor ? ' style="border-left: 4px solid ' + safeColor + '; padding-left: 8px;"' : '';
        var selected = lastUrl && cal.url === lastUrl ? ' selected' : '';
        dialogHtml += '<option value="' + index + '"' + colorStyle + selected + '>' + nextbridge_escape_html(cal.displayname) + '</option>';
    });

    dialogHtml += '</select></div>';

    // Create jQuery UI dialog
    var dialog = $(dialogHtml).dialog({
        title: rcmail.gettext('nextbridge.addtocalendar'),
        modal: true,
        width: 400,
        buttons: [
            {
                text: rcmail.gettext('nextbridge.cancel'),
                'class': 'btn btn-secondary',
                click: function() {
                    $(this).dialog('close');
                }
            },
            {
                text: rcmail.gettext('nextbridge.save'),
                'class': 'btn btn-primary',
                click: function() {
                    var selectedIndex = $('#nextbridge-calendar-select').val();
                    var selectedCalendar = calendars[selectedIndex];
                    $(this).dialog('close');
                    nextbridge_last_calendar(selectedCalendar.url);
                    nextbridge_save_to_calendar(selectedCalendar.url, icsContent, onSaved);
                }
            }
        ],
        close: function() {
            $(this).dialog('destroy').remove();
        }
    });
}

/**
 * Save the ICS content to the selected calendar.
 *
 * @param {string} calendarUrl - The calendar URL
 * @param {string} icsContent - The ICS content
 * @param {Function} [onSaved] - Called after the event was saved
 */
function nextbridge_save_to_calendar(calendarUrl, icsContent, onSaved) {
    var lock = rcmail.set_busy(true, 'saving');

    // Unfold: the bridge reads the UID from one line only; a folded UID (Exchange) would be cut,
    // and the event would not be found again to update it
    nextbridge_get_bridge().addToCalendar(calendarUrl, icsContent.replace(/\r?\n[ \t]/g, ''))
        .then(function(result) {
            rcmail.set_busy(false, null, lock);
            var messageKey = result && result.updated ? 'nextbridge.eventupdated' : 'nextbridge.eventadded';
            rcmail.display_message(rcmail.gettext(messageKey), 'confirmation');
            if (onSaved) {
                onSaved(result);
            }
        })
        .catch(function(error) {
            rcmail.set_busy(false, null, lock);
            var errorMessage = error && error.message ? error.message : String(error);
            if (errorMessage !== 'Cancelled') {
                rcmail.display_message(rcmail.gettext('nextbridge.eventadderror').replace('$error', errorMessage), 'error');
            }
        });
}

/**
 * Get the filename of an attachment from its DOM element.
 *
 * @param {string} attId - The attachment ID
 * @returns {string} The filename, or empty string if not found
 */
function nextbridge_get_filename_from_dom(attId) {
    var escapedId = attId.toString().replace(/([.:#\[\]])/g, '\\$1');
    var attach = $('#attach' + escapedId).find('a').first();
    var filename = attach.attr('title');
    if (!filename) {
        attach = attach.clone();
        $('.attachment-size', attach).remove();
        filename = $.trim(attach.text());
    }
    return filename || '';
}

/**
 * Escape HTML special characters.
 *
 * @param {string} text - Text to escape
 * @returns {string}
 */
function nextbridge_escape_html(text) {
    var div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

/**
 * Get or set the calendar used last (remembered in the browser).
 *
 * @param {string} [url] - Calendar URL to remember
 * @returns {string|null} The remembered calendar URL
 */
function nextbridge_last_calendar(url) {
    try {
        if (url) {
            window.localStorage.setItem('nextbridge.lastCalendar', url);
        }
        return window.localStorage.getItem('nextbridge.lastCalendar');
    } catch (e) {
        return null;
    }
}

// ---------------------------------------------------------------------------
// Calendar invitations: banner with title, time, place and answer buttons
// ---------------------------------------------------------------------------

/** @type {jQuery|null} The banner of the message shown */
var nextbridge_itip_banner = null;

/** @type {Object} What was done with the invitation: {status, calendar} (kept on the message as IMAP keywords) */
var nextbridge_itip_state = { status: null, calendar: false };

/**
 * Show a banner for a calendar invitation (or update, cancellation, reply) in the message view.
 * Only inside Nextcloud: the buttons need the bridge.
 */
function nextbridge_itip_init() {
    if (!nextbridge_nextcloud_window()) {
        return;
    }

    var partId = nextbridge_find_calendar_part();
    if (!partId) {
        return;
    }

    var saved = rcmail.env.nextbridge_itip_state || {};
    nextbridge_itip_state = { status: saved.status || null, calendar: !!saved.calendar };

    rcmail.addEventListener('plugin.nextbridge_itip_replied', function(data) {
        rcmail.display_message(rcmail.gettext('nextbridge.itipreplysent'), 'confirmation');
        nextbridge_itip_state.status = (data && data.status ? data.status : '').toUpperCase();
        if (nextbridge_itip_banner) {
            nextbridge_itip_banner.find('.nextbridge-itip-note textarea').val('');
        }
        nextbridge_itip_show_state();
    });

    nextbridge_download_attachment_text(partId)
        .then(function(ics) {
            var event = nextbridge_ics_parse(ics);
            if (event) {
                nextbridge_itip_render(event, ics, partId);
            }
        })
        .catch(function() {
            // No banner; the attachment menu still offers "Add to calendar"
        });
}

/**
 * Find the calendar part among the message's attachments.
 *
 * @returns {string|null} MIME part ID
 */
function nextbridge_find_calendar_part() {
    var attachments = rcmail.env.attachments || {};
    for (var id in attachments) {
        if (!Object.prototype.hasOwnProperty.call(attachments, id)) {
            continue;
        }
        var att = attachments[id];
        var mimeType = typeof att === 'string' ? att : (att && att.mimetype);
        var filename = att && typeof att === 'object' ? (att.name || att.filename || '') : nextbridge_get_filename_from_dom(id);
        if (nextbridge_is_calendar_file(mimeType, filename)) {
            return id;
        }
    }
    return null;
}

/**
 * Build and insert the banner.
 *
 * @param {Object} event - Parsed VEVENT (nextbridge_ics_parse)
 * @param {string} ics - The calendar text
 * @param {string} partId - MIME part ID of the calendar text
 */
function nextbridge_itip_render(event, ics, partId) {
    var emails = rcmail.env.nextbridge_emails || [];
    var method = event.method;

    var organizer = event.get('ORGANIZER');
    var organizerEmail = organizer ? nextbridge_ics_mailto(organizer.value) : '';
    var organizerName = organizer ? (organizer.params.CN || organizerEmail) : '';
    var isOrganizer = organizerEmail !== '' && emails.indexOf(organizerEmail) >= 0;

    var me = null;
    event.all('ATTENDEE').forEach(function(att) {
        if (!me && emails.indexOf(nextbridge_ics_mailto(att.value)) >= 0) {
            me = att;
        }
    });
    var rsvp = !me || String(me.params.RSVP || '').toUpperCase() !== 'FALSE';

    var kind;
    if (method === 'REQUEST') {
        kind = isOrganizer ? 'itipevent' : 'itipinvitation';
    } else if (method === 'PUBLISH') {
        kind = 'itipevent';
    } else if (method === 'CANCEL') {
        kind = 'itipcancelled';
    } else if (method === 'REPLY') {
        // The user's own answer (e.g. in Sent), an answer to the user's invitation, or another one
        var firstReplier = event.all('ATTENDEE')[0];
        if (firstReplier && emails.indexOf(nextbridge_ics_mailto(firstReplier.value)) >= 0) {
            kind = 'itipyourreply';
        } else {
            kind = isOrganizer ? 'itipreply' : 'itipreplyother';
        }
    } else {
        return;
    }

    var summary = event.get('SUMMARY');
    var location = event.get('LOCATION');
    var banner = $('<div class="nextbridge-itip" role="region">').addClass('nextbridge-itip-' + method.toLowerCase());
    $('<div class="nextbridge-itip-kind">').text(rcmail.gettext('nextbridge.' + kind)).appendTo(banner);
    $('<div class="nextbridge-itip-title">').text(summary ? nextbridge_ics_unescape(summary.value) : '-').appendTo(banner);

    var details = $('<ul class="nextbridge-itip-details">').appendTo(banner);
    var when = nextbridge_itip_when(event);
    if (when) {
        if (event.get('RRULE')) {
            when += ' · ' + rcmail.gettext('nextbridge.itiprepeats');
        }
        $('<li class="nextbridge-itip-when">').text(when).appendTo(details);
    }
    if (location && location.value) {
        var place = nextbridge_ics_unescape(location.value);
        var item = $('<li class="nextbridge-itip-where">').appendTo(details);
        if (/^https?:\/\/\S+$/i.test(place)) {
            $('<a target="_blank" rel="noopener noreferrer">').attr('href', place).text(place).appendTo(item);
        } else {
            item.text(place);
        }
    }

    if (method === 'REPLY') {
        // Someone answered one of the user's invitations
        var replier = event.all('ATTENDEE')[0];
        var replyStatus = replier ? String(replier.params.PARTSTAT || '').toLowerCase().replace('-', '') : '';
        if (replier && /^(accepted|tentative|declined)$/.test(replyStatus)) {
            var replierName = replier.params.CN || nextbridge_ics_mailto(replier.value);
            $('<li class="nextbridge-itip-who">')
                .text(kind === 'itipyourreply'
                    ? rcmail.gettext('nextbridge.itipanswered' + replyStatus)
                    : rcmail.gettext('nextbridge.itipreply' + replyStatus).replace('$name', replierName))
                .appendTo(details);
        }
        if (organizer && !isOrganizer) {
            $('<li class="nextbridge-itip-who">')
                .text(rcmail.gettext('nextbridge.itiporganizer').replace('$name', organizerName))
                .appendTo(details);
        }
    } else if (organizer && !isOrganizer) {
        $('<li class="nextbridge-itip-who">')
            .text(rcmail.gettext('nextbridge.itiporganizer').replace('$name', organizerName))
            .appendTo(details);
    }

    $('<div class="nextbridge-itip-status" role="status">').prependTo(banner);

    if (method === 'REQUEST' || method === 'PUBLISH' || method === 'CANCEL') {
        // The calendar to use, chosen right in the banner (Nextcloud's default calendar first)
        var calendarRow = $('<div class="nextbridge-itip-calendar">').hide().appendTo(banner);
        var selectId = 'nextbridge-itip-calendar-' + Date.now();
        $('<label>').attr('for', selectId).text(rcmail.gettext('nextbridge.itipcalendar')).appendTo(calendarRow);
        var pick = $('<div class="nextbridge-itip-calendar-pick">').appendTo(calendarRow);
        $('<span class="nextbridge-itip-calendar-color" aria-hidden="true">').appendTo(pick);
        $('<select class="form-control custom-select">').attr('id', selectId).appendTo(pick);
        nextbridge_itip_load_calendars(calendarRow);
    }

    if (method === 'REQUEST' && !isOrganizer && rsvp) {
        // Optional note, sent with the answer (then by NextBridge: Nextcloud's reply cannot carry one)
        var noteRow = $('<div class="nextbridge-itip-note">').appendTo(banner);
        var noteId = 'nextbridge-itip-note-' + Date.now();
        $('<label>').attr('for', noteId).text(rcmail.gettext('nextbridge.itipnote')).appendTo(noteRow);
        $('<textarea class="form-control" rows="2" maxlength="2000">').attr('id', noteId).appendTo(noteRow);
    }

    if (method === 'REQUEST' && !isOrganizer) {
        $('<div class="nextbridge-itip-change">').text(rcmail.gettext('nextbridge.itipchangeanswer')).hide().appendTo(banner);
    }
    var buttons = $('<div class="nextbridge-itip-buttons">').appendTo(banner);

    if (method === 'REQUEST' && !isOrganizer) {
        [
            ['ACCEPTED', 'itipaccept', 'btn-primary'],
            ['TENTATIVE', 'itiptentative', 'btn-secondary'],
            ['DECLINED', 'itipdecline', 'btn-secondary']
        ].forEach(function(def) {
            $('<button type="button" class="btn">')
                .addClass(def[2] + ' nextbridge-itip-' + def[0].toLowerCase())
                .attr('data-status', def[0])
                .text(rcmail.gettext('nextbridge.' + def[1]))
                .on('click', function() {
                    nextbridge_itip_respond(def[0], ics, partId, rsvp);
                })
                .appendTo(buttons);
        });
    } else if (method === 'REQUEST' || method === 'PUBLISH' || method === 'CANCEL') {
        $('<button type="button" class="btn btn-secondary nextbridge-itip-add">')
            .text(rcmail.gettext(method === 'CANCEL' || nextbridge_itip_state.calendar
                ? 'nextbridge.itipupdatecalendar' : 'nextbridge.addtocalendar'))
            .on('click', function() {
                nextbridge_itip_to_calendar(ics, function() {
                    nextbridge_itip_calendar_saved();
                });
            })
            .appendTo(buttons);
    }

    nextbridge_itip_banner = banner;

    var target = $('#message-objects');
    if (!target.length) {
        target = $('#messagebody');
    }
    target.prepend(banner);
    nextbridge_itip_show_state();
}

/**
 * The event went into the calendar without an answer: remember it on the message.
 */
function nextbridge_itip_calendar_saved() {
    nextbridge_itip_state.calendar = true;
    nextbridge_itip_show_state();
    rcmail.http_post('plugin.nextbridge-itip-mark', { _uid: rcmail.env.uid, _mbox: rcmail.env.mailbox });
}

/**
 * Answer an invitation.
 *
 * Accept and tentative: put the event into a Nextcloud calendar with the user's answer,
 * then send the reply to the organizer. Decline: only send the reply; nothing is added.
 *
 * @param {string} status - ACCEPTED, TENTATIVE or DECLINED
 * @param {string} ics - The invitation
 * @param {string} partId - MIME part ID of the invitation
 * @param {boolean} rsvp - Whether the organizer asked for an answer
 */
function nextbridge_itip_respond(status, ics, partId, rsvp) {
    if (rcmail.env.nextbridge_nextcloud_reply && rsvp && nextbridge_itip_calendars.length
        && !/^RECURRENCE-ID[;:]/im.test(ics.replace(/\r?\n[ \t]/g, ''))) {
        nextbridge_itip_respond_caldav(status, ics, partId);
        return;
    }

    var sendReply = function(inCalendar) {
        if (inCalendar) {
            nextbridge_itip_state.calendar = true;
            nextbridge_itip_show_state();
        }
        if (!rsvp) {
            // No answer wanted: only remember what was done
            nextbridge_itip_state.status = status;
            nextbridge_itip_show_state();
            if (inCalendar) {
                rcmail.http_post('plugin.nextbridge-itip-mark', { _uid: rcmail.env.uid, _mbox: rcmail.env.mailbox });
            }
            return;
        }
        var lock = rcmail.set_busy(true, 'sendingmessage');
        rcmail.http_post('plugin.nextbridge-itip-reply', {
            _uid: rcmail.env.uid,
            _mbox: rcmail.env.mailbox,
            _part: partId,
            _status: status.toLowerCase(),
            _calendar: inCalendar ? 1 : 0,
            _note: nextbridge_itip_note()
        }, lock);
    };

    if (status === 'DECLINED') {
        sendReply(false);
        return;
    }

    var updated = nextbridge_ics_set_partstat(ics, status, rcmail.env.nextbridge_emails || []);
    nextbridge_itip_to_calendar(updated, function() {
        sendReply(true);
    });
}

/**
 * The note for the organizer typed in the banner.
 *
 * @returns {string}
 */
function nextbridge_itip_note() {
    var field = nextbridge_itip_banner ? nextbridge_itip_banner.find('.nextbridge-itip-note textarea') : $();
    return field.length ? $.trim(field.val() || '') : '';
}

/** @type {Array} Calendars offered in the banner */
var nextbridge_itip_calendars = [];

/**
 * Fill the banner's calendar list and pre-select Nextcloud's default calendar
 * (else the calendar used last, else the first one). Without calendars the row stays hidden,
 * and the buttons fall back to the calendar dialog.
 *
 * @param {jQuery} row - The banner's calendar row
 */
function nextbridge_itip_load_calendars(row) {
    var bridge = nextbridge_get_bridge();
    if (!bridge) {
        return;
    }

    bridge.getCalendars()
        .then(function(calendars) {
            if (!calendars || !calendars.length) {
                return;
            }
            nextbridge_itip_calendars = calendars;
            return nextbridge_default_calendar(calendars[0].url).then(function(defaultUrl) {
                var lastUrl = nextbridge_last_calendar();
                var preferred = [defaultUrl, lastUrl, calendars[0].url];
                var select = row.find('select').empty();
                calendars.forEach(function(cal, index) {
                    $('<option>').val(index).text(cal.displayname).appendTo(select);
                });
                for (var i = 0; i < preferred.length; i++) {
                    var index = nextbridge_calendar_index(calendars, preferred[i]);
                    if (index >= 0) {
                        select.val(index);
                        break;
                    }
                }
                var showColor = function() {
                    var cal = calendars[select.val()];
                    var color = cal && /^#[0-9a-fA-F]{3,8}$/.test(cal.color || '') ? cal.color : 'transparent';
                    row.find('.nextbridge-itip-calendar-color').css('background-color', color);
                };
                select.on('change', showColor);
                showColor();
                row.show();
            });
        })
        .catch(function() {
            // Row stays hidden: the buttons ask for the calendar in a dialog
        });
}

/**
 * Find a calendar by URL (absolute or not, trailing slash or not).
 *
 * @param {Array} calendars - The calendars
 * @param {string|null} url - The URL looked for
 * @returns {number} Its index, or -1
 */
function nextbridge_calendar_index(calendars, url) {
    if (!url) {
        return -1;
    }
    var norm = function(u) {
        try {
            u = decodeURIComponent(new URL(u, window.location.href).pathname);
        } catch (e) {
            // Keep as it is
        }
        return u.replace(/\/+$/, '');
    };
    var wanted = norm(url);
    for (var i = 0; i < calendars.length; i++) {
        if (norm(calendars[i].url) === wanted) {
            return i;
        }
    }
    return -1;
}

/**
 * Ask Nextcloud's CalDAV server for the user's default calendar
 * (schedule-default-calendar-URL of the scheduling inbox, a sibling of the calendars).
 *
 * @param {string} calendarUrl - URL of any of the user's calendars
 * @returns {Promise<string|null>} The default calendar's URL, or null
 */
function nextbridge_default_calendar(calendarUrl) {
    var win = nextbridge_nextcloud_window();
    if (!win || !window.fetch || !calendarUrl) {
        return Promise.resolve(null);
    }

    var inbox = calendarUrl.replace(/\/+$/, '').replace(/[^\/]+$/, '') + 'inbox/';

    return nextbridge_dav('PROPFIND', inbox, { 'Content-Type': 'application/xml; charset=utf-8', 'Depth': '0' },
        '<?xml version="1.0" encoding="utf-8"?>' +
        '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
        '<d:prop><c:schedule-default-calendar-URL/></d:prop></d:propfind>')
        .then(function(response) {
            return response.ok ? response.text() : '';
        })
        .then(function(text) {
            if (!text) {
                return null;
            }
            var doc = new DOMParser().parseFromString(text, 'application/xml');
            var prop = doc.getElementsByTagNameNS('urn:ietf:params:xml:ns:caldav', 'schedule-default-calendar-URL')[0];
            var href = prop ? prop.getElementsByTagNameNS('DAV:', 'href')[0] : null;
            return href && href.textContent ? href.textContent.trim() : null;
        })
        .catch(function() {
            return null;
        });
}

/**
 * Send a request to Nextcloud's WebDAV server, as the logged-in Nextcloud user
 * (session cookie plus the page's CSRF token, like Nextcloud's own apps).
 *
 * @param {string} method - HTTP method
 * @param {string} url - URL on the Nextcloud server
 * @param {Object} headers - Request headers
 * @param {string} [body] - Request body
 * @returns {Promise<Response>}
 */
function nextbridge_dav(method, url, headers, body) {
    var win = nextbridge_nextcloud_window();
    try {
        var nc = win.parent;
        var token = (nc.OC && nc.OC.requestToken) || nc.document.head.getAttribute('data-requesttoken');
        if (token) {
            headers.requesttoken = token;
        }
    } catch (e) {
        // No token: Nextcloud likely refuses the request, and the caller falls back
    }

    return window.fetch(url, { method: method, credentials: 'include', headers: headers, body: body });
}

/**
 * Look for an event by UID in the user's calendars.
 *
 * @param {string} uid - The event's UID
 * @returns {Promise<Object|null>} {href, etag} of the first match, or null
 */
function nextbridge_caldav_find(uid) {
    var xmlUid = uid.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    var body = '<?xml version="1.0" encoding="utf-8"?>' +
        '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
        '<d:prop><d:getetag/></d:prop>' +
        '<c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT">' +
        '<c:prop-filter name="UID"><c:text-match collation="i;octet">' + xmlUid + '</c:text-match></c:prop-filter>' +
        '</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>';

    return Promise.all(nextbridge_itip_calendars.map(function(cal) {
        return nextbridge_dav('REPORT', cal.url, { 'Content-Type': 'application/xml; charset=utf-8', 'Depth': '1' }, body)
            .then(function(response) {
                if (!response.ok) {
                    throw new Error('REPORT ' + response.status);
                }
                return response.text();
            })
            .then(function(text) {
                var doc = new DOMParser().parseFromString(text, 'application/xml');
                var responses = doc.getElementsByTagNameNS('DAV:', 'response');
                for (var i = 0; i < responses.length; i++) {
                    var href = responses[i].getElementsByTagNameNS('DAV:', 'href')[0];
                    var etag = responses[i].getElementsByTagNameNS('DAV:', 'getetag')[0];
                    if (href && /\.ics$/i.test(href.textContent.trim())) {
                        return { href: href.textContent.trim(), etag: etag ? etag.textContent.trim() : null };
                    }
                }
                return null;
            });
    })).then(function(found) {
        for (var i = 0; i < found.length; i++) {
            if (found[i]) {
                return found[i];
            }
        }
        return null;
    });
}

/**
 * Answer an invitation through Nextcloud's CalDAV server.
 *
 * The event is saved with the user's answer (declined ones too, as Nextcloud Mail does), and
 * Nextcloud's scheduling sends its own reply to the organizer. Nextcloud notes the result on
 * the organizer (SCHEDULE-STATUS); when it sent nothing (an address Nextcloud does not know
 * as the user's, for instance), NextBridge sends the reply itself.
 *
 * @param {string} status - ACCEPTED, TENTATIVE or DECLINED
 * @param {string} ics - The invitation
 * @param {string} partId - MIME part ID of the invitation
 */
function nextbridge_itip_respond_caldav(status, ics, partId) {
    // With a note NextBridge answers (Nextcloud's reply has no room for it), and Nextcloud is told not to
    var note = nextbridge_itip_note();
    var body = nextbridge_ics_set_partstat(ics, status, rcmail.env.nextbridge_emails || [])
        .replace(/\r?\n[ \t]/g, '')
        .replace(/^METHOD:.*(\r?\n|$)/im, '');
    if (!note) {
        // Reply even when the answer is the same as before (an updated invitation; RFC 6638)
        body = body.replace(/^ORGANIZER(?![^:\r\n]*SCHEDULE-FORCE-SEND)([;:])/gim, 'ORGANIZER;SCHEDULE-FORCE-SEND=REPLY$1');
    }
    var event = nextbridge_ics_parse(body);
    var uidProp = event ? event.get('UID') : null;
    var select = nextbridge_itip_banner ? nextbridge_itip_banner.find('.nextbridge-itip-calendar select') : $();
    var chosen = nextbridge_itip_calendars[select.val()] || nextbridge_itip_calendars[0];
    if (!uidProp || !uidProp.value) {
        rcmail.display_message(rcmail.gettext('nextbridge.eventadderror').replace('$error', 'UID'), 'error');
        return;
    }
    var uid = uidProp.value.trim();

    var lock = rcmail.set_busy(true, 'sendingmessage');
    var target;
    var existed = false;

    nextbridge_caldav_find(uid)
        .then(function(found) {
            var headers = { 'Content-Type': 'text/calendar; charset=utf-8' };
            if (note) {
                headers['Schedule-Reply'] = 'F';
            }
            if (found) {
                existed = true;
                target = found.href;
                if (found.etag) {
                    headers['If-Match'] = found.etag;
                }
            } else {
                var name = (window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID()
                    : Date.now() + '-' + Math.random().toString(36).slice(2)) + '.ics';
                target = chosen.url.replace(/\/*$/, '/') + name;
                headers['If-None-Match'] = '*';
            }
            return nextbridge_dav('PUT', target, headers, body);
        })
        .then(function(response) {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
            if (status !== 'DECLINED') {
                nextbridge_last_calendar(chosen.url);
            }
            // Same notices as the bridge gives (a newly declined event is not announced as added)
            if (existed || status !== 'DECLINED') {
                rcmail.display_message(rcmail.gettext(existed ? 'nextbridge.eventupdated' : 'nextbridge.eventadded'), 'confirmation');
            }
            if (note) {
                return '';
            }
            // Did Nextcloud send the reply? It notes the result on the organizer.
            return nextbridge_dav('GET', target, {}).then(function(r) {
                return r.ok ? r.text() : '';
            });
        })
        .then(function(saved) {
            var stored = saved ? nextbridge_ics_parse(saved) : null;
            var organizer = stored ? stored.get('ORGANIZER') : null;
            var scheduleStatus = organizer ? String(organizer.params['SCHEDULE-STATUS'] || '') : '';

            nextbridge_itip_state.calendar = true;
            if (/^1\./.test(scheduleStatus)) {
                rcmail.set_busy(false, null, lock);
                nextbridge_itip_state.status = status;
                nextbridge_itip_show_state();
                rcmail.display_message(rcmail.gettext('nextbridge.itipreplysent'), 'confirmation');
                rcmail.http_post('plugin.nextbridge-itip-mark', {
                    _uid: rcmail.env.uid,
                    _mbox: rcmail.env.mailbox,
                    _status: status.toLowerCase()
                });
                return;
            }

            // Nextcloud sent nothing (or a note goes along): send the reply through Roundcube
            nextbridge_itip_show_state();
            rcmail.http_post('plugin.nextbridge-itip-reply', {
                _uid: rcmail.env.uid,
                _mbox: rcmail.env.mailbox,
                _part: partId,
                _status: status.toLowerCase(),
                _calendar: 1,
                _note: note
            }, lock);
        })
        .catch(function(error) {
            rcmail.set_busy(false, null, lock);
            var errorMessage = error && error.message ? error.message : String(error);
            rcmail.display_message(rcmail.gettext('nextbridge.eventadderror').replace('$error', errorMessage), 'error');
        });
}

/**
 * Put the event into the calendar chosen in the banner, or let the user pick one in a dialog.
 *
 * @param {string} ics - The calendar text
 * @param {Function} [onSaved] - Called after the event was saved
 */
function nextbridge_itip_to_calendar(ics, onSaved) {
    var select = nextbridge_itip_banner ? nextbridge_itip_banner.find('.nextbridge-itip-calendar:visible select') : $();
    var chosen = select.length ? nextbridge_itip_calendars[select.val()] : null;
    if (chosen) {
        nextbridge_last_calendar(chosen.url);
        nextbridge_save_to_calendar(chosen.url, ics, onSaved);
        return;
    }

    var bridge = nextbridge_get_bridge();
    if (!bridge) {
        rcmail.display_message(rcmail.gettext('nextbridge.bridgeunavailable'), 'error');
        return;
    }

    var lock = rcmail.set_busy(true, 'loading');
    bridge.getCalendars()
        .then(function(calendars) {
            rcmail.set_busy(false, null, lock);
            if (!calendars || !calendars.length) {
                rcmail.display_message(rcmail.gettext('nextbridge.nocalendars'), 'error');
                return;
            }
            nextbridge_show_calendar_picker(calendars, ics, onSaved);
        })
        .catch(function(error) {
            rcmail.set_busy(false, null, lock);
            var errorMessage = error && error.message ? error.message : String(error);
            rcmail.display_message(rcmail.gettext('nextbridge.calendarerror').replace('$error', errorMessage), 'error');
        });
}

/**
 * Show in the banner what was done with the invitation (answer, calendar).
 */
function nextbridge_itip_show_state() {
    if (!nextbridge_itip_banner) {
        return;
    }
    var status = nextbridge_itip_state.status;
    var answered = /^(ACCEPTED|TENTATIVE|DECLINED)$/.test(status || '');

    // On top of the banner: what the user already did with it
    var box = nextbridge_itip_banner.find('.nextbridge-itip-status').empty();
    if (answered) {
        $('<span class="nextbridge-itip-answer">')
            .addClass('nextbridge-itip-answer-' + status.toLowerCase())
            .text(rcmail.gettext('nextbridge.itipanswered' + status.toLowerCase()))
            .appendTo(box);
    }
    if (nextbridge_itip_state.calendar && status !== 'DECLINED') {
        $('<span class="nextbridge-itip-saved">').text(rcmail.gettext('nextbridge.itipincalendar')).appendTo(box);
    }

    nextbridge_itip_banner
        .removeClass('nextbridge-itip-is-accepted nextbridge-itip-is-tentative nextbridge-itip-is-declined')
        .addClass(answered ? 'nextbridge-itip-is-' + status.toLowerCase() : '');
    nextbridge_itip_banner.find('.nextbridge-itip-change').toggle(answered);
    // Already in a calendar: another choice would only put a second copy elsewhere
    nextbridge_itip_banner.toggleClass('nextbridge-itip-saved-in-calendar', !!nextbridge_itip_state.calendar);

    nextbridge_itip_banner.find('.nextbridge-itip-buttons button[data-status]').each(function() {
        var active = $(this).attr('data-status') === status;
        $(this).toggleClass('active', active).attr('aria-pressed', active ? 'true' : 'false');
    });
    if (nextbridge_itip_state.calendar) {
        nextbridge_itip_banner.find('.nextbridge-itip-add').text(rcmail.gettext('nextbridge.itipupdatecalendar'));
    }
}

/**
 * Set the user's PARTSTAT in every VEVENT of a calendar text (and drop RSVP).
 *
 * @param {string} ics - The calendar text
 * @param {string} status - The new participation status
 * @param {Array} emails - The user's addresses (lowercase)
 * @returns {string}
 */
function nextbridge_ics_set_partstat(ics, status, emails) {
    var inEvent = false;
    var depth = 0;

    return ics.replace(/\r?\n[ \t]/g, '').split(/\r?\n/).map(function(line) {
        var prop = nextbridge_ics_line(line);
        if (!prop) {
            return line;
        }
        if (!inEvent) {
            if (prop.name === 'BEGIN' && prop.value.trim().toUpperCase() === 'VEVENT') {
                inEvent = true;
                depth = 0;
            }
            return line;
        }
        if (prop.name === 'BEGIN') {
            depth++;
        } else if (prop.name === 'END') {
            if (depth === 0) {
                inEvent = false;
            } else {
                depth--;
            }
        } else if (depth === 0 && prop.name === 'ATTENDEE' && emails.indexOf(nextbridge_ics_mailto(prop.value)) >= 0) {
            var params = prop.rawParams.filter(function(p) {
                return !/^(PARTSTAT|RSVP)=/i.test(p);
            });
            params.push('PARTSTAT=' + status);
            return 'ATTENDEE;' + params.join(';') + ':' + prop.value;
        }
        return line;
    }).join('\r\n');
}

/**
 * Parse the METHOD and the first VEVENT of a calendar text (properties of VALARM etc. skipped).
 *
 * @param {string} text - The calendar text
 * @returns {Object|null} {method, props, get(name), all(name)}
 */
function nextbridge_ics_parse(text) {
    var lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
    var method = '';
    var props = null;
    var depth = 0;

    for (var i = 0; i < lines.length; i++) {
        var prop = nextbridge_ics_line(lines[i]);
        if (!prop) {
            continue;
        }
        if (props === null) {
            if (prop.name === 'METHOD') {
                method = prop.value.trim().toUpperCase();
            } else if (prop.name === 'BEGIN' && prop.value.trim().toUpperCase() === 'VEVENT') {
                props = [];
            }
            continue;
        }
        if (prop.name === 'BEGIN') {
            depth++;
        } else if (prop.name === 'END') {
            if (depth === 0) {
                break;
            }
            depth--;
        } else if (depth === 0) {
            props.push(prop);
        }
    }

    if (props === null) {
        return null;
    }

    return {
        method: method || 'PUBLISH',
        props: props,
        get: function(name) {
            for (var j = 0; j < props.length; j++) {
                if (props[j].name === name) {
                    return props[j];
                }
            }
            return null;
        },
        all: function(name) {
            return props.filter(function(p) { return p.name === name; });
        }
    };
}

/**
 * Split an unfolded content line into name, parameters and value.
 * The value starts at the first colon outside double quotes.
 *
 * @param {string} line - The content line
 * @returns {Object|null} {name, params (by upper-case name), rawParams, value}
 */
function nextbridge_ics_line(line) {
    var inQuotes = false;
    for (var i = 0; i < line.length; i++) {
        var c = line.charAt(i);
        if (c === '"') {
            inQuotes = !inQuotes;
        } else if (c === ':' && !inQuotes) {
            var parts = [];
            var current = '';
            var quoted = false;
            var head = line.substring(0, i);
            for (var j = 0; j < head.length; j++) {
                var h = head.charAt(j);
                if (h === '"') {
                    quoted = !quoted;
                }
                if (h === ';' && !quoted) {
                    parts.push(current);
                    current = '';
                } else {
                    current += h;
                }
            }
            parts.push(current);

            var name = parts.shift().toUpperCase();
            var params = {};
            parts.forEach(function(p) {
                var eq = p.indexOf('=');
                if (eq > 0) {
                    params[p.substring(0, eq).toUpperCase()] = p.substring(eq + 1).replace(/^"|"$/g, '');
                }
            });
            return { name: name, params: params, rawParams: parts, value: line.substring(i + 1) };
        }
    }
    return null;
}

/**
 * Unescape a TEXT value.
 *
 * @param {string} value - Escaped text
 * @returns {string}
 */
function nextbridge_ics_unescape(value) {
    return value.replace(/\\([\\;,nN])/g, function(m, c) {
        return c === 'n' || c === 'N' ? '\n' : c;
    });
}

/**
 * Email address of a CAL-ADDRESS (mailto:...), lowercase.
 *
 * @param {string} value - The property value
 * @returns {string}
 */
function nextbridge_ics_mailto(value) {
    return value.trim().replace(/^mailto:/i, '').toLowerCase();
}

/**
 * Read a DATE or DATE-TIME property (UTC, with TZID, or floating).
 *
 * @param {Object|null} prop - The property
 * @returns {Object|null} {date, allDay, tzid (set when the zone is unknown to the browser)}
 */
function nextbridge_ics_date(prop) {
    if (!prop) {
        return null;
    }
    var m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(prop.value.trim());
    if (!m) {
        return null;
    }
    var y = +m[1];
    var mo = +m[2] - 1;
    var d = +m[3];
    if (!m[4]) {
        return { date: new Date(y, mo, d), allDay: true };
    }
    var h = +m[4];
    var mi = +m[5];
    var s = +(m[6] || 0);
    if (m[7]) {
        return { date: new Date(Date.UTC(y, mo, d, h, mi, s)), allDay: false };
    }

    var tzid = prop.params.TZID ? prop.params.TZID.replace(/^\//, '') : '';
    if (tzid) {
        // Wall time in tzid -> instant: subtract the zone's offset at that time (twice, for DST edges)
        var wall = Date.UTC(y, mo, d, h, mi, s);
        var offset = nextbridge_tz_offset(wall, tzid);
        if (offset !== null) {
            var time = wall - offset;
            var offset2 = nextbridge_tz_offset(time, tzid);
            if (offset2 !== null && offset2 !== offset) {
                time = wall - offset2;
            }
            return { date: new Date(time), allDay: false };
        }
        // Zone unknown to the browser (e.g. Windows names): show the time as written, with the zone
        return { date: new Date(y, mo, d, h, mi, s), allDay: false, tzid: tzid };
    }

    return { date: new Date(y, mo, d, h, mi, s), allDay: false };
}

/**
 * Offset of a time zone from UTC at a given time.
 *
 * @param {number} timestamp - Milliseconds since the epoch
 * @param {string} tzid - IANA zone name
 * @returns {number|null} Offset in milliseconds, null if the browser doesn't know the zone
 */
function nextbridge_tz_offset(timestamp, tzid) {
    try {
        var parts = {};
        new Intl.DateTimeFormat('en-US', {
            timeZone: tzid,
            hourCycle: 'h23',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        }).formatToParts(new Date(timestamp)).forEach(function(p) {
            parts[p.type] = p.value;
        });
        var asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
        return asUtc - timestamp;
    } catch (e) {
        return null;
    }
}

/**
 * Human-readable time of an event, in the browser's time zone and Roundcube's language.
 *
 * @param {Object} event - Parsed VEVENT
 * @returns {string}
 */
function nextbridge_itip_when(event) {
    var start = nextbridge_ics_date(event.get('DTSTART'));
    if (!start) {
        return '';
    }
    var end = nextbridge_ics_date(event.get('DTEND'));
    var lang = document.documentElement.lang || undefined;
    var dateFormat;
    var timeFormat;
    try {
        dateFormat = new Intl.DateTimeFormat(lang, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
        timeFormat = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' });
    } catch (e) {
        dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
        timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
    }

    if (start.allDay) {
        var text = dateFormat.format(start.date);
        if (end && end.allDay) {
            // DTEND of an all-day event is the day after
            var last = new Date(end.date.getTime());
            last.setDate(last.getDate() - 1);
            if (last > start.date) {
                text += ' – ' + dateFormat.format(last);
            }
        }
        return text + ' (' + rcmail.gettext('nextbridge.itipallday') + ')';
    }

    var result = dateFormat.format(start.date) + ', ' + timeFormat.format(start.date);
    if (end && !end.allDay) {
        result += ' – ' + (start.date.toDateString() === end.date.toDateString()
            ? timeFormat.format(end.date)
            : dateFormat.format(end.date) + ', ' + timeFormat.format(end.date));
    }
    if (start.tzid) {
        result += ' (' + start.tzid + ')';
    }
    return result;
}

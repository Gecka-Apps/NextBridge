<?php

/**
 * NextBridge Engine - Nextcloud integration for Roundcube
 *
 * Operations are handled by the Nextcloud bridge via postMessage API.
 * This class only provides UI integration (buttons, scripts).
 *
 * @author Laurent Dinclaux <laurent@gecka.nc>
 * @copyright 2026 Gecka
 * @license AGPL-3.0-or-later
 */

/**
 * NextBridge Engine class.
 *
 * Handles UI integration for Nextcloud features in Roundcube.
 * Operations are handled by the Nextcloud bridge via postMessage API.
 */
class nextbridge_engine
{
    /**
     * IMAP keywords that remember the answer to an invitation, by status.
     *
     * @var array<string, string>
     */
    public const ITIP_STATUS_FLAGS = [
        'ACCEPTED'  => '$NBACCEPTED',
        'TENTATIVE' => '$NBTENTATIVE',
        'DECLINED'  => '$NBDECLINED',
    ];

    /**
     * IMAP keyword that remembers that the event was put into a Nextcloud calendar.
     *
     * @var string
     */
    public const ITIP_CALENDAR_FLAG = '$NBINCALENDAR';

    /**
     * Plugin instance.
     *
     * @var nextbridge
     */
    private $plugin;

    /**
     * Constructor.
     *
     * @param nextbridge $plugin The NextBridge plugin instance.
     */
    public function __construct(nextbridge $plugin)
    {
        $this->plugin = $plugin;
    }

    /**
     * Initialize user interface elements.
     *
     * Adds buttons, scripts, and styles for Nextcloud integration.
     *
     * @param nextbridge $plugin The NextBridge plugin instance.
     *
     * @return void
     */
    public function ui(nextbridge $plugin): void
    {
        $plugin->add_texts('localization/');

        $includeScript = false;

        if ($plugin->rc->task == 'mail') {
            if ($plugin->rc->action == 'compose') {
                $includeScript = true;
            } elseif ($plugin->rc->action == '' || $plugin->rc->action == 'index') {
                // Main view with the message list: drag & drop fix inside Nextcloud
                $includeScript = true;
            } elseif (in_array($plugin->rc->action, array('show', 'preview', 'get'))) {
                $includeScript = true;

                if ($plugin->rc->action == 'get') {
                    // Add "Save as" button into attachment toolbar (attachment preview page)
                    $plugin->add_button(array(
                        'id'         => 'nextbridge-saveas',
                        'name'       => 'nextbridge-saveas',
                        'type'       => 'link',
                        'onclick'    => 'nextbridge_save_attachment(); return false;',
                        'class'      => 'button buttonPas nextbridge-saveas',
                        'classact'   => 'button nextbridge-saveas',
                        'label'      => 'nextbridge.save',
                        'title'      => 'nextbridge.saveto',
                    ), 'toolbar');
                } else {
                    // Add "Save to cloud" button into attachment context menu
                    $plugin->add_button(array(
                        'id'         => 'nextbridge-attachmenusaveas',
                        'name'       => 'nextbridge-attachmenusaveas',
                        'type'       => 'link',
                        'wrapper'    => 'li',
                        'onclick'    => 'nextbridge_save_attachment(this); return false;',
                        'class'      => 'icon active nextbridge-saveas',
                        'classact'   => 'icon active nextbridge-saveas',
                        'innerclass' => 'icon active nextbridge-saveas',
                        'label'      => 'nextbridge.saveto',
                    ), 'attachmentmenu');

                    // Add "Add to calendar" button into attachment context menu (for .ics files)
                    // Hidden by default, shown by JS when attachment is a calendar file
                    $plugin->add_button(array(
                        'id'         => 'nextbridge-addtocalendar',
                        'name'       => 'nextbridge-addtocalendar',
                        'type'       => 'link',
                        'wrapper'    => 'li style="display:none"',
                        'onclick'    => 'nextbridge_add_to_calendar(this); return false;',
                        'class'      => 'icon nextbridge-calendar',
                        'classact'   => 'icon active nextbridge-calendar',
                        'innerclass' => 'icon nextbridge-calendar',
                        'label'      => 'nextbridge.addtocalendar',
                    ), 'attachmentmenu');

                    // Answers to invitations: let Nextcloud's calendar server send them (its own reply mail)
                    $plugin->rc->output->set_env(
                        'nextbridge_nextcloud_reply',
                        (bool) $plugin->rc->config->get('nextbridge_itip_nextcloud_reply', false)
                    );

                    // The user's addresses: the invitation banner finds the user among the attendees
                    $plugin->rc->output->set_env('nextbridge_emails', array_map(function ($identity) {
                        return strtolower($identity['email']);
                    }, $plugin->rc->user->list_emails()));
                }
            }

            // Add labels for JS
            $plugin->add_label(
                'save',
                'cancel',
                'saveto',
                'saveall',
                'fromcloud',
                'attaching',
                'sharelink',
                'linkinserted',
                'addtocalendar',
                'eventadded',
                'eventupdated',
                'selectcalendar',
                'bridgeunavailable',
                'attachmenterror',
                'uploadfailed',
                'noattachments',
                'downloaderror',
                'attachmentssaved',
                'saveallerror',
                'attachmentsaved',
                'saveerror',
                'notcalendarfile',
                'nocalendars',
                'calendarerror',
                'eventadderror',
                'sharelinkerror',
                'itipinvitation',
                'itipevent',
                'itipcancelled',
                'itipreply',
                'itipyourreply',
                'itipnote',
                'itipreplyother',
                'itipaccept',
                'itiptentative',
                'itipdecline',
                'itipupdatecalendar',
                'itiporganizer',
                'itiprepeats',
                'itipallday',
                'itipcalendar',
                'itipchangeanswer',
                'itipansweredaccepted',
                'itipansweredtentative',
                'itipanswereddeclined',
                'itipincalendar',
                'itipreplyaccepted',
                'itipreplytentative',
                'itipreplydeclined',
                'itipreplysent',
                'itipreplyerror'
            );
        }

        // Include CSS
        $plugin->include_stylesheet($plugin->local_skin_path() . '/style.css');

        // Include JS
        if ($includeScript) {
            $plugin->include_script('nextbridge.js');
        }
    }

    /**
     * Answer a calendar invitation: send a METHOD:REPLY to its organizer.
     *
     * The reply is sent from the identity that was invited (or the default identity),
     * as text plus a text/calendar part (method=REPLY), through Roundcube's SMTP.
     *
     * @param string $uid    Message UID.
     * @param string $mbox   Folder of the message.
     * @param string $part   MIME part ID of the invitation.
     * @param string $status ACCEPTED, TENTATIVE or DECLINED.
     * @param string $note   A note for the organizer (in the text and as COMMENT), or ''.
     *
     * @return string|null Null when sent, otherwise the label of the error.
     */
    public function sendItipReply(string $uid, string $mbox, string $part, string $status, string $note = ''): ?string
    {
        $rc = $this->plugin->rc;

        if ($uid === '' || $mbox === '' || $part === '' || !in_array($status, nextbridge_itip::STATUSES, true)) {
            return 'itipreplyerror';
        }

        $rc->get_storage()->set_folder($mbox);
        $message = new rcube_message($uid, $mbox);
        if (empty($message->headers)) {
            return 'itipreplyerror';
        }

        $ics = $message->get_part_body($part);
        if (!is_string($ics) || $ics === '') {
            return 'itipreplyerror';
        }

        $identities = $rc->user->list_emails();
        $default = $identities[0] ?? ['email' => '', 'name' => ''];
        $emails = array_map(function ($identity) {
            return $identity['email'];
        }, $identities);

        $note = trim(str_replace(["\r\n", "\r"], "\n", $note));
        $reply = nextbridge_itip::buildReply($ics, $status, $emails, $default['email'], (string) $default['name'], $note);
        if ($reply === null) {
            return 'itipreplyerror';
        }

        $from = $default;
        foreach ($identities as $identity) {
            if (strtolower($identity['email']) === $reply['attendee']) {
                $from = $identity;
                break;
            }
        }

        $key = strtolower($status);
        $title = $reply['summary'] !== '' ? $reply['summary'] : '-';
        $subject = $this->plugin->gettext(['name' => 'itipsubject' . $key, 'vars' => ['title' => $title]]);
        $body = $this->plugin->gettext([
            'name' => 'itipbody' . $key,
            'vars' => ['name' => $from['name'] !== '' ? $from['name'] : $from['email'], 'title' => $title],
        ]);

        if ($note !== '') {
            $body .= "\n\n" . $this->plugin->gettext('itipnoteheading') . "\n" . $note;
        }

        $mime = new Mail_mime([
            'eol'           => "\r\n",
            'head_charset'  => RCUBE_CHARSET,
            'text_charset'  => RCUBE_CHARSET,
            'head_encoding' => 'quoted-printable',
            'text_encoding' => 'quoted-printable',
        ]);
        $mime->setTXTBody($body);
        $mime->setCalendarBody($reply['ics'], false, false, 'REPLY');
        $mime->headers([
            'Date'       => $rc->user_date(),
            'From'       => format_email_recipient($from['email'], $from['name']),
            'To'         => format_email_recipient($reply['organizer'], $reply['organizer_name']),
            'Subject'    => $subject,
            'Message-ID' => $rc->gen_message_id($from['email']),
            'X-Sender'   => $from['email'],
        ]);

        $smtpError = null;
        if (!$rc->deliver_message($mime, $from['email'], $reply['organizer'], $smtpError)) {
            rcube::raise_error([
                'code'    => 500,
                'message' => 'NextBridge: could not send the reply to ' . $reply['organizer'],
            ], true, false);

            return 'itipreplyerror';
        }

        return null;
    }

    /**
     * Remember on a message what was done with its invitation, as IMAP keywords
     * (they travel with the message: other devices, replication, backups).
     *
     * @param string      $uid      Message UID.
     * @param string      $mbox     Folder of the message.
     * @param string|null $status   ACCEPTED, TENTATIVE or DECLINED; null keeps the answer.
     * @param boolean     $calendar Whether the event was put into the calendar.
     *
     * @return void
     */
    public function markItip(string $uid, string $mbox, ?string $status, bool $calendar): void
    {
        if ($uid === '' || $mbox === '' || !preg_match('/^\d+$/', $uid)) {
            return;
        }

        $storage = $this->plugin->rc->get_storage();
        if ($status !== null && isset(self::ITIP_STATUS_FLAGS[$status])) {
            foreach (self::ITIP_STATUS_FLAGS as $value => $flag) {
                $storage->set_flag($uid, ($value === $status ? '' : 'UN') . $flag, $mbox);
            }
        }
        if ($calendar) {
            $storage->set_flag($uid, self::ITIP_CALENDAR_FLAG, $mbox);
        }
    }
}

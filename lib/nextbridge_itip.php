<?php

/**
 * NextBridge iTIP helper - reads calendar invitations and builds replies (RFC 5545 / RFC 5546).
 *
 * Only what the invitation banner needs: the first VEVENT of an iCalendar text,
 * and a METHOD:REPLY with the user's participation status for the organizer.
 *
 * @author Laurent Dinclaux <laurent@gecka.nc>
 * @copyright 2026 Gecka
 * @license AGPL-3.0-or-later
 */

/**
 * iTIP helper class.
 *
 * Static, without Roundcube dependencies, so it can be tested on its own.
 */
class nextbridge_itip
{
    /**
     * Participation states a user can answer with.
     *
     * @var string[]
     */
    public const STATUSES = ['ACCEPTED', 'TENTATIVE', 'DECLINED'];

    /**
     * Parse the first VEVENT of an iCalendar text.
     *
     * Properties of nested components (VALARM) are skipped.
     *
     * @param string $ics The iCalendar text.
     *
     * @return array|null ['method' => string, 'props' => list of ['name', 'params', 'value', 'raw']],
     *                    or null if there is no VEVENT.
     */
    public static function parse(string $ics): ?array
    {
        $lines = preg_split("/\r?\n/", self::unfold($ics));
        $method = '';
        $props = null;
        $depth = 0;

        foreach ($lines as $line) {
            $prop = self::splitLine($line);
            if ($prop === null) {
                continue;
            }

            if ($props === null) {
                if ($prop['name'] === 'METHOD') {
                    $method = strtoupper(trim($prop['value']));
                } elseif ($prop['name'] === 'BEGIN' && strtoupper(trim($prop['value'])) === 'VEVENT') {
                    $props = [];
                }
                continue;
            }

            if ($prop['name'] === 'BEGIN') {
                $depth++;
            } elseif ($prop['name'] === 'END') {
                if ($depth === 0) {
                    break;
                }
                $depth--;
            } elseif ($depth === 0) {
                $props[] = $prop;
            }
        }

        if ($props === null) {
            return null;
        }

        return ['method' => $method, 'props' => $props];
    }

    /**
     * Build a METHOD:REPLY for an invitation (METHOD:REQUEST).
     *
     * The reply carries UID, SEQUENCE, RECURRENCE-ID, SUMMARY, ORGANIZER and one ATTENDEE:
     * the user's address as invited (first match of $emails), or the default identity
     * if the user was invited through a list.
     *
     * @param string   $ics          The invitation.
     * @param string   $status       ACCEPTED, TENTATIVE or DECLINED.
     * @param string[] $emails       The user's addresses.
     * @param string   $defaultEmail Address to answer with if none of $emails is invited.
     * @param string   $defaultName  Name for that address.
     * @param string   $comment      A note for the organizer (COMMENT), or ''.
     *
     * @return array|null ['ics', 'organizer', 'organizer_name', 'attendee', 'summary'],
     *                    or null if this is no invitation the user can answer.
     */
    public static function buildReply(
        string $ics,
        string $status,
        array $emails,
        string $defaultEmail,
        string $defaultName,
        string $comment = ''
    ): ?array {
        $status = strtoupper($status);
        if (!in_array($status, self::STATUSES, true)) {
            return null;
        }

        $event = self::parse($ics);
        if ($event === null || $event['method'] !== 'REQUEST') {
            return null;
        }

        $emails = array_map('strtolower', $emails);
        $keep = [];
        $organizer = '';
        $organizerName = '';
        $attendee = null;
        $attendeeName = '';
        $summary = '';

        foreach ($event['props'] as $prop) {
            switch ($prop['name']) {
                case 'UID':
                case 'SEQUENCE':
                case 'RECURRENCE-ID':
                case 'DTSTART':
                case 'DTEND':
                case 'DURATION':
                case 'LOCATION':
                case 'X-MICROSOFT-CDO-OWNERAPPTID':
                    // What Outlook and Google send back too: Exchange matches the reply more reliably
                    $keep[] = $prop['raw'];
                    break;
                case 'SUMMARY':
                    $summary = self::unescape($prop['value']);
                    $keep[] = $prop['raw'];
                    break;
                case 'ORGANIZER':
                    $organizer = self::mailto($prop['value']);
                    $organizerName = (string) self::param($prop['params'], 'CN');
                    $keep[] = $prop['raw'];
                    break;
                case 'ATTENDEE':
                    if ($attendee === null && in_array(self::mailto($prop['value']), $emails, true)) {
                        $attendee = self::mailto($prop['value']);
                        $attendeeName = (string) self::param($prop['params'], 'CN');
                    }
                    break;
            }
        }

        if (!filter_var($organizer, FILTER_VALIDATE_EMAIL) || in_array($organizer, $emails, true)) {
            return null;
        }

        if ($attendee === null) {
            $attendee = strtolower($defaultEmail);
            $attendeeName = $defaultName;
        }
        if (!filter_var($attendee, FILTER_VALIDATE_EMAIL)) {
            return null;
        }

        $attendeeLine = 'ATTENDEE;PARTSTAT=' . $status
            . ($attendeeName !== '' ? ';CN=' . self::quoteParam($attendeeName) : '')
            . ':mailto:' . $attendee;

        $lines = array_merge(
            [
                'BEGIN:VCALENDAR',
                'VERSION:2.0',
                'PRODID:-//Gecka//NextBridge for Roundcube//EN',
                'METHOD:REPLY',
            ],
            self::timezones($ics),
            ['BEGIN:VEVENT'],
            $keep,
            [$attendeeLine],
            trim($comment) !== '' ? ['COMMENT:' . self::escape(trim($comment))] : [],
            [
                'DTSTAMP:' . gmdate('Ymd\THis\Z'),
                'END:VEVENT',
                'END:VCALENDAR',
            ]
        );

        return [
            'ics'            => implode("\r\n", array_map([self::class, 'fold'], $lines)) . "\r\n",
            'organizer'      => $organizer,
            'organizer_name' => $organizerName,
            'attendee'       => $attendee,
            'summary'        => $summary,
        ];
    }

    /**
     * Escape a TEXT value (RFC 5545, 3.3.11).
     *
     * @param string $text The text.
     *
     * @return string
     */
    public static function escape(string $text): string
    {
        $text = str_replace(["\r\n", "\r"], "\n", $text);

        return str_replace(['\\', ';', ',', "\n"], ['\\\\', '\\;', '\\,', '\\n'], $text);
    }

    /**
     * The VTIMEZONE components of a calendar text, as unfolded lines (DTSTART;TZID=... refers to them).
     *
     * @param string $ics The calendar text.
     *
     * @return string[]
     */
    public static function timezones(string $ics): array
    {
        $result = [];
        $inZone = false;
        foreach (preg_split("/\r?\n/", self::unfold($ics)) as $line) {
            if (!$inZone && preg_match('/^BEGIN:VTIMEZONE\s*$/i', $line)) {
                $inZone = true;
            }
            if ($inZone) {
                $result[] = $line;
                if (preg_match('/^END:VTIMEZONE\s*$/i', $line)) {
                    $inZone = false;
                }
            }
        }

        return $inZone ? [] : $result;
    }

    /**
     * Undo line folding (RFC 5545 3.1).
     *
     * @param string $ics The iCalendar text.
     *
     * @return string
     */
    public static function unfold(string $ics): string
    {
        return preg_replace("/\r?\n[ \t]/", '', $ics);
    }

    /**
     * Fold a content line to at most 75 octets, without splitting UTF-8 characters.
     *
     * @param string $line The content line.
     *
     * @return string
     */
    public static function fold(string $line): string
    {
        $out = '';
        $limit = 75;
        while (strlen($line) > $limit) {
            $chunk = mb_strcut($line, 0, $limit, 'UTF-8');
            $out .= $chunk . "\r\n ";
            $line = substr($line, strlen($chunk));
            $limit = 74; // the leading space of a continuation line counts
        }

        return $out . $line;
    }

    /**
     * Split a content line into name, parameters and value.
     *
     * The value starts at the first colon outside double quotes (CN="Doe: Jane").
     *
     * @param string $line An unfolded content line.
     *
     * @return array|null ['name', 'params', 'value', 'raw'], or null if the line has no value.
     */
    public static function splitLine(string $line): ?array
    {
        $inQuotes = false;
        $length = strlen($line);
        for ($i = 0; $i < $length; $i++) {
            if ($line[$i] === '"') {
                $inQuotes = !$inQuotes;
            } elseif ($line[$i] === ':' && !$inQuotes) {
                $head = substr($line, 0, $i);
                $semicolon = strpos($head, ';');

                return [
                    'name'   => strtoupper($semicolon === false ? $head : substr($head, 0, $semicolon)),
                    'params' => $semicolon === false ? '' : substr($head, $semicolon + 1),
                    'value'  => substr($line, $i + 1),
                    'raw'    => $line,
                ];
            }
        }

        return null;
    }

    /**
     * Get one parameter value from a parameter string (PARTSTAT=ACCEPTED;CN="Doe, Jane").
     *
     * @param string $params The parameters of a content line.
     * @param string $key    Parameter name.
     *
     * @return string|null
     */
    public static function param(string $params, string $key): ?string
    {
        $parts = [];
        $current = '';
        $inQuotes = false;
        $length = strlen($params);
        for ($i = 0; $i < $length; $i++) {
            $char = $params[$i];
            if ($char === '"') {
                $inQuotes = !$inQuotes;
            }
            if ($char === ';' && !$inQuotes) {
                $parts[] = $current;
                $current = '';
            } else {
                $current .= $char;
            }
        }
        $parts[] = $current;

        foreach ($parts as $part) {
            $equals = strpos($part, '=');
            if ($equals !== false && strcasecmp(substr($part, 0, $equals), $key) === 0) {
                return trim(substr($part, $equals + 1), '"');
            }
        }

        return null;
    }

    /**
     * Email address of a CAL-ADDRESS value (mailto:jane@example.org), lowercased.
     *
     * @param string $value The property value.
     *
     * @return string
     */
    public static function mailto(string $value): string
    {
        return strtolower(preg_replace('/^mailto:/i', '', trim($value)));
    }

    /**
     * Unescape a TEXT value (RFC 5545 3.3.11).
     *
     * @param string $value The escaped text.
     *
     * @return string
     */
    public static function unescape(string $value): string
    {
        return preg_replace_callback('/\\\\([\\\\;,nN])/', function ($match) {
            return strtolower($match[1]) === 'n' ? "\n" : $match[1];
        }, $value);
    }

    /**
     * Make a text safe as a parameter value: no quotes or control characters, quoted when needed.
     *
     * @param string $value The text.
     *
     * @return string
     */
    public static function quoteParam(string $value): string
    {
        $value = preg_replace('/["\x00-\x1F\x7F]/', '', $value);

        return preg_match('/[;:,]/', $value) ? '"' . $value . '"' : $value;
    }
}

import type { CalendarClaim } from '@erp/contracts';

const dueDateFormat = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) => htmlEntities[character as keyof typeof htmlEntities],
  );
}

export function renderCalendarReminder(
  { dueDate, daysBefore, timezone }: Pick<CalendarClaim, 'dueDate' | 'daysBefore' | 'timezone'>,
  linkUrl: string,
) {
  const subject = 'Seri Mechan calendar reminder';
  // dueDate is already a company-local calendar date, not an instant to convert.
  const due = dueDateFormat.format(Date.parse(dueDate + 'T00:00:00Z'));
  const zoneLabel =
    timezone === 'Asia/Kuala_Lumpur'
      ? 'Malaysia time'
      : timezone === 'Asia/Dhaka'
        ? 'Bangladesh time'
        : timezone;
  const lead = daysBefore === 1 ? '1 day before' : String(daysBefore) + ' days before';
  const local = new URL(linkUrl).hostname === '127.0.0.1';
  const footer = local
    ? 'Open the link on the computer running your local Seri Mechan workspace.'
    : 'Sign in to Seri Mechan to view the item and its details.';
  const text = [
    'Seri Mechan Calendar',
    '',
    'You have a Calendar item coming up.',
    'Due ' + due + ' (' + zoneLabel + ').',
    'This reminder was scheduled ' + lead + ' the due date.',
    '',
    'Open Calendar item',
    linkUrl,
    '',
    footer,
  ].join('\r\n');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>Seri Mechan Calendar</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F6F9;color:#142033;font-family:Arial,Helvetica,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">Calendar item due on ${escapeHtml(due)}.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F4F6F9;">
    <tr>
      <td align="center" style="padding:28px 16px;">
        <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;border:1px solid #DCE3ED;border-radius:16px;background-color:#FFFFFF;border-collapse:separate;overflow:hidden;">
          <tr>
            <td style="padding:23px 24px;background-color:#12253B;border-radius:15px 15px 0 0;">
              <p style="margin:0;color:#FFFFFF;font-size:18px;font-weight:700;letter-spacing:1px;">Seri Mechan</p>
              <p style="margin:5px 0 0;color:#CFE0F4;font-size:13px;line-height:20px;">Accounting workspace</p>
            </td>
          </tr>
          <tr>
            <td style="padding:27px 24px 29px;">
              <h1 style="margin:0;color:#142033;font-size:27px;line-height:34px;font-weight:700;">Calendar reminder</h1>
              <p style="margin:10px 0 22px;color:#4B5D74;font-size:15px;line-height:24px;">You have a Calendar item coming up.</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#EFF5FF;border:1px solid #D2E2FB;border-radius:10px;">
                <tr>
                  <td style="padding:17px 18px;">
                    <p style="margin:0 0 6px;color:#245EAB;font-size:12px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;">Due date</p>
                    <p style="margin:0;color:#142033;font-size:21px;line-height:27px;font-weight:700;">${escapeHtml(due)}</p>
                    <p style="margin:7px 0 0;color:#4B5D74;font-size:13px;line-height:21px;">${escapeHtml(lead)} &middot; ${escapeHtml(zoneLabel)}</p>
                  </td>
                </tr>
              </table>
              <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:24px;">
                <tr>
                  <td bgcolor="#245EAB" style="border-radius:8px;mso-padding-alt:13px 19px;">
                    <a href="${escapeHtml(linkUrl)}" style="display:inline-block;padding:13px 19px;color:#FFFFFF;font-size:15px;line-height:21px;font-weight:700;text-decoration:none;mso-padding-alt:0;">Open Calendar item</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:15px 24px;border-top:1px solid #DCE3ED;border-radius:0 0 15px 15px;background-color:#F8FAFD;">
              <p style="margin:0;color:#4B5D74;font-size:12px;line-height:19px;">${escapeHtml(footer)}</p>
            </td>
          </tr>
        </table>
        <!--[if mso]></td></tr></table><![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
  return { subject, text, html };
}

export function captureCalendarEmail(
  { id, recipient }: Pick<CalendarClaim, 'id' | 'recipient'>,
  message: ReturnType<typeof renderCalendarReminder>,
) {
  const boundary = 'seri-mechan-calendar-' + id;
  return [
    'From: reminders@workspace.example.invalid',
    'To: ' + recipient,
    'Subject: ' + message.subject,
    'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' + boundary + '"',
    '',
    '--' + boundary,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    message.text,
    '--' + boundary,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    message.html.replaceAll('\n', '\r\n'),
    '--' + boundary + '--',
    '',
  ].join('\r\n');
}

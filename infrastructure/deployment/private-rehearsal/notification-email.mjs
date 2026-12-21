// Staging templates contain fixed copy, validated dates and a link to the appropriate
// sign-in screen. The destination address is never part of a job.
const titles = {
  note: 'Calendar reminder',
  task: 'Calendar reminder',
  bill: 'Billing reminder',
  payable: 'Billing reminder',
  trial: 'Trial expiry reminder',
  term: 'Subscription expiry reminder',
  renew: 'Subscription renewed',
  payment: 'Subscription payment recorded',
  terms: 'Subscription terms updated',
};
export function notification(site, job, now = Date.now()) {
  if (!['MY', 'BD'].includes(site) || !Object.hasOwn(titles, job.kind))
    throw Error('Unexpected notification');
  const my = site === 'MY',
    portal = my ? 'Malaysia' : 'Bangladesh',
    zone = my ? 'Asia/Kuala_Lumpur' : 'Asia/Dhaka';
  const calendar = ['task', 'note', 'bill', 'payable'].includes(job.kind);
  if (!my && !calendar) throw Error('No BD subscriber service');
  const url =
    (my ? 'https://my-staging.seritrip.com' : 'https://bd-staging.seritrip.com') + '/sign-in';
  const title = titles[job.kind];
  const sample = job.sample === true;
  const item = {
    note: 'calendar note',
    task: 'task',
    bill: 'linked bill',
    payable: 'payable account',
  }[job.kind];
  let detail = '';
  if (sample) {
    detail =
      'This is a delivery test for ' +
      (calendar ? item + ' reminders' : 'subscription notices') +
      '. No payment or action is required.';
  } else if (calendar || job.due !== undefined) {
    const day = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(now);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(job.due) ||
      !(calendar ? [1, 2, 3, 7] : [0, 1, 7]).includes(job.days) ||
      Date.parse(day) + job.days * 86400000 !== Date.parse(job.due) ||
      (calendar && !(Date.parse(job.leaseUntil) > now))
    )
      throw Error('Outside reminder window');
    const date = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(Date.parse(job.due));
    const when =
      job.days === 0 ? 'today' : job.days === 1 ? 'tomorrow' : 'in ' + job.days + ' days';
    detail = calendar
      ? 'Your ' + item + ' is due ' + when + ' (' + date + '). Review it in Calendar.'
      : 'Your ' +
        (job.kind === 'trial' ? 'trial' : 'subscription') +
        ' ends ' +
        when +
        ' (' +
        date +
        '). Review your subscription with the administrator.';
  } else
    detail =
      'Your administrator recorded a change to your subscription. Sign in to review your workspace.';
  const subject = '[Staging' + (sample ? ' test' : '') + '] ' + title + ' · Seri Mechan ' + portal;
  const hint = 'Private test environment. No real payment is requested.';
  return {
    title,
    content: {
      subject,
      text: [title, 'Seri Mechan · ' + portal, detail, 'Sign in: ' + url, hint].join('\n\n'),
      html:
        '<div style="background:#eff4fa;padding:28px 10px;font:15px/1.6 Arial,sans-serif;color:#152e46"><div style="max-width:560px;margin:auto;border-radius:14px;overflow:hidden;background:white"><div style="background:#102942;color:white;padding:22px 30px"><b style="font-size:21px">Seri Mechan</b><br><span style="color:#82ebd1;font-size:12px;letter-spacing:1px">' +
        portal +
        ' · PRIVATE STAGING</span></div><div style="padding:26px 30px"><h1 style="font-size:24px;margin:0">' +
        title +
        '</h1><p>' +
        detail +
        '</p><p style="margin:26px 0"><a href="' +
        url +
        '" style="background:#086d60;padding:13px 20px;display:inline-block;border-radius:8px;font-weight:bold;color:white;text-decoration:none">Open ' +
        portal +
        ' workspace &rarr;</a></p><p style="border-top:1px solid #dbe4f0;padding-top:16px;font-size:13px;color:#465972">' +
        hint +
        '</p></div></div></div>',
    },
  };
}
// Drain simultaneous reminders in bounded batches. Never retry an uncertain
// provider send in this loop. The archive and the Calendar lease own recovery.
export async function notificationCycle(site, archive, send) {
  for (let batch = 0; batch < 12; batch++) {
    const result = await archive.notification(site, { op: 'notifications', preview: false });
    let healthy = !result.unavailable;
    for (const job of result.jobs) {
      try {
        if (!(await send(site, job))) healthy = false;
      } catch {
        healthy = false;
      } finally {
        if (job.ack) await archive.notification(site, { op: 'settle', ...job.ack });
      }
    }
    if (!healthy || !result.jobs.length) return healthy;
  }
  return true;
}

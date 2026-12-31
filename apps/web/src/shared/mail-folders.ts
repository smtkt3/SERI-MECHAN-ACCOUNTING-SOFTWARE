export const mailFolders = [
  { slug: '', title: 'Overview' },
  { slug: 'compose', title: 'Compose email' },
  { slug: 'drafts', title: 'Drafts' },
  { slug: 'scheduled', title: 'Scheduled' },
  { slug: 'sent', title: 'Sent mail' },
  { slug: 'failed', title: 'Failed & bounced' },
  { slug: 'contacts', title: 'Mail contacts' },
  { slug: 'bulk', title: 'Bulk statements' },
  { slug: 'templates', title: 'Templates' },
  { slug: 'test-mailbox', title: 'Test mailbox' },
] as const;
export const mailPages = mailFolders.map((f) => ({
  ...f,
  path: f.slug ? '/mail/' + f.slug : '/mail',
}));

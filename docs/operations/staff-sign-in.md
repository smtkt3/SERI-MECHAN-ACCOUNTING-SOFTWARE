# Staff sign-in and password recovery

Open **Settings → Staff** with a company or tenant administrator account to see the current company’s paginated staff directory. The Username column shows the identifier accepted at sign-in. Registered email addresses continue to work.

- On the synthetic localhost, a staff member can sign in as `checker` or `administrator`. In a hosted deployment, set the web service’s `ERP_WEB_USERNAME_DOMAIN` to the organisation’s email domain for short usernames. For other domains the displayed username includes the domain, for example `alex/partner.example`.
- Select **Reset password** for an active staff member. Verify the administrator’s authenticator if prompted, then select the action again. The recovery link goes to the staff member’s registered mailbox. The staff member opens the link and enters their own password.
- For hosted delivery, allow the workspace origin in the API’s `CORS_ALLOWED_ORIGINS`, configure Supabase Auth email delivery and allow the exact `/reset-password` redirect URL. The standard recovery email link and a template linking to `/reset-password#type=recovery&token_hash={{ .TokenHash }}` are supported.
- The local test launcher captures email in a private directory. Set `ERP_LOCAL_RECOVERY_INBOX` on that launcher to choose a known local folder. The rehearsal uses a dedicated test mailbox. A recovery link grants control of that synthetic account and should be opened only by the test recipient.

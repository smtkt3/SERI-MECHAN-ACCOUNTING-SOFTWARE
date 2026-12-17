# Seri Mechan Accounting invitation sender

Sender **Seri Mechan Accounting <accounts@notify.serimechan.com>** in [Resend](https://resend.com/domains/add/d5a3fa10-c76e-4e1f-8c52-7c01cd29f251).

In AkonHost cPanel, open **Zone Editor → serimechan.com → Manage**. Add these three public records using the default TTL. If the editor appends the domain, use only the part before `.serimechan.com.`.

| Type  | Full name                                  | Value                                                                                                                                                                                                                        |
| ----- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TXT   | `resend._domainkey.notify.serimechan.com.` | `p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDFaX0i9hfbmSSky67s5MIC6NvC+MLqO+WdPy+jXR1ev7klqBTERY1xlpdS7DLFBAqxkClwan+f3rsI7uUtUuSbtYRfetMnQS2OPy6Ov7/WJGmCNWFoFsi7YijiGpfa1BL42dUwUVFywc7mh5N9g3IzrJY9WmX+5DSP7MA2Q20lsQIDAQAB` |
| CNAME | `rsend.notify.serimechan.com.`             | `rsend-apne1.forge.rmta.net.`                                                                                                                                                                                                |
| CNAME | `send.notify.serimechan.com.`              | `send.forge.rmta.net.`                                                                                                                                                                                                       |

Keep existing website records, nameservers, MX and root SPF and DMARC unchanged. Check for conflicting records at the same three names before adding. Confirm the three values on the Resend page, select **I've added the records** and wait for **Verified**. Keep click and open tracking off for password setup emails.

Once verified, use a sending-only key restricted to this subdomain for `ERP_SUBSCRIBER_RESEND_KEY` in Railway's **seri-mechan-subscribers → subscriber-web** only. Redeploy that service. Never copy a private key into this document or chat. Verify an invitation with an authorized test mailbox before customer onboarding.

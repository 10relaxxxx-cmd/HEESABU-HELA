# HELATRAK — Resend transactional email

The existing Nodemailer adapter supports authenticated implicit TLS. Resend is an optional SMTP provider for existing verification OTP and support-ticket emails. Create a free Resend account, add a sending domain such as `mail.helatrak.co.ke`, and publish exactly the SPF and DKIM records provided in the Resend dashboard through the authoritative DNS panel. Do not replace unrelated mailbox MX records. Wait for verification.

Set these server-only variables in the private staging environment:

| Name | Value |
| --- | --- |
| SMTP_HOST | smtp.resend.com |
| SMTP_PORT | 465 |
| SMTP_SECURE | true |
| SMTP_USER | resend |
| SMTP_PASS | Enter the domain-restricted sending API key privately |
| SMTP_FROM | notifications@mail.helatrak.co.ke |
| SUPPORT_EMAIL | Existing monitored support mailbox |
| EMAIL_OTP_SECRET | Existing private OTP secret |

Do not copy credentials into code, Notion, chat, logs or client variables. Confirm outbound SMTP connectivity from HostPinnacle. After verifying the sender, send a synthetic registration OTP to an authorized test mailbox and check expiry, failure behavior and support delivery. Keep existing HostPinnacle SMTP settings available for rollback. Resend configuration does not implement new email workflows or create a mailbox for the sender address. No live changes were made.

Official references: https://resend.com/pricing and https://resend.com/docs/dashboard/api-keys/permissions and https://resend.com/changelog/smtp-service.

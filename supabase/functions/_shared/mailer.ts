/**
 * Email delivery for every edge function that writes to somebody's inbox.
 *
 * Two providers, one shape, chosen by whichever secret is present:
 *
 *   RESEND_API_KEY   -> Resend   (https://api.resend.com/emails)
 *   SENDGRID_API_KEY -> SendGrid (Twilio's email product)
 *                      (https://api.sendgrid.com/v3/mail/send)
 *
 * Resend wins when both are set: it is what the digest has been sending
 * through, so switching providers is a secrets change, never a code change.
 * The From address is MAIL_FROM_EMAIL, falling back to the older
 * DIGEST_FROM_EMAIL so existing deployments keep working untouched.
 */

export type MailProvider = "resend" | "sendgrid";

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Overrides the configured From address for this message only. */
  from?: string;
}

export interface EmailProviderConfig {
  provider: MailProvider;
  apiKey: string;
  from: string;
}

/** The configured provider, or null when no key/from pair is present. */
export function mailerConfig(): EmailProviderConfig | null {
  const from = Deno.env.get("MAIL_FROM_EMAIL") ?? Deno.env.get("DIGEST_FROM_EMAIL") ?? "";
  if (!from) return null;

  const resend = Deno.env.get("RESEND_API_KEY");
  if (resend) return { provider: "resend", apiKey: resend, from };

  const sendgrid = Deno.env.get("SENDGRID_API_KEY");
  if (sendgrid) return { provider: "sendgrid", apiKey: sendgrid, from };

  return null;
}

/** True when a provider and From address are both configured. */
export function mailerConfigured(): boolean {
  return mailerConfig() !== null;
}

function resendBody(from: string, message: EmailMessage): unknown {
  return { from, to: message.to, subject: message.subject, html: message.html, text: message.text };
}

function sendgridBody(from: string, message: EmailMessage): unknown {
  return {
    personalizations: [{ to: [{ email: message.to }] }],
    from: { email: from },
    subject: message.subject,
    content: [
      { type: "text/plain", value: message.text },
      { type: "text/html", value: message.html },
    ],
  };
}

/**
 * Send one email through the configured provider.
 *
 * Throws with the provider's status and the first 200 characters of its body
 * when delivery is refused, so failures land in the caller's log as-is.
 */
export async function sendEmail(message: EmailMessage): Promise<{ provider: MailProvider }> {
  const config = mailerConfig();
  if (!config) {
    throw new Error(
      "No email provider configured: set RESEND_API_KEY or SENDGRID_API_KEY, plus MAIL_FROM_EMAIL (or DIGEST_FROM_EMAIL).",
    );
  }

  const from = message.from ?? config.from;
  const request =
    config.provider === "resend"
      ? { url: "https://api.resend.com/emails", body: resendBody(from, message) }
      : { url: "https://api.sendgrid.com/v3/mail/send", body: sendgridBody(from, message) };

  const res = await fetch(request.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(request.body),
  });

  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    const label = config.provider === "resend" ? "Resend" : "SendGrid";
    throw new Error(`${label} returned ${res.status}: ${detail}`);
  }

  return { provider: config.provider };
}

import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";

import { mailerConfig, mailerConfigured, sendEmail } from "./mailer.ts";

const ENV_KEYS = ["RESEND_API_KEY", "SENDGRID_API_KEY", "MAIL_FROM_EMAIL", "DIGEST_FROM_EMAIL"];

function clearMailEnv(): void {
  for (const key of ENV_KEYS) {
    try {
      Deno.env.delete(key);
    } catch {
      // not set
    }
  }
}

const MESSAGE = {
  to: "ada@example.com",
  subject: "Your survey is ready",
  html: "<p>Results</p>",
  text: "Results",
};

Deno.test("no provider configured reports as such", async () => {
  clearMailEnv();
  assertEquals(mailerConfig(), null);
  assertEquals(mailerConfigured(), false);

  let message = "";
  try {
    await sendEmail(MESSAGE);
  } catch (cause) {
    message = cause instanceof Error ? cause.message : String(cause);
  }
  assertStringIncludes(message, "No email provider configured");
});

Deno.test("resend wins over sendgrid when both keys are present", () => {
  clearMailEnv();
  Deno.env.set("RESEND_API_KEY", "re-key");
  Deno.env.set("SENDGRID_API_KEY", "sg-key");
  Deno.env.set("DIGEST_FROM_EMAIL", "digest@sitesurveyor.tech");

  assertEquals(mailerConfig(), {
    provider: "resend",
    apiKey: "re-key",
    from: "digest@sitesurveyor.tech",
  });
  clearMailEnv();
});

Deno.test("MAIL_FROM_EMAIL overrides the fallback From address", () => {
  clearMailEnv();
  Deno.env.set("SENDGRID_API_KEY", "sg-key");
  Deno.env.set("DIGEST_FROM_EMAIL", "old@sitesurveyor.tech");
  Deno.env.set("MAIL_FROM_EMAIL", "new@sitesurveyor.tech");

  assertEquals(mailerConfig()?.from, "new@sitesurveyor.tech");
  clearMailEnv();
});

function withFetchSpy(): { calls: Array<{ url: string; init: RequestInit }>; restore: () => void } {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

Deno.test("sendEmail posts the resend shape to api.resend.com", async () => {
  clearMailEnv();
  Deno.env.set("RESEND_API_KEY", "re-key");
  Deno.env.set("MAIL_FROM_EMAIL", "mail@sitesurveyor.tech");
  const spy = withFetchSpy();

  try {
    const result = await sendEmail(MESSAGE);

    assertEquals(result.provider, "resend");
    assertEquals(spy.calls.length, 1);
    assertEquals(spy.calls[0].url, "https://api.resend.com/emails");
    const headers = spy.calls[0].init.headers as Record<string, string>;
    assertEquals(headers.Authorization, "Bearer re-key");
    assertEquals(JSON.parse(String(spy.calls[0].init.body)), {
      from: "mail@sitesurveyor.tech",
      to: MESSAGE.to,
      subject: MESSAGE.subject,
      html: MESSAGE.html,
      text: MESSAGE.text,
    });
  } finally {
    spy.restore();
    clearMailEnv();
  }
});

Deno.test("sendEmail posts the sendgrid shape when only its key is set", async () => {
  clearMailEnv();
  Deno.env.set("SENDGRID_API_KEY", "sg-key");
  Deno.env.set("MAIL_FROM_EMAIL", "mail@sitesurveyor.tech");
  const spy = withFetchSpy();

  try {
    const result = await sendEmail(MESSAGE);

    assertEquals(result.provider, "sendgrid");
    assertEquals(spy.calls[0].url, "https://api.sendgrid.com/v3/mail/send");
    const headers = spy.calls[0].init.headers as Record<string, string>;
    assertEquals(headers.Authorization, "Bearer sg-key");
    assertEquals(JSON.parse(String(spy.calls[0].init.body)), {
      personalizations: [{ to: [{ email: MESSAGE.to }] }],
      from: { email: "mail@sitesurveyor.tech" },
      subject: MESSAGE.subject,
      content: [
        { type: "text/plain", value: MESSAGE.text },
        { type: "text/html", value: MESSAGE.html },
      ],
    });
  } finally {
    spy.restore();
    clearMailEnv();
  }
});

Deno.test("sendEmail surfaces provider rejections with status and body", async () => {
  clearMailEnv();
  Deno.env.set("RESEND_API_KEY", "re-key");
  Deno.env.set("MAIL_FROM_EMAIL", "mail@sitesurveyor.tech");
  const original = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(new Response("domain not verified", { status: 403 }))) as typeof fetch;

  try {
    let message = "";
    try {
      await sendEmail(MESSAGE);
    } catch (cause) {
      message = cause instanceof Error ? cause.message : String(cause);
    }
    assertEquals(message, "Resend returned 403: domain not verified");
  } finally {
    globalThis.fetch = original;
    clearMailEnv();
  }
});

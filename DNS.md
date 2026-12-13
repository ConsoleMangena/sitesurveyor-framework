# DNS: sitesurveyor.tech

Where each hostname goes, and why the domain does not need to move for the
engine to.

| Hostname | Serves | Hosted by |
| --- | --- | --- |
| `sitesurveyor.tech` | the web app | Render static site (`render.yaml`), fronted by Render's own edge |
| `www.sitesurveyor.tech` | 301 → apex | Render, same service |
| `engine-api-production-2f700d43.up.railway.app` | the Sandbox engine | Railway |

The apex points at Render's anycast address (`216.24.57.1`) and `www` is a CNAME
to the Render service. Neither has anything to do with the engine: the browser
reaches the engine directly over HTTPS, at the Railway hostname baked into the
bundle as `VITE_ENGINE_URL` (`render.yaml` sets it, so a Render deploy always
ships it).

Email lives on the same name and is untouched by all of this:

```
MX   mx1.titan.email (10) · mx2.titan.email (20)
TXT  v=spf1 include:spf.titan.email ~all
TXT  v=DMARC1;p=none; …          (_dmarc)
TXT  google-site-verification=vMCO4Z…
```

## Why the engine is not on this domain

Two reasons, both practical rather than stylistic:

1. **Railway allows one custom domain per service on this plan.** Attaching
   `engine.sitesurveyor.tech` would need a plan change; the `*.up.railway.app`
   hostname works and is public.
2. **An apex CNAME is not legal here.** Railway attaches an apex domain by asking
   for `CNAME @ → <target>.up.railway.app`, and a CNAME cannot coexist with the
   MX/SPF/DMARC records above. Moving the website's apex to Railway would mean
   moving the nameservers to a provider that flattens CNAMEs at the apex
   (Cloudflare, free) — a nameserver change at the `.tech` registrar, with mail
   at stake. Not worth it while the frontend is happy on Render.

If that ever changes, the work is: Cloudflare zone with the records above plus
`CNAME @` (DNS only) and `TXT _railway-verify`, `www` proxied with a 301 rule,
then set `VITE_PUBLIC_APP_URL=https://sitesurveyor.tech` and redeploy (it is a
build arg, so the bundle must be rebuilt).

## Verifying after a deploy

```bash
curl -sI https://sitesurveyor.tech | head -5
curl -s -o /dev/null -w '%{http_code}\n' https://sitesurveyor.tech/workbench   # 200, not 404
curl -s -o /dev/null -w '%{http_code}\n' https://engine-api-production-2f700d43.up.railway.app/health
```

`/workbench` answering 404 means the SPA rewrite is missing from the Render
service (`/*` → `/index.html`).

Supabase → Auth → URL Configuration must list `https://sitesurveyor.tech` and
`https://sitesurveyor.tech/auth/callback`, or email confirmation and OAuth
sign-ins bounce.

# DNS: sitesurveyor.tech

Where each hostname goes, and why the domain does not need to move for the
engine to.

| Hostname | Serves | Hosted by |
| --- | --- | --- |
| `sitesurveyor.tech` | the web app | Render static site (`render.yaml`), fronted by Render's own edge |
| `www.sitesurveyor.tech` | 301 → apex | Render, same service |
| `engine-api-production-2f700d43.up.railway.app` | the Sandbox engine, until the hosted services stop | Railway |

The apex points at Render's anycast address (`216.24.57.1`) and `www` is a CNAME
to the Render service. Neither has anything to do with the engine: the browser
reaches the engine directly over HTTPS, at whatever URL its build was given
(`VITE_ENGINE_URL` in a web bundle, a constant in a desktop install), and a
loopback engine on `127.0.0.1` needs no name in any zone.

Email lives on the same name and is untouched by all of this:

```
MX   mx1.titan.email (10) · mx2.titan.email (20)
TXT  v=spf1 include:spf.titan.email ~all
TXT  v=DMARC1;p=none; …          (_dmarc)
TXT  google-site-verification=vMCO4Z…
```

## Why the engine is not on this domain

Two reasons, both practical rather than stylistic:

1. **The engine is addressed by URL, not by a name here.** A web bundle takes
   its engine from `VITE_ENGINE_URL`, a desktop install from a constant in
   `apps/web/src/features/workbench/engineApi.ts`, a developer's machine from
   `127.0.0.1`. So the engine can leave the retiring Railway services behind
   without a record changing in this zone, and `engine.sitesurveyor.tech` has
   never existed.
2. **An apex CNAME is not legal here.** A host that wants the apex asks for
   `CNAME @ → <target>`, and a CNAME cannot coexist with the MX/SPF/DMARC
   records above. Moving the website's apex would mean moving the nameservers
   to a provider that flattens CNAMEs at the apex (Cloudflare, free) — a
   nameserver change at the `.tech` registrar, with mail at stake. Not worth it
   while the frontend is happy on Render.

If that ever changes, the work is: a Cloudflare zone with the records above plus
`CNAME @` (DNS only), `www` proxied with a 301 rule, and whatever ownership TXT
record the new host asks for, then set `VITE_PUBLIC_APP_URL=https://sitesurveyor.tech`
and redeploy (it is a build arg, so the bundle must be rebuilt).

## Verifying after a deploy

```bash
curl -sI https://sitesurveyor.tech | head -5
curl -s -o /dev/null -w '%{http_code}\n' https://sitesurveyor.tech/workbench   # 200, not 404
curl -s -o /dev/null -w '%{http_code}\n' "$ENGINE_URL/health"                  # 200 from your engine
```

`/workbench` answering 404 means the SPA rewrite is missing from the Render
service (`/*` → `/index.html`). The retired `engine-api-production…` hostname is
not worth checking any more: it goes quiet with the Python services.

Supabase → Auth → URL Configuration must list `https://sitesurveyor.tech` and
`https://sitesurveyor.tech/auth/callback`, or email confirmation and OAuth
sign-ins bounce.

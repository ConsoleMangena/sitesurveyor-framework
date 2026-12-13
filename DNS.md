# DNS: sitesurveyor.tech

How the domain reaches the Railway `web` service, and why it is arranged this way.

## The constraint that shapes everything

Railway gives a deployment a `*.up.railway.app` hostname. Attaching the apex
(`sitesurveyor.tech`) asks for a **CNAME at `@`**:

```
CNAME  @                 kad2nytv.up.railway.app
TXT    _railway-verify   railway-verify=ba3e71477173de6a32fc482c9aa552141b23032b339a8996108b130d1406a340
```

A CNAME cannot coexist with other records on the same name, and the apex already
carries:

```
MX   mx1.titan.email (10)   mx2.titan.email (20)     email
TXT  v=spf1 include:spf.titan.email ~all             sender policy
TXT  v=DMARC1;p=none; …        (_dmarc)              reporting
TXT  google-site-verification=vMCO4Z…                search console
```

So the apex CNAME is only legal at a provider that **flattens** it into A records
at answer time. Cloudflare does that on the free plan; the current nameservers
(`tech-domains.*.orderbox-dns.com`, Radix's DNS) do not.

Railway also refused `www` with "You have reached the limit for custom domains
per service on your plan", so `www` cannot be a second Railway domain. It is
redirected at Cloudflare instead — which is what `nginx.conf` used to do.

## Target zone (Cloudflare, free plan)

Proxy status matters: the apex stays **DNS only** so Railway can validate the
domain and issue its certificate; `www` is **proxied** so Cloudflare can answer
it with a redirect before any origin is involved.

| Type | Name | Content | Proxy |
| --- | --- | --- | --- |
| CNAME | `@` | `kad2nytv.up.railway.app` | DNS only |
| TXT | `_railway-verify` | `railway-verify=ba3e7147…` | — |
| MX | `@` | `mx1.titan.email` (10) | — |
| MX | `@` | `mx2.titan.email` (20) | — |
| TXT | `@` | `v=spf1 include:spf.titan.email ~all` | — |
| TXT | `_dmarc` | `v=DMARC1;p=none;sp=…` | — |
| TXT | `@` | `google-site-verification=vMCO4ZUUhcdej-74nQ3OJfp3RIR-_gZkjvH6gelE5Fw` | — |
| CNAME | `www` | `sitesurveyor.tech` | Proxied |

Redirect rule (Rules → Redirect Rules), because `www` must not serve a second copy
of the site:

```
if host = www.sitesurveyor.tech   then 301 → https://sitesurveyor.tech/$1
```

Do **not** delete the MX/SPF/DMARC records while importing: they are the email,
not the website. Pointing the site elsewhere has nothing to do with mail.

## Steps

1. Cloudflare → Add site → `sitesurveyor.tech` (free plan). Cloudflare scans the
   existing records; verify the table above is complete before continuing.
2. At the `.tech` registrar (the panel that shows the `orderbox-dns.com`
   nameservers), replace the four nameservers with the two Cloudflare gives you.
3. Wait for propagation (`nslookup -type=NS sitesurveyor.tech 8.8.8.8` should
   list Cloudflare), then add the table above if the scan missed anything.
4. Railway confirms the domain on its own:
   `railway domain status <id>` → `Verified: yes`, then a certificate.
5. Only then: set `VITE_PUBLIC_APP_URL=https://sitesurveyor.tech` on the `web`
   service and redeploy (it is a build arg, so the bundle must be rebuilt), and
   add `https://sitesurveyor.tech` + `https://sitesurveyor.tech/auth/callback` to
   Supabase → Auth → URL Configuration.
6. Retire Render: delete the `sitesurveyor-web` static site and the
   `sitesurveyor-engine` worker there. This repository no longer ships a Render
   blueprint.

## Verifying it is live

```bash
nslookup sitesurveyor.tech 8.8.8.8          # should answer Railway's edge, not 216.24.57.1
curl -sI https://sitesurveyor.tech | head -5
curl -s -o /dev/null -w '%{http_code}\n' https://sitesurveyor.tech/workbench    # 200, not 404
curl -sI https://www.sitesurveyor.tech | grep -i "location"                    # 301 → apex
```

If `/workbench` answers 404, the request reached a host that does not have the
SPA fallback — that would mean it is still Render, or the apex is pointing at the
wrong target.

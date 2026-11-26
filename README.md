# Canvas Course Catalogue (self-enrolment)

An LTI 1.3 tool that adds a **Course Catalogue** item to Canvas' global navigation (the left-hand menu everyone sees).
It lists every course where self-enrolment is turned on. A learner picks a course, confirms, and is enrolled as a
student on **the Canvas account they are logged in with**. The course then shows up on their Dashboard.

Works with open-source (self-hosted) Canvas and with Instructure-hosted Canvas.

```
Canvas global nav ──LTI 1.3 launch──▶ this tool ──Canvas REST API (admin token)──▶ Canvas
   "Course Catalogue"   ($Canvas.user.id)     │  list self-enrol courses (cached)
                                              │  POST /courses/:id/enrollments
                                              ▼  (self_enrolled=true)
                                     catalogue page in the Canvas frame
```

## How it works

| Step | What happens |
|---|---|
| Menu item | Developer key with a `global_navigation` placement, so it's visible to every user. |
| Identity | The LTI 1.3 launch (OIDC + signed `id_token`, verified against Canvas' JWKS) carries `$Canvas.user.id`. The tool never asks who you are. |
| Which courses | Lists the account's published, available courses. For each one it reads `GET /api/v1/courses/:id?include[]=self_enrollment_code` and keeps those with `self_enrollment: true` or a self-enrolment code. The result is cached for `CATALOGUE_CACHE_MINUTES`. |
| Enrol | Re-checks the course server-side, then `POST /api/v1/courses/:id/enrollments` with `StudentEnrollment`, `active`, `self_enrolled=true`. Because the enrolment is marked self-enrolled, learners can drop it themselves. |
| Dashboard | Active enrolments appear on the Dashboard automatically. If a learner has customised their favourites, set `ADD_TO_FAVOURITES=true` to also favourite the course (needs masquerade permission). |
| Session | The page gets a 2-hour signed bearer token instead of a cookie, so it works inside Canvas' iframe where third-party cookies are blocked. |

## 1. Prepare Canvas

1. **Allow self-enrolment on the account:** Admin › Account › Settings › *Allow self-enrollment* (open-source Canvas: Site Admin › Settings, or the `self_enrollment` account setting).
2. **For each course you want listed:** Course Settings › *More options* › **Allow self-enrollment** (optionally also *Include this course in the public course index*). Publish the course.
3. **Create an API token** for an admin who can manage enrolments in that account
   (Account › Settings › Approved Integrations › *New access token*, or a dedicated integration user).

## 2. Run the tool

```bash
cp .env.example .env
```

Fill in `TOOL_URL`, `SESSION_SECRET`, `CANVAS_BASE_URL`, `CANVAS_ACCOUNT_ID` and `CANVAS_API_TOKEN`, plus the LTI platform values:

| | Open-source Canvas | Instructure-hosted |
|---|---|---|
| `LTI_PLATFORM_ISS` | `lti_iss` from `config/security.yml` (default `https://canvas.instructure.com`) | `https://canvas.instructure.com` |
| `LTI_AUTH_ENDPOINT` | blank (uses `CANVAS_BASE_URL/api/lti/authorize_redirect`) | `https://sso.canvaslms.com/api/lti/authorize_redirect` |
| `LTI_JWKS_URL` | blank (uses `CANVAS_BASE_URL/api/lti/security/jwks`) | `https://sso.canvaslms.com/api/lti/security/jwks` |

```bash
npm install
```

```bash
npm start
```

The tool must be served over **HTTPS** on a domain Canvas can reach (put it behind nginx, Caddy, a load balancer, or a platform such as Render or Fly).

## 3. Install it in Canvas

**Option A: LTI Dynamic Registration** (one click; Canvas 2024+ and current open-source)
Admin › Developer Keys › **+ Developer Key › LTI Registration** › paste `https://<TOOL_URL>/lti/register` › *Install*.
Switch the new key **On**. Canvas creates the deployment, and the tool stores the client ID in `data/registrations.json`.

**Option B: Paste JSON**
1. Admin › Developer Keys › **+ Developer Key › LTI Key** › Method *Enter URL* › `https://<TOOL_URL>/lti/config.json`
   (or paste the JSON from that URL). Save, then switch the key **On**.
2. Copy the key's **Client ID** into `LTI_CLIENT_ID` and restart.
3. Admin › Settings › Apps › View App Configurations › **+ App** › *By Client ID* › paste the Client ID › Install.

Refresh Canvas. **Course Catalogue** appears in the left-hand global navigation for everyone.

> The key's privacy level must be **Public**, and the `canvas_user_id = $Canvas.user.id` custom field must be kept.
> Without it the launch fails with a clear message.

## Try it locally without Canvas

```bash
npm run mock
```

Open http://localhost:3000/dev/launch (add `?user=2002&name=Sipho` to switch learners).

```bash
npm test
```

`npm test` runs an end-to-end LTI 1.3 test against a fake Canvas platform. It covers the OIDC redirect, signed launch,
replay and forgery rejection, listing, refusal for non-self-enrol courses, and enrolment.

## Security notes

- The admin token stays on the server. The browser only ever holds a short-lived token scoped to the launching user's Canvas ID.
- Every enrolment re-verifies on the server that the course allows self-enrolment, so a crafted request can't enrol someone in a closed course.
- Learners can only enrol themselves (as Student), never someone else.
- `frame-ancestors` is limited to your Canvas origin.
- Login `state` is a signed, expiring token and the `nonce` is single-use. For multi-instance deployments, move the nonce store and `data/` into Redis or Postgres.

## Customising

- Card look: `public/catalogue.css` (Canvas colours and Lato). Course images come from the course's Canvas image setting.
- Categories use the course's sub-account name, so organise courses into sub-accounts (e.g. *Leadership*, *Business*) to get filter chips.
- Scope the catalogue to one sub-account with `CANVAS_ACCOUNT_ID`.

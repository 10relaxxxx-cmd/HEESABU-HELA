# Groq and HostPinnacle cPanel — staging checklist

The selected candidate is Groq's `openai/gpt-oss-20b` on the Free plan.
The current backend already supports OpenAI-compatible strict JSON Schema
responses. See [Groq compatibility](https://console.groq.com/docs/openai),
[structured outputs](https://console.groq.com/docs/structured-outputs),
[limits](https://console.groq.com/docs/rate-limits) and
[data controls](https://console.groq.com/docs/your-data).
Confirm quotas and data settings in the actual account. Do not upgrade to a
paid plan without owner approval. The seven-day POS trial is separate.

## 1. Evaluate without touching the live POS

Create an API key privately at https://console.groq.com/keys. Do not paste
it in chat, source code, Notion, logs or frontend variables. Use a local
checkout or private staging copy of this PR, outside public_html.
Use Node.js 22.12+ and install the project's dependencies there. Activate
the appropriate Node environment using the command shown by cPanel.

From a private terminal **in the staging checkout**:

```bash
node --version
read -r -s -p 'Groq API key: ' GROQ_API_KEY; printf '\n'
export GROQ_API_KEY
node scripts/evaluate-assistant.mjs --run-provider --groq --case english-create
node scripts/evaluate-assistant.mjs --run-provider --groq
unset GROQ_API_KEY
```

The key is read without echo and held in the shell environment only.
The runner sends synthetic text, uses no database, spaces the full-suite
Groq calls by 2.5 seconds, and stops on 401, 403 or 429 instead of retrying.
This pacing is not a guarantee against provider quotas. If interrupted,
unset the key or close the terminal. Report only the PASS/FAIL/ERROR lines
and final summary. No credentials or full provider responses are printed.
A successful smoke case is not proof of 16/16 model accuracy.

## 2. Configure a staging Node application

Use the existing cPanel Setup Node.js App or Application Manager UI; these
features depend on the host. Keep the application root private and use
separate staging application URL, credentials and database, not the
production application or existing records. Configure server-only variables:

| Name | Value |
| --- | --- |
| ASSISTANT_PROVIDER | openai-compatible |
| ASSISTANT_BASE_URL | https://api.groq.com/openai/v1 |
| ASSISTANT_MODEL | openai/gpt-oss-20b |
| ASSISTANT_API_KEY | enter privately |
| ASSISTANT_TIMEOUT_MS | 30000 |
| ASSISTANT_OCR_ENABLED | 0 |

Use protected environment settings; no VITE_ credentials. Do not restart
the production application or run production migrations. The production
database guard expects the exact approved live database, so a separate
test fixture connection is used for the reporting checks below; do not
try to bypass the guard.

## 3. Validate reports on disposable MariaDB

In cPanel's database management interface create an empty database
named hela_test_reports (cPanel may add its account prefix) and a dedicated
test-only database user, granted temporary table creation on that database.
Do not reuse the production DB user. Confirm the server version is MariaDB
10.11.x. With the private Node test environment active:

```bash
read -r -p 'Disposable database name: ' ASSISTANT_REPORT_TEST_DATABASE
read -r -p 'Disposable DB user: ' ASSISTANT_REPORT_TEST_USER
read -r -s -p 'Disposable DB password: ' ASSISTANT_REPORT_TEST_PASSWORD; printf '\n'
export ASSISTANT_REPORT_TEST_DATABASE ASSISTANT_REPORT_TEST_USER ASSISTANT_REPORT_TEST_PASSWORD
node --test tests/assistant-insights.test.mjs
unset ASSISTANT_REPORT_TEST_DATABASE ASSISTANT_REPORT_TEST_USER ASSISTANT_REPORT_TEST_PASSWORD
```

The reporting fixture creates only connection-scoped temporary tables.
This is not full production schema/migration validation. Verify actual
MariaDB version, all migrations and UTC sale timestamps on a separate
approved staging database before release.

## 4. Shared-hosting OCR and voice

Keep OCR disabled unless HostPinnacle confirms patched Tesseract English
language data, prlimit and bubblewrap network/PID/filesystem namespace
isolation work for the cPanel account. Do not run sudo or an unrestricted
OCR fallback. Paste receipt text instead. On a test URL over HTTPS, test
desktop and mobile actual microphones, en-KE/sw-KE, microphone denial,
editable draft, cancel and explicit confirmation with synthetic products.
Browser speech recognition may use a third-party service.

## 5. Release gate

- [ ] 16/16 actual Groq cases pass (or investigate each failed case).
- [ ] Physical browser and microphone checks pass on staging.
- [ ] Disposable MariaDB 10.11 reporting plus migration/timezone validation.
- [ ] OCR isolation verified or OCR stays disabled.
- [ ] Repository database exposure reviewed; no production secrets in source.
- [ ] Owner explicitly approves PR and live rollout separately.

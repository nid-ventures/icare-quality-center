# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Playwright E2E test suite (French-language UI) for the iCare structure application (`hi-icare-patient`, Angular — source at `D:\APP_HI\hi-icare-patient`) and the ICARE-CENTRY caregiver application.

## Commands

```bash
# Run all tests against a specific environment (clears previous allure-results first)
npm run test:local   # local Docker backend (docker-compose-local-pmp-224) + http://localhost:4200
npm run test:dev     # icare-nestlabs-test.net
npm run test:test    # pro-icare.com

# Run all tests (clears previous allure-results first) — uses the legacy .env file (no TEST_ENV)
npm test

# Run the structure app suite only (PowerShell: $env:TEST_ENV="local"; npx playwright test ...)
TEST_ENV=local npx playwright test --project=structure-app

# Run a single module
TEST_ENV=local npx playwright test tests/structure-app/02-base-patients.spec.ts --project=structure-app

# Run tests with headed browser
npx playwright test --headed

# Watch the structure suite in slow motion (SLOWMO ms after each action — 1500 by default —, test timeouts x6, on-screen banner with the current feature)
npm run test:visuel

# Generate and open Allure report
npm run report

# Generate Allure report only
npm run report:generate

# Open existing Allure report
npm run report:open

# Show Playwright HTML report
npx playwright show-report

# Performance (see "Performance tests" below)
npm run perf:web          # 09-performance.spec.ts: screen timings + Web Vitals with thresholds
npm run perf:lighthouse   # Lighthouse audit of the main screens -> lighthouse-reports/
npm run perf:charge       # k6 load test of the API (k6 installed separately: winget install GrafanaLabs.k6)
```

## Multi-tenant (structures)

The platform is multi-tenant: one database per structure (`hi_nest`, `hi_mboursaly`, `hi_mcad`…), chosen at login in "Sélectionnez votre établissement" (same account `hi-admin@gmail.com` in each). One run tests one structure, set by `TENANT` (`nest` by default):

```bash
npm run test:local:mboursaly          # or: npx cross-env TEST_ENV=local TENANT=mcad npx playwright test --project=structure-app
npm run test:local:isolation          # 10-isolation.spec.ts on the current TENANT
```

- Nothing is described by hand: login picks the structure by its code (« Code : … », `TENANT`) and `auth.setup.ts` records what it sees — name, API code (`x_hi_code`), admin full name, portal modules, the account's other structures — in `playwright/.auth/structure-<code>.json`, read by `test-data/tenants.ts` (`tenant`, `hasModule()`, `otherTenants()`). The session is saved per structure (`playwright/.auth/structure-admin[-<code>].json`); Allure shows the structure in Environment. Playwright lists tests before the setup runs: test titles must not depend on recorded data.
- Some structures lack modules (front `EXCLUS_HIS_INVOICE` / `EXCLUS_HIS_FEE_STATEMENT` in `app-modules.service.ts`; Rendez-vous also needs billing): MCAD has no Facturation, Honoraires, Rendez-vous. Tests depending on them call `test.skip(!hasModule('…'), withoutModuleReason('…'))` (whole files 04-*, 05; parts of 01, 02, 06, 07, 09), based on the modules found on the portal; 01-portail checks absent modules are not offered.
- Data that differs between structures is not hard-coded: tests use what the structure offers (e.g. the first billable acts proposed in a consultation) or the project `setup-data` (`tests/structure-app/structure-data.setup.ts`, after `setup`, before `structure-app`) adds only what is missing, through the same API as Administration > Paramètres: the cover-scenario acts (common referential, `ACT_REFS` in `test-data/cover-scenarios.ts`; reactivated if disabled, opened to all specialities when no caregiver of the structure can perform them — billing only offers practitioners of the act's speciality), the AMSA garant, bilan analyses (`fixtures/bilans-setup.ts`). It logs in again when it added something (acts and garants are loaded at login). It also picks the fee-statement speciality (`honoraireSpeciality()`: pédiatrie if a caregiver has it, else the most common speciality with acts; the admin, sometimes a caregiver too, is never used as the doctor).
- `10-isolation.spec.ts`: a patient and an invoice of the tested structure are found with its own `X-HI-CODE` (control) and not found from each other structure (search and direct access); an unknown structure code is refused.
- Tests create their own data in the tested structure: run only on test structures, never on production.

## Performance tests

- **`tests/structure-app/09-performance.spec.ts`** (part of the structure suite): times the main screens from click to usable screen (login, portal, patients list, dossier search/open, patient invoices, fee statements, acts list, settings) against thresholds (`SEUILS`), plus Web Vitals (FCP, LCP, CLS) on first load. Soft checks, results in the test annotations / Allure. `PERF_FACTOR` scales every threshold; skipped in visual mode (SLOWMO). Thresholds target the local dev server (`ng serve`, unminified).
- **`perf/lighthouse.mjs`**: Lighthouse (desktop, no simulated throttling) on 7 screens; reuses the saved session `playwright/.auth/structure-admin.json` (run the tests or the `setup` project first). HTML report per screen + `resume.json` in `lighthouse-reports/` (git-ignored). `LH_MIN_SCORE=60` makes it fail under that performance score.
- **`perf/k6/charge.js`**: read-only API load test (config, patients list, invoices, acts, fee statements) with a Keycloak token like the front. `-e TARGET=local|dev|test -e VUS=10 -e DURATION=1m`; thresholds on errors and p95 per call. Never target production or a shared server without the team's agreement.

## Architecture

**Page Object Model (POM)**, two applications:

- **Structure app (hi-icare-patient)** — `tests/structure-app/`, one `.spec.ts` per business module of the app (mirrors `AppModulesService.modules` in the app source):
  `00-authentification` (login, forgot/change password, policies, public consent pages, expired session: a 401 reloads the login page), `01-portail` (module launcher `/modules`), `02-base-patients`, `03-dossier-medical-<n>-*`. The Dossier médical files are numbered in the order of the dashboard's "Prestation Médicale" frame, because Playwright runs files alphabetically:
  - `0-general`: search, dashboard, prescriptions, ordonnance.
  - `1-consultations`: prenatal / family planning / pediatric / dental create-edit with every field and prescriptions, dental chart cases.
  - `2-imagerie`: scanner / IRM / radiographie (general fields only: the app hides their technical fields) and standard / obstetric échographie with every displayed field (every type offered: pregnancy fields with « Bassin » preset only for obstetric / T1-T2-T3, standard form for the others) and attachments (front 8541f787, 03e49a7c: 2 Mo per file and 10 Mo per save, successive additions included, the server limits; échographie: PDF / JPG / PNG / Word, a heavier photo is reduced in the browser and saved as .jpg, a saved Word report is downloaded on « Aperçu », which is greyed until « Activer »; scanner / IRM / radiographie: DICOM (.dcm, recognised by its extension when the browser gives no type: `setFilesKeepingType()`, since `setInputFiles` turns an empty type into application/octet-stream) / JPG / PNG / PDF, a heavier image is refused, not reduced; since front 537997b4 the add messages are toasts: one error toast « <file> : <reason> » per refused file, the valid files of the same selection kept, and the échographie photo reduction announced by a warning toast — before it, `ModalService.messageError` / `messageInfos` with no window open crashed the selection / showed nothing), history, worklist.
  - `3-vaccination`: vaccination and doses.
  - `4-bilans`: one bilan per type, full result form with attachment (over 2 Mo or wrong type refused by an error toast and removed from the field; a heavier photo reduced with a warning toast), PDF bulletins, analyses.
  - `5-parcours`: care pathway templates created by the tests with every act, then started; offered by target sex (male patient too) and by target age range (min / max, bounds included; test patients are 18–90); vaccinal pathway and archives. The vaccinal pathway is started while the patient summary (`/patients/{id}/summary`) is held back 8 s: before frontend ada84142 a click on « Démarrer » before that response saved a pathway with no step (no step navigation, acts dated 01/01/1970).
  - `6-parcours-suivi`: full follow-up on 3 pathways (women only, men only, all sexes) with the 4 act types (every act of each type) in 2 steps; every act of every step is done with all its fields (`pages/structure/shared/fill-all-fields.ts`), consultations with the 3 prescriptions, bilans with their result, then reopened after a page reload to check every saved value is shown again, on a female and a male patient: offer by sex, start, detail and step navigation, acts done inside a step, step closing (complete / incomplete), summary, edit (buttons carry the pathway name), archiving (a configured pathway is archived on a simple confirmation; only the PRENATAL type asks for the pregnancy outcome — obstetrical history — tested in its own group on a 28-year-old patient, the PRENATAL template being age-limited), archives list in read-only, cleanup: pathways archived, then their templates deactivated (a used template is locked and can only be deactivated, not deleted: no longer offered, archived pathways still viewable with their acts, same type cannot be re-created, reactivation offers it again).

  Each file has its own exception cases.
  `04-facturation`: « Nouvelle facture » on one page (patient search, then a cart: one line per unbilled act, checked when a price is typed; summary with cover, garant share, patient net and « Valider et émettre la facture »; « Ajouter des actes » modal with common practitioner/date (copied to each act, follows a change of the common one), search over every category (no category pills; each result shows its category in small), rooms with entry/exit/days; « Ajouter une prise en charge » shortcut when the patient has no cover (patient file, Prise en charge tab, back to the invoice) — `pages/structure/billing/billing-invoice.page.ts`), patient / garant invoice lists (period switch, extra criteria folded under « Plus de critères »), plus 16 cover (prise en charge) scenarios on a dedicated patient (`test-data/cover-scenarios.ts`: global rate, excluded acts, specific cases with own rate / act cap, rooms × days, global cap). Each scenario checks the amounts against a reference calculator (`computeCover`), the shares shown in the cart summary, the generated patient and garant invoices and their detail (one line per act, total, rate, per-act net, cap).
  Billed product and site (front 737acf62, eae60963, d999f452): the cart asks « Produit facturé » in every structure (Analyse / Visite / Hospitalisation, prefilled from the checked acts: a room → Hospitalisation, else Analyse or Visite by the higher amount, Analyse on a tie, empty otherwise; a manual choice is kept) and, NEST only (`isNestTenant()`), « Site » (Plateau médical / Clinique, no default), both required; patient and garant lists and exports get a Produit column after the invoice number, plus Site on NEST (list columns are located per structure in `billing-list.page.ts`); `generateInvoice()` fills Visite / Plateau médical when they are asked.
  It also covers rooms (day count with the 18 h rule, saved stays), the cart (unpriced checked act refused, « Tout cocher », price checks the line, draft kept per patient, excluded / specific-case tags on lines, removing the cover, unchecking an act, date / practitioner editable only on an act added from the invoice and saved with the line button without issuing the invoice — an act from a module stays read-only —, price typed in « Ajouter des actes » carried into the invoice but not remembered on the computer (no « Récents », no « Effacer les prix mémorisés »), the patient's active cover preselected) and the invoice lifecycle (detail, printing intercepted without the print dialog, Excel / CSV exports with patient share, garant share and total, deleting the patient invoice deletes its garant invoice and vice versa, acts billable again). `04-facturation-actes-medicaux`: billable acts chosen in a medical act: pending in billing, greyed once billed, deleting the medical act blocked while an invoice exists; non-regression c887687 (editing a consultation / vaccination keeps the acts added from an invoice, billed or pending); acts unchecked on edit for the 5 consultation types, bilan, échographie, scanner and vaccination (field edit leaves the acts unchanged, one unchecked act alone removed, billed act kept with its invoice unchanged while the others are unchecked, all unchecked, then a field edit with no act left still saved), each step checked in the reopened form, the patient's pending acts and the database (`fixtures/billable-acts-db.ts`: read-only `billable_act` of `hi_<TENANT>`, local only: no orphan, no duplicate; an act added from an invoice has `medical_act_id` NULL, or 0 since backend 9c3f9e7). `BACKEND=dev|test` (dev by default in local) tells which backend fixes to expect: c887687 in dev and test, unchecked acts (PR #3) in dev and, since 24/11 (9dbd4a7), in test. `06-reporting` also checks Reporting › Parcours de soins (periods, filters, indicators and list from `GET /careplans/reporting`; the page shows an error while that API is not deployed) and, in Liste des actes, each act status (Facturé / Non facturé), its patient and garant invoice numbers, the search by criterion and the export (since frontend 14c8c8e3: patient share, garant share and garant name per billed act, « - » on an unbilled one; Statut and Date columns no longer swapped).
  `05-honoraires` also checks the fee calculation on a dedicated patient, with the app rules as they are (act fee = profile rate × act amount, or the profile fixed amount; statement net = fees × 0.9, gross shown = net × 10/9) and rare cases: already-included, out-of-period and deleted-invoice acts not offered, partial selection, deleted statement frees its acts, paid statement read-only.
  Then `05-honoraires`, `06-reporting`, `07-administration`, `08-laboratoire-imagerie` (worklists only: the module is hidden in the app and opened by URL; its circuit pages use frontend mock data; `/bilans/filtering` returns `person: null` on every row, so every bilan shows « Patient non renseigné »: kept as a `test.fail` anomaly).
  Each spec is a `test.describe('Module …')` with one nested `describe` per feature and one `test()` per action.
- `tests/structure-app/auth.setup.ts` — logs in once as the structure admin (`fixtures/admin-login.ts`) and saves the session to `playwright/.auth/structure-admin[-<code>].json` (project `setup`); then `setup-data` (see Multi-tenant); the `structure-app` project reuses the session via `storageState`. Tests needing a logged-out browser use `test.use({ storageState: { cookies: [], origins: [] } })`.
- `fixtures/structure.fixture.ts` — `test`/`expect` to import in structure specs; the `portal` fixture opens `/modules` (`PortalPage`).
- `pages/structure/portal/portal.page.ts` — module launcher, "Changer de module" switcher and module side menu (`enterModule()`, `openMenu()`, `switchModule()`). After login the app lands on `/modules`; every module is entered through it.
- `pages/structure/**` — Page Objects per app feature; `pages/structure/generator/*` — faker data generators.
- `test-data/structure-users.ts` — structure admin credentials (overridable with `STRUCTURE_USER_EMAIL` / `_PASSWORD` / `_HI`).
- **Caregiver app** — `tests/caregiver-app-tests/` (project `caregiver-app`) with `pages/*.page.ts` and `test-data/users.json`.

**Test data**: tests that modify or delete data create their own records first (patient, user, invoice, fee statement…). Dossier médical specs create one dedicated female patient per worker in `beforeAll` (`fixtures/dossier-patient.ts`); consultation CRUD groups run in `serial` mode (create → verify → update → verify → delete).

**Document settings** (Administration > Paramètres > Configuration des documents, since 344f7eda): the font is a list (Poppins default, Carlito (Calibri), Lato, Helvetica, Times = `Times New Roman`, Courier = `Courier New`; `PDF_FONTS` in `structure-settings.page.ts`), applied to printed invoices and to the jsPDF documents (ordonnance, bulletins; checked in 03-4 on the bilan PDF `/BaseFont`); 07 changes it and restores the original values. Care pathway detail: « Informations clés » frame (start date only, « Modifier » inside it), « Archiver » carries the pathway name.

**Configuration created by the tests**: when a feature depends on Administration > Paramètres, the tests set it up themselves — e.g. `fixtures/honoraires-setup.ts` creates a doctor remuneration profile (speciality "pédiatrie" + default billed act) if missing and bills an act to that doctor before each fee statement; the parcours specs create their own care pathway templates and remove them at the end (only a never-used template can be deleted; a used one is locked — type and steps — and can only be deactivated).

**Every-field consultation tests**: `pages/structure/consultation/consultation-form.page.ts` fills any consultation form by `formcontrolname` (text/number/date/radio/checkbox/ng-select) and re-checks every value after reopening; field sets live in `test-data/consultation-fields.ts`. Known app defects are kept as `test.fail(true, 'Anomalie : …')` tests so they turn red when fixed.

**Visual runs**: with `SLOWMO>0` (`npm run test:visuel`, 1.5 s per action) a banner (`fixtures/visual-notes.ts`, closed shadow DOM, invisible to locators) shows module › section, test and the last 3 steps (current one in green), from the very opening of each test page; each new step pauses `VISUAL_PAUSE` ms (1500 by default) so it can be read. The app content is shown zoomed out (`VISUAL_APP_ZOOM`, 0.5 by default: CSS zoom on the body; the browser stays maximized at 100 % and the banner keeps its size).

**App behaviours to know**: leaving a page with an unsaved entry shows the app popup « … NON ENREGISTRÉE(S) » (Rester sur la page / Quitter quand même; since frontend 344f7eda, when the form can save itself: Sauvegarder et quitter / Rester sur la page / Quitter sans sauvegarder — F5: Sauvegarder et actualiser / Actualiser sans sauvegarder, modal: Enregistrer et fermer; `pages/structure/shared/unsaved-dialog.ts`) — since frontend d6c6340c on every page whose form was unlocked (« Activer ») then changed (a form brought back to its starting value no longer counts, since frontend 908d05e5); closing a modal (« Fermer », cross, Échap, click outside) after typing in it asks « SAISIE NON ENREGISTRÉE » (Revenir à la saisie / Fermer sans enregistrer); F5 / Ctrl+R on an unsaved entry shows « ACTUALISER LA PAGE ? » instead of the browser warning (`page.reload()` is not affected); tested in 02 « Saisies non enregistrées » (Sauvegarder et quitter, draft resumed); since 344f7eda every unsaved form (patient file, antécédents, bilans, imaging, vaccination, modals) is kept as a draft on the computer and offered when the form is activated or the modal reopened (« SAISIE NON ENREGISTRÉE RETROUVÉE » Reprendre / Ignorer): `ignoreRecoveredDrafts()` answers Ignorer automatically on the test page (fixture) and must be called on every page opened by hand (`browser.newContext`); a test checking the resume removes it (`page.removeLocatorHandler(RECOVERED_DRAFT(page))`); several consultation drafts per patient (one banner line each); a new consultation left unsaved is kept as a local draft offered on return (banner Reprendre / Supprimer), dental chart included since 908d05e5, tested in 03-1; the browser's native beforeunload warning is accepted by the `beforeUnload` fixture so reloads in tests go through; creating a patient redirects to its medical dashboard (switching to the Dossier médical module) and may trigger the duplicate-detection panel; in the patient model `firstName` holds the family name and `lastName` the given name; Base patients opens the administrative file on row click, Dossier médical is "search first" and opens the medical dashboard; the consultation list « Tous les types » stays empty (no request) when the logged-in user has no default consultation type (the test admin has none) — intended: it fills once a type is chosen, so counts are read on the server (`/medical/stats`), not in that list.

## Configuration

- **Environment variables**: `BASE_URL`, `USER_EMAIL`, `USER_PASSWORD`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`. Loaded via `dotenv` in `playwright.config.ts`.
- **Multi-environment support**: three env files, none committed (`.env.local`, `.env.dev`, `.env.test`), selected at runtime via the `TEST_ENV` variable (`local`/`dev`/`test`) — see `npm run test:local|dev|test` above. Without `TEST_ENV` (e.g. plain `npx playwright test`, or CI), the config falls back to loading the legacy `.env` file. `TEST_ENV` values map to: `local` → local Docker backend, `dev` → icare-nestlabs-test.net, `test` → pro-icare.com.
- **Browser / projects**: Google Chrome (`channel: 'chrome'`), maximized window with `viewport: null` and `--force-device-scale-factor=1` (1920×1080 headless) so the app stays in its desktop layout (≥1300px). Projects: `setup` (login), `structure-app` (depends on `setup`), `caregiver-app`.
- **Reporters**: list (console), allure-playwright (to `allure-results/`), HTML (auto-generated to `playwright-report/`).
- **CI**: GitHub Actions workflow (`.github/workflows/playwright.yml`) runs manually only (Actions > Run workflow): the daily, push and pull-request triggers are disabled. Sends email notification with results via OVH SMTP. Secrets required: `BASE_URL`, `USER_EMAIL`, `USER_PASSWORD`, `SMTP_USERNAME`, `SMTP_PASSWORD`.

## Conventions

- Page Object files use the naming pattern `<name>.page.ts`.
- Locators prefer Playwright role-based selectors (`getByRole`) over CSS/XPath.
- Test steps use `test.step()` with French-language descriptions.
- The app UI is in French; selectors reference French labels (e.g., `"Se connecter"`, `"Rechercher par nom"`).

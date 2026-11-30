import { type Page } from '@playwright/test';
import { test, expect } from '../../fixtures/structure.fixture';
import { createDossierPatient, openDossier, DOSSIER_SETUP_TIMEOUT, type DossierPatient } from '../../fixtures/dossier-patient';
import { PortalPage } from '../../pages/structure/portal/portal.page';
import { CarePathwayPage } from '../../pages/structure/patient/care-pathway.page';
import { CarePathwayTemplatePage, ACT_DOMAINS, type CarePathwayTemplate, type SelectedActs } from '../../pages/structure/my-space/care-pathway-template.page';
import { ConsultationFormPage } from '../../pages/structure/consultation/consultation-form.page';
import { ADMIN_STORAGE_STATE } from '../../test-data/structure-users';
import { clearPrefilledConsultant } from '../../pages/structure/shared/consultant';
import { ignoreRecoveredDrafts } from '../../pages/structure/shared/unsaved-dialog';

test.setTimeout(300000);

// Parcours de soins créés par les tests (Administration > Paramètres > Parcours de soins),
// couvrant tous les types d'actes et tous les actes de leurs catalogues, puis démarrés sur une
// patiente dédiée. Mode série : les modèles sont supprimés à la fin.
const stamp = Date.now().toString().slice(-6);

const ALL_ACTS: CarePathwayTemplate = {
  name: `QA-TOUS-ACTES-${stamp}`,
  description: 'Une étape par type d\'acte, tous les actes de chaque catalogue',
  targetSex: 'Tous les sexes',
  startDateLabel: 'Début du suivi QA',
  steps: ACT_DOMAINS.map((domain, i) => ({ plannedPeriod: String(i * 7), groups: [{ domain, acts: 'all' as const }] })),
};

const COMBINED: CarePathwayTemplate = {
  name: `QA-COMBINE-${stamp}`,
  description: 'Une seule étape combinant tous les types d\'actes',
  targetSex: 'Femmes uniquement',
  steps: [{ plannedPeriod: '0', groups: ACT_DOMAINS.map(domain => ({ domain, acts: 'all' as const })) }],
};

const MEN_ONLY: CarePathwayTemplate = {
  name: `QA-HOMMES-${stamp}`,
  description: 'Parcours réservé aux hommes',
  targetSex: 'Hommes uniquement',
  steps: [{ plannedPeriod: '0', groups: [{ domain: 'Consultation', acts: 1 }] }],
};

const OTHER_SESSION: CarePathwayTemplate = {
  name: `QA-AUTRE-SESSION-${stamp}`,
  description: 'Créé depuis une autre session',
  targetSex: 'Tous les sexes',
  steps: [{ plannedPeriod: '0', groups: [{ domain: 'Vaccination', acts: 1 }] }],
};

// Tranche d'âge cible (bornes incluses) : les patients de test ont entre 18 et 90 ans
// (PatientDataGenerator). Modèles jamais démarrés, supprimés à la fin.
const AGE_IN: CarePathwayTemplate = {
  name: `QA-AGE-IN-${stamp}`,
  description: 'Proposé de 0 à 120 ans',
  targetSex: 'Tous les sexes',
  targetMinAge: 0,
  targetMaxAge: 120,
  steps: [{ plannedPeriod: '0', groups: [{ domain: 'Vaccination', acts: 1 }] }],
};

const AGE_MIN_OUT: CarePathwayTemplate = {
  name: `QA-AGE-MIN-${stamp}`,
  description: 'Proposé à partir de 100 ans',
  targetSex: 'Tous les sexes',
  targetMinAge: 100,
  steps: [{ plannedPeriod: '0', groups: [{ domain: 'Vaccination', acts: 1 }] }],
};

const AGE_MAX_OUT: CarePathwayTemplate = {
  name: `QA-AGE-MAX-${stamp}`,
  description: "Proposé jusqu'à 10 ans",
  targetSex: 'Tous les sexes',
  targetMaxAge: 10,
  steps: [{ plannedPeriod: '0', groups: [{ domain: 'Vaccination', acts: 1 }] }],
};

const AGE_TEMPLATES = [AGE_IN, AGE_MIN_OUT, AGE_MAX_OUT];

// Parcours de vaccination du bloc « vaccinal et archives » : créé par le test (aucun modèle de
// référence supposé en base), archivé puis désactivé à la fin
const VACCINAL: CarePathwayTemplate = {
  name: `QA-VACCINAL-${stamp}`,
  description: 'Parcours de vaccination créé par les tests',
  targetSex: 'Tous les sexes',
  steps: [{ plannedPeriod: '0', groups: [{ domain: 'Vaccination', acts: 1 }] }],
};

const isoDate = (days = 0) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); };

async function openTemplates(page: Page) {
  await new PortalPage(page).enterModule('Administration');
  const templates = new CarePathwayTemplatePage(page);
  await templates.open();
  return templates;
}

async function openPatientFile(page: Page, patient: DossierPatient) {
  await new PortalPage(page).enterModule('Dossier médical');
  await openDossier(page, patient);
  // Les tuiles de la carte "Parcours de soins" se chargent après le dossier : sans cette attente,
  // un lien vérifié trop tôt est absent (et une absence vérifiée trop tôt passe à tort).
  await page.locator('.pathway-actions .qa-btn').first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => {});
  // Au-delà de 10 types, la carte n'affiche que les premiers : tout afficher pour vérifier chaque tuile.
  // Les parcours du patient arrivent après les premières tuiles : on attend la fin des chargements
  // avant de chercher « Voir tous », puis on vérifie que la liste est bien dépliée.
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
  const showAll = page.getByRole('button', { name: /Voir tous les parcours/ });
  // Le bouton peut apparaître après la fin des chargements réseau : courte attente
  await showAll.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
  if (await showAll.isVisible()) {
    await showAll.click();
    await expect(page.getByRole('button', { name: /^\s*Réduire\s*$/ }), 'Liste des parcours dépliée').toBeVisible();
  }
}

/** Bouton (lien actif ou bouton grisé) d'un type de parcours dans la carte "Parcours de soins". */
const pathwayButton = (page: Page, name: string) =>
  page.locator('.pathway-actions .qa-btn').filter({ hasText: name });

/** Vérifie l'aperçu des étapes (écran de démarrage) : nombre d'étapes et actes de chacune. */
async function expectPreview(page: Page, selected: SelectedActs) {
  const steps = page.locator('ul.iq-timeline > li');
  await expect(steps).toHaveCount(selected.length);
  for (let i = 0; i < selected.length; i++) {
    for (const act of selected[i]) {
      await expect(steps.nth(i), `Étape ${i + 1} : acte "${act}"`).toContainText(act, { ignoreCase: true });
    }
  }
}

/** Démarre le parcours (date du jour + premier praticien) et vérifie le nombre d'étapes créées. */
async function startPathway(page: Page, stepCount: number) {
  const carePathway = new CarePathwayPage(page);
  await carePathway.fillStartForm(isoDate());
  await carePathway.start();
  await expect(page.getByRole('button', { name: /^Étape \d+$/ })).toHaveCount(stepCount);
}

/**
 * Nettoyage d'un modèle démarré : un modèle qui a servi n'est jamais supprimé, et ne peut être
 * désactivé qu'une fois tous ses parcours archivés (sinon il reste actif et s'accumule en base à
 * chaque exécution). Archive le parcours en cours du patient, puis désactive le modèle.
 */
async function archiveThenDeactivate(page: Page, patient: DossierPatient, name: string) {
  await test.step(`Archiver le parcours ${name}`, async () => {
    await openPatientFile(page, patient);
    await page.getByRole('link', { name: new RegExp(`${name}\\s*Voir le parcours`) }).first().click();
    await page.waitForURL('**/patient/patient-care-pathway-detail/**');
    await expect(page.locator('.pw-hero')).toBeVisible({ timeout: 30000 });
    await page.locator('.pw-actions-bar').getByRole('button', { name: /^\W*Archiver\b/ }).click();
    // Parcours paramétré (non prénatal) : archivage sur simple confirmation, sans issue de grossesse
    const modal = page.locator('#obstetrical');
    await expect(modal).toBeVisible();
    await expect(modal.getByText(/Confirmez-vous l'archivage du parcours/)).toBeVisible();
    await modal.getByRole('button', { name: /^\W*Enregistrer\s*$/ }).click();
    await page.waitForURL('**/patient/patient-care-pathway-list/**', { timeout: 30000 });
  });
  await test.step(`Désactiver le modèle ${name}`, async () => {
    const templates = await openTemplates(page);
    await expect(templates.deactivateButton(name), 'Désactivation possible une fois archivé').toBeEnabled({ timeout: 15000 });
    await templates.deactivate(name);
  });
}

test.describe('Module Dossier médical — Parcours de soins paramétrés', () => {
  test.describe.configure({ mode: 'serial' });
  let patient: DossierPatient;
  let allActs: SelectedActs = [];
  let combined: SelectedActs = [];

  let man: DossierPatient;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(DOSSIER_SETUP_TIMEOUT * 2);
    patient = await createDossierPatient(browser);
    man = await createDossierPatient(browser, 'HOMME');
  });

  test.beforeEach(async ({ portal }) => {
    await portal.goto();
  });

  test('Créer un parcours couvrant tous les actes de chaque type (4 étapes) et le démarrer', async ({ page }) => {
    const carePathway = new CarePathwayPage(page);

    await test.step('Paramétrer le modèle : 1 étape par type d\'acte, tous les actes', async () => {
      const templates = await openTemplates(page);
      allActs = await templates.create(ALL_ACTS);
      for (let i = 0; i < ACT_DOMAINS.length; i++) {
        expect(allActs[i].length, `Actes du type ${ACT_DOMAINS[i]}`).toBeGreaterThan(0);
      }
    });

    await test.step('Le parcours est proposé dans le dossier de la patiente', async () => {
      await openPatientFile(page, patient);
      await expect(carePathway.startLink(ALL_ACTS.name)).toHaveCount(1, { timeout: 30000 });
    });

    await test.step("Vérifier l'aperçu : 4 étapes et tous les actes", async () => {
      await carePathway.openStartForm(ALL_ACTS.name);
      await expect(page.getByText(ALL_ACTS.startDateLabel!).first(), 'Libellé de date de début paramétré').toBeVisible();
      await expectPreview(page, allActs);
    });

    await test.step('Démarrer le parcours : 4 étapes créées', async () => {
      await startPathway(page, 4);
    });
  });

  test('Créer un parcours combinant tous les types en une étape (femmes) et le démarrer', async ({ page }) => {
    const carePathway = new CarePathwayPage(page);

    await test.step('Paramétrer le modèle : 1 étape, 4 types d\'actes, tous les actes', async () => {
      const templates = await openTemplates(page);
      combined = await templates.create(COMBINED);
      expect(combined[0].length).toBe(allActs.flat().length);
    });

    await test.step('Proposé à la patiente, aperçu complet, démarrage', async () => {
      await openPatientFile(page, patient);
      await carePathway.openStartForm(COMBINED.name);
      await expectPreview(page, combined);
      await startPathway(page, 1);
    });
  });

  test("Un parcours réservé aux hommes n'est ni proposé ni grisé pour une patiente", async ({ page }) => {
    const carePathway = new CarePathwayPage(page);
    const templates = await openTemplates(page);
    await templates.create(MEN_ONLY);
    await openPatientFile(page, patient);
    await expect(page.getByRole('heading', { name: /Parcours de soins/ })).toBeVisible();
    await expect(carePathway.startLink(MEN_ONLY.name)).toHaveCount(0);
    // Sexe cible différent : le parcours est caché, pas seulement grisé
    await expect(pathwayButton(page, MEN_ONLY.name)).toHaveCount(0);
  });

  test('Un parcours en cours n\'est plus proposé au démarrage', async ({ page }) => {
    const carePathway = new CarePathwayPage(page);
    await openTemplates(page); // rafraîchit le cache des modèles dans ce navigateur
    await openPatientFile(page, patient);
    await expect(carePathway.startLink(ALL_ACTS.name)).toHaveCount(0);
    await expect(carePathway.startLink(COMBINED.name)).toHaveCount(0);
    // En cours : toujours affiché, mais grisé
    await expect(pathwayButton(page, ALL_ACTS.name)).toBeDisabled({ timeout: 30000 });
  });

  // ---------------- Patient homme : parcours selon le sexe cible du modèle ----------------
  test('La carte "Parcours de soins" est affichée pour un patient homme', async ({ page }) => {
    await openTemplates(page);
    await openPatientFile(page, man);
    await expect(page.getByRole('banner').getByText('HOMME', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Parcours de soins/ })).toBeVisible();
  });

  test('Un parcours réservé aux hommes est proposé à un patient homme (aperçu de démarrage)', async ({ page }) => {
    const carePathway = new CarePathwayPage(page);
    await openTemplates(page);
    await openPatientFile(page, man);
    await expect(carePathway.startLink(MEN_ONLY.name)).toHaveCount(1, { timeout: 30000 });
    await carePathway.openStartForm(MEN_ONLY.name);
    await expect(page.locator('ul.iq-timeline > li')).toHaveCount(1);
  });

  test("Un parcours réservé aux femmes n'est ni proposé ni grisé pour un patient homme", async ({ page }) => {
    const carePathway = new CarePathwayPage(page);
    await openTemplates(page);
    await openPatientFile(page, man);
    await expect(page.getByRole('heading', { name: /Parcours de soins/ })).toBeVisible();
    await expect(carePathway.startLink(COMBINED.name)).toHaveCount(0);
    await expect(pathwayButton(page, COMBINED.name)).toHaveCount(0);
  });

  test('Un parcours pour tous les sexes, en cours chez une patiente, reste proposé à un patient homme', async ({ page }) => {
    const carePathway = new CarePathwayPage(page);
    await openTemplates(page);
    await openPatientFile(page, man);
    await expect(carePathway.startLink(ALL_ACTS.name)).toHaveCount(1, { timeout: 30000 });
  });

  // ---------------- Tranche d'âge cible du modèle ----------------
  test("Paramétrer des parcours avec une tranche d'âge : affichée dans la liste", async ({ page }) => {
    const templates = await openTemplates(page);
    for (const template of AGE_TEMPLATES) {
      await test.step(`Parcours ${template.name} (${template.description})`, async () => templates.create(template));
    }
    await expect(templates.ageRange(AGE_IN.name)).toHaveText(/^\s*0 - 120 ans\s*$/);
    await expect(templates.ageRange(AGE_MIN_OUT.name)).toHaveText(/^\s*À partir de 100 ans\s*$/);
    await expect(templates.ageRange(AGE_MAX_OUT.name)).toHaveText(/^\s*Jusqu'à 10 ans\s*$/);
    // Sans restriction d'âge : pas de ligne de tranche d'âge
    await expect(templates.ageRange(ALL_ACTS.name)).toHaveCount(0);
  });

  test("Un parcours n'est proposé qu'aux patients de sa tranche d'âge", async ({ page }) => {
    const carePathway = new CarePathwayPage(page);
    await openTemplates(page);
    for (const who of [patient, man]) {
      await test.step(`Dossier de ${who.firstName} ${who.lastName}`, async () => {
        await openPatientFile(page, who);
        await expect(carePathway.startLink(AGE_IN.name), 'Dans la tranche (bornes incluses) : proposé').toHaveCount(1, { timeout: 30000 });
        // Hors tranche : caché, pas seulement grisé (comme le sexe cible)
        for (const template of [AGE_MIN_OUT, AGE_MAX_OUT]) {
          await expect(pathwayButton(page, template.name), `${template.description} : non proposé`).toHaveCount(0);
        }
      });
    }
  });

  test("Un âge maximum inférieur à l'âge minimum est refusé", async ({ page }) => {
    const templates = await openTemplates(page);
    await templates.openNew();
    await templates.modal.locator('[formcontrolname="targetMinAge"]').fill('50');
    await templates.modal.locator('[formcontrolname="targetMaxAge"]').fill('40');
    await expect(templates.modal.getByText("L'âge maximum doit être supérieur ou égal à l'âge minimum")).toBeVisible();
    await expect(templates.modal.locator('[formcontrolname="targetMaxAge"]')).toHaveClass(/is-invalid/);
    await templates.modal.getByRole('button', { name: /Fermer/ }).click();
  });

  test('Modifier un parcours non utilisé : ajouter une étape et changer la description', async ({ page }) => {
    const templates = await openTemplates(page);
    await templates.openEdit(MEN_ONLY.name);
    const acts = await templates.addStepAndDescribe('Description modifiée QA', { plannedPeriod: '30', groups: [{ domain: 'Bilan', acts: 1 }] });
    expect(acts).toHaveLength(1);
    await templates.save();
    await expect(templates.row(MEN_ONLY.name)).toContainText('2 étape(s) configurée(s)');
    await expect(templates.row(MEN_ONLY.name)).toContainText('Description modifiée QA');
  });

  test("Un parcours utilisé est verrouillé : type et étapes figés", async ({ page }) => {
    // Un parcours patient retrouve son modèle par le type : type et étapes d'un modèle utilisé (en
    // cours ou archivé) ne sont plus modifiables ; description, sexe cible et libellé de date le restent.
    const templates = await openTemplates(page);
    await expect(templates.usage(ALL_ACTS.name), "Ligne d'utilisation").toContainText('Utilisé par 1 parcours (dont 1 en cours)');
    await expect(templates.usage(ALL_ACTS.name).locator('.ri-lock-line'), 'Cadenas affiché').toBeVisible();
    await templates.openEdit(ALL_ACTS.name);
    await expect(templates.modal.locator('.locked-notice'), 'Bandeau de verrouillage').toContainText(/utilisé par 1 parcours/);
    await expect(templates.modal.locator('[formcontrolname="careplanType"]'), 'Type figé').toBeDisabled();
    await expect(templates.modal.getByRole('button', { name: /Ajouter une étape/ }), "Pas d'ajout d'étape").toHaveCount(0);
    await expect(templates.modal.getByRole('button', { name: /Ajouter un type d'acte/ }), "Pas d'ajout de type d'acte").toHaveCount(0);
    await expect(templates.modal.locator('.btn-remove-step, .btn-remove-act-group'), 'Pas de suppression').toHaveCount(0);
    const acts = templates.modal.locator('ng-select[formcontrolname="acts"]');
    await expect(acts).toHaveCount(ACT_DOMAINS.length);
    for (let i = 0; i < ACT_DOMAINS.length; i++) {
      await expect(acts.nth(i), `Étape ${i + 1} : actes figés`).toHaveClass(/ng-select-disabled/);
    }
    await templates.modal.getByRole('button', { name: /Fermer/ }).click();
  });

  test("La description d'un parcours utilisé reste modifiable", async ({ page }) => {
    // Type et étapes renvoyés inchangés : le backend n'applique le 409 ACTIVE_CAREPLANS_LINKED qu'à un
    // changement de structure.
    const templates = await openTemplates(page);
    await templates.openEdit(ALL_ACTS.name);
    const description = `${ALL_ACTS.description} (modifiée)`;
    await templates.modal.locator('[formcontrolname="description"]').fill(description);
    await templates.save();
    await expect(templates.row(ALL_ACTS.name), 'Description enregistrée').toContainText(description);
    await expect(templates.row(ALL_ACTS.name), 'Étapes inchangées').toContainText(`${ALL_ACTS.steps.length} étape(s) configurée(s)`);
  });

  // Archivage automatique (2026-11-20) : délai en jours après la date de fin prévue, vide = jamais,
  // modifiable même sur un modèle utilisé ; le backend archive chaque nuit les parcours en retard.
  test("L'archivage automatique d'un parcours utilisé est paramétrable : affiché dans la liste et sur le parcours en cours", async ({ page }) => {
    const templates = await openTemplates(page);
    const delay = templates.modal.locator('[formcontrolname="autoArchiveDelayDays"]');
    const archiveLine = () => templates.row(ALL_ACTS.name).locator('.cpt-row-meta').filter({ hasText: /Archivage automatique/ });
    // Le parcours lit le délai dans le cache des modèles (localStorage « careplantemplates »), rafraîchi
    // par un appel séparé après l'enregistrement : l'attendre avant d'ouvrir le parcours
    const waitTemplatesCache = (expected: number | null) => expect.poll(() => page.evaluate(name =>
      (JSON.parse(localStorage.getItem('careplantemplates') ?? '[]') as { careplanType?: string; autoArchiveDelayDays?: number | null }[])
        .find(t => t.careplanType === name)?.autoArchiveDelayDays ?? null, ALL_ACTS.name),
    { message: 'Cache des modèles rafraîchi', timeout: 15000 }).toBe(expected);
    /** Date d'archivage affichée sur le parcours en cours de la patiente (null : ligne absente). */
    const pathwayArchiveDate = async (): Promise<Date | null> => {
      await openPatientFile(page, patient);
      await page.getByRole('link', { name: new RegExp(`${ALL_ACTS.name}\\s*Voir le parcours`) }).first().click();
      await page.waitForURL('**/patient/patient-care-pathway-detail/**');
      await expect(page.locator('.pw-hero')).toBeVisible({ timeout: 20000 });
      await expect(page.locator('.pw-info-line').first()).toBeVisible();
      const line = page.locator('.pw-info-line').filter({ hasText: 'Archivage automatique' });
      if (!await line.count()) return null;
      const [, d, m, y] = (await line.innerText()).match(/après le (\d{2})\/(\d{2})\/(\d{4})/) ?? [];
      expect(d, 'Date d\'archivage affichée').toBeTruthy();
      return new Date(Date.UTC(+y, +m - 1, +d));
    };
    let date30: Date | null = null;
    // Un échec en cours de route laisserait le délai sur le modèle (archivage nocturne réel) : on le vide à la fin
    let delaySaved = false;
    try {

    await test.step('Délai de 30 jours enregistré sur le modèle utilisé', async () => {
      await templates.openEdit(ALL_ACTS.name);
      await expect(delay, 'Pas de délai par défaut').toHaveValue('');
      await delay.fill('30');
      delaySaved = true;
      await templates.save();
      await expect(archiveLine(), 'Délai affiché dans la liste').toHaveText(/Archivage automatique 30 jours après la date de fin prévue/);
      await expect(templates.row(ALL_ACTS.name), 'Étapes inchangées').toContainText(`${ALL_ACTS.steps.length} étape(s) configurée(s)`);
      await templates.openEdit(ALL_ACTS.name);
      await expect(delay, 'Délai relu dans le modèle').toHaveValue('30');
      await templates.modal.getByRole('button', { name: /Fermer/ }).click();
      await waitTemplatesCache(30);
    });

    await test.step("Parcours en cours de la patiente : date d'archivage automatique affichée", async () => {
      date30 = await pathwayArchiveDate();
      expect(date30, "Ligne d'archivage automatique sur le parcours").not.toBeNull();
    });

    await test.step('Délai 0 : archivage dès la date de fin prévue passée, 30 jours plus tôt sur le parcours', async () => {
      const again = await openTemplates(page);
      await again.openEdit(ALL_ACTS.name);
      await delay.fill('0');
      await again.save();
      await expect(archiveLine()).toHaveText(/Archivage automatique dès la date de fin prévue passée/);
      await waitTemplatesCache(0);
      const date0 = await pathwayArchiveDate();
      expect(date0, "Ligne d'archivage automatique sur le parcours").not.toBeNull();
      expect(Math.round((date30!.getTime() - date0!.getTime()) / 86400000), 'Écart entre délai 30 et délai 0 (jours)').toBe(30);
    });

    await test.step('Délai vidé : plus d\'archivage automatique, ligne masquée partout', async () => {
      const again = await openTemplates(page);
      await again.openEdit(ALL_ACTS.name);
      await delay.fill('');
      await again.save();
      await expect(archiveLine(), 'Ligne masquée dans la liste').toHaveCount(0);
      delaySaved = false;
      await waitTemplatesCache(null);
      expect(await pathwayArchiveDate(), 'Ligne masquée sur le parcours').toBeNull();
    });

    } finally {
      if (delaySaved) await test.step('Nettoyage : délai vidé après un échec', async () => {
        const again = await openTemplates(page);
        await again.openEdit(ALL_ACTS.name);
        await delay.fill('');
        await again.save();
      });
    }
  });

  test("Un délai d'archivage automatique négatif est refusé", async ({ page }) => {
    const templates = await openTemplates(page);
    await templates.openNew();
    const delay = templates.modal.locator('[formcontrolname="autoArchiveDelayDays"]');
    await delay.fill('-1');
    await expect(templates.modal.getByText('Le délai ne peut pas être négatif')).toBeVisible();
    await expect(delay).toHaveClass(/is-invalid/);
    await templates.modal.getByRole('button', { name: /Fermer/ }).click();
  });

  test("Enregistrer un parcours sans type ni description est refusé", async ({ page }) => {
    const templates = await openTemplates(page);
    await templates.section.getByRole('button', { name: /Nouveau type de parcours/ }).click();
    await expect(templates.modal).toBeVisible();
    // Frontend 344f7eda : le type n'est plus prérempli (« PRENATAL » auparavant) pour un nouveau modèle
    await expect(templates.modal.locator('[formcontrolname="careplanType"]'), 'Type non prérempli').toHaveValue('');
    await templates.modal.getByRole('button', { name: /Enregistrer/ }).click();
    await expect(templates.modal.getByText('Le type de parcours est obligatoire')).toBeVisible();
    await expect(templates.modal.getByText('La description est obligatoire')).toBeVisible();
    await expect(templates.modal, 'Le formulaire reste ouvert').toBeVisible();
    await templates.modal.getByRole('button', { name: /Fermer/ }).click();
  });

  test('Les consultations sans spécialité disponible ne sont pas proposées dans un parcours', async ({ page }) => {
    // Leur formulaire d'étape s'ouvrirait avec Spécialité et Type vides (non préremplissables)
    const blocked = ['Sage-Femme', 'Contrôle', 'Infirmière'];
    const templates = await openTemplates(page);
    await templates.section.getByRole('button', { name: /Nouveau type de parcours/ }).click();
    await expect(templates.modal).toBeVisible();
    const step = templates.modal.locator('.step-card').first();
    if (await step.locator('.act-group').count() === 0) await step.getByRole('button', { name: /Ajouter un type d'acte/ }).click();
    const group = step.locator('.act-group').first();
    await group.locator('ng-select[formcontrolname="domain"] .ng-select-container').click();
    await templates.modal.locator('.ng-dropdown-panel .ng-option').filter({ hasText: /^\s*Consultation\s*$/ }).first().click();

    // Frontend 344f7eda : le message « Non proposées (aucune spécialité disponible) » est retiré ;
    // les consultations sans spécialité restent simplement absentes de la liste.
    await expect(group.getByText(/Non proposées/), 'Message « Non proposées » retiré').toHaveCount(0);

    await group.locator('ng-select[formcontrolname="acts"] .ng-select-container').click();
    const options = templates.modal.locator('.ng-dropdown-panel .ng-option');
    await expect(options.first()).toBeVisible();
    const labels = (await options.allTextContents()).map(t => t.replace(/\s+/g, ' ').trim().toLowerCase());
    expect(labels.length, 'Consultations proposées').toBeGreaterThan(0);
    for (const name of blocked) expect(labels, `"${name}" non proposée`).not.toContain(name.toLowerCase());
    await group.locator('ng-select[formcontrolname="acts"] .ng-arrow-wrapper').click();
    await templates.modal.getByRole('button', { name: /Fermer/ }).click();
  });

  test('Un parcours créé depuis une autre session est proposé sans reconnexion', async ({ page, browser }) => {
    // Les modèles de parcours sont rechargés avec les autres référentiels peu après l'ouverture
    // d'un module (ModuleService.refreshConfigCaches) : pas besoin de se reconnecter
    const other = await browser.newContext({ baseURL: process.env.BASE_URL, storageState: ADMIN_STORAGE_STATE, viewport: null, ignoreHTTPSErrors: true });
    try {
      const otherPage = await other.newPage();
      await ignoreRecoveredDrafts(otherPage);
      await new PortalPage(otherPage).goto();
      await (await openTemplates(otherPage)).create(OTHER_SESSION);
    } finally {
      await other.close();
    }
    await openPatientFile(page, patient);
    await expect(new CarePathwayPage(page).startLink(OTHER_SESSION.name)).toHaveCount(1, { timeout: 5000 });
  });

  test("Un parcours en cours chez un patient ne peut être ni supprimé ni désactivé", async ({ page }) => {
    // Les modèles démarrés sur la patiente de test restent donc actifs en base (fin de parcours =
    // formulaire obstétrical).
    const templates = await openTemplates(page);
    for (const template of [ALL_ACTS, COMBINED]) {
      await expect(templates.deleteButton(template.name), `${template.name} : pas de suppression`).toHaveCount(0);
      const deactivate = templates.deactivateButton(template.name);
      await expect(deactivate, `${template.name} : désactivation grisée`).toBeDisabled();
      await expect(deactivate).toHaveAttribute('title', /archivez-les avant de désactiver/);
      await expect(templates.status(template.name)).toHaveText('Actif');
    }
  });

  test("La suppression d'un parcours non utilisé confirme le succès et met à jour la liste", async ({ page }) => {
    // Modèle jamais démarré : seul cas où la suppression est proposée ; elle est définitive (absent
    // des actifs comme des désactivés).
    const templates = await openTemplates(page);
    await expect(templates.usage(MEN_ONLY.name)).toHaveText(/^\s*Jamais utilisé\s*$/);
    await expect(templates.deactivateButton(MEN_ONLY.name), 'Désactivation possible').toBeEnabled();
    await templates.deleteButton(MEN_ONLY.name).click();
    const warning = page.locator('.warning-modal-card');
    await expect(warning, 'Avertissement de suppression définitive').toContainText(/supprimer définitivement/);
    await warning.getByRole('button', { name: /^Fermer$/ }).click();
    await expect(warning).toBeHidden();
    await expect(templates.row(MEN_ONLY.name), 'Annulation : modèle conservé').toHaveCount(1);
    await templates.remove(MEN_ONLY.name);
    await templates.filterStatus('Tous');
    await expect(templates.row(MEN_ONLY.name), 'Supprimé définitivement (pas désactivé)').toHaveCount(0);
  });

  test('Supprimer les parcours non utilisés', async ({ page }) => {
    const templates = await openTemplates(page);
    for (const template of [MEN_ONLY, OTHER_SESSION, ...AGE_TEMPLATES]) {
      if (await templates.row(template.name).count() > 0) {
        await test.step(`Supprimer ${template.name}`, async () => templates.remove(template.name));
      }
    }
    // Modèles QA jamais démarrés (donc supprimables) laissés par une exécution précédente interrompue
    const leftovers = templates.section.locator('.cpt-row')
      .filter({ has: page.locator('button.cpt-btn--danger') })
      .locator('.cpt-row-title')
      .filter({ hasText: /^\s*QA-(HOMMES|AUTRE-SESSION|AGE-IN|AGE-MIN|AGE-MAX)-\d{6}/ });
    for (const title of await leftovers.allTextContents()) {
      const name = title.trim().split(/\s+/)[0];
      await test.step(`Supprimer le reliquat ${name}`, async () => templates.remove(name));
    }
  });

  test('Archiver les parcours démarrés puis désactiver leurs modèles', async ({ page }) => {
    // Après le contrôle « en cours : ni supprimé ni désactivé » : sans ce nettoyage, ces modèles
    // resteraient actifs en base à chaque exécution
    test.setTimeout(Number(process.env.SLOWMO) > 0 ? 1800000 : 300000);
    for (const template of [ALL_ACTS, COMBINED]) await archiveThenDeactivate(page, patient, template.name);
  });
});

// ======================================================================
// Parcours de vaccination et archives : patiente dédiée, modèle créé par le test. Le cas
// d'exception passe avant le démarrage, car un parcours en cours désactive son bouton de démarrage.
// ======================================================================
test.describe('Module Dossier médical — Parcours vaccinal et archives', () => {
  test.describe.configure({ mode: 'serial' });
  let patient: DossierPatient;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(DOSSIER_SETUP_TIMEOUT);
    patient = await createDossierPatient(browser);
  });

  test.beforeEach(async ({ portal }) => {
    await portal.goto();
  });

  test('Paramétrer un parcours de vaccination', async ({ page }) => {
    const templates = await openTemplates(page);
    await templates.create(VACCINAL);
    await openPatientFile(page, patient);
    await expect(new CarePathwayPage(page).startLink(VACCINAL.name), 'Proposé dans le dossier').toHaveCount(1, { timeout: 30000 });
  });

  test('Démarrer un parcours vaccinal sans date ni praticien est refusé', async ({ page }) => {
    await openPatientFile(page, patient);
    const carePathway = new CarePathwayPage(page);
    await carePathway.openStartForm(VACCINAL.name);
    await page.locator('#startDate').fill('');
    // Praticien prérempli si l'utilisateur connecté est soignant (selon la structure)
    await clearPrefilledConsultant(page.locator('body'));
    await carePathway.startButton.click();
    // Date de début : message "<libellé de la date> est obligatoire" (libellé paramétrable)
    await expect(page.locator('.invalid-feedback').filter({ hasText: /est obligatoire/ }).first()).toBeVisible();
    // Libellé de l'application : "Le patricien est obligatoire" (sic)
    await expect(page.getByText(/Le pa(t)?ricien est obligatoire|Le praticien est obligatoire/)).toBeVisible();
    await expect(page).toHaveURL(/\/patient\/create-careplan\//);
  });

  test('Démarrer un parcours vaccinal', async ({ page }) => {
    await openPatientFile(page, patient);
    const carePathway = new CarePathwayPage(page);
    // Résumé patient volontairement lent : « Démarrer » est cliqué avant son retour. Les étapes du
    // modèle ne dépendaient que de ce retour : le parcours était alors enregistré sans aucune étape
    // (corrigé dans le frontend, ada84142). start() vérifie que le détail affiche « Étape 1 ».
    await page.route('**/patients/*/summary', async route => {
      await new Promise(resolve => setTimeout(resolve, 8000));
      await route.continue().catch(() => {});
    });
    await carePathway.openStartForm(VACCINAL.name);
    await carePathway.fillStartForm(new Date().toISOString().split('T')[0]);
    await carePathway.start();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('Le parcours vaccinal en cours est affiché et ne peut plus être redémarré', async ({ page }) => {
    await openPatientFile(page, patient);
    await expect(page.getByRole('link', { name: new RegExp(`${VACCINAL.name}\\s*Voir le parcours`) }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp(VACCINAL.name) }).first()).toBeDisabled();
  });

  test('Consulter les archives des parcours de soins', async ({ page }) => {
    await openPatientFile(page, patient);
    await new CarePathwayPage(page).openArchivesFromDashboard();
    for (const column of ['Type', 'Médecin', 'Date enregistrement', 'État', 'Date clôture', 'Actions']) {
      await expect(page.getByRole('columnheader', { name: column, exact: true })).toBeVisible();
    }
  });

  test('Archiver le parcours de vaccination puis désactiver son modèle', async ({ page }) => {
    await archiveThenDeactivate(page, patient, VACCINAL.name);
  });
});

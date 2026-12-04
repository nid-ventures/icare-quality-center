import { type Page, type Locator } from '@playwright/test';
import { test, expect } from '../../fixtures/structure.fixture';
import { createDossierPatient, openDossier, DOSSIER_SETUP_TIMEOUT, type DossierPatient } from '../../fixtures/dossier-patient';
import { DossierSearchPage } from '../../pages/structure/patient/dossier-search.page';
import { ImagerieDashboardPage, type ImagingActeKind } from '../../pages/structure/imagerie/imagerie-dashboard.page';
import { ConsultationFormPage, type FieldSpec, type FilledValues } from '../../pages/structure/consultation/consultation-form.page';
import { ImagingWorklistPage } from '../../pages/structure/imagerie/imaging-worklist.page';
import { PortalPage } from '../../pages/structure/portal/portal.page';
import { ImagingDataGenerator } from '../../pages/structure/generator/imaging-data-generator';
import { isoDate } from '../../test-data/consultation-fields';

test.setTimeout(300000);

/** Fichier joint de test (PDF minimal généré en mémoire). */
const attachment = (name: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%QA iCare\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n') });

/** Compte rendu Word (.docx) : seul le type MIME compte pour l'application. */
const wordAttachment = (name: string) => ({ name, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('PK\u0003\u0004 QA iCare compte rendu') });

/** PDF de `mb` Mo (taille seule vérifiée par l'application). */
const pdfOfSize = (name: string, mb: number) => ({ name, mimeType: 'application/pdf', buffer: Buffer.alloc(Math.round(mb * 1024 * 1024), 0x20) });

/** Vraie photo PNG de plus de 2 Mo (bruit aléatoire, peu compressible), dessinée dans le navigateur. */
async function heavyPhoto(page: Page): Promise<Buffer> {
  const base64 = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1400;
    canvas.height = 1400;
    const context = canvas.getContext('2d')!;
    const image = context.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < image.data.length; i++) image.data[i] = i % 4 === 3 ? 255 : Math.floor(Math.random() * 256);
    context.putImageData(image, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(base64, 'base64');
}

/**
 * Fichiers choisis avec leur type exact, même vide : setInputFiles remplace un type vide par
 * application/octet-stream, alors que le navigateur n'en donne aucun pour un .dcm.
 */
async function setFilesKeepingType(input: Locator, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await input.evaluate((el: HTMLInputElement, list) => {
    const transfer = new DataTransfer();
    for (const f of list) {
      const bytes = Uint8Array.from(atob(f.b64), c => c.charCodeAt(0));
      transfer.items.add(new File([bytes], f.name, { type: f.mimeType }));
    }
    el.files = transfer.files;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, files.map(f => ({ name: f.name, mimeType: f.mimeType, b64: f.buffer.toString('base64') })));
}

// Champs généraux, communs aux 4 types et modifiables après création (app-imaging-item / echographie-simple-item)
const generalFields = (v: 1 | 2, withExamDate = true): FieldSpec[] => [
  { name: 'caregiverId', kind: 'select', index: v === 1 ? 0 : 1 },
  { name: 'date', kind: 'date', value: isoDate(v === 1 ? -3 : -2) },
  ...(withExamDate ? [{ name: 'dateExam', kind: 'date', value: isoDate(v === 1 ? -1 : 0) } as FieldSpec] : []),
  { name: 'region', kind: 'select', index: v === 1 ? 0 : 1 },
];

// Scanner, IRM et radiographie : à la création, l'application n'affiche que les champs généraux, le compte-rendu,
// les actes à facturer et les pièces jointes ; tous les paramètres techniques (protocole, contraste,
// kV, séquences, incidence, résultats…) sont masqués dans les formulaires (attribut hidden).
type ImagingType = {
  kind: ImagingActeKind;
  key: 'scanner' | 'irm' | 'radiographie';
  label: string;
  createRoot: string;
  submit: RegExp;
};

const TYPES: ImagingType[] = [
  { kind: 'SCANNER', key: 'scanner', label: 'Scanner', createRoot: 'app-scanner-static', submit: /Enregistrer le scanner/ },
  { kind: 'IRM', key: 'irm', label: 'IRM', createRoot: 'app-irm-static', submit: /Enregistrer l'IRM|Enregistrer/ },
  { kind: 'RADIOGRAPHIE', key: 'radiographie', label: 'Radiographie', createRoot: 'app-radiographie-static', submit: /Enregistrer la radiographie|Enregistrer/ },
];

// Compte-rendu libre (scanner, IRM, radiographie), enregistré dans « conclusion » : à la création et à la modification
const reportField = (v: 1 | 2, key: string): FieldSpec[] => [
  { name: 'conclusion', kind: 'textarea', value: `Compte-rendu ${key} QA${v === 2 ? ' (modifié)' : ''}` },
];

const billableActs: FieldSpec[] = [{ name: 'billableActs', kind: 'multiselect', count: 1 }];

// Fiche d'un foetus (échographie obstétricale)
const foetusFields = (n: number): FieldSpec[] => [
  { name: 'presentation', kind: 'text', value: `Céphalique F${n}` },
  { name: 'epf', kind: 'text', value: `${1500 + n * 10} g` },
  { name: 'placenta', kind: 'text', value: `Antérieur F${n}` },
  { name: 'la', kind: 'text', value: `Normal F${n}` },
  { name: 'lcc', kind: 'text', value: `${60 + n} mm` },
  { name: 'cn', kind: 'text', value: `${2 + n} mm` },
  { name: 'bip', kind: 'text', value: `${75 + n} mm` },
  { name: 'ca', kind: 'text', value: `${260 + n} mm` },
  { name: 'lf', kind: 'text', value: `${55 + n} mm` },
  { name: 'opn', kind: 'text', value: `Présents F${n}` },
  { name: 'morphologie', kind: 'text', value: `Sans anomalie F${n}` },
  { name: 'conclusion', kind: 'textarea', value: `Foetus ${n} : croissance harmonieuse QA` },
];

const confirm = async (page: Page) => {
  const button = page.getByRole('button', { name: /^\W*Confirmer$/ }).last();
  await expect(button).toBeVisible({ timeout: 10000 });
  await button.click();
  await expect(button).toBeHidden({ timeout: 30000 });
};

/**
 * Confirme une modification et attend le message de succès du serveur : sans cette attente, le test
 * se terminait dès la fermeture de la confirmation et la fermeture du navigateur pouvait couper la
 * requête d'enregistrement encore en cours.
 */
const confirmUpdate = async (page: Page) => {
  await confirm(page);
  await expect(page.getByText('Mise à jour réussie').first(), 'Enregistrement confirmé').toBeVisible({ timeout: 30000 });
};

/**
 * Fiche du foetus n d'une échographie rouverte, retrouvée par sa présentation ("Céphalique Fn…") :
 * l'ordre d'affichage des fiches n'est pas stable d'une réouverture à l'autre.
 */
async function foetusSheet(item: Locator, n: number): Promise<Locator> {
  const sheets = item.locator('app-echographie-simple-foetus');
  // Juste après un rechargement, les champs des fiches peuvent être encore vides un instant : relu jusqu'à 15 s
  let found: Locator | undefined;
  let count = 0;
  await expect.poll(async () => {
    count = await sheets.count();
    for (let i = 0; i < count; i++) {
      const presentation = await sheets.nth(i).locator('[formcontrolname="presentation"]').inputValue().catch(() => '');
      if (presentation.startsWith(`Céphalique F${n}`)) { found = sheets.nth(i); return true; }
    }
    return false;
  }, { timeout: 15000, message: `Fiche du foetus ${n}` }).toBe(true).catch(() => {});
  if (!found) throw new Error(`Fiche du foetus ${n} introuvable parmi ${count} fiche(s)`);
  return found;
}

const visible = (page: Page, selector: string) => page.locator(selector).filter({ visible: true }).first();

/**
 * Documents enregistrés d'un acte rouvert : noms des fichiers listés (relus sur le serveur), triés.
 * Attendus exactement : aucun document perdu, ni ajouté, ni en double.
 */
async function expectDocuments(item: Locator, names: string[]) {
  const files = item.locator('.selected-files:not(.invalid-files) .file-name');
  await expect.poll(async () => (await files.allTextContents()).map(n => n.trim()).sort(), { timeout: 20000, message: 'Documents joints' })
    .toEqual([...names].sort());
}

/** Badge du nombre de documents dans l'en-tête de la ligne d'historique (la plus récente du type). */
const attachmentsBadge = (page: Page, kind: string) => page.locator(`.imaging-item.imaging-item--${kind}`).first().locator('.imaging-item-attachments');

/** Fiches foetus d'une échographie rouverte : leur ordre d'affichage n'est pas stable (vérifiées à part). */
const FOETUS = 'app-echographie-simple-foetus';

/** Ligne de l'historique d'imagerie (la plus récente du type), dépliée ; renvoie son formulaire. */
async function openHistoryItem(page: Page, kind: string): Promise<Locator> {
  const item = page.locator(`.imaging-item.imaging-item--${kind}`).first();
  await expect(item, `Acte "${kind}" dans l'historique`).toBeVisible({ timeout: 15000 });
  const body = item.locator('.imaging-item-body');
  // Juste après un rechargement, le clic peut être perdu (dépliage Bootstrap pas encore prêt) : on reclique
  await expect(async () => {
    if (!(await body.isVisible().catch(() => false))) await item.locator('.imaging-item-header').click();
    await expect(body).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 20000 });
  return body.locator(kind === 'echographie' ? 'app-echographie-simple-item' : 'app-imaging-item');
}

test.describe('Module Dossier médical — Imagerie', () => {
  let patient: DossierPatient;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(DOSSIER_SETUP_TIMEOUT);
    patient = await createDossierPatient(browser);
  });

  test.beforeEach(async ({ portal, page }) => {
    await portal.enterModule('Dossier médical');
    await new DossierSearchPage(page).expectLoaded();
    await openDossier(page, patient);
    await new ImagerieDashboardPage(page).gotoFromPatientDashboard();
  });

  /** Ouvre le formulaire de création d'un type d'acte (premier sous-type proposé). */
  async function startActe(page: Page, kind: ImagingActeKind, root: string) {
    const imagerie = new ImagerieDashboardPage(page);
    await imagerie.openNewActeModal();
    await imagerie.chooseType(kind);
    const form = visible(page, root);
    await expect(form).toBeVisible();
    return form;
  }

  // ======================================================================
  // Scanner, IRM, radiographie : création complète -> modification -> pièces jointes -> suppression
  // ======================================================================
  for (const type of TYPES) {
    test.describe(type.label, () => {
      test.describe.configure({ mode: 'serial' });
      let general1: FilledValues = {};
      let general2: FilledValues = {};
      // Actes à facturer choisis à la création, puis ajoutés à la modification
      let acts1: string[] = [];
      let acts2: string[] = [];
      const doc1 = `compte-rendu-${type.key}.pdf`;
      const doc2 = `complement-${type.key}.pdf`;
      const fields = (v: 1 | 2) => [...generalFields(v), ...reportField(v, type.key)];

      test(`Créer un acte "${type.label}" avec tous les champs affichés et une pièce jointe`, async ({ page }) => {
        const root = await startActe(page, type.kind, type.createRoot);
        const form = new ConsultationFormPage(page, root);
        general1 = await form.fill(fields(1));
        acts1 = (await form.fill(billableActs)).billableActs as string[];
        await root.locator('input[type="file"]').first().setInputFiles(attachment(`compte-rendu-${type.key}.pdf`));
        await expect(root.getByText(`compte-rendu-${type.key}.pdf`)).toBeVisible();
        await root.getByRole('button', { name: type.submit }).last().click();
        await confirm(page);
        await expect(page.locator(`.imaging-item.imaging-item--${type.key}`).first()).toBeVisible({ timeout: 20000 });
      });

      test(`Rouvrir l'acte "${type.label}" : champs, compte-rendu, actes à facturer et pièce jointe conservés`, async ({ page }) => {
        const item = await openHistoryItem(page, type.key);
        await new ConsultationFormPage(page, item).expectValues([...fields(1), ...billableActs], { ...general1, billableActs: acts1 }, { exact: true });
        await expect(attachmentsBadge(page, type.key)).toContainText('1');
        await expectDocuments(item, [doc1]);
      });

      test(`Modifier les champs de l'acte "${type.label}", ajouter un acte à facturer et une pièce jointe`, async ({ page }) => {
        const item = await openHistoryItem(page, type.key);
        const form = new ConsultationFormPage(page, item);
        await form.activate('date');
        general2 = await form.fill(fields(2));
        acts2 = (await form.fill(billableActs)).billableActs as string[];
        await item.locator('input[type="file"]').first().setInputFiles(attachment(`complement-${type.key}.pdf`));
        await expect(item.getByText(`complement-${type.key}.pdf`)).toBeVisible();
        await item.locator('button.btn-success').last().click();
        await confirmUpdate(page);
      });

      test(`Rouvrir l'acte "${type.label}" : modifications, actes d'origine et ajouté, 2 pièces jointes conservés`, async ({ page }) => {
        const item = await openHistoryItem(page, type.key);
        await new ConsultationFormPage(page, item).expectValues([...fields(2), ...billableActs], { ...general2, billableActs: [...acts1, ...acts2] }, { exact: true });
        await expect(attachmentsBadge(page, type.key)).toContainText('2');
        await expectDocuments(item, [doc1, doc2]);
      });

      test(`Enregistrer l'acte "${type.label}" sans rien modifier : aucune donnée ni pièce jointe ne change`, async ({ page }) => {
        let item = await openHistoryItem(page, type.key);
        const before = await new ConsultationFormPage(page, item).snapshot();
        const form = new ConsultationFormPage(page, item);
        await form.activate('date');
        await item.locator('button.btn-success').last().click();
        await confirmUpdate(page);
        await page.reload();
        item = await openHistoryItem(page, type.key);
        await expect.poll(() => new ConsultationFormPage(page, item).snapshot(), { timeout: 20000, message: 'Champs inchangés' }).toEqual(before);
        // Pièces jointes ni perdues ni renvoyées en double
        await expect(attachmentsBadge(page, type.key)).toContainText('2');
        await expectDocuments(item, [doc1, doc2]);
      });

      test(`Pièces jointes de l'acte "${type.label}" enregistré : DICOM accepté ; Word, PDF et photo de plus de 2 Mo refusés`, async ({ page }) => {
        const item = await openHistoryItem(page, type.key);
        await new ConsultationFormPage(page, item).activate('date');
        await expect(item.getByText(/Formats acceptés ?: .*(max. 2 Mo par fichier, 10 Mo au total)/)).toBeVisible();
        const photo = await heavyPhoto(page);
        await setFilesKeepingType(item.locator('input[type="file"]').first(), [
          { name: `ajout-${type.key}.dcm`, mimeType: '', buffer: Buffer.alloc(4096, 0x44) },
          wordAttachment(`compte-rendu-${type.key}.docx`),
          pdfOfSize(`cliche-${type.key}-3mo.pdf`, 3),
          { name: `photo-${type.key}.png`, mimeType: 'image/png', buffer: photo },
        ]);
        const invalid = item.locator('.invalid-files .selected-file-item');
        await expect(item.locator('.selected-files:not(.invalid-files) .selected-file-item').filter({ hasText: `ajout-${type.key}.dcm` }),
          'DICOM sans type accepté').toHaveCount(1, { timeout: 15000 });
        await expect(invalid.filter({ hasText: `compte-rendu-${type.key}.docx` }).locator('.file-error')).toHaveText('Type de fichier non autorisé');
        await expect(invalid.filter({ hasText: `cliche-${type.key}-3mo.pdf` }).locator('.file-error')).toHaveText('Fichier trop volumineux (max 2 Mo par fichier)');
        // Image d'examen : plus réduite depuis 03e49a7c, refusée
        await expect(invalid.filter({ hasText: `photo-${type.key}.png` }).locator('.file-error')).toHaveText('Fichier trop volumineux (max 2 Mo par fichier)');
        await expect(item.getByText('3 fichier(s) invalide(s) - veuillez les supprimer')).toBeVisible();
      });

      test(`Supprimer l'acte "${type.label}"`, async ({ page }) => {
        const item = await openHistoryItem(page, type.key);
        // Compté une fois l'historique affiché (sinon 0 si la liste n'est pas encore chargée)
        const before = await page.locator(`.imaging-item.imaging-item--${type.key}`).count();
        await item.getByRole('button', { name: /^\W*Supprimer$/ }).first().click();
        await confirm(page);
        await expect(page.locator(`.imaging-item.imaging-item--${type.key}`)).toHaveCount(before - 1, { timeout: 20000 });
      });

      // Depuis frontend 8541f787 / 03e49a7c : DICOM accepté même sans type donné par le navigateur (déduit
      // de l'extension .dcm), 2 Mo par fichier, Word refusé (réservé aux échographies et bilans), image
      // d'examen de plus de 2 Mo refusée (pas réduite). Formulaire de création : refus annoncés par une fenêtre.
      test(`Pièces jointes "${type.label}" à la création : DICOM (.dcm) et PDF de 1,5 Mo acceptés`, async ({ page }) => {
        const root = await startActe(page, type.kind, type.createRoot);
        await expect(root.getByText(/Formats acceptés ?: .*(max. 2 Mo par fichier, 10 Mo au total)/)).toBeVisible();
        await setFilesKeepingType(root.locator('input[type="file"]').first(), [
          { name: `examen-${type.key}.dcm`, mimeType: '', buffer: Buffer.alloc(4096, 0x44) },
          pdfOfSize(`cliche-${type.key}-1-5mo.pdf`, 1.5),
        ]);
        await expect(root.locator('.selected-files .selected-file-item .file-name'), 'Fichiers acceptés : DICOM sans type, PDF de 1,5 Mo')
          .toHaveText([`examen-${type.key}.dcm`, `cliche-${type.key}-1-5mo.pdf`], { timeout: 15000 });
      });

      test(`Pièces jointes "${type.label}" à la création : fichiers refusés signalés, fichiers valides du même choix gardés`, async ({ page }) => {
        // Avant frontend 537997b4, ModalService.messageError sans fenêtre ouverte faisait planter l'ajout : aucun
        // fichier ajouté, aucun message. Depuis : un toast d'erreur par fichier refusé, les fichiers valides gardés.
        const toast = (text: string | RegExp) => page.locator('.toast-error').filter({ hasText: text }).first();
        const root = await startActe(page, type.kind, type.createRoot);
        const photo = await heavyPhoto(page);
        await setFilesKeepingType(root.locator('input[type="file"]').first(), [
          { name: `examen-${type.key}.dcm`, mimeType: '', buffer: Buffer.alloc(4096, 0x44) },
          wordAttachment(`compte-rendu-${type.key}.docx`),
          pdfOfSize(`cliche-${type.key}-3mo.pdf`, 3),
          { name: `photo-${type.key}.png`, mimeType: 'image/png', buffer: photo },
        ]);
        await expect(root.locator('.selected-files .selected-file-item .file-name'), 'DICOM gardé malgré les fichiers refusés')
          .toHaveText([`examen-${type.key}.dcm`], { timeout: 15000 });
        // Libellé du refus de type : « type de fichier non autorisé (accepté : …) » sur l'IRM, « Type de fichier non autorisé » ailleurs
        await expect(toast(new RegExp(`compte-rendu-${type.key}[.]docx : type de fichier non autorisé`, 'i')), 'Word refusé signalé').toBeVisible();
        await expect(toast(`cliche-${type.key}-3mo.pdf : Fichier trop volumineux (max 2 Mo par fichier)`), 'PDF de 3 Mo refusé signalé').toBeVisible();
        await expect(toast(`photo-${type.key}.png : Fichier trop volumineux (max 2 Mo par fichier)`), 'Image de plus de 2 Mo refusée, pas réduite').toBeVisible();
      });
    });
  }

  // ======================================================================
  // Échographie : standard et obstétricale (fiches foetus)
  // ======================================================================
  test.describe('Échographie', () => {
    test.describe.configure({ mode: 'serial' });
    let obstetric: FilledValues = {};
    let foetus1: FilledValues = {};
    let foetus2: FilledValues = {};
    let edited: FilledValues = {};
    let standard: FilledValues = {};
    const standardFields: FieldSpec[] = [
      ...generalFields(1, false),
      { name: 'conclusion', kind: 'text', value: 'Échographie standard normale QA' },
      { name: 'notice', kind: 'textarea', value: 'Foie, rate et reins sans particularité QA' },
      { name: 'billableActs', kind: 'multiselect', count: 1 },
    ];
    // Champs de l'échographie obstétricale hors fiches foetus (région « Bassin » remplacée par le choix)
    const obstetricFields: FieldSpec[] = [
      ...generalFields(1, false),
      { name: 'ddr', kind: 'date', value: isoDate(-150) },
      { name: 'billableActs', kind: 'multiselect', count: 1 },
    ];
    const asCheck = (names: string[]) => obstetricFields.filter(f => names.includes(f.name));

    /** Les fiches foetus attendues, chacune avec toutes ses valeurs, et le nombre d'embryons qui suit. */
    async function expectFoetuses(page: Page, item: Locator, expected: [number, FilledValues][]) {
      await expect(item.locator(FOETUS), `${expected.length} fiche(s) foetus`).toHaveCount(expected.length, { timeout: 15000 });
      await expect(item.locator('[formcontrolname="nombreEmbryon"]'), "Nombre d'embryons").toHaveValue(String(expected.length));
      // Une fiche réenregistrée est recréée (nouvel id) : l'ordre des fiches peut s'inverser pendant le
      // chargement, la fiche est donc recherchée de nouveau à chaque essai
      for (const [n, values] of expected) {
        await expect(async () => {
          await new ConsultationFormPage(page, await foetusSheet(item, n)).expectValues(foetusFields(n), values);
        }, `Fiche du foetus ${n}`).toPass({ timeout: 40000 });
      }
    }

    test('Créer une échographie standard avec tous les champs', async ({ page }) => {
      const root = await startActe(page, 'ECHOGRAPHIE', 'app-echographie-simple-static');
      const form = new ConsultationFormPage(page, root);
      await form.fill([{ name: 'type', kind: 'select', option: 'Standard' }]);
      standard = await form.fill(standardFields);
      await test.step('Joindre le compte rendu en Word (.docx)', async () => {
        await root.locator('input[type="file"]').first().setInputFiles(wordAttachment('compte-rendu-echo.docx'));
        await expect(root.locator('.selected-files:not(.invalid-files) .file-name'), 'Word accepté').toHaveText(['compte-rendu-echo.docx']);
      });
      await root.getByRole('button', { name: /Enregistrer l'échographie/ }).click();
      await confirm(page);
      const saved = page.locator('.imaging-item.imaging-item--echographie').first();
      await expect(saved).toBeVisible({ timeout: 20000 });
      await expect(saved.locator('.imaging-item-attachments'), 'Compte rendu Word enregistré').toContainText('1');
    });

    test("Rouvrir l'échographie standard : type, champs, résultats, actes à facturer et compte rendu Word conservés", async ({ page }) => {
      const item = await openHistoryItem(page, 'echographie');
      const form = new ConsultationFormPage(page, item);
      // Le type n'est pas affiché à la réouverture : gabarit standard (résultats, pas de champs grossesse)
      await expect(item.locator('[formcontrolname="notice"]'), 'Gabarit standard : résultats').toBeVisible();
      await expect(item.locator('[formcontrolname="ddr"]'), 'Pas de champs grossesse').toHaveCount(0);
      await form.expectValues(standardFields, standard, { exact: true });
      await expect(item.locator(FOETUS), 'Pas de fiche foetus').toHaveCount(0);
      await expectDocuments(item, ['compte-rendu-echo.docx']);
    });

    test("Compte rendu Word enregistré : téléchargé à l'aperçu, pas ouvert dans un onglet", async ({ page }) => {
      const item = await openHistoryItem(page, 'echographie');
      // Formulaire verrouillé : boutons des pièces jointes désactivés, « Activer » d'abord
      await new ConsultationFormPage(page, item).activate('date');
      const doc = item.locator('.selected-files:not(.invalid-files) .selected-file-item').filter({ hasText: 'compte-rendu-echo.docx' });
      const download = page.waitForEvent('download', { timeout: 30000 });
      await doc.locator('.btn-preview-file').click();
      expect((await download).suggestedFilename(), 'Fichier Word téléchargé sous son nom').toBe('compte-rendu-echo.docx');
      // L'onglet ouvert pendant le téléchargement (geste de l'utilisateur) est refermé : aucun onglet ne reste
      await expect.poll(() => page.context().pages().length, { timeout: 10000, message: 'Aucun onglet resté ouvert' }).toBe(1);
    });

    // Limites du serveur (hi-medicalact, multipart) contrôlées avant l'envoi depuis frontend 8541f787 :
    // 2 Mo par fichier, 10 Mo pour l'ensemble des nouveaux fichiers d'un enregistrement.
    test('Pièces jointes : Word accepté, autre format refusé, 2 Mo maximum par fichier', async ({ page }) => {
      const root = await startActe(page, 'ECHOGRAPHIE', 'app-echographie-simple-static');
      await new ConsultationFormPage(page, root).fill([{ name: 'type', kind: 'select', option: 'Standard' }]);
      await expect(root.getByText('Formats acceptés: PDF, JPG, PNG, Word (max. 2 Mo par fichier, 10 Mo au total ; photos plus lourdes réduites automatiquement)')).toBeVisible();
      await root.locator('input[type="file"]').first().setInputFiles([
        wordAttachment('compte-rendu.docx'),
        pdfOfSize('examen-1-5mo.pdf', 1.5),
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('QA') },
        pdfOfSize('examen-3mo.pdf', 3),
      ]);
      const valid = root.locator('.selected-files:not(.invalid-files) .selected-file-item');
      const invalid = root.locator('.invalid-files .selected-file-item');
      await expect(valid.locator('.file-name'), 'Fichiers acceptés : Word, PDF de 1,5 Mo')
        .toHaveText(['compte-rendu.docx', 'examen-1-5mo.pdf'], { timeout: 15000 });
      await expect(valid.filter({ hasText: 'compte-rendu.docx' }).locator('.fa-file-word'), 'Icône Word').toHaveCount(1);
      await expect(invalid.filter({ hasText: 'notes.txt' }).locator('.file-error')).toHaveText('Type de fichier non autorisé (accepté : PDF, JPG, PNG, Word)');
      await expect(invalid.filter({ hasText: 'examen-3mo.pdf' }).locator('.file-error')).toHaveText('Fichier trop volumineux (max 2 Mo par fichier)');
      await expect(root.getByText('2 fichier(s) invalide(s) - veuillez les supprimer')).toBeVisible();
    });

    test('Pièces jointes : 10 Mo au total par enregistrement, ajouts successifs compris', async ({ page }) => {
      const root = await startActe(page, 'ECHOGRAPHIE', 'app-echographie-simple-static');
      await new ConsultationFormPage(page, root).fill([{ name: 'type', kind: 'select', option: 'Standard' }]);
      const input = root.locator('input[type="file"]').first();
      const valid = root.locator('.selected-files:not(.invalid-files) .selected-file-item');
      const invalid = root.locator('.invalid-files .selected-file-item');
      const tooMuch = 'Total des pièces jointes trop élevé (max 10 Mo par enregistrement)';
      await test.step('6 PDF de 1,9 Mo choisis ensemble : les 5 premiers (9,5 Mo) acceptés, le 6e refusé', async () => {
        await input.setInputFiles([1, 2, 3, 4, 5, 6].map(n => pdfOfSize(`part-${n}.pdf`, 1.9)));
        await expect(valid.locator('.file-name')).toHaveText(['part-1.pdf', 'part-2.pdf', 'part-3.pdf', 'part-4.pdf', 'part-5.pdf'], { timeout: 15000 });
        await expect(invalid.filter({ hasText: 'part-6.pdf' }).locator('.file-error')).toHaveText(tooMuch);
      });
      await test.step('Ajout suivant de 0,5 Mo : refusé, le total dépasserait encore 10 Mo', async () => {
        await input.setInputFiles(pdfOfSize('ajout-0-5mo.pdf', 0.5));
        await expect(invalid.filter({ hasText: 'ajout-0-5mo.pdf' }).locator('.file-error')).toHaveText(tooMuch);
        await expect(valid, 'Fichiers acceptés inchangés').toHaveCount(5);
      });
      await test.step('Un fichier retiré libère sa place : le même ajout est accepté', async () => {
        await valid.filter({ hasText: 'part-5.pdf' }).locator('.btn-remove-file').click();
        await expect(valid).toHaveCount(4);
        await input.setInputFiles(pdfOfSize('ajout-bis-0-5mo.pdf', 0.5));
        await expect(valid.filter({ hasText: 'ajout-bis-0-5mo.pdf' })).toHaveCount(1, { timeout: 15000 });
      });
    });

    test('Pièces jointes : photo de plus de 2 Mo réduite dans le navigateur puis acceptée', async ({ page }) => {
      const root = await startActe(page, 'ECHOGRAPHIE', 'app-echographie-simple-static');
      await new ConsultationFormPage(page, root).fill([{ name: 'type', kind: 'select', option: 'Standard' }]);
      const photo = await heavyPhoto(page);
      expect(photo.length, 'Photo de test de plus de 2 Mo').toBeGreaterThan(2 * 1024 * 1024);
      await root.locator('input[type="file"]').first().setInputFiles({ name: 'photo-lourde.png', mimeType: 'image/png', buffer: photo });
      // Une photo PNG trop lourde est réenregistrée en JPEG (extension changée)
      await expect(root.locator('.selected-files:not(.invalid-files) .file-name'), 'Photo réduite acceptée')
        .toHaveText(['photo-lourde.jpg'], { timeout: 30000 });
      await expect(root.locator('.invalid-files .selected-file-item'), 'Aucun fichier refusé').toHaveCount(0);
    });

    test('Pièces jointes : réduction de la photo signalée (tailles avant / après)', async ({ page }) => {
      // Avant frontend 537997b4 (ModalService.messageInfos sans fenêtre ouverte) ce message n'était jamais affiché ;
      // depuis, toast d'avertissement comme sur les bilans
      const root = await startActe(page, 'ECHOGRAPHIE', 'app-echographie-simple-static');
      await new ConsultationFormPage(page, root).fill([{ name: 'type', kind: 'select', option: 'Standard' }]);
      await root.locator('input[type="file"]').first().setInputFiles({ name: 'photo-lourde.png', mimeType: 'image/png', buffer: await heavyPhoto(page) });
      await expect(root.locator('.selected-files:not(.invalid-files) .file-name')).toHaveText(['photo-lourde.jpg'], { timeout: 30000 });
      await expect(page.locator('.toast-warning').filter({ hasText: /Photo\(s\) réduite\(s\) pour respecter la limite de 2 Mo, qualité diminuée : photo-lourde\.png \([\d,]+ Mo → [\d,]+ Mo\)\. Vérifiez la lisibilité avec « Aperçu »\./ }).first(),
        'Réduction de la photo signalée (avertissement)').toBeVisible({ timeout: 10000 });
    });

    test("Types d'échographie : champs grossesse (région Bassin préremplie) pour l'obstétricale seulement, standard pour tous les autres", async ({ page }) => {
      const root = await startActe(page, 'ECHOGRAPHIE', 'app-echographie-simple-static');
      const typeSelect = root.locator('ng-select[formcontrolname="type"]');
      const options = page.locator('.ng-dropdown-panel:visible .ng-option');
      await typeSelect.locator('.ng-select-container').click();
      await expect(options.first(), "Types d'échographie proposés").toBeVisible({ timeout: 10000 });
      const types = (await options.allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim()).filter(Boolean);
      await typeSelect.locator('.ng-select-container').click();
      test.info().annotations.push({ type: "Types d'échographie", description: types.join(' ; ') });
      expect(types.length, 'Plusieurs types (standard, obstétricale et types de suivi)').toBeGreaterThan(2);
      // Même règle que l'application (isStandardEchoType) : obstétricale ou T1/T2/T3 -> grossesse
      const obstetricLabel = (label: string) => /obst[ée]tricale|\bt[123]\b/i.test(label);
      for (const [index, type] of types.entries()) {
        await test.step(`${type} : ${obstetricLabel(type) ? 'champs grossesse' : 'gabarit standard'}`, async () => {
          await typeSelect.locator('.ng-select-container').click();
          await options.nth(index).click();
          // Liste en majuscules (CSS), valeur choisie telle qu'enregistrée : casse ignorée
          await expect(typeSelect.locator('.ng-value'), `Type "${type}" choisi`).toContainText(type, { ignoreCase: true });
          const ddr = root.locator('[formcontrolname="ddr"]');
          const notice = root.locator('[formcontrolname="notice"]');
          if (obstetricLabel(type)) {
            await expect(ddr, 'DDR demandée').toBeVisible();
            await expect(notice, 'Pas de résultats standard').toHaveCount(0);
            await expect(root.locator('ng-select[formcontrolname="region"] .ng-value'), 'Région « Bassin » préremplie').toContainText('Bassin');
          } else {
            await expect(notice, 'Résultats standard').toBeVisible();
            await expect(ddr, 'Pas de champs grossesse').toHaveCount(0);
          }
        });
      }
    });

    test('Créer une échographie obstétricale avec 2 foetus (tous les champs)', async ({ page }) => {
      const root = await startActe(page, 'ECHOGRAPHIE', 'app-echographie-simple-static');
      const form = new ConsultationFormPage(page, root);
      await form.fill([{ name: 'type', kind: 'select', option: 'Obst' }]);
      await expect(root.locator('ng-select[formcontrolname="region"] .ng-value'), 'Région « Bassin » préremplie (modifiable)').toContainText('Bassin');
      obstetric = await form.fill(obstetricFields);

      await test.step("Nombre d'embryons : 1 -> une fiche foetus, à remplir", async () => {
        await root.locator('[formcontrolname="nombreEmbryon"]').fill('1');
        const foetuses = root.locator('app-echographie-simple-foetus');
        await expect(foetuses).toHaveCount(1);
        foetus1 = await new ConsultationFormPage(page, foetuses.nth(0)).fill(foetusFields(1));
      });

      await test.step('Ajouter le foetus 2 et remplir sa fiche', async () => {
        await root.getByRole('button', { name: /Ajouter un foetus/ }).click();
        const foetuses = root.locator('app-echographie-simple-foetus');
        await expect(foetuses).toHaveCount(2);
        // Le nombre d'embryons suit le nombre de fiches foetus
        await expect(root.locator('[formcontrolname="nombreEmbryon"]')).toHaveValue('2');
        foetus2 = await new ConsultationFormPage(page, foetuses.nth(1)).fill(foetusFields(2));
      });

      await root.getByRole('button', { name: /Enregistrer l'échographie/ }).click();
      await confirm(page);
    });

    test("Rouvrir l'échographie obstétricale : champs, actes à facturer, nombre d'embryons et fiches des 2 foetus conservés", async ({ page }) => {
      const item = await openHistoryItem(page, 'echographie');
      // Le type n'est pas affiché à la réouverture : gabarit obstétrical (champs grossesse, pas de résultats standard)
      await expect(item.locator('[formcontrolname="ddr"]'), 'Gabarit obstétrical : DDR').toBeVisible();
      await expect(item.locator('[formcontrolname="notice"]'), 'Pas de résultats standard').toHaveCount(0);
      await new ConsultationFormPage(page, item).expectValues(obstetricFields, obstetric, { exact: true });
      await expectFoetuses(page, item, [[1, foetus1], [2, foetus2]]);
      await expectDocuments(item, []);
    });

    test("Modifier l'échographie : champs généraux et fiche du foetus 1", async ({ page }) => {
      const item = await openHistoryItem(page, 'echographie');
      const form = new ConsultationFormPage(page, item);
      await form.activate('date');
      edited = await form.fill([
        { name: 'caregiverId', kind: 'select', index: 1 },
        { name: 'date', kind: 'date', value: isoDate(-1) },
        { name: 'ddr', kind: 'date', value: isoDate(-140) },
      ]);
      foetus1 = await new ConsultationFormPage(page, await foetusSheet(item, 1))
        .fill(foetusFields(1).map(f => (f.kind === 'text' || f.kind === 'textarea') ? { ...f, value: `${f.value} (modifié)` } : f));
      await item.locator('button.btn-success').last().click();
      await confirmUpdate(page);
      // Échographie relue sur le serveur après l'enregistrement : pas de fiche foetus en double
      await expect(item.locator('app-echographie-simple-foetus'), 'Toujours 2 fiches foetus après enregistrement').toHaveCount(2, { timeout: 15000 });
    });

    test("Rouvrir l'échographie : modifications des champs généraux conservées, région et actes à facturer inchangés", async ({ page }) => {
      const item = await openHistoryItem(page, 'echographie');
      const form = new ConsultationFormPage(page, item);
      await form.expectValues(asCheck(['caregiverId', 'date', 'ddr']), edited);
      await form.expectValues(asCheck(['region', 'billableActs']), obstetric, { exact: true });
    });

    test("Rouvrir l'échographie : fiche du foetus 1 modifiée, fiche du foetus 2 inchangée", async ({ page }) => {
      const item = await openHistoryItem(page, 'echographie');
      await expectFoetuses(page, item, [[1, foetus1], [2, foetus2]]);
    });

    test("Enregistrer l'échographie obstétricale sans rien modifier : aucune donnée ni fiche foetus ne change", async ({ page }) => {
      let item = await openHistoryItem(page, 'echographie');
      const before = await new ConsultationFormPage(page, item).snapshot(FOETUS);
      await new ConsultationFormPage(page, item).activate('date');
      await item.locator('button.btn-success').last().click();
      await confirmUpdate(page);
      await page.reload();
      item = await openHistoryItem(page, 'echographie');
      await expect.poll(() => new ConsultationFormPage(page, item).snapshot(FOETUS), { timeout: 20000, message: 'Champs inchangés' }).toEqual(before);
      // Ni fiche foetus perdue ou dupliquée, ni valeur modifiée
      await expectFoetuses(page, item, [[1, foetus1], [2, foetus2]]);
    });

    test("Retirer un foetus enregistré : seul ce foetus disparaît, une fiche ajoutée non enregistrée reste", async ({ page }) => {
      const item = await openHistoryItem(page, 'echographie');
      const sheets = item.locator('app-echographie-simple-foetus');
      await expect(sheets).toHaveCount(2);
      await new ConsultationFormPage(page, item).activate('date');
      await test.step('Ajouter une fiche foetus, sans enregistrer', async () => {
        // En modification, le bouton d'ajout s'intitule « Foetus » (« Ajouter un foetus » à la création)
        await item.getByRole('button', { name: /^\W*Foetus\s*$/ }).click();
        await expect(sheets).toHaveCount(3);
      });
      await test.step('Retirer le foetus 2 (enregistré) et confirmer', async () => {
        await (await foetusSheet(item, 2)).getByRole('button', { name: /Retirer/ }).click();
        await expect(page.getByText('voulez-vous retirer ce foetus ?'), 'Confirmation affichée').toBeVisible();
        await confirm(page);
        await expect(page.getByText(/Le retrait du fœtus a réussi/).first()).toBeVisible({ timeout: 20000 });
      });
      await test.step('Le foetus 1 et la fiche non enregistrée restent', async () => {
        await expect(sheets, 'Foetus 2 retiré, les 2 autres fiches gardées').toHaveCount(2);
        await new ConsultationFormPage(page, await foetusSheet(item, 1)).expectValues(foetusFields(1), foetus1);
        await expect(foetusSheet(item, 2), 'Foetus 2 retiré').rejects.toThrow(/introuvable/);
      });
      await test.step('Réouverture : seul le foetus 1 est enregistré', async () => {
        await page.reload();
        const reopened = await openHistoryItem(page, 'echographie');
        // Fiches redessinées au chargement (0 puis 1) : on attend que le foetus 1 soit affiché
        await expect(async () => {
          await expect(reopened.locator('app-echographie-simple-foetus')).toHaveCount(1, { timeout: 3000 });
          await foetusSheet(reopened, 1);
        }).toPass({ timeout: 20000 });
        // Foetus 1 intact, nombre d'embryons ramené à 1, autres champs inchangés. Les fiches peuvent
        // encore être redessinées (vu une fois : 1 puis 0 fiche) : vérification reprise le temps du rechargement
        await expect(async () => {
          await expectFoetuses(page, reopened, [[1, foetus1]]);
        }).toPass({ timeout: 45000 });
        await new ConsultationFormPage(page, reopened).expectValues(asCheck(['caregiverId', 'date', 'ddr']), edited);
        await new ConsultationFormPage(page, reopened).expectValues(asCheck(['region', 'billableActs']), obstetric, { exact: true });
      });
    });

    test('Supprimer les échographies', async ({ page }) => {
      for (let i = 0; i < 2; i++) {
        const item = await openHistoryItem(page, 'echographie');
        const before = await page.locator('.imaging-item.imaging-item--echographie').count();
        await item.getByRole('button', { name: /^\W*Supprimer$/ }).first().click();
        await confirm(page);
        await expect(page.locator('.imaging-item.imaging-item--echographie')).toHaveCount(before - 1, { timeout: 20000 });
      }
    });
  });

  // ======================================================================
  // Modification et suppression depuis la worklist d'imagerie
  // ======================================================================
  test.describe("Depuis la worklist d'imagerie", () => {
    async function createEchographie(page: Page) {
      const imagerie = new ImagerieDashboardPage(page);
      const data = ImagingDataGenerator.generateEchographie();
      await imagerie.openNewActeModal();
      await imagerie.chooseType('ECHOGRAPHIE');
      await imagerie.fillEchographieCreateForm(data);
      await imagerie.submitEchographieCreateForm();
      await expect(imagerie.confirmButton).not.toBeVisible();
      await expect(imagerie.newActeButton).toBeVisible();
      return data;
    }

    test("Modifier une échographie depuis la worklist d'imagerie : modification relue dans le dossier du patient", async ({ page }) => {
      const worklist = new ImagingWorklistPage(page);
      const updated = ImagingDataGenerator.generateEchographieUpdate();
      const created = await createEchographie(page);
      await worklist.goto();
      const found = await worklist.findFirstRowOfKind('echographie');
      expect(found).not.toBeNull();
      const resume = worklist.echoResumeInput(found!.expandedRow);
      const compteRendu = worklist.echoCompteRenduTextarea(found!.expandedRow);
      // C'est bien l'échographie qui vient d'être créée (la plus récente de la worklist)
      await expect(resume, "Échographie créée par le test").toHaveValue(created.resume);
      await worklist.echoActiverButton(found!.expandedRow).click();
      await expect(resume).toBeEnabled({ timeout: 10000 });
      await resume.fill(updated.resume);
      await compteRendu.fill(updated.compteRendu);
      await worklist.echoSubmitButton(found!.expandedRow).click();
      await worklist.confirmModal();
      await expect(worklist.confirmButton).not.toBeVisible();
      await test.step('Dossier du patient : résumé et compte rendu modifiés, le reste inchangé', async () => {
        await page.goto('/modules');
        await new PortalPage(page).enterModule('Dossier médical');
        await new DossierSearchPage(page).expectLoaded();
        await openDossier(page, patient);
        await new ImagerieDashboardPage(page).gotoFromPatientDashboard();
        const item = await openHistoryItem(page, 'echographie');
        await expect(item.locator('[formcontrolname="conclusion"]'), 'Résumé').toHaveValue(updated.resume);
        await expect(item.locator('[formcontrolname="notice"]'), 'Compte rendu').toHaveValue(updated.compteRendu);
        // Région : liste déroulante native dans le formulaire rouvert
        const region = await item.locator('select[formcontrolname="region"]').evaluate((el: HTMLSelectElement) => el.selectedOptions[0]?.textContent?.trim() ?? '');
        expect(region, 'Région inchangée').toMatch(/Abdomen/i);
      });
    });

    test("Supprimer une échographie depuis la worklist d'imagerie", async ({ page }) => {
      const worklist = new ImagingWorklistPage(page);
      await createEchographie(page);
      await worklist.goto();
      const found = await worklist.findFirstRowOfKind('echographie');
      expect(found).not.toBeNull();
      const fingerprint = (await found!.row.locator('td').nth(5).innerText()).trim();
      await worklist.echoSupprimerButton(found!.expandedRow).click();
      await worklist.confirmModal();
      await expect(worklist.confirmButton).not.toBeVisible();
      await worklist.goto();
      await expect(page.locator('table.compact-table tbody tr.table-row', { hasText: fingerprint })).toHaveCount(0);
    });
  });

  // ======================================================================
  // Historique et cas d'exception
  // ======================================================================
  test.describe("Historique et cas d'exception", () => {
    test("Filtrer l'historique par type d'imagerie et l'actualiser", async ({ page }) => {
      const filter = page.locator('.imaging-filter-select');
      await expect(filter).toBeVisible();
      await filter.locator('.ng-select-container').click();
      const options = page.locator('.ng-dropdown-panel .ng-option');
      expect(await options.count(), 'Types proposés dans le filtre').toBeGreaterThan(1);
      await options.nth(1).click();
      await page.getByRole('button', { name: /Actualiser/ }).click();
      await expect(page.locator('.imaging-history')).toBeVisible();
    });

    test("Un scanner sans praticien ni région n'est pas enregistré", async ({ page }) => {
      const root = await startActe(page, 'SCANNER', 'app-scanner-static');
      await root.getByRole('button', { name: /Enregistrer le scanner/ }).click();
      await expect(root.locator('.invalid-feedback-modern').first()).toBeVisible();
      await expect(page.getByRole('button', { name: /^\W*Confirmer$/ })).toHaveCount(0);
    });

    test("Annuler après le choix d'un acte ferme le formulaire sans rien créer", async ({ page }) => {
      const root = await startActe(page, 'SCANNER', 'app-scanner-static');
      await expect(root, 'Formulaire du scanner ouvert').toBeVisible();
      await new ImagerieDashboardPage(page).cancelNewActe();
      // Le composant reste dans la page (cadre vide) : c'est son formulaire qui disparaît
      await expect(page.locator('app-scanner-static form'), 'Formulaire fermé').toHaveCount(0);
    });

    test("Rechercher un acte d'imagerie inconnu ne propose aucun acte", async ({ page }) => {
      const imagerie = new ImagerieDashboardPage(page);
      await imagerie.openNewActeModal();
      await imagerie.searchActe('zzz-qa-inconnu');
      await expect(imagerie.newActeButton.getByText(/Aucun acte ne correspond/), 'Message "aucun acte"').toBeVisible();
      await expect(imagerie.subTypeChips, 'Aucun acte proposé').toHaveCount(0);
      await expect(imagerie.currentTypeBar, 'Aucun formulaire ouvert').toHaveCount(0);
    });
  });
});

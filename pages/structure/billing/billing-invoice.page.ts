// pages/structure/billing/billing-invoice.page.ts
import { type Page, type Locator, expect } from '@playwright/test';
import { UnsavedDialog } from '../shared/unsaved-dialog';

/**
 * Page "Nouvelle facture" (`/billing/billings-create`) : la facture tient sur une seule page.
 *   1. Recherche du patient (identifiant, prénom, nom…) puis clic sur sa ligne.
 *   2. Panier (`app-billing-cart`) : actes non facturés du patient, une ligne par acte, cochée dès
 *      qu'un prix est saisi ; à droite, le récapitulatif (prise en charge, part garant, net patient)
 *      et "Valider et émettre la facture" (confirmation, puis liste des factures du patient).
 *   "Ajouter un acte" ouvre la fenêtre "Ajouter des actes" : praticien et date communs (praticien
 *   repris par chaque acte, modifiable par acte), actes trouvés par la recherche (toutes catégories,
 *   catégorie affichée en petit), chambres avec entrée, sortie et nombre de jours.
 * Les anciennes étapes "Actes Médicaux" puis "Facturation" n'existent plus : les méthodes qui les
 * représentaient (proceedToBilling, openInvoiceTab…) sont gardées sans effet pour les specs.
 */
export class BillingInvoicePage {
    private readonly page: Page;

    // Recherche du patient
    private readonly identifiantInput: Locator;
    private readonly rechercherButton: Locator;
    private readonly resultRows: Locator;

    // Panier
    readonly cart: Locator;
    private readonly lines: Locator;
    readonly preview: Locator;
    private readonly coverSelect: Locator;
    readonly generateButton: Locator;
    /** Structure NEST (front eae60963) : produit facturé et site, obligatoires pour émettre. */
    readonly billedProductSelect: Locator;
    readonly siteSelect: Locator;

    // Fenêtre "Ajouter des actes"
    readonly addActModal: Locator;
    private readonly addActHeading: Locator;
    private readonly addActCaregiverSelect: Locator;
    private readonly addActSearch: Locator;
    private readonly addActSubmit: Locator;

    // Fenêtre de confirmation partagée (ModalComponent)
    private readonly confirmerButton: Locator;

    constructor(page: Page) {
        this.page = page;

        this.identifiantInput = page.getByPlaceholder('Identifiant patient…');
        this.rechercherButton = page.locator('.search-form').getByRole('button', { name: /Rechercher/ });
        this.resultRows = page.locator('table.patients-table tbody tr');

        this.cart = page.locator('app-billing-cart');
        this.lines = this.cart.locator('.acts-row.act');
        this.preview = this.cart.locator('aside.invoice-preview');
        // Sélecteur placé juste après son libellé : sur NEST, « Produit facturé » et « Site » ont aussi le leur (front eae60963)
        const selectAfter = (label: RegExp) => this.preview.locator('label.form-label-modern').filter({ hasText: label })
            .locator('xpath=following-sibling::ng-select[1]');
        this.coverSelect = selectAfter(/^\s*Prise en charge/);
        this.billedProductSelect = selectAfter(/^\s*Produit factur/);
        this.siteSelect = selectAfter(/^\s*Site/);
        this.generateButton = this.preview.getByRole('button', { name: /Valider et émettre la facture/ });

        this.addActModal = page.locator('.ama-card');
        this.addActHeading = this.addActModal.getByRole('heading', { name: 'Ajouter des actes' });
        this.addActCaregiverSelect = this.addActModal.locator('.ama-row ng-select').first();
        this.addActSearch = this.addActModal.getByRole('textbox', { name: 'Rechercher un acte' });
        this.addActSubmit = this.addActModal.locator('.ama-footer').getByRole('button', { name: /^\W*Ajouter/ });

        this.confirmerButton = page.getByRole('button', { name: 'Confirmer' });
    }

    // ======================== Recherche du patient ========================

    async searchPatientByIdentifier(identifier: string): Promise<void> {
        // "Changer de patient" quand un patient est déjà choisi (le panier masque alors la recherche)
        const change = this.page.getByRole('button', { name: /Changer de patient/ });
        if (await change.isVisible().catch(() => false)) await change.click();
        await this.identifiantInput.fill(identifier);
        const searched = this.page.waitForResponse(r => r.url().includes('/patients/getAll') && r.request().method() === 'POST', { timeout: 30000 }).catch(() => null);
        await this.rechercherButton.click();
        await searched;
        await this.page.getByText('Recherche en cours…').waitFor({ state: 'hidden', timeout: 15000 }).catch(() => { });
    }

    async getSearchResultsCount(): Promise<number> {
        return this.resultRows.count();
    }

    /** Choisit le premier patient trouvé : le panier de ses actes à facturer s'affiche. */
    async selectFirstSearchResult(): Promise<void> {
        await this.resultRows.first().click();
        await expect(this.cart, 'Panier du patient affiché').toBeVisible({ timeout: 15000 });
        await this.waitCartLoaded();
    }

    /** Attend la fin du chargement des actes du panier. */
    private async waitCartLoaded(): Promise<void> {
        await expect(this.cart.getByText('Chargement des actes…'), 'Actes du patient chargés').toBeHidden({ timeout: 30000 });
    }

    // ======================== Fenêtre "Ajouter des actes" ========================

    async openAddActModal(): Promise<void> {
        await this.page.locator('.patient-card').getByRole('button', { name: /Ajouter un acte/ }).click();
        await expect(this.addActHeading).toBeVisible();
    }

    /**
     * Ferme la fenêtre "Ajouter des actes" sans enregistrer. Avec des actes choisis mais pas ajoutés,
     * l'application demande confirmation (« SAISIE NON ENREGISTRÉE », frontend e4a9d9ad) :
     * « Fermer sans enregistrer ». `expectConfirm` vérifie en plus que la confirmation apparaît (true)
     * ou non (false).
     */
    async closeAddActModal(opts: { expectConfirm?: boolean } = {}): Promise<void> {
        const dialog = new UnsavedDialog(this.page);
        await this.addActModal.locator('.ama-footer').getByRole('button', { name: 'Fermer' }).click();
        const confirm = await Promise.race([
            dialog.root.waitFor({ timeout: 10000 }).then(() => true),
            this.addActHeading.waitFor({ state: 'hidden', timeout: 10000 }).then(() => false),
        ]).catch(() => false);
        if (opts.expectConfirm !== undefined) expect(confirm, 'Confirmation « Saisie non enregistrée » à la fermeture').toBe(opts.expectConfirm);
        if (confirm) {
            await dialog.expectOpen(/SAISIE NON ENREGISTRÉE/, /actes sélectionnés seront perdus/);
            await dialog.answer(/Fermer sans enregistrer/);
        }
        await expect(this.addActHeading).toBeHidden();
    }

    /** « Fermer » avec des actes choisis, puis « Revenir à la saisie » : la fenêtre reste ouverte. */
    async closeAddActModalThenGoBack(): Promise<void> {
        const dialog = new UnsavedDialog(this.page);
        await this.addActModal.locator('.ama-footer').getByRole('button', { name: 'Fermer' }).click();
        await dialog.expectOpen(/SAISIE NON ENREGISTRÉE/, /actes sélectionnés seront perdus/);
        await dialog.answer(/Revenir à la saisie/);
        await expect(this.addActHeading).toBeVisible();
    }

    /** Praticien commun : celui demandé, sinon le premier proposé s'il n'y en a pas déjà un. */
    private async chooseCaregiver(practitioner?: string): Promise<void> {
        if (!practitioner && await this.addActCaregiverSelect.locator('.ng-value').count() > 0) return;
        await this.addActCaregiverSelect.locator('.ng-select-container').click();
        const options = this.page.locator('.ng-dropdown-panel:visible .ng-option:not(.ng-option-disabled)');
        // Espaces souples : un nom peut être enregistré avec un espace double ("Médecin  Saré"), affiché simple
        const pattern = practitioner && new RegExp(practitioner.trim().split(/\s+/).map(escapeRegExp).join('\\s+'), 'i');
        const option = pattern ? options.filter({ hasText: pattern }).first() : options.first();
        await expect(option, practitioner ? `Praticien "${practitioner}" proposé` : 'Un praticien proposé').toBeVisible({ timeout: 10000 });
        await option.click();
    }

    /**
     * Actes proposés par la recherche (toutes catégories : plus de pastilles de catégorie), d'une
     * catégorie donnée : chaque résultat affiche sa catégorie en petit, en forme courte pour certaines
     * ("ACTE DE CONSULTATION" → "Consultation", "ACTE D'IMAGERIE" → "Acte d'imagerie").
     */
    private resultsOf(category: string): Locator {
        const short = category.replace(/^\s*ACTE\s+(DE\s+|D['’])/i, '');
        const acts = this.addActModal.locator('.ama-acts .ama-act');
        return acts.filter({
            has: this.page.locator('small', { hasText: new RegExp(`^\\s*(acte\\s+(de\\s+|d['’]))?${pattern(short)}\\s*$`, 'i') }),
        // Une seule catégorie dans la structure (catégorie active d'office) : pas de catégorie affichée
        }).or(acts.filter({ hasNot: this.page.locator('small') }));
    }

    /**
     * Bouton d'un acte proposé, d'après son nom (`.ama-act-name`). Le libellé peut porter ou non le
     * préfixe de domaine ("Consultation cardiologique" / "Cardiologique") : les deux formes sont acceptées.
     */
    private actButton(act: string, category?: string): Locator {
        const rest = act.replace(/^\s*(consultation|visite)\s+/i, '');
        const buttons = category ? this.resultsOf(category) : this.addActModal.locator('.ama-acts .ama-act');
        return buttons.filter({
            has: this.page.locator('.ama-act-name', { hasText: new RegExp(`^\\s*((consultation|visite)\\s+)?${pattern(rest)}\\s*$`, 'i') }),
        });
    }

    /** Recherche des actes (nom ou catégorie, accents ignorés) ; la recherche est limitée à 80 résultats. */
    private async searchActs(term: string): Promise<void> {
        await this.addActSearch.fill(term.replace(/\s+/g, ' ').trim());
    }

    /** Choisit un acte : recherche sur son nom, puis le résultat de la bonne catégorie. */
    private async pickAct(category: string, act: string): Promise<void> {
        await this.searchActs(act.replace(/^\s*(consultation|visite)\s+/i, ''));
        const button = this.actButton(act, category).first();
        await expect(button, `Acte "${act}" (${category}) proposé`).toBeVisible({ timeout: 10000 });
        await button.click();
        await this.addActSearch.fill('');
    }

    /** Choisit le premier acte proposé (toutes catégories, par ordre alphabétique). */
    private async pickFirstAct(): Promise<void> {
        // Toutes les catégories s'appellent « Acte … » : la recherche « acte » propose tous les actes
        await this.searchActs('acte');
        const first = this.addActModal.locator('.ama-acts .ama-act').first();
        await expect(first, 'Un acte proposé').toBeVisible({ timeout: 10000 });
        await first.click();
        await this.addActSearch.fill('');
    }

    /** Choisit des actes dans la fenêtre ouverte, sans enregistrer. */
    async pickActs(acts: { category: string; act: string }[]): Promise<void> {
        for (const act of acts) await this.pickAct(act.category, act.act);
    }

    /** Choisit un acte dans la fenêtre ouverte (praticien commun : le premier proposé si aucun). */
    async pickActWithCaregiver(act: { category: string; act: string }): Promise<void> {
        await this.chooseCaregiver();
        await this.pickAct(act.category, act.act);
    }

    /** Prix d'un acte choisi dans la fenêtre (repris dans la facture ; plus mémorisé sur le poste depuis le 2026-11-20). */
    pickedPrice(act: string): Locator {
        const rest = act.replace(/^\s*(consultation|visite)\s+/i, '');
        return this.addActModal.locator('.ama-picked')
            .filter({ has: this.page.locator('.ama-picked-name', { hasText: new RegExp(`^\\s*((consultation|visite)\\s+)?${pattern(rest)}\\s*$`, 'i') }) })
            .locator('.ama-price input');
    }

    /** Bouton « Effacer les prix mémorisés » (retiré le 2026-11-20 : ne doit plus apparaître). */
    get clearRememberedPricesButton(): Locator {
        return this.addActModal.getByRole('button', { name: /Effacer les prix mémorisés/ });
    }

    /** Praticiens proposés dans le sélecteur du praticien commun (liste refermée). */
    async caregiverOptions(): Promise<string[]> {
        await this.addActCaregiverSelect.locator('.ng-select-container').click();
        const options = this.page.locator('.ng-dropdown-panel:visible .ng-option:not(.ng-option-disabled)');
        await expect(options.first(), 'Praticiens proposés').toBeVisible({ timeout: 10000 });
        // Noms en majuscules (comme affichés), comparés à lineCaregivers()
        const names = (await options.allInnerTexts()).map(s => s.replace(/\s+/g, ' ').trim().toUpperCase()).filter(Boolean);
        // Pas d'Échap : la fenêtre "Ajouter des actes" se fermerait avec la liste
        await this.addActHeading.click();
        await expect(options.first()).toBeHidden();
        return names;
    }

    /** Choisit le praticien commun (nom exact proposé). */
    async setCommonCaregiver(name: string): Promise<void> {
        await this.chooseCaregiver(name);
        // Casse ignorée : la liste affiche les noms en majuscules (CSS), le champ tel quel
        await expect(this.addActCaregiverSelect.locator('.ng-value'), `Praticien commun "${name}"`).toContainText(name, { ignoreCase: true });
    }

    /** Praticien affiché sur chaque acte choisi (plusieurs actes : un sélecteur par acte). */
    async lineCaregivers(): Promise<string[]> {
        const values = this.addActModal.locator('.ama-picked .ama-line-select');
        return (await values.evaluateAll(els => els.map(e => e.querySelector('.ng-value-label')?.textContent ?? '')))
            .map(s => s.replace(/\s+/g, ' ').trim().toUpperCase());
    }

    /** "Ajouter" : l'acte est enregistré pour le patient (il arrive coché dans le panier) et la fenêtre se ferme. */
    async submitAddActForm(): Promise<void> {
        const saved = this.page.waitForResponse(r => r.url().includes('/billableacts') && r.request().method() === 'POST', { timeout: 30000 });
        await this.addActSubmit.click();
        const res = await saved;
        expect(res.status(), 'Ajout des actes : réponse du serveur').toBeLessThan(400);
        await expect(this.addActHeading).toBeHidden({ timeout: 30000 });
        await this.waitCartLoaded();
    }

    /** Ajoute au patient courant le premier acte proposé (premier praticien). */
    async seedBillableAct(): Promise<void> {
        await this.openAddActModal();
        await this.chooseCaregiver();
        await this.pickFirstAct();
        await this.submitAddActForm();
    }

    /**
     * Ajoute un acte précis au patient courant (premier praticien proposé). Pour une chambre,
     * `days` jours : entrée à 10:00 il y a `days − 1` jours, sortie aujourd'hui à 10:00 (avant 18 h,
     * donc chaque jour calendaire compte), et le nombre de jours calculé doit valoir `days`.
     */
    async addAct(act: { category: string; act: string; days?: number }, practitioner?: string): Promise<void> {
        await this.openAddActModal();
        await this.chooseCaregiver(practitioner);
        await this.pickAct(act.category, act.act);
        if (act.days) {
            await this.setRoomStay(dateTimeLocal(-(act.days - 1), '10:00'), dateTimeLocal(0, '10:00'));
            await expect(this.roomQuantity, `Chambre : ${act.days} jour(s)`).toHaveValue(String(act.days));
        }
        await this.submitAddActForm();
    }

    /**
     * Noms des actes d'une catégorie proposés dans "Ajouter des actes" pour la recherche `search`
     * (par défaut le nom de la catégorie ; la recherche est limitée à 80 résultats : chercher l'acte
     * voulu par son nom pour une catégorie très fournie). Fenêtre refermée sans enregistrer.
     */
    async proposedActs(category: string, search: string = category): Promise<string[]> {
        await this.openAddActModal();
        await this.searchActs(search);
        // Résultats affichés, ou « Aucun acte ne correspond » (catégorie ou acte désactivé, par exemple)
        await expect(this.addActModal.locator('.ama-acts .ama-act, .ama-acts .ama-hint').first()).toBeVisible({ timeout: 10000 });
        const names = (await this.resultsOf(category).locator('.ama-act-name').allInnerTexts())
            .map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
        await this.closeAddActModal();
        return names;
    }

    // ======================== Chambre : séjour ========================

    /** Ligne de la chambre choisie dans la fenêtre (entrée, sortie, jours). */
    private get roomBlock(): Locator {
        return this.addActModal.locator('.ama-room').first();
    }

    /** Nombre de jours calculé par la fenêtre pour une chambre. */
    get roomQuantity(): Locator {
        return this.roomBlock.locator('.ama-qty input');
    }

    /** Message affiché quand la sortie n'est pas après l'entrée. */
    get roomStayError(): Locator {
        return this.addActModal.getByText(/La sortie doit être après l'entrée/i);
    }

    get addActSaveButton(): Locator {
        return this.addActSubmit;
    }

    /** Ouvre "Ajouter des actes" avec une chambre choisie (praticien choisi) : seules les dates restent à saisir. */
    async openRoomForm(room = 'CHAMBRE CATÉGORIE 1'): Promise<void> {
        await this.openAddActModal();
        await this.chooseCaregiver();
        await this.pickAct('ACTE DE CHAMBRE', room);
        await expect(this.roomBlock, 'Entrée et sortie demandées pour une chambre').toBeVisible();
    }

    /** Saisit l'entrée et la sortie ("AAAA-MM-JJTHH:mm") du séjour en chambre. */
    async setRoomStay(entry: string, exit: string): Promise<void> {
        const [entryInput, exitInput] = [this.roomBlock.locator('input[type="datetime-local"]').nth(0), this.roomBlock.locator('input[type="datetime-local"]').nth(1)];
        await entryInput.fill(entry);
        await entryInput.dispatchEvent('change');
        await exitInput.fill(exit);
        await exitInput.dispatchEvent('change');
    }

    /** Ligne d'une chambre à facturer, retrouvée par son entrée affichée "JJ/MM/AA HH:mm". */
    async findPendingRoom(room: string, entry: string): Promise<Locator> {
        await this.showAllPeriod();
        const row = this.lineOf(room).filter({ has: this.page.locator('.stay', { hasText: entry }) });
        await expect(row.first(), `Chambre "${room}" entrée le ${entry} à facturer`).toBeVisible({ timeout: 15000 });
        return row.first();
    }

    // ======================== Panier : actes à facturer ========================

    /** Période "Tous" : les actes plus anciens que la semaine restent visibles. */
    private async showAllPeriod(): Promise<void> {
        const all = this.cart.locator('.period-switch').getByRole('button', { name: /^Tous/ });
        if (await all.isVisible().catch(() => false) && !(await all.getAttribute('class'))?.includes('active')) await all.click();
    }

    /** Lignes du panier d'un acte (nom affiché, sans tenir compte de la casse ni des espaces). */
    lineOf(act: string): Locator {
        return this.lines.filter({ has: this.page.locator('.col-name .name', { hasText: new RegExp(`^\\s*${pattern(act)}\\s*$`, 'i') }) });
    }

    /** Champ "Prix unitaire" d'une ligne du panier. */
    priceInput(line: Locator): Locator {
        return line.locator('.col-price input');
    }

    /**
     * Date modifiable d'une ligne : seulement pour un acte ajouté depuis la facture (« Ajouter des
     * actes »), coché ou non ; un acte venu d'un module (consultation, examen…) est en lecture seule.
     */
    lineDateInput(line: Locator): Locator {
        return line.locator('.col-date input[type="date"]');
    }

    /** Praticien modifiable d'une ligne (mêmes conditions que la date ; colonne Praticien du grand écran). */
    lineCaregiverSelect(line: Locator): Locator {
        return line.locator('.col-caregiver ng-select');
    }

    /** Bouton « Enregistrer la date et le praticien » d'une ligne, affiché après une modification. */
    lineSaveButton(line: Locator): Locator {
        return line.locator('.col-caregiver .line-save');
    }

    /** Praticien affiché sur une ligne (sélecteur ou texte), en majuscules comme caregiverOptions(). */
    async lineCaregiver(line: Locator): Promise<string> {
        const select = this.lineCaregiverSelect(line);
        const text = await select.count() > 0
            ? await select.locator('.ng-value-label').first().textContent() ?? ''
            : await line.locator('.col-caregiver').innerText();
        return text.replace(/\s+/g, ' ').trim().toUpperCase();
    }

    /** Change la date d'une ligne ("AAAA-MM-JJ"). */
    async setLineDate(line: Locator, isoDay: string): Promise<void> {
        await this.lineDateInput(line).fill(isoDay);
        await expect(this.lineDateInput(line)).toHaveValue(isoDay);
    }

    /** Change le praticien d'une ligne (nom proposé, casse ignorée). */
    async setLineCaregiver(line: Locator, name: string): Promise<void> {
        await this.lineCaregiverSelect(line).locator('.ng-select-container').click();
        const option = this.page.locator('.ng-dropdown-panel:visible .ng-option').filter({ hasText: new RegExp(`^\\s*${pattern(name)}\\s*$`, 'i') }).first();
        await expect(option, `Praticien "${name}" proposé sur la ligne`).toBeVisible({ timeout: 10000 });
        await option.click();
        await expect.poll(() => this.lineCaregiver(line)).toBe(name.toUpperCase());
    }

    /** Enregistre la date / le praticien modifiés d'une ligne, sans émettre la facture. */
    async saveLineEdits(line: Locator): Promise<void> {
        const saved = this.page.waitForResponse(r => r.url().includes('/billableacts') && r.request().method() === 'PUT', { timeout: 30000 });
        await this.lineSaveButton(line).click();
        const res = await saved;
        expect(res.status(), "Enregistrement de l'acte : réponse du serveur").toBeLessThan(400);
        const body = await res.text().catch(() => '');
        expect([200, 201], `Enregistrement de l'acte : code de la réponse (${body.slice(0, 300)})`).toContain(Number(JSON.parse(body || '{}')?.code));
        await expect(this.lineSaveButton(line), 'Bouton masqué une fois enregistré').toHaveCount(0);
    }

    /** Message de succès de l'enregistrement de la date / du praticien d'une ligne. */
    get lineSavedMessage(): Locator {
        return this.page.getByText("La date et le praticien de l'acte ont été enregistrés").first();
    }

    /** Une ligne du panier est-elle cochée ? */
    async isSelected(line: Locator): Promise<boolean> {
        return (await line.getAttribute('class'))?.includes('selected') ?? false;
    }

    /**
     * Ligne à facturer d'un acte : la première dont le prix n'est pas saisi (sauf `anyRow`), en
     * préférant une ligne déjà cochée (acte qu'on vient d'ajouter) ; null si l'acte n'est pas dans le panier.
     */
    async showPendingAct(act: string, anyRow = false): Promise<Locator | null> {
        if (!await this.cart.isVisible().catch(() => false)) return null;
        await this.waitCartLoaded();
        await this.showAllPeriod();
        const rows = this.lineOf(act);
        if (anyRow) return await rows.count() > 0 ? rows.first() : null;
        for (const selectedFirst of [true, false]) {
            for (let i = 0; i < await rows.count(); i++) {
                const row = rows.nth(i);
                if ((await this.priceInput(row).inputValue()) === '' && (!selectedFirst || await this.isSelected(row))) return row;
            }
        }
        return null;
    }

    /**
     * Ligne cochée d'un acte dont le prix est celui repris automatiquement (dernier prix saisi sur ce
     * poste, égal à l'indication du champ) : un acte qu'on vient d'ajouter arrive ainsi chiffré.
     */
    private async autoPricedLine(act: string): Promise<Locator | null> {
        const rows = this.lineOf(act);
        for (let i = 0; i < await rows.count(); i++) {
            const row = rows.nth(i);
            const input = this.priceInput(row);
            const value = (await input.inputValue()).replace(/\s/g, '');
            const hint = ((await input.getAttribute('placeholder')) ?? '').replace(/\s/g, '');
            if (await this.isSelected(row) && value !== '' && value === hint) return row;
        }
        return null;
    }

    /** Saisit le prix unitaire (journalier pour une chambre) d'un acte non encore chiffré : la ligne se coche. */
    async setActAmount(act: string, amount: number): Promise<void> {
        const row = await this.showPendingAct(act) ?? await this.autoPricedLine(act);
        if (!row) throw new Error(`Acte "${act}" à facturer introuvable (ou déjà chiffré) dans le panier`);
        await this.priceInput(row).fill(String(amount));
        await expect.poll(() => this.isSelected(row), { message: `"${act}" coché par la saisie du prix` }).toBe(true);
    }

    /**
     * Saisit le prix d'une ligne non chiffrée (true si une ligne a été trouvée) : d'abord une ligne
     * déjà cochée (un acte qu'on vient d'ajouter arrive coché d'office), sinon la première venue.
     */
    async fillFirstAvailableActAmount(amount: string = '5000'): Promise<boolean> {
        await this.waitCartLoaded();
        await this.showAllPeriod();
        for (const selectedFirst of [true, false]) {
            for (let i = 0; i < await this.lines.count(); i++) {
                const line = this.lines.nth(i);
                const input = this.priceInput(line);
                if ((await input.inputValue()) === '' && (!selectedFirst || await this.isSelected(line))) {
                    await input.fill(amount);
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Coche ou décoche une ligne (clic sur sa case). Pas sur la date : pour un acte ajouté depuis la
     * facture, date et praticien sont des champs modifiables qui n'agissent pas sur la sélection.
     */
    async toggleLine(line: Locator): Promise<void> {
        await line.locator('.box').click();
    }

    /** Actes du panier (toBill) et actes cochés pour la facture (inInvoice). */
    async counters(): Promise<{ toBill: number; inInvoice: number }> {
        await this.waitCartLoaded();
        const toBill = await this.lines.count();
        let inInvoice = 0;
        for (let i = 0; i < toBill; i++) if (await this.isSelected(this.lines.nth(i))) inInvoice++;
        return { toBill, inInvoice };
    }

    /** Ligne d'un acte coché dans le récapitulatif de la facture. */
    invoiceLine(act: string): Locator {
        return this.preview.locator('.preview-line').filter({ has: this.page.locator('.pl-name', { hasText: new RegExp(`^\\s*${pattern(act)}\\s*$`, 'i') }) });
    }

    /** Décoche les actes indiqués : ils sortent de la facture (et restent à facturer). */
    async removeFromInvoice(acts: string[]): Promise<void> {
        for (const act of acts) {
            const line = this.lineOf(act).first();
            if (await this.isSelected(line)) await this.toggleLine(line);
            await expect(this.invoiceLine(act), `"${act}" retiré de la facture`).toHaveCount(0);
        }
    }

    /** Étiquette d'une ligne du panier ("Exclu", "30 % · plafond 6 000 F", "En attente"…). */
    lineTag(act: string, text: RegExp | string): Locator {
        return this.lineOf(act).first().locator('.tag').filter({ hasText: text });
    }

    // ======================== Prise en charge et émission ========================

    /** Prise en charge choisie (valeur du sélecteur) : l'active est présélectionnée depuis le 2026-11-20. */
    get selectedCover(): Locator {
        return this.coverSelect.locator('.ng-value');
    }

    /** Choisit la prise en charge de l'assureur indiqué (l'active est présélectionnée). */
    async chooseCover(insurer: string): Promise<void> {
        await this.coverSelect.locator('.ng-select-container').click();
        const option = this.page.locator('.ng-dropdown-panel:visible .ng-option').filter({ hasText: insurer }).first();
        await expect(option, `Prise en charge "${insurer}" proposée`).toBeVisible({ timeout: 10000 });
        await option.click();
    }

    /** Choisit, s'il y en a une, la première prise en charge proposée. */
    async tryApplyFirstAvailableInsurance(): Promise<void> {
        if (!await this.coverSelect.isVisible().catch(() => false)) return;
        await this.coverSelect.locator('.ng-select-container').click();
        const option = this.page.locator('.ng-dropdown-panel:visible .ng-option:not(.ng-option-disabled)').first();
        if (await option.isVisible().catch(() => false)) await option.click();
        else await this.page.keyboard.press('Escape');
    }

    /** Retire la prise en charge choisie (croix du sélecteur) : le patient règle la totalité. */
    async clearCover(): Promise<void> {
        // Rien à retirer : aucune prise en charge choisie (ou proposée)
        if (!await this.coverSelect.isVisible().catch(() => false) || await this.coverSelect.locator('.ng-value').count() === 0) return;
        await this.coverSelect.hover();
        await this.coverSelect.locator('.ng-clear-wrapper').click();
        await expect(this.coverSelect.locator('.ng-value')).toHaveCount(0);
    }

    /** Taux et plafond de la prise en charge choisie, part garant et net patient (montants en nombres). */
    async coverSummary(): Promise<{ rate: number; cap: number; garant: number; patient: number }> {
        // Sans prise en charge le bloc "Taux / Plafond" n'existe pas : ne pas attendre un élément absent
        const metaBlock = this.preview.locator('.cover-meta').first();
        const meta = (await metaBlock.count() > 0 ? await metaBlock.innerText() : '').replace(/\s+/g, ' ');
        const after = (label: string) => toNumber(meta.match(new RegExp(`${label}\\s*([\\d\\s\\u202f\\u00a0.,]+)`))?.[1] ?? '');
        const value = async (label: string) => {
            const input = this.preview.getByLabel(label);
            return await input.isVisible().catch(() => false) ? toNumber(await input.inputValue()) : 0;
        };
        const covered = await this.coverSelect.locator('.ng-value').count() > 0;
        return {
            rate: covered ? after('Taux') : 0,
            cap: covered ? after('Plafond') : 0,
            garant: await value('Part prise en charge'),
            patient: await value('Net à payer patient'),
        };
    }

    /** Sans objet depuis la facture en une page : les actes chiffrés sont déjà cochés. */
    async proceedToBilling(): Promise<void> {
        await expect(this.preview.locator('.preview-line').first(), 'Au moins un acte dans la facture').toBeVisible({ timeout: 10000 });
    }

    /** Sans objet depuis la facture en une page (plus d'onglet "Facturation"). */
    async openInvoiceTab(): Promise<void> {
        await expect(this.cart).toBeVisible();
    }

    /** Sans objet depuis la facture en une page (plus d'onglet "Actes Médicaux"). */
    async openActsTab(): Promise<void> {
        await expect(this.cart).toBeVisible();
    }

    async expectGenerateButtonEnabled(): Promise<void> {
        await expect(this.generateButton).toBeEnabled({ timeout: 10000 });
    }

    // ======================== Produit facturé et site (NEST) ========================

    /** Valeur affichée d'un sélecteur (libellé choisi), '' si rien n'est choisi. */
    private async selectedLabel(select: Locator): Promise<string> {
        const value = select.locator('.ng-value-label');
        return await value.count() > 0 ? ((await value.first().textContent()) ?? "").trim() : '';
    }

    private async chooseIn(select: Locator, label: string): Promise<void> {
        await select.locator('.ng-select-container').click();
        const option = this.page.locator('.ng-dropdown-panel:visible .ng-option').filter({ hasText: label }).first();
        await expect(option, `Option "${label}" proposée`).toBeVisible({ timeout: 10000 });
        await option.click();
        await expect.poll(() => this.selectedLabel(select)).toBe(label);
    }

    /** Champ « Site » affiché (structure NEST ; le produit facturé est demandé partout depuis le front d999f452). */
    async hasSite(): Promise<boolean> {
        return this.siteSelect.isVisible().catch(() => false);
    }

    /** Produit facturé affiché (Analyse, Visite, Hospitalisation), '' si à choisir. */
    async billedProduct(): Promise<string> {
        return this.selectedLabel(this.billedProductSelect);
    }

    async chooseBilledProduct(label: 'Analyse' | 'Visite' | 'Hospitalisation'): Promise<void> {
        await this.chooseIn(this.billedProductSelect, label);
    }

    /** Site affiché (Plateau médical, Clinique), '' si à choisir. */
    async site(): Promise<string> {
        return this.selectedLabel(this.siteSelect);
    }

    async chooseSite(label: 'Plateau médical' | 'Clinique'): Promise<void> {
        await this.chooseIn(this.siteSelect, label);
    }

    /** Retire le produit facturé choisi (croix du sélecteur). */
    async clearBilledProduct(): Promise<void> {
        if (await this.billedProductSelect.locator('.ng-value').count() === 0) return;
        await this.billedProductSelect.hover();
        await this.billedProductSelect.locator('.ng-clear-wrapper').click();
        await expect(this.billedProductSelect.locator('.ng-value')).toHaveCount(0);
    }

    /**
     * Renseigne ce qui manque pour émettre : produit facturé s'il n'est pas pré-rempli (Visite par
     * défaut, toutes les structures) et, sur NEST, site (Plateau médical par défaut).
     */
    async fillProductAndSiteIfRequired(defaults: { product?: 'Analyse' | 'Visite' | 'Hospitalisation'; site?: 'Plateau médical' | 'Clinique' } = {}): Promise<void> {
        if (await this.billedProductSelect.isVisible().catch(() => false) && await this.billedProduct() === '') {
            await this.chooseBilledProduct(defaults.product ?? 'Visite');
        }
        if (await this.hasSite() && await this.site() === '') await this.chooseSite(defaults.site ?? 'Plateau médical');
    }

    /** "Valider et émettre la facture", confirmation, puis liste des factures du patient. */
    async generateInvoice(): Promise<void> {
        await this.fillProductAndSiteIfRequired();
        await this.expectGenerateButtonEnabled();
        await this.generateButton.click();
        await expect(this.page.getByText(/Émettre la facture pour ces actes/i)).toBeVisible();
        const created = this.page.waitForResponse(r => /\/invoices$/.test(r.url().split('?')[0]) && r.request().method() === 'POST', { timeout: 60000 });
        await this.confirmerButton.click();
        const res = await created;
        expect(res.status(), 'Émission de la facture : réponse du serveur').toBeLessThan(400);
        await this.page.waitForURL('**/billing/billings-patients**', { timeout: 30000 });
    }

    // ======================== Flux complets ========================

    /**
     * Facture au patient (recherché par identifiant) un acte réalisé par le praticien indiqué :
     * l'acte demandé, sinon le premier acte de la première catégorie, au montant donné.
     */
    async createInvoiceForPractitioner(
        patientIdentifier: string,
        practitioner: string,
        act?: { category: string; act: string },
        amount: string = '5000',
    ): Promise<void> {
        await this.searchPatientByIdentifier(patientIdentifier);
        expect(await this.getSearchResultsCount()).toBeGreaterThan(0);
        await this.selectFirstSearchResult();
        if (act) {
            await this.addAct(act, practitioner);
            // Montant saisi sur SA ligne (le patient peut avoir d'autres actes à facturer)
            await this.setActAmount(act.act, Number(amount));
        } else {
            await this.openAddActModal();
            await this.chooseCaregiver(practitioner);
            await this.pickFirstAct();
            await this.submitAddActForm();
            expect(await this.fillFirstAvailableActAmount(amount)).toBeTruthy();
        }
        await this.generateInvoice();
    }

    async createInvoiceForPatient(patientIdentifier: string, amount: string = '5000'): Promise<void> {
        await this.searchPatientByIdentifier(patientIdentifier);
        expect(await this.getSearchResultsCount(), `Aucun patient trouvé pour l'identifiant "${patientIdentifier}"`).toBeGreaterThan(0);
        await this.selectFirstSearchResult();
        await this.seedBillableAct();
        const filled = await this.fillFirstAvailableActAmount(amount);
        expect(filled, "Aucune ligne d'acte à chiffrer dans le panier après l'ajout de l'acte de test").toBeTruthy();
        await this.generateInvoice();
    }
}

/** Date-heure locale "AAAA-MM-JJTHH:mm" à `offsetDays` jours d'aujourd'hui (champ datetime-local). */
export function dateTimeLocal(offsetDays: number, time: string): string {
    const d = new Date(Date.now() + offsetDays * 86400000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${time}`;
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Libellé en expression : casse ignorée par l'appelant, espaces multiples tolérés. */
function pattern(label: string): string {
    return escapeRegExp(label.replace(/\s+/g, ' ').trim()).replace(/ /g, '\\s+');
}

/** "12 000", "12 000,00" ou "80 %" → nombre (séparateurs de milliers ignorés, virgule décimale). */
function toNumber(value: string): number {
    const cleaned = value.replace(/[\s  ]/g, '').replace(/[^\d,.-]/g, '').replace(',', '.');
    return Number(cleaned) || 0;
}

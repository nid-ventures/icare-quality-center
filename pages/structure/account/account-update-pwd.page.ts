// pages/structure/account/account-update-pwd.page.ts
import { type Page, type Locator, expect } from '@playwright/test';

/**
 * Page object pour le modal "Changer mot de passe" (".bd-update-pwd-modal-lg").
 */
export class AccountUpdatePwdPage {
  private readonly root: Locator;
  private readonly modalTitle: Locator;
  private readonly passwordInput: Locator;
  private readonly repasswordInput: Locator;
  private readonly saveButton: Locator;
  private readonly closeButton: Locator;
  private readonly successMessage: Locator;

  constructor(private readonly page: Page) {
    this.root = page.locator('.bd-update-pwd-modal-lg');
    this.modalTitle = this.root.getByRole('heading', { name: 'Changer mot de passe' });
    this.passwordInput = this.root.locator('#password');
    this.repasswordInput = this.root.locator('#repassword');
    // Bouton sans icône ici mais désactivé tant que le formulaire est invalide.
    this.saveButton = this.root.getByRole('button', { name: /Enregistrer/ });
    this.closeButton = this.root.getByRole('button', { name: 'Fermer' });
    this.successMessage = this.root.getByText('La mise à jour du mot de passe a bien réussi');
  }

  async expectOpen() {
    await expect(this.modalTitle).toBeVisible();
  }

  async fillPasswords(password: string) {
    await this.passwordInput.fill(password);
    await this.repasswordInput.fill(password);
  }

  async save() {
    await expect(this.saveButton).toBeEnabled();
    await this.saveButton.click();
  }

  async expectSuccessMessage() {
    // Message affiché une seconde avant la fermeture du modal (rMessage "bUpdate", corrigé dans le front).
    // En visuel (SLOWMO 1,5 s après le clic) il a déjà disparu : la fermeture du modal suffit alors,
    // car en cas d'échec le modal reste ouvert avec « Erreur lors de la mise à jour ».
    const error = this.root.getByText('Erreur lors de la mise à jour');
    await expect(async () => {
      expect(await error.isVisible(), 'Erreur lors de la mise à jour du mot de passe').toBe(false);
      if (await this.successMessage.isVisible()) return;
      expect(await this.modalTitle.isVisible(), 'Modal « Changer mot de passe » toujours ouvert').toBe(false);
    }).toPass({ timeout: 15000 });
    await expect(this.modalTitle).toBeHidden({ timeout: 15000 });
  }

  /** Mot de passe et confirmation distincts. */
  async fillPasswordPair(password: string, repassword: string) {
    await this.passwordInput.fill(password);
    await this.repasswordInput.fill(repassword);
  }

  get save_(): Locator { return this.saveButton; }
  get form(): Locator { return this.root; }

  async close() {
    await this.closeButton.click();
  }
}

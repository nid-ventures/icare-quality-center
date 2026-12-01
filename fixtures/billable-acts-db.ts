import mysql from 'mysql2/promise';
import { test, expect } from '@playwright/test';

/**
 * Lecture seule de la table billable_act de la structure testée (base `hi_<TENANT>`), pour les
 * contrôles en base des actes à facturer : seulement en local (base Docker accessible avec les DB_*
 * de .env.local). Ailleurs, ou si la base ne répond pas, le contrôle est sauté et signalé en annotation.
 */
export type BillableActRow = {
  id: number;
  medical_act_id: number | null;
  invoice_id: number | null;
  medical_billable: string | null;
  /** MEDICALBILLABLE (acte) ou TREATMENTROOM (salle) : medical_billable est l'id dans la table de ce type. */
  type: string | null;
  status: number;
};

export async function billableActRows(patientIdentifier: string): Promise<BillableActRow[] | null> {
  if ((process.env.TEST_ENV ?? '') !== 'local' || !process.env.DB_HOST) return null;
  let connection: mysql.Connection | undefined;
  try {
    connection = await mysql.createConnection({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT) || 3306,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: `hi_${process.env.TENANT || 'nest'}`,
      ssl: { rejectUnauthorized: false },
      connectTimeout: 10000,
    });
    const [rows] = await connection.query<mysql.RowDataPacket[]>(
      'SELECT id, medical_act_id, invoice_id, medical_billable, type, status FROM billable_act WHERE patient_identifier = ? ORDER BY id',
      [patientIdentifier],
    );
    return rows.map(r => ({ id: r.id, medical_act_id: r.medical_act_id, invoice_id: r.invoice_id, medical_billable: r.medical_billable, type: r.type, status: Number(r.status) }));
  } catch (error) {
    test.info().annotations.push({ type: 'Contrôle en base sauté', description: String((error as Error).message ?? error).slice(0, 200) });
    return null;
  } finally {
    await connection?.end().catch(() => {});
  }
}

/**
 * Ligne sans acte médical : acte ajouté depuis une facture (« Ajouter des actes »). medical_act_id NULL,
 * ou 0 depuis le backend 9c3f9e7 (23/11, comme en production).
 */
export const withoutMedicalAct = (row: BillableActRow) => !row.medical_act_id;

/**
 * Contrôle en base des actes à facturer du patient : aucun acte orphelin (sans acte médical ni
 * facture, non facturé) en dehors de ceux attendus, aucun doublon, et le nombre attendu de lignes
 * rattachées à un acte médical (non facturées / facturées).
 */
export async function expectBillableActsInDb(
  patientIdentifier: string,
  expected: { pending: number; billed: number; orphans?: number },
): Promise<void> {
  await test.step(`Base : ${expected.pending} acte(s) à facturer et ${expected.billed} facturé(s) rattachés, sans orphelin ni doublon`, async () => {
    const rows = await billableActRows(patientIdentifier);
    if (!rows) return;
    const attached = rows.filter(r => !withoutMedicalAct(r));
    const orphans = rows.filter(r => withoutMedicalAct(r) && !r.invoice_id && r.status === 0);
    expect.soft(orphans.length, `Actes orphelins (sans acte médical ni facture) : ${JSON.stringify(orphans)}`).toBe(expected.orphans ?? 0);
    expect.soft(attached.filter(r => !r.invoice_id).length, 'Lignes rattachées non facturées').toBe(expected.pending);
    expect.soft(attached.filter(r => !!r.invoice_id).length, 'Lignes rattachées facturées').toBe(expected.billed);
    // Un acte et une salle peuvent avoir le même id (tables différentes) : le type fait partie de la clé.
    const keys = attached.map(r => `${r.medical_act_id}/${r.type}/${r.medical_billable}`);
    expect.soft(keys.filter((k, i) => keys.indexOf(k) !== i), 'Doublons (même acte médical, même acte à facturer)').toEqual([]);
  });
}

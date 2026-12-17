import type { FieldKey, QuestionEdit } from '@reimsys/shared';

/** A question of the person's own, as edited. A new one has no id until it is saved. */
export interface QRow extends QuestionEdit { key: string }
/** The settings that say which questions are asked and required. They are in Settings too: the same values, kept in one place. */
export interface Flags { requireInvoiceNo: boolean; requireVendorAddress: boolean; requireVendorTin: boolean; showDescription: boolean }
export const FLAG_FOR: Partial<Record<FieldKey, keyof Flags>> = { invoiceNo: 'requireInvoiceNo', vendorAddress: 'requireVendorAddress', vendorTin: 'requireVendorTin', description: 'showDescription' };

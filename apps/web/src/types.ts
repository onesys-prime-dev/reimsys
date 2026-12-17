import type { BatchStep, MealException, MealProblem, ReceiptAction, ReceiptStatus, RequestKind, ReturnIssueCode, TaxImpact } from '@reimsys/shared';

export interface ReceiptBrief {
  id: number;
  refNo: string;
  status: ReceiptStatus;
  version: number;
  payee: string;
  receiptDate: string;
  amount: number;
  /** What Accounting pays: the gross `amount` less what is `deducted`. */
  toPay: number;
  deducted: { tax: number; discount: number };
  invoiceNo: string | null;
  transactionType: 'product' | 'service' | 'rental' | null;
  birInvoice: boolean | null;
  /** Only receipts made before the client form have one. */
  category: { id: number; name: string } | null;
  encoder: { id: number; name: string };
  submittedAt: string | null;
  checkedAt: string | null;
  updatedAt: string;
  docNo: string | null;
  /** openedOn: the first receipt date its Med Ref's batch takes; empty on batches made before Med Refs had their own. */
  batch: { id: number; code: string; name: string | null; closedAt: string | null; openedOn: string | null } | null;
  /** Set when an admin accepted a receipt dated before the batch was opened, with the reason the Med Ref gave. */
  batchLateAt: string | null;
  batchLateNote: string | null;
  /** Set when an admin accepted a meal receipt the meal rule would not take, with the reason the Med Ref gave. */
  mealException: MealException | null;
  mealNote: string | null;
  /** The batch a withdrawn draft goes back to when it is sent again. */
  wantBatch: { id: number; code: string; name: string | null; closedAt: string | null } | null;
}

export interface EvidenceFile { id: number; fileName: string; mime: string; size: number; createdAt: string }

export interface ReceiptForm {
  birInvoice: boolean | null; invoiceUnderCompany: boolean | null; reasonForSpending: string | null; classification: string | null; classificationOther: string | null; seenCompany: boolean | null; seenTin: boolean | null; seenAddress: boolean | null; noBirReason: string | null;
  invoiceNo: string | null; vendorAddress: string | null; vendorTin: string | null; transactionType: string | null;
  vatType: string | null; vatableAmount: number | null; vatAmount: number | null; vatExemptAmount: number | null; discountAmount: number | null;
  chargeLocation: { id: number; name: string } | null;
  withheld: boolean | null; whtRate: number | null; whtAmount: number | null;
  /** The answers to the questions an administrator added, by question. */
  extra: Record<string, string>;
  /** What the Checker confirmed can be seen on the invoice. Null until a check was made. */
  checked: { company: boolean | null; tin: boolean | null; address: boolean | null } | null;
}

export interface ReceiptDetail extends ReceiptBrief {
  description: string | null;
  form: ReceiptForm;
  warnings: string[];
  impact: TaxImpact;
  incompleteReasons: string[];
  checkedBy: string | null; checkedAt: string | null; checkNote: string | null;
  decidedBy: string | null; decidedAt: string | null; decisionNote: string | null;
  lastNote: string | null;
  returnIssues: ReturnIssueCode[];
  createdAt: string;
  isOwner: boolean;
  canEdit: boolean;
  canCopy: boolean;
  canDelete: boolean;
  undoUntil: string | null;
  possibleDuplicates: { id: number; refNo: string; status: ReceiptStatus; encoder: string }[];
  actions: { action: ReceiptAction; note: 'none' | 'optional' | 'required' }[];
  evidence: EvidenceFile[];
  document: { id: number; docNo: string; status: string } | null;
  payment: PaymentInfo | null;
  /** Where it would go if submitted now; only for the person who submits it, while it is a draft or returned. */
  place: { batchId: number | null; code: string | null; openedOn: string | null; blocked: boolean; stays: boolean; returning: boolean; exempt: boolean } | null;
  /** The meal rule on this receipt: only for a meal, for the person who submits it or the admin answering a request. */
  meal: MealState | null;
  /** A request to accept it (older than the batch, or against the meal rule), still waiting or answered with no. */
  lateRequest: { id: number; status: 'pending' | 'rejected'; kinds: RequestKind[]; reason: string; batchCode: string; requester: string; decidedBy: string | null; decisionNote: string | null; createdAt: string } | null;
  canAnswerRequest: boolean;
  /** Approved or not, Accounting cannot pay it while its batch is open. */
  waitsForClose: boolean;
}

export interface MyBatch {
  today: string;
  open: { id: number; code: string; openedOn: string | null; count: number; total: number; draftsWaiting: number; requestsWaiting: number } | null;
}
export interface MealState { applies: boolean; blocked: boolean; problems: MealProblem[]; message: string | null; rule: string }

export interface BatchRequestItem {
  id: number; kinds: RequestKind[]; reason: string; createdAt: string; requester: { id: number; name: string }; own: boolean;
  batch: { id: number; code: string; openedOn: string | null };
  receipt: ReceiptBrief;
}

export interface Category { id: number; name: string; isActive: boolean; receiptCount?: number }
export interface HistoryItem {
  id: number; actor: string; action: string; summary: string | null; note: string | null; createdAt: string;
  /** On "marked as paid" entries: that payment, whether it was later reversed, and whether this person may open its proof. */
  payment?: { id: number; paymentNo: string; reversed: boolean; canOpenProof: boolean };
}

export interface CommentItem { id: number; body: string; createdAt: string; author: { id: number; name: string }; mine: boolean }

export interface PaymentInfo {
  id: number; paymentNo: string; method: string; paidOn: string; amount: number; shortReason: string | null;
  recordedBy: string; recordedAt: string | null; proof: { mime: string; size: number };
}
export interface PaymentQueue {
  groups: { payee: { id: number; name: string; branch: string | null }; count: number; total: number; receipts: ReceiptBrief[] }[];
  batches: { id: number; code: string; name: string | null; count: number; people: number; total: number }[];
  totals: { count: number; total: number };
  /** Approved receipts held back because their batch is still open. */
  waitingForClose: number;
}

export type { BatchStep };
interface BatchHead {
  id: number; code: string; name: string | null; closed: boolean; closedAt: string | null; createdAt: string; createdBy: { id: number; name: string }; count: number; total: number; counts: Record<string, number>;
  /** The Med Ref whose batch it is; empty on batches made before Med Refs had their own. */
  owner: { id: number; name: string } | null;
  openedOn: string | null;
}
export interface BatchSummary extends BatchHead { waiting: Partial<Record<BatchStep, number>> }
export interface BatchDetail extends BatchHead {
  /** Receipts in the batch at a step this person cannot see. */
  hidden: number;
  canClose: boolean;
  canReopen: boolean;
  draftsWaiting: number;
  requestsWaiting: number;
  steps: BatchStep[];
  ready: Partial<Record<BatchStep, number>>;
  receipts: (ReceiptBrief & { readyFor: BatchStep | null })[];
  /** The total this person would pay now (net amounts). */
  toPay: number;
  payable: { id: number; refNo: string; vendor: string; amount: number; toPay: number; deducted: { tax: number; discount: number }; version: number; person: string; personId: number }[];
}

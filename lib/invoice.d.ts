export declare function validateGstin(
  input: unknown,
): string | null | undefined | { error: string };
export declare function calculateGstBreakup(
  totalPaise: number,
  gstRatePercent?: number,
): {
  totalPaise: number;
  taxablePaise: number;
  gstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  gstRatePercent: number;
};
export declare function renderGstInvoiceHtml(params: {
  invoiceNumber: string;
  issuedAtIso?: string | null;
  paymentId?: string | null;
  orderId?: string | null;
  paymentMethod?: string | null;
  txType?: string | null;
  paymentStatusLabel?: string | null;
  amountPaise: number;
  buyerName?: string | null;
  buyerCompany?: string | null;
  buyerEmail?: string | null;
  buyerGstin?: string | null;
  buyerAddress?: string | null;
  sellerName?: string;
  sellerGstin?: string;
  sellerAddress?: string;
}): string;

export type PdfKind = 'position' | 'forecast' | 'goals' | 'debt' | 'history';
export const PDF_TITLES: Record<PdfKind, string> = {
  position: 'Current financial position', forecast: 'Three-paycheck forecast', goals: 'Goal progress', debt: 'Debt repayment projections', history: 'Historical financial summary',
};

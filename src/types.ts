export interface CarFinancing {
  cash?: boolean;
  tungaTaxi?: boolean;
  tungaIyawe?: boolean;
  withoutBank?: boolean;
  // Without Bank specific configuration
  withoutBankUpfront?: number | null; // upfront amount in RWF
  withoutBankPeriodMonths?: number | null;
  withoutBankMonthlyPayment?: number | null;
  withoutBankRemaining?: number | null;
  withoutBankNotes?: string;
}

export interface Car {
  id: number;
  name: string;
  category: string;
  price: number;
  year: number | null;
  location: string | null;
  range?: string;
  battery?: string;
  badge?: string;
  image?: string;
  gallery?: string[];
  status?: 'available' | 'reserved' | 'sold';
  featured?: boolean;
  fuel?: string;
  transmission?: string;
  body?: string;
  mileage?: string;
  color?: string;
  brand?: string;
  condition?: string;
  description?: string;
  notes?: string;
  notesExtra?: string;
  keywords?: string;
  source_url?: string;
  tempId?: string;
  financing?: CarFinancing;
}

export interface Lead {
  id: number;
  name: string;
  phone: string;
  interest: string;
  at: string;
}

export interface SiteSettings {
  heroImage?: string;
  categories: string[];
}
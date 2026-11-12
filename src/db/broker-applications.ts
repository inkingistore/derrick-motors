import { sql } from './connection';
import { newPublicId } from '../services/crm-identity';

export interface BrokerApplication {
  id: number;
  publicId: string;
  phone: string;
  customerId: number | null;
  fullName: string | null;
  location: string | null;
  vehicleCategories: string | null;
  vehicleBrands: string | null;
  alternativePhone: string | null;
  registrationStep: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  sourcePhoneNumberId: string | null;
  conversationId: number | null;
  submittedAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = {
  id: number; public_id: string; phone: string; customer_id: number | null;
  full_name: string | null; location: string | null; vehicle_categories: string | null;
  vehicle_brands: string | null; alternative_phone: string | null; registration_step: string;
  status: string; source_phone_number_id: string | null; conversation_id: number | null;
  submitted_at: string; reviewed_at: string | null; reviewed_by: string | null; notes: string | null;
  created_at: string; updated_at: string;
};

function shape(r: Row): BrokerApplication {
  return {
    id: Number(r.id),
    publicId: r.public_id,
    phone: r.phone,
    customerId: r.customer_id === null ? null : Number(r.customer_id),
    fullName: r.full_name,
    location: r.location,
    vehicleCategories: r.vehicle_categories,
    vehicleBrands: r.vehicle_brands,
    alternativePhone: r.alternative_phone,
    registrationStep: r.registration_step,
    status: r.status as BrokerApplication['status'],
    sourcePhoneNumberId: r.source_phone_number_id,
    conversationId: r.conversation_id === null ? null : Number(r.conversation_id),
    submittedAt: r.submitted_at,
    reviewedAt: r.reviewed_at,
    reviewedBy: r.reviewed_by,
    notes: r.notes,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export const brokerApplications = {
  async findPendingByPhone(phone: string) {
    const row = await sql.get<Row>('SELECT * FROM broker_applications WHERE phone=? AND status=\'PENDING_APPROVAL\' ORDER BY id DESC LIMIT 1', [phone]);
    return row ? shape(row) : null;
  },
  async hasApprovedBroker(phone: string) {
    const row = await sql.get<{id:number}>('SELECT id FROM dealers WHERE (phone=? OR whatsapp=?) AND status=\'active\' AND archived_at IS NULL LIMIT 1', [phone, phone]);
    return Boolean(row);
  },
  async create(input: { phone: string; customerId?: number | null; sourcePhoneNumberId?: string | null; conversationId?: number | null }) {
    const existing = await this.findPendingByPhone(input.phone);
    if (existing) return existing;
    const id = await sql.insert('INSERT INTO broker_applications (public_id, phone, customer_id, status, source_phone_number_id, conversation_id, registration_step) VALUES (?,?,?,?,?,?,?)',
      [newPublicId('bro'), input.phone, input.customerId ?? null, 'PENDING_APPROVAL', input.sourcePhoneNumberId ?? null, input.conversationId ?? null, 'awaiting_name']);
    const row = await sql.get<Row>('SELECT * FROM broker_applications WHERE id=?', [id]);
    if (!row) throw new Error('BROKER_APPLICATION_NOT_CREATED');
    return shape(row);
  },
  async update(id: number, fields: Partial<{ fullName: string; location: string; vehicleCategories: string; vehicleBrands: string; alternativePhone: string | null; registrationStep: string; status: string; notes: string }>) {
    const sets: string[] = [];
    const params: any[] = [];
    if (fields.fullName !== undefined) { sets.push('full_name=?'); params.push(fields.fullName); }
    if (fields.location !== undefined) { sets.push('location=?'); params.push(fields.location); }
    if (fields.vehicleCategories !== undefined) { sets.push('vehicle_categories=?'); params.push(fields.vehicleCategories); }
    if (fields.vehicleBrands !== undefined) { sets.push('vehicle_brands=?'); params.push(fields.vehicleBrands); }
    if (fields.alternativePhone !== undefined) { sets.push('alternative_phone=?'); params.push(fields.alternativePhone); }
    if (fields.registrationStep !== undefined) { sets.push('registration_step=?'); params.push(fields.registrationStep); }
    if (fields.status !== undefined) { sets.push('status=?'); params.push(fields.status); }
    if (fields.notes !== undefined) { sets.push('notes=?'); params.push(fields.notes); }
    if (!sets.length) return this.get(id);
    sets.push(`updated_at=${sql.nowExpr}`);
    params.push(id);
    await sql.run(`UPDATE broker_applications SET ${sets.join(', ')} WHERE id=?`, params);
    return this.get(id);
  },
  async get(id: number) {
    const row = await sql.get<Row>('SELECT * FROM broker_applications WHERE id=?', [id]);
    return row ? shape(row) : null;
  },
  async listPending() {
    const rows = await sql.all<Row>("SELECT * FROM broker_applications WHERE status='PENDING_APPROVAL' ORDER BY created_at DESC");
    return rows.map(shape);
  },
};

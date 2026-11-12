import { sql } from './connection';
import { newPublicId } from '../services/crm-identity';

export interface VehicleRequest {
  id: number;
  publicId: string;
  make: string;
  model: string;
  preferredYearMin: number | null;
  preferredYearMax: number | null;
  vehicleCondition: string | null;
  budgetRwf: number | null;
  currency: string;
  preferredLocation: string | null;
  batteryCapacityKwh: string | null;
  mileageMaxKm: number | null;
  additionalSpecs: string | null;
  adminNotes: string | null;
  status: 'DRAFT' | 'OPEN' | 'PAUSED' | 'FULFILLED' | 'CANCELLED';
  whatsappNumberId: number | null;
  whatsappTemplateName: string | null;
  whatsappTemplateLanguage: string | null;
  whatsappTemplateParameters: string[];
  createdBy: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  brokers: number[];
}

type Row = {
  id: number; public_id: string; make: string; model: string; preferred_year_min: number | null; preferred_year_max: number | null;
  vehicle_condition: string | null; budget_rwf: number | null; currency: string; preferred_location: string | null;
  battery_capacity_kwh: string | null; mileage_max_km: number | null; additional_specs: string | null; admin_notes: string | null;
  status: string; whatsapp_number_id: number | null; whatsapp_template_name: string | null; whatsapp_template_language: string | null; whatsapp_template_parameters: string | null; created_by: string | null; archived_at: string | null;
  created_at: string; updated_at: string;
};

function parseTemplateParameters(raw: string | null): string[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v.map((x) => String(x)) : []; }
  catch { return []; }
}

function shape(r: Row, brokers: number[] = []): VehicleRequest {
  return {
    id: Number(r.id),
    publicId: r.public_id,
    make: r.make,
    model: r.model,
    preferredYearMin: r.preferred_year_min === null ? null : Number(r.preferred_year_min),
    preferredYearMax: r.preferred_year_max === null ? null : Number(r.preferred_year_max),
    vehicleCondition: r.vehicle_condition,
    budgetRwf: r.budget_rwf === null ? null : Number(r.budget_rwf),
    currency: r.currency,
    preferredLocation: r.preferred_location,
    batteryCapacityKwh: r.battery_capacity_kwh,
    mileageMaxKm: r.mileage_max_km === null ? null : Number(r.mileage_max_km),
    additionalSpecs: r.additional_specs,
    adminNotes: r.admin_notes,
    status: r.status as VehicleRequest['status'],
    whatsappNumberId: r.whatsapp_number_id === null ? null : Number(r.whatsapp_number_id),
    whatsappTemplateName: r.whatsapp_template_name,
    whatsappTemplateLanguage: r.whatsapp_template_language,
    whatsappTemplateParameters: parseTemplateParameters(r.whatsapp_template_parameters),
    createdBy: r.created_by,
    archivedAt: r.archived_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    brokers,
  };
}

export const vehicleRequests = {
  async create(input: any, actor: string) {
    const id = await sql.insert(`INSERT INTO vehicle_requests
      (public_id, make, model, preferred_year_min, preferred_year_max, vehicle_condition, budget_rwf, currency, preferred_location, battery_capacity_kwh, mileage_max_km, additional_specs, admin_notes, status, whatsapp_number_id, whatsapp_template_name, whatsapp_template_language, whatsapp_template_parameters, created_by)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [newPublicId('vrq'), input.make, input.model, input.preferredYearMin ?? null, input.preferredYearMax ?? null, input.vehicleCondition ?? null, input.budgetRwf ?? null, input.currency || 'RWF', input.preferredLocation ?? null, input.batteryCapacityKwh ?? null, input.mileageMaxKm ?? null, input.additionalSpecs ?? null, input.adminNotes ?? null, input.status || 'DRAFT', input.whatsappNumberId ?? null, input.whatsappTemplateName ?? null, input.whatsappTemplateLanguage ?? null, JSON.stringify(input.whatsappTemplateParameters || []), actor]);
    return this.get(id);
  },
  async get(id: number) {
    const row = await sql.get<Row>('SELECT * FROM vehicle_requests WHERE id=?', [id]);
    if (!row) return null;
    const brokers = await sql.all<{ broker_customer_id: number }>('SELECT broker_customer_id FROM vehicle_request_brokers WHERE request_id=?', [id]);
    return shape(row, brokers.map((b) => Number(b.broker_customer_id)));
  },
  async list(filters: { status?: string; search?: string; limit?: number } = {}) {
    const where: string[] = ['archived_at IS NULL'];
    const params: any[] = [];
    if (filters.status) { where.push('status=?'); params.push(filters.status); }
    if (filters.search) { where.push('(make LIKE ? OR model LIKE ?)'); params.push(`%${filters.search}%`, `%${filters.search}%`); }
    params.push(Math.min(Math.max(filters.limit ?? 100, 1), 300));
    const rows = await sql.all<Row>(`SELECT * FROM vehicle_requests WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`, params);
    const out: VehicleRequest[] = [];
    for (const row of rows) {
      const brokers = await sql.all<{ broker_customer_id: number }>('SELECT broker_customer_id FROM vehicle_request_brokers WHERE request_id=?', [Number(row.id)]);
      out.push(shape(row, brokers.map((b) => Number(b.broker_customer_id))));
    }
    return out;
  },
  async update(id: number, input: any) {
    await sql.run(`UPDATE vehicle_requests SET make=?, model=?, preferred_year_min=?, preferred_year_max=?, vehicle_condition=?, budget_rwf=?, currency=?, preferred_location=?, battery_capacity_kwh=?, mileage_max_km=?, additional_specs=?, admin_notes=?, status=?, whatsapp_number_id=?, whatsapp_template_name=?, whatsapp_template_language=?, whatsapp_template_parameters=?, updated_at=${sql.nowExpr} WHERE id=?`,
      [input.make, input.model, input.preferredYearMin ?? null, input.preferredYearMax ?? null, input.vehicleCondition ?? null, input.budgetRwf ?? null, input.currency || 'RWF', input.preferredLocation ?? null, input.batteryCapacityKwh ?? null, input.mileageMaxKm ?? null, input.additionalSpecs ?? null, input.adminNotes ?? null, input.status || 'DRAFT', input.whatsappNumberId ?? null, input.whatsappTemplateName ?? null, input.whatsappTemplateLanguage ?? null, JSON.stringify(input.whatsappTemplateParameters || []), id]);
    return this.get(id);
  },
  async setBrokers(requestId: number, brokerIds: number[]) {
    await sql.run('DELETE FROM vehicle_request_brokers WHERE request_id=?', [requestId]);
    for (const brokerId of brokerIds) {
      await sql.run('INSERT INTO vehicle_request_brokers (request_id, broker_customer_id) VALUES (?,?)', [requestId, brokerId]);
    }
    return this.get(requestId);
  },
  async setStatus(id: number, status: string) {
    await sql.run(`UPDATE vehicle_requests SET status=?, updated_at=${sql.nowExpr} WHERE id=?`, [status, id]);
    return this.get(id);
  },
};

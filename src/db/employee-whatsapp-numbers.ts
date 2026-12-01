import { sql } from './connection';

export interface EmployeeWhatsAppNumber {
  id: number;
  employeeId: number | null;
  phoneNumberId: string;
  wabaId: string | null;
  displayNumber: string;
  connectionStatus: 'pending' | 'connected' | 'disconnected' | 'suspended';
  verificationStatus: 'unverified' | 'verified' | 'failed';
  connectedAt: string | null;
  disconnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = {
  id: number; employee_id: number | null; phone_number_id: string; waba_id: string | null; display_number: string;
  connection_status: string; verification_status: string; connected_at: string | null; disconnected_at: string | null;
  created_at: string; updated_at: string;
};

function shape(r: Row): EmployeeWhatsAppNumber {
  return {
    id: Number(r.id),
    employeeId: r.employee_id === null ? null : Number(r.employee_id),
    phoneNumberId: r.phone_number_id,
    wabaId: r.waba_id,
    displayNumber: r.display_number,
    connectionStatus: r.connection_status as EmployeeWhatsAppNumber['connectionStatus'],
    verificationStatus: r.verification_status as EmployeeWhatsAppNumber['verificationStatus'],
    connectedAt: r.connected_at,
    disconnectedAt: r.disconnected_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export const employeeWhatsAppNumbers = {
  async get(id: number) {
    const row = await sql.get<Row>('SELECT * FROM employee_whatsapp_numbers WHERE id=?', [id]);
    return row ? shape(row) : null;
  },
  async getByPhoneNumberId(phoneNumberId: string) {
    const row = await sql.get<Row>('SELECT * FROM employee_whatsapp_numbers WHERE phone_number_id=?', [phoneNumberId]);
    return row ? shape(row) : null;
  },
  async listForEmployee(employeeId: number) {
    const rows = await sql.all<Row>('SELECT * FROM employee_whatsapp_numbers WHERE employee_id=? ORDER BY id DESC', [employeeId]);
    return rows.map(shape);
  },
  async listAll() {
    const rows = await sql.all<Row>('SELECT * FROM employee_whatsapp_numbers ORDER BY id DESC');
    return rows.map(shape);
  },
  async create(input: { employeeId: number | null; phoneNumberId: string; wabaId?: string | null; displayNumber: string }) {
    const id = await sql.insert(`INSERT INTO employee_whatsapp_numbers (employee_id, phone_number_id, waba_id, display_number, connection_status, verification_status)
      VALUES (?,?,?,?, 'pending', 'unverified')`, [input.employeeId, input.phoneNumberId, input.wabaId ?? null, input.displayNumber]);
    const row = await sql.get<Row>('SELECT * FROM employee_whatsapp_numbers WHERE id=?', [id]);
    if (!row) throw new Error('WHATSAPP_NUMBER_NOT_CREATED');
    return shape(row);
  },
  async markVerified(id: number) {
    await sql.run(`UPDATE employee_whatsapp_numbers SET connection_status='connected', verification_status='verified', connected_at=${sql.nowExpr}, updated_at=${sql.nowExpr} WHERE id=?`, [id]);
    return this.get(id);
  },
  async markVerificationFailed(id: number) {
    await sql.run(`UPDATE employee_whatsapp_numbers SET connection_status='pending', verification_status='failed', updated_at=${sql.nowExpr} WHERE id=?`, [id]);
    return this.get(id);
  },
  async markDisconnected(id: number) {
    await sql.run(`UPDATE employee_whatsapp_numbers SET connection_status='disconnected', disconnected_at=${sql.nowExpr}, updated_at=${sql.nowExpr} WHERE id=?`, [id]);
    return this.get(id);
  },
  async updateWabaId(id: number, wabaId: string | null) {
    await sql.run(`UPDATE employee_whatsapp_numbers SET waba_id=?, updated_at=${sql.nowExpr} WHERE id=?`, [wabaId, id]);
    return this.get(id);
  },
  async remove(id: number) {
    await sql.run('DELETE FROM employee_whatsapp_numbers WHERE id=?', [id]);
  },
};

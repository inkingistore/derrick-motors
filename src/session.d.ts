import 'express-session';

declare module 'express-session' {
  interface SessionData {
    isAdmin?: boolean;
    employeeId?: number;
    employeeRole?: string;
    authVersion?: number;
    principalType?: 'owner' | 'employee';
    principalId?: string;
  }
}

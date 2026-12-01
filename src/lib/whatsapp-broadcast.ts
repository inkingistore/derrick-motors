import type { Response } from 'express';

const clients = new Set<Response>();

export function addWhatsAppInboxClient(res: Response): void {
  clients.add(res);
}

export function removeWhatsAppInboxClient(res: Response): void {
  clients.delete(res);
}

export function broadcastWhatsAppInboxEvent(payload: Record<string, unknown> = {}): void {
  const message = `data: ${JSON.stringify({ ...payload, at: Date.now() })}\n\n`;
  for (const client of [...clients]) {
    try {
      client.write(message);
    } catch {
      clients.delete(client);
    }
  }
}
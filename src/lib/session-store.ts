import session from 'express-session';
import fs from 'fs';
import path from 'path';

export class FileStore extends session.Store {
  private dir: string;

  constructor(dir: string) {
    super();
    this.dir = dir;
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  private _file(sid: string): string {
    return path.join(this.dir, sid + '.json');
  }

  get(sid: string, cb: (err: unknown, session?: session.SessionData | null) => void): void {
    fs.readFile(this._file(sid), 'utf8', (err, data) => {
      if (err) return cb(null, null);
      try {
        cb(null, JSON.parse(data) as session.SessionData);
      } catch {
        cb(null, null);
      }
    });
  }

  set(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    fs.writeFile(this._file(sid), JSON.stringify(sess), (err) => {
      if (cb) cb(err);
    });
  }

  destroy(sid: string, cb?: (err?: unknown) => void): void {
    fs.unlink(this._file(sid), () => {
      if (cb) cb(null);
    });
  }

  touch(sid: string, sess: session.SessionData, cb?: (err?: unknown) => void): void {
    this.set(sid, sess, cb);
  }
}
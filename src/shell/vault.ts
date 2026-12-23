// The vault (PLAN 4, layer ①: keys in one place; J-112, 12-23): secrets kept
// by name, each encrypted with Electron's safeStorage in a file of its own in
// the data folder (vault/<name>.bin, this user's only). Never in royal.db, so
// never in its backups either; never handed to an agent. The core gets the
// ones it uses over the pipe, in memory.
//
// The asynchronous calls only: the others are "deprecated and will be removed
// in Electron 46" (electronjs.org/docs/latest/api/safe-storage). On macOS the
// key is in the keychain: "Encryption keys are stored for your app in Keychain
// Access in a way that prevents other applications from loading them without
// user override". An app whose signature changes between builds may be asked
// again after an update (same page: "Without a valid, consistent signature,
// macOS may not recognize different builds of your app as the same
// application"). A check uses a stand-in that never reaches the keychain.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { safeStorage } from 'electron';

export interface Cipher {
  ready(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  // again: the data should be encrypted anew (safeStorage's shouldReEncrypt).
  decrypt(data: Buffer): Promise<{ text: string; again: boolean }>;
}

export const keychain: Cipher = {
  ready: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => {
    const r = await safeStorage.decryptStringAsync(data);
    return { text: r.result, again: r.shouldReEncrypt };
  },
};

// For a check only: not secret, and nothing reaches the keychain.
export const standIn: Cipher = {
  ready: async () => true,
  encrypt: async (text) => Buffer.from(`stand-in:${Buffer.from(text).toString('base64')}`),
  decrypt: async (data) => ({ text: Buffer.from(data.toString('utf8').replace(/^stand-in:/, ''), 'base64').toString('utf8'), again: false }),
};

const NAME = /^[a-z][a-z0-9-]{0,40}$/;

export class Vault {
  constructor(
    private readonly dir: string,
    private readonly cipher: Cipher,
  ) {}

  private file(name: string): string {
    if (!NAME.test(name)) throw new Error('bad secret name');
    return path.join(this.dir, `${name}.bin`);
  }

  has(name: string): boolean {
    return fs.existsSync(this.file(name));
  }

  async put(name: string, value: string): Promise<void> {
    if (!(await this.cipher.ready())) throw new Error('이 컴퓨터에서는 비밀값을 암호화할 수 없습니다');
    const data = await this.cipher.encrypt(value);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const f = this.file(name);
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, data, { mode: 0o600 });
    fs.renameSync(tmp, f);
  }

  async get(name: string): Promise<string | null> {
    let data: Buffer;
    try {
      data = fs.readFileSync(this.file(name));
    } catch {
      return null;
    }
    const r = await this.cipher.decrypt(data);
    if (r.again) await this.put(name, r.text);
    return r.text;
  }

  remove(name: string): void {
    fs.rmSync(this.file(name), { force: true });
  }
}

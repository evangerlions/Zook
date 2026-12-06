import { chmod, mkdir, open, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

export class KeychainVault {
  constructor({ origin, name, directory, executable = join(directory, "zook-keychain") }) {
    this.account = `${origin}:${name}`;
    this.directory = directory;
    this.executable = executable;
  }

  invoke(action, input) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.executable, [action, "net.youwoai.zook-cli", this.account], {
        stdio: ["pipe", "pipe", "ignore"], timeout: 10_000,
      });
      const chunks = [];
      child.stdout.on("data", chunk => chunks.push(chunk));
      child.stdin.on("error", () => {});
      child.on("error", () => reject(new Error("Zook Keychain helper unavailable.")));
      child.on("close", code => {
        if (code === 0) resolve(Buffer.concat(chunks).toString("utf8"));
        else if (code === 3) resolve(null);
        else reject(new Error("Could not access the Zook profile in macOS Keychain."));
      });
      child.stdin.end(input);
    });
  }

  async read() {
    const value = await this.invoke("read");
    return value ? JSON.parse(value) : null;
  }

  write(value) { return this.invoke("write", JSON.stringify(value)); }
  clear() { return this.invoke("clear"); }

  async exclusive(action) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await chmod(this.directory, 0o700);
    const path = join(this.directory, createHash("sha256").update(this.account).digest("hex") + ".lock");
    const deadline = Date.now() + 15_000;
    let lock;
    while (!lock) {
      try {
        lock = await open(path, "wx", 0o600);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        if (Date.now() >= deadline) throw new Error(`Zook profile is busy. If no CLI or monitor is running, remove ${path}.`);
        await sleep(100);
      }
    }
    try {
      return await action();
    } finally {
      await lock.close();
      await unlink(path);
    }
  }
}
